import { askConfirm } from "@/components/ConfirmHost";
import { NotifyStudents } from "@/components/admin/NotifyStudents";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { ArrowRight, CheckCircle2, ChevronRight, Flag, Moon, Plus, Search, Sun, XCircle } from "lucide-react";
import { toast } from "sonner";
import { useStore } from "@/hooks/use-store";
import {
  disableLink, fetchAttempts, fetchRoomCode, countStudents, isLinkValid, setLinkExpiry, todayKey,
  type AttendanceLink, type AttendanceRecord, type CheckInAttempt,
} from "@/lib/attendance-store";
import { needsReview } from "@/components/admin/AdminSidebar";
import { PinBanners } from "@/components/admin/ui";
import { askNova, useAdminDark } from "@/lib/admin-theme";
import { supabase } from "@/lib/supabase";

export const Route = createFileRoute("/admin/")({
  head: () => ({ meta: [{ title: "Overview — Attendly" }] }),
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

  return (
    <main className="mx-auto flex max-w-[1320px] flex-col gap-[18px] px-4 py-5 sm:px-6 lg:py-[18px] lg:pr-[18px]">
      <TopBar />

      {live && <PinBanners records={liveRecords} attempts={liveAttempts} />}

      <div className="grid items-start gap-[18px] xl:grid-cols-[minmax(0,1fr)_340px]">
        <div className="flex min-w-0 flex-col gap-[18px]">
          <NovaHero live={live} liveCount={liveRecords.length} liveFlagged={liveFlagged} reviewCount={reviewCount} classes={classes} />

          <section className="rounded-[26px] bg-card p-[22px]">
            <div className="mb-3.5 flex items-center justify-between">
              <h2 className="text-lg font-semibold">Your classes</h2>
              <Link to="/admin/links" className="text-[13px] text-muted-foreground hover:text-foreground">View all</Link>
            </div>
            {classes.length === 0 ? (
              <p className="rounded-[20px] bg-secondary px-4 py-8 text-center text-sm text-muted-foreground">
                No classes yet. Your courses appear here after your first check-in.
              </p>
            ) : (
              <div className="grid gap-3.5 md:grid-cols-3">
                {classes.slice(0, 3).map((c) => <ClassCard key={c.course} c={c} code={c.live ? code : null} />)}
              </div>
            )}
          </section>

          <AttendanceChart links={links} records={records} />
        </div>

        <aside className="flex flex-col gap-3 rounded-[26px] bg-secondary p-3.5" aria-label="Today">
          <StatRow to={live ? "/admin/live" : "/admin/records"} tone="g" icon={<CheckCircle2 className="h-5 w-5" />}
            label={live ? "Present right now" : "Checked in today"} value={live ? liveRecords.length : todayCount} />
          <StatRow to="/admin/review" tone="y" icon={<Flag className="h-5 w-5" />} label="Need your review" value={reviewCount} />
          <StatRow to="/admin/live" tone="r" icon={<XCircle className="h-5 w-5" />} label="Turned away today" value={turnedAway} />

          <div className="rounded-[20px] bg-card p-3.5">
            <div className="mb-2.5 flex items-center justify-between">
              <h2 className="text-[15px] font-semibold">Just checked in</h2>
              <Link to="/admin/records" className="text-[13px] text-muted-foreground hover:text-foreground">See all</Link>
            </div>
            {latest.length === 0 ? (
              <p className="py-4 text-center text-sm text-muted-foreground">No check-ins yet.</p>
            ) : (
              <div className="grid grid-cols-4 gap-2">{latest.map((r) => <FaceTile key={r.id} r={r} />)}</div>
            )}
          </div>

          <CheckInCard live={live} now={now} count={liveRecords.length} outOf={outOf} code={code} />
        </aside>
      </div>
    </main>
  );
}

/* ───────────────────────── Top bar ───────────────────────── */

function TopBar() {
  const navigate = useNavigate();
  const [q, setQ] = useState("");
  const [dark, toggleDark] = useAdminDark();
  const [email, setEmail] = useState<string | null>(null);
  useEffect(() => { supabase?.auth.getUser().then(({ data }) => setEmail(data.user?.email ?? null)); }, []);
  const round = "grid h-[46px] w-[46px] shrink-0 place-items-center rounded-full bg-card text-foreground transition-colors hover:bg-secondary";
  return (
    <div className="flex items-center gap-3">
      <form role="search" className="hidden h-[46px] max-w-[340px] flex-1 items-center gap-2.5 rounded-full bg-card px-4 text-muted-foreground focus-within:ring-2 focus-within:ring-primary/40 sm:flex"
        onSubmit={(e) => { e.preventDefault(); const t = q.trim(); navigate({ to: "/admin/records", search: t ? { q: t } : {} }); }}>
        <Search className="h-[18px] w-[18px] shrink-0" aria-hidden="true" />
        <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search students or records" aria-label="Search students or records"
          className="min-w-0 flex-1 bg-transparent text-base text-foreground outline-none placeholder:text-muted-foreground" />
      </form>
      <div className="flex-1" />
      <button type="button" onClick={toggleDark} className={round} aria-label={dark ? "Switch to light mode" : "Switch to dark mode"}>
        {dark ? <Sun className="h-[19px] w-[19px]" /> : <Moon className="h-[19px] w-[19px]" />}
      </button>
      <div className="[&_button]:h-[46px] [&_button]:rounded-full [&_button]:border-0 [&_button]:bg-card [&_button]:px-4 [&_button]:shadow-none">
        <NotifyStudents defaultTitle="Notice from your lecturer" defaultBody="" defaultUrl="/" label="Notify" />
      </div>
      <div className="hidden items-center gap-2.5 rounded-full bg-card py-[5px] pl-4 pr-1.5 md:flex">
        <div className="min-w-0 text-right">
          <b className="block text-sm font-semibold leading-tight">Lecturer</b>
          <small className="block max-w-[180px] truncate text-[13px] text-muted-foreground">{email ?? "Signed in"}</small>
        </div>
        <span className="grid h-9 w-9 place-items-center rounded-full bg-gradient-to-br from-[#f59e0b] to-[#ef4444] text-[13px] font-semibold text-white">
          {(email ?? "L").slice(0, 2).toUpperCase()}
        </span>
      </div>
    </div>
  );
}

/* ───────────────────────── Nova ───────────────────────── */

function greetingLine() {
  const h = new Date().getHours();
  return h < 12 ? "Good morning." : h < 17 ? "Good afternoon." : "Good evening.";
}

function NovaHero({ live, liveCount, liveFlagged, reviewCount, classes }: {
  live: AttendanceLink | null; liveCount: number; liveFlagged: number; reviewCount: number; classes: ClassSummary[];
}) {
  const [q, setQ] = useState("");
  const navigate = useNavigate();
  const last = classes.find((c) => !c.live) ?? null;

  // Nova's note: worked out here from your data, no AI call
  let note: ReactNode;
  if (live) {
    note = (
      <>
        {live.courseCode} is checking in: <b>{liveCount} {liveCount === 1 ? "student is" : "students are"} here</b>.{" "}
        {liveFlagged > 0 ? <><b>{liveFlagged} {liveFlagged === 1 ? "check-in needs" : "check-ins need"}</b> you.</> : "Nothing needs you yet."}
      </>
    );
  } else if (reviewCount > 0) {
    note = <>No check-in is running. <b>{reviewCount} {reviewCount === 1 ? "check-in" : "check-ins"}</b> from earlier {reviewCount === 1 ? "needs" : "need"} your review.</>;
  } else if (last) {
    note = <>No check-in is running. Last class: {last.course} on {last.when}, with <b>{last.lastCount} {last.lastCount === 1 ? "student" : "students"}</b>.</>;
  } else {
    note = <>Welcome. Start a check-in from the lecture hall and I'll keep an eye on it for you.</>;
  }

  const chips: { label: string; run: () => void }[] = [];
  if (live) chips.push({ label: "Who is missing?", run: () => askNova(`Who is missing from ${live.courseCode} today?`) });
  if (reviewCount > 0) chips.push({ label: `Show the ${reviewCount} to review`, run: () => navigate({ to: "/admin/review" }) });
  chips.push({ label: "How was last week?", run: () => askNova("How was attendance last week?") });
  if (!live) chips.push({ label: "How do I start a check-in?", run: () => askNova("How do I start a check-in?") });

  return (
    <section aria-label="Nova, your AI assistant"
      className="relative grid min-h-[270px] gap-2.5 overflow-hidden rounded-[26px] bg-[#0f0c1d] px-[22px] pb-[22px] pt-6 text-[#eef0ff] shadow-[inset_0_0_0_1px_#262340] sm:px-[26px] sm:pt-[26px] md:grid-cols-[minmax(0,1fr)_230px]">
      <div aria-hidden="true" className="pointer-events-none absolute inset-0 bg-[radial-gradient(50%_70%_at_85%_40%,rgba(45,212,191,.2),transparent_70%)]" />
      <div aria-hidden="true" className="pointer-events-none relative order-1 justify-self-center md:order-2 md:self-center">
        <div className="relative aspect-square w-[150px] md:w-[230px]">
          <div className="nova-float absolute inset-[-16%_-36%]">
            <img src="/nova-orb.webp" alt="" className="block w-full [mask:radial-gradient(closest-side,#000_68%,transparent_100%)]" />
            <i className="nova-scan absolute left-1/2 top-[41.4%] -ml-[4.5%] h-[3%] w-[9%] rounded-full bg-[radial-gradient(ellipse,#c3fff9,#2ee6d6_45%,transparent_72%)]" />
          </div>
        </div>
      </div>
      <div className="relative order-2 min-w-0 md:order-1">
        <h1 className="text-center text-[28px] font-semibold leading-[1.1] tracking-[-0.01em] text-white sm:text-[34px] md:text-left">{greetingLine()}</h1>
        <p className="mb-3.5 mt-1.5 flex items-center justify-center gap-2 text-sm text-[#a5a4c2] md:justify-start">
          <i className="h-[7px] w-[7px] rounded-full bg-[#2dd4bf] shadow-[0_0_8px_#2dd4bf]" />
          {live ? "Nova is watching your class" : "Nova is here to help"}
        </p>
        <p aria-live="polite" className="max-w-[520px] rounded-[6px_18px_18px_18px] border border-[#2d2a4b] bg-[#1b1830] px-[15px] py-3 text-[15px] leading-relaxed [&_b]:font-semibold [&_b]:text-[#7ff3e6]">
          {note}
        </p>
        <div className="my-3 flex flex-wrap gap-2">
          {chips.map((c) => (
            <button key={c.label} type="button" onClick={c.run}
              className="min-h-9 rounded-full border border-[#34305a] bg-[rgba(22,20,42,.8)] px-[13px] py-1.5 text-[13.5px] text-[#d9d8f0] transition-colors hover:border-[#2dd4bf]">
              {c.label}
            </button>
          ))}
        </div>
        <form className="flex max-w-[520px] gap-2 rounded-full bg-[#16142a] py-[5px] pl-4 pr-[5px] ring-1 ring-[#34305a] transition-shadow focus-within:shadow-[0_0_0_4px_rgba(45,212,191,.15)] focus-within:ring-[#2dd4bf]"
          onSubmit={(e) => { e.preventDefault(); if (!q.trim()) return; askNova(q.trim()); setQ(""); }}>
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Ask Nova anything" aria-label="Ask Nova anything" autoComplete="off"
            className="min-w-0 flex-1 bg-transparent text-base text-[#eef0ff] outline-none placeholder:text-[#7f7d9c]" />
          <button type="submit" aria-label="Send" className="grid h-10 w-10 shrink-0 place-items-center rounded-full bg-[#2dd4bf] text-[#04211c]">
            <ArrowRight className="h-[18px] w-[18px]" />
          </button>
        </form>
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

const FACE_COLOURS = ["#0f766e", "#7c3aed", "#c2410c", "#be123c", "#1d4ed8", "#4d7c0f", "#a21caf", "#0e7490"];
function colourFor(name: string) {
  let h = 0;
  for (const ch of name) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return FACE_COLOURS[h % FACE_COLOURS.length];
}

function Stack({ faces, more, ring }: { faces: ClassSummary["faces"]; more: number; ring: string }) {
  return (
    <div className="flex">
      {faces.map((f, i) => (
        <span key={i} title={f.name} className={`-ml-2 grid h-[26px] w-[26px] place-items-center overflow-hidden rounded-full border-2 text-[10.5px] font-semibold text-white first:ml-0 ${ring}`}
          style={{ background: colourFor(f.name) }}>
          {f.photo ? <img src={f.photo} alt="" className="h-full w-full object-cover" /> : f.name.trim().charAt(0).toUpperCase()}
        </span>
      ))}
      {more > 0 && <span className={`-ml-2 grid h-[26px] min-w-[26px] place-items-center rounded-full border-2 px-1 text-[10px] font-semibold ${ring} bg-foreground text-background`}>+{more}</span>}
    </div>
  );
}

function ClassCard({ c, code }: { c: ClassSummary; code: string | null }) {
  const more = Math.max(0, (c.live ? c.lastCount : c.students) - c.faces.length);
  if (c.live) {
    return (
      <Link to="/admin/live" className="flex flex-col gap-1.5 rounded-[20px] bg-foreground p-4 text-background transition-transform hover:-translate-y-[3px]">
        <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-primary"><i className="h-[7px] w-[7px] animate-pulse rounded-full bg-primary" /> Live now</span>
        <b className="truncate text-[15px] font-semibold">{c.course}{c.title ? ` · ${c.title}` : ""}</b>
        <p className="text-[13.5px] leading-snug opacity-65">Checking in now{code ? ` · Class code ${code}` : ""}</p>
        <div className="mt-2 flex items-center justify-between text-[13px]">
          <Stack faces={c.faces} more={more} ring="border-foreground" />
          <span><b className="font-semibold">{c.lastCount}</b> here</span>
        </div>
      </Link>
    );
  }
  return (
    <Link to="/admin/records" search={{ q: c.course }} className="flex flex-col gap-1.5 rounded-[20px] bg-secondary p-4 transition-transform hover:-translate-y-[3px]">
      <b className="truncate text-[15px] font-semibold">{c.course}{c.title ? ` · ${c.title}` : ""}</b>
      <p className="text-[13.5px] leading-snug text-muted-foreground">Last class {c.when} · {c.students} {c.students === 1 ? "student" : "students"}</p>
      <div className="mt-2 flex items-center justify-between text-[13px]">
        <Stack faces={c.faces} more={more} ring="border-secondary" />
        {c.avg != null && <span title="Average share of this course's students at each class">Avg {c.avg}%</span>}
      </div>
    </Link>
  );
}

/* ───────────────────────── Attendance chart ───────────────────────── */

function startOfWeek(d: Date) {
  const x = new Date(d.getFullYear(), d.getMonth(), d.getDate());
  x.setDate(x.getDate() - ((x.getDay() + 6) % 7)); // Monday
  return x;
}

/** Each point: the average share of a course's students present at its classes in that week or month. */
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
        return { s, e, label: s.toLocaleDateString(undefined, { day: "numeric", month: "short" }) };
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

  // Drawn at the box's real width so text and dots keep their size on phones
  const [W, setW] = useState(760);
  const [box, setBox] = useState<HTMLDivElement | null>(null);
  useEffect(() => {
    if (!box) return;
    const ro = new ResizeObserver(([e]) => setW(Math.max(260, Math.round(e.contentRect.width))));
    ro.observe(box);
    return () => ro.disconnect();
  }, [box]);
  const has = points.filter((p) => p.v != null);
  const H = W < 500 ? 170 : 190, padX = 8, top = 34, bottom = 12;
  const x = (i: number) => padX + (i * (W - padX * 2)) / (points.length - 1);
  const lo = Math.max(0, Math.min(...has.map((p) => p.v!)) - 15), hi = Math.min(100, Math.max(...has.map((p) => p.v!)) + 5);
  const y = (v: number) => top + (1 - (v - lo) / Math.max(1, hi - lo)) * (H - top - bottom);
  const pts = points.map((p, i) => (p.v == null ? null : { x: x(i), y: y(p.v), v: p.v }));
  const line = pts.filter(Boolean) as { x: number; y: number; v: number }[];
  const path = line.map((p, i) => {
    if (i === 0) return `M${p.x},${p.y}`;
    const q = line[i - 1], mx = (q.x + p.x) / 2;
    return `C${mx},${q.y} ${mx},${p.y} ${p.x},${p.y}`;
  }).join(" ");
  const lastPt = line[line.length - 1];

  return (
    <section className="rounded-[26px] bg-card p-[22px]">
      <div className="mb-3.5 flex items-center justify-between gap-3">
        <h2 className="text-lg font-semibold">Attendance</h2>
        <div className="flex rounded-full bg-secondary p-[3px]" role="group" aria-label="Chart range">
          {(["w", "m"] as const).map((r) => (
            <button key={r} type="button" onClick={() => setRange(r)} aria-pressed={range === r}
              className={`min-h-[34px] rounded-full px-3.5 text-[13px] transition-colors ${range === r ? "bg-foreground text-background" : "text-muted-foreground"}`}>
              {r === "w" ? "Weekly" : "Monthly"}
            </button>
          ))}
        </div>
      </div>
      {line.length === 0 ? (
        <p className="py-14 text-center text-sm text-muted-foreground">The chart fills in after your first classes.</p>
      ) : (
        <div ref={setBox}>
          <svg viewBox={`0 0 ${W} ${H}`} width={W} height={H} className="block h-auto w-full overflow-visible" role="img"
            aria-label={`Average attendance ${range === "w" ? "per week" : "per month"}: ${points.map((p) => `${p.label} ${p.v == null ? "no class" : p.v + "%"}`).join(", ")}`}>
            <defs>
              <linearGradient id="att-fill" x1="0" x2="0" y1="0" y2="1">
                <stop offset="0" stopColor="var(--color-primary)" stopOpacity=".28" />
                <stop offset="1" stopColor="var(--color-primary)" stopOpacity="0" />
              </linearGradient>
            </defs>
            {line.length > 1 && <path d={`${path} L${lastPt.x},${H} L${line[0].x},${H} Z`} fill="url(#att-fill)" />}
            {line.length > 1 && <path d={path} fill="none" stroke="var(--color-foreground)" strokeWidth="2.2" strokeLinecap="round" />}
            {line.map((p, i) => <circle key={i} cx={p.x} cy={p.y} r="4.5" fill="var(--color-card)" stroke="var(--color-foreground)" strokeWidth="2" />)}
            <g transform={`translate(${Math.min(W - 26, Math.max(26, lastPt.x))},${lastPt.y - 20})`}>
              <rect x="-24" y="-13" width="48" height="24" rx="8" fill="var(--color-foreground)" />
              <text textAnchor="middle" y="4" fontSize="12.5" fontWeight="600" fill="var(--color-background)">{lastPt.v}%</text>
            </g>
          </svg>
          <div className="relative mt-1.5 h-4 text-xs text-muted-foreground" aria-hidden="true">
            {points.map((p, i) => (W >= 500 || range === "m" || i % 2 === 1) && (
              <span key={i} className={`absolute whitespace-nowrap ${i === 0 ? "" : i === points.length - 1 ? "-translate-x-full" : "-translate-x-1/2"}`}
                style={{ left: `${(x(i) / W) * 100}%` }}>{p.label}</span>
            ))}
          </div>
        </div>
      )}
    </section>
  );
}

/* ───────────────────────── Side column ───────────────────────── */

const TONES = {
  g: "bg-[#e3f6ef] text-[#0b8a63] dark:bg-emerald-400/15 dark:text-emerald-300",
  y: "bg-[#fdf3dd] text-[#b7791f] dark:bg-amber-400/15 dark:text-amber-300",
  r: "bg-[#fde8e8] text-[#d64545] dark:bg-red-400/15 dark:text-red-300",
};

function StatRow({ to, tone, icon, label, value }: { to: string; tone: keyof typeof TONES; icon: ReactNode; label: string; value: number }) {
  return (
    <Link to={to} className="flex items-center gap-3 rounded-[18px] bg-card px-3.5 py-3 transition-transform hover:translate-x-[3px]">
      <span className={`grid h-[42px] w-[42px] shrink-0 place-items-center rounded-[13px] ${TONES[tone]}`}>{icon}</span>
      <span className="min-w-0">
        <small className="block text-[12.5px] text-muted-foreground">{label}</small>
        <b className="text-xl font-semibold tabular-nums leading-tight">{value}</b>
      </span>
      <ChevronRight className="ml-auto h-[18px] w-[18px] text-muted-foreground" />
    </Link>
  );
}

function FaceTile({ r }: { r: AttendanceRecord }) {
  const photo = (r.customFields?.photoThumb || r.customFields?.photo) as string | undefined;
  const first = r.fullName.trim().split(/\s+/)[0] || r.fullName;
  return (
    <Link to="/admin/records" search={{ q: r.matricNumber || r.fullName }} title={r.fullName}
      className="relative flex aspect-[3/3.6] flex-col items-center justify-end overflow-hidden rounded-[14px] px-1 py-1.5 text-[11.5px] text-white"
      style={{ background: photo ? undefined : `linear-gradient(160deg, ${colourFor(r.fullName)}, #15161c)` }}>
      {photo ? <img src={photo} alt="" className="absolute inset-0 h-full w-full object-cover" />
        : <em className="absolute top-[28%] text-[22px] font-semibold not-italic">{first.charAt(0).toUpperCase()}</em>}
      <span className="relative max-w-full truncate rounded-lg bg-black/40 px-1.5">{first}</span>
    </Link>
  );
}

function CheckInCard({ live, now, count, outOf, code }: { live: AttendanceLink | null; now: number; count: number; outOf: number; code: string | null }) {
  if (!live) {
    return (
      <div className="rounded-[20px] bg-card p-3.5">
        <h2 className="text-[15px] font-semibold">No check-in running</h2>
        <p className="mb-3 mt-1 text-[13.5px] text-muted-foreground">Start one from the lecture hall, then put the class code on the projector.</p>
        <Link to="/admin/links" className="flex min-h-11 items-center justify-center gap-1.5 rounded-full bg-foreground text-sm font-semibold text-background active:scale-[.97]">
          <Plus className="h-4 w-4" /> Start check-in
        </Link>
      </div>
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
  return (
    <div className="run-border rounded-[20px] p-3.5">
      <div className="flex items-center justify-between gap-2">
        <h2 className="truncate text-[15px] font-semibold">{live.courseCode} check-in</h2>
        <span className="text-[13px] font-semibold text-primary">Open</span>
      </div>
      <div className="relative mx-auto mb-1 mt-1.5 h-[120px] w-[120px]">
        <svg viewBox="0 0 120 120" className="h-full w-full -rotate-90" aria-hidden="true">
          <circle cx="60" cy="60" r="50" fill="none" strokeWidth="10" className="stroke-secondary" />
          <circle cx="60" cy="60" r="50" fill="none" strokeWidth="10" strokeLinecap="round" stroke="var(--color-primary)"
            strokeDasharray={C} strokeDashoffset={C * (1 - (pct ?? 0) / 100)} className="transition-[stroke-dashoffset] duration-700" />
        </svg>
        <div className="absolute inset-0 grid place-content-center text-center">
          <b className="text-[28px] font-bold leading-none">{pct != null ? `${pct}%` : count}</b>
          <small className="text-xs text-muted-foreground">{pct != null ? `${count} here` : "here"}</small>
        </div>
      </div>
      <p className="text-center text-sm text-muted-foreground">Closes in <b className="font-semibold tabular-nums text-foreground">{left}</b></p>
      <p className="mb-3 text-center text-[13px] text-muted-foreground">
        Class code <b className="font-semibold tracking-[0.08em] text-foreground">{code ?? "····"}</b> ·{" "}
        <Link to="/admin/projector" search={{ link: live.id }} className="font-medium text-primary hover:underline">Projector</Link>
      </p>
      <div className="grid grid-cols-2 gap-2">
        <button type="button" onClick={extend} className="flex min-h-11 items-center justify-center gap-1.5 rounded-full bg-foreground text-sm font-semibold text-background active:scale-[.97]">
          <Plus className="h-4 w-4" /> 5 min
        </button>
        <button type="button" onClick={close} className="min-h-11 rounded-full bg-secondary text-sm font-semibold active:scale-[.97]">End</button>
      </div>
    </div>
  );
}
