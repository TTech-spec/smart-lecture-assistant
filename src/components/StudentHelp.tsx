import { useEffect, useRef, useState } from "react";
import { useRouterState } from "@tanstack/react-router";
import { ArrowRight, ArrowUp, Loader2, MessageCircleQuestion, X } from "lucide-react";
import { askStudentHelp } from "@/lib/student-help-server";
import { getDeviceId } from "@/lib/attendance-store";

type Action = { path: string; label: string };
type Msg = { role: "user" | "assistant"; content: string; actions?: Action[]; error?: boolean };

/** Ready answers for the most common problems: instant, and they work even when the AI is off. */
export type HelpTopic = "location" | "face" | "registered" | "matric" | "phone" | "signin" | "code";
const QUICK: { key: HelpTopic; q: string; a: string; actions: Action[] }[] = [
  { key: "location", q: "My location is weak or out of range",
    a: "1. Use a phone, not a laptop.\n2. Go near a window or the door.\n3. Turn on Precise Location in your phone settings.\n4. Wait 10 to 20 seconds and try again.\nStill failing in the hall? Tap \"Ask your lecturer to scan me\" on the error screen.",
    actions: [{ path: "/attendance", label: "Sign my attendance" }] },
  { key: "face", q: "My face is not matching",
    a: "1. Stand where bright light is on your face.\n2. Hold the phone at eye level.\n3. Remove glasses, cap or face mask.\n4. Hold still, then turn your head when asked.\nIf it fails 3 times, a button appears: \"Ask my lecturer to check my face\". Tap it and your lecturer will confirm it's you. You'll get a notification.",
    actions: [{ path: "/check-profile", label: "Check my profile" }] },
  { key: "registered", q: "It says I'm already registered",
    a: "You don't need to register again. Tap \"Finish now\" in the box that appears, or open Check my profile and type your number to finish what is left.",
    actions: [{ path: "/check-profile", label: "Check my profile" }] },
  { key: "matric", q: "Where do I add my matric number?",
    a: "Open Check my profile, type your number, then \"Add your matric number\". Your UTME (JAMB) number is not a matric number. Add it from the same phone you verified your face with.",
    actions: [{ path: "/check-profile", label: "Check my profile" }] },
  { key: "phone", q: "I changed my phone",
    a: "Your lecturer has to reset your phone on their side before the new one works. Tell them in class, or send a message in Report a problem.",
    actions: [{ path: "/report", label: "Report a problem" }] },
  { key: "signin", q: "How do I sign attendance?",
    a: "1. Be inside the lecture hall.\n2. Open the class link or scan the QR code on the projector.\n3. Type your matric number.\n4. Take the live selfie.\n5. Tap \"Mark my attendance\".",
    actions: [{ path: "/attendance", label: "Sign my attendance" }] },
  { key: "code", q: "The class code is wrong",
    a: "The 4-letter code on the projector changes every 30 seconds. Look at the projector again and type the code showing right now. If your lecturer gave you a personal class code, type it exactly as it was given.",
    actions: [] },
];

const OPEN_EVENT = "attendly:help";
const SEEN_KEY = "att.help.seen.v1";
/** Open the helper from anywhere, optionally straight on the answer for one problem. */
export function openHelp(topic?: HelpTopic) {
  if (typeof window !== "undefined") window.dispatchEvent(new CustomEvent(OPEN_EVENT, { detail: { topic } }));
}

/** "Get help with this" for error screens: opens the helper on the answer for that problem. */
export function HelpHere({ topic, className = "" }: { topic?: HelpTopic; className?: string }) {
  return (
    <button type="button" data-testid="help-here" onClick={() => openHelp(topic)}
      className={`flex h-11 w-full items-center justify-center gap-1.5 rounded-full border border-primary bg-primary/10 text-sm font-semibold text-foreground ${className}`}>
      <MessageCircleQuestion className="h-4 w-4 text-primary" /> Get help with this
    </button>
  );
}

const HIDDEN = [/^\/admin/, /^\/test/, /^\/report/, /^\/reset-password/];
const href = (path: string) => (path === "/report" ? "/report?from=Helper" : path === "/profile-photo" ? "/profile-photo?id=" : path);

/** A "Need help?" button on every student page. Tests, the report chat and the lecturer area don't show it. */
export function StudentHelp() {
  const path = useRouterState({ select: (s) => s.location.pathname });
  const [ready, setReady] = useState(false);
  const [open, setOpen] = useState(false);
  const [msgs, setMsgs] = useState<Msg[]>([]);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const end = useRef<HTMLDivElement>(null);
  const [hint, setHint] = useState(false); // the one-time "tap here" bubble
  useEffect(() => setReady(true), []);
  // First visit on this phone: point at the button once, then never again
  useEffect(() => {
    let seen = true;
    try { seen = localStorage.getItem(SEEN_KEY) === "1"; } catch { /* private mode: don't nag */ }
    if (seen) return;
    const show = setTimeout(() => setHint(true), 1800);
    const hide = setTimeout(() => dismissHint(), 11800);
    return () => { clearTimeout(show); clearTimeout(hide); };
  }, []);
  function dismissHint() { setHint(false); try { localStorage.setItem(SEEN_KEY, "1"); } catch { /* ignore */ } }
  // Error screens ask for the helper, sometimes for one particular problem
  useEffect(() => {
    const onOpen = (e: Event) => {
      const topic = (e as CustomEvent<{ topic?: HelpTopic }>).detail?.topic;
      const k = QUICK.find((x) => x.key === topic);
      if (k) setMsgs((m) => (m.length && m[m.length - 2]?.content === k.q ? m : [...m, { role: "user", content: k.q }, { role: "assistant", content: k.a, actions: k.actions }]));
      dismissHint(); setOpen(true);
    };
    window.addEventListener(OPEN_EVENT, onOpen);
    return () => window.removeEventListener(OPEN_EVENT, onOpen);
  }, []);
  useEffect(() => { end.current?.scrollIntoView({ block: "end" }); }, [msgs, busy, open]);
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open]);

  if (!ready || HIDDEN.some((r) => r.test(path))) return null;

  function quick(i: number) {
    const k = QUICK[i];
    setMsgs((m) => [...m, { role: "user", content: k.q }, { role: "assistant", content: k.a, actions: k.actions }]);
  }

  async function ask(e?: React.FormEvent) {
    e?.preventDefault();
    const q = text.trim();
    if (q.length < 2 || busy) return;
    const history = msgs.filter((m) => !m.error).slice(-6).map((m) => ({ role: m.role, content: m.content.slice(0, 1500) }));
    setMsgs((m) => [...m, { role: "user", content: q }]);
    setText(""); setBusy(true);
    try {
      const code = new URLSearchParams(window.location.search).get("code") ?? "";
      const r = await askStudentHelp({ data: { deviceId: getDeviceId(), question: q.slice(0, 400), history, page: path, code: code.slice(0, 40) } });
      setMsgs((m) => [...m, r.ok
        ? { role: "assistant", content: r.answer, actions: r.actions }
        : { role: "assistant", content: r.message, error: true, actions: r.reason === "fast" || r.reason === "busy" ? [] : [{ path: "/report", label: "Report a problem" }] }]);
    } catch {
      setMsgs((m) => [...m, { role: "assistant", content: "Couldn't reach the helper. Check your internet and try again.", error: true }]);
    } finally { setBusy(false); }
  }

  if (!open) {
    return (
      <div className="fixed bottom-[max(1rem,env(safe-area-inset-bottom))] right-4 z-[60] flex flex-col items-end gap-2">
        {hint && (
          <div data-testid="help-hint" role="status" className="relative max-w-[230px] rounded-2xl bg-foreground px-3.5 py-2.5 pr-8 text-sm text-background shadow-xl">
            <button type="button" onClick={() => { dismissHint(); setOpen(true); }} className="text-left">
              <strong className="block">Stuck? Ask me.</strong>
              Tap Help any time and I'll show you what to do.
            </button>
            <button type="button" aria-label="Close" onClick={dismissHint} className="absolute right-1.5 top-1.5 rounded-full p-1 opacity-70"><X className="h-3.5 w-3.5" /></button>
            <span className="absolute -bottom-1.5 right-7 h-3 w-3 rotate-45 bg-foreground" />
          </div>
        )}
        <button type="button" data-testid="help-open" aria-label="Need help?" onClick={() => { dismissHint(); setOpen(true); }}
          className="flex h-12 items-center gap-2 rounded-full bg-primary px-4 text-[15px] font-semibold text-primary-foreground shadow-lg ring-4 ring-background transition active:scale-95">
          <MessageCircleQuestion className="h-5 w-5" /> Help
        </button>
      </div>
    );
  }

  return (
    <div className="fixed inset-0 z-[70] flex items-end justify-center sm:items-center" role="dialog" aria-modal="true" aria-labelledby="help-title" data-testid="help-box">
      <button type="button" aria-label="Close" onClick={() => setOpen(false)} className="absolute inset-0 bg-[#0f1626]/50" />
      <div className="relative flex h-[85dvh] w-full max-w-md flex-col rounded-t-3xl bg-background shadow-2xl sm:h-[640px] sm:rounded-3xl">
        <div className="flex items-center justify-between border-b px-5 py-3.5">
          <div>
            <h2 id="help-title" className="font-display text-lg font-bold">Need help?</h2>
            <p className="text-xs text-muted-foreground">Ask anything about using Attendly.</p>
          </div>
          <button type="button" onClick={() => setOpen(false)} aria-label="Close" className="rounded-full p-2 text-muted-foreground hover:bg-secondary"><X className="h-5 w-5" /></button>
        </div>

        <div className="flex-1 space-y-3 overflow-y-auto px-4 py-4">
          {msgs.length === 0 && (
            <div>
              <p className="mb-2 text-sm font-semibold">Common problems</p>
              <div className="space-y-2">
                {QUICK.map((k, i) => (
                  <button key={k.q} type="button" onClick={() => quick(i)}
                    className="flex w-full items-center justify-between gap-2 rounded-xl border bg-card px-3.5 py-3 text-left text-sm">
                    {k.q} <ArrowRight className="h-4 w-4 shrink-0 text-muted-foreground" />
                  </button>
                ))}
              </div>
              <p className="mt-3 text-xs text-muted-foreground">Not here? Type your question below.</p>
            </div>
          )}
          {msgs.map((m, i) => (
            <div key={i} className={`flex flex-col ${m.role === "user" ? "items-end" : "items-start"}`}>
              <p className={`max-w-[88%] whitespace-pre-line rounded-2xl px-3.5 py-2.5 text-sm ${m.role === "user" ? "bg-foreground text-background" : m.error ? "border border-amber-300 bg-amber-50 text-amber-950 dark:border-amber-700 dark:bg-amber-950/40 dark:text-amber-100" : "border bg-card"}`}
                data-testid={m.role === "assistant" ? "help-answer" : undefined}>{m.content}</p>
              {m.actions && m.actions.length > 0 && (
                <div className="mt-1.5 flex flex-wrap gap-1.5">
                  {m.actions.map((a) => (
                    <a key={a.path} href={href(a.path)} className="flex h-9 items-center gap-1 rounded-full bg-primary px-3.5 text-sm font-semibold text-primary-foreground">
                      {a.label} <ArrowRight className="h-3.5 w-3.5" />
                    </a>
                  ))}
                </div>
              )}
            </div>
          ))}
          {busy && <p className="flex items-center gap-2 text-sm text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" /> Thinking…</p>}
          {msgs.length > 0 && !busy && (
            <a href={href("/report")} className="block pt-1 text-center text-xs font-medium text-muted-foreground underline">Still stuck? Send it to your lecturer</a>
          )}
          <div ref={end} />
        </div>

        <form onSubmit={ask} className="flex items-end gap-2 border-t px-4 pb-[max(0.75rem,env(safe-area-inset-bottom))] pt-3">
          <label htmlFor="help-q" className="sr-only">Your question</label>
          <textarea id="help-q" value={text} onChange={(e) => setText(e.target.value.slice(0, 400))} rows={1} placeholder="Type your question"
            onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); void ask(); } }}
            className="max-h-28 min-h-11 flex-1 resize-none rounded-2xl border bg-card px-3.5 py-2.5 text-base outline-none focus:border-primary" />
          <button type="submit" disabled={busy || text.trim().length < 2} aria-label="Send"
            className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-foreground text-background disabled:opacity-40">
            <ArrowUp className="h-5 w-5" />
          </button>
        </form>
      </div>
    </div>
  );
}
