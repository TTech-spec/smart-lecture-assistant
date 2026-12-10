import { Link } from "@tanstack/react-router";
import { HelpHere } from "@/components/StudentHelp";
import { CameraHelp } from "@/components/CameraHelp";
import { useEffect, useRef, useState } from "react";
import { Loader2 } from "lucide-react";
import { analyseFace, cropFacePhoto, faceDistance, frameJpeg, lastFrameLight, loadFaceApi, preloadFaceModels, switchToCpuBackend } from "@/lib/face";

// Average light, 0..255. Below these the picture is too dark to trust.
const DARK_ROOM = 40;   // the whole camera picture
const DARK_FACE = 32;   // the face itself
const MIN_SCORE = 0.5;    // how sure the detector must be that it's a face
const READINGS = 3;       // separate frames that must agree before the face is accepted
const AGREE = 0.3;        // furthest apart two of those readings may be

function readingsAgree(r: Float32Array[]): boolean {
  for (let i = 0; i < r.length; i++) for (let j = i + 1; j < r.length; j++) if (faceDistance(r[i], r[j]) > AGREE) return false;
  return true;
}
function averageReading(r: Float32Array[]): Float32Array {
  const out = new Float32Array(128);
  for (const d of r) for (let i = 0; i < 128; i++) out[i] += d[i] / r.length;
  return out;
}
import { startLiveness, updateLiveness, type LivenessFrame, type LivenessState } from "@/lib/liveness";

/** serverPhoto: the whole steady frame, for the face server (larger than the saved crop). */
export type FaceScanResult = { descriptor: number[]; photo: string; serverPhoto?: string };

type Step = "hold" | "mouth" | "turn" | "done";

/**
 * Live face enrolment with simple liveness: hold still → open mouth → turn head.
 * Saves automatically once all three pass; a printed photo can't open its
 * mouth and turn on request. It never hangs: see src/lib/liveness.ts.
 */
export function FaceScan({ onDone, onStep }: { onDone: (r: FaceScanResult) => void; /** Told when the scan moves to the next move (the Register page reads it aloud). */ onStep?: (s: Step) => void }) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const [status, setStatus] = useState<"loading" | "live" | "error">("loading");
  const [step, setStep] = useState<Step>("hold");
  const stepRef = useRef(onStep); stepRef.current = onStep;
  useEffect(() => { stepRef.current?.(step); }, [step]);
  const [faceSeen, setFaceSeen] = useState(false);
  const [hint, setHint] = useState("Loading face scanner (first time only)…");
  const [error, setError] = useState<string | null>(null);
  const doneRef = useRef(false);
  // Set when the checks could not be finished; "Start again" bumps `attempt`
  const [stuck, setStuck] = useState(false);
  const [attempt, setAttempt] = useState(0);
  // Camera blocked: show the step-by-step "turn it on" box
  const [camHelp, setCamHelp] = useState(false);

  useEffect(() => {
    let cancelled = false;
    let raf = 0;
    doneRef.current = false;
    setStuck(false); setStep("hold"); setFaceSeen(false); setError(null); setStatus("loading");
    // Liveness state
    let stillFrames = 0;
    // Eye/head readings while holding still → this student's own baseline
    const steadyReadings: LivenessFrame[] = [];
    let live: LivenessState | null = null;
    let baselineDescriptor: Float32Array | null = null;
    const readings: Float32Array[] = [];   // face readings from separate frames
    let baselineSource: HTMLCanvasElement | null = null;
    let lastBox: { x: number; y: number } | null = null;
    let current: Step = "hold";
    // Once the face has been steady, we're "capturing": every frame asks for
    // the fingerprint and the first good one is used — movement during the
    // (slower) fingerprint frame no longer restarts the count.
    let capturing = false;
    let missedFrames = 0;      // consecutive frames with no face
    let descriptorErrors = 0;  // fingerprint failures (some phones' GPUs)
    let holdStartedAt = Date.now();

    async function start() {
      try {
        // Camera and face reader start together, so neither waits for the other
        const ready = loadFaceApi();
        preloadFaceModels({ strong: true }); // stronger reader for the saved face; fast one is used until it arrives
        ready.catch(() => { /* handled below */ });
        const stream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: "user", width: { ideal: 640 }, height: { ideal: 480 } }, audio: false,
        });
        if (cancelled) { stream.getTracks().forEach((t) => t.stop()); return; }
        streamRef.current = stream;
        const v = videoRef.current!;
        v.muted = true; v.setAttribute("muted", ""); v.setAttribute("playsinline", ""); // iPhone Safari needs these to show the camera
        v.srcObject = stream;
        await v.play();
        await ready;
        setStatus("live");
        setHint("Hold still, face inside the oval");
        loop();
      } catch (e) {
        setStatus("error");
        const blocked = e instanceof Error && (e.name === "NotAllowedError" || /denied|permission/i.test(e.message));
        if (blocked) setCamHelp(true);
        setError(blocked
          ? "Your camera is switched off for this page."
          : "Could not start the face scanner. Check your connection and try again.");
      }
    }

    async function loop() {
      if (cancelled || doneRef.current) return;
      const v = videoRef.current;
      if (v && v.videoWidth) {
        try {
          let f: Awaited<ReturnType<typeof analyseFace>> = null;
          try {
            f = await analyseFace(v, { withDescriptor: current === "hold" && capturing, strong: true });
          } catch (err) {
            // The reader keeps failing on this phone's GPU (at any step): fall back to the slower CPU path
            if (++descriptorErrors === 3) await switchToCpuBackend();
            console.warn("Face scan frame failed:", err);
          }
          setFaceSeen(Boolean(f));
          if (!f) {
            // One missed frame is normal; only react after several in a row
            missedFrames++;
            if (missedFrames >= 4) {
              stillFrames = 0;
              capturing = false; readings.length = 0;
              setHint(lastFrameLight() < DARK_ROOM ? "It's too dark here. Move to a brighter place" : "No face found — move closer, into the light");
            }
          } else if (f.box.w < 0.15) {
            missedFrames = 0;
            stillFrames = Math.max(0, stillFrames - 1);
            setHint("Move closer to the camera");
          } else {
            missedFrames = 0;
            const moved = lastBox ? Math.hypot(f.box.x - lastBox.x, f.box.y - lastBox.y) : 0;
            lastBox = { x: f.box.x, y: f.box.y };

            // Too dark to read the face properly: say so and don't take the picture yet.
            // Limits are low on purpose, so darker skin in normal light is never held up.
            const room = lastFrameLight();
            const tooDark = room < DARK_ROOM || f.faceLight < DARK_FACE;
            const backlit = !tooDark && f.faceLight < 55 && room > f.faceLight * 2.2;
            if (current === "hold" && (tooDark || backlit)) {
              // Never take a dark picture: wait, with the message showing, until the light is better.
              stillFrames = 0; capturing = false; readings.length = 0; holdStartedAt = Date.now();
              setHint(backlit ? "The light is behind you. Turn to face the light" : "Your face is too dark. Move to a brighter place or face a light");
            } else if (current === "hold") {
              steadyReadings.push({ mouthOpen: f.mouthOpen, jawDrop: f.jawDrop, yaw: f.yaw });
              if (steadyReadings.length > 8) steadyReadings.shift();
              if (!capturing) {
                // Forgiving: small wobbles only slow the count, they don't restart it
                stillFrames = moved < 0.06 ? stillFrames + 1 : Math.max(0, stillFrames - 1);
                if (stillFrames >= 2) capturing = true;
                const slow = Date.now() - holdStartedAt > 12_000;
                setHint(capturing ? "Capturing…" : slow ? "Hold the phone steady, at eye level" : "Hold still…");
              }
              if (Date.now() - holdStartedAt > 45_000) {
                // Couldn't get a clear picture of the face on this phone: stop with tips
                stop();
                setStuck(true);
                return;
              }
              // One reading isn't trusted: take three, and they must agree with each
              // other. A dark, blurry or half-hidden face gives readings that differ.
              if (capturing && f.descriptor.length === 128) {
                if (f.score < MIN_SCORE) { setHint("We can't see your face clearly. Face the camera, remove anything covering it"); }
                else {
                  readings.push(f.descriptor);
                  if (readings.length > READINGS) readings.shift();
                  if (readings.length === READINGS && !readingsAgree(readings)) {
                    readings.shift();
                    setHint("Not clear enough yet. Hold still, in good light");
                  }
                }
              }
              if (capturing && readings.length === READINGS && readingsAgree(readings)) {
                baselineDescriptor = averageReading(readings);
                const c = document.createElement("canvas");
                c.width = v.videoWidth; c.height = v.videoHeight;
                c.getContext("2d")!.drawImage(v, 0, 0);
                baselineSource = c;
                live = startLiveness(steadyReadings, Date.now());
                current = "turn"; setStep("turn");
                setHint("Now turn your head to one side");
              }
            } else if (live) {
              // Open mouth, then turn head — measured against this student's own baseline
              const r = updateLiveness(live, { mouthOpen: f.mouthOpen, jawDrop: f.jawDrop, yaw: f.yaw }, Date.now());
              live = r.state;
              setHint(r.hint);
              if (live.step === "turn" && current !== "turn") { current = "turn"; setStep("turn"); }
              if (live.step === "stuck") {
                // Never hang: stop the camera and offer a fresh start with tips
                stop();
                setStuck(true);
                return;
              }
              if (live.step === "done") {
                current = "done"; setStep("done");
                finish();
                return;
              }
            }
          }
        } catch {
          /* skip frame */
        }
      }
      raf = window.setTimeout(loop, 16) as unknown as number;
    }

    function finish() {
      if (doneRef.current || !baselineDescriptor || !baselineSource) return;
      doneRef.current = true;
      // Re-detect on the saved frame to crop the photo around the face
      const save = (box?: { x: number; y: number; w: number; h: number }) => {
        const photo = cropFacePhoto(baselineSource!, box ?? { x: 0.25, y: 0.15, w: 0.5, h: 0.6 });
        stop();
        let serverPhoto: string | undefined;
        try { serverPhoto = frameJpeg(baselineSource!); } catch { /* the phone result is enough */ }
        onDone({ descriptor: Array.from(baselineDescriptor!), photo, serverPhoto });
      };
      // If re-detecting fails, still save with a centred crop — never hang here
      analyseFace(baselineSource).then((f) => save(f?.box), () => save());
    }

    function stop() {
      streamRef.current?.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    }

    start();
    return () => { cancelled = true; clearTimeout(raf); stop(); };
  }, [onDone, attempt]);

  const checks: { key: Step; label: string }[] = [
    { key: "hold", label: "Hold still" },
    { key: "turn", label: "Turn head" },
  ];
  const order: Step[] = ["hold", "turn", "done"];
  const idx = order.indexOf(step);

  return (
    <div className="flex flex-col gap-3">
      {stuck && (
        <div className="rounded-2xl border bg-card p-5 text-center">
          <p className="text-lg font-semibold">Let's try that again</p>
          <ul className="mx-auto mt-3 max-w-xs space-y-1.5 text-left text-sm text-muted-foreground">
            <li>• Face a window or a light, so your face is bright</li>
            <li>• Hold the phone at eye level, an arm's length away</li>
            <li>• Take off caps, masks and dark glasses</li>
            <li>• Turn your head slowly until you can see your ear, then look back</li>
          </ul>
          <button type="button" onClick={() => setAttempt((n) => n + 1)}
            className="mt-4 h-12 w-full rounded-full bg-primary text-base font-semibold text-primary-foreground">
            Start again
          </button>
          <HelpHere topic="face" className="mt-2" />
          <Link to="/report" search={{ topic: "face", from: "Face scan (stuck)" }} className="mt-3 block text-center text-sm font-medium text-primary underline-offset-4 hover:underline">Still not working? Report it</Link>
        </div>
      )}
      <div className={`relative overflow-hidden rounded-2xl bg-[#283349] ${stuck ? "hidden" : ""}`} style={{ aspectRatio: "3 / 4" }}>
        <video ref={videoRef} autoPlay playsInline muted className="absolute inset-0 h-full w-full object-cover [transform:scaleX(-1)]" />
        {/* Oval mask */}
        <div
          className="pointer-events-none absolute left-1/2 top-1/2 h-[72%] w-[62%] -translate-x-1/2 -translate-y-1/2 rounded-[50%] border-[3px]"
          style={{ borderColor: faceSeen ? "#4fd8a8" : "#9aa6b8", boxShadow: "0 0 0 999px rgba(18,26,43,0.55)" }}
        />
        <div className="absolute left-3 right-3 top-3 flex justify-between text-[11px] font-semibold text-white">
          <span className="rounded-full bg-black/50 px-2 py-1">{faceSeen ? "Face detected" : "Looking for face…"}</span>
          <span className="flex items-center gap-1.5 rounded-full bg-black/50 px-2 py-1">
            <span className={`h-2 w-2 rounded-full ${status === "live" ? "bg-green-500" : "bg-gray-400"}`} /> LIVE
          </span>
        </div>
        <div className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/80 to-transparent p-4 text-center text-white">
          {status === "loading" ? (
            <p className="flex items-center justify-center gap-2 text-sm"><Loader2 className="h-4 w-4 animate-spin" /> {hint}</p>
          ) : (
            <>
              <p className="text-lg font-semibold">{hint}</p>
              <p className="mt-1 text-xs text-gray-300">
                {step === "done" ? "Saving…" : `Step ${Math.min(idx + 1, 2)} of 2`}
              </p>
            </>
          )}
        </div>
      </div>

      <div className="flex justify-center gap-6 text-xs text-muted-foreground">
        {checks.map((c, i) => {
          const passed = i < idx;
          const active = i === idx;
          return (
            <span key={c.key} className={`flex items-center gap-1.5 ${active ? "text-foreground" : ""}`}>
              <span
                className={`inline-flex h-[18px] w-[18px] items-center justify-center rounded-full text-[11px] font-bold ${
                  passed ? "bg-primary text-primary-foreground" : active ? "border-2 border-primary" : "border-2 border-border"}`}
              >
                {passed ? "✓" : ""}
              </span>
              {c.label}
            </span>
          );
        })}
      </div>
      <p className="text-center text-xs text-muted-foreground">Good light on your face · no cap, mask or dark glasses</p>
      {error && <p className="text-center text-sm text-destructive">{error}</p>}
      {camHelp && (
        <CameraHelp
          onRetry={() => { setCamHelp(false); setAttempt((n) => n + 1); }}
          onClose={() => setCamHelp(false)}
        />
      )}
    </div>
  );
}
