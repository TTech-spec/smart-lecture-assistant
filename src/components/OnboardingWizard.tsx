import { useLayoutEffect, useRef, useState } from "react";
import { friendlyError } from "@/lib/friendly-error";
import { useNavigate } from "@tanstack/react-router";
import { AnimatePresence, motion, type Variants } from "framer-motion";
import gsap from "gsap";
import {
  Palette, UserCog, BookOpen, Check, X, Download, Monitor, ChevronLeft, KeyRound,
  GraduationCap, Mail, Sparkles, ShieldCheck, Smartphone,
} from "lucide-react";
import { Antenna, FaceScan, FlagFill, Seal } from "@/components/icons/apple-icons";
import {
  DASHBOARD_THEMES, saveDashboardTheme, saveDeveloperAccess, submitDeveloperAccessEmail,
  markOnboardingDone, type ThemeId,
} from "@/lib/dashboard-preferences";
import { changeLecturerPassword } from "@/lib/lecturer-auth";
import { toast } from "sonner";
import type { MaterialAccessType } from "@/lib/materials-store";
import { useInstallPrompt } from "@/hooks/use-install-prompt";
import { IOSInstallHelp } from "@/components/IOSInstallHelp";

/** The steps, each with the big symbol and words shown on the green side. */
const STEPS = [
  { key: "welcome", label: "Welcome", icon: Seal, hero: "Welcome to Attendly", sub: "Attendance that checks itself, so you can teach." },
  { key: "theme", label: "Look", icon: Palette, hero: "Make it yours", sub: "Pick the colours for your dashboard." },
  { key: "access", label: "Access", icon: ShieldCheck, hero: "You stay in control", sub: "Decide who else can sign in." },
  { key: "install", label: "Install", icon: Smartphone, hero: "One tap away", sub: "Open Attendly like an app on any device." },
  { key: "materials", label: "Materials", icon: BookOpen, hero: "Help them prepare", sub: "Share notes and past questions with your class." },
] as const;

const FEATURES = [
  { icon: Antenna, title: "Live check-in", text: "A class code that changes every 30 seconds and a QR for the projector." },
  { icon: FaceScan, title: "Face and location checks", text: "Only students in the hall, with their own face, get marked." },
  { icon: FlagFill, title: "Nothing slips through", text: "Anything unusual waits in To review for your decision." },
  { icon: Sparkles, title: "Nova, your assistant", text: "Ask about absences, exports or reports and Nova builds the answer." },
];

interface OnboardingWizardProps {
  initialTheme: ThemeId;
  initialDevAccess: boolean;
  initialDevAccessEmail: string | null;
  /** Developers see the access step read-only: only the lecturer can change who gets in. */
  role?: "lecturer" | "developer";
  onClose: () => void;
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

// Framer Motion: each step slides in from the side it came from; its rows follow one after another
const page: Variants = {
  enter: (dir: number) => ({ opacity: 0, x: dir * 40 }),
  show: { opacity: 1, x: 0, transition: { type: "spring", stiffness: 260, damping: 28, staggerChildren: 0.06, delayChildren: 0.05 } },
  leave: (dir: number) => ({ opacity: 0, x: dir * -40, transition: { duration: 0.18 } }),
};
const item: Variants = {
  enter: { opacity: 0, y: 14 },
  show: { opacity: 1, y: 0, transition: { type: "spring", stiffness: 320, damping: 30 } },
};

/** Apple-style on/off switch. */
function Switch({ on, disabled, label, onToggle }: { on: boolean; disabled?: boolean; label: string; onToggle: () => void }) {
  return (
    <button
      type="button" role="switch" aria-checked={on} aria-label={label} disabled={disabled} onClick={onToggle}
      className={`flex h-[31px] w-[51px] shrink-0 items-center rounded-full p-[2px] transition-colors disabled:opacity-50 ${on ? "justify-end bg-[#34c759]" : "justify-start bg-[#e5e5ea] dark:bg-[#39393d]"}`}
    >
      <motion.span layout transition={{ type: "spring", stiffness: 600, damping: 35 }} className="h-[27px] w-[27px] rounded-full bg-white shadow-[0_2px_4px_rgba(0,0,0,0.2)]" />
    </button>
  );
}

/** Green side: the step's symbol with GSAP motion (pop in, rings, drifting lights). */
function Hero({ step }: { step: number }) {
  const root = useRef<HTMLDivElement>(null);
  const s = STEPS[step];
  useLayoutEffect(() => {
    const el = root.current;
    if (!el) return;
    const mm = gsap.matchMedia();
    const ctx = gsap.context(() => {
      mm.add("(prefers-reduced-motion: no-preference)", () => {
        gsap.timeline()
          .fromTo(".hero-tile", { scale: 0.4, rotate: -25, opacity: 0 }, { scale: 1, rotate: 0, opacity: 1, duration: 0.7, ease: "back.out(1.8)" })
          .fromTo(".hero-word", { yPercent: 110, opacity: 0 }, { yPercent: 0, opacity: 1, duration: 0.55, ease: "power3.out", stagger: 0.05 }, "-=0.45")
          .fromTo(".hero-sub", { y: 10, opacity: 0 }, { y: 0, opacity: 1, duration: 0.45, ease: "power2.out" }, "-=0.3");
        gsap.fromTo(".hero-ring", { scale: 0.7, opacity: 0.55 }, { scale: 1.6, opacity: 0, duration: 2.6, ease: "power1.out", repeat: -1, stagger: 0.85 });
        gsap.utils.toArray<HTMLElement>(".hero-dot").forEach((d, i) => {
          gsap.to(d, { x: gsap.utils.random(-28, 28), y: gsap.utils.random(-36, 36), opacity: gsap.utils.random(0.25, 0.8), duration: gsap.utils.random(3, 6), ease: "sine.inOut", repeat: -1, yoyo: true, delay: i * 0.15 });
        });
      });
    }, el);
    return () => { ctx.revert(); mm.revert(); };
  }, [step]);
  const Icon = s.icon;
  return (
    <div ref={root} className="relative flex h-full flex-col justify-between overflow-hidden p-7 text-white sm:p-9">
      {Array.from({ length: 14 }).map((_, i) => (
        <span key={i} aria-hidden className="hero-dot absolute h-1.5 w-1.5 rounded-full bg-[#4ade80]/60"
          style={{ left: `${(i * 37) % 92 + 4}%`, top: `${(i * 53) % 88 + 6}%` }} />
      ))}
      <div className="relative flex items-center gap-2 text-[15px] font-semibold">
        <Seal className="h-5 w-5" /> Attendly
      </div>
      <div className="relative my-8 flex justify-center sm:my-0">
        <div className="relative flex h-32 w-32 items-center justify-center sm:h-40 sm:w-40">
          <span aria-hidden className="hero-ring absolute inset-0 rounded-[36px] border border-white/40" />
          <span aria-hidden className="hero-ring absolute inset-0 rounded-[36px] border border-white/40" />
          <span aria-hidden className="hero-ring absolute inset-0 rounded-[36px] border border-white/40" />
          <div className="hero-tile relative flex h-full w-full items-center justify-center rounded-[36px] bg-white/12 shadow-[inset_0_1px_0_rgba(255,255,255,0.25)] backdrop-blur">
            <Icon className="h-14 w-14 sm:h-[72px] sm:w-[72px]" />
          </div>
        </div>
      </div>
      <div className="relative">
        <h2 className="text-[28px] font-bold leading-tight tracking-[-0.02em] sm:text-[34px]">
          {s.hero.split(" ").map((w, i) => (
            <span key={i} className="mr-[0.25em] inline-block overflow-hidden align-bottom"><span className="hero-word inline-block">{w}</span></span>
          ))}
        </h2>
        <p className="hero-sub mt-2 text-[15px] leading-snug text-white/75">{s.sub}</p>
      </div>
    </div>
  );
}

export function OnboardingWizard({ initialTheme, initialDevAccess, initialDevAccessEmail, role = "lecturer", onClose }: OnboardingWizardProps) {
  const isDeveloper = role === "developer";
  const navigate = useNavigate();
  const [step, setStep] = useState(0);
  const [dir, setDir] = useState(1);
  const [selectedTheme, setSelectedTheme] = useState<ThemeId>(initialTheme);
  const [devAccess, setDevAccess] = useState(initialDevAccess);
  const [devAccessEmail, setDevAccessEmail] = useState(initialDevAccessEmail);
  const [devEmailInput, setDevEmailInput] = useState(initialDevAccessEmail || "");
  const [submittingDevEmail, setSubmittingDevEmail] = useState(false);
  const [materialsChoice, setMaterialsChoice] = useState<"yes" | "no" | null>(null);
  const [materialsAccessType, setMaterialsAccessType] = useState<MaterialAccessType>("free");
  const { canPromptInstall, isIOS, installed, promptInstall } = useInstallPrompt();
  const [showIOSHelp, setShowIOSHelp] = useState(false);

  function go(n: number) {
    setDir(n >= step ? 1 : -1);
    setStep(n);
  }

  async function handleInstallClick() {
    if (canPromptInstall) {
      await promptInstall();
      return;
    }
    if (isIOS) setShowIOSHelp(true);
  }

  function pickTheme(id: ThemeId) {
    setSelectedTheme(id);
    saveDashboardTheme(id);
  }

  async function toggleDevAccess() {
    const next = !devAccess;
    setDevAccess(next);
    const r = await saveDeveloperAccess(next);
    if (!r.ok) {
      setDevAccess(!next);
      toast.error(r.message);
      return;
    }
    toast.success(next ? "Developer access enabled." : "Developer access disabled. The developer can no longer sign in.");
  }

  async function submitDevEmail() {
    const email = devEmailInput.trim();
    if (!EMAIL_RE.test(email)) {
      toast.error("Enter a valid email address.");
      return;
    }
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

  async function changePassword() {
    const current = prompt("Enter current password:");
    if (current == null) return;
    const next = prompt("Enter a new password (min 8 characters):");
    if (next == null) return;
    try {
      await changeLecturerPassword(current, next);
      toast.success("Password updated.");
    } catch (err) {
      toast.error(friendlyError(err, "Could not change password."));
    }
  }

  function finish(goToMaterials: boolean) {
    markOnboardingDone();
    onClose();
    if (goToMaterials) {
      navigate({ to: "/admin/materials", search: { accessType: materialsAccessType } });
    }
  }

  function next() {
    if (step < STEPS.length - 1) go(step + 1);
    else finish(false);
  }

  function back() {
    go(Math.max(0, step - 1));
  }

  const last = step === STEPS.length - 1;
  const row = "flex items-center gap-3 rounded-2xl bg-[#f2f2f7] p-4 dark:bg-[#2c2c2e]";
  const tile = "flex h-10 w-10 shrink-0 items-center justify-center rounded-xl";
  const choice = (on: boolean) => `rounded-2xl p-4 text-left transition-colors ${on ? "bg-[#0f3d2e] text-white" : "bg-[#f2f2f7] hover:bg-[#e8e8ed] dark:bg-[#2c2c2e]"}`;

  return (
    <motion.div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-3 backdrop-blur-md sm:p-6"
      role="dialog" aria-modal="true" aria-label="Quick setup"
      initial={{ opacity: 0 }} animate={{ opacity: 1 }}
    >
      <motion.div
        initial={{ opacity: 0, scale: 0.92, y: 30 }}
        animate={{ opacity: 1, scale: 1, y: 0 }}
        transition={{ type: "spring", stiffness: 220, damping: 26 }}
        className="relative grid max-h-[94vh] w-full max-w-[920px] overflow-hidden rounded-[32px] bg-card text-foreground shadow-[0_40px_120px_rgba(0,0,0,0.35)] md:grid-cols-[minmax(0,5fr)_minmax(0,7fr)]"
      >
        <div className="hidden bg-[#0f3d2e] md:block"><Hero step={step} /></div>

        <div className="flex max-h-[94vh] min-h-0 flex-col">
          <div className="flex items-center justify-between px-6 pt-6 sm:px-8">
            <div className="flex items-center gap-1.5" aria-label={`Step ${step + 1} of ${STEPS.length}`}>
              {STEPS.map((s, i) => (
                <button key={s.key} type="button" onClick={() => go(i)} aria-label={s.label} className="relative h-2 rounded-full bg-[#e5e5ea] dark:bg-[#3a3a3c]" style={{ width: i === step ? 28 : 8, transition: "width .35s cubic-bezier(.2,.8,.2,1)" }}>
                  {i <= step && <motion.span layoutId={i === step ? "dot-on" : undefined} className="absolute inset-0 rounded-full bg-[#0f3d2e] dark:bg-[#4ade80]" />}
                </button>
              ))}
            </div>
            <button type="button" onClick={() => { markOnboardingDone(); onClose(); }} aria-label="Close setup"
              className="flex h-8 w-8 items-center justify-center rounded-full bg-[#f2f2f7] text-[#6e6e73] transition-colors hover:text-foreground dark:bg-[#2c2c2e]">
              <X className="h-3.5 w-3.5" />
            </button>
          </div>

          {/* On phones the green side is hidden, so its title shows here */}
          <div className="flex items-center gap-3 px-6 pt-5 md:hidden">
            <span className="flex h-11 w-11 items-center justify-center rounded-2xl bg-[#0f3d2e] text-white">{(() => { const I = STEPS[step].icon; return <I className="h-6 w-6" />; })()}</span>
            <div><p className="text-[17px] font-bold">{STEPS[step].hero}</p><p className="text-[13px] text-[#6e6e73]">{STEPS[step].sub}</p></div>
          </div>

          <div className="min-h-0 flex-1 overflow-y-auto md:min-h-[340px] overflow-x-hidden px-6 py-6 sm:px-8">
            <AnimatePresence mode="wait" custom={dir}>
              <motion.div key={STEPS[step].key} custom={dir} variants={page} initial="enter" animate="show" exit="leave">
                {step === 0 && (
                  <>
                    <motion.h3 variants={item} className="text-[22px] font-bold tracking-[-0.01em]">Here's what Attendly does</motion.h3>
                    <div className="mt-4 space-y-2.5">
                      {FEATURES.map((f) => (
                        <motion.div key={f.title} variants={item} className="flex items-start gap-3.5 rounded-2xl p-2">
                          <span className={`${tile} bg-[#0f3d2e] text-white`}><f.icon className="h-5 w-5" /></span>
                          <div><p className="text-[15px] font-semibold">{f.title}</p><p className="text-[14px] leading-snug text-[#6e6e73]">{f.text}</p></div>
                        </motion.div>
                      ))}
                    </div>
                    <motion.p variants={item} className="mt-4 text-[13px] text-[#6e6e73]">Four quick steps. You can skip any of them and come back later from your account menu.</motion.p>
                  </>
                )}

                {step === 1 && (
                  <>
                    <motion.h3 variants={item} className="text-[22px] font-bold tracking-[-0.01em]">Choose your colours</motion.h3>
                    <motion.p variants={item} className="mt-1 text-[15px] text-[#6e6e73]">Used in light mode. You can change it any time.</motion.p>
                    <div className="mt-5 grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                      {DASHBOARD_THEMES.map((t) => {
                        const on = selectedTheme === t.id;
                        return (
                          <motion.button variants={item} whileTap={{ scale: 0.97 }} key={t.id} type="button" onClick={() => pickTheme(t.id)}
                            className={`relative flex items-center gap-3 rounded-2xl p-3.5 text-left transition-colors ${on ? "bg-[#f2f2f7] ring-2 ring-[#0f3d2e] dark:bg-[#2c2c2e] dark:ring-[#4ade80]" : "bg-[#f2f2f7] hover:bg-[#e8e8ed] dark:bg-[#2c2c2e]"}`}>
                            <span className="flex shrink-0 -space-x-1.5">
                              {t.swatches.slice(0, 4).map((c, i) => <span key={i} className="h-6 w-6 rounded-full border-2 border-card" style={{ backgroundColor: c }} />)}
                            </span>
                            <span className="min-w-0 flex-1"><span className="block text-[15px] font-semibold">{t.name}</span><span className="block truncate text-[13px] text-[#6e6e73]">{t.description}</span></span>
                            <AnimatePresence>{on && (
                              <motion.span initial={{ scale: 0 }} animate={{ scale: 1 }} exit={{ scale: 0 }} transition={{ type: "spring", stiffness: 500, damping: 25 }}
                                className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-[#0f3d2e] text-white"><Check className="h-3.5 w-3.5" /></motion.span>
                            )}</AnimatePresence>
                          </motion.button>
                        );
                      })}
                    </div>
                  </>
                )}

                {step === 2 && (
                  <>
                    <motion.h3 variants={item} className="text-[22px] font-bold tracking-[-0.01em]">{isDeveloper ? "Developer access" : "Let your developer in?"}</motion.h3>
                    <motion.p variants={item} className="mt-1 text-[15px] leading-snug text-[#6e6e73]">
                      {isDeveloper
                        ? "You're signed in with the developer login. Only the lecturer can switch this on or off or change the email."
                        : "Your developer gets their own login, not yours. Switch it off any time to lock them out."}
                    </motion.p>
                    <motion.div variants={item} className={`mt-5 ${row}`}>
                      <span className={`${tile} ${devAccess ? "bg-[#34c759] text-white" : "bg-white text-[#6e6e73] dark:bg-[#3a3a3c]"}`}><UserCog className="h-5 w-5" /></span>
                      <div className="flex-1"><p className="text-[15px] font-semibold">Developer access</p><p className="text-[13px] text-[#6e6e73]">{devAccess ? "On" : "Off"}</p></div>
                      <Switch on={devAccess} disabled={isDeveloper} label="Developer access" onToggle={toggleDevAccess} />
                    </motion.div>
                    <AnimatePresence>
                      {devAccess && !isDeveloper && (
                        <motion.div initial={{ opacity: 0, height: 0 }} animate={{ opacity: 1, height: "auto" }} exit={{ opacity: 0, height: 0 }} transition={{ type: "spring", stiffness: 300, damping: 32 }} className="overflow-hidden">
                          <div className="mt-2.5 rounded-2xl bg-[#f2f2f7] p-4 dark:bg-[#2c2c2e]">
                            <label htmlFor="dev-email" className="flex items-center gap-2 text-[15px] font-semibold"><Mail className="h-4 w-4 text-[#6e6e73]" />Developer's email</label>
                            <p className="mt-0.5 text-[13px] text-[#6e6e73]">They then make their own password on the sign-in page ("Create your developer login").</p>
                            <div className="mt-3 flex gap-2">
                              <input id="dev-email" type="email" value={devEmailInput} onChange={(e) => setDevEmailInput(e.target.value)} placeholder="developer@example.com"
                                className="h-11 min-w-0 flex-1 rounded-xl border-0 bg-white px-3.5 text-[15px] outline-none ring-1 ring-[#d1d1d6] focus:ring-2 focus:ring-[#0f3d2e] dark:bg-[#1c1c1e] dark:ring-[#3a3a3c]" />
                              <motion.button whileTap={{ scale: 0.96 }} type="button" onClick={submitDevEmail} disabled={submittingDevEmail}
                                className="h-11 shrink-0 rounded-full bg-[#1c1c1e] px-5 text-[15px] font-semibold text-white disabled:opacity-60 dark:bg-white dark:text-black">
                                {submittingDevEmail ? "Saving…" : "Let in"}
                              </motion.button>
                            </div>
                            {devAccessEmail && <p className="mt-2 text-[13px] text-[#6e6e73]">Can sign in now: <span className="font-semibold text-foreground">{devAccessEmail}</span></p>}
                          </div>
                        </motion.div>
                      )}
                    </AnimatePresence>
                    <motion.div variants={item} className={`mt-2.5 ${row}`}>
                      <span className={`${tile} bg-white text-[#6e6e73] dark:bg-[#3a3a3c]`}><KeyRound className="h-5 w-5" /></span>
                      <div className="flex-1"><p className="text-[15px] font-semibold">Your password</p><p className="text-[13px] text-[#6e6e73]">Change the password for this dashboard.</p></div>
                      <motion.button whileTap={{ scale: 0.96 }} type="button" onClick={changePassword} className="h-9 rounded-full bg-white px-4 text-[14px] font-semibold dark:bg-[#3a3a3c]">Change</motion.button>
                    </motion.div>
                  </>
                )}

                {step === 3 && (
                  <>
                    <motion.h3 variants={item} className="text-[22px] font-bold tracking-[-0.01em]">Install Attendly</motion.h3>
                    <motion.p variants={item} className="mt-1 text-[15px] text-[#6e6e73]">It opens like an app, with no browser bar, on your phone or computer.</motion.p>
                    <motion.div variants={item} className="mt-5 flex flex-col items-center rounded-3xl bg-[#f2f2f7] px-6 py-8 text-center dark:bg-[#2c2c2e]">
                      {installed ? (
                        <>
                          <motion.span initial={{ scale: 0 }} animate={{ scale: 1 }} transition={{ type: "spring", stiffness: 400, damping: 18 }} className="flex h-16 w-16 items-center justify-center rounded-full bg-[#34c759] text-white"><Check className="h-8 w-8" /></motion.span>
                          <p className="mt-3 text-[17px] font-semibold">Already on this device</p>
                        </>
                      ) : canPromptInstall || isIOS ? (
                        <>
                          <span className="flex h-16 w-16 items-center justify-center rounded-[18px] bg-[#0f3d2e] text-white shadow-lg"><Seal className="h-9 w-9" /></span>
                          <p className="mt-3 text-[17px] font-semibold">Attendly</p>
                          <p className="text-[13px] text-[#6e6e73]">{isIOS && !canPromptInstall ? "We'll show you how in two taps." : "One tap and it's on your device."}</p>
                          <motion.button whileTap={{ scale: 0.96 }} type="button" onClick={handleInstallClick}
                            className="mt-5 flex h-11 items-center gap-2 rounded-full bg-[#1c1c1e] px-6 text-[15px] font-semibold text-white dark:bg-white dark:text-black">
                            <Download className="h-4 w-4" /> Install
                          </motion.button>
                        </>
                      ) : (
                        <>
                          <span className="flex h-16 w-16 items-center justify-center rounded-full bg-white text-[#6e6e73] dark:bg-[#3a3a3c]"><Monitor className="h-8 w-8" /></span>
                          <p className="mt-3 text-[15px] text-[#6e6e73]">This browser can't install apps. Chrome, Edge and most phones can, so you can skip this for now.</p>
                        </>
                      )}
                    </motion.div>
                  </>
                )}

                {step === 4 && (
                  <>
                    <motion.h3 variants={item} className="text-[22px] font-bold tracking-[-0.01em]">Share study materials?</motion.h3>
                    <motion.p variants={item} className="mt-1 text-[15px] leading-snug text-[#6e6e73]">Notes, past questions, slides or videos. You choose if each one is free or paid.</motion.p>
                    <div className="mt-5 grid grid-cols-2 gap-2.5">
                      <motion.button variants={item} whileTap={{ scale: 0.97 }} type="button" onClick={() => setMaterialsChoice("yes")} className={choice(materialsChoice === "yes")}>
                        <GraduationCap className="h-6 w-6" /><span className="mt-3 block text-[15px] font-semibold">Yes, set it up</span>
                      </motion.button>
                      <motion.button variants={item} whileTap={{ scale: 0.97 }} type="button" onClick={() => setMaterialsChoice("no")} className={choice(materialsChoice === "no")}>
                        <X className="h-6 w-6" /><span className="mt-3 block text-[15px] font-semibold">Not now</span>
                      </motion.button>
                    </div>
                    <AnimatePresence>
                      {materialsChoice === "yes" && (
                        <motion.div initial={{ opacity: 0, height: 0 }} animate={{ opacity: 1, height: "auto" }} exit={{ opacity: 0, height: 0 }} transition={{ type: "spring", stiffness: 300, damping: 32 }} className="overflow-hidden">
                          <p className="mb-2 mt-5 text-[15px] font-semibold">Should students pay?</p>
                          <div className="flex rounded-xl bg-[#e3e3e8] p-0.5 dark:bg-[#2c2c2e]" role="radiogroup" aria-label="Should students pay?">
                            {(["free", "paid"] as const).map((k) => (
                              <button key={k} type="button" role="radio" aria-checked={materialsAccessType === k} onClick={() => setMaterialsAccessType(k)} className="relative h-10 flex-1 rounded-[10px] text-[14px] font-semibold">
                                {materialsAccessType === k && <motion.span layoutId="pay-pill" transition={{ type: "spring", stiffness: 500, damping: 35 }} className="absolute inset-0 rounded-[10px] bg-white shadow-[0_1px_3px_rgba(0,0,0,0.12)] dark:bg-[#636366]" />}
                                <span className="relative">{k === "free" ? "Free" : "Students pay to unlock"}</span>
                              </button>
                            ))}
                          </div>
                        </motion.div>
                      )}
                    </AnimatePresence>
                  </>
                )}
              </motion.div>
            </AnimatePresence>
          </div>

          <div className="flex items-center justify-between gap-3 border-t border-[#e5e5ea] px-6 py-4 dark:border-[#2c2c2e] sm:px-8">
            {step > 0 ? (
              <motion.button whileTap={{ scale: 0.95 }} type="button" onClick={back} className="flex h-11 items-center gap-1 rounded-full px-3 text-[15px] font-semibold text-[#0f3d2e] dark:text-[#4ade80]">
                <ChevronLeft className="h-4 w-4" /> Back
              </motion.button>
            ) : (
              <button type="button" onClick={() => { markOnboardingDone(); onClose(); }} className="h-11 px-3 text-[15px] text-[#6e6e73] hover:text-foreground">Skip setup</button>
            )}
            <motion.button
              whileTap={{ scale: 0.96 }} whileHover={{ scale: 1.02 }} type="button"
              onClick={() => (last ? finish(materialsChoice === "yes") : next())}
              className="h-12 min-w-[150px] rounded-full bg-[#1c1c1e] px-7 text-[16px] font-semibold text-white dark:bg-white dark:text-black"
            >
              {last ? (materialsChoice === "yes" ? "Go to Materials" : "Done") : step === 0 ? "Get started" : "Continue"}
            </motion.button>
          </div>
        </div>
      </motion.div>

      <IOSInstallHelp open={showIOSHelp} onClose={() => setShowIOSHelp(false)} />
    </motion.div>
  );
}
