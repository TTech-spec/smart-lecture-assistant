import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { ChatBubble, Composer, SystemNote, type ComposerMode } from "@/components/ReportChat";
import { ArrowLeft, CheckCircle2, ChevronRight, Loader2, MessageSquarePlus, Paperclip, RotateCcw, SendHorizontal } from "lucide-react";
import { toast } from "sonner";
import { getDeviceId } from "@/lib/attendance-store";
import {
  MAX_IMAGES, myReports, myThread, startReport, studentMessage,
  type ReportThread, type ReportTopic, type ThreadSummary,
} from "@/lib/reports-server";
import { TOPICS, topicLabel } from "@/lib/report-topics";
import { chatTime, shrinkPicture } from "@/lib/chat-images";
import { APP_VERSION } from "@/lib/version";

type Search = { topic?: ReportTopic; code?: string; from?: string; t?: string; k?: string };
const TOPIC_IDS: ReportTopic[] = ["checkin", "face", "location", "register", "record", "code", "app", "other"];

export const Route = createFileRoute("/report")({
  head: () => ({
    meta: [
      { title: "Report a problem — Attendly" },
      { name: "description", content: "Chat with your lecturer about a problem with Attendly." },
    ],
  }),
  validateSearch: (s: Record<string, unknown>): Search => ({
    topic: TOPIC_IDS.includes(s.topic as ReportTopic) ? (s.topic as ReportTopic) : undefined,
    code: typeof s.code === "string" ? s.code.slice(0, 40) : undefined,
    from: typeof s.from === "string" ? s.from.slice(0, 200) : undefined,
    t: typeof s.t === "string" && /^\d{10,16}-[A-Z0-9]{6}\.json$/.test(s.t) ? s.t : undefined,
    k: typeof s.k === "string" && /^[A-Z0-9]{20}$/.test(s.k) ? s.k : undefined,
  }),
  component: ReportPage,
});

const MIN_TEXT = 10;
const STATUS_TEXT = {
  new: { text: "Waiting for your lecturer", cls: "bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-200" },
  in_progress: { text: "Lecturer is on it", cls: "bg-sky-100 text-sky-800 dark:bg-sky-900/40 dark:text-sky-200" },
  resolved: { text: "Resolved", cls: "bg-[#e7f8f1] text-[#0b6b4f] dark:bg-emerald-900/30 dark:text-emerald-300" },
} as const;

/** Phone / browser in plain words, sent with the report so the lecturer knows what to try. */
function describeDevice(): string {
  if (typeof window === "undefined" || typeof navigator === "undefined") return "";
  const ua = navigator.userAgent;
  const ios = /iPhone OS ([\d_]+)/.exec(ua);
  const os = /Android ([\d.]+)/.exec(ua)?.[0] ?? (ios ? `iPhone iOS ${ios[1].replace(/_/g, ".")}` : /Windows|Mac OS X|Linux/.exec(ua)?.[0] ?? "Unknown system");
  const model = /Android [\d.]+; ([^;)]+)/.exec(ua)?.[1]?.trim();
  const browser = /SamsungBrowser\/[\d.]+/.exec(ua)?.[0] ?? /OPR\/[\d.]+|Opera Mini/.exec(ua)?.[0] ?? /Edg\/[\d.]+/.exec(ua)?.[0] ?? /CriOS\/[\d.]+|Chrome\/[\d.]+/.exec(ua)?.[0] ?? /Firefox\/[\d.]+/.exec(ua)?.[0] ?? (/Safari/.test(ua) ? "Safari" : "Browser");
  return [model, os, browser.replace("/", " ").replace(/(\d+)\.[\d.]+/, "$1"), `${window.screen.width}×${window.screen.height}`].filter(Boolean).join(" · ");
}

function ReportPage() {
  const search = Route.useSearch();
  const navigate = useNavigate();
  const [threads, setThreads] = useState<ThreadSummary[] | null>(null);
  const [newChat, setNewChat] = useState(Boolean(search.topic || search.code));

  const loadList = useCallback(() => {
    myReports({ data: { deviceId: getDeviceId() } })
      .then((r) => setThreads(r.ok ? r.threads : []), () => setThreads([]));
  }, []);
  useEffect(() => { loadList(); }, [loadList, search.t]);

  // No conversations yet: go straight to a new one
  useEffect(() => { if (threads && threads.length === 0) setNewChat(true); }, [threads]);

  const open = (file: string) => { setNewChat(false); navigate({ to: "/report", search: { t: file } }); };

  if (search.t) return <ThreadView file={search.t} linkKey={search.k} onBack={() => navigate({ to: "/report", search: {} })} />;
  if (newChat) return <NewReportChat search={search} onBack={threads?.length ? () => setNewChat(false) : undefined} onSent={open} />;

  return (
    <Screen title="Report a problem" back={<Link to="/" aria-label="Home" className="-ml-2 flex h-10 w-10 items-center justify-center rounded-full hover:bg-secondary"><ArrowLeft className="h-5 w-5" /></Link>}>
      <div className="flex-1 overflow-y-auto px-4 py-5">
        <button type="button" onClick={() => setNewChat(true)}
          className="flex w-full items-center gap-3 rounded-2xl bg-foreground px-4 py-4 text-left text-background shadow-sm">
          <MessageSquarePlus className="h-6 w-6 shrink-0" />
          <span className="flex-1"><span className="block font-semibold">Report a new problem</span><span className="block text-sm opacity-80">Chat with your lecturer and send screenshots</span></span>
          <ChevronRight className="h-5 w-5" />
        </button>
        <p className="mb-2 mt-7 text-xs font-bold uppercase tracking-[0.1em] text-muted-foreground">Your reports</p>
        {threads === null ? (
          <div className="flex items-center gap-2 py-8 text-sm text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" /> Loading…</div>
        ) : (
          <ul className="divide-y overflow-hidden rounded-2xl border bg-card">
            {threads.map((t) => {
              const Icon = TOPICS.find((x) => x.id === t.topic)?.icon ?? MessageSquarePlus;
              const st = STATUS_TEXT[t.status];
              return (
                <li key={t.file}>
                  <button type="button" onClick={() => open(t.file)} className="flex w-full gap-3 px-4 py-3.5 text-left hover:bg-secondary/60">
                    <span className="relative mt-0.5 flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-secondary">
                      <Icon className="h-5 w-5 text-primary" />
                      {t.unread && <span className="absolute -right-0.5 -top-0.5 h-3 w-3 rounded-full border-2 border-card bg-red-500" aria-label="New reply" />}
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="flex items-center gap-2">
                        <span className={`truncate text-[15px] ${t.unread ? "font-bold" : "font-semibold"}`}>{topicLabel(t.topic)}</span>
                        <span className="ml-auto shrink-0 text-xs text-muted-foreground">{chatTime(t.updatedAt)}</span>
                      </span>
                      <span className={`block truncate text-sm ${t.unread ? "font-medium text-foreground" : "text-muted-foreground"}`}>
                        {t.last ? `${t.last.from === "lecturer" ? "Lecturer: " : t.last.from === "student" ? "You: " : ""}${t.last.text || (t.last.images ? "📷 Picture" : "")}` : ""}
                      </span>
                      <span className={`mt-1 inline-flex rounded-full px-2 py-0.5 text-[11px] font-semibold ${st.cls}`}>{st.text}</span>
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </Screen>
  );
}

// ── Guided new report, as a chat ───────────────────────────────────────────

type Bubble = { id: string; from: "bot" | "me"; text?: string; images?: string[] };
type Step = "topic" | "describe" | "pictures" | "matric" | "name" | "contact" | "review" | "sending";

function NewReportChat({ search, onBack, onSent }: { search: Search; onBack?: () => void; onSent: (file: string) => void }) {
  const savedMatric = useRef("");
  const [bubbles, setBubbles] = useState<Bubble[]>([]);
  const [step, setStep] = useState<Step>("topic");
  const [topic, setTopic] = useState<ReportTopic | null>(null);
  const [text, setText] = useState("");
  const [images, setImages] = useState<string[]>([]);
  const [answers, setAnswers] = useState({ matric: "", name: "", contact: "" });
  const [typing, setTyping] = useState(false);
  const [website, setWebsite] = useState("");
  const started = useRef(false);

  const bot = useCallback((t: string) => new Promise<void>((done) => {
    setTyping(true);
    setTimeout(() => { setTyping(false); setBubbles((b) => [...b, { id: `${Date.now()}-${Math.random()}`, from: "bot", text: t }]); done(); }, 450);
  }), []);
  const me = (b: Omit<Bubble, "id" | "from">) => setBubbles((x) => [...x, { id: `${Date.now()}-${Math.random()}`, from: "me", ...b }]);

  useEffect(() => {
    if (started.current) return;
    started.current = true;
    try { savedMatric.current = localStorage.getItem("att.student.matric") ?? ""; } catch { /* private mode */ }
    (async () => {
      await bot("Hi! I'll pass your problem to your lecturer, and their reply will come back to this chat.");
      if (search.code) await bot(`I've noted the error code ${search.code} for them.`);
      if (search.topic) { pickTopic(search.topic, true); return; }
      await bot("What's the problem about?");
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function pickTopic(id: ReportTopic, silent = false) {
    setTopic(id);
    if (!silent) me({ text: topicLabel(id) });
    else await bot(`This is about: ${topicLabel(id)}.`);
    setStep("describe");
    await bot(`Tell me what happened. ${TOPICS.find((t) => t.id === id)?.hint ?? ""} You can attach screenshots with the 📎 button.`);
  }

  async function afterDescribe(t: string, imgs: string[]) {
    setText(t); setImages(imgs);
    me({ text: t, images: imgs });
    if (imgs.length) await askMatric(imgs);
    else { setStep("pictures"); await bot("Can you add a screenshot of the error? It helps your lecturer a lot."); }
  }
  async function addPictures(imgs: string[]) {
    const all = [...images, ...imgs].slice(0, MAX_IMAGES);
    setImages(all);
    me({ images: imgs });
    await askMatric(all);
  }
  async function askMatric(_imgs?: string[]) {
    setStep("matric");
    await bot(savedMatric.current ? `Is this your matric number: ${savedMatric.current}?` : "What's your matric or UTME number?");
  }
  async function setMatric(v: string) {
    me({ text: v || "Skip" });
    setAnswers((a) => ({ ...a, matric: v }));
    setStep("name");
    await bot("And your full name?");
  }
  async function setName(v: string) {
    me({ text: v || "Skip" });
    setAnswers((a) => ({ ...a, name: v }));
    setStep("contact");
    await bot("Would you like a call or WhatsApp reply too? Type your number, or skip. Replies always come to this chat.");
  }
  async function setContact(v: string) {
    me({ text: v || "Skip" });
    setAnswers((a) => ({ ...a, contact: v }));
    setStep("review");
    await bot("Here's what I'll send. Check it, then tap Send.");
  }

  async function send() {
    if (!topic) return;
    setStep("sending");
    try {
      const r = await startReport({
        data: {
          deviceId: getDeviceId(), topic, text, images: images.length ? images : undefined,
          matric: answers.matric || undefined, name: answers.name || undefined, contact: answers.contact || undefined,
          page: search.from, errorCode: search.code, appVersion: APP_VERSION, device: describeDevice(), website: website || undefined,
        },
      });
      if (r.ok) { try { localStorage.setItem("att.report.has", "1"); if (answers.matric) localStorage.setItem("att.report.matric", answers.matric); } catch { /* ignore */ } onSent(r.file); return; }
      toast.error(r.reason === "too_many" ? "You've sent several reports just now. Wait a little, then try again." : "It couldn't be sent. Check your internet and try again.");
    } catch {
      toast.error("It couldn't be sent. Check your internet and try again.");
    }
    setStep("review");
  }

  function restart() {
    setBubbles([]); setTopic(null); setText(""); setImages([]); setAnswers({ matric: "", name: "", contact: "" });
    setStep("topic"); bot("Let's start again. What's the problem about?");
  }

  // What the bottom bar offers at each step
  const composer: ComposerMode =
    step === "describe" ? { kind: "text", placeholder: "Describe the problem…", attach: true, minText: MIN_TEXT, onSend: afterDescribe }
    : step === "matric" && !savedMatric.current ? { kind: "text", placeholder: "e.g. CSC/2021/001", upper: true, onSend: (v) => setMatric(v.toUpperCase()), skip: () => setMatric("") }
    : step === "name" ? { kind: "text", placeholder: "First and last name", onSend: (v) => setName(v), skip: () => setName("") }
    : step === "contact" ? { kind: "text", placeholder: "e.g. 0803 123 4567", tel: true, onSend: (v) => setContact(v), skip: () => setContact("") }
    : { kind: "none" };

  return (
    <Screen title="New report" subtitle="Your lecturer will reply here"
      back={onBack
        ? <button type="button" onClick={onBack} aria-label="Back" className="-ml-2 flex h-10 w-10 items-center justify-center rounded-full hover:bg-secondary"><ArrowLeft className="h-5 w-5" /></button>
        : <Link to="/" aria-label="Home" className="-ml-2 flex h-10 w-10 items-center justify-center rounded-full hover:bg-secondary"><ArrowLeft className="h-5 w-5" /></Link>}>
      <Messages typing={typing} deps={[bubbles.length, step]}>
        {bubbles.map((b) => <ChatBubble key={b.id} mine={b.from === "me"} who={b.from === "bot" ? "Attendly" : undefined} text={b.text} images={b.images} />)}
        {step === "review" && !typing && (
          <div className="mx-auto w-full max-w-[92%] rounded-2xl border bg-card p-4 text-sm shadow-sm">
            <p className="text-xs font-bold uppercase tracking-[0.1em] text-muted-foreground">Your report</p>
            <dl className="mt-2 space-y-1.5">
              <Row k="About" v={topic ? topicLabel(topic) : ""} />
              <Row k="Problem" v={text} />
              <Row k="Pictures" v={images.length ? `${images.length} attached` : "None"} />
              <Row k="Matric" v={answers.matric || "Not given"} />
              <Row k="Name" v={answers.name || "Not given"} />
              <Row k="Phone" v={answers.contact || "Not given"} />
              {search.code && <Row k="Error code" v={search.code} />}
            </dl>
            <p className="mt-3 text-xs text-muted-foreground">Your phone type and the app version are sent too. Your location and face are not.</p>
          </div>
        )}
      </Messages>

      {/* Hidden from people; bots fill every field */}
      <input type="text" name="website" value={website} onChange={(e) => setWebsite(e.target.value)} tabIndex={-1} autoComplete="off" aria-hidden="true" className="absolute -left-[9999px] h-0 w-0 opacity-0" />

      {/* Quick answers */}
      {!typing && (step === "topic" || step === "pictures" || (step === "matric" && savedMatric.current) || step === "review" || step === "sending") && (
        <div className="border-t bg-background px-3 pb-[max(12px,env(safe-area-inset-bottom))] pt-3">
          {step === "topic" && (
            <div className="grid grid-cols-2 gap-2">
              {TOPICS.map((t) => {
                const Icon = t.icon;
                return (
                  <button key={t.id} type="button" onClick={() => pickTopic(t.id)}
                    className="flex min-h-[48px] items-center gap-2 rounded-2xl border bg-card px-3 py-2 text-left text-sm font-medium hover:bg-secondary">
                    <Icon className="h-4 w-4 shrink-0 text-primary" /><span className="leading-tight">{t.label}</span>
                  </button>
                );
              })}
            </div>
          )}
          {step === "pictures" && <PicturesStep onPictures={addPictures} onSkip={() => { me({ text: "No screenshot" }); askMatric(); }} />}
          {step === "matric" && savedMatric.current && (
            <div className="flex gap-2">
              <Chip primary onClick={() => setMatric(savedMatric.current)}>Yes, that's me</Chip>
              <Chip onClick={() => { savedMatric.current = ""; me({ text: "No" }); bot("OK, type your matric or UTME number."); setStep("matric"); }}>No</Chip>
            </div>
          )}
          {(step === "review" || step === "sending") && (
            <div className="flex gap-2">
              <button type="button" onClick={send} disabled={step === "sending"}
                className="flex h-12 flex-1 items-center justify-center gap-2 rounded-full bg-foreground text-base font-semibold text-background disabled:opacity-60">
                {step === "sending" ? <Loader2 className="h-4 w-4 animate-spin" /> : <SendHorizontal className="h-4 w-4" />}{step === "sending" ? "Sending…" : "Send to lecturer"}
              </button>
              <button type="button" onClick={restart} disabled={step === "sending"} aria-label="Start again"
                className="flex h-12 w-12 items-center justify-center rounded-full border bg-card disabled:opacity-60"><RotateCcw className="h-4 w-4" /></button>
            </div>
          )}
        </div>
      )}
      {!typing && composer.kind === "text" && <Composer key={step} mode={composer} />}
    </Screen>
  );
}

function PicturesStep({ onPictures, onSkip }: { onPictures: (imgs: string[]) => void; onSkip: () => void }) {
  const [busy, setBusy] = useState(false);
  const ref = useRef<HTMLInputElement>(null);
  async function pick(files: FileList | null) {
    if (!files?.length) return;
    setBusy(true);
    const out: string[] = [];
    for (const f of Array.from(files).slice(0, MAX_IMAGES)) {
      try { out.push(await shrinkPicture(f)); } catch { toast.error(`${f.name} couldn't be added.`); }
    }
    setBusy(false);
    if (ref.current) ref.current.value = "";
    if (out.length) onPictures(out);
  }
  return (
    <div className="flex gap-2">
      <input ref={ref} type="file" accept="image/*" multiple className="hidden" onChange={(e) => pick(e.target.files)} />
      <Chip primary onClick={() => ref.current?.click()} disabled={busy}>{busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Paperclip className="h-4 w-4" />} Add screenshot</Chip>
      <Chip onClick={onSkip} disabled={busy}>Skip</Chip>
    </div>
  );
}

// ── One conversation ───────────────────────────────────────────────────────

function ThreadView({ file, linkKey, onBack }: { file: string; linkKey?: string; onBack: () => void }) {
  const [thread, setThread] = useState<ReportThread | null>(null);
  const [missing, setMissing] = useState(false);
  const opened = useRef(false);
  const lastChange = useRef(Date.now());
  const stamp = useRef(0); // goes up whenever this phone sends a message

  const load = useCallback(async () => {
    // The link from the lecturer opens the chat on this phone once; after that this phone is remembered
    const at = stamp.current;
    const r = await myThread({ data: { deviceId: getDeviceId(), file, key: opened.current ? undefined : linkKey } }).catch(() => null);
    // A send finished while this was on its way: its answer is older than what is on screen
    if (at !== stamp.current) return;
    if (r?.ok) {
      opened.current = true;
      // Keep what is on screen unless something changed (picture links are new on every read)
      setThread((old) => {
        const same = old && old.messages.length === r.thread.messages.length && old.status === r.thread.status;
        if (!same) lastChange.current = Date.now();
        return same ? old : r.thread;
      }); try { localStorage.setItem("att.report.has", "1"); } catch { /* private mode */ }
    }
    else if (r && r.reason === "not_found") setMissing(true);
  }, [file, linkKey]);
  useEffect(() => {
    load();
    // New replies show up while the page is open
    // Checked every 3 seconds while the chat is active, every 10 once it has been quiet for 5 minutes
    let n = 0;
    const t = setInterval(() => {
      if (document.visibilityState !== "visible") return;
      n++;
      if (Date.now() - lastChange.current < 5 * 60_000 || n % 3 === 0) load();
    }, 3_300);
    const back = () => { if (document.visibilityState === "visible") load(); };
    document.addEventListener("visibilitychange", back);
    return () => { clearInterval(t); document.removeEventListener("visibilitychange", back); };
  }, [load]);

  async function send(text: string, images: string[]) {
    const r = await studentMessage({ data: { deviceId: getDeviceId(), file, text, images: images.length ? images : undefined } }).catch(() => null);
    stamp.current++;
    if (r?.ok) { lastChange.current = Date.now(); setThread(r.thread); return true; }
    toast.error(r && r.reason === "too_many" ? "Slow down a little, then send again." : "Not sent. Check your internet and try again.");
    return false;
  }

  const backBtn = <button type="button" onClick={onBack} aria-label="All reports" className="-ml-2 flex h-10 w-10 items-center justify-center rounded-full hover:bg-secondary"><ArrowLeft className="h-5 w-5" /></button>;
  if (missing) {
    return (
      <Screen title="Report" back={backBtn}>
        <div className="flex flex-1 flex-col items-center justify-center gap-2 px-6 text-center text-muted-foreground">
          <p className="font-medium text-foreground">This report isn't here any more</p>
          <p className="text-sm">It may have been deleted, or it was sent from another phone.</p>
        </div>
      </Screen>
    );
  }
  if (!thread) {
    return <Screen title="Report" back={backBtn}><div className="flex flex-1 items-center justify-center gap-2 text-sm text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" /> Loading…</div></Screen>;
  }
  const st = STATUS_TEXT[thread.status];
  return (
    <Screen title={topicLabel(thread.topic)} subtitle={`R-${thread.ref}`} back={backBtn}
      right={<span className={`shrink-0 rounded-full px-2.5 py-1 text-[11px] font-semibold ${st.cls}`}>{st.text}</span>}>
      <Messages deps={[thread.messages.length]}>
        <div className="mx-auto mb-1 max-w-[85%] rounded-xl bg-secondary/70 px-3 py-2 text-center text-xs text-muted-foreground">
          Your reference is <strong className="font-mono text-foreground">R-{thread.ref}</strong>. Replies from your lecturer appear here, so come back to this page to check.
        </div>
        {thread.messages.map((m) => m.from === "system"
          ? <SystemNote key={m.id} text={m.text} at={m.at} />
          : <ChatBubble key={m.id} mine={m.from === "student"} who={m.from === "lecturer" ? "Lecturer" : undefined} text={m.text} images={m.imageUrls} at={m.at} />)}
      </Messages>
      {thread.status === "resolved" && (
        <p className="flex items-center gap-1.5 border-t bg-[#e7f8f1] px-4 py-2 text-xs text-[#0b6b4f] dark:bg-emerald-900/30 dark:text-emerald-300">
          <CheckCircle2 className="h-4 w-4 shrink-0" /> Marked resolved. Still a problem? Send a message and it reopens.
        </p>
      )}
      <Composer mode={{ kind: "text", placeholder: "Message your lecturer…", attach: true, onSend: (t, imgs) => send(t, imgs) }} keepOpen />
    </Screen>
  );
}

// ── Building blocks ────────────────────────────────────────────────────────

function Screen({ title, subtitle, back, right, children }: { title: string; subtitle?: string; back: React.ReactNode; right?: React.ReactNode; children: React.ReactNode }) {
  return (
    <div className="flex h-[100svh] flex-col bg-background">
      <div className="mx-auto flex h-full w-full max-w-xl flex-col sm:border-x">
        <header className="flex items-center gap-2 border-b bg-background/95 px-3 py-2.5 backdrop-blur">
          {back}
          <div className="min-w-0 flex-1">
            <h1 className="truncate font-display text-[17px] font-semibold leading-tight">{title}</h1>
            {subtitle && <p className="truncate text-xs text-muted-foreground">{subtitle}</p>}
          </div>
          {right}
        </header>
        {children}
      </div>
    </div>
  );
}

function Messages({ children, typing, deps }: { children: React.ReactNode; typing?: boolean; deps: unknown[] }) {
  const end = useRef<HTMLDivElement>(null);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useLayoutEffect(() => { end.current?.scrollIntoView({ block: "end" }); }, [...deps, typing]);
  return (
    <div className="flex-1 overflow-y-auto bg-[linear-gradient(180deg,hsl(var(--secondary)/0.35),transparent_40%)] px-3 py-4">
      <div className="flex flex-col gap-2.5">
        {children}
        {typing && (
          <div className="flex items-center gap-1 self-start rounded-2xl rounded-bl-md bg-card px-4 py-3 shadow-sm" aria-label="Typing">
            {[0, 1, 2].map((i) => <span key={i} className="h-2 w-2 animate-bounce rounded-full bg-muted-foreground/60" style={{ animationDelay: `${i * 120}ms` }} />)}
          </div>
        )}
        <div ref={end} />
      </div>
    </div>
  );
}

function Row({ k, v }: { k: string; v: string }) {
  return <div className="flex gap-3"><dt className="w-20 shrink-0 text-muted-foreground">{k}</dt><dd className="min-w-0 flex-1 whitespace-pre-wrap break-words font-medium">{v}</dd></div>;
}

function Chip({ children, onClick, primary, disabled }: { children: React.ReactNode; onClick: () => void; primary?: boolean; disabled?: boolean }) {
  return (
    <button type="button" onClick={onClick} disabled={disabled}
      className={`flex h-11 flex-1 items-center justify-center gap-1.5 rounded-full px-4 text-sm font-semibold disabled:opacity-60 ${primary ? "bg-foreground text-background" : "border bg-card"}`}>
      {children}
    </button>
  );
}

