import { useEffect, useRef, useState } from "react";
import { Link } from "@tanstack/react-router";
import { AlertTriangle, Camera, CheckCircle2, ImagePlus, Loader2, RotateCcw, ScanFace, ShieldCheck } from "lucide-react";
import { Button } from "@/components/ui/button";
import { FaceScan, type FaceScanResult } from "@/components/FaceScan";
import { fetchSettingsFromSupabase, loadSettings } from "@/lib/attendance-store";
import { preparePhoto, PREPARE_ERROR, REJECT, type PhotoReject } from "@/lib/profile-photo";
import { checkPhotoQuality, PHOTO_ISSUE } from "@/lib/profile-photo-quality";
import { preloadFaceModels } from "@/lib/face";
import { profilePhotoStatus, saveProfilePhoto } from "@/lib/profile-photo-server";

const primary = "h-[52px] w-full rounded-full bg-foreground text-base font-semibold text-background hover:bg-foreground/85";

/** Is a profile picture required? Read live; treated as required until the setting is known. */
export function usePhotoRequired(): boolean {
  const [required, setRequired] = useState(loadSettings().profilePhotoRequired !== false);
  useEffect(() => {
    let alive = true;
    fetchSettingsFromSupabase().then((r) => { if (alive && r) setRequired(r.profilePhotoRequired !== false); }, () => {});
    return () => { alive = false; };
  }, []);
  return required;
}

/**
 * Shown on a registered student's pages while they have no good profile
 * picture: none yet, or the lecturer asked for a new one. Nothing is shown
 * when all is well or when the answer can't be read.
 */
export function PhotoReminder({ id, className = "" }: { id: string | null | undefined; className?: string }) {
  const [need, setNeed] = useState<"add" | "reverify" | null>(null);
  // With "Profile picture required" switched off, only a lecturer's own request is shown
  const required = usePhotoRequired();
  useEffect(() => {
    let alive = true;
    setNeed(null);
    const n = (id ?? "").trim();
    if (n.length < 5) return;
    profilePhotoStatus({ data: { id: n } }).then((r) => {
      if (alive && r.ok) setNeed(r.reverify ? "reverify" : r.has ? null : "add");
    }, () => {});
    return () => { alive = false; };
  }, [id]);
  if (!need || !id || (need === "add" && !required)) return null;
  return (
    <Link to="/profile-photo" search={{ id: id.trim().toUpperCase() }} data-testid="photo-reminder"
      className={`flex items-center justify-between gap-3 rounded-2xl border border-amber-300 bg-amber-50 px-4 py-3 text-left text-sm text-amber-900 dark:border-amber-800 dark:bg-amber-950/30 dark:text-amber-100 ${className}`}>
      <span>
        <strong className="block text-[15px]">Re-verify your profile picture</strong>
        {need === "reverify"
          ? "Your picture isn't clear enough. Add a new one: your face straight, in good light, then a quick face scan."
          : "You haven't added a profile picture yet. Add a clear photo of your face, then a quick face scan."}
      </span>
      <span className="shrink-0 rounded-full bg-amber-900 px-3 py-1.5 text-xs font-semibold text-amber-50 dark:bg-amber-200 dark:text-amber-950">Re-verify</span>
    </Link>
  );
}

/** Choose the picture: take one now or pick from the gallery, see it, then confirm. */
export function PhotoPicker({ photo, onPicked, onSkip, confirmText = "Use this photo" , onConfirm }: {
  photo: string | null;
  onPicked: (photo: string | null) => void;
  onConfirm: () => void;
  onSkip?: () => void;
  confirmText?: string;
}) {
  const camera = useRef<HTMLInputElement>(null);
  const gallery = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** The photo just turned away, shown faded so the student sees which one it was */
  const [refused, setRefused] = useState<string | null>(null);

  // Have the face reader ready before a photo is chosen
  useEffect(() => { preloadFaceModels(); }, []);

  async function choose(files: FileList | null) {
    const f = files?.[0];
    if (camera.current) camera.current.value = "";
    if (gallery.current) gallery.current.value = "";
    if (!f) return;
    setBusy(true); setError(null); setRefused(null);
    onPicked(null);
    try {
      const p = await preparePhoto(f);
      // Straight, clear, one face: checked here, before the live scan
      const issue = await checkPhotoQuality(p);
      if (issue === "unchecked") setError("We couldn't check this photo on your phone. Check your internet, then choose the photo again.");
      else if (issue) { setRefused(p); setError(PHOTO_ISSUE[issue]); }
      else onPicked(p);
    }
    catch (e) { setError(PREPARE_ERROR[(e as Error).message] ?? PREPARE_ERROR.not_image); }
    finally { setBusy(false); }
  }

  return (
    <div className="flex flex-grow flex-col">
      <input ref={camera} type="file" accept="image/*" capture="user" className="hidden" onChange={(e) => choose(e.target.files)} data-testid="photo-camera" />
      <input ref={gallery} type="file" accept="image/*" className="hidden" onChange={(e) => choose(e.target.files)} data-testid="photo-gallery" />

      <div className="mx-auto mt-2 flex h-56 w-56 items-center justify-center overflow-hidden rounded-[28px] border-2 border-dashed border-border bg-secondary/50">
        {busy ? <div className="flex flex-col items-center gap-2 text-sm text-muted-foreground"><Loader2 className="h-6 w-6 animate-spin" />Checking your photo…</div>
          : refused ? <img src={refused} alt="The photo that can't be used" className="h-full w-full object-cover opacity-40 grayscale" />
          : photo ? <img src={photo} alt="Your chosen profile picture" className="h-full w-full object-cover" />
          : <div className="flex flex-col items-center gap-2 px-6 text-center text-sm text-muted-foreground"><ImagePlus className="h-8 w-8" />No photo yet</div>}
      </div>

      <ul className="mt-5 space-y-1.5 text-[14px] leading-5 text-muted-foreground">
        <li>• Only you, looking straight at the camera, head upright</li>
        <li>• Your whole face clear: good light, no sunglasses or face cover</li>
        <li>• A recent photo, from the shoulders up. No side views or poses</li>
      </ul>
      {error && <p role="alert" className="mt-3 rounded-xl bg-red-50 px-3 py-2 text-sm font-medium text-red-700 dark:bg-red-950/30 dark:text-red-300">{refused ? "This photo can't be used. " : ""}{error}</p>}
      <p className="mt-4 flex gap-2 text-[13px] leading-[18px] text-muted-foreground">
        <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-primary" />
        Next, a quick live face scan proves the photo is you. Only your profile picture is kept, for attendance only. The live scan is not saved.
      </p>

      <div className="flex-grow" />
      <div className="mt-6 flex flex-col gap-2">
        {photo ? (<>
          <Button type="button" className={primary} onClick={onConfirm} disabled={busy}>{confirmText}</Button>
          <Button type="button" variant="ghost" className="h-12 w-full rounded-full text-base" onClick={() => gallery.current?.click()} disabled={busy}>Choose another photo</Button>
        </>) : (<>
          <Button type="button" className={primary} onClick={() => camera.current?.click()} disabled={busy}><Camera className="mr-2 h-4 w-4" /> Take a photo</Button>
          <Button type="button" variant="outline" className="h-12 w-full rounded-full text-base" onClick={() => gallery.current?.click()} disabled={busy}><ImagePlus className="mr-2 h-4 w-4" /> Choose from gallery</Button>
        </>)}
        {onSkip && <Button type="button" variant="ghost" className="h-12 w-full rounded-full text-base text-muted-foreground" onClick={onSkip}>Skip for now</Button>}
      </div>
    </div>
  );
}

export type PhotoOutcome = { kind: "added"; url: string | null } | { kind: "skipped" } | { kind: "later" };
type Phase = "pick" | "scan" | "checking" | "added" | "rejected";

/**
 * The whole "add a profile picture" flow: choose photo → live scan → check →
 * result, with retries. `start` jumps straight to the check (Register passes
 * the photo chosen earlier and its own face scan).
 */
export function ProfilePhotoFlow({ id, deviceId, required, start, onFinished, doneText = "Continue" }: {
  id: string;
  deviceId: string;
  required: boolean;
  start?: { photo: string; scan: FaceScanResult };
  onFinished: (o: PhotoOutcome) => void;
  doneText?: string;
}) {
  const [photo, setPhoto] = useState<string | null>(start?.photo ?? null);
  const [scan, setScan] = useState<FaceScanResult | null>(start?.scan ?? null);
  const [phase, setPhase] = useState<Phase>(start ? "checking" : "pick");
  const [reason, setReason] = useState<PhotoReject | null>(null);
  const [url, setUrl] = useState<string | null>(null);
  const [tries, setTries] = useState(0);
  const began = useRef(false);

  async function check(p: string, s: FaceScanResult) {
    setPhase("checking"); setReason(null);
    try {
      if (!s.serverPhoto) { setReason("no_face_scan"); setPhase("rejected"); return; }
      const r = await saveProfilePhoto({ data: { id, device: deviceId, photo: p, live: s.serverPhoto, descriptor: s.descriptor } });
      if (r.ok) { setUrl(r.url); setPhase("added"); return; }
      setReason(r.reason);
    } catch {
      setReason("error");
    }
    setTries((n) => n + 1);
    setPhase("rejected");
  }

  useEffect(() => {
    if (start && !began.current) { began.current = true; check(start.photo, start.scan); }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  if (phase === "pick") {
    return (
      <Section title="Add your profile picture" sub="Your lecturer will see it next to your check-ins.">
        <PhotoPicker photo={photo} onPicked={setPhoto} onConfirm={() => { setScan(null); setPhase("scan"); }}
          confirmText="Use this photo, then scan my face" onSkip={required ? undefined : () => onFinished({ kind: "skipped" })} />
      </Section>
    );
  }

  if (phase === "scan") {
    return (
      <Section title="Now scan your face" sub="This proves the photo is really you. Hold still, then follow the steps.">
        <div className="rounded-[24px] bg-[#121a2b] p-3 text-white">
          <FaceScan onDone={(r) => { setScan(r); if (photo) check(photo, r); }} />
        </div>
        <Button type="button" variant="ghost" className="mt-3 h-12 w-full rounded-full text-base" onClick={() => setPhase("pick")}>Back to photo</Button>
      </Section>
    );
  }

  if (phase === "checking") {
    return (
      <Section title="Checking your photo" sub="Making sure your photo and your live scan show the same person.">
        <div className="mt-10 flex flex-col items-center gap-4 text-center">
          {photo && <img src={photo} alt="" className="h-28 w-28 rounded-full object-cover opacity-80" />}
          <Loader2 className="h-7 w-7 animate-spin text-primary" />
          <p className="max-w-xs text-sm text-muted-foreground">This usually takes a few seconds. If the checker has been asleep, it can take up to a minute.</p>
        </div>
      </Section>
    );
  }

  if (phase === "added") {
    return (
      <Section title="Profile picture added" sub="Your photo matched your live scan.">
        <div className="mt-6 flex flex-col items-center text-center">
          <div className="relative">
            <img src={url ?? photo ?? ""} alt="Your profile picture" className="h-36 w-36 rounded-full object-cover ring-4 ring-primary/30" />
            <span className="absolute -bottom-1 -right-1 flex h-10 w-10 items-center justify-center rounded-full bg-primary text-primary-foreground ring-4 ring-background"><CheckCircle2 className="h-6 w-6" /></span>
          </div>
        </div>
        <div className="flex-grow" />
        <Button type="button" className={`${primary} mt-8`} onClick={() => onFinished({ kind: "added", url })}>{doneText}</Button>
      </Section>
    );
  }

  // Rejected: say why, and offer the right next step
  const r = REJECT[reason ?? "error"];
  const infra = r.next === "wait";
  return (
    <Section title={infra ? "We couldn't check your photo" : "Photo not accepted"} sub={infra ? "This isn't about your photo. The checker didn't answer." : required ? "You need a good photo that matches your face to continue. Try again." : "Try again with a good photo that matches your face."}>
      <div className="mt-2 flex gap-3 rounded-2xl border border-amber-200 bg-amber-50 p-4 text-[15px] leading-6 text-amber-900 dark:border-amber-900 dark:bg-amber-950/30 dark:text-amber-100" role="alert">
        <AlertTriangle className="mt-1 h-5 w-5 shrink-0" />
        <p>{r.text}</p>
      </div>
      {photo && r.next === "photo" && (
        <img src={photo} alt="The photo that wasn't accepted" className="mx-auto mt-5 h-28 w-28 rounded-2xl object-cover opacity-70" />
      )}
      <div className="flex-grow" />
      <div className="mt-8 flex flex-col gap-2">
        {r.next === "photo" && <Button type="button" className={primary} onClick={() => { setPhoto(null); setPhase("pick"); }}><ImagePlus className="mr-2 h-4 w-4" /> Choose another photo</Button>}
        {r.next === "scan" && <Button type="button" className={primary} onClick={() => setPhase("scan")}><ScanFace className="mr-2 h-4 w-4" /> Scan my face again</Button>}
        {infra && photo && scan && <Button type="button" className={primary} onClick={() => check(photo, scan)}><RotateCcw className="mr-2 h-4 w-4" /> Try again</Button>}
        {r.next !== "stop" && r.next !== "photo" && <Button type="button" variant="ghost" className="h-12 w-full rounded-full text-base" onClick={() => { setPhoto(null); setPhase("pick"); }}>Use a different photo</Button>}
        {/* The checker itself is down: never block a student for that */}
        {(infra || !required) && <Button type="button" variant="outline" className="h-12 w-full rounded-full text-base" onClick={() => onFinished({ kind: infra ? "later" : "skipped" })}>{infra ? "Finish now, add my photo later" : "Skip for now"}</Button>}
        {r.next === "stop" && <Button asChild variant="outline" className="h-12 w-full rounded-full text-base"><Link to="/">Back to home</Link></Button>}
        {(r.next === "stop" || tries >= 3) && (
          <Link to="/report" search={{ topic: "face", code: reason ?? undefined, from: "Profile picture" }} className="mt-1 text-center text-sm font-medium text-primary underline-offset-4 hover:underline">Keeps failing? Report it to your lecturer</Link>
        )}
      </div>
    </Section>
  );
}

function Section({ title, sub, children }: { title: string; sub: string; children: React.ReactNode }) {
  return (
    <div className="flex flex-grow flex-col">
      <h1 className="font-display text-[28px] font-bold leading-8 tracking-tight">{title}</h1>
      <p className="mb-4 mt-2 text-base leading-6 text-muted-foreground">{sub}</p>
      {children}
    </div>
  );
}
