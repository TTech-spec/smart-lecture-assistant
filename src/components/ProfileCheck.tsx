import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Link } from "@tanstack/react-router";
import { ArrowRight, Camera, CheckCircle2, Loader2, ScanFace, SearchX, X } from "lucide-react";
import { Input } from "@/components/ui/input";
import { preloadFaceModels } from "@/lib/face";
import { getMyFaceStatus, LEVELS, setMyGender, setMyLevel } from "@/lib/profile-server";
import { profilePhotoStatus } from "@/lib/profile-photo-server";
import { toast } from "sonner";
import { NearNumber, type Near } from "@/components/NearNumber";
import { findNearNumber } from "@/lib/number-fix-server";
import { addMyMatric, looksLikeUtme, UTME_NOT_MATRIC, getDeviceId, lookupProfileLive, type ProfileCheckResult } from "@/lib/attendance-store";

type View =
  | { kind: "ask" }
  | { kind: "loading" }
  | { kind: "found"; p: ProfileCheckResult }
  | { kind: "missing"; id: string }
  | { kind: "near"; id: string; near: Near }
  | { kind: "off" };

/**
 * "Check my profile" on the home page. Everything is read live from the
 * database on every check (nothing is kept on the phone), and only the
 * student's name and department are shown.
 */
export function ProfileCheck({ onClose, startId, fromRegister }: {
  onClose: () => void;
  /** Open straight on this number's profile (the Register page does this when the number is already on file). */
  startId?: string;
  fromRegister?: boolean;
}) {
  const [view, setView] = useState<View>(startId ? { kind: "loading" } : { kind: "ask" });
  const [id, setId] = useState(startId ?? "");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    window.addEventListener("keydown", onKey);
    document.body.style.overflow = "hidden";
    return () => { window.removeEventListener("keydown", onKey); document.body.style.overflow = ""; };
  }, [onClose]);

  async function check(e?: React.FormEvent, number = id) {
    e?.preventDefault();
    setErr(null);
    const n = number.trim();
    if (n.length < 5) { setErr("Enter your matric number or UTME reg number."); inputRef.current?.focus(); return; }
    setBusy(true);
    try {
      const p = await lookupWithFace(n);
      setView(p ? { kind: "found", p } : await notFound(n));
    } catch {
      setErr("Couldn't reach the server. Check your connection and try again.");
    } finally {
      setBusy(false);
    }
  }

  // Opened with a number already typed (from Register): look it up straight away
  const opened = useRef(false);
  useEffect(() => {
    if (!startId || opened.current) return;
    opened.current = true;
    lookupWithFace(startId.trim())
      .then(async (p) => setView(p ? { kind: "found", p } : await notFound(startId.trim())))
      .catch(() => { setView({ kind: "ask" }); setErr("Couldn't reach the server. Check your connection and try again."); });
  }, [startId]);

  function again() { setView({ kind: "ask" }); setErr(null); setTimeout(() => inputRef.current?.focus(), 50); }

  return createPortal(
    <div className="fixed inset-0 z-[80] flex items-end justify-center sm:items-center" role="dialog" aria-modal="true" aria-labelledby="pc-title">
      <button type="button" aria-label="Close" onClick={onClose} className="absolute inset-0 bg-[#0f1626]/50" />
      <div className="relative max-h-[92dvh] w-full max-w-md overflow-y-auto rounded-t-3xl bg-background px-5 pb-[max(1.5rem,env(safe-area-inset-bottom))] pt-3 shadow-2xl sm:rounded-3xl sm:pt-5">
        <div className="mx-auto mb-3 h-1.5 w-10 rounded-full bg-border sm:hidden" />
        <button type="button" onClick={onClose} aria-label="Close" className="absolute right-3 top-3 rounded-full p-2 text-muted-foreground hover:bg-secondary">
          <X className="h-5 w-5" />
        </button>

        {view.kind === "loading" && (
          <div className="flex flex-col items-center py-10 text-center" data-testid="pc-loading">
            <Loader2 className="h-7 w-7 animate-spin text-primary" />
            <h2 id="pc-title" className="mt-3 font-display text-lg font-bold">Checking your profile</h2>
          </div>
        )}

        {view.kind === "ask" && (
          <form onSubmit={check} noValidate>
            <h2 id="pc-title" className="pr-8 font-display text-[22px] font-bold">Check your profile</h2>
            <p className="mt-1 text-sm text-muted-foreground">See if you're on your lecturer's list, and what's still missing.</p>
            <label htmlFor="pc-id" className="mt-5 block text-sm font-semibold">Matric number or UTME reg number</label>
            <Input id="pc-id" ref={inputRef} autoFocus value={id} onChange={(e) => { setId(e.target.value); setErr(null); }}
              autoCapitalize="characters" autoComplete="off" spellCheck={false} placeholder="e.g. CSC/2026/014"
              className="mt-1.5 h-12 rounded-xl font-mono text-base tracking-wide" />
            <p className="mt-1.5 text-xs text-muted-foreground">No matric number yet? Use your UTME (JAMB) reg number.</p>
            {err && <p className="mt-2 text-sm font-medium text-destructive" role="alert">{err}</p>}
            <button type="submit" disabled={busy}
              className="mt-5 flex h-12 w-full items-center justify-center gap-1.5 rounded-full bg-foreground text-[15px] font-semibold text-background transition active:scale-[0.98] disabled:opacity-60">
              {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <>Check <ArrowRight className="h-4 w-4" /></>}
            </button>
            <p className="mt-4 text-center text-xs text-muted-foreground">Not on a list yet? <Link to="/register" className="font-semibold text-primary">Register instead</Link></p>
          </form>
        )}

        {view.kind === "missing" && (
          <form onSubmit={check} noValidate className="text-center">
            <div className="mx-auto mt-2 flex h-14 w-14 items-center justify-center rounded-full bg-red-100 text-red-700 dark:bg-red-900/30 dark:text-red-300"><SearchX className="h-7 w-7" /></div>
            <h2 id="pc-title" className="mt-3 break-words font-display text-xl font-bold">We couldn't find {view.id}</h2>
            <p className="mt-1.5 text-sm text-muted-foreground">Check the number for typos. If your lecturer hasn't added you yet, register once instead.</p>
            <Input ref={inputRef} value={id} onChange={(e) => { setId(e.target.value); setErr(null); }} autoCapitalize="characters" spellCheck={false}
              aria-label="Matric number or UTME reg number" className="mt-4 h-12 rounded-xl text-center font-mono text-base tracking-wide" />
            {err && <p className="mt-2 text-sm font-medium text-destructive" role="alert">{err}</p>}
            <button type="submit" disabled={busy} className="mt-3 flex h-12 w-full items-center justify-center rounded-full bg-foreground text-[15px] font-semibold text-background disabled:opacity-60">
              {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : "Try again"}
            </button>
            <Link to="/register" className="mt-2 flex h-12 w-full items-center justify-center rounded-full border text-[15px] font-semibold">Register instead</Link>
          </form>
        )}

        {view.kind === "near" && (
          <NearNumber typed={view.id} near={view.near} deviceId={getDeviceId()}
            onNotMe={() => setView({ kind: "missing", id: view.id })}
            onFixed={async (key) => {
              setView({ kind: "loading" });
              const p = await lookupWithFace(key).catch(() => null);
              if (p) { setId(key); setView({ kind: "found", p }); } else { setId(key); again(); }
            }} />
        )}

        {view.kind === "off" && (
          <div className="py-4 text-center">
            <h2 id="pc-title" className="font-display text-xl font-bold">Profile check is off</h2>
            <p className="mt-1.5 text-sm text-muted-foreground">Your lecturer has switched this off for now. You can still sign your attendance as usual.</p>
            <button type="button" onClick={onClose} className="mt-5 h-12 w-full rounded-full bg-foreground text-[15px] font-semibold text-background">OK</button>
          </div>
        )}

        {view.kind === "found" && (
          <Found p={view.p} onAgain={fromRegister ? onClose : again} onClose={onClose} fromRegister={!!fromRegister}
            onRefresh={async () => { const p = await lookupWithFace(view.p.key).catch(() => null); if (p) setView({ kind: "found", p }); }} />
        )}
      </div>
    </div>,
    document.body,
  );
}

/** Not on file: is there exactly one record a single character away (a JAMB number typed with one digit missing, extra or wrong)? */
async function notFound(id: string): Promise<View> {
  const r = await findNearNumber({ data: { id, device: getDeviceId() } }).catch(() => null);
  return r?.ok && r.near ? { kind: "near", id, near: r.near } : { kind: "missing", id };
}

/** The profile, plus whether the face on file came from an uploaded photo (then it must be verified live). */
async function lookupWithFace(id: string): Promise<ProfileCheckResult | null> {
  const p = await lookupProfileLive(id);
  if (!p) return p;
  const [face, photo] = await Promise.all([
    p.hasFace ? getMyFaceStatus({ data: { id: p.key } }).catch(() => null) : null,
    profilePhotoStatus({ data: { id: p.key } }).catch(() => null),
  ]);
  if (face?.ok && face.face === "confirm") p.faceFromUpload = true;
  if (photo?.ok) { p.hasPhoto = photo.has && !photo.reverify; p.photoReverify = photo.reverify; } // asked for a new one = not done yet
  return p;
}

type Step = "gender" | "level" | "matric" | "face" | "photo";
const STEP_TITLE: Record<Step, string> = { gender: "Choose your gender", level: "Choose your level", matric: "Add your matric number", face: "Verify your face", photo: "Add your profile picture" };

/**
 * One step per screen. Gender and level can't be skipped; the matric number
 * can be added later. Each screen re-reads the profile after saving.
 */
function Found({ p, onAgain, onClose, onRefresh, fromRegister }: { p: ProfileCheckResult; onAgain: () => void; onClose: () => void; onRefresh: () => Promise<void>; fromRegister: boolean }) {
  const needed: Step[] = [
    ...(p.needsGender ? ["gender" as const] : []),
    ...(p.needsLevel ? ["level" as const] : []),
    // The face scan comes before the matric number: it links this phone to the
    // student, and a matric number can only be saved from the linked phone.
    ...(!p.hasFace || p.faceFromUpload ? ["face" as const] : []),
    // After the face: the profile page asks for the photo too (/face does both)
    ...(p.hasPhoto === false && p.hasFace && !p.faceFromUpload ? ["photo" as const] : []),
    ...(p.needsMatric ? ["matric" as const] : []),
  ];
  const [total] = useState(needed.length);          // steps when the check started
  // A face scan is coming: load the face reader now so it's ready when they get there
  const faceComing = needed.includes("face");
  useEffect(() => { if (faceComing) preloadFaceModels({ strong: true }); }, [faceComing]);
  const [started, setStarted] = useState(false);
  const [later, setLater] = useState<Step[]>([]);    // only the matric number can wait
  const [hasMatric, setHasMatric] = useState(false);  // answered "Yes, I have one": show the boxes
  const left = needed.filter((s) => !later.includes(s));
  const step = started ? left[0] : undefined;
  const title = (s: Step) => (s === "photo" && p.photoReverify ? "Re-verify your profile picture" : STEP_TITLE[s]);
  const initials = p.fullName.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]).join("").toUpperCase();

  const header = (small: boolean) => (
    <div className={`flex items-center gap-3 rounded-2xl border bg-card pr-10 ${small ? "p-2.5" : "p-3.5"}`}>
      <div className={`flex shrink-0 items-center justify-center rounded-full bg-accent font-display font-bold text-primary ${small ? "h-9 w-9 text-sm" : "h-12 w-12 text-lg"}`}>{initials || "?"}</div>
      <div className="min-w-0">
        <h2 id="pc-title" className={`truncate font-display font-bold ${small ? "text-base" : "text-lg"}`}>{p.fullName}</h2>
        <p className="truncate text-sm text-muted-foreground">{p.department || "Department not set"}</p>
      </div>
    </div>
  );

  // Screen: one step
  if (step) {
    const at = total - left.length + 1;
    return (
      <div>
        {header(true)}
        <div className="mt-4 flex items-center justify-between text-xs font-semibold text-muted-foreground">
          <span>Step {Math.min(at, total)} of {total}</span>
          {(step === "gender" || step === "level") && <span className="text-red-700 dark:text-red-400">Required</span>}
        </div>
        <div className="mt-1.5 flex gap-1">
          {Array.from({ length: total }, (_, i) => <span key={i} className={`h-1.5 flex-1 rounded-full ${i < at ? "bg-primary" : "bg-secondary"}`} />)}
        </div>
        <h3 className="mt-4 font-display text-xl font-bold">{step === "matric" && !hasMatric ? "Do you have a matric number?" : title(step)}</h3>

        {step === "gender" && <GenderBox id={p.key} onSaved={onRefresh} />}
        {step === "level" && <LevelBox id={p.key} onSaved={onRefresh} />}
        {step === "matric" && !hasMatric && (
          <div data-testid="matric-ask">
            <p className="mt-1 text-sm text-muted-foreground">Your school gives you a matric number after admission. If you don't have it yet, that's fine: you can keep using your JAMB number.</p>
            <div className="mt-4 grid grid-cols-2 gap-2">
              <button type="button" onClick={() => setHasMatric(true)} className="h-12 rounded-full bg-primary text-[15px] font-semibold text-primary-foreground">Yes, I have it</button>
              <button type="button" onClick={() => { setLater((l) => [...l, "matric"]); toast.info("No problem. You can add your matric number later from Check my profile."); }} className="h-12 rounded-full border bg-card text-[15px] font-semibold">No, not yet</button>
            </div>
          </div>
        )}
        {step === "matric" && hasMatric && (
          <>
            <MatricBox id={p.key} onSaved={onRefresh} />
            <button type="button" onClick={() => setLater((l) => [...l, "matric"])} className="mt-1 h-11 w-full rounded-full text-sm font-medium text-muted-foreground hover:bg-secondary">
              I'll add it later
            </button>
          </>
        )}
        {step === "face" && (
          <>
            <p className="mt-1 text-sm text-muted-foreground">{p.faceFromUpload
              ? "We need to confirm it's really you. Scan your face and we'll compare it with the picture on file. It takes about 30 seconds: hold still, then turn your head."
              : "Your lecturer doesn't have a face for you that check-ins can be matched to. Scan your face once: it takes about 30 seconds, hold still, then turn your head."}</p>
            <Link to="/face" search={{ id: p.key }} onClick={onClose}
              className="mt-5 flex h-12 w-full items-center justify-center gap-1.5 rounded-full bg-primary text-[15px] font-semibold text-primary-foreground">
              <ScanFace className="h-4 w-4" /> Verify my face now
            </Link>
            <button type="button" onClick={onClose} className="mt-1 h-11 w-full rounded-full text-sm font-medium text-muted-foreground hover:bg-secondary">Later</button>
          </>
        )}
        {step === "photo" && (
          <>
            <p className="mt-1 text-sm text-muted-foreground">{p.photoReverify
              ? "Your picture isn't clear enough. Take a new one: only you, face straight, in good light. A quick live face scan then proves it's you."
              : "Add a photo of yourself. A quick live face scan proves it's you. Your lecturer sees it next to your check-ins."}</p>
            <Link to="/profile-photo" search={{ id: p.key }} onClick={onClose}
              className="mt-5 flex h-12 w-full items-center justify-center gap-1.5 rounded-full bg-primary text-[15px] font-semibold text-primary-foreground">
              <Camera className="h-4 w-4" /> {p.photoReverify ? "Re-verify my profile picture" : "Add my profile picture"}
            </Link>
            <button type="button" onClick={onClose} className="mt-1 h-11 w-full rounded-full text-sm font-medium text-muted-foreground hover:bg-secondary">Later</button>
          </>
        )}
        {(step === "gender" || step === "level") && (
          <button type="button" onClick={onAgain} className="mt-1 h-11 w-full rounded-full text-sm text-muted-foreground hover:bg-secondary">{fromRegister ? "Not you? Change the number" : "Not you? Check another number"}</button>
        )}
      </div>
    );
  }

  // Screen: overview before starting, or the end
  const done = left.length === 0;
  return (
    <div>
      {fromRegister && (
        <div className="mb-3 pr-10" data-testid="pc-already">
          <p className="font-display text-xl font-bold">{needed.length > 0 && !started ? "You're already registered" : "You're all set"}</p>
          <p className="mt-0.5 text-sm text-muted-foreground">{needed.length > 0 && !started
            ? `No need to register again. Just ${needed.length === 1 ? "1 thing" : `${needed.length} things`} left on your profile.`
            : "You are already registered. No need to register again."}</p>
        </div>
      )}
      {header(false)}
      {!started && needed.length > 0 ? (
        <>
          <p className="mt-4 text-sm font-semibold">{needed.length === 1 ? "1 thing to finish" : `${needed.length} things to finish`}</p>
          <ol className="mt-2 space-y-2">
            {needed.map((s, i) => (
              <li key={s} className="flex items-center gap-2.5 rounded-xl border bg-card px-3 py-2.5 text-sm">
                <Num n={i + 1} tone={s === "gender" || s === "level" ? "violet" : s === "matric" ? "blue" : "amber"} /> {title(s)}
                {(s === "gender" || s === "level") && <span className="ml-auto text-xs font-semibold text-red-700 dark:text-red-400">Required</span>}
              </li>
            ))}
          </ol>
          <button type="button" onClick={() => setStarted(true)}
            className="mt-5 flex h-12 w-full items-center justify-center gap-1.5 rounded-full bg-foreground text-[15px] font-semibold text-background">
            {fromRegister ? "Finish now" : "Start"} <ArrowRight className="h-4 w-4" />
          </button>
          <button type="button" onClick={onAgain} className="mt-2 h-11 w-full rounded-full text-sm text-muted-foreground hover:bg-secondary">{fromRegister ? "Not you? Change the number" : "Not you? Check another number"}</button>
        </>
      ) : (
        <>
          <div className="mt-3 space-y-2">
            {[["On your lecturer's list", true], ["Gender and level added", true], ["Matric number added", !later.includes("matric")], ["Face verified", true], ...(p.hasPhoto !== undefined ? [["Profile picture added", p.hasPhoto]] : [])].map(([t, ok]) => (
              <p key={t as string} className="flex items-center gap-2.5 rounded-xl border bg-card px-3 py-2.5 text-sm">
                {ok ? <CheckCircle2 className="h-5 w-5 text-primary" /> : <span className="h-5 w-5 rounded-full border-2 border-dashed border-blue-400" />} {t}{!ok && <span className="ml-auto text-xs text-muted-foreground">Later</span>}
              </p>
            ))}
            <p className="pt-1 text-center text-sm text-muted-foreground">{done && !later.length ? "You're all set. Nothing else to do." : "Done for now. When you get your matric number, open Check my profile and add it."}</p>
          </div>
          <Link to={fromRegister ? "/attendance" : "/me"} onClick={onClose} className="mt-4 flex h-12 w-full items-center justify-center gap-1.5 rounded-full bg-foreground text-[15px] font-semibold text-background">
            {fromRegister ? "Sign my attendance" : "See my check-ins"} <ArrowRight className="h-4 w-4" />
          </Link>
          <button type="button" onClick={onAgain} className="mt-2 h-11 w-full rounded-full text-sm text-muted-foreground hover:bg-secondary">{fromRegister ? "Not you? Change the number" : "Check another number"}</button>
        </>
      )}
    </div>
  );
}

const GENDER_ERROR: Record<string, string> = {
  not_found: "We couldn't find your record. Check your number and try again.",
  already_set: "It's already on file. Ask your lecturer if it's wrong.",
  not_configured: "This can't be saved right now. Tell your lecturer (server key missing).",
  error: "Couldn't save it. Try again.",
};

function GenderBox({ id, onSaved }: { id: string; onSaved: () => Promise<void> }) {
  const [g, setG] = useState<"male" | "female" | "">("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  async function save() {
    if (!g) return setErr("Choose Male or Female.");
    setErr(null); setBusy(true);
    try {
      const r = await setMyGender({ data: { id, gender: g } });
      if (!r.ok) { setErr(GENDER_ERROR[r.reason] ?? GENDER_ERROR.error); return; }
      await onSaved();
    } catch { setErr("Couldn't reach the server. Check your connection and try again."); }
    finally { setBusy(false); }
  }

  return (
    <div>
      <p className="mt-1 text-sm text-muted-foreground">Your lecturer's list doesn't have it yet. You can only choose once, so pick carefully.</p>
      <div role="radiogroup" aria-label="Gender" className="mt-4 grid grid-cols-2 gap-2">
        {(["male", "female"] as const).map((v) => (
          <button key={v} type="button" role="radio" aria-checked={g === v} onClick={() => { setG(v); setErr(null); }}
            className={`h-12 rounded-full border-[1.5px] text-[15px] font-semibold transition ${g === v ? "border-foreground bg-foreground text-background" : "border-border bg-card"}`}>
            {v === "male" ? "Male" : "Female"}
          </button>
        ))}
      </div>
      {err && <p className="mt-2 text-[13px] font-medium text-red-700 dark:text-red-400" role="alert">{err}</p>}
      <button type="button" onClick={save} disabled={busy || !g}
        className="mt-5 flex h-12 w-full items-center justify-center rounded-full bg-primary text-[15px] font-semibold text-primary-foreground disabled:opacity-50">
        {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : "Save gender"}
      </button>
    </div>
  );
}

function LevelBox({ id, onSaved }: { id: string; onSaved: () => Promise<void> }) {
  const [lv, setLv] = useState<(typeof LEVELS)[number] | "">("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  async function save() {
    if (!lv) return setErr("Choose your level.");
    setErr(null); setBusy(true);
    try {
      const r = await setMyLevel({ data: { id, level: lv } });
      if (!r.ok) { setErr(GENDER_ERROR[r.reason] ?? GENDER_ERROR.error); return; }
      await onSaved();
    } catch { setErr("Couldn't reach the server. Check your connection and try again."); }
    finally { setBusy(false); }
  }

  return (
    <div>
      <p className="mt-1 text-sm text-muted-foreground">Your lecturer's list doesn't have it yet. You can only choose once, so pick carefully.</p>
      <div role="radiogroup" aria-label="Level" className="mt-4 grid grid-cols-3 gap-2">
        {LEVELS.map((v) => (
          <button key={v} type="button" role="radio" aria-checked={lv === v} onClick={() => { setLv(v); setErr(null); }}
            className={`h-12 rounded-full border-[1.5px] text-[15px] font-semibold transition ${lv === v ? "border-foreground bg-foreground text-background" : "border-border bg-card"}`}>
            {v}
          </button>
        ))}
      </div>
      {err && <p className="mt-2 text-[13px] font-medium text-red-700 dark:text-red-400" role="alert">{err}</p>}
      <button type="button" onClick={save} disabled={busy || !lv}
        className="mt-5 flex h-12 w-full items-center justify-center rounded-full bg-primary text-[15px] font-semibold text-primary-foreground disabled:opacity-50">
        {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : lv ? `Save ${lv} level` : "Save level"}
      </button>
    </div>
  );
}

function Num({ n, tone }: { n: number; tone: "blue" | "amber" | "violet" | "grey" }) {
  return (
    <span className={`inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-xs font-bold ${tone === "blue" ? "bg-blue-200 text-blue-900 dark:bg-blue-900/50 dark:text-blue-200" : tone === "violet" ? "bg-violet-200 text-violet-900 dark:bg-violet-900/60 dark:text-violet-100" : tone === "grey" ? "bg-secondary text-muted-foreground" : "bg-amber-200 text-amber-900 dark:bg-amber-800/60 dark:text-amber-100"}`}>{n}</span>
  );
}

function MatricBox({ id, onSaved }: { id: string; onSaved: () => Promise<void> }) {
  const [a, setA] = useState("");
  const [b, setB] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const clean = (v: string) => v.toUpperCase().replace(/\s+/g, "");

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setErr(null);
    if (clean(a).length < 5) return setErr("Enter your matric number.");
    // A UTME number in the matric box: say so first, before anything about the second box
    if (looksLikeUtme(a, id) || looksLikeUtme(b, id)) return setErr(UTME_NOT_MATRIC);
    if (!clean(b)) return setErr("Type your matric number again in the second box.");
    if (clean(a) !== clean(b)) return setErr("The two matric numbers don't match. Check both boxes.");
    setBusy(true);
    try { await addMyMatric(id, a, getDeviceId()); await onSaved(); }
    catch (e2) { setErr(e2 instanceof Error ? e2.message : "Couldn't save it. Try again."); }
    finally { setBusy(false); }
  }

  return (
    <div>
      <p className="mt-1 text-sm text-muted-foreground">You're on the list with your UTME number only. Add your matric number so your records stay together.</p>
      <form onSubmit={save} className="mt-4 space-y-2">
        <p className="text-[11px] font-extrabold uppercase tracking-widest text-muted-foreground">UTME reg only</p>
        <p data-testid="utme-sign" className="!mt-1 flex h-12 items-center justify-between gap-2 rounded-xl border border-dashed bg-secondary/60 px-3 font-mono text-[15px] text-muted-foreground"><span className="truncate">{id.toUpperCase()}</span><span className="shrink-0 font-sans text-xs font-semibold">Already saved</span></p>
        <p data-testid="matric-sign" className="!mt-4 inline-flex rounded-md bg-amber-300 px-2 py-1 text-[12px] font-extrabold uppercase tracking-widest text-amber-950">Matric number only</p>
        <p className="!mt-1 text-xs font-medium text-amber-800 dark:text-amber-300">Do not type your UTME reg number in the boxes below.</p>
        <Input value={a} onChange={(e) => setA(e.target.value)} autoFocus autoCapitalize="characters" spellCheck={false} placeholder="Matric number" aria-label="Matric number" className="h-12 rounded-xl bg-card font-mono text-[15px]" />
        <Input value={b} onChange={(e) => setB(e.target.value)} autoCapitalize="characters" spellCheck={false} placeholder="Type your matric number again" aria-label="Type your matric number again" className="h-12 rounded-xl bg-card font-mono text-[15px]" />
        {err && <p className="text-[13px] font-medium text-red-700 dark:text-red-400" role="alert">{err}</p>}
        <button type="submit" disabled={busy} className="!mt-4 flex h-12 w-full items-center justify-center rounded-full bg-primary text-[15px] font-semibold text-primary-foreground disabled:opacity-60">
          {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : "Save matric number"}
        </button>
        <p className="text-center text-xs text-muted-foreground">Type it twice so a typo can't slip in. Works on the phone you check in with.</p>
      </form>
    </div>
  );
}
