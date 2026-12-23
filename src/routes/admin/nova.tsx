import { createFileRoute, Link } from "@tanstack/react-router";
import { useEffect, useMemo, useRef, useState } from "react";
import { AnimatePresence, motion, useReducedMotion } from "framer-motion";
import { Check, Download, FileText, Mic, Send } from "lucide-react";
import { toast } from "sonner";
import { useStore } from "@/hooks/use-store";
import { useLecturerProfile } from "@/lib/lecturer-profile";
import { speakNova } from "@/lib/nova-voice";
import { NotifyStudents } from "@/components/admin/NotifyStudents";
import type { AttendanceLink, AttendanceRecord } from "@/lib/attendance-store";

export const Route = createFileRoute("/admin/nova")({
  head: () => ({ meta: [{ title: "Ask — Attendly" }] }),
  validateSearch: (s: Record<string, unknown>): { q?: string } => (typeof s.q === "string" && s.q ? { q: s.q.slice(0, 200) } : {}),
  component: NovaPage,
});

/* ---------- Reading the question ---------- */

type Intent = "absent" | "risk" | "export" | "pdf";
type Period = "week" | "month" | "lastMonth" | "all";
type Ask = { text: string; intent: Intent | null; period: Period; course: string | null; viaMic: boolean; n: number };

const CHIPS: { label: string; q: string }[] = [
  { label: "Who missed class this month?", q: "Who missed class this month?" },
  { label: "Who is at risk?", q: "Who is at risk?" },
  { label: "Export absences", q: "Export absences" },
  { label: "This week", q: "This week" },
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
  onresult: ((e: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null;
  onend: (() => void) | null; onerror: ((e: { error?: string }) => void) | null;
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
  const rec = useRef<Recognition | null>(null);
  useEffect(() => { setCanTalk(!!recognitionCtor()); return () => { try { rec.current?.stop(); } catch { /* ignore */ } }; }, []);

  const known = useMemo(() => knownCourses(links), [links]);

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
  useEffect(() => { if (q && !ranQ.current) { ranQ.current = true; run(q); } }, [q]); // eslint-disable-line react-hooks/exhaustive-deps

  function listen() {
    const Ctor = recognitionCtor();
    if (!Ctor) return;
    if (listening) { try { rec.current?.stop(); } catch { /* ignore */ } return; }
    const r = new Ctor();
    r.lang = "en-US"; r.interimResults = false; r.continuous = false;
    r.onresult = (e) => {
      const said = Array.from(e.results).map((x) => x[0]?.transcript ?? "").join(" ").trim();
      if (said) run(said, true);
    };
    r.onerror = (e) => { setListening(false); if (e.error && e.error !== "aborted" && e.error !== "no-speech") toast.error(`Mic error: ${e.error}`); };
    r.onend = () => setListening(false);
    rec.current = r;
    try { r.start(); setListening(true); } catch { setListening(false); }
  }

  const report = useMemo(() => (ask?.intent ? build(links, records, ask.period, ask.course) : null), [ask, links, records]);

  return (
    <main className="mx-auto flex w-full max-w-[1140px] flex-col gap-[18px] px-4 pb-8 pt-4 sm:px-6 lg:px-8 lg:pt-[18px]">
      <section className="flex flex-col gap-4 rounded-[26px] bg-card p-5 sm:p-[22px]">
        <div className="flex items-center gap-4">
          <img src="/nova-orb-green.webp" alt="" width={64} height={64} className="nova-orb h-14 w-14 shrink-0 rounded-full sm:h-16 sm:w-16" />
          <div className="min-w-0">
            <p className="text-[13px] font-semibold text-muted-foreground">{ai}</p>
            <h1 className="text-[24px] font-bold leading-tight tracking-[-0.4px] sm:text-[28px]">What do you want to know?</h1>
          </div>
        </div>
        <form onSubmit={(e) => { e.preventDefault(); run(text); }}
          className="flex min-h-[52px] items-center gap-2.5 rounded-[26px] bg-background py-1.5 pl-[18px] pr-1.5">
          <label htmlFor="nova-ask" className="sr-only">Ask {ai}</label>
          <input id="nova-ask" type="text" value={text} onChange={(e) => setText(e.target.value)} autoComplete="off"
            placeholder="Ask about attendance, risk or files"
            className="min-w-0 flex-1 border-0 bg-transparent text-[17px] text-foreground outline-none placeholder:text-muted-foreground" />
          {canTalk && (
            <button type="button" onClick={listen} aria-label={listening ? "Stop listening" : "Speak"} aria-pressed={listening}
              className={`grid h-10 w-10 shrink-0 place-items-center rounded-full ${listening ? "bg-[#ff3b30] text-white" : "bg-card text-foreground"}`}>
              <Mic className="h-[18px] w-[18px]" />
            </button>
          )}
          <button type="submit" aria-label="Ask" className="grid h-10 w-10 shrink-0 place-items-center rounded-full bg-[var(--panel)] text-white">
            <Send className="h-4 w-4" />
          </button>
        </form>
        <Chips onPick={run} active={ask?.text} />
      </section>

      <AnimatePresence mode="wait">
        {ask && (
          <motion.div key={ask.n} initial={{ opacity: 1 }} exit={{ opacity: 0, transition: { duration: reduce ? 0 : 0.15 } }}>
            <Answer ask={ask} report={report} reduce={reduce} ai={ai} onPick={run} />
          </motion.div>
        )}
      </AnimatePresence>
    </main>
  );
}

function Chips({ onPick, active }: { onPick: (q: string) => void; active?: string }) {
  return (
    <div className="flex flex-wrap gap-2">
      {CHIPS.map((c) => {
        const on = active === c.q;
        return (
          <button key={c.q} type="button" onClick={() => onPick(c.q)}
            className={`h-10 rounded-full px-3.5 text-[14px] font-semibold transition-colors sm:h-9 ${on ? "bg-[var(--panel)] text-white" : "border border-border bg-card text-foreground hover:bg-secondary"}`}>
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
    if (step === 3 && ask.viaMic && !spoke.current) {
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

  if (!ask.intent) {
    return (
      <motion.section {...rise(reduce, 0)} className="flex flex-col gap-3 rounded-[24px] bg-card p-5">
        <div className="flex items-center gap-3">
          <img src="/nova-orb-green.webp" alt="" className="h-7 w-7 rounded-full" />
          <p className="text-[16px] font-semibold">I can't work that out yet. Try one of these:</p>
        </div>
        <Chips onPick={onPick} />
      </motion.section>
    );
  }
  if (!report) {
    const r = range(ask.period);
    return (
      <motion.section {...rise(reduce, 0)} className="flex flex-col items-start gap-3 rounded-[24px] bg-card p-5 sm:flex-row sm:items-center">
        <img src="/nova-orb-green.webp" alt="" className="h-10 w-10 shrink-0 rounded-full" />
        <p className="flex-1 text-[15px] leading-snug">
          {ask.course ? `There are no ${ask.course} classes ${r.phrase} yet.` : `There are no classes ${r.phrase} yet.`}{" "}
          Start a check-in from Live session and I'll have something to show you.
        </p>
        <Link to="/admin/live" className="grid h-10 shrink-0 place-items-center rounded-full bg-foreground px-4 text-[15px] font-semibold text-background">Go to Live session</Link>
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
          <p className="px-1 text-[12.5px] text-muted-foreground">Based on students who have come at least once to a {report.course} class.</p>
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
    <div className="flex flex-wrap gap-2 text-[13px] text-muted-foreground" aria-live="polite">
      {items.map((t, i) => (
        <motion.span key={t} initial={false} animate={{ opacity: step > i ? 1 : 0.35 }}
          className="flex h-7 items-center gap-1.5 rounded-full bg-card px-3">
          <Check className={`h-3.5 w-3.5 ${step > i ? "text-[#34c759]" : "text-muted-foreground/50"}`} />{t}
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

function Bar({ pct, className, reduce, delay = 0 }: { pct: number; className: string; reduce: boolean; delay?: number }) {
  return (
    <motion.div className={`h-full rounded-full ${className}`} initial={reduce ? false : { width: 0 }} animate={{ width: `${pct}%` }}
      transition={{ duration: 0.8, ease: [0.2, 0.8, 0.2, 1], delay }} style={reduce ? { width: `${pct}%` } : undefined} />
  );
}

function AbsentCards({ rep, reduce, ai, pdfNote }: { rep: Report; reduce: boolean; ai: string; pdfNote: boolean }) {
  const absent = rep.students.filter((s) => s.missed > 0);
  const three = absent.filter((s) => s.missed >= 3).length;
  const share = rep.students.length ? Math.round((absent.length / rep.students.length) * 100) : 0;
  const n = useCount(absent.length, reduce, 0);
  const max = Math.max(1, ...rep.classes.map((c) => c.absent));
  const worst = [...rep.classes].sort((a, b) => b.absent - a.absent)[0];
  const top = absent.slice(0, 8);
  return (
    <>
      <div className="grid gap-4 md:grid-cols-2">
        <motion.section {...rise(reduce, 0)} className="flex flex-col gap-2.5 rounded-[24px] bg-[var(--panel)] p-[22px] text-white">
          <p className="text-[14px] font-semibold text-white/75">{rep.course} · {rep.periodLabel}</p>
          <p className="text-[64px] font-bold leading-none tabular-nums">{n}</p>
          <p className="text-[17px] leading-snug">
            student{absent.length === 1 ? "" : "s"} missed at least one class {rep.periodPhrase}.
            {three > 0 && <> <b>{three}</b> missed three or more.</>}
          </p>
          <div className="mt-1.5 h-2 rounded-full bg-white/15"><Bar pct={share} className="bg-[#4ade80]" reduce={reduce} delay={0.2} /></div>
          <p className="text-[13px] text-white/75">{share}% of the class · {rep.classes.length} class{rep.classes.length === 1 ? "" : "es"} held</p>
        </motion.section>

        <motion.section {...rise(reduce, 1)} className="min-w-0 rounded-[24px] bg-card px-[22px] py-5">
          <h2 className="text-[17px] font-semibold">Absent each class</h2>
          <p className="text-[13px] text-muted-foreground">
            {worst && worst.absent > 0 ? `Most missed: ${day(worst.at)}, ${worst.absent} away` : "Everyone came to every class"}
          </p>
          <div className="mt-3.5 flex h-[170px] items-end gap-2 overflow-x-auto sm:gap-3" role="img"
            aria-label={rep.classes.map((c) => `${day(c.at)}: ${c.absent} absent`).join(", ")}>
            {rep.classes.map((c, i) => (
              <div key={c.id} className="flex min-w-[28px] flex-1 flex-col items-center gap-1.5">
                <span className="text-[12px] font-semibold tabular-nums">{c.absent}</span>
                <motion.div className={`w-full rounded-lg ${c.id === worst?.id && c.absent > 0 ? "bg-[#ff9f0a]" : "bg-[#d1d1d6] dark:bg-[#48484a]"}`}
                  style={{ height: Math.max(4, (c.absent / max) * 120), transformOrigin: "bottom" }}
                  initial={reduce ? false : { scaleY: 0 }} animate={{ scaleY: 1 }}
                  transition={{ duration: 0.8, ease: [0.2, 0.8, 0.2, 1], delay: 0.35 + i * 0.06 }} />
                <span className="whitespace-nowrap text-[11px] text-muted-foreground">
                  {new Date(c.at).toLocaleDateString("en-GB", { weekday: "short" })} {new Date(c.at).getDate()}
                </span>
              </div>
            ))}
          </div>
        </motion.section>
      </div>

      <motion.section {...rise(reduce, 2)} className="rounded-[24px] bg-card">
        <h2 className="px-4 pb-1 pt-4 text-[17px] font-semibold">Missed the most</h2>
        {top.length === 0 ? (
          <p className="px-4 pb-5 pt-1 text-[15px] text-muted-foreground">Nobody missed a class {rep.periodPhrase}.</p>
        ) : (
          <>
            <table className="hidden w-full border-separate border-spacing-0 text-left md:table">
              <thead>
                <tr className="text-[12px] font-semibold uppercase tracking-[0.4px] text-muted-foreground">
                  {["Student", "Missed", "Attendance", "Last came"].map((h, i) => (
                    <th key={h} scope="col" className={`border-b border-border px-4 py-2.5 font-semibold ${["w-[40%]", "w-[20%]", "w-[22%]", "w-[18%]"][i]}`}>{h}</th>
                  ))}
                </tr>
              </thead>
              <tbody className="text-[15px]">
                {top.map((s, i) => (
                  <tr key={s.key} className={i < top.length - 1 ? "[&>*]:border-b [&>*]:border-border" : ""}>
                    <th scope="row" className="px-4 py-2.5 font-medium">{s.name}{s.matric && <span className="font-normal text-muted-foreground"> · {s.matric}</span>}</th>
                    <td className="px-4 py-2.5 font-semibold text-[#d70015] dark:text-[#ff6961]">{s.missed} of {s.held}</td>
                    <td className="px-4 py-2.5 tabular-nums">{s.pct}%</td>
                    <td className="px-4 py-2.5 text-muted-foreground">{lastCameText(s.lastCame)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <ul className="md:hidden">
              {top.map((s, i) => (
                <li key={s.key} className={`flex items-center gap-3 px-4 py-3 ${i < top.length - 1 ? "border-b border-border" : ""}`}>
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-[15px] font-medium">{s.name}</p>
                    <p className="truncate text-[13px] text-muted-foreground">{[s.matric, `${s.pct}%`, `last came ${lastCameText(s.lastCame).replace(/^(Today|Yesterday)$/, (w) => w.toLowerCase())}`].filter(Boolean).join(" · ")}</p>
                  </div>
                  <span className="shrink-0 text-[15px] font-semibold text-[#d70015] dark:text-[#ff6961]">{s.missed} of {s.held}</span>
                </li>
              ))}
            </ul>
            {absent.length > top.length && <p className="px-4 pb-3 pt-1 text-[13px] text-muted-foreground">And {absent.length - top.length} more in the file.</p>}
          </>
        )}
      </motion.section>

      <motion.section {...rise(reduce, 3)} className="flex flex-wrap items-center gap-2.5 rounded-[24px] bg-card px-[18px] py-4">
        <img src="/nova-orb-green.webp" alt="" className="h-7 w-7 rounded-full" />
        <span className="min-w-0 flex-[1_1_240px] text-[15px] leading-snug">
          {pdfNote ? `${ai} saved your PDF report. Want it again, or as a file for Excel?` : "Want me to draft a reminder for your class, or save this as a file?"}
        </span>
        <FileButtons rep={rep} />
      </motion.section>
    </>
  );
}

function FileButtons({ rep }: { rep: Report }) {
  const [pdfBusy, setPdfBusy] = useState(false);
  const pill = "flex h-10 items-center gap-2 rounded-full bg-secondary px-4 text-[15px] font-semibold text-foreground hover:bg-secondary/80 disabled:opacity-60";
  return (
    <div className="flex flex-wrap gap-2.5">
      <button type="button" className={pill} onClick={() => saveCsv(rep)}><Download className="h-4 w-4" />Save for Excel</button>
      <button type="button" className={pill} disabled={pdfBusy}
        onClick={() => { setPdfBusy(true); savePdf(rep).catch(() => toast.error("The PDF couldn't be made. Try again.")).finally(() => setPdfBusy(false)); }}>
        <FileText className="h-4 w-4" />PDF report
      </button>
      <span className="contents [&>button]:h-10 [&>button]:rounded-full [&>button]:border-0 [&>button]:bg-foreground [&>button]:px-[18px] [&>button]:text-[15px] [&>button]:font-semibold [&>button]:text-background [&>button:hover]:bg-foreground/90 [&>button:hover]:text-background">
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
      <motion.section {...rise(reduce, 0)} className="flex items-center gap-3 rounded-[24px] bg-card p-5">
        <img src="/nova-orb-green.webp" alt="" className="h-8 w-8 shrink-0 rounded-full" />
        <p className="text-[15px] leading-snug">
          {rep.classes.length < 3
            ? `I need at least 3 classes to tell who is at risk. ${rep.course} has had ${rep.classes.length} ${rep.periodPhrase}.`
            : `Good news: nobody is below 75% attendance in ${rep.course} ${rep.periodPhrase}.`}
        </p>
      </motion.section>
    );
  }
  return (
    <>
      <p className="px-1 text-[15px]"><b>{list.length}</b> student{list.length === 1 ? " is" : "s are"} below 75% in {rep.course} · {rep.periodLabel}</p>
      <div className="grid gap-3.5 sm:grid-cols-2 lg:grid-cols-3">
        {list.map((s, k) => (
          <motion.article key={s.key} {...(reduce ? { initial: false as const } : { initial: { opacity: 0, y: 18, scale: 0.98 }, animate: { opacity: 1, y: 0, scale: 1 }, transition: { duration: 0.5, delay: Math.min(k, 10) * 0.08 } })}
            className="flex flex-col gap-3 rounded-[22px] bg-card p-[18px]">
            <div className="flex items-center gap-3">
              <span className="grid h-10 w-10 shrink-0 place-items-center rounded-full bg-secondary text-[13px] font-semibold">
                {s.name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]).join("").toUpperCase()}
              </span>
              <div className="min-w-0 flex-1">
                <p className="truncate text-[16px] font-semibold">{s.name}</p>
                <p className="truncate text-[13px] text-muted-foreground">{s.matric || "No matric number"}</p>
              </div>
              <span className="text-[22px] font-bold tabular-nums text-[#d70015] dark:text-[#ff6961]">{s.pct}%</span>
            </div>
            <div className="h-1.5 rounded-full bg-secondary"><Bar pct={s.pct} className="bg-[#ff3b30]" reduce={reduce} delay={0.2 + Math.min(k, 10) * 0.08} /></div>
            <p className="text-[14px] text-foreground/80">{reason(s)}</p>
          </motion.article>
        ))}
      </div>
    </>
  );
}

function ExportCard({ rep, reduce }: { rep: Report; reduce: boolean }) {
  const [ready, setReady] = useState(reduce);
  useEffect(() => { if (reduce) return; const t = setTimeout(() => setReady(true), 1000); return () => clearTimeout(t); }, [reduce]);
  const absent = rep.students.filter((s) => s.missed > 0).length;
  return (
    <motion.section {...rise(reduce, 0)} className="flex flex-wrap items-center gap-[18px] rounded-[24px] bg-card p-5 sm:p-[22px]">
      <span className="flex h-[76px] w-16 shrink-0 items-end justify-center rounded-xl bg-[#e8f8ec] pb-2.5 text-[12px] font-bold text-[#1a7f37] dark:bg-[#1f3a28] dark:text-[#4ade80]">CSV</span>
      <div className="min-w-0 flex-[1_1_240px]">
        <p className="break-all text-[18px] font-semibold">{fileBase(rep)}.csv</p>
        <p className="text-[14px] text-muted-foreground">
          {rep.students.length} students · {absent} with absences · {rep.classes.length} class{rep.classes.length === 1 ? "" : "es"} · opens in Excel{ready ? " · ready" : ""}
        </p>
        <div className="mt-2.5 h-1.5 rounded-full bg-secondary">
          <motion.div className="h-full rounded-full bg-[#34c759]" initial={reduce ? false : { width: 0 }} animate={{ width: "100%" }}
            transition={{ duration: 1, ease: "easeInOut" }} style={reduce ? { width: "100%" } : undefined} />
        </div>
      </div>
      <button type="button" disabled={!ready} onClick={() => saveCsv(rep)}
        className="flex h-11 items-center gap-2 rounded-full bg-foreground px-5 text-[15px] font-semibold text-background disabled:opacity-50">
        <Download className="h-4 w-4" />Download
      </button>
    </motion.section>
  );
}
