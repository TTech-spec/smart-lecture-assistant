import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { useNavigate } from "@tanstack/react-router";
import { AnimatePresence, motion, type Variants } from "framer-motion";
import gsap from "gsap";
import {
  ArrowLeft, ArrowRight, BookOpen, Check, Download, Eye, EyeOff, GraduationCap, Monitor, Moon, Sun, UserCog, X,
} from "lucide-react";
import { PersonCircle, Seal } from "@/components/icons/apple-icons";
import {
  saveDeveloperAccess, submitDeveloperAccessEmail, markOnboardingDone, type ThemeId,
} from "@/lib/dashboard-preferences";
import { changeLecturerPassword } from "@/lib/lecturer-auth";
import { friendlyError } from "@/lib/friendly-error";
import { setAdminDark } from "@/lib/admin-theme";
import { loadLecturerProfile, saveLecturerProfile, shortName, type LecturerProfile } from "@/lib/lecturer-profile";
import { toast } from "sonner";
import type { MaterialAccessType } from "@/lib/materials-store";
import { useInstallPrompt } from "@/hooks/use-install-prompt";
import { IOSInstallHelp } from "@/components/IOSInstallHelp";

interface OnboardingWizardProps {
  /** Kept for the caller; the colour choice is now light or dark. */
  initialTheme?: ThemeId;
  initialDevAccess: boolean;
  initialDevAccessEmail: string | null;
  /** Developers see the access step read-only: only the lecturer can change who gets in. */
  role?: "lecturer" | "developer";
  onClose: () => void;
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const TITLES = [
  { t: "Mr", icon: PersonCircle }, { t: "Mrs", icon: PersonCircle }, { t: "Dr", icon: GraduationCap }, { t: "Prof", icon: Seal },
] as const;
const STEPS = ["name", "ai", "password", "look", "developer", "install", "materials"] as const;
type Mode = "light" | "dark" | "system";

const rules = (p: string) => [
  { ok: p.length >= 8, text: "8+ characters" },
  { ok: /\d/.test(p), text: "A number" },
  { ok: /[^A-Za-z0-9]/.test(p), text: "A symbol" },
];

// Framer Motion: each step slides in from the side it came from, its parts one after another
const stepV: Variants = {
  enter: (d: number) => ({ opacity: 0, x: d * 28 }),
  show: { opacity: 1, x: 0, transition: { duration: 0.45, ease: [0.2, 0.8, 0.2, 1], staggerChildren: 0.07 } },
  leave: (d: number) => ({ opacity: 0, x: d * -28, transition: { duration: 0.18 } }),
};
const itemV: Variants = {
  enter: { opacity: 0, y: 10 },
  show: { opacity: 1, y: 0, transition: { duration: 0.5, ease: [0.2, 0.8, 0.2, 1] } },
};

/** Big square choice card with a dot and a tick when picked. */
function Opt({ on, onClick, icon, label, sub }: { on: boolean; onClick: () => void; icon: ReactNode; label: string; sub?: string }) {
  return (
    <motion.button
      variants={itemV} type="button" onClick={onClick} aria-pressed={on}
      whileHover={{ y: -3 }} whileTap={{ scale: 0.96 }}
      className={`onb-opt relative flex min-h-[112px] flex-col items-center justify-center gap-3 rounded-xl border-[1.5px] p-2.5 text-[14px] font-medium ${on ? "border-[var(--o-ink)]" : "border-transparent"}`}
    >
      <span className={`absolute right-2.5 top-2.5 h-3.5 w-3.5 rounded-full transition-all ${on ? "scale-110 bg-[var(--o-acc)]" : "bg-[var(--o-mute)] opacity-60"}`} />
      {on && <Check className="absolute left-2.5 top-2.5 h-3 w-3" />}
      <motion.span animate={{ scale: on ? 1.1 : 1 }} transition={{ type: "spring", stiffness: 400, damping: 14 }}>{icon}</motion.span>
      <span>{label}</span>
      {sub && <small className="text-center text-[12px] font-normal leading-tight text-[var(--o-mute)]">{sub}</small>}
    </motion.button>
  );
}

/** Text box whose label floats up when you type. */
function Field({ label, value, onChange, type = "text", id, auto, right }: {
  label: string; value: string; onChange: (v: string) => void; type?: string; id: string; auto?: string; right?: ReactNode;
}) {
  return (
    <motion.label variants={itemV} htmlFor={id} className="onb-field relative mb-4 block">
      <input id={id} type={type} value={value} placeholder=" " autoComplete={auto} onChange={(e) => onChange(e.target.value)}
        className="w-full rounded-xl border-[1.5px] border-transparent bg-[var(--o-card)] px-4 pb-2 pt-[22px] text-[17px] text-[var(--o-ink)] outline-none focus:border-[var(--o-ink)]" />
      <span>{label}</span>
      {right}
    </motion.label>
  );
}

export function OnboardingWizard({ initialDevAccess, initialDevAccessEmail, role = "lecturer", onClose }: OnboardingWizardProps) {
  const isDeveloper = role === "developer";
  const navigate = useNavigate();
  const start = loadLecturerProfile();
  const [step, setStep] = useState(0);
  const [dir, setDir] = useState(1);
  const [profile, setProfile] = useState<LecturerProfile>({ ...start, ai: start.ai || "Nova" });
  const [cur, setCur] = useState("");
  const [pw, setPw] = useState("");
  const [pw2, setPw2] = useState("");
  const [see, setSee] = useState(false);
  const [savingPw, setSavingPw] = useState(false);
  const [pwDone, setPwDone] = useState(false);
  const [mode, setMode] = useState<Mode>(() => (typeof localStorage !== "undefined" && localStorage.getItem("att.admin.dark") === "1" ? "dark" : "light"));
  const [devAccess, setDevAccess] = useState(initialDevAccess);
  const [devAccessEmail, setDevAccessEmail] = useState(initialDevAccessEmail);
  const [devEmailInput, setDevEmailInput] = useState(initialDevAccessEmail || "");
  const [submittingDevEmail, setSubmittingDevEmail] = useState(false);
  const [materialsChoice, setMaterialsChoice] = useState<"yes" | "no" | null>(null);
  const [materialsAccessType, setMaterialsAccessType] = useState<MaterialAccessType>("free");
  const { canPromptInstall, isIOS, installed, promptInstall } = useInstallPrompt();
  const [showIOSHelp, setShowIOSHelp] = useState(false);
  const [done, setDone] = useState(false);
  const [said, setSaid] = useState("");

  const root = useRef<HTMLDivElement>(null);
  const fill = useRef<HTMLDivElement>(null);
  const orb = useRef<HTMLDivElement>(null);
  const ring = useRef<SVGSVGElement>(null);
  const key = STEPS[step];
  const who = shortName(profile);
  const dark = mode === "dark" || (mode === "system" && typeof matchMedia !== "undefined" && matchMedia("(prefers-color-scheme: dark)").matches);
  const strong = rules(pw).filter((r) => r.ok).length;
  const pwTyped = cur || pw || pw2;
  const pwOk = pw.length >= 8 && strong >= 2 && pw === pw2 && cur.length > 0;

  // GSAP: the green line between the step circles grows to the current step
  useLayoutEffect(() => {
    if (!fill.current) return;
    gsap.to(fill.current, { width: `calc((100% - 36px) * ${step / (STEPS.length - 1)})`, duration: 0.6, ease: "power2.inOut" });
  }, [step]);

  // GSAP: the assistant's orb floats, pulses a ring and flashes when it "speaks"
  useLayoutEffect(() => {
    if (key !== "ai" || done || !orb.current) return;
    const mm = gsap.matchMedia();
    const ctx = gsap.context(() => {
      mm.add("(prefers-reduced-motion: no-preference)", () => {
        gsap.fromTo(".onb-orb", { scale: 0.6, opacity: 0 }, { scale: 1, opacity: 1, duration: 0.9, ease: "back.out(1.6)" });
        gsap.to(".onb-orb-float", { y: -10, duration: 3, ease: "sine.inOut", repeat: -1, yoyo: true });
        gsap.fromTo(".onb-spark", { xPercent: -180 }, { xPercent: 180, duration: 1.8, ease: "sine.inOut", repeat: -1, yoyo: true });
      });
    }, orb.current);
    return () => { ctx.revert(); mm.revert(); };
  }, [key, done]);

  // The assistant says hello, typed out letter by letter, and its ring pulses
  useEffect(() => {
    if (key !== "ai" || done) return;
    const n = profile.ai.trim();
    const msg = n ? `Hi${who ? " " + who : ""}, I'm ${n}.` : "";
    let i = 0;
    setSaid("");
    if (orb.current) gsap.fromTo(orb.current.querySelector(".onb-ring2"), { scale: 0.9, opacity: 0.9 }, { scale: 1.3, opacity: 0, duration: 0.9, ease: "power2.out" });
    if (!msg) return;
    const t = setInterval(() => { i += 1; setSaid(msg.slice(0, i)); if (i >= msg.length) clearInterval(t); }, 28);
    return () => clearInterval(t);
  }, [key, done, profile.ai, who]);

  // GSAP: the done screen draws its circle, then the tick
  useLayoutEffect(() => {
    if (!done || !ring.current) return;
    const c = ring.current.querySelector("circle")!, p = ring.current.querySelector("path")!;
    for (const el of [c, p]) { const L = el.getTotalLength(); gsap.set(el, { strokeDasharray: L, strokeDashoffset: L }); }
    gsap.timeline().to(c, { strokeDashoffset: 0, duration: 0.9, ease: "power2.inOut" }).to(p, { strokeDashoffset: 0, duration: 0.45, ease: "power2.out" });
  }, [done]);

  function pickMode(m: Mode) {
    setMode(m);
    const d = m === "dark" || (m === "system" && matchMedia("(prefers-color-scheme: dark)").matches);
    setAdminDark(d);
  }

  async function handleInstallClick() {
    if (canPromptInstall) { await promptInstall(); return; }
    if (isIOS) setShowIOSHelp(true);
  }

  async function toggleDevAccess() {
    const next = !devAccess;
    setDevAccess(next);
    const r = await saveDeveloperAccess(next);
    if (!r.ok) { setDevAccess(!next); toast.error(r.message); return; }
    toast.success(next ? "Developer access enabled." : "Developer access disabled. The developer can no longer sign in.");
  }

  async function submitDevEmail() {
    const email = devEmailInput.trim();
    if (!EMAIL_RE.test(email)) { toast.error("Enter a valid email address."); return; }
    setSubmittingDevEmail(true);
    const r = await submitDeveloperAccessEmail(email);
    setSubmittingDevEmail(false);
    if (r.ok) {
      setDevAccessEmail(r.email);
      setDevAccess(true);
      toast.success(r.accountExists
        ? `Developer access granted to ${email}. They can sign in now.`
        : `Developer access granted to ${email}. Tell them to open the admin sign-in page and tap "Create your developer login".`, { duration: 9000 });
    } else {
      toast.error(r.message);
    }
  }

  function go(n: number) {
    setDir(n >= step ? 1 : -1);
    setStep(n);
  }

  async function next() {
    if (key === "name" || key === "ai") saveLecturerProfile(profile);
    if (key === "password" && pwTyped && !pwDone) {
      if (!pwOk) return;
      setSavingPw(true);
      try {
        await changeLecturerPassword(cur, pw);
        setPwDone(true);
        toast.success("Password updated.");
      } catch (err) {
        toast.error(friendlyError(err, "Could not change password."));
        setSavingPw(false);
        return;
      }
      setSavingPw(false);
    }
    if (step < STEPS.length - 1) go(step + 1);
    else { saveLecturerProfile(profile); markOnboardingDone(); setDone(true); }
  }

  function close(goToMaterials = false) {
    markOnboardingDone();
    onClose();
    if (goToMaterials) navigate({ to: "/admin/materials", search: { accessType: materialsAccessType } });
  }

  const canNext =
    key === "name" ? profile.name.trim().length > 1 :
    key === "ai" ? profile.ai.trim().length > 0 :
    key === "password" ? !pwTyped || pwDone || pwOk :
    true;
  const nextLabel =
    key === "password" && !pwTyped && !pwDone ? "Skip for now" :
    key === "password" && pwTyped && !pwDone ? (savingPw ? "Saving…" : "Save password") :
    step === STEPS.length - 1 ? "Finish" : "Next";
  const h1 = "text-[clamp(24px,5vw,30px)] font-semibold leading-tight tracking-[-0.01em] mb-2";
  const d = "mb-6 text-[15px] text-[var(--o-mute)]";
  const ic = "h-11 w-11";

  return (
    <div ref={root} role="dialog" aria-modal="true" aria-label="Set up your dashboard"
      className={`onb fixed inset-0 z-50 overflow-y-auto ${dark ? "" : "onb-light"} ${key === "ai" && !done ? "onb-ai" : ""}`}>
      <div aria-hidden className="onb-blob onb-blob-a" />
      <div aria-hidden className="onb-blob onb-blob-b" />
      <div aria-hidden className="onb-aiglow" />
      <button type="button" onClick={() => close()} aria-label="Close setup"
        className="fixed right-4 top-4 z-10 flex h-10 w-10 items-center justify-center rounded-full bg-[var(--o-card)] text-[var(--o-mute)] hover:text-[var(--o-ink)]">
        <X className="h-4 w-4" />
      </button>

      <div className="relative grid min-h-full place-items-center px-4 py-10 sm:px-[5vw]">
        <div className="relative z-[1] w-full max-w-[520px]">
          {!done && (
            <div className="relative mx-auto mb-11 flex max-w-[380px] items-center justify-between" aria-label={`Step ${step + 1} of ${STEPS.length}`}>
              <div className="absolute left-[18px] right-[18px] top-1/2 h-[3px] -translate-y-1/2 rounded bg-[var(--o-card2)]" />
              <div ref={fill} className="absolute left-[18px] top-1/2 h-[3px] w-0 -translate-y-1/2 rounded bg-[var(--o-acc)]" />
              {STEPS.map((s, i) => (
                <button key={s} type="button" onClick={() => i < step && go(i)} disabled={i > step} aria-label={`Step ${i + 1}`}
                  className={`onb-dot relative grid h-[38px] w-[38px] place-items-center rounded-full text-[14px] font-medium ${i < step ? "is-done" : i === step ? "is-now" : ""}`}>
                  {i < step ? <Check className="h-4 w-4" /> : i + 1}
                </button>
              ))}
            </div>
          )}

          <div className="flex min-h-[440px] flex-col">
            <AnimatePresence mode="wait" custom={dir}>
              <motion.div key={done ? "done" : key} custom={dir} variants={stepV} initial="enter" animate="show" exit="leave"
                className={`flex flex-1 flex-col ${key === "ai" && !done ? "items-center text-center" : ""} ${done ? "items-center justify-center text-center" : ""}`}>

                {done ? (
                  <>
                    <svg ref={ring} className="mx-auto mb-6 mt-2 h-[88px] w-[88px]" viewBox="0 0 100 100" fill="none" stroke="var(--o-acc)" strokeWidth="4" strokeLinecap="round">
                      <circle cx="50" cy="50" r="45" /><path d="M32 51l12 12 24-26" />
                    </svg>
                    <motion.h1 variants={itemV} className={h1}>You're all set{who ? `, ${who}` : ""}</motion.h1>
                    <motion.p variants={itemV} className={d}>Your AI assistant {profile.ai.trim() || "Nova"} is ready when you are.</motion.p>
                    <div className="flex-1" />
                    <motion.button variants={itemV} whileTap={{ scale: 0.97 }} type="button" onClick={() => close(materialsChoice === "yes")}
                      className="onb-next mt-7 flex min-h-[50px] w-full items-center justify-center gap-2.5 rounded-full text-[16px] font-semibold">
                      {materialsChoice === "yes" ? "Set up materials" : "Open dashboard"} <ArrowRight className="h-[18px] w-[18px]" />
                    </motion.button>
                  </>
                ) : key === "name" ? (
                  <>
                    <motion.h1 variants={itemV} className={h1}>What should we call you?</motion.h1>
                    <motion.p variants={itemV} className={d}>Students see this on the check-in page and in messages.</motion.p>
                    <div className="mb-6 grid grid-cols-2 gap-3.5 sm:grid-cols-4">
                      {TITLES.map(({ t, icon: I }) => (
                        <Opt key={t} on={profile.title === t} onClick={() => setProfile({ ...profile, title: t })} icon={<I className={ic} />} label={t} />
                      ))}
                    </div>
                    <Field id="onb-name" label="Full name" auto="name" value={profile.name} onChange={(v) => setProfile({ ...profile, name: v })} />
                  </>
                ) : key === "ai" ? (
                  <>
                    <div ref={orb} className="relative mx-auto -mb-5 -mt-4 aspect-square w-[min(260px,66vw)]">
                      <div className="onb-orb-float absolute inset-0">
                        <img src="/nova-orb-green.webp" alt="" className="onb-orb h-full w-full rounded-full object-cover" />
                        <i className="onb-spark" />
                        <i className="onb-ring2" />
                      </div>
                    </div>
                    <motion.h1 variants={itemV} className={`${h1} mt-6`}>What do you want to call your AI assistant?</motion.h1>
                    <motion.p variants={itemV} className={`${d} !mb-5`}>It helps you read reports and answer questions.</motion.p>
                    <motion.label variants={itemV} className="onb-glow mb-3.5 block w-full">
                      <span className="onb-glow-line" aria-hidden />
                      <input value={profile.ai} maxLength={20} placeholder="Type a name, e.g. Nova" autoComplete="off" aria-label="AI assistant's name"
                        onChange={(e) => setProfile({ ...profile, ai: e.target.value })}
                        className="relative block w-full rounded-[14px] border-0 bg-[#141228] px-[18px] py-4 text-center text-[19px] font-medium text-[#f3f6ff] caret-[#2dd4bf] outline-none placeholder:text-[#7d7f99]" />
                    </motion.label>
                    <p className="mb-1 min-h-[26px] text-[16px] text-[#a9f5ec]" aria-live="polite">{said}{said && <span className="onb-cur" />}</p>
                  </>
                ) : key === "password" ? (
                  <>
                    <motion.h1 variants={itemV} className={h1}>{pwDone ? "Password saved" : "Create your password"}</motion.h1>
                    <motion.p variants={itemV} className={d}>{pwDone ? "Use it with your email next time you sign in." : "You'll use it with your email to sign in. Already happy with yours? Skip this."}</motion.p>
                    {!pwDone && (
                      <>
                        <Field id="onb-cur" type="password" auto="current-password" label="Current password" value={cur} onChange={setCur} />
                        <Field id="onb-pw" type={see ? "text" : "password"} auto="new-password" label="New password" value={pw} onChange={setPw}
                          right={<button type="button" onClick={(e) => { e.preventDefault(); setSee(!see); }} aria-label={see ? "Hide password" : "Show password"}
                            className="absolute right-2 top-1/2 grid h-11 w-11 -translate-y-1/2 place-items-center text-[var(--o-mute)]">{see ? <EyeOff className="h-5 w-5" /> : <Eye className="h-5 w-5" />}</button>} />
                        <motion.div variants={itemV} className="-mt-2 mb-2.5 flex gap-1.5">
                          {[1, 2, 3].map((i) => (
                            <b key={i} className="h-[3px] flex-1 rounded transition-colors duration-300"
                              style={{ background: i <= strong ? ["", "#ff6b6b", "#ffb020", "var(--o-acc)"][strong] : "var(--o-card2)" }} />
                          ))}
                        </motion.div>
                        <motion.ul variants={itemV} className="mb-5 flex flex-wrap gap-x-4 gap-y-1.5 text-[14px] text-[var(--o-mute)]">
                          {rules(pw).map((r) => (
                            <li key={r.text} className={`flex items-center gap-1.5 transition-colors ${r.ok ? "text-[var(--o-ink)]" : ""}`}>
                              <i className={`h-2 w-2 rounded-full transition-colors ${r.ok ? "bg-[var(--o-acc)]" : "bg-[var(--o-card2)]"}`} />{r.text}
                            </li>
                          ))}
                        </motion.ul>
                        <Field id="onb-pw2" type={see ? "text" : "password"} auto="new-password" label={pw2 && pw === pw2 ? "Passwords match" : "Type it again"} value={pw2} onChange={setPw2} />
                      </>
                    )}
                    {pwDone && <motion.span variants={itemV} className="grid h-16 w-16 place-items-center rounded-full bg-[var(--o-acc)] text-[var(--o-on)]"><Check className="h-8 w-8" /></motion.span>}
                  </>
                ) : key === "look" ? (
                  <>
                    <motion.h1 variants={itemV} className={h1}>Light or dark?</motion.h1>
                    <motion.p variants={itemV} className={d}>The screen changes as you tap.</motion.p>
                    <div className="grid grid-cols-2 gap-3.5 sm:grid-cols-3">
                      <Opt on={mode === "light"} onClick={() => pickMode("light")} icon={<Sun className={ic} />} label="Light" />
                      <Opt on={mode === "dark"} onClick={() => pickMode("dark")} icon={<Moon className={ic} />} label="Dark" />
                      <Opt on={mode === "system"} onClick={() => pickMode("system")} icon={<Monitor className={ic} />} label="Match my device" />
                    </div>
                  </>
                ) : key === "developer" ? (
                  <>
                    <motion.h1 variants={itemV} className={h1}>{isDeveloper ? "Developer access" : "Let your developer in?"}</motion.h1>
                    <motion.p variants={itemV} className={d}>
                      {isDeveloper
                        ? "You're signed in with the developer login. Only the lecturer can switch this on or off or change the email."
                        : "Your developer gets their own login, not yours. Switch it off any time to lock them out."}
                    </motion.p>
                    <div className="grid grid-cols-2 gap-3.5">
                      <Opt on={devAccess} onClick={() => !isDeveloper && !devAccess && toggleDevAccess()} icon={<UserCog className={ic} />} label="Yes, let them in" />
                      <Opt on={!devAccess} onClick={() => !isDeveloper && devAccess && toggleDevAccess()} icon={<X className={ic} />} label="No" />
                    </div>
                    <AnimatePresence>
                      {devAccess && !isDeveloper && (
                        <motion.div initial={{ opacity: 0, height: 0 }} animate={{ opacity: 1, height: "auto" }} exit={{ opacity: 0, height: 0 }} className="overflow-hidden">
                          <div className="pt-5">
                            <Field id="onb-dev" type="email" auto="off" label="Developer's email" value={devEmailInput} onChange={setDevEmailInput} />
                            <button type="button" onClick={submitDevEmail} disabled={submittingDevEmail}
                              className="min-h-[44px] rounded-full bg-[var(--o-card)] px-5 text-[15px] font-semibold disabled:opacity-50">
                              {submittingDevEmail ? "Saving…" : "Let this email in"}
                            </button>
                            {devAccessEmail && <p className="mt-3 text-[14px] text-[var(--o-mute)]">Can sign in now: <b className="text-[var(--o-ink)]">{devAccessEmail}</b></p>}
                          </div>
                        </motion.div>
                      )}
                    </AnimatePresence>
                  </>
                ) : key === "install" ? (
                  <>
                    <motion.h1 variants={itemV} className={h1}>Put Attendly on your phone?</motion.h1>
                    <motion.p variants={itemV} className={d}>It opens like an app, with no browser bar.</motion.p>
                    <motion.div variants={itemV} className="flex flex-col items-center rounded-2xl bg-[var(--o-card)] px-6 py-8 text-center">
                      {installed ? (
                        <><span className="grid h-16 w-16 place-items-center rounded-full bg-[var(--o-acc)] text-[var(--o-on)]"><Check className="h-8 w-8" /></span><p className="mt-3 text-[17px] font-semibold">Already on this device</p></>
                      ) : canPromptInstall || isIOS ? (
                        <>
                          <span className="grid h-16 w-16 place-items-center rounded-[18px] bg-[#0f3d2e] text-white"><Seal className="h-9 w-9" /></span>
                          <p className="mt-3 text-[17px] font-semibold">Attendly</p>
                          <button type="button" onClick={handleInstallClick} className="onb-next mt-5 flex min-h-[46px] items-center gap-2 rounded-full px-6 text-[15px] font-semibold">
                            <Download className="h-4 w-4" /> Install
                          </button>
                        </>
                      ) : (
                        <><Monitor className="h-10 w-10 text-[var(--o-mute)]" /><p className="mt-3 text-[15px] text-[var(--o-mute)]">This browser can't install apps. Chrome, Edge and most phones can, so you can skip this for now.</p></>
                      )}
                    </motion.div>
                  </>
                ) : (
                  <>
                    <motion.h1 variants={itemV} className={h1}>Share study materials?</motion.h1>
                    <motion.p variants={itemV} className={d}>Notes, past questions, slides or videos. You choose if each one is free or paid.</motion.p>
                    <div className="grid grid-cols-2 gap-3.5">
                      <Opt on={materialsChoice === "yes"} onClick={() => setMaterialsChoice("yes")} icon={<BookOpen className={ic} />} label="Yes, set it up" />
                      <Opt on={materialsChoice === "no"} onClick={() => setMaterialsChoice("no")} icon={<X className={ic} />} label="Not now" />
                    </div>
                    <AnimatePresence>
                      {materialsChoice === "yes" && (
                        <motion.div initial={{ opacity: 0, height: 0 }} animate={{ opacity: 1, height: "auto" }} exit={{ opacity: 0, height: 0 }} className="overflow-hidden">
                          <p className="mb-2.5 mt-6 text-[15px] font-medium">Should students pay?</p>
                          <div className="flex flex-wrap gap-2" role="radiogroup" aria-label="Should students pay?">
                            {(["free", "paid"] as const).map((k) => (
                              <button key={k} type="button" role="radio" aria-checked={materialsAccessType === k} onClick={() => setMaterialsAccessType(k)}
                                className={`onb-chip min-h-10 rounded-full border-[1.5px] px-4 text-[14px] font-medium ${materialsAccessType === k ? "is-on border-[var(--o-ink)]" : "border-transparent"}`}>
                                {k === "free" ? "Free" : "Students pay to unlock"}
                              </button>
                            ))}
                          </div>
                        </motion.div>
                      )}
                    </AnimatePresence>
                  </>
                )}

                {!done && (
                  <>
                    <div className="flex-1" />
                    <div className="mt-7 grid w-full grid-cols-2 gap-4 self-stretch">
                      <motion.button whileTap={{ scale: 0.97 }} type="button" onClick={() => go(Math.max(0, step - 1))} aria-label="Back"
                        className={`onb-back group flex min-h-[50px] items-center justify-center rounded-full ${step === 0 ? "invisible" : ""}`}>
                        <ArrowLeft className="h-5 w-5 transition-transform group-hover:-translate-x-1.5" />
                      </motion.button>
                      <motion.button whileTap={{ scale: 0.97 }} type="button" onClick={next} disabled={!canNext || savingPw}
                        className="onb-next group flex min-h-[50px] items-center justify-center gap-2.5 rounded-full text-[16px] font-semibold disabled:cursor-not-allowed disabled:opacity-35">
                        {nextLabel}<ArrowRight className="h-[18px] w-[18px] transition-transform group-hover:translate-x-1" />
                      </motion.button>
                    </div>
                  </>
                )}
              </motion.div>
            </AnimatePresence>
          </div>
          {!done && step === 0 && (
            <button type="button" onClick={() => close()} className="mx-auto mt-6 block text-[13px] text-[var(--o-mute)] underline-offset-4 hover:underline">Skip setup</button>
          )}
        </div>
      </div>
      <IOSInstallHelp open={showIOSHelp} onClose={() => setShowIOSHelp(false)} />
    </div>
  );
}
