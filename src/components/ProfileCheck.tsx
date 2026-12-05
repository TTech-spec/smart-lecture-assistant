import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Link } from "@tanstack/react-router";
import { ArrowRight, CheckCircle2, IdCard, Loader2, ScanFace, SearchX, X } from "lucide-react";
import { Input } from "@/components/ui/input";
import { LEVELS, setMyGender, setMyLevel } from "@/lib/profile-server";
import { addMyMatric, fetchSettingsFromSupabase, getDeviceId, lookupProfileLive, type ProfileCheckResult } from "@/lib/attendance-store";

type View =
  | { kind: "ask" }
  | { kind: "found"; p: ProfileCheckResult }
  | { kind: "missing"; id: string }
  | { kind: "off" };

/**
 * "Check my profile" on the home page. Everything is read live from the
 * database on every check (nothing is kept on the phone), and only the
 * student's name and department are shown.
 */
export function ProfileCheck({ onClose }: { onClose: () => void }) {
  const [view, setView] = useState<View>({ kind: "ask" });
  const [id, setId] = useState("");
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
      // The lecturer may have switched it off since the page loaded
      const s = await fetchSettingsFromSupabase();
      if (s && !s.profileCheckEnabled) { setView({ kind: "off" }); return; }
      const p = await lookupProfileLive(n);
      setView(p ? { kind: "found", p } : { kind: "missing", id: n });
    } catch {
      setErr("Couldn't reach the server. Check your connection and try again.");
    } finally {
      setBusy(false);
    }
  }

  function again() { setView({ kind: "ask" }); setErr(null); setTimeout(() => inputRef.current?.focus(), 50); }

  return createPortal(
    <div className="fixed inset-0 z-[80] flex items-end justify-center sm:items-center" role="dialog" aria-modal="true" aria-labelledby="pc-title">
      <button type="button" aria-label="Close" onClick={onClose} className="absolute inset-0 bg-[#0f1626]/50" />
      <div className="relative max-h-[92dvh] w-full max-w-md overflow-y-auto rounded-t-3xl bg-background px-5 pb-[max(1.5rem,env(safe-area-inset-bottom))] pt-3 shadow-2xl sm:rounded-3xl sm:pt-5">
        <div className="mx-auto mb-3 h-1.5 w-10 rounded-full bg-border sm:hidden" />
        <button type="button" onClick={onClose} aria-label="Close" className="absolute right-3 top-3 rounded-full p-2 text-muted-foreground hover:bg-secondary">
          <X className="h-5 w-5" />
        </button>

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

        {view.kind === "off" && (
          <div className="py-4 text-center">
            <h2 id="pc-title" className="font-display text-xl font-bold">Profile check is off</h2>
            <p className="mt-1.5 text-sm text-muted-foreground">Your lecturer has switched this off for now. You can still sign your attendance as usual.</p>
            <button type="button" onClick={onClose} className="mt-5 h-12 w-full rounded-full bg-foreground text-[15px] font-semibold text-background">OK</button>
          </div>
        )}

        {view.kind === "found" && (
          <Found p={view.p} onAgain={again} onClose={onClose}
            onRefresh={async () => { const p = await lookupProfileLive(view.p.key).catch(() => null); if (p) setView({ kind: "found", p }); }} />
        )}
      </div>
    </div>,
    document.body,
  );
}

function Found({ p, onAgain, onClose, onRefresh }: { p: ProfileCheckResult; onAgain: () => void; onClose: () => void; onRefresh: () => Promise<void> }) {
  const todo = Number(p.needsGender) + Number(p.needsLevel) + Number(p.needsMatric) + Number(!p.hasFace);
  // Gender and level are compulsory: the other steps open once both are in
  const locked = p.needsGender || p.needsLevel;
  const lockWhy = p.needsGender && p.needsLevel ? "Choose your gender and level first." : p.needsGender ? "Choose your gender first." : "Choose your level first.";
  const initials = p.fullName.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]).join("").toUpperCase();
  let n = 0;
  return (
    <div>
      <div className="flex items-center gap-3 rounded-2xl border bg-card p-3.5 pr-10">
        <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-full bg-accent font-display text-lg font-bold text-primary">{initials || "?"}</div>
        <div className="min-w-0">
          <h2 id="pc-title" className="truncate font-display text-lg font-bold">{p.fullName}</h2>
          <p className="truncate text-sm text-muted-foreground">{p.department || "Department not set"}</p>
        </div>
      </div>

      {todo > 0 ? (
        <p className="mt-4 text-sm font-semibold">{todo === 1 ? "1 thing to finish" : `${todo} things to finish`}</p>
      ) : (
        <div className="mt-3 space-y-2">
          {["On your lecturer's list", "Gender and level added", "Matric number added", "Face added"].map((t) => (
            <p key={t} className="flex items-center gap-2.5 rounded-xl border bg-card px-3 py-2.5 text-sm"><CheckCircle2 className="h-5 w-5 text-primary" /> {t}</p>
          ))}
          <p className="pt-1 text-center text-sm text-muted-foreground">You're all set. Nothing else to do.</p>
        </div>
      )}

      {/* Gender is compulsory: the other steps open once it's chosen */}
      {p.needsGender && <GenderBox n={++n} id={p.key} onSaved={onRefresh} />}

      {p.needsLevel && <LevelBox n={++n} id={p.key} onSaved={onRefresh} />}

      {p.needsMatric && (locked ? <Locked n={++n} title="Add your matric number" why={lockWhy} /> : <MatricBox n={++n} id={p.key} onSaved={onRefresh} />)}

      {!p.hasFace && locked && <Locked n={++n} title="Add your face" why={lockWhy} />}
      {!p.hasFace && !locked && (
        <div className="mt-3 rounded-2xl border-[1.5px] border-amber-300 bg-amber-50 p-3.5 dark:border-amber-700 dark:bg-amber-900/20">
          <p className="flex items-center gap-2 font-semibold"><Num n={++n} tone="amber" /> Add your face</p>
          <p className="mt-1 text-[13px] text-amber-900 dark:text-amber-200">So your check-ins are matched to you. It takes about 30 seconds: hold still, then turn your head.</p>
          <Link to="/face" search={{ id: p.key }} onClick={onClose}
            className="mt-3 flex h-11 w-full items-center justify-center gap-1.5 rounded-full bg-primary text-[15px] font-semibold text-primary-foreground">
            <ScanFace className="h-4 w-4" /> Add my face now
          </Link>
        </div>
      )}

      {todo === 0 && (
        <Link to="/me" onClick={onClose} className="mt-4 flex h-12 w-full items-center justify-center gap-1.5 rounded-full bg-foreground text-[15px] font-semibold text-background">
          See my check-ins <ArrowRight className="h-4 w-4" />
        </Link>
      )}
      <button type="button" onClick={onAgain} className="mt-2 h-11 w-full rounded-full text-sm text-muted-foreground hover:bg-secondary">
        {todo > 0 ? "Not you? Check another number" : "Check another number"}
      </button>
    </div>
  );
}

function Locked({ n, title, why }: { n: number; title: string; why: string }) {
  return (
    <div className="mt-3 rounded-2xl border border-dashed p-3.5 opacity-70">
      <p className="flex items-center gap-2 font-semibold text-muted-foreground"><Num n={n} tone="grey" /> {title}</p>
      <p className="mt-1 text-[13px] text-muted-foreground">{why}</p>
    </div>
  );
}

const GENDER_ERROR: Record<string, string> = {
  not_found: "We couldn't find your record. Check your number and try again.",
  already_set: "It's already on file. Ask your lecturer if it's wrong.",
  not_configured: "This can't be saved right now. Tell your lecturer (server key missing).",
  error: "Couldn't save it. Try again.",
};

function GenderBox({ n, id, onSaved }: { n: number; id: string; onSaved: () => Promise<void> }) {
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
    <div className="mt-3 rounded-2xl border-[1.5px] border-violet-300 bg-violet-50 p-3.5 dark:border-violet-800 dark:bg-violet-950/30">
      <p className="flex items-center gap-2 font-semibold"><Num n={n} tone="violet" /> Choose your gender <span className="text-xs font-semibold text-red-700 dark:text-red-400">Required</span></p>
      <p className="mt-1 text-[13px] text-violet-950 dark:text-violet-200">Your lecturer's list doesn't have it yet. You can only choose once.</p>
      <div role="radiogroup" aria-label="Gender" className="mt-3 grid grid-cols-2 gap-2">
        {(["male", "female"] as const).map((v) => (
          <button key={v} type="button" role="radio" aria-checked={g === v} onClick={() => { setG(v); setErr(null); }}
            className={`h-11 rounded-full border-[1.5px] text-[15px] font-semibold transition ${g === v ? "border-foreground bg-foreground text-background" : "border-violet-300 bg-background dark:border-violet-700"}`}>
            {v === "male" ? "Male" : "Female"}
          </button>
        ))}
      </div>
      {err && <p className="mt-2 text-[13px] font-medium text-red-700 dark:text-red-400" role="alert">{err}</p>}
      <button type="button" onClick={save} disabled={busy || !g}
        className="mt-2 flex h-11 w-full items-center justify-center rounded-full bg-primary text-[15px] font-semibold text-primary-foreground disabled:opacity-50">
        {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : "Save gender"}
      </button>
    </div>
  );
}

function LevelBox({ n, id, onSaved }: { n: number; id: string; onSaved: () => Promise<void> }) {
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
    <div className="mt-3 rounded-2xl border-[1.5px] border-violet-300 bg-violet-50 p-3.5 dark:border-violet-800 dark:bg-violet-950/30">
      <p className="flex items-center gap-2 font-semibold"><Num n={n} tone="violet" /> Choose your level <span className="text-xs font-semibold text-red-700 dark:text-red-400">Required</span></p>
      <p className="mt-1 text-[13px] text-violet-950 dark:text-violet-200">Your lecturer's list doesn't have it yet. You can only choose once.</p>
      <div role="radiogroup" aria-label="Level" className="mt-3 grid grid-cols-3 gap-2">
        {LEVELS.map((v) => (
          <button key={v} type="button" role="radio" aria-checked={lv === v} onClick={() => { setLv(v); setErr(null); }}
            className={`h-11 rounded-full border-[1.5px] text-[15px] font-semibold transition ${lv === v ? "border-foreground bg-foreground text-background" : "border-violet-300 bg-background dark:border-violet-700"}`}>
            {v}
          </button>
        ))}
      </div>
      {err && <p className="mt-2 text-[13px] font-medium text-red-700 dark:text-red-400" role="alert">{err}</p>}
      <button type="button" onClick={save} disabled={busy || !lv}
        className="mt-2 flex h-11 w-full items-center justify-center rounded-full bg-primary text-[15px] font-semibold text-primary-foreground disabled:opacity-50">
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

function MatricBox({ n, id, onSaved }: { n: number; id: string; onSaved: () => Promise<void> }) {
  const [open, setOpen] = useState(false);
  const [a, setA] = useState("");
  const [b, setB] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const clean = (v: string) => v.toUpperCase().replace(/\s+/g, "");

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setErr(null);
    if (clean(a).length < 5) return setErr("Enter your matric number.");
    if (clean(a) !== clean(b)) return setErr("The two numbers don't match.");
    setBusy(true);
    try { await addMyMatric(id, a, getDeviceId()); await onSaved(); }
    catch (e2) { setErr(e2 instanceof Error ? e2.message : "Couldn't save it. Try again."); }
    finally { setBusy(false); }
  }

  return (
    <div className="mt-3 rounded-2xl border-[1.5px] border-blue-300 bg-blue-50 p-3.5 dark:border-blue-800 dark:bg-blue-950/30">
      <p className="flex items-center gap-2 font-semibold"><Num n={n} tone="blue" /> Add your matric number</p>
      {!open ? (
        <>
          <p className="mt-1 text-[13px] text-blue-950 dark:text-blue-200">You're on the list with your UTME number only. Add your matric number so your records stay together.</p>
          <button type="button" onClick={() => setOpen(true)}
            className="mt-3 flex h-11 w-full items-center justify-center gap-1.5 rounded-full bg-foreground text-[15px] font-semibold text-background">
            <IdCard className="h-4 w-4" /> Add matric number
          </button>
        </>
      ) : (
        <form onSubmit={save} className="mt-2 space-y-2">
          <Input value={a} onChange={(e) => setA(e.target.value)} autoFocus autoCapitalize="characters" spellCheck={false} placeholder="Matric number" aria-label="Matric number" className="h-11 rounded-lg bg-background font-mono text-[15px]" />
          <Input value={b} onChange={(e) => setB(e.target.value)} autoCapitalize="characters" spellCheck={false} placeholder="Type it again" aria-label="Type it again" className="h-11 rounded-lg bg-background font-mono text-[15px]" />
          {err && <p className="text-[13px] font-medium text-red-700 dark:text-red-400" role="alert">{err}</p>}
          <div className="flex gap-2 pt-1">
            <button type="button" onClick={() => { setOpen(false); setErr(null); }} className="h-10 rounded-full px-3 text-[13px] text-muted-foreground hover:bg-background">Cancel</button>
            <button type="submit" disabled={busy} className="flex h-10 flex-1 items-center justify-center rounded-full bg-foreground text-[13px] font-semibold text-background disabled:opacity-60">
              {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : "Save matric number"}
            </button>
          </div>
          <p className="text-[11.5px] text-blue-950/70 dark:text-blue-200/70">Type it twice so a typo can't slip in. Works on the phone you check in with.</p>
        </form>
      )}
    </div>
  );
}
