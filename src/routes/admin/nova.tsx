import { createFileRoute, Link, useNavigate, useRouter } from "@tanstack/react-router";
import { useEffect, useMemo, useRef, useState } from "react";
import { AnimatePresence, motion, useReducedMotion } from "framer-motion";
import { Check, Download, FileText, Loader2, Send, Volume2, VolumeX, X } from "lucide-react";
import { toast } from "sonner";
import { useStore } from "@/hooks/use-store";
import { useLecturerProfile } from "@/lib/lecturer-profile";
import { novaVoiceOn, setNovaVoiceOn, speakNova, unlockNovaAudio } from "@/lib/nova-voice";
import { NotifyStudents } from "@/components/admin/NotifyStudents";
import {
  addLink, disableLink, fetchStudents, generateToken, setTestActive, ANYWHERE_CENTRE, ANYWHERE_RADIUS,
  type AttendanceLink, type AttendanceRecord,
} from "@/lib/attendance-store";
import { supabase } from "@/lib/supabase";
import { canRecord, startRecording, type Recording } from "@/lib/nova-recorder";
import { askAttendanceAi, planNovaTask, transcribeNova, planNovaView } from "@/lib/ai-server";
import { checkinRows, runView, sessionRows, studentRows, testRows, viewSummary, type NovaView as NovaViewSpec, type ViewResult } from "@/lib/nova-view";
import { NovaView } from "@/components/admin/NovaView";
import { checkStatus } from "@/components/admin/ui";
import { AI_PAGES } from "@/lib/ai-app-guide";
import { friendlyError } from "@/lib/friendly-error";
import { keywordTask, voiceConfirm, type NovaTask } from "@/lib/nova-task";
import { surveyAnchor } from "@/lib/geo";
import { useLiveLink } from "@/routes/admin/index";
import {
  AbsentBars, Card, MixDonut, PctBar, Tile, TrendChart, bandColor, bandsOf, fadeUp, C, type ClassPoint,
} from "@/components/admin/nova-charts";

export const Route = createFileRoute("/admin/nova")({
  head: () => ({ meta: [{ title: "Ask — Attendly" }] }),
  validateSearch: (s: Record<string, unknown>): { q?: string } => (typeof s.q === "string" && s.q ? { q: s.q.slice(0, 200) } : {}),
  component: NovaPage,
});

/* ---------- Reading the question ---------- */

type Intent = "absent" | "risk" | "export" | "pdf";
type Period = "week" | "month" | "lastMonth" | "all";
type Ask = { text: string; intent: Intent | null; period: Period; course: string | null; viaMic: boolean; n: number };

const CHIPS: { label: string; q: string; live?: boolean }[] = [
  { label: "Start attendance", q: "Start attendance" },
  { label: "Who missed class this month?", q: "Who missed class this month?" },
  { label: "Who is at risk?", q: "Who is at risk?" },
  { label: "End check-in", q: "End check-in", live: true },
  { label: "Export absences", q: "Export absences" },
];

function readIntent(t: string): Intent | null {
  const s = t.toLowerCase();
  if (/\b(pdf|report)\b/.test(s)) return "pdf";
  if (/\b(export|excel|download|sheet|spreadsheet|csv)\b/.test(s)) return "export";
  if (/\b(risk|fail|failing|danger|below)\b/.test(s)) return "risk";
  if (/\b(absent|absence|absences|missed|miss|attend|attended|attendance|didn'?t come|did not come|not come)\b/.test(s)) return "absent";
  return null;
}

function readPeriod(t: string): Period | null {
  const s = t.toLowerCase();
  if (/last month/.test(s)) return "lastMonth";
  if (/(this|past|last) week|\bweek\b/.test(s)) return "week";
  if (/all time|ever|so far|semester|session/.test(s)) return "all";
  if (/this month|\bmonth\b/.test(s)) return "month";
  return null;
}

const norm = (c: string) => c.replace(/\s+/g, "").toUpperCase();

function readCourse(t: string, known: string[]): string | null {
  const m = t.match(/[A-Z]{3}\s?\d{3}/i);
  if (!m) return null;
  return known.find((k) => norm(k) === norm(m[0])) ?? null;
}

/* ---------- Building the answer from the device's own data ---------- */

type Student = {
  key: string; name: string; matric: string; held: number; attended: number; missed: number; pct: number;
  lastCame: number | null; streak: number;
};
type Report = {
  course: string; periodLabel: string; periodPhrase: string; fileTag: string;
  classes: { id: string; at: number; absent: number }[];
  students: Student[]; checkIns: number;
};

const MONTH = (d: Date) => d.toLocaleDateString("en-GB", { month: "long" });

function range(p: Period, now = new Date()): { from: number; to: number; label: string; phrase: string; tag: string } {
  if (p === "week") {
    const d = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    d.setDate(d.getDate() - ((d.getDay() + 6) % 7)); // Monday
    const lbl = d.toLocaleDateString("en-GB", { day: "numeric", month: "short" });
    return { from: d.getTime(), to: Infinity, label: `Week of ${lbl}`, phrase: "this week", tag: `Week_of_${lbl.replace(/\s+/g, "_")}` };
  }
  if (p === "lastMonth") {
    const a = new Date(now.getFullYear(), now.getMonth() - 1, 1);
    const b = new Date(now.getFullYear(), now.getMonth(), 1);
    return { from: a.getTime(), to: b.getTime(), label: MONTH(a), phrase: `in ${MONTH(a)}`, tag: MONTH(a) };
  }
  if (p === "all") return { from: -Infinity, to: Infinity, label: "All time", phrase: "so far", tag: "All_time" };
  const a = new Date(now.getFullYear(), now.getMonth(), 1);
  return { from: a.getTime(), to: Infinity, label: MONTH(a), phrase: "this month", tag: MONTH(a) };
}

const isAttendance = (l: AttendanceLink) => (l.linkType ?? "attendance") === "attendance";
const courseOf = (c: string | undefined) => (c || "").trim().toUpperCase();
const keyOf = (r: AttendanceRecord) => (r.matricNumber || r.fullName).toUpperCase();

/** Every course code with at least one class, as the data spells it. */
function knownCourses(links: AttendanceLink[]): string[] {
  return [...new Set(links.filter(isAttendance).map((l) => courseOf(l.courseCode)).filter(Boolean))];
}

function build(links: AttendanceLink[], records: AttendanceRecord[], period: Period, named: string | null): Report | null {
  const r = range(period);
  const att = links.filter(isAttendance);
  const inPeriod = att.filter((l) => { const t = new Date(l.createdAt).getTime(); return t >= r.from && t < r.to; });
  let course = named;
  if (!course) {
    const count = new Map<string, number>();
    for (const l of inPeriod) { const c = courseOf(l.courseCode); if (c) count.set(c, (count.get(c) ?? 0) + 1); }
    course = [...count.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
  }
  if (!course) return null;
  const classes = inPeriod.filter((l) => courseOf(l.courseCode) === course)
    .map((l) => ({ id: l.id, at: new Date(l.createdAt).getTime() })).sort((a, b) => a.at - b.at);
  if (classes.length === 0) return null;

  // The class list: everyone who has checked in to any class of this course at least once
  const allIds = new Set(att.filter((l) => courseOf(l.courseCode) === course).map((l) => l.id));
  const courseRecs = records.filter((x) => x.linkId && allIds.has(x.linkId));
  const people = new Map<string, { name: string; matric: string; latest: number; lastCame: number; came: Set<string> }>();
  for (const x of courseRecs) {
    const k = keyOf(x);
    const t = new Date(x.submittedAt).getTime();
    const p = people.get(k) ?? { name: x.fullName, matric: x.matricNumber, latest: -Infinity, lastCame: -Infinity, came: new Set<string>() };
    if (t > p.latest) { p.latest = t; p.name = x.fullName || p.name; p.matric = x.matricNumber || p.matric; }
    p.lastCame = Math.max(p.lastCame, t);
    p.came.add(x.linkId!);
    people.set(k, p);
  }
  const held = classes.length;
  const students: Student[] = [...people.entries()].map(([key, p]) => {
    const attended = classes.filter((c) => p.came.has(c.id)).length;
    let streak = 0;
    for (let i = classes.length - 1; i >= 0 && !p.came.has(classes[i].id); i--) streak++;
    return {
      key, name: p.name, matric: p.matric, held, attended, missed: held - attended,
      pct: Math.round((attended / held) * 100), lastCame: Number.isFinite(p.lastCame) ? p.lastCame : null, streak,
    };
  }).sort((a, b) => b.missed - a.missed || a.name.localeCompare(b.name));
  const withAbsent = classes.map((c) => ({ ...c, absent: students.filter((s) => !people.get(s.key)!.came.has(c.id)).length }));
  const ids = new Set(classes.map((c) => c.id));
  return {
    course, periodLabel: r.label, periodPhrase: r.phrase, fileTag: r.tag, classes: withAbsent, students,
    checkIns: records.filter((x) => x.linkId && ids.has(x.linkId)).length,
  };
}

const day = (t: number) => new Date(t).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short" });

function lastCameText(t: number | null): string {
  if (t === null) return "—";
  const days = Math.floor((Date.now() - t) / 86_400_000);
  if (days <= 0) return "Today";
  if (days === 1) return "Yesterday";
  if (days < 7) return new Date(t).toLocaleDateString("en-GB", { weekday: "long" });
  return new Date(t).toLocaleDateString("en-GB", { day: "numeric", month: "short" });
}

/** The honest reason a student is at risk, from their own check-ins. */
function reason(s: Student): string {
  if (s.attended === 0) return s.lastCame ? `Has not come since ${new Date(s.lastCame).toLocaleDateString("en-GB", { day: "numeric", month: "long" })}.` : "Has not come to any class yet.";
  if (s.streak >= 3) return `Missed the last ${s.streak} classes in a row.`;
  return `Came to ${s.attended} of ${s.held} classes.`;
}

const atRisk = (rep: Report) => (rep.classes.length >= 3 ? rep.students.filter((s) => s.pct < 75).sort((a, b) => a.pct - b.pct) : []);

function summary(rep: Report, intent: Intent): string {
  const absent = rep.students.filter((s) => s.missed > 0).length;
  if (intent === "risk") {
    const n = atRisk(rep).length;
    if (rep.classes.length < 3) return `${rep.course} has had ${rep.classes.length} class${rep.classes.length === 1 ? "" : "es"} ${rep.periodPhrase}, so it's too early to tell who is at risk.`;
    return n ? `${n} student${n === 1 ? " is" : "s are"} below 75% attendance in ${rep.course} ${rep.periodPhrase}.` : `Nobody is below 75% attendance in ${rep.course} ${rep.periodPhrase}.`;
  }
  if (intent === "export") return `Your ${rep.course} absences file is ready, with ${rep.students.length} students and ${rep.classes.length} classes.`;
  return `${absent} student${absent === 1 ? "" : "s"} missed at least one ${rep.course} class ${rep.periodPhrase}.`;
}

/* ---------- Files ---------- */

const fileBase = (rep: Report) => `${norm(rep.course)}_${rep.fileTag}_absences`;

function saveBlob(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url; a.download = name;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

function saveCsv(rep: Report) {
  const cell = (v: string | number) => { const s = String(v); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
  const rows = [["Name", "Matric number", "Classes held", "Attended", "Missed", "Attendance %", "Last came"]];
  for (const s of rep.students) rows.push([s.name, s.matric, String(s.held), String(s.attended), String(s.missed), `${s.pct}%`, s.lastCame ? new Date(s.lastCame).toLocaleDateString("en-GB") : ""]);
  saveBlob(new Blob(["\uFEFF" + rows.map((r) => r.map(cell).join(",")).join("\r\n")], { type: "text/csv;charset=utf-8" }), `${fileBase(rep)}.csv`);
}

async function savePdf(rep: Report) {
  const { default: jsPDF } = await import("jspdf");
  const { default: autoTable } = await import("jspdf-autotable");
  const doc = new jsPDF({ unit: "mm", format: "a4" });
  doc.setFont("helvetica", "bold"); doc.setFontSize(16);
  doc.text(`${rep.course} attendance`, 14, 18);
  doc.setFont("helvetica", "normal"); doc.setFontSize(10); doc.setTextColor(100);
  doc.text(`${rep.periodLabel}  ·  ${rep.classes.length} classes  ·  made ${new Date().toLocaleDateString("en-GB")}`, 14, 25);
  doc.setTextColor(0); doc.setFontSize(11);
  doc.text(summary(rep, "absent"), 14, 33, { maxWidth: 182 });
  autoTable(doc, {
    startY: 40,
    head: [["Student", "Matric", "Held", "Came", "Missed", "Attendance", "Last came"]],
    body: rep.students.map((s) => [s.name, s.matric || "—", s.held, s.attended, s.missed, `${s.pct}%`, s.lastCame ? new Date(s.lastCame).toLocaleDateString("en-GB") : "—"]),
    styles: { fontSize: 9, cellPadding: 2 },
    headStyles: { fillColor: [15, 61, 46], textColor: 255, fontStyle: "bold" },
    alternateRowStyles: { fillColor: [242, 242, 247] },
  });
  doc.save(`${fileBase(rep)}.pdf`);
}

/* ---------- Speech ---------- */

type Recognition = {
  lang: string; interimResults: boolean; continuous: boolean;
  onresult: ((e: { results: ArrayLike<ArrayLike<{ transcript: string }> & { isFinal?: boolean }> }) => void) | null;
  onend: (() => void) | null; onaudiostart?: (() => void) | null; onerror: ((e: { error?: string }) => void) | null;
  start: () => void; stop: () => void;
};
function recognitionCtor(): (new () => Recognition) | null {
  if (typeof window === "undefined") return null;
  const w = window as unknown as { SpeechRecognition?: new () => Recognition; webkitSpeechRecognition?: new () => Recognition };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null;
}

/* ---------- Page ---------- */

function NovaPage() {
  const { links, records } = useStore();
  const ai = useLecturerProfile().ai;
  const { q } = Route.useSearch();
  const reduce = useReducedMotion() ?? false;
  const [text, setText] = useState("");
  const [ask, setAsk] = useState<Ask | null>(null);
  const [canTalk, setCanTalk] = useState(false);
  const [listening, setListening] = useState(false);
  // True while Nova's voice is playing (Fish Audio or the device voice)
  const [speaking, setSpeaking] = useState(false);
  const [micReady, setMicReady] = useState(false); // the mic is really open: safe to speak
  const [voiceOn, setVoiceOn] = useState(true);
  useEffect(() => { setVoiceOn(novaVoiceOn()); }, []);
  useEffect(() => {
    const on = (e: Event) => setSpeaking(!!(e as CustomEvent).detail);
    window.addEventListener("nova:speaking", on);
    return () => window.removeEventListener("nova:speaking", on);
  }, []);
  // What the mic is hearing right now, before it's final
  const [interim, setInterim] = useState("");
  const [typing, setTyping] = useState(false);
  const [voiceNote, setVoiceNote] = useState("");
  // What the open task card is waiting for, so the status line can say it
  const [taskState, setTaskState] = useState<TaskState>("idle");
  const router = useRouter();
  const rec = useRef<Recognition | null>(null);
  const backup = useRef<Recording | null>(null);
  const [hearing, setHearing] = useState(false); // a recording is being turned into text
  useEffect(() => { setCanTalk(!!recognitionCtor() || canRecord()); return () => { try { rec.current?.stop(); } catch { /* ignore */ } backup.current?.stop(); }; }, []);

  /** Backup ears: record until the lecturer stops talking, then let the AI write it down. */
  async function listenBackup() {
    setVoiceNote(""); setInterim(""); setMicReady(false); setListening(true);
    let r: Recording;
    try { r = await startRecording(() => setInterim("…")); }
    catch { setListening(false); setVoiceNote(await explainBlocked()); return; }
    backup.current = r;
    setMicReady(true);
    const wav = await r.done;
    backup.current = null; setListening(false); setMicReady(false); setInterim("");
    if (!wav) { setVoiceNote("I didn't hear anything. Tap me and try again."); return; }
    setHearing(true);
    try {
      const { data } = (await supabase?.auth.getSession()) ?? { data: { session: null } };
      const token = data.session?.access_token;
      if (!token) { setVoiceNote("Sign in again to use voice, or type instead."); return; }
      const t = await transcribeNova({ data: { accessToken: token, audio: wav } });
      if (!t.ok) { setVoiceNote(t.message); return; }
      if (!t.text) { setVoiceNote("I didn't catch that. Tap me and try again."); return; }
      void handle(t.text, true);
    } catch { setVoiceNote("Couldn't reach the AI service. Check your connection and try again."); }
    finally { setHearing(false); }
  }

  const known = useMemo(() => knownCourses(links), [links]);
  const navigate = useNavigate();
  const { tests } = useStore();
  // The running check-in: the newest active, unexpired attendance link (re-checked every second)
  const { live } = useLiveLink(links);
  const [job, setJob] = useState<Job | null>(null);
  const seq = useRef(0);

  /** Anything said or typed: a question goes to the analytics, a task gets a confirm card. */
  async function handle(said: string, viaMic = false) {
    const t = said.trim();
    if (!t) return;
    const n = ++seq.current;
    const testList = tests.slice(0, 50).map((x) => ({ id: x.id, title: x.title.slice(0, 200) }));
    const local = keywordTask(t, testList);
    // Clear attendance questions and refusals need no AI: answer them straight away
    if (local.kind === "analytics" && (readIntent(t) || readPeriod(t)) && !/\b(start|end|stop|notify|remind|turn|go to|open|take|send|draft|tell|activate)\b/i.test(t)) { setJob(null); run(t, viaMic); return; }
    if (local.kind === "refused" || local.kind === "end_attendance" && /^end check-?in$/i.test(t)) { setText(t); setAsk(null); setJob({ n, text: t, viaMic, task: local }); return; }
    // A plain question ("how do I…", "what is…") needs no task planning: go straight to the answer (one AI call, not two)
    if (local.kind === "unknown" && /^(how|what|why|where|when|which|who|can|could|is|are|do|does|should|explain|tell me|help)\b/i.test(t)
      && !/\b(start|end|stop|notify|remind|turn on|turn off|activate|switch on|switch off)\b/i.test(t)) { setJob(null); run(t, viaMic); return; }
    setText(t);
    setAsk(null);
    setJob({ n, text: t, viaMic, task: null });
    let task: NovaTask = local;
    try {
      const { data } = (await supabase?.auth.getSession()) ?? { data: { session: null } };
      const token = data.session?.access_token;
      if (token) {
        // Never wait more than 5 seconds for the planner: the keyword reading stands in if it's slow
        const r = await Promise.race([
          planNovaTask({ data: {
            accessToken: token, text: t.slice(0, 500), today: new Date().toDateString(), courses: known.slice(0, 50),
            tests: testList, live: !!live,
          } }),
          new Promise<null>((ok) => setTimeout(() => ok(null), 5000)),
        ]);
        if (r && r.ok && r.task.kind !== "unknown") task = r.task;
      }
    } catch { /* offline: the keyword reading stands */ }
    if (seq.current !== n) return; // a newer request came in while this one was thinking
    if (task.kind === "analytics") { setJob(null); run(task.question, viaMic); return; }
    if (task.kind === "open_page") { setJob(null); void navigate({ to: task.page }); return; }
    if (task.kind === "unknown") { setJob(null); run(t, viaMic); return; }
    setJob({ n, text: t, viaMic, task });
  }

  function run(question: string, viaMic = false) {
    const t = question.trim();
    if (!t) return;
    setText(t);
    const period = readPeriod(t);
    let intent = readIntent(t);
    // "This week" on its own: the last question again, for this week
    if (!intent && period) intent = ask?.intent ?? "absent";
    setAsk((p) => ({ text: t, intent, period: period ?? "month", course: readCourse(t, known) ?? (intent && !readIntent(t) ? p?.course ?? null : null), viaMic, n: (p?.n ?? 0) + 1 }));
  }

  // A question passed in the link (?q=...) runs once on load
  const ranQ = useRef(false);
  useEffect(() => { if (q && !ranQ.current) { ranQ.current = true; void handle(q); } }, [q]); // eslint-disable-line react-hooks/exhaustive-deps

  function listen() {
    const Ctor = recognitionCtor();
    if (!Ctor) return;
    if (listening) { try { rec.current?.stop(); } catch { /* ignore */ } return; }
    const r = new Ctor();
    r.lang = micLang(); r.interimResults = true; r.continuous = false;
    setMicReady(false);
    r.onaudiostart = () => { setMicReady(true); setVoiceNote(""); };
    r.onresult = (e) => {
      const all = Array.from(e.results);
      const said = all.map((x) => x[0]?.transcript ?? "").join(" ").trim();
      if (all.length && all.every((x) => x.isFinal)) { setInterim(""); if (said) void handle(said, true); }
      else setInterim(said);
    };
    r.onerror = (e) => {
      setListening(false); setInterim(""); setMicReady(false);
      // The phone's own English (e.g. en-NG) isn't supported everywhere: fall back to US English and try again at once
      if (e.error === "language-not-supported" && !plainLang) { plainLang = true; setTimeout(() => listen(), 50); return; }
      if (!e.error || e.error === "aborted") return;
      if (e.error === "no-speech") { setVoiceNote("I didn't hear anything. Tap me and try again."); return; }
      if (e.error === "not-allowed" || e.error === "service-not-allowed") {
        // The mic may be fine and only the phone's voice typing is off (iPhone: Dictation): switch to the backup ears
        void explainBlocked().then((note) => { if (note.startsWith("Mic allowed") && canRecord()) useBackup = true; setVoiceNote(note); });
        return;
      }
      setVoiceNote(micProblem(e.error));
    };
    r.onend = () => { setListening(false); setInterim(""); setMicReady(false); };
    rec.current = r;
    try { r.start(); setListening(true); } catch { setListening(false); }
  }

  const report = useMemo(() => (ask?.intent ? build(links, records, ask.period, ask.course) : null), [ask, links, records]);

  function close() {
    if (router.history.canGoBack()) router.history.back();
    else void navigate({ to: "/admin" });
  }
  const closeRef = useRef(close);
  closeRef.current = close;
  // Esc closes the screen, unless a dialog on top of it is open
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented || document.querySelector('[role="dialog"]')) return;
      closeRef.current();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  function tapOrb() {
    if (!canTalk) { setTyping(true); setVoiceNote("Voice isn't available on this browser — type instead"); return; }
    if (hearing) return;
    if (listening && backup.current) { backup.current.stop(); return; }
    setVoiceNote("");
    unlockNovaAudio();
    if (useBackup || !recognitionCtor()) { void listenBackup(); return; }
    listen();
  }

  const typeRef = useRef<HTMLInputElement | null>(null);
  useEffect(() => { if (typing) typeRef.current?.focus(); }, [typing]);

  const busy = !!job && (!job.task || taskState === "busy");
  const status = voiceNote || (listening ? (micReady ? "Listening — speak now" : "Opening the mic…") : hearing ? "Working out what you said…" : speaking ? "Talking…" : busy ? "Thinking…" : job && taskState === "wait" ? "Say \u201cyes\u201d or tap a button"
    : ask || (job && taskState === "done") ? "Done" : "Ready");
  const words = listening ? interim : (job?.text ?? ask?.text ?? "");
  const idle = !ask && !job;

  return (
    <main aria-label={ai} className="fixed inset-0 z-[60] flex flex-col overflow-hidden bg-[#06140f] text-[#f4f4f4]"
      style={{ paddingTop: "env(safe-area-inset-top)", paddingBottom: "env(safe-area-inset-bottom)" }}>
      <header className="flex shrink-0 items-center justify-between gap-3 px-4 py-4 md:px-8 md:py-6">
        <p className="min-w-0 truncate text-[14px] text-[#c6c6c6]">{ai} · your attendance assistant</p>
        <div className="flex shrink-0 items-center gap-2">
        <button type="button" onClick={() => { const on = !voiceOn; setVoiceOn(on); setNovaVoiceOn(on); if (on) unlockNovaAudio(); }}
          aria-pressed={voiceOn} aria-label={voiceOn ? "Voice on: tap to mute answers" : "Voice off: tap to hear answers"}
          className="grid h-12 w-12 shrink-0 place-items-center rounded-full bg-white/[0.08] text-[#f4f4f4] hover:bg-white/[0.14]">
          {voiceOn ? <Volume2 className="h-5 w-5" /> : <VolumeX className="h-5 w-5" />}
        </button>
        <button type="button" onClick={close} aria-label={`Close ${ai}`}
          className="grid h-12 w-12 shrink-0 place-items-center rounded-full bg-white/[0.08] text-[#f4f4f4] hover:bg-white/[0.14]">
          <X className="h-5 w-5" />
        </button>
        </div>
      </header>

      {/* Idle: big orb in the middle. With an answer up: a small orb row at the top, and the answer gets the whole screen */}
      <div className={idle ? "flex shrink-0 flex-col items-center px-4 text-center" : "mx-auto flex w-full max-w-[1280px] shrink-0 items-center gap-4 px-4 text-left md:px-8"}>
        <div className="relative shrink-0">
          {idle && <div aria-hidden="true" className="pointer-events-none absolute left-1/2 top-1/2 -z-10 h-[520px] w-[520px] -translate-x-1/2 -translate-y-1/2 rounded-full md:h-[900px] md:w-[900px]"
            style={{ background: "radial-gradient(circle, rgba(52,199,89,.22), rgba(6,20,15,0) 65%)" }} />}
          <button type="button" onClick={tapOrb} aria-label={listening ? "Stop listening" : `Talk to ${ai}`} aria-pressed={listening}
            className={`relative block rounded-full transition-[width,height] duration-500 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-[#a7f0ba] ${idle ? "h-[200px] w-[200px] md:h-[340px] md:w-[340px]" : "h-14 w-14 md:h-16 md:w-16"}`}>
            {/* Light ring: still ball, a light runs around it — slow when listening, quick when thinking, bright when talking */}
            <span aria-hidden="true" className={`nova-light nova-light-soft ${listening ? "is-listening" : speaking ? "is-speaking" : busy || hearing ? "is-thinking" : ""}`} />
            <span aria-hidden="true" className={`nova-light ${listening ? "is-listening" : speaking ? "is-speaking" : busy || hearing ? "is-thinking" : ""}`} />
            <img src="/nova-orb-green.webp" alt="" className="relative h-full w-full rounded-full" style={{ boxShadow: idle ? "0 0 120px rgba(52,199,89,.45)" : "0 0 28px rgba(52,199,89,.45)" }} />
          </button>
        </div>
        <div className={idle ? "contents" : "min-w-0 flex-1"}>
        <p role="status" aria-live="polite" className={`${idle ? "mt-6" : ""} ${voiceNote ? "mx-auto max-w-[360px] text-[15px] font-medium leading-[22px] text-[#ffd60a] md:max-w-[560px] md:text-[16px]" : "text-[12px] font-semibold uppercase tracking-[0.12em] text-[#a7f0ba] md:text-[14px]"}`}>{status}</p>
        <p className={`font-semibold text-[#f4f4f4] ${idle ? `mt-2 max-w-[340px] md:max-w-[820px] ${listening ? "text-[18px] leading-[26px] md:text-[26px] md:leading-[34px]" : "text-[22px] leading-[30px] md:text-[36px] md:leading-[46px]"}` : "mt-0.5 line-clamp-2 text-[16px] leading-[22px] md:text-[20px] md:leading-[28px]"}`}>
          {words ? `\u201c${words}\u201d` : "Tap me and talk. I can answer questions or do things for you."}
        </p>
        </div>
      </div>

      <div className={`mx-auto mt-4 min-h-0 w-full flex-1 overflow-y-auto px-4 pb-4 ${idle ? "max-w-[880px]" : "max-w-[1280px] md:px-8"}`}>
        <AnimatePresence mode="wait">
          {job && !ask && (
            <motion.div key={`job-${job.n}-${job.task ? "task" : "plan"}`} initial={{ opacity: 1 }} exit={{ opacity: 0, transition: { duration: reduce ? 0 : 0.15 } }}>
              <TaskPanel job={job} live={live} records={records} tests={tests} known={known} links={links} reduce={reduce} ai={ai}
                onState={setTaskState} onClose={() => setJob(null)} />
            </motion.div>
          )}
          {ask && (
            <motion.div key={ask.n} initial={{ opacity: 1 }} exit={{ opacity: 0, transition: { duration: reduce ? 0 : 0.15 } }}>
              <Answer ask={ask} report={report} reduce={reduce} ai={ai} onPick={run} />
            </motion.div>
          )}
        </AnimatePresence>
      </div>

      <div className="flex shrink-0 flex-col items-center gap-4 px-4 pt-2 mb-6 md:mb-10">
        {idle && !listening && (
          <Chips onPick={(c) => { setVoiceNote(""); unlockNovaAudio(); void handle(c); }} live={!!live} className="flex flex-col items-center gap-2 md:flex-row md:flex-wrap md:justify-center" />
        )}
        {typing ? (
          <form onSubmit={(e) => { e.preventDefault(); setVoiceNote(""); unlockNovaAudio(); void handle(text); }}
            className="flex h-[52px] w-full max-w-[358px] items-center gap-2.5 rounded-[26px] border border-white/[0.18] bg-white/[0.08] py-1.5 pl-[18px] pr-1.5 md:w-[640px] md:max-w-none">
            <label htmlFor="nova-ask" className="sr-only">Ask {ai}</label>
            <input id="nova-ask" ref={typeRef} type="text" value={text} onChange={(e) => setText(e.target.value)} autoComplete="off"
              placeholder="Type a question or a task…"
              className="min-w-0 flex-1 border-0 bg-transparent text-[16px] text-white outline-none placeholder:text-white/50" />
            <button type="submit" aria-label="Send" className="grid h-10 w-10 shrink-0 place-items-center rounded-full bg-[#34c759] text-[#06140f]">
              <Send className="h-4 w-4" />
            </button>
          </form>
        ) : (
          <button type="button" onClick={() => setTyping(true)}
            className="h-11 rounded-full border border-white/[0.18] px-5 text-[14px] font-semibold text-[#f4f4f4] hover:bg-white/[0.08]">
            Type instead
          </button>
        )}
      </div>
    </main>
  );
}

function Chips({ onPick, active, live = false, className = "flex flex-wrap gap-2" }: { onPick: (q: string) => void; active?: string; live?: boolean; className?: string }) {
  return (
    <div className={className}>
      {CHIPS.filter((c) => !c.live || live).map((c) => {
        const on = active === c.q;
        return (
          <button key={c.q} type="button" onClick={() => onPick(c.q)}
            className={`rounded-[18px] border px-3.5 py-2 text-[14px] transition-colors ${on ? "border-[#34c759] bg-[#34c759] text-[#06140f]" : "border-white/[0.18] text-[#e0e0e0] hover:bg-white/[0.08]"}`}>
            {c.label}
          </button>
        );
      })}
    </div>
  );
}

const rise = (reduce: boolean, i: number) => (reduce
  ? { initial: false as const }
  : { initial: { opacity: 0, y: 18, scale: 0.98 }, animate: { opacity: 1, y: 0, scale: 1 }, transition: { duration: 0.55, ease: [0.2, 0.8, 0.2, 1] as const, delay: i * 0.15 } });

function Answer({ ask, report, reduce, ai, onPick }: { ask: Ask; report: Report | null; reduce: boolean; ai: string; onPick: (q: string) => void }) {
  // The three "thinking" steps tick one after another, then the cards rise in
  const [step, setStep] = useState(reduce ? 3 : 0);
  useEffect(() => {
    if (reduce || !ask.intent || !report) { setStep(3); return; }
    const ts = [1, 2, 3].map((n) => setTimeout(() => setStep(n), n * 250));
    return () => ts.forEach(clearTimeout);
  }, [ask.n, reduce]); // eslint-disable-line react-hooks/exhaustive-deps

  // Spoken summary, only when the question was spoken
  const spoke = useRef(false);
  useEffect(() => {
    if (step === 3 && (ask.viaMic || novaVoiceOn()) && ask.intent && !spoke.current) {
      spoke.current = true;
      void speakNova(report && ask.intent ? summary(report, ask.intent) : !ask.intent ? "I can't work that out yet. Try one of the suggestions." : "I don't have any classes for that yet.");
    }
  }, [step, ask, report]);

  // An answer that asked for a PDF makes it straight away
  const madePdf = useRef(false);
  useEffect(() => {
    if (step === 3 && ask.intent === "pdf" && report && !madePdf.current) {
      madePdf.current = true;
      savePdf(report).catch(() => toast.error("The PDF couldn't be made. Try again."));
    }
  }, [step, ask, report]);

  if (!ask.intent) return <GeneralAnswer ask={ask} reduce={reduce} onPick={onPick} />;
  if (!report) {
    const r = range(ask.period);
    return (
      <motion.section {...rise(reduce, 0)} className="flex flex-col items-start gap-3 rounded-[20px] border border-white/[0.14] bg-white/[0.07] p-5 sm:flex-row sm:items-center">
        <img src="/nova-orb-green.webp" alt="" className="h-10 w-10 shrink-0 rounded-full" />
        <p className="flex-1 text-[15px] leading-snug">
          {ask.course ? `There are no ${ask.course} classes ${r.phrase} yet.` : `There are no classes ${r.phrase} yet.`}{" "}
          Start a check-in from Live session and I'll have something to show you.
        </p>
        <Link to="/admin/live" className="grid h-10 shrink-0 place-items-center rounded-full bg-[#34c759] px-4 text-[15px] font-semibold text-[#06140f]">Go to Live session</Link>
      </motion.section>
    );
  }

  const pdfIntent = ask.intent === "pdf";
  const intent = pdfIntent ? "absent" : ask.intent;
  return (
    <div className="flex flex-col gap-4">
      <Progress step={step} report={report} />
      {step >= 3 && (
        <>
          {intent === "absent" && <AbsentCards rep={report} reduce={reduce} ai={ai} pdfNote={pdfIntent} />}
          {intent === "risk" && <RiskCards rep={report} reduce={reduce} />}
          {intent === "export" && <ExportCard rep={report} reduce={reduce} />}
          <p className="px-1 text-[12.5px] text-[#c6c6c6]">Based on students who have come at least once to a {report.course} class.</p>
        </>
      )}
    </div>
  );
}

function Progress({ step, report }: { step: number; report: Report }) {
  const items = [
    `Read ${report.checkIns.toLocaleString()} check-in${report.checkIns === 1 ? "" : "s"}`,
    `Matched ${report.students.length} student${report.students.length === 1 ? "" : "s"}`,
    "Built your report",
  ];
  return (
    <div className="flex flex-wrap gap-2 text-[13px] text-[#c6c6c6]" aria-live="polite">
      {items.map((t, i) => (
        <motion.span key={t} initial={false} animate={{ opacity: step > i ? 1 : 0.35 }}
          className="flex h-7 items-center gap-1.5 rounded-full bg-white/[0.07] px-3">
          <Check className={`h-3.5 w-3.5 ${step > i ? "text-[#34c759]" : "text-white/40"}`} />{t}
        </motion.span>
      ))}
    </div>
  );
}

function useCount(to: number, reduce: boolean, delay = 0): number {
  const [v, setV] = useState(reduce ? to : 0);
  useEffect(() => {
    if (reduce) { setV(to); return; }
    let raf = 0;
    const start = performance.now() + delay * 1000;
    const tick = (now: number) => {
      const k = Math.min(1, Math.max(0, (now - start) / 700));
      setV(Math.round(to * (1 - Math.pow(1 - k, 3))));
      if (k < 1) raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [to, reduce, delay]);
  return v;
}

function classPoints(rep: Report): ClassPoint[] {
  const size = rep.students.length;
  const list = [...rep.classes].sort((a, b) => a.at - b.at);
  const worst = list.reduce<(typeof list)[number] | null>((w, c) => (c.absent > 0 && (!w || c.absent > w.absent) ? c : w), null);
  return list.map((c) => ({
    id: c.id, full: day(c.at), absent: c.absent, worst: c.id === worst?.id,
    short: new Date(c.at).toLocaleDateString("en-GB", { day: "numeric", month: "short" }),
    present: size ? Math.round(((size - c.absent) / size) * 100) : 0,
  }));
}

const avgPct = (rep: Report) => (rep.students.length ? Math.round(rep.students.reduce((a, s) => a + s.pct, 0) / rep.students.length) : 0);
const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? "" : "s"}`;

/** "Up 6 points since 3 Mar", from the first class to the last. */
function trendCaption(pts: ClassPoint[]): string {
  if (pts.length < 2) return "One class so far";
  const d = pts[pts.length - 1].present - pts[0].present;
  return d === 0 ? `Steady since ${pts[0].short}` : `${d > 0 ? "Up" : "Down"} ${plural(Math.abs(d), "point")} since ${pts[0].short}`;
}

function TrendCard({ rep, pts, reduce, i, className }: { rep: Report; pts: ClassPoint[]; reduce: boolean; i: number; className: string }) {
  return (
    <Card title="Attendance over time" sub="Share of the class present at each class" reduce={reduce} i={i} className={className}>
      {rep.students.length === 0 ? (
        <p className="mt-4 text-[15px] text-[#a1a1a6]">No students have checked in yet.</p>
      ) : pts.length < 2 ? (
        <div className="mt-6 flex flex-col items-start gap-1">
          <p className="font-display text-[56px] font-semibold leading-none tabular-nums" style={{ color: bandColor(pts[0]?.present ?? 0) }}>
            {pts[0]?.present ?? 0}<span className="text-[28px] font-medium text-[#a1a1a6]">%</span>
          </p>
          <p className="text-[13px] text-[#a1a1a6]">present on {pts[0] ? pts[0].full : "the only class"}. The line appears after the next class.</p>
        </div>
      ) : (
        <TrendChart data={pts} reduce={reduce} />
      )}
    </Card>
  );
}

function MixCard({ rep, reduce, i, className }: { rep: Report; reduce: boolean; i: number; className: string }) {
  return (
    <Card title="Attendance mix" sub="Students by their attendance" reduce={reduce} i={i} className={className}>
      {rep.students.length === 0
        ? <p className="mt-4 text-[15px] text-[#a1a1a6]">No students yet.</p>
        : <MixDonut bands={bandsOf(rep.students.map((s) => s.pct))} reduce={reduce} />}
    </Card>
  );
}

function AbsentCards({ rep, reduce, ai, pdfNote }: { rep: Report; reduce: boolean; ai: string; pdfNote: boolean }) {
  const absent = rep.students.filter((s) => s.missed > 0);
  const three = absent.filter((s) => s.missed >= 3).length;
  const size = rep.students.length;
  const share = size ? Math.round((absent.length / size) * 100) : 0;
  const n = useCount(absent.length, reduce, 0);
  const pts = classPoints(rep);
  const worst = pts.find((p) => p.worst);
  const avg = avgPct(rep);
  const top = absent.slice(0, 8);
  return (
    <div className="grid grid-cols-1 gap-4 lg:grid-cols-12 lg:gap-5">
      <div className="grid grid-cols-2 gap-4 lg:col-span-12 lg:grid-cols-4 lg:gap-5">
        <Tile label="Missed at least one class" value={n} caption={`${share}% of the class`}
          spark={pts.map((p) => p.absent)} sparkTone={C.blue} reduce={reduce} i={0} />
        <Tile label="Missed 3 or more" value={three} tone={three ? C.orange : C.text}
          caption={three ? `${size ? Math.round((three / size) * 100) : 0}% of the class` : "Nobody so far"} reduce={reduce} i={1} />
        <Tile label="Average attendance" value={avg} unit="%" tone={bandColor(avg)} caption={trendCaption(pts)}
          spark={pts.map((p) => p.present)} reduce={reduce} i={2} />
        <Tile label="Classes held" value={rep.classes.length} caption={`${rep.course} · ${rep.periodLabel}`} reduce={reduce} i={3} />
      </div>

      <TrendCard rep={rep} pts={pts} reduce={reduce} i={4} className="lg:col-span-8" />
      <MixCard rep={rep} reduce={reduce} i={5} className="lg:col-span-4" />

      <Card title="Absent each class" reduce={reduce} i={6} className="lg:col-span-5"
        sub={worst ? `Most missed: ${worst.full}, ${worst.absent} away` : "Everyone came to every class"}>
        <AbsentBars data={pts} reduce={reduce} />
      </Card>

      <Card title="Missed the most" sub={`${rep.course} · ${rep.periodLabel}`} reduce={reduce} i={7} className="lg:col-span-7">
        {top.length === 0 ? (
          <p className="mt-3 text-[15px] text-[#a1a1a6]">Nobody missed a class {rep.periodPhrase}.</p>
        ) : (
          <>
            <table className="mt-3 hidden w-full table-fixed border-separate border-spacing-0 text-left md:table">
              <thead>
                <tr className="text-[12px] font-medium text-[#a1a1a6]">
                  {["Student", "Attendance", "Missed", "Last came"].map((h, i) => (
                    <th key={h} scope="col" className={`border-b border-white/[0.08] pb-2 font-medium ${["w-[40%] pr-3", "w-[28%] pr-4", "w-[14%]", "w-[18%] text-right"][i]}`}>{h}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {top.map((s, i) => (
                  <tr key={s.key} className={i < top.length - 1 ? "[&>*]:border-b [&>*]:border-white/[0.08]" : ""}>
                    <th scope="row" className="py-3 pr-3 font-normal">
                      <p className="truncate text-[15px] font-medium text-[#f4f4f4]">{s.name}</p>
                      {s.matric && <p className="truncate text-[13px] text-[#a1a1a6]">{s.matric}</p>}
                    </th>
                    <td className="py-3 pr-4">
                      <div className="flex items-center gap-2.5">
                        <PctBar pct={s.pct} reduce={reduce} delay={0.3 + i * 0.04} />
                        <span className="w-9 shrink-0 text-right text-[13px] tabular-nums text-[#f4f4f4]">{s.pct}%</span>
                      </div>
                    </td>
                    <td className="py-3 text-[15px] font-semibold tabular-nums" style={{ color: s.pct < 75 ? C.red : C.orange }}>{s.missed} of {s.held}</td>
                    <td className="py-3 text-right text-[13px] text-[#a1a1a6]">{lastCameText(s.lastCame)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <ul className="mt-2 md:hidden">
              {top.map((s, i) => (
                <li key={s.key} className={`py-3 ${i < top.length - 1 ? "border-b border-white/[0.08]" : ""}`}>
                  <div className="flex items-baseline gap-3">
                    <p className="min-w-0 flex-1 truncate text-[15px] font-medium text-[#f4f4f4]">{s.name}</p>
                    <span className="shrink-0 text-[15px] font-semibold tabular-nums" style={{ color: s.pct < 75 ? C.red : C.orange }}>{s.missed} of {s.held}</span>
                  </div>
                  <p className="truncate text-[13px] text-[#a1a1a6]">
                    {[s.matric, `last came ${lastCameText(s.lastCame).replace(/^(Today|Yesterday)$/, (w) => w.toLowerCase())}`].filter(Boolean).join(" · ")}
                  </p>
                  <div className="mt-2 flex items-center gap-2.5">
                    <PctBar pct={s.pct} reduce={reduce} delay={0.3 + i * 0.04} />
                    <span className="w-9 shrink-0 text-right text-[13px] tabular-nums text-[#f4f4f4]">{s.pct}%</span>
                  </div>
                </li>
              ))}
            </ul>
            {absent.length > top.length && <p className="pt-2 text-[13px] text-[#a1a1a6]">And {absent.length - top.length} more in the file.</p>}
          </>
        )}
      </Card>

      <motion.section {...fadeUp(reduce, 8)} className="flex flex-wrap items-center gap-3 rounded-[22px] bg-white/[0.06] p-5 ring-1 ring-inset ring-white/[0.08] lg:col-span-12">
        <img src="/nova-orb-green.webp" alt="" className="h-7 w-7 rounded-full" />
        <span className="min-w-0 flex-[1_1_240px] text-[15px] leading-snug text-[#f4f4f4]">
          {pdfNote ? `${ai} saved your PDF report. Want it again, or as a file for Excel?` : "Want me to draft a reminder for your class, or save this as a file?"}
        </span>
        <FileButtons rep={rep} />
      </motion.section>
    </div>
  );
}

function FileButtons({ rep }: { rep: Report }) {
  const [pdfBusy, setPdfBusy] = useState(false);
  const pill = "flex h-10 items-center gap-2 rounded-full bg-white/10 px-4 text-[15px] font-semibold text-[#f4f4f4] transition-colors hover:bg-white/[0.16] disabled:opacity-60";
  return (
    <div className="flex flex-wrap gap-2.5">
      <button type="button" className={pill} onClick={() => saveCsv(rep)}><Download className="h-4 w-4" />Save for Excel</button>
      <button type="button" className={pill} disabled={pdfBusy}
        onClick={() => { setPdfBusy(true); savePdf(rep).catch(() => toast.error("The PDF couldn't be made. Try again.")).finally(() => setPdfBusy(false)); }}>
        <FileText className="h-4 w-4" />PDF report
      </button>
      <span className="contents [&>button]:h-10 [&>button]:rounded-full [&>button]:border-0 [&>button]:bg-[#30d158] [&>button]:px-[18px] [&>button]:text-[15px] [&>button]:font-semibold [&>button]:text-[#06140f] [&>button:hover]:bg-[#2bc150] [&>button:hover]:text-[#06140f]">
        <NotifyStudents label="Draft reminder" defaultTitle={`${rep.course}: we missed you`}
          defaultBody={`Please come to the next ${rep.course} class. Your attendance counts.`} />
      </span>
    </div>
  );
}

function RiskCards({ rep, reduce }: { rep: Report; reduce: boolean }) {
  const list = atRisk(rep);
  if (rep.classes.length < 3 || list.length === 0) {
    return (
      <motion.section {...fadeUp(reduce, 0)} className="flex items-center gap-3 rounded-[22px] bg-white/[0.06] p-5 ring-1 ring-inset ring-white/[0.08] sm:p-6">
        <img src="/nova-orb-green.webp" alt="" className="h-8 w-8 shrink-0 rounded-full" />
        <p className="text-[15px] leading-snug text-[#f4f4f4]">
          {rep.classes.length < 3
            ? `I need at least 3 classes to tell who is at risk. ${rep.course} has had ${rep.classes.length} ${rep.periodPhrase}.`
            : `Good news: nobody is below 75% attendance in ${rep.course} ${rep.periodPhrase}.`}
        </p>
      </motion.section>
    );
  }
  const pts = classPoints(rep);
  const avg = avgPct(rep);
  const half = list.filter((s) => s.pct < 50).length;
  const size = rep.students.length;
  return (
    <div className="grid grid-cols-1 gap-4 lg:grid-cols-12 lg:gap-5">
      <div className="grid grid-cols-2 gap-4 lg:col-span-12 lg:grid-cols-4 lg:gap-5">
        <Tile label="Below 75%" value={list.length} tone={C.red} caption={`${size ? Math.round((list.length / size) * 100) : 0}% of the class`} reduce={reduce} i={0} />
        <Tile label="Below 50%" value={half} tone={half ? C.red : C.text} caption={half ? "Need a word soon" : "Nobody so far"} reduce={reduce} i={1} />
        <Tile label="Class average" value={avg} unit="%" tone={bandColor(avg)} caption={trendCaption(pts)}
          spark={pts.map((p) => p.present)} reduce={reduce} i={2} />
        <Tile label="Classes held" value={rep.classes.length} caption={`${rep.course} · ${rep.periodLabel}`} reduce={reduce} i={3} />
      </div>

      <Card title={`${list.length} student${list.length === 1 ? " is" : "s are"} below 75%`} sub={`${rep.course} · ${rep.periodLabel} · lowest first`}
        reduce={reduce} i={4} className="lg:col-span-7">
        <ol className="mt-2">
          {list.map((s, k) => (
            <li key={s.key} className={`flex items-center gap-3 py-3 ${k < list.length - 1 ? "border-b border-white/[0.08]" : ""}`}>
              <span className="grid h-9 w-9 shrink-0 place-items-center rounded-full bg-white/10 text-[13px] font-semibold text-[#f4f4f4]">
                {s.name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]).join("").toUpperCase()}
              </span>
              <div className="min-w-0 flex-1">
                <div className="flex items-baseline gap-3">
                  <p className="min-w-0 flex-1 truncate text-[15px] font-medium text-[#f4f4f4]">{s.name}</p>
                  <span className="shrink-0 font-display text-[17px] font-semibold tabular-nums" style={{ color: bandColor(s.pct) }}>{s.pct}%</span>
                </div>
                <p className="text-[13px] leading-snug text-[#a1a1a6]">{[s.matric || "No matric number", reason(s)].join(" · ")}</p>
                <div className="mt-2"><PctBar pct={s.pct} reduce={reduce} delay={0.3 + Math.min(k, 10) * 0.05} /></div>
              </div>
            </li>
          ))}
        </ol>
      </Card>

      <div className="grid grid-cols-1 content-start gap-4 lg:col-span-5 lg:gap-5">
        <MixCard rep={rep} reduce={reduce} i={5} className="" />
        <TrendCard rep={rep} pts={pts} reduce={reduce} i={6} className="" />
      </div>
    </div>
  );
}

function ExportCard({ rep, reduce }: { rep: Report; reduce: boolean }) {
  const [ready, setReady] = useState(reduce);
  useEffect(() => { if (reduce) return; const t = setTimeout(() => setReady(true), 1000); return () => clearTimeout(t); }, [reduce]);
  const absent = rep.students.filter((s) => s.missed > 0).length;
  return (
    <motion.section {...fadeUp(reduce, 0)} className="flex flex-wrap items-center gap-5 rounded-[22px] bg-white/[0.06] p-5 ring-1 ring-inset ring-white/[0.08] sm:p-6">
      <span className="flex h-[68px] w-14 shrink-0 items-end justify-center rounded-[14px] bg-[#30d158]/[0.14] pb-2 text-[12px] font-semibold text-[#30d158]">CSV</span>
      <div className="min-w-0 flex-[1_1_240px]">
        <p className="break-all font-display text-[17px] font-semibold text-[#f4f4f4]">{fileBase(rep)}.csv</p>
        <p className="mt-0.5 text-[13px] text-[#a1a1a6]">
          {rep.students.length} students · {absent} with absences · {rep.classes.length} class{rep.classes.length === 1 ? "" : "es"} · opens in Excel{ready ? " · ready" : ""}
        </p>
        <div className="mt-3 h-1 overflow-hidden rounded-full bg-white/10">
          <motion.div className="h-full rounded-full bg-[#30d158]" initial={reduce ? false : { width: 0 }} animate={{ width: "100%" }}
            transition={{ duration: 1, ease: "easeInOut" }} style={reduce ? { width: "100%" } : undefined} />
        </div>
      </div>
      <button type="button" disabled={!ready} onClick={() => saveCsv(rep)}
        className="flex h-11 items-center gap-2 rounded-full bg-[#30d158] px-5 text-[15px] font-semibold text-[#06140f] transition-colors hover:bg-[#2bc150] disabled:opacity-50">
        <Download className="h-4 w-4" />Download
      </button>
    </motion.section>
  );
}

/* ---------- Tasks: Nova does it, after the lecturer says yes ---------- */

type TaskState = "idle" | "busy" | "wait" | "done";
type Job = { n: number; text: string; viaMic: boolean; task: NovaTask | null };
type Phase = { s: "confirm" } | { s: "busy" } | { s: "done"; text: string } | { s: "failed"; text: string } | { s: "gps"; text: string };

const pageLabel = (path: string) => AI_PAGES.find((p) => p.path === path)?.label ?? "Records";
// The same location limits as the Links page: a fix rougher than 500 m is refused, rougher than 60 m is warned about
const ANCHOR_MAX_ACCURACY_M = 60;
const ANCHOR_USABLE_ACCURACY_M = 500;

/** The same messages as the Links page when a link can't be saved. */
function linkError(err: unknown): string {
  const raw = err instanceof Error ? err.message.toLowerCase() : "";
  const msg = friendlyError(err, "We couldn't create the check-in link. Please try again.");
  if (/gen_random_bytes|hmac|pgcrypto/.test(raw)) {
    const m = "The link couldn't get its class-code secret. Run fix-link-creation.sql in the Supabase SQL Editor once, then try again.";
    toast.error(m, { duration: 10000 });
    return m;
  }
  if (/relation "?attendance_links"? does not exist/.test(raw)) {
    const m = "Database table missing. Run attendance-links-migration.sql in your Supabase SQL Editor first, then try again.";
    toast.error(m, { duration: 8000 });
    return m;
  }
  toast.error(msg);
  return msg;
}

const defaultTitle = (course: string) => `${course || "Class"} — ${new Date().toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short" })}`;

function TaskPanel({ job, live, records, tests, known, links, reduce, ai, onState, onClose }: {
  job: Job; live: AttendanceLink | null; records: AttendanceRecord[]; tests: { id: string; title: string; isActive: boolean }[];
  known: string[]; links: AttendanceLink[]; reduce: boolean; ai: string; onState: (s: TaskState) => void; onClose: () => void;
}) {
  const navigate = useNavigate();
  const task = job.task;
  const [phase, setPhase] = useState<Phase>({ s: "confirm" });

  // Start-attendance form, filled from what was said
  const said = task?.kind === "start_attendance" ? task : null;
  const lastCourse = useMemo(() => courseOf([...links].filter(isAttendance).sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime())[0]?.courseCode), [links]);
  const firstCourse = said?.course ? (known.find((k) => norm(k) === norm(said.course!)) ?? said.course.toUpperCase()) : lastCourse;
  const [course, setCourse] = useState(firstCourse);
  const [title, setTitle] = useState(said?.title?.trim() || defaultTitle(firstCourse));
  const [titleEdited, setTitleEdited] = useState(!!said?.title?.trim());
  const [minutes, setMinutes] = useState(String(said?.minutes ?? 15));
  const [where, setWhere] = useState<"here" | "anywhere">(said?.location ?? "here");
  // How far from the lecturer students may be, like the Links page (150 m unless changed)
  const [radius, setRadius] = useState("150");
  // Seconds spent finding the lecturer's location, while it runs
  const [locSecs, setLocSecs] = useState<number | null>(null);
  const survey = useRef(0);
  const tick = useRef<ReturnType<typeof setInterval> | null>(null);
  const [hint, setHint] = useState("");
  useEffect(() => () => { survey.current++; if (tick.current) clearInterval(tick.current); }, []);

  const test = task && (task.kind === "start_test" || task.kind === "stop_test") ? tests.find((t) => t.id === task.testId) ?? null : null;
  const liveCount = live ? records.filter((r) => r.linkId === live.id).length : 0;

  const summary = !task ? "" :
    task.kind === "start_attendance" ? (live ? `${live.title} is already running. Open Live session to see it.` : `I'll start a ${course || "class"} check-in for ${minutes} minutes, ${where === "here" ? "checking students are in the hall" : "open to anyone, anywhere"}. Shall I start it?`)
    : task.kind === "end_attendance" ? (live ? `I'll end ${live.title}. ${liveCount} ${liveCount === 1 ? "student has" : "students have"} checked in. Shall I end it?` : "There's no check-in running right now.")
    : task.kind === "start_test" || task.kind === "stop_test" ? (test ? `I'll turn ${task.kind === "start_test" ? "on" : "off"} ${test.title}. Shall I?` : "I couldn't find that test.")
    : task.kind === "notify" ? "Here's a notice for your students. Check it, then send it."
    : task.kind === "refused" ? `I can't do that from here — open ${pageLabel(task.page ?? "/admin/records")} to do it yourself.`
    : "";
  const runnable = !!task && (
    (task.kind === "start_attendance" && !live) || (task.kind === "end_attendance" && !!live) ||
    ((task.kind === "start_test" || task.kind === "stop_test") && !!test));
  const canRun = runnable && phase.s === "confirm";
  const state: TaskState = !task || phase.s === "busy" ? "busy" : canRun ? "wait" : phase.s === "done" ? "done" : "idle";
  useEffect(() => { onState(state); }, [state]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => () => onState("idle"), []); // eslint-disable-line react-hooks/exhaustive-deps

  async function doIt(loc = where) {
    if (!task || phase.s === "busy" || phase.s === "done") return;
    if (task.kind === "start_attendance") {
      const c = course.trim().toUpperCase();
      const mins = Math.round(Number(minutes));
      if (!c) { toast.error("Enter a course code."); return; }
      if (!Number.isFinite(mins) || mins < 5 || mins > 180) { toast.error("Choose between 5 and 180 minutes."); return; }
      const rad = Math.round(Number(radius));
      if (loc === "here" && (!Number.isFinite(rad) || rad < 100 || rad > 500)) { toast.error("Choose a distance between 100 and 500 m."); return; }
      setPhase({ s: "busy" });
      setHint("");
      let place: Partial<AttendanceLink>;
      let rough = "";
      if (loc === "anywhere") {
        place = { anchorLat: ANYWHERE_CENTRE.lat, anchorLng: ANYWHERE_CENTRE.lng, anchorAccuracy: 0, anchorRadius: ANYWHERE_RADIUS, anchorAt: new Date().toISOString() };
      } else {
        const mine = ++survey.current;
        const started = Date.now();
        setLocSecs(0);
        tick.current = setInterval(() => setLocSecs(Math.floor((Date.now() - started) / 1000)), 500);
        try {
          const pos = await surveyAnchor({ minMs: 12_000, maxMs: 25_000 });
          if (survey.current !== mine) return; // cancelled
          const acc = pos.accuracy == null ? null : Math.round(pos.accuracy);
          if (acc == null || acc > ANCHOR_USABLE_ACCURACY_M) {
            setPhase({ s: "gps", text: acc == null
              ? "Your location couldn't be measured. Move to a door or window and try again."
              : `Your location was too rough to use (±${acc} m). Move to a door or window and try again, or set the hall on the Links page.` });
            return;
          }
          if (acc > ANCHOR_MAX_ACCURACY_M) {
            rough = ` Your location was rough (±${acc} m), so keep the Projector screen open: students whose GPS doesn't match will be asked for the code on it. Next time, stand near a window or outside before starting.`;
            toast.warning(`Location found, but it's rough (±${acc} m). Keep the Projector screen open: students whose GPS doesn't match will be asked for the code on it.`, { duration: 10000 });
          }
          place = { anchorLat: pos.lat, anchorLng: pos.lng, anchorAccuracy: pos.accuracy, anchorRadius: rad, anchorAt: new Date(pos.takenAt).toISOString() };
        } catch (e) {
          if (survey.current !== mine) return;
          setPhase({ s: "gps", text: friendlyError(e, "Your location couldn't be found. Try again near a window.") });
          return;
        } finally {
          if (survey.current === mine) { if (tick.current) clearInterval(tick.current); setLocSecs(null); }
        }
      }
      const now = new Date();
      const link: AttendanceLink = {
        id: `lnk-${Date.now()}`,
        courseCode: c,
        title: title.trim() || defaultTitle(c),
        token: generateToken(),
        isActive: true,
        createdBy: "admin",
        createdAt: now.toISOString(),
        expiresAt: new Date(now.getTime() + mins * 60_000).toISOString(),
        assignClassCode: false,
        requireRoomCode: false,
        linkType: "attendance",
        ...place,
      };
      try {
        await addLink(link);
        toast.success(`Link "${link.title}" created and saved to database.`);
        setPhase({ s: "done", text: `${link.title} is open for ${mins} minutes.${rough} Taking you to Live session…` });
      } catch (err) {
        setPhase({ s: "failed", text: linkError(err) });
      }
      return;
    }
    if (task.kind === "end_attendance" && live) {
      disableLink(live.id);
      toast.success("Check-in ended.");
      setPhase({ s: "done", text: `${live.title} has ended. ${liveCount} ${liveCount === 1 ? "student" : "students"} checked in.` });
      return;
    }
    if ((task.kind === "start_test" || task.kind === "stop_test") && test) {
      const on = task.kind === "start_test";
      setTestActive(test.id, on);
      toast.success(on ? "Test is now live for students." : "Test deactivated.");
      setPhase({ s: "done", text: on ? `${test.title} is now live for students.` : `${test.title} is turned off.` });
    }
  }

  // After a check-in starts, go to Live session
  useEffect(() => {
    if (phase.s !== "done" || task?.kind !== "start_attendance") return;
    const t = setTimeout(() => void navigate({ to: "/admin/live" }), /rough/.test(phase.text) ? 6000 : 1500);
    return () => clearTimeout(t);
  }, [phase, task, navigate]);

  /** Stops finding the location and goes back to the card. */
  function cancelSurvey() {
    survey.current++;
    if (tick.current) clearInterval(tick.current);
    setLocSecs(null);
    setPhase({ s: "confirm" });
  }

  // Spoken questions get a spoken summary and can be answered "yes" or "no" by voice
  const latest = useRef({ doIt, onClose, canRun });
  latest.current = { doIt, onClose, canRun };
  const spoke = useRef(false);
  useEffect(() => {
    if (!job.viaMic || !task || spoke.current || !summary) return;
    spoke.current = true;
    let r: Recognition | null = null;
    void speakNova(summary, {
      onEnd: () => {
        const Ctor = recognitionCtor();
        if (!Ctor || !latest.current.canRun) return;
        r = new Ctor();
        r.lang = "en-US"; r.interimResults = false; r.continuous = false;
        r.onresult = (e) => {
          const heard = Array.from(e.results).map((x) => x[0]?.transcript ?? "").join(" ");
          const said = voiceConfirm(heard);
          if (said === "no") latest.current.onClose();
          else if (said === "yes") void latest.current.doIt();
          else setHint("Tap a button to confirm.");
        };
        r.onerror = () => {}; r.onend = () => {};
        try { r.start(); } catch { /* buttons still work */ }
      },
    });
    return () => { try { r?.stop(); } catch { /* ignore */ } };
  }, [task]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (job.viaMic && (phase.s === "done" || phase.s === "failed" || phase.s === "gps")) void speakNova(phase.text);
  }, [phase]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!task) {
    return (
      <div className="flex flex-wrap gap-2 text-[13px] text-[#c6c6c6]" aria-live="polite">
        <span className="flex h-7 items-center gap-1.5 rounded-full bg-white/[0.07] px-3"><Loader2 className="h-3.5 w-3.5 animate-spin" />Understanding…</span>
      </div>
    );
  }

  if (phase.s === "done" || phase.s === "failed") {
    const ok = phase.s === "done";
    return (
      <motion.section {...rise(reduce, 0)} role="status" className="flex flex-col items-start gap-4 rounded-[20px] border border-white/[0.14] bg-white/[0.07] p-5 sm:flex-row sm:items-center sm:p-[22px]">
        <ResultMark ok={ok} reduce={reduce} />
        <div className="min-w-0 flex-1">
          <p className="text-[17px] font-semibold">{ok ? "Done" : "That didn't work"}</p>
          <p className="text-[15px] leading-snug text-[#e0e0e0]">{phase.text}</p>
        </div>
        <div className="flex flex-wrap gap-2.5">
          {ok && task.kind === "start_attendance" && <Link to="/admin/live" className={PRIMARY}>Open Live session</Link>}
          {!ok && <button type="button" className={PILL} onClick={() => setPhase({ s: "confirm" })}>Try again</button>}
          <button type="button" className={PILL} onClick={onClose}>Close</button>
        </div>
      </motion.section>
    );
  }

  return (
    <motion.section {...rise(reduce, 0)} className="flex flex-col gap-4 rounded-[20px] border border-white/[0.14] bg-white/[0.07] p-5 sm:p-[22px]">
      <div className="flex items-center gap-3">
        <img src="/nova-orb-green.webp" alt="" className="h-10 w-10 shrink-0 rounded-full" />
        <div className="min-w-0">
          <p className="text-[13px] font-semibold text-[#c6c6c6]">{ai}</p>
          <h2 className="text-[19px] font-semibold leading-tight">{task.kind === "refused" ? "I can't do that one" : "Here's what I'll do"}</h2>
        </div>
      </div>
      <p className="text-[15px] leading-snug">{summary}</p>

      {task.kind === "start_attendance" && !live && (
        <div className="flex flex-col gap-3 rounded-[16px] bg-white/[0.06] p-3.5">
          <div className="grid gap-3 sm:grid-cols-[1fr_2fr_auto]">
            <label className="flex flex-col gap-1 text-[13px] font-semibold text-[#c6c6c6]">Course
              <input value={course} maxLength={40} autoCapitalize="characters"
                onChange={(e) => { const v = e.target.value.toUpperCase(); setCourse(v); if (!titleEdited) setTitle(defaultTitle(v.trim())); }}
                className={FIELD} />
            </label>
            <label className="flex flex-col gap-1 text-[13px] font-semibold text-[#c6c6c6]">Title
              <input value={title} maxLength={120} onChange={(e) => { setTitle(e.target.value); setTitleEdited(true); }} className={FIELD} />
            </label>
            <label className="flex flex-col gap-1 text-[13px] font-semibold text-[#c6c6c6]">Open for (minutes)
              <input type="number" inputMode="numeric" min={5} max={180} value={minutes} onChange={(e) => setMinutes(e.target.value)} className={`${FIELD} sm:w-[150px]`} />
            </label>
          </div>
          <div role="radiogroup" aria-label="Where students can sign in" className="grid grid-cols-2 gap-1 rounded-[12px] bg-black/30 p-1">
            {([["here", "Check I'm in the hall"], ["anywhere", "Anyone, anywhere"]] as const).map(([v, label]) => (
              <button key={v} type="button" role="radio" aria-checked={where === v} onClick={() => setWhere(v)}
                className={`min-h-10 rounded-[9px] px-2 text-[14px] font-semibold transition-colors ${where === v ? "bg-white/[0.16] text-white shadow-sm" : "text-[#c6c6c6]"}`}>
                {label}
              </button>
            ))}
          </div>
          {where === "here" && (
            <label className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[15px] text-[#f4f4f4]">
              <span>Students within <span className="font-semibold">{radius || "—"} m</span></span>
              <input type="number" inputMode="numeric" min={100} max={500} step={10} value={radius} aria-label="Distance from you, in metres"
                onChange={(e) => setRadius(e.target.value)} className={`${FIELD} w-[110px]`} />
              <span className="text-[13px] text-[#c6c6c6]">100–500 m</span>
            </label>
          )}
        </div>
      )}

      {hint && phase.s === "confirm" && <p role="status" className="text-[15px] font-semibold text-[#c6c6c6]">{hint}</p>}

      {phase.s === "gps" && (
        <div className="flex flex-col gap-3 rounded-[16px] bg-[#3a2a12] p-3.5 text-[15px] text-[#ffb340]">
          <p>I didn't start the check-in. {phase.text}</p>
          <div className="flex flex-wrap gap-2.5">
            <button type="button" className={PRIMARY} onClick={() => { setWhere("anywhere"); void doIt("anywhere"); }}>Use Anyone, anywhere</button>
            <Link to="/admin/links" className={PILL}>Open Links to set the hall</Link>
          </div>
        </div>
      )}

      {task.kind === "notify" && (
        <div className="flex flex-wrap gap-2.5 [&>span>button]:h-11 [&>span>button]:rounded-full [&>span>button]:border-0 [&>span>button]:bg-[#34c759] [&>span>button]:px-5 [&>span>button]:text-[15px] [&>span>button]:font-semibold [&>span>button]:text-[#06140f]">
          <span className="contents">
            <NotifyStudents label="Review and send"
              defaultTitle={task.title || (live ? `${live.courseCode} check-in is open` : "A message from your lecturer")}
              defaultBody={task.body || (live ? `Tap to sign attendance for ${live.title}.` : "")} />
          </span>
          <button type="button" className={PILL} onClick={onClose}>Cancel</button>
        </div>
      )}

      {task.kind !== "notify" && (
        <div className="flex flex-wrap gap-2.5">
          {task.kind === "refused" && <Link to={task.page ?? "/admin/records"} className={PRIMARY}>Open {pageLabel(task.page ?? "/admin/records")}</Link>}
          {task.kind === "start_attendance" && live && <Link to="/admin/live" className={PRIMARY}>Open Live session</Link>}
          {runnable && phase.s !== "gps" && (
            <button type="button" onClick={() => void doIt()} disabled={phase.s === "busy"}
              className={`flex h-11 items-center gap-2 rounded-full px-5 text-[15px] font-semibold disabled:opacity-60 ${task.kind === "end_attendance" ? "bg-[#ff453a] text-white" : "bg-[#34c759] text-[#06140f]"}`}>
              {phase.s === "busy" && <Loader2 className="h-4 w-4 animate-spin" />}
              {task.kind === "start_attendance" ? (locSecs !== null ? `Finding your location… ${locSecs} s` : "Start check-in")
                : task.kind === "end_attendance" ? "End check-in" : task.kind === "start_test" ? "Turn on" : "Turn off"}
            </button>
          )}
          <button type="button" className={PILL} onClick={locSecs !== null ? cancelSurvey : onClose}>{runnable ? "Cancel" : "Close"}</button>
        </div>
      )}
    </motion.section>
  );
}

const PILL = "flex h-11 items-center gap-2 rounded-full bg-white/10 px-5 text-[15px] font-semibold text-[#f4f4f4] hover:bg-white/[0.16]";
const PRIMARY = "flex h-11 items-center gap-2 rounded-full bg-[#34c759] px-5 text-[15px] font-semibold text-[#06140f] hover:bg-[#30b350]";
const FIELD = "h-11 rounded-[12px] border border-white/20 bg-white/10 px-3 text-[16px] font-normal text-white outline-none placeholder:text-white/50 focus:border-[#34c759]";

/** A green tick or a red cross that draws itself. */
function ResultMark({ ok, reduce }: { ok: boolean; reduce: boolean }) {
  const draw = (delay: number) => (reduce ? { initial: false as const } : { initial: { pathLength: 0 }, animate: { pathLength: 1 }, transition: { duration: 0.45, ease: "easeOut" as const, delay } });
  return (
    <svg viewBox="0 0 52 52" className="h-12 w-12 shrink-0" aria-hidden="true">
      <motion.circle cx="26" cy="26" r="24" fill="none" strokeWidth="3" className={ok ? "stroke-[#34c759]" : "stroke-[#ff3b30]"} {...draw(0)} />
      {ok
        ? <motion.path d="M15 27 l7 7 l15 -16" fill="none" strokeWidth="4" strokeLinecap="round" strokeLinejoin="round" className="stroke-[#34c759]" {...draw(0.35)} />
        : <motion.path d="M18 18 L34 34 M34 18 L18 34" fill="none" strokeWidth="4" strokeLinecap="round" className="stroke-[#ff3b30]" {...draw(0.35)} />}
    </svg>
  );
}

/**
 * Any other question: Nova plans an answer screen (table, list, chart or number) about the app's data and
 * runs it on this device, while the lecturer's AI writes a text answer in parallel (how-to help, records questions).
 */
function GeneralAnswer({ ask, reduce, onPick }: { ask: Ask; reduce: boolean; onPick: (q: string) => void }) {
  const { records, links, tests } = useStore();
  const [res, setRes] = useState<{ answer: string; actions: { path: string; label: string }[] } | "fail" | null>(null);
  const [shown, setShown] = useState<{ view: NovaViewSpec; result: ViewResult } | "none" | null>(null);
  const [why, setWhy] = useState(""); // the AI's own reason when it couldn't answer (no credit, key rejected…)
  useEffect(() => {
    let off = false;
    setRes(null); setShown(null); setWhy("");
    const speak = (t: string) => { if (!off && (ask.viaMic || novaVoiceOn())) void speakNova(t); };
    (async () => {
      let token: string | undefined;
      try {
        const { data } = (await supabase?.auth.getSession()) ?? { data: { session: null } };
        token = data.session?.access_token;
      } catch { /* handled below */ }
      if (!token) { if (!off) { setWhy("Your sign-in has run out. Sign out and sign in again, then ask me again."); setShown("none"); setRes("fail"); speak("I can't work that out yet. Try one of the suggestions."); } return; }

      const text = (async () => {
        const rows = [...records].sort((a, b) => b.submittedAt.localeCompare(a.submittedAt)).slice(0, 800).map((r) => ({
          name: r.fullName, matric: r.matricNumber, dept: r.department, level: r.level, gender: r.gender,
          course: r.courseCode, status: checkStatus(r.customFields, r.linkId).label, distance: r.distanceMeters || undefined,
          at: r.submittedAt, classCode: r.assignedClassCode || undefined,
        }));
        const r = await askAttendanceAi({ data: { accessToken: token, question: ask.text.slice(0, 800), history: [], records: rows, today: new Date().toDateString(), page: "/admin/nova" } });
        if (!r.ok && !off) setWhy(r.message);
        return r.ok ? { answer: r.answer, actions: r.actions } : "fail" as const;
      })().catch(() => { if (!off) setWhy("Couldn't reach the AI service. Check your connection and try again."); return "fail" as const; });

      const view = (async () => {
        const plan = await planNovaView({ data: { accessToken: token, question: ask.text.slice(0, 500), today: new Date().toDateString() } });
        if (plan.kind !== "view") return "none" as const;
        const v = plan.view;
        const data = v.source === "students" ? studentRows(await fetchStudents())
          : v.source === "checkins" ? checkinRows(records, (r) => checkStatus(r.customFields, r.linkId).label)
          : v.source === "sessions" ? sessionRows(links) : testRows(tests);
        return { view: v, result: runView(v, data) };
      })().catch(() => "none" as const);

      // Show the screen as soon as it's ready; the text answer becomes its caption when it arrives
      void text.then((t) => { if (!off) setRes(t); });
      const v = await view;
      if (off) return;
      setShown(v);
      if (v !== "none") { speak(viewSummary(v.view, v.result)); return; }
      const t = await text;
      if (t === "fail") speak("I couldn't answer that. The reason is on the screen.");
      else speak(t.answer.slice(0, 600));
    })();
    return () => { off = true; };
  }, [ask.n]); // eslint-disable-line react-hooks/exhaustive-deps

  if (shown && shown !== "none") {
    const caption = res && res !== "fail" && res.answer.length < 200 ? res.answer : undefined;
    return <NovaView view={shown.view} result={shown.result} caption={caption} />;
  }
  if (shown === null || res === null) {
    return (
      <div className="flex items-center justify-center gap-2 py-6 text-[15px] text-[#c6c6c6]" role="status">
        <Loader2 className="h-4 w-4 animate-spin" /> Thinking…
      </div>
    );
  }
  if (res === "fail") {
    return (
      <motion.section {...rise(reduce, 0)} className="flex flex-col gap-3 rounded-[20px] border border-white/[0.14] bg-white/[0.07] p-5">
        <div className="flex items-center gap-3">
          <img src="/nova-orb-green.webp" alt="" className="h-7 w-7 rounded-full" />
          <p className="text-[16px] font-semibold">{why ? "I couldn't answer that." : "I can't work that out yet. Try one of these:"}</p>
        </div>
        {why && <p className="text-[15px] leading-[22px] text-[#ffd60a]">{why}</p>}
        <Chips onPick={onPick} />
      </motion.section>
    );
  }
  return (
    <motion.section {...rise(reduce, 0)} className="flex flex-col gap-3 rounded-[20px] border border-white/[0.14] bg-white/[0.07] p-5">
      <p className="whitespace-pre-line text-[16px] leading-relaxed text-[#f4f4f4]">{res.answer}</p>
      {res.actions.length > 0 && (
        <div className="flex flex-wrap gap-2">
          {res.actions.map((a) => (
            <Link key={a.path} to={a.path} className="inline-flex h-10 items-center rounded-full bg-[#34c759] px-4 text-[14px] font-semibold text-[#06140f]">Open {a.label}</Link>
          ))}
        </div>
      )}
    </motion.section>
  );
}

/** The phone's own English (en-NG, en-GB…) hears local accents better than a fixed US setting. */
let useBackup = false; // the phone's voice typing refused; record and transcribe instead
let plainLang = false; // set once the phone refuses its own English variant
function micLang() {
  const l = typeof navigator !== "undefined" ? navigator.language : "";
  return !plainLang && /^en(-|$)/i.test(l) ? l : "en-US";
}

/**
 * Voice typing said "not allowed". Ask for the mic directly to learn why: the site is blocked in the browser's settings,
 * the page is open inside another app (WhatsApp, Instagram…) that won't share the mic, or the mic was just allowed now.
 */
async function explainBlocked(): Promise<string> {
  const ua = typeof navigator !== "undefined" ? navigator.userAgent : "";
  if (/FBAN|FBAV|Instagram|WhatsApp|Line\/|Snapchat|TikTok|; wv\)/i.test(ua)) {
    return "This page is open inside another app, which blocks the mic. Tap ⋯ and choose Open in Chrome (or Safari), then try again.";
  }
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    stream.getTracks().forEach((t) => t.stop());
    return "Mic allowed. Tap me again and speak.";
  } catch (err) {
    const name = (err as { name?: string })?.name ?? "";
    if (name === "NotFoundError") return micProblem("audio-capture");
    if (/iPhone|iPad/i.test(ua)) return "The mic is blocked. On iPhone: Settings → Safari → Microphone → Allow (or tap aA in the address bar → Website Settings → Microphone → Allow). Then reload.";
    return "The mic is blocked for this site. Tap the icon left of the web address → Permissions → Microphone → Allow, then reload.";
  }
}

/** Plain words for the browser's speech errors. */
function micProblem(code: string): string {
  if (code === "not-allowed" || code === "service-not-allowed") return "The mic is blocked. Allow the microphone for this site in your browser settings, or type instead.";
  if (code === "audio-capture") return "No mic found, or another app is using it. Close it and try again, or type instead.";
  if (code === "network") return "Voice needs internet to work. Check your connection, or type instead.";
  if (code === "language-not-supported") return "Voice isn't available in this browser's language. Type instead.";
  return `The mic stopped (${code}). Tap me to try again, or type instead.`;
}
