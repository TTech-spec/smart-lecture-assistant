import { createFileRoute, Link } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import {
  ArrowLeft, Camera, CheckCircle2, ChevronDown, Copy, ImagePlus, Loader2, Send, X,
} from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { getDeviceId } from "@/lib/attendance-store";
import { submitReport, type ReportTopic } from "@/lib/reports-server";
import { TOPICS } from "@/lib/report-topics";
import { APP_VERSION } from "@/lib/version";

type Search = { topic?: ReportTopic; code?: string; from?: string };
const TOPIC_IDS: ReportTopic[] = ["checkin", "face", "location", "register", "record", "code", "app", "other"];

export const Route = createFileRoute("/report")({
  head: () => ({
    meta: [
      { title: "Report a problem — Attendly" },
      { name: "description", content: "Tell your lecturer what went wrong with Attendly." },
    ],
  }),
  validateSearch: (s: Record<string, unknown>): Search => ({
    topic: TOPIC_IDS.includes(s.topic as ReportTopic) ? (s.topic as ReportTopic) : undefined,
    code: typeof s.code === "string" ? s.code.slice(0, 40) : undefined,
    from: typeof s.from === "string" ? s.from.slice(0, 200) : undefined,
  }),
  component: ReportPage,
});

const MIN = 10;
const MAX = 2000;

/** Phone / browser in plain words, sent with the report so the lecturer knows what to try. */
function describeDevice(): string {
  if (typeof window === "undefined" || typeof navigator === "undefined") return "";
  const ua = navigator.userAgent;
  const os = /Android ([\d.]+)/.exec(ua)?.[0] ?? (/iPhone OS ([\d_]+)/.exec(ua) ? `iPhone iOS ${/iPhone OS ([\d_]+)/.exec(ua)![1].replace(/_/g, ".")}` : /Windows|Mac OS X|Linux/.exec(ua)?.[0] ?? "Unknown system");
  const model = /Android [\d.]+; ([^;)]+)/.exec(ua)?.[1]?.trim();
  const browser = /SamsungBrowser\/[\d.]+/.exec(ua)?.[0] ?? /OPR\/[\d.]+|Opera Mini/.exec(ua)?.[0] ?? /Edg\/[\d.]+/.exec(ua)?.[0] ?? /CriOS\/[\d.]+|Chrome\/[\d.]+/.exec(ua)?.[0] ?? /Firefox\/[\d.]+/.exec(ua)?.[0] ?? (/Safari/.test(ua) ? "Safari" : "Browser");
  return [model, os, browser.replace("/", " ").replace(/(\d+)\.[\d.]+/, "$1"), `${window.screen.width}×${window.screen.height}`].filter(Boolean).join(" · ");
}

/** Shrink a picked screenshot to at most 1280 px and JPEG, so it uploads fast on data. */
async function shrinkScreenshot(file: File): Promise<string> {
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = url; });
    const scale = Math.min(1, 1280 / Math.max(img.naturalWidth, img.naturalHeight));
    const c = document.createElement("canvas");
    c.width = Math.round(img.naturalWidth * scale); c.height = Math.round(img.naturalHeight * scale);
    c.getContext("2d")!.drawImage(img, 0, 0, c.width, c.height);
    for (const q of [0.75, 0.6, 0.45]) {
      const out = c.toDataURL("image/jpeg", q);
      if (out.length < 850_000) return out;
    }
    throw new Error("too big");
  } finally {
    URL.revokeObjectURL(url);
  }
}

function ReportPage() {
  const search = Route.useSearch();
  const [topic, setTopic] = useState<ReportTopic | null>(search.topic ?? null);
  const [message, setMessage] = useState("");
  const [matric, setMatric] = useState("");
  const [name, setName] = useState("");
  const [contact, setContact] = useState("");
  const [shot, setShot] = useState<string | null>(null);
  const [shotBusy, setShotBusy] = useState(false);
  const [website, setWebsite] = useState(""); // hidden; only bots fill it
  const [sending, setSending] = useState(false);
  const [sentRef, setSentRef] = useState<string | null>(null);
  const [showDetails, setShowDetails] = useState(false);
  const [tried, setTried] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const messageRef = useRef<HTMLTextAreaElement>(null);

  // Read on the phone only (the page is first drawn on the server, which has no phone)
  const [device, setDevice] = useState("");
  useEffect(() => setDevice(describeDevice()), []);
  useEffect(() => {
    try {
      const m = localStorage.getItem("att.student.matric");
      if (m) setMatric(m);
    } catch { /* private mode */ }
  }, []);

  const current = TOPICS.find((t) => t.id === topic);
  const tooShort = message.trim().length < MIN;
  const problems = { topic: !topic, message: tooShort };

  async function pickShot(file?: File) {
    if (!file) return;
    if (!file.type.startsWith("image/")) return toast.error("Pick a picture (a screenshot), not another kind of file.");
    setShotBusy(true);
    try { setShot(await shrinkScreenshot(file)); }
    catch { toast.error("That picture couldn't be added. Try another screenshot."); }
    finally { setShotBusy(false); if (fileRef.current) fileRef.current.value = ""; }
  }

  async function send(e: React.FormEvent) {
    e.preventDefault();
    setTried(true);
    if (problems.topic) { toast.error("Choose what your problem is about."); window.scrollTo({ top: 0, behavior: "smooth" }); return; }
    if (problems.message) { toast.error(`Tell us a little more (at least ${MIN} characters).`); messageRef.current?.focus(); return; }
    setSending(true);
    try {
      const r = await submitReport({
        data: {
          topic: topic!, message: message.trim(), matric: matric.trim() || undefined, name: name.trim() || undefined,
          contact: contact.trim() || undefined, page: search.from, errorCode: search.code, appVersion: APP_VERSION,
          device, deviceId: getDeviceId(), screenshot: shot ?? undefined, website: website || undefined,
        },
      });
      if (r.ok) { toast.dismiss(); setSentRef(r.ref); window.scrollTo({ top: 0 }); return; }
      toast.error(r.reason === "too_many"
        ? "You've sent several reports just now. Wait a little, then try again."
        : "Your report couldn't be sent. Check your internet and try again.");
    } catch {
      toast.error("Your report couldn't be sent. Check your internet and try again.");
    } finally {
      setSending(false);
    }
  }

  function again() {
    setSentRef(null); setTopic(null); setMessage(""); setShot(null); setTried(false);
  }

  if (sentRef) {
    return (
      <Page>
        <div className="mt-8 flex flex-col items-center text-center">
          <div className="flex h-20 w-20 items-center justify-center rounded-full bg-primary text-primary-foreground">
            <CheckCircle2 className="h-10 w-10" />
          </div>
          <h1 className="mt-5 font-display text-[28px] font-bold leading-8 tracking-tight">Report sent</h1>
          <p className="mt-2 text-base leading-6 text-muted-foreground">Your lecturer will see it on their dashboard. {contact.trim() ? "If they need more details, they'll contact you." : "Add a phone number next time if you'd like a reply."}</p>
        </div>
        <div className="mt-6 rounded-2xl border-2 border-dashed border-primary/30 bg-primary/5 p-5 text-center">
          <p className="text-xs font-semibold uppercase tracking-[0.1em] text-muted-foreground">Your reference</p>
          <p className="mt-1 font-mono text-3xl font-bold tracking-widest text-primary">R-{sentRef}</p>
          <button type="button" className="mt-2 inline-flex items-center gap-1.5 text-sm font-medium text-primary"
            onClick={() => { navigator.clipboard?.writeText(`R-${sentRef}`).then(() => toast.success("Copied"), () => {}); }}>
            <Copy className="h-3.5 w-3.5" /> Copy
          </button>
          <p className="mt-2 text-xs text-muted-foreground">Quote it if you speak to your lecturer about this problem.</p>
        </div>
        <div className="flex-grow" />
        <Button asChild className="mt-8 h-[52px] w-full rounded-full bg-foreground text-base font-semibold text-background hover:bg-foreground/85"><Link to="/">Back to home</Link></Button>
        <Button variant="ghost" className="mt-2 h-12 w-full rounded-full text-base" onClick={again}>Report another problem</Button>
      </Page>
    );
  }

  return (
    <Page>
      <h1 className="font-display text-[28px] font-bold leading-8 tracking-tight">Report a problem</h1>
      <p className="mt-2 text-base leading-6 text-muted-foreground">Something not working? Tell your lecturer what happened. The more detail you give, the faster it gets fixed.</p>
      {search.code && (
        <p className="mt-3 rounded-xl bg-secondary px-3 py-2 text-sm text-muted-foreground">Error code <strong className="font-mono text-foreground">{search.code}</strong> will be sent with your report.</p>
      )}

      <form onSubmit={send} className="mt-6 space-y-7" noValidate>
        {/* 1. Topic */}
        <fieldset>
          <legend className="text-sm font-semibold">1. What's it about? <span className="text-destructive">*</span></legend>
          <div className="mt-2.5 grid grid-cols-2 gap-2">
            {TOPICS.map((t) => {
              const Icon = t.icon;
              const on = topic === t.id;
              return (
                <button key={t.id} type="button" onClick={() => setTopic(t.id)} aria-pressed={on}
                  className={`flex min-h-[56px] items-center gap-2.5 rounded-2xl border px-3 py-2.5 text-left text-sm font-medium transition-colors ${on ? "border-primary bg-primary/10 text-foreground ring-1 ring-primary" : "bg-card hover:bg-secondary"}`}>
                  <Icon className={`h-5 w-5 shrink-0 ${on ? "text-primary" : "text-muted-foreground"}`} />
                  <span className="leading-tight">{t.label}</span>
                </button>
              );
            })}
          </div>
          {tried && problems.topic && <p className="mt-2 text-sm text-destructive">Choose one.</p>}
        </fieldset>

        {/* 2. What happened */}
        <div>
          <label htmlFor="report-message" className="text-sm font-semibold">2. What happened? <span className="text-destructive">*</span></label>
          <Textarea id="report-message" ref={messageRef} value={message} onChange={(e) => setMessage(e.target.value.slice(0, MAX))} rows={6}
            placeholder={current?.hint ?? "Tell us what happened and what you expected instead."}
            aria-invalid={tried && problems.message}
            className={`mt-2.5 min-h-[150px] rounded-2xl text-base ${tried && problems.message ? "border-destructive" : ""}`} />
          <div className="mt-1.5 flex justify-between text-xs text-muted-foreground">
            <span className={tried && problems.message ? "text-destructive" : ""}>{tooShort ? `At least ${MIN} characters` : "Thanks, that helps"}</span>
            <span>{message.length}/{MAX}</span>
          </div>
        </div>

        {/* 3. Screenshot */}
        <div>
          <p className="text-sm font-semibold">3. Screenshot <span className="font-normal text-muted-foreground">(optional)</span></p>
          <p className="mt-0.5 text-xs text-muted-foreground">A picture of the error message helps a lot.</p>
          <input ref={fileRef} type="file" accept="image/*" className="hidden" onChange={(e) => pickShot(e.target.files?.[0])} />
          {shot ? (
            <div className="relative mt-2.5 overflow-hidden rounded-2xl border bg-secondary">
              <img src={shot} alt="Your screenshot" className="max-h-72 w-full object-contain" />
              <button type="button" onClick={() => setShot(null)} aria-label="Remove screenshot"
                className="absolute right-2 top-2 flex h-9 w-9 items-center justify-center rounded-full bg-black/60 text-white"><X className="h-4 w-4" /></button>
            </div>
          ) : (
            <button type="button" onClick={() => fileRef.current?.click()} disabled={shotBusy}
              className="mt-2.5 flex h-[88px] w-full flex-col items-center justify-center gap-1 rounded-2xl border-2 border-dashed text-sm text-muted-foreground transition-colors hover:bg-secondary disabled:opacity-60">
              {shotBusy ? <Loader2 className="h-5 w-5 animate-spin" /> : <ImagePlus className="h-5 w-5" />}
              {shotBusy ? "Adding…" : "Add a screenshot"}
            </button>
          )}
        </div>

        {/* 4. About you */}
        <fieldset className="space-y-3">
          <legend className="text-sm font-semibold">4. About you <span className="font-normal text-muted-foreground">(so your lecturer can find your record)</span></legend>
          <div>
            <label htmlFor="report-matric" className="text-xs text-muted-foreground">Matric or UTME number</label>
            <Input id="report-matric" value={matric} onChange={(e) => setMatric(e.target.value.toUpperCase())} autoCapitalize="characters" placeholder="e.g. CSC/2021/001" className="mt-1 h-12 rounded-xl text-base" maxLength={40} />
          </div>
          <div>
            <label htmlFor="report-name" className="text-xs text-muted-foreground">Full name</label>
            <Input id="report-name" value={name} onChange={(e) => setName(e.target.value)} autoComplete="name" placeholder="First and last name" className="mt-1 h-12 rounded-xl text-base" maxLength={120} />
          </div>
          <div>
            <label htmlFor="report-contact" className="text-xs text-muted-foreground">Phone or WhatsApp, if you'd like a reply</label>
            <Input id="report-contact" value={contact} onChange={(e) => setContact(e.target.value)} type="tel" inputMode="tel" autoComplete="tel" placeholder="e.g. 0803 123 4567" className="mt-1 h-12 rounded-xl text-base" maxLength={60} />
          </div>
          {/* Hidden from people; bots fill every field */}
          <input type="text" name="website" value={website} onChange={(e) => setWebsite(e.target.value)} tabIndex={-1} autoComplete="off" aria-hidden="true" className="absolute -left-[9999px] h-0 w-0 opacity-0" />
        </fieldset>

        {/* What's sent automatically */}
        <div className="rounded-2xl bg-secondary/60 text-sm">
          <button type="button" onClick={() => setShowDetails((v) => !v)} aria-expanded={showDetails}
            className="flex w-full items-center justify-between gap-2 px-4 py-3 text-left text-muted-foreground">
            <span><Camera className="mr-1.5 inline h-4 w-4 align-[-3px]" />Also sent: your phone type and app version</span>
            <ChevronDown className={`h-4 w-4 shrink-0 transition-transform ${showDetails ? "rotate-180" : ""}`} />
          </button>
          {showDetails && (
            <dl className="space-y-1 border-t px-4 py-3 text-xs text-muted-foreground">
              <div className="flex gap-2"><dt className="w-20 shrink-0">Phone</dt><dd className="min-w-0 break-words text-foreground">{device || "Unknown"}</dd></div>
              <div className="flex gap-2"><dt className="w-20 shrink-0">App version</dt><dd className="text-foreground">{APP_VERSION}</dd></div>
              {search.from && <div className="flex gap-2"><dt className="w-20 shrink-0">Page</dt><dd className="min-w-0 break-words text-foreground">{search.from}</dd></div>}
              <p className="pt-1">Nothing else is collected. Your location and face are not sent.</p>
            </dl>
          )}
        </div>

        <Button type="submit" disabled={sending || shotBusy} className="h-[52px] w-full rounded-full bg-foreground text-base font-semibold text-background hover:bg-foreground/85">
          {sending ? <><Loader2 className="mr-2 h-4 w-4 animate-spin" /> Sending…</> : <><Send className="mr-2 h-4 w-4" /> Send report</>}
        </Button>
      </form>
    </Page>
  );
}

function Page({ children }: { children: React.ReactNode }) {
  return (
    <div className="min-h-[100svh] bg-background">
      <div className="mx-auto flex min-h-[100svh] w-full max-w-md flex-col px-5 py-6 sm:py-10">
        <Link to="/" className="inline-flex items-center gap-2 text-sm text-muted-foreground hover:text-foreground">
          <ArrowLeft className="h-4 w-4" /> Home
        </Link>
        <div className="mt-6 flex flex-grow flex-col">{children}</div>
        <p className="mt-8 text-center text-[11px] text-muted-foreground/70">Version {APP_VERSION}</p>
      </div>
    </div>
  );
}
