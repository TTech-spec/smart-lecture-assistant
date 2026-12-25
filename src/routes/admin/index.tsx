import { askConfirm } from "@/components/ConfirmHost";
import { NotifyStudents } from "@/components/admin/NotifyStudents";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { ChevronRight, Plus, QrCode, Search } from "lucide-react";
import { CheckFill, FlagFill, MoonFill, PeopleFill, SunFill, WarnFill, XFill } from "@/components/icons/apple-icons";
import { toast } from "sonner";
import { useStore } from "@/hooks/use-store";
import {
  disableLink, fetchAttempts, fetchRoomCode, countStudents, isLinkValid, setLinkExpiry, todayKey,
  type AttendanceLink, type AttendanceRecord, type CheckInAttempt,
} from "@/lib/attendance-store";
import { needsReview } from "@/components/admin/AdminSidebar";
import { PinBanners } from "@/components/admin/ui";
import { useAdminDark } from "@/lib/admin-theme";
import { useLecturerProfile } from "@/lib/lecturer-profile";

export const Route = createFileRoute("/admin/")({
  head: () => ({ meta: [{ title: "Summary — Attendly" }] }),
  component: OverviewPage,
});

/** The attendance link that is open right now, if any (newest first). */
export function useLiveLink(links: AttendanceLink[]) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(t); }, []);
  const live = useMemo(
    () => links
      .filter((l) => (l.linkType ?? "attendance") === "attendance" && isLinkValid(l, new Date(now)))
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0] ?? null,
    [links, now],
  );
  return { live, now };
}

/** Polls the server for the class code of a link (lecturer only). */
export function useClassCode(linkId: string | null) {
  const [code, setCode] = useState<string | null>(null);
  const [secondsLeft, setSecondsLeft] = useState(30);
  useEffect(() => {
    if (!linkId) { setCode(null); return; }
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    async function load() {
      try {
        const r = await fetchRoomCode(linkId!);
        if (cancelled || !r) return;
        setCode(r.code);
        setSecondsLeft(r.secondsLeft);
        timer = setTimeout(load, Math.max(1, r.secondsLeft) * 1000 + 300);
      } catch {
        if (!cancelled) timer = setTimeout(load, 5000);
      }
    }
    load();
    const tick = setInterval(() => setSecondsLeft((s) => (s > 0 ? s - 1 : 0)), 1000);
    return () => { cancelled = true; if (timer) clearTimeout(timer); clearInterval(tick); };
  }, [linkId]);
  return { code, secondsLeft };
}

function OverviewPage() {
  const { links, records } = useStore();
  const { live, now } = useLiveLink(links);
  const { code } = useClassCode(live?.id ?? null);
  const [registered, setRegistered] = useState<number | null>(null);
  const [attempts, setAttempts] = useState<CheckInAttempt[]>([]);

  useEffect(() => {
    countStudents().then(setRegistered).catch(() => setRegistered(null));
    fetchAttempts({ sinceDays: 1 }).then(setAttempts);
  }, []);

  // Attempts on the live link only (for the pin warnings), refreshed every 30 s
  const [liveAttempts, setLiveAttempts] = useState<CheckInAttempt[]>([]);
  const liveId = live?.id ?? null;
  useEffect(() => {
    if (!liveId) { setLiveAttempts([]); return; }
    let cancelled = false;
    const load = () => fetchAttempts({ linkId: liveId }).then((a) => { if (!cancelled) setLiveAttempts(a); });
    load();
    const t = setInterval(load, 30_000);
    return () => { cancelled = true; clearInterval(t); };
  }, [liveId]);

  const today = todayKey();
  const liveRecords = live ? records.filter((r) => r.linkId === live.id) : [];
  const liveFlagged = liveRecords.filter(needsReview).length;
  const reviewCount = records.filter(needsReview).length;
  const todayCount = records.filter((r) => r.dayKey === today).length;
  const turnedAway = attempts.filter((a) => todayKey(new Date(a.at)) === today).length;
  const latest = useMemo(() => [...records].sort((a, b) => b.submittedAt.localeCompare(a.submittedAt)).slice(0, 4), [records]);
  const classes = useClasses(links, records, live?.id ?? null);
  const liveClass = classes.find((c) => c.live) ?? null;
  // Out of: the students on the list, or else everyone who has ever checked in to this course
  const outOf = registered || liveClass?.students || 0;
  const missing = useRegularsMissing(links, records, live);

  return (
    <main className="mx-auto flex max-w-[1240px] flex-col px-4 pb-8 pt-4 sm:px-6 lg:px-8 lg:pt-[18px]">
      <TopBar />
      <p className="mt-5 text-[13px] font-semibold uppercase tracking-[0.02em] text-muted-foreground">
        {new Date(now).toLocaleDateString(undefined, { weekday: "long", day: "numeric", month: "long" })}
      </p>
      <h1 className="mb-[18px] mt-0.5 text-[34px] font-bold leading-tight tracking-[-0.025em]">Summary</h1>

      {live && <div className="mb-4"><PinBanners records={liveRecords} attempts={liveAttempts} /></div>}

      <div className="grid gap-4 lg:grid-cols-[minmax(0,1.35fr)_minmax(0,1fr)]">
        <NovaCard live={live} liveCount={liveRecords.length} liveFlagged={liveFlagged} reviewCount={reviewCount} classes={classes} missing={missing} />
        <CheckInCard live={live} now={now} count={liveRecords.length} outOf={outOf} code={code} />
      </div>

      <h2 className="mb-2.5 mt-7 text-[22px] font-bold tracking-[-0.02em]">Highlights</h2>
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Tile to={live ? "/admin/live" : "/admin/records"} Icon={CheckFill} label="Present" when={live ? "Now" : "Today"} value={live ? liveRecords.length : todayCount} unit="students" />
        <Tile to="/admin/review" Icon={FlagFill} label="To review" when="All" value={reviewCount} unit="check-ins" />
        <Tile to="/admin/live" Icon={XFill} label="Turned away" when="Today" value={turnedAway} unit="phones" />
        <Tile to="/admin/students" Icon={PeopleFill} label="Registered" when="List" value={registered} unit="students" />
      </div>

      <div className="grid gap-4 lg:grid-cols-[minmax(0,1.35fr)_minmax(0,1fr)]">
        <div className="min-w-0">
          <SectionTitle title="Attendance" />
          <AttendanceChart links={links} records={records} />
        </div>
        <div className="min-w-0">
          <SectionTitle title="Your classes" to="/admin/links" />
          {classes.length === 0 ? (
            <p className="rounded-2xl bg-card px-4 py-8 text-center text-[15px] text-muted-foreground">No classes yet. Your courses appear here after your first check-in.</p>
          ) : (
            <div className="overflow-hidden rounded-2xl bg-card">
              {classes.slice(0, 3).map((c) => <ClassRow key={c.course} c={c} />)}
            </div>
          )}
          <SectionTitle title="Just checked in" to="/admin/records" />
          {latest.length === 0 ? (
            <p className="rounded-2xl bg-card px-4 py-8 text-center text-[15px] text-muted-foreground">No check-ins yet.</p>
          ) : (
            <div className="overflow-hidden rounded-2xl bg-card">{latest.map((r) => <PersonRow key={r.id} r={r} />)}</div>
          )}
        </div>
      </div>
    </main>
  );
}

function SectionTitle({ title, to }: { title: string; to?: string }) {
  return (
    <div className="mb-2.5 mt-7 flex items-center justify-between">
      <h2 className="text-[22px] font-bold tracking-[-0.02em]">{title}</h2>
      {to && <Link to={to} className="text-[15px] text-muted-foreground hover:text-foreground">See all</Link>}
    </div>
  );
}

/* ───────────────────────── Top bar ───────────────────────── */

function TopBar() {
  const navigate = useNavigate();
  const [q, setQ] = useState("");
  const [dark, toggleDark] = useAdminDark();
  const round = "grid h-9 w-9 shrink-0 place-items-center rounded-full border border-black/[0.12] bg-card text-foreground shadow-[0_1px_2px_rgba(0,0,0,.06)] transition-colors hover:bg-muted dark:border-white/[0.14] dark:bg-secondary";
  return (
    <div className="flex min-h-11 items-center gap-2.5">
      <form role="search" className="hidden h-9 w-[280px] items-center gap-1.5 rounded-[10px] bg-secondary px-2.5 text-muted-foreground focus-within:ring-2 focus-within:ring-ring/30 sm:flex"
        onSubmit={(e) => { e.preventDefault(); const t = q.trim(); navigate({ to: "/admin/records", search: t ? { q: t } : {} }); }}>
        <Search className="h-4 w-4 shrink-0" aria-hidden="true" />
        <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search" aria-label="Search students or records"
          className="min-w-0 flex-1 bg-transparent text-base text-foreground outline-none placeholder:text-muted-foreground" />
      </form>
      <div className="flex-1" />
      <button type="button" onClick={toggleDark} className={round} aria-label={dark ? "Switch to light mode" : "Switch to dark mode"}>
        {dark ? <SunFill className="h-[17px] w-[17px]" /> : <MoonFill className="h-[17px] w-[17px]" />}
      </button>
      <div className="[&_button]:h-9 [&_button]:rounded-full [&_button]:border [&_button]:border-black/[0.12] [&_button]:bg-card [&_button]:px-3.5 [&_button]:shadow-[0_1px_2px_rgba(0,0,0,.06)] dark:[&_button]:border-white/[0.14] dark:[&_button]:bg-secondary">
        <NotifyStudents defaultTitle="Notice from your lecturer" defaultBody="" defaultUrl="/" label="Notify" />
      </div>
      <Link to="/admin/links" className="hidden h-9 items-center gap-1.5 rounded-full bg-foreground px-4 text-[15px] font-semibold text-background sm:inline-flex">
        <Plus className="h-4 w-4" /> Start check-in
      </Link>
    </div>
  );
}

/* ───────────────────────── Nova ───────────────────────── */

/** Regular students of the live course (at half or more of its earlier classes) who haven't checked in yet. */
function useRegularsMissing(links: AttendanceLink[], records: AttendanceRecord[], live: AttendanceLink | null): number | null {
  return useMemo(() => {
    if (!live) return null;
    const course = (live.courseCode || "").trim().toUpperCase();
    const earlier = links.filter((l) => l.id !== live.id && (l.linkType ?? "attendance") === "attendance" && (l.courseCode || "").trim().toUpperCase() === course);
    if (earlier.length < 2) return null;
    const ids = new Set(earlier.map((l) => l.id));
    const seen = new Map<string, number>();
    for (const r of records) if (r.linkId && ids.has(r.linkId)) {
      const k = (r.matricNumber || r.fullName).toUpperCase();
      seen.set(k, (seen.get(k) ?? 0) + 1);
    }
    const here = new Set(records.filter((r) => r.linkId === live.id).map((r) => (r.matricNumber || r.fullName).toUpperCase()));
    let n = 0;
    for (const [k, c] of seen) if (c >= earlier.length / 2 && !here.has(k)) n++;
    return n;
  }, [links, records, live]);
}

/** Nova's notes, worked out here from your data (no AI call, no chat). */
function NovaCard({ live, liveCount, liveFlagged, reviewCount, classes, missing }: {
  live: AttendanceLink | null; liveCount: number; liveFlagged: number; reviewCount: number; classes: ClassSummary[]; missing: number | null;
}) {
  const last = classes.find((c) => !c.live) ?? null;
  const aiName = useLecturerProfile().ai;
  const liveClass = classes.find((c) => c.live) ?? null;
  const s = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
  let note: ReactNode;
  const extra: string[] = [];
  if (live) {
    note = (
      <>{live.courseCode} is checking in: <b>{s(liveCount, "student is", "students are")} here</b>
        {liveFlagged > 0 ? <> and <b>{s(liveFlagged, "check-in needs", "check-ins need")}</b> your review.</> : ". Nothing needs you yet."}</>
    );
    if (missing) extra.push(`${s(missing, "regular student hasn't", "regular students haven't")} arrived yet.`);
    if (liveClass?.avg != null) extra.push(`This class usually has ${liveClass.avg}% of its students.`);
  } else if (reviewCount > 0) {
    note = <>No check-in is running. <b>{s(reviewCount, "check-in", "check-ins")}</b> from earlier {reviewCount === 1 ? "needs" : "need"} your review.</>;
    if (last) extra.push(`Last class: ${last.course} on ${last.when}, with ${s(last.lastCount, "student", "students")}.`);
  } else if (last) {
    note = <>No check-in is running. Last class: <b>{last.course}</b> on {last.when}, with <b>{s(last.lastCount, "student", "students")}</b>.</>;
    if (last.avg != null) extra.push(`It usually has ${last.avg}% of its students.`);
  } else {
    note = <>Welcome. Start a check-in from the lecture hall and I'll keep an eye on it for you.</>;
  }
  return (
    <section aria-label="Nova" className="flex items-center gap-5 rounded-[20px] bg-card p-[22px] max-sm:gap-3.5 max-sm:p-[18px]">
      <img src="/nova-orb-green.webp" alt="" width={96} height={96}
        className="nova-orb h-24 w-24 shrink-0 rounded-full shadow-[0_0_30px_rgba(110,231,120,.35)] max-sm:h-[68px] max-sm:w-[68px]" />
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-2 text-[15px] font-semibold text-muted-foreground">{aiName}<small className="ml-auto text-[13px] font-normal">Updated just now</small></div>
        <p aria-live="polite" className="mb-2 mt-1.5 text-[17px] leading-[1.4] [&_b]:font-semibold">{note}</p>
        {extra.length > 0 && <p className="text-[15px] text-muted-foreground">{extra.join(" ")}</p>}
      </div>
    </section>
  );
}

/* ───────────────────────── Classes ───────────────────────── */

type ClassSummary = {
  course: string; title: string; live: boolean; when: string; lastAt: string;
  students: number; lastCount: number; avg: number | null; faces: { name: string; photo?: string }[];
};

/** One card per course, newest class first (the live one leads). */
function useClasses(links: AttendanceLink[], records: AttendanceRecord[], liveId: string | null): ClassSummary[] {
  return useMemo(() => {
    const byCourse = new Map<string, AttendanceLink[]>();
    for (const l of links) {
      if ((l.linkType ?? "attendance") !== "attendance") continue;
      const k = (l.courseCode || "Class").trim().toUpperCase();
      byCourse.set(k, [...(byCourse.get(k) ?? []), l]);
    }
    const out: ClassSummary[] = [];
    for (const [course, ls] of byCourse) {
      ls.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
      const ids = new Set(ls.map((l) => l.id));
      const recs = records.filter((r) => r.linkId && ids.has(r.linkId));
      const students = new Set(recs.map((r) => (r.matricNumber || r.fullName).toUpperCase())).size;
      const counts = ls.map((l) => recs.filter((r) => r.linkId === l.id).length);
      const done = counts.filter((n, i) => n > 0 && ls[i].id !== liveId);
      const avg = students > 0 && done.length > 0 ? Math.round((done.reduce((a, b) => a + b, 0) / done.length / students) * 100) : null;
      const newest = ls[0];
      const faces = [...recs].sort((a, b) => b.submittedAt.localeCompare(a.submittedAt))
        .filter((r, i, a) => a.findIndex((x) => x.matricNumber === r.matricNumber) === i)
        .slice(0, 3).map((r) => ({ name: r.fullName, photo: (r.customFields?.photoThumb || r.customFields?.photo) as string | undefined }));
      out.push({
        course, title: newest.title, live: newest.id === liveId, lastAt: newest.createdAt,
        when: new Date(newest.createdAt).toLocaleDateString(undefined, { weekday: "long", day: "numeric", month: "short" }),
        students, lastCount: counts[0] ?? 0, avg: avg == null ? null : Math.min(100, avg), faces,
      });
    }
    return out.sort((a, b) => Number(b.live) - Number(a.live) || b.lastAt.localeCompare(a.lastAt));
  }, [links, records, liveId]);
}


function initials(name: string) {
  return name.trim().split(/\s+/).slice(0, 2).map((w) => w.charAt(0).toUpperCase()).join("") || "?";
}

const row = "relative flex min-h-14 items-center gap-3 px-3.5 py-2.5 transition-colors hover:bg-secondary [&+&]:before:absolute [&+&]:before:left-[62px] [&+&]:before:right-0 [&+&]:before:top-0 [&+&]:before:border-t [&+&]:before:border-border";

function ClassRow({ c }: { c: ClassSummary }) {
  const num = c.course.match(/\d+/)?.[0] ?? c.course.slice(0, 3);
  return (
    <Link to={c.live ? "/admin/live" : "/admin/records"} search={c.live ? undefined : { q: c.course }} className={row}>
      <span className="grid h-9 w-9 shrink-0 place-items-center rounded-[9px] bg-secondary text-[13px] font-bold">{num}</span>
      <span className="min-w-0 flex-1">
        <b className="block truncate text-[17px] font-normal">
          {c.course}{c.title ? ` · ${c.title}` : ""}
          {c.live && <span className="ml-2 text-[12px] font-semibold text-[#34c759]">● Live</span>}
        </b>
        <small className="block truncate text-[14px] text-muted-foreground">
          {c.live ? `Checking in now · ${c.lastCount} here` : `Last class ${c.when} · ${c.students} ${c.students === 1 ? "student" : "students"}`}
        </small>
      </span>
      {!c.live && c.avg != null && <span className="text-[15px] tabular-nums text-muted-foreground" title="Average share of this course's students at each class">{c.avg}%</span>}
      <ChevronRight className="h-3.5 w-3.5 text-muted-foreground/60" />
    </Link>
  );
}

function PersonRow({ r }: { r: AttendanceRecord }) {
  const photo = (r.customFields?.photoThumb || r.customFields?.photo) as string | undefined;
  const flagged = needsReview(r);
  return (
    <Link to="/admin/records" search={{ q: r.matricNumber || r.fullName }} className={row}>
      <span className="grid h-9 w-9 shrink-0 place-items-center overflow-hidden rounded-full bg-secondary text-[14px] font-semibold text-muted-foreground">
        {photo ? <img src={photo} alt="" className="h-full w-full object-cover" /> : initials(r.fullName)}
      </span>
      <span className="min-w-0 flex-1">
        <b className="block truncate text-[17px] font-normal">{r.fullName}</b>
        <small className="block truncate text-[14px] text-muted-foreground">
          {r.matricNumber} · {new Date(r.submittedAt).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" })}
        </small>
      </span>
      {flagged ? <WarnFill className="h-[18px] w-[18px] text-[#ff9500]" aria-label="Needs review" />
        : <CheckFill className="h-[18px] w-[18px] text-muted-foreground/50" aria-label="Checked" />}
    </Link>
  );
}

function Tile({ to, Icon, label, when, value, unit }: { to: string; Icon: typeof CheckFill; label: string; when: string; value: number | null; unit: string }) {
  return (
    <Link to={to} className="rounded-2xl bg-card px-3.5 pb-3.5 pt-3 transition-transform active:scale-[.98]">
      <span className="flex items-center gap-1.5 text-[15px] font-medium text-muted-foreground">
        <Icon className="h-4 w-4" />{label}<small className="ml-auto text-[13px] font-normal">{when}</small>
      </span>
      <b className="mt-4 block text-[30px] font-bold tabular-nums leading-none tracking-[-0.02em]">
        {value ?? "–"}<small className="ml-1 text-[15px] font-medium tracking-normal text-muted-foreground">{unit}</small>
      </b>
    </Link>
  );
}

/* ───────────────────────── Attendance chart ───────────────────────── */

function startOfWeek(d: Date) {
  const x = new Date(d.getFullYear(), d.getMonth(), d.getDate());
  x.setDate(x.getDate() - ((x.getDay() + 6) % 7)); // Monday
  return x;
}

/** Each bar: the average share of a course's students present at its classes in that week or month. */
function AttendanceChart({ links, records }: { links: AttendanceLink[]; records: AttendanceRecord[] }) {
  const [range, setRange] = useState<"w" | "m">("w");
  const points = useMemo(() => {
    const att = links.filter((l) => (l.linkType ?? "attendance") === "attendance");
    const perLink = new Map<string, number>();
    for (const r of records) if (r.linkId) perLink.set(r.linkId, (perLink.get(r.linkId) ?? 0) + 1);
    const courseStudents = new Map<string, Set<string>>();
    const courseOf = new Map(att.map((l) => [l.id, (l.courseCode || "").toUpperCase()]));
    for (const r of records) {
      const c = r.linkId ? courseOf.get(r.linkId) : undefined;
      if (c === undefined) continue;
      if (!courseStudents.has(c)) courseStudents.set(c, new Set());
      courseStudents.get(c)!.add((r.matricNumber || r.fullName).toUpperCase());
    }
    const n = range === "w" ? 8 : 6;
    const now = new Date();
    const buckets = Array.from({ length: n }, (_, i) => {
      if (range === "w") {
        const s = startOfWeek(now); s.setDate(s.getDate() - 7 * (n - 1 - i));
        const e = new Date(s); e.setDate(e.getDate() + 7);
        return { s, e, label: i === n - 1 ? "Now" : s.toLocaleDateString(undefined, { day: "numeric", month: "short" }) };
      }
      const s = new Date(now.getFullYear(), now.getMonth() - (n - 1 - i), 1);
      return { s, e: new Date(s.getFullYear(), s.getMonth() + 1, 1), label: s.toLocaleDateString(undefined, { month: "short" }) };
    });
    return buckets.map((b) => {
      const shares = att.filter((l) => { const t = new Date(l.createdAt); return t >= b.s && t < b.e; })
        .map((l) => ({ n: perLink.get(l.id) ?? 0, of: courseStudents.get((l.courseCode || "").toUpperCase())?.size ?? 0 }))
        .filter((x) => x.n > 0 && x.of > 0)
        .map((x) => Math.min(1, x.n / x.of));
      return { label: b.label, v: shares.length ? Math.round((shares.reduce((a, c) => a + c, 0) / shares.length) * 100) : null };
    });
  }, [links, records, range]);
  const has = points.filter((p) => p.v != null) as { label: string; v: number }[];
  const avg = has.length ? Math.round(has.reduce((a, p) => a + p.v, 0) / has.length) : null;
  const lastWith = points.map((p) => p.v != null).lastIndexOf(true);

  return (
    <section className="rounded-2xl bg-card px-4 pb-3 pt-3.5">
      <div className="mb-3.5 flex rounded-[9px] bg-secondary p-0.5" role="group" aria-label="Chart range">
        {(["w", "m"] as const).map((r) => (
          <button key={r} type="button" onClick={() => setRange(r)} aria-pressed={range === r}
            className={`h-7 flex-1 rounded-[7px] text-[13px] font-medium transition-colors ${range === r ? "bg-card font-semibold shadow-[0_3px_8px_rgba(0,0,0,.12),0_3px_1px_rgba(0,0,0,.04)] dark:bg-[#636366]" : "text-foreground"}`}>
            {r === "w" ? "Week" : "Month"}
          </button>
        ))}
      </div>
      <div>
        <small className="block text-[13px] font-semibold uppercase tracking-[0.02em] text-muted-foreground">Average</small>
        <b className="text-[30px] font-bold tracking-[-0.02em]">{avg ?? "–"}<span className="ml-0.5 text-[17px] font-medium text-muted-foreground">%</span></b>
        <span className="block text-[15px] text-muted-foreground">{range === "w" ? "Last 8 weeks" : "Last 6 months"}</span>
      </div>
      {has.length === 0 ? (
        <p className="py-12 text-center text-[15px] text-muted-foreground">The chart fills in after your first classes.</p>
      ) : (
        <>
          <div className="relative mt-3 flex h-[170px] items-end gap-2.5 border-b border-border" role="img"
            aria-label={`Average attendance ${range === "w" ? "per week" : "per month"}: ${points.map((p) => `${p.label} ${p.v == null ? "no class" : p.v + "%"}`).join(", ")}`}>
            {points.map((p, i) => (
              <div key={i} className="flex h-full flex-1 items-end justify-center" title={p.v == null ? "No class" : `${p.v}%`}>
                <i className={`bar-grow block w-full max-w-7 rounded-[5px_5px_2px_2px] ${i === lastWith ? "bg-[#34c759]" : "bg-secondary"}`}
                  style={{ height: `${p.v ?? 2}%`, animationDelay: `${i * 50}ms` }} />
              </div>
            ))}
            {avg != null && <div className="pointer-events-none absolute inset-x-0 border-t-[1.5px] border-dashed border-muted-foreground/40" style={{ bottom: `${avg}%` }} />}
          </div>
          <div className="mt-1.5 flex gap-2.5" aria-hidden="true">
            {points.map((p, i) => <span key={i} className="flex-1 truncate text-center text-[12px] text-muted-foreground">{p.label}</span>)}
          </div>
        </>
      )}
    </section>
  );
}

/* ───────────────────────── Check-in card ───────────────────────── */

function CheckInCard({ live, now, count, outOf, code }: { live: AttendanceLink | null; now: number; count: number; outOf: number; code: string | null }) {
  if (!live) {
    return (
      <section className="flex flex-col justify-center rounded-[20px] bg-card p-[22px]">
        <h2 className="text-[20px] font-semibold tracking-[-0.02em]">No check-in running</h2>
        <p className="mb-4 mt-1 text-[15px] text-muted-foreground">Start one from the lecture hall, then put the class code on the projector.</p>
        <Link to="/admin/links" className="inline-flex h-11 items-center justify-center gap-1.5 self-start rounded-full bg-foreground px-5 text-[15px] font-semibold text-background active:scale-[.97]">
          <Plus className="h-4 w-4" /> Start check-in
        </Link>
      </section>
    );
  }
  const msLeft = Math.max(0, new Date(live.expiresAt).getTime() - now);
  const left = `${Math.floor(msLeft / 60000)}:${String(Math.floor((msLeft % 60000) / 1000)).padStart(2, "0")}`;
  const pct = outOf > 0 ? Math.min(100, Math.round((count / outOf) * 100)) : null;
  const C = 2 * Math.PI * 50;
  function extend() {
    setLinkExpiry(live!.id, new Date(Math.max(new Date(live!.expiresAt).getTime(), Date.now()) + 5 * 60_000).toISOString());
    toast.success("Check-in extended by 5 minutes.");
  }
  function close() {
    askConfirm("End check-in now?", { okText: "End check-in" }).then((ok) => { if (ok) { disableLink(live!.id); toast.success("Check-in ended."); } });
  }
  const pill = "inline-flex h-[34px] items-center gap-1.5 whitespace-nowrap rounded-full bg-secondary px-3.5 text-[15px] font-semibold active:scale-[.97]";
  return (
    <section aria-label="Live check-in" className="grid grid-cols-[auto_minmax(0,1fr)] items-center gap-4 rounded-[20px] bg-card p-[18px]">
      <div className="relative h-[108px] w-[108px] max-sm:h-[92px] max-sm:w-[92px]">
        <svg viewBox="0 0 120 120" className="h-full w-full -rotate-90" aria-hidden="true">
          <circle cx="60" cy="60" r="50" fill="none" strokeWidth="13" className="stroke-secondary" />
          <circle cx="60" cy="60" r="50" fill="none" strokeWidth="13" strokeLinecap="round" stroke="#34c759"
            strokeDasharray={C} strokeDashoffset={C * (1 - (pct ?? 0) / 100)} className="transition-[stroke-dashoffset] duration-1000" />
        </svg>
        <div className="absolute inset-0 grid place-content-center text-center">
          <b className="text-[26px] font-bold leading-none tracking-[-0.02em]">{pct != null ? `${pct}%` : count}</b>
          <small className="mt-0.5 text-[12px] text-muted-foreground">here</small>
        </div>
      </div>
      <div className="min-w-0">
        <span className="flex items-center gap-1.5 text-[13px] font-semibold text-muted-foreground"><i className="h-[7px] w-[7px] animate-pulse rounded-full bg-[#34c759]" />LIVE</span>
        <h2 className="mb-0.5 mt-1 truncate text-[20px] font-semibold tracking-[-0.02em]">{live.courseCode}{live.title ? ` · ${live.title}` : ""}</h2>
        <p className="text-[15px] text-muted-foreground">
          <b className="font-semibold tabular-nums text-foreground">{count}</b>{outOf ? ` of ${outOf}` : " here"} · closes in <b className="font-semibold tabular-nums text-foreground">{left}</b>
        </p>
        <p className="text-[15px] text-muted-foreground">Class code <b className="font-semibold tracking-[0.06em] text-foreground">{code ?? "····"}</b></p>
        <div className="mt-3 flex flex-wrap gap-2">
          <button type="button" onClick={extend} className={pill}><Plus className="h-4 w-4" />5 min</button>
          <Link to="/admin/projector" search={{ link: live.id }} className={pill}><QrCode className="h-4 w-4" />Projector</Link>
          <button type="button" onClick={close} className="h-[34px] rounded-full px-3 text-[15px] font-semibold text-[#ff3b30] active:scale-[.97]">End</button>
        </div>
      </div>
    </section>
  );
}
