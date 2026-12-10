import { useCallback, useRef, useState } from "react";
import { AlertTriangle, CheckCircle2, Loader2, ScanFace } from "lucide-react";
import { FaceScan, type FaceScanResult } from "@/components/FaceScan";
import { FACE_HELP_AFTER, FaceHelpAsk } from "@/components/FaceHelpAsk";
import { preloadFaceModels } from "@/lib/face";
import { fixMyNumber, type NearKind } from "@/lib/number-fix-server";

export type Near = { onFile: string; kind: NearKind; at: number; name: string; department: string; level: string };

const WHAT: Record<NearKind, (c: string) => string> = {
  missing: (c) => `a "${c}" is missing here`,
  extra: (c) => `there's an extra "${c}" here`,
  wrong: (c) => `this should be "${c}"`,
};

const FAIL: Record<string, string> = {
  no_match: "Your live scan doesn't match the face on this record. Scan again in good light, looking straight at the camera.",
  no_face: "This record has no face on file yet, so we can't check it's you. Ask your lecturer to correct your JAMB number for you.",
  taken: "Another student already has this number. Ask your lecturer to check it.",
  not_found: "This record has changed. Close this and check your number again.",
  busy: "Too many tries from this phone. Wait an hour and try again, or ask your lecturer.",
  not_configured: "This can't be fixed right now. Ask your lecturer to correct your JAMB number.",
  error: "Something went wrong. Try again.",
};

/** One number, with the character that differs marked. `gapAt`: show an empty slot there instead. */
function Num({ value, mark, gapAt }: { value: string; mark?: number; gapAt?: number }) {
  const chars = [...value];
  if (gapAt !== undefined) chars.splice(gapAt, 0, "_");
  const hit = gapAt ?? mark;
  return (
    <span className="font-mono text-[15px] tracking-wide">
      {chars.map((c, i) => i === hit
        ? <span key={i} className="rounded bg-red-100 px-0.5 font-bold text-red-700 dark:bg-red-900/40 dark:text-red-300">{c === "_" ? " _ " : c}</span>
        : <span key={i}>{c}</span>)}
    </span>
  );
}

/**
 * Check profile: the typed JAMB number isn't on file, but one record is a
 * single character away. Show it, say what's wrong, and fix it once the
 * student proves it's them (same phone, or a matching face scan).
 */
export function NearNumber({ typed, near, deviceId, onFixed, onNotMe }: {
  typed: string; near: Near; deviceId: string;
  onFixed: (key: string) => void; onNotMe: () => void;
}) {
  const t = typed.toUpperCase().replace(/\s+/g, "");
  const [step, setStep] = useState<"ask" | "checking" | "scan" | "fixed">("ask");
  const [err, setErr] = useState<string | null>(null);
  const [key, setKey] = useState("");
  const [misses, setMisses] = useState(0);
  const [live, setLive] = useState(true); // the camera is on; after a failed scan it waits for "Scan my face again"
  const [lastScan, setLastScan] = useState<FaceScanResult | null>(null);

  // What to point at: the character in the right number (missing/wrong) or in the one on file (extra)
  const ch = near.kind === "extra" ? near.onFile[near.at] : t[near.at];

  async function fix(scan?: FaceScanResult) {
    if (scan) setLastScan(scan); // stay on the scan screen while it's checked
    setStep("checking"); setErr(null);
    const r = await fixMyNumber({ data: { typed: t, onFile: near.onFile, device: deviceId, descriptor: scan?.descriptor, serverPhoto: scan?.serverPhoto } }).catch(() => null);
    if (!r) { setErr("Couldn't reach the server. Check your internet and try again."); setStep(scan ? "scan" : "ask"); return; }
    if (r.ok) {
      try { // this phone remembers the old number: point it at the right one
        const saved = localStorage.getItem("att.student.matric");
        if (saved && saved.toUpperCase().replace(/\s+/g, "") === near.onFile) localStorage.setItem("att.student.matric", r.key);
      } catch { /* ignore */ }
      setKey(r.key); setStep("fixed"); return;
    }
    if (r.reason === "need_face") { preloadFaceModels({ strong: true }); setLive(true); setStep("scan"); return; }
    if (r.reason === "no_match" && scan) setMisses((n) => n + 1);
    setErr(FAIL[r.reason] ?? FAIL.error);
    setLive(false);
    setStep(scan || r.reason === "no_match" ? "scan" : "ask");
  }

  // The scanner needs a callback that never changes, or it reports the same scan again on every redraw
  const fixRef = useRef(fix); fixRef.current = fix;
  const busy = useRef(false);
  const onScan = useCallback((s: FaceScanResult) => {
    if (busy.current) return;
    busy.current = true;
    void fixRef.current(s).finally(() => { busy.current = false; });
  }, []);

  if (step === "fixed") {
    return (
      <div className="text-center" data-testid="near-fixed">
        <div className="mx-auto mt-2 flex h-14 w-14 items-center justify-center rounded-full bg-primary/10 text-primary"><CheckCircle2 className="h-7 w-7" /></div>
        <h2 id="pc-title" className="mt-3 font-display text-xl font-bold">Number fixed</h2>
        <p className="mt-1.5 text-sm text-muted-foreground">Your number is now <span className="font-mono font-semibold text-foreground">{t}</span>. Your check-ins and photo moved with it. Nothing was lost.</p>
        <button type="button" onClick={() => onFixed(key)} className="mt-5 h-12 w-full rounded-full bg-foreground text-[15px] font-semibold text-background">Continue checking my profile</button>
      </div>
    );
  }

  if (step === "scan" || (step === "checking" && lastScan !== null)) {
    return (
      <div data-testid="near-scan">
        <h2 id="pc-title" className="pr-8 font-display text-[22px] font-bold">Prove it's you</h2>
        <p className="mt-1 text-sm text-muted-foreground">To fix your number, scan your face. It must match the face on this record.</p>
        {err && <p className="mt-3 rounded-xl bg-red-50 px-3 py-2 text-sm font-medium text-red-700 dark:bg-red-950/30 dark:text-red-300" role="alert">{err}</p>}
        <div className="mt-4 rounded-[24px] bg-[#121a2b] p-3 text-white">
          {step === "checking"
            ? <div className="flex items-center justify-center gap-2 py-16 text-sm"><Loader2 className="h-4 w-4 animate-spin" /> Checking…</div>
            : live ? <FaceScan onDone={onScan} />
            : <button type="button" onClick={() => setLive(true)} className="flex h-40 w-full flex-col items-center justify-center gap-2 rounded-2xl text-[15px] font-semibold" data-testid="near-rescan"><ScanFace className="h-8 w-8" /> Scan my face again</button>}
        </div>
        {misses >= FACE_HELP_AFTER && lastScan && step === "scan" && <FaceHelpAsk id={near.onFile} deviceId={deviceId} scan={lastScan} className="mt-4" />}
        <button type="button" onClick={onNotMe} className="mt-3 h-12 w-full rounded-full text-[15px] font-semibold text-muted-foreground">Cancel</button>
      </div>
    );
  }

  return (
    <div data-testid="near-number">
      <div className="flex items-center gap-2 text-amber-700 dark:text-amber-300"><AlertTriangle className="h-5 w-5" /><h2 id="pc-title" className="font-display text-[22px] font-bold text-foreground">Is this you?</h2></div>
      <p className="mt-1.5 text-sm text-muted-foreground">
        We couldn't find <span className="font-mono font-semibold text-foreground">{t}</span>, but we found a record with {near.kind === "missing" ? "one number missing" : near.kind === "extra" ? "one number too many" : "one number different"}:
      </p>
      <div className="mt-4 rounded-2xl border bg-secondary/40 p-4">
        <p className="text-base font-semibold">{near.name || "No name"}</p>
        <p className="text-sm text-muted-foreground">{[near.department, near.level && `${near.level} L`].filter(Boolean).join(" · ") || " "}</p>
        <div className="mt-3 grid grid-cols-[auto_1fr] items-baseline gap-x-3 gap-y-1 text-sm">
          <span className="text-muted-foreground">You registered:</span>
          <Num value={near.onFile} mark={near.kind === "missing" ? undefined : near.at} gapAt={near.kind === "missing" ? near.at : undefined} />
          <span className="text-muted-foreground">You typed:</span>
          <Num value={t} mark={near.kind === "extra" ? undefined : near.at} gapAt={near.kind === "extra" ? near.at : undefined} />
        </div>
        <p className="mt-2 text-sm font-semibold text-red-700 dark:text-red-300" data-testid="near-what">▲ {WHAT[near.kind](ch)}</p>
      </div>
      {err && <p className="mt-3 text-sm font-medium text-destructive" role="alert">{err}</p>}
      <button type="button" disabled={step === "checking"} onClick={() => void fix()}
        className="mt-5 flex h-12 w-full items-center justify-center gap-1.5 rounded-full bg-foreground text-[15px] font-semibold text-background disabled:opacity-60">
        {step === "checking" ? <Loader2 className="h-4 w-4 animate-spin" /> : <><ScanFace className="h-4 w-4" /> Yes, that's me, fix my number</>}
      </button>
      <button type="button" onClick={onNotMe} className="mt-2 h-12 w-full rounded-full border text-[15px] font-semibold">No, that's not me</button>
    </div>
  );
}
