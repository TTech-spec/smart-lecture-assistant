import { askConfirm } from "@/components/ConfirmHost";
import { createFileRoute, Link } from "@tanstack/react-router";
import { friendlyError } from "@/lib/friendly-error";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { QrCode as QrImage } from "@/components/QrCode";
import { Input } from "@/components/ui/input";
import { AlertTriangle, Ban, CheckCircle2, Clock, KeyRound, Loader2, MapPin, Monitor, ScanLine, Undo2, X, XCircle } from "lucide-react";
import { AnimatePresence } from "framer-motion";
import { HelpScanner } from "@/components/admin/HelpScanner";
import { NotifyStudents } from "@/components/admin/NotifyStudents";
import { useStore } from "@/hooks/use-store";
import {
  blockStudent, deleteRecordById, disableLink, fetchAttempts, fetchSessionBlocks, setLinkExpiry, unblockStudent,
  type AttendanceLink, type SessionBlock, type AttendanceRecord, type CheckInAttempt, isAnywhereLink,
} from "@/lib/attendance-store";
import { needsReview } from "@/components/admin/AdminSidebar";
import { ATTEMPT_LABEL, Avatar, PinBanners } from "@/components/admin/ui";
import { useClassCode, useLiveLink } from "@/routes/admin/index";
import { LeafletMap, type MapPoint } from "@/components/LeafletMap";

export const Route = createFileRoute("/admin/live")({
  head: () => ({ meta: [{ title: "Live session — Attendly" }] }),
  component: LivePage,
});

function buildAttendUrl(token: string) {
  if (typeof window === "undefined") return `/attend/${token}`;
  return `${window.location.origin}/attend/${token}`;
}

const pill = "inline-flex h-10 items-center gap-2 rounded-full bg-card px-4 text-[15px] font-semibold text-foreground transition-colors hover:bg-secondary";

function LivePage() {
  const { links, records } = useStore();
  const { live, now } = useLiveLink(links);
  const { code, secondsLeft } = useClassCode(live?.id ?? null);
  const [attempts, setAttempts] = useState<CheckInAttempt[]>([]);
  const blockRef = useRef<((matric: string) => void) | null>(null);
  const [scanOpen, setScanOpen] = useState(false);

  // Refresh blocked attempts every 10 s while live
  useEffect(() => {
    if (!live) return;
    let cancelled = false;
    const load = () => fetchAttempts({ linkId: live.id }).then((a) => { if (!cancelled) setAttempts(a); });
    load();
    const t = setInterval(load, 10_000);
    return () => { cancelled = true; clearInterval(t); };
  }, [live]);

  if (!live) {
    return (
      <main className="mx-auto flex max-w-[1140px] flex-col gap-6 px-4 py-6 sm:px-8 lg:py-7">
        <div>
          <p className="text-[13px] font-semibold uppercase tracking-[0.4px] text-muted-foreground">Live session</p>
          <h1 className="mt-1 text-[28px] font-bold tracking-[-0.6px] sm:text-[34px]">No check-in is running</h1>
        </div>
        <section className="flex flex-col items-center gap-3 rounded-[24px] bg-card px-6 py-14 text-center">
          <Clock className="h-11 w-11 text-[#8e8e93]" />
          <p className="max-w-sm text-[15px] text-muted-foreground">Start a check-in from the lecture hall to see students arrive here in real time.</p>
          <Link to="/admin/links" className="mt-2 inline-flex h-11 items-center rounded-full bg-[#1c1c1e] px-5 text-[15px] font-semibold text-white hover:bg-black dark:bg-white dark:text-[#1c1c1e] dark:hover:bg-white/90">Start check-in</Link>
        </section>
      </main>
    );
  }

  const mine = records.filter((r) => r.linkId === live.id);
  const flagged = mine.filter(needsReview).length;
  const start = new Date(live.createdAt);
  const end = new Date(live.expiresAt);
  const blockedByReason = attempts.reduce<Record<string, number>>((acc, a) => { acc[a.reason] = (acc[a.reason] ?? 0) + 1; return acc; }, {});
  const msLeft = Math.max(0, end.getTime() - now);
  const timeLeft = `${Math.floor(msLeft / 60000)}:${String(Math.floor((msLeft % 60000) / 1000)).padStart(2, "0")}`;
  const hhmm = (d: Date) => d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  const url = buildAttendUrl(live.token);
  const anywhere = isAnywhereLink(live);

  function extend(minutes: number) {
    setLinkExpiry(live!.id, new Date(Math.max(end.getTime(), Date.now()) + minutes * 60_000).toISOString());
    toast.success(`Check-in extended by ${minutes} minutes.`);
  }

  return (
    <main className="mx-auto flex max-w-[1140px] flex-col gap-5 px-4 py-6 sm:gap-6 sm:px-8 lg:py-7">
      <div className="flex flex-wrap items-end justify-between gap-3.5">
        <div className="min-w-0">
          <p className="break-words text-[13px] font-bold uppercase tracking-[0.5px] text-[#248a3d] dark:text-[#30d158]">Live · {live.courseCode} · {live.title}</p>
          <h1 className="mt-1 text-[28px] font-bold tracking-[-0.6px] sm:text-[34px]">Live session</h1>
          <p className="mt-0.5 text-[14px] text-muted-foreground">Started {hhmm(start)} · closes {hhmm(end)}</p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Link data-tour="open-projector" to="/admin/projector" search={{ link: live.id }} className={pill}><Monitor className="h-[17px] w-[17px]" />Projector</Link>
          <button type="button" data-tour="extend" className={pill} onClick={() => extend(5)}><Clock className="h-[17px] w-[17px]" />+5 min</button>
          <button type="button" data-tour="scan-student" className={pill} onClick={() => setScanOpen(true)}><ScanLine className="h-[17px] w-[17px]" />Scan student</button>
          <span className="contents [&>button]:h-10 [&>button]:rounded-full [&>button]:border-0 [&>button]:bg-card [&>button]:px-4 [&>button]:text-[15px] [&>button]:font-semibold [&>button]:shadow-none [&>button:hover]:bg-secondary">
            <NotifyStudents defaultTitle={`${live.courseCode} check-in is open`} defaultBody="Open Attendly and sign attendance now." />
          </span>
          <button type="button" data-tour="end-checkin" className="inline-flex h-10 items-center gap-2 rounded-full bg-[#1c1c1e] px-[18px] text-[15px] font-semibold text-white transition-colors hover:bg-black dark:bg-white dark:text-[#1c1c1e] dark:hover:bg-white/90"
            onClick={() => { askConfirm("End check-in now?", { okText: "End check-in" }).then((ok) => { if (ok) { disableLink(live.id); toast.success("Check-in ended."); } }); }}>
            <Ban className="h-[15px] w-[15px] text-[#ff6961] dark:text-[#d70015]" />End check-in
          </button>
        </div>
      </div>

      <PinBanners records={mine} attempts={attempts} />

      <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3 [&>*]:min-w-0">
        <section className="flex min-h-[220px] flex-col justify-between gap-5 rounded-[24px] bg-[var(--panel)] p-6 text-white">
          <p className="text-[15px] font-semibold text-white/75">Class code</p>
          <p className="text-[60px] font-bold leading-none tracking-[8px] tabular-nums sm:text-[76px] sm:tracking-[10px]">{code ?? "····"}</p>
          <div>
            <div className="h-1 rounded-sm bg-white/15"><div className="h-full rounded-sm bg-[#4ade80] transition-[width] duration-1000 ease-linear" style={{ width: `${(secondsLeft / 30) * 100}%` }} /></div>
            <p className="mt-2 text-[13px] text-white/75">A new code in {secondsLeft} s, so it can't be shared outside the hall</p>
          </div>
        </section>

        <section className="flex flex-col items-center justify-center gap-3.5 rounded-[24px] bg-card p-6">
          <div className="rounded-2xl bg-white p-2">
            <QrImage value={code ? `${url}#c=${code}` : url} size={170} alt={`QR code for ${live.title}`} className="h-[170px] w-[170px]" />
          </div>
          <p className="text-center text-[14px] text-muted-foreground">Students scan to open the check-in page</p>
        </section>

        <section className="grid grid-cols-2 gap-3 md:col-span-2 xl:col-span-1 xl:grid-cols-1">
          <Tile label="Checked in" value={mine.length} icon={<CheckCircle2 className="h-7 w-7 text-[#34c759]" />} />
          <Tile label="Time left" value={<span className="tabular-nums">{timeLeft}</span>} icon={<Clock className="h-7 w-7 text-[#8e8e93]" />} />
          <Tile label="To review" value={flagged} icon={<AlertTriangle className={`h-7 w-7 ${flagged ? "text-[#ff9500]" : "text-[#8e8e93]"}`} />}
            hint={flagged ? <Link to="/admin/review" className="font-semibold text-[var(--panel)] hover:underline dark:text-[#30d158]">Review now</Link> : "All clear"} />
          <Tile label="Turned away" value={attempts.length} icon={<XCircle className="h-7 w-7 text-[#ff3b30]" />}
            hint={Object.entries(blockedByReason).map(([k, v]) => `${v} ${(ATTEMPT_LABEL[k] ?? k).toLowerCase()}`).join(" · ") || "None"} />
        </section>
      </div>

      <div className="grid gap-4 lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)] lg:items-start">
        <section className="min-w-0">
          <div className="mb-2.5 flex items-baseline justify-between gap-3 px-1">
            <h2 className="text-[22px] font-bold tracking-[-0.3px]">Arriving now</h2>
            <Link to="/admin/records" className="text-[15px] font-semibold text-[var(--panel)] hover:underline dark:text-[#30d158]">See all</Link>
          </div>
          <Feed records={mine} attempts={attempts} onBlock={(m) => blockRef.current?.(m)} />
        </section>
        <section className="min-w-0">
          <h2 className="mb-2.5 px-1 text-[22px] font-bold tracking-[-0.3px]">Rules</h2>
          <div className="overflow-hidden rounded-[18px] bg-card">
            <RuleRow icon={<MapPin className="h-[18px] w-[18px]" />} label="Location" value={anywhere ? "Open from anywhere" : live.anchorRadius ? `Within ${live.anchorRadius} m` : "Not set"} />
            <RuleRow icon={<KeyRound className="h-[18px] w-[18px]" />} label="Class code" value={live.requireRoomCode ? "Required" : "Optional"} />
            <RuleRow icon={<Clock className="h-[18px] w-[18px]" />} label="Closes" value={hhmm(end)} last />
          </div>
        </section>
      </div>

      <section className="min-w-0">
        <div className="mb-2.5 flex flex-wrap items-baseline justify-between gap-x-3 px-1">
          <h2 className="text-[22px] font-bold tracking-[-0.3px]">Where students checked in from</h2>
        </div>
        <div className="flex min-h-[380px] flex-col rounded-[24px] bg-card p-3 sm:p-4">
          <CheckInMap link={live} records={mine} attempts={attempts} />
        </div>
      </section>

      <AnimatePresence>{scanOpen && <HelpScanner onClose={() => setScanOpen(false)} />}</AnimatePresence>

      <BlockPanel link={live} records={mine} allRecords={records} registerBlock={(fn) => { blockRef.current = fn; }} />
    </main>
  );
}

function Tile({ label, value, icon, hint }: { label: string; value: ReactNode; icon: ReactNode; hint?: ReactNode }) {
  return (
    <div className="flex min-w-0 items-center justify-between gap-3 rounded-[18px] bg-card px-[18px] py-3.5">
      <div className="min-w-0">
        <p className="text-[13px] font-semibold text-muted-foreground">{label}</p>
        <p className="text-[28px] font-bold leading-tight">{value}</p>
        {hint && <p className="truncate text-[12px] text-muted-foreground">{hint}</p>}
      </div>
      <span className="shrink-0">{icon}</span>
    </div>
  );
}

function RuleRow({ icon, label, value, last }: { icon: ReactNode; label: string; value: string; last?: boolean }) {
  return (
    <div className={`flex items-center gap-3 px-4 py-[13px] ${last ? "" : "border-b-[0.5px] border-border"}`}>
      <span className="text-[#8e8e93]">{icon}</span>
      <span className="flex-1 text-[15px]">{label}</span>
      <span className="text-right text-[15px] text-muted-foreground">{value}</span>
    </div>
  );
}

type FeedItem =
  | { kind: "ok"; at: string; r: AttendanceRecord }
  | { kind: "blocked"; at: string; a: CheckInAttempt };

function Feed({ records, attempts, onBlock }: { records: AttendanceRecord[]; attempts: CheckInAttempt[]; onBlock: (matric: string) => void }) {
  const items: FeedItem[] = useMemo(() => [
    ...records.map((r) => ({ kind: "ok" as const, at: r.submittedAt, r })),
    ...attempts.map((a) => ({ kind: "blocked" as const, at: a.at, a })),
  ].sort((x, y) => y.at.localeCompare(x.at)).slice(0, 12), [records, attempts]);

  if (items.length === 0) return <div className="rounded-[18px] bg-card px-4 py-12 text-center text-[15px] text-muted-foreground">Waiting for the first check-in…</div>;
  return (
    <div className="divide-y-[0.5px] divide-border overflow-hidden rounded-[18px] bg-card">
      {items.map((it) => {
        const time = new Date(it.at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
        if (it.kind === "ok") {
          const flagged = needsReview(it.r);
          return (
            <div key={`r${it.r.id}`} className="flex items-center gap-3 px-4 py-[11px]">
              <Avatar src={it.r.customFields?.photoThumb || it.r.customFields?.photo} name={it.r.fullName} size={38} />
              <div className="min-w-0 flex-grow">
                <p className="truncate text-[15px] font-medium">{it.r.fullName}</p>
                <p className="truncate text-[13px] text-muted-foreground">{it.r.matricNumber}{it.r.distanceMeters ? ` · ${it.r.distanceMeters} m` : ""}</p>
              </div>
              <span className="hidden text-[13px] tabular-nums text-[#8e8e93] sm:inline">{time}</span>
              <span className={`flex h-[26px] shrink-0 items-center rounded-full px-2.5 text-[13px] font-semibold ${flagged ? "bg-[#fff3e0] text-[#b25000] dark:bg-[#ff9f0a]/20 dark:text-[#ffb340]" : "bg-[#e8f8ec] text-[#1a7f37] dark:bg-[#30d158]/20 dark:text-[#30d158]"}`}>{flagged ? "Review" : "Checked in"}</span>
              <button type="button" onClick={() => onBlock(it.r.matricNumber)} title={`Block ${it.r.fullName}`} aria-label={`Block ${it.r.fullName}`}
                className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full text-[#8e8e93] hover:bg-[#ffecec] hover:text-[#d70015] dark:hover:bg-[#ff453a]/20 dark:hover:text-[#ff6961]"><Ban className="h-[18px] w-[18px]" /></button>
            </div>
          );
        }
        // Being asked for the room code is a step, not a block
        const asked = it.a.reason === "need_room_code";
        return (
          <div key={`a${it.a.id}`} className="flex items-center gap-3 px-4 py-[11px]">
            {asked
              ? <span className="flex h-[38px] w-[38px] shrink-0 items-center justify-center rounded-full bg-[#fff3e0] text-[13px] font-bold text-[#b25000] dark:bg-[#ff9f0a]/20 dark:text-[#ffb340]">?</span>
              : <span className="flex h-[38px] w-[38px] shrink-0 items-center justify-center rounded-full bg-[#ffecec] text-[#c4001b] dark:bg-[#ff453a]/20 dark:text-[#ff6961]"><X className="h-4 w-4" /></span>}
            <div className="min-w-0 flex-grow">
              <p className="truncate text-[15px] font-medium">{it.a.matric || "Unknown student"}</p>
              <p className="truncate text-[13px] text-muted-foreground">
                {ATTEMPT_LABEL[it.a.reason] ?? it.a.reason}
                {(it.a.reason === "out_of_range" || asked) && it.a.detail ? ` · ${it.a.detail} m away` : ""}
              </p>
            </div>
            <span className="hidden text-[13px] tabular-nums text-[#8e8e93] sm:inline">{time}</span>
            <span className={`flex h-[26px] shrink-0 items-center rounded-full px-2.5 text-[13px] font-semibold ${asked ? "bg-[#fff3e0] text-[#b25000] dark:bg-[#ff9f0a]/20 dark:text-[#ffb340]" : "bg-[#ffecec] text-[#c4001b] dark:bg-[#ff453a]/20 dark:text-[#ff6961]"}`}>{asked ? "Asked for code" : "Turned away"}</span>
          </div>
        );
      })}
    </div>
  );
}

/** Real street map (OpenStreetMap): your spot, the allowed circle, and every check-in / blocked attempt. */
function CheckInMap({ link, records, attempts }: { link: AttendanceLink; records: AttendanceRecord[]; attempts: CheckInAttempt[] }) {
  if (link.anchorLat == null || link.anchorLng == null) {
    return <p className="m-auto max-w-sm py-10 text-center text-[15px] text-muted-foreground">This check-in has no verified lecturer location, so there's nothing to map. New check-ins ask you to verify your location first.</p>;
  }
  const anywhere = isAnywhereLink(link);
  const points: MapPoint[] = [
    ...records.filter((r) => r.lat && r.lng).map((r) => ({
      id: `r${r.id}`, lat: r.lat, lng: r.lng,
      color: needsReview(r) ? "#f59e0b" : "#34c759",
      label: `${r.fullName}${r.distanceMeters && !anywhere ? ` · ${r.distanceMeters} m` : ""}`,
    })),
    ...attempts.filter((a) => a.lat != null && a.lng != null).map((a) => ({
      id: `a${a.id}`, lat: a.lat!, lng: a.lng!, color: a.reason === "need_room_code" ? "#f59e0b" : "#ef4444",
      label: `${a.matric ?? "Unknown"} · ${ATTEMPT_LABEL[a.reason] ?? a.reason}${(a.reason === "out_of_range" || a.reason === "need_room_code") && a.detail ? ` · ${a.detail} m` : ""}`,
    })),
  ];
  return (
    <div className="relative flex-grow overflow-hidden rounded-[16px]">
      <LeafletMap
        center={{ lat: link.anchorLat, lng: link.anchorLng }}
        hideCentre={anywhere}
        radius={anywhere ? undefined : link.anchorRadius ?? 100}
        zoom={anywhere ? 7 : undefined}
        points={points}
        className="h-full min-h-[340px] w-full"
      />
      <div className="absolute bottom-3 left-3 z-[1000] flex flex-wrap gap-3 rounded-full bg-white/90 px-3 py-1.5 text-xs text-[#1c1c1e] shadow-sm dark:bg-black/70 dark:text-white">
        {!anywhere && <Legend color="#121a2b" label="You" />}
        <Legend color="#34c759" label="Accepted" />
        <Legend color="#f59e0b" label="Flagged" />
        <Legend color="#ef4444" label="Blocked" />
      </div>
    </div>
  );
}

function Legend({ color, label }: { color: string; label: string }) {
  return <span className="flex items-center gap-1.5"><span className="h-2.5 w-2.5 rounded-full" style={{ background: color }} />{label}</span>;
}


/** Block a matric number from this session (and remove them if they already signed); unblock later. */
function BlockPanel({ link, records, allRecords, registerBlock }: {
  link: AttendanceLink; records: AttendanceRecord[]; allRecords: AttendanceRecord[];
  registerBlock: (fn: (matric: string) => void) => void;
}) {
  const [blocks, setBlocks] = useState<SessionBlock[]>([]);
  const [matric, setMatric] = useState("");
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);

  const load = useCallback(() => fetchSessionBlocks(link.id).then((b) => { setBlocks(b); setLoadError(null); }).catch((e: Error) => setLoadError(e.message)), [link.id]);
  useEffect(() => { load(); }, [load]);

  const nameFor = (m: string) => records.find((r) => r.matricNumber.toUpperCase() === m.toUpperCase())?.fullName;

  const block = useCallback(async (raw: string, why = "") => {
    const m = raw.trim().toUpperCase();
    if (m.length < 3) { toast.error("Type the student's matric number."); return; }
    setBusy(m);
    try {
      await blockStudent(link.id, m, why);
      // A student sent out of class shouldn't keep a check-in for this session
      const signed = allRecords.find((r) => r.linkId === link.id && r.matricNumber.toUpperCase() === m);
      if (signed) deleteRecordById(signed.id, allRecords);
      toast.success(signed ? `${signed.fullName} blocked and removed from this session.` : `${m} blocked for this session.`);
      setMatric(""); setReason("");
      await load();
    } catch (e) {
      toast.error(friendlyError(e, "Could not block the student."));
    } finally { setBusy(null); }
  }, [link.id, allRecords, load]);

  useEffect(() => { registerBlock((m) => { askConfirm(`Block ${m} from this session? Their check-in will be removed.`, { okText: "Block" }).then((ok) => { if (ok) block(m); }); }); }, [registerBlock, block]);

  async function unblock(m: string) {
    setBusy(m);
    try {
      await unblockStudent(link.id, m);
      toast.success(`${m} unblocked. They can sign this session again.`);
      await load();
    } catch (e) {
      toast.error(friendlyError(e, "Could not unblock the student."));
    } finally { setBusy(null); }
  }

  return (
    <section className="flex min-w-0 flex-col gap-3">
      <div className="flex items-baseline justify-between gap-3 px-1">
        <h2 className="text-[22px] font-bold tracking-[-0.3px]">Blocked students</h2>
        <span className="text-[15px] text-muted-foreground">{blocks.length} blocked</span>
      </div>
      <div className="flex flex-col gap-4 rounded-[24px] bg-card p-4 sm:p-5">
      <p className="text-[15px] text-muted-foreground">Sent someone out? Block their matric number and they can't sign this session from anywhere, even outside the door. Unblock any time.</p>
      <form data-tour="block-form" onSubmit={(e) => { e.preventDefault(); block(matric, reason); }} className="grid gap-2 sm:grid-cols-[1fr_1fr_auto]">
        <Input id="block-matric" list="block-matric-list" value={matric} onChange={(e) => setMatric(e.target.value)} placeholder="Matric number, e.g. CSC/2021/001" className="h-11 rounded-xl border-0 bg-secondary text-base shadow-none" autoComplete="off" />
        <datalist id="block-matric-list">{records.map((r) => <option key={r.id} value={r.matricNumber}>{r.fullName}</option>)}</datalist>
        <Input id="block-reason" value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Reason (optional)" className="h-11 rounded-xl border-0 bg-secondary text-base shadow-none" />
        <Button type="submit" disabled={!!busy} className="h-11 rounded-full bg-[#ff3b30] px-5 text-[15px] font-semibold text-white hover:bg-[#d70015]">
          {busy && busy === matric.trim().toUpperCase() ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Ban className="mr-2 h-4 w-4" />} Block
        </Button>
      </form>
      {loadError && <p className="text-sm text-[#b25000] dark:text-[#ffb340]">{loadError}</p>}
      {blocks.length > 0 && (
        <ul className="divide-y-[0.5px] divide-border overflow-hidden rounded-[14px] bg-secondary/60">
          {blocks.map((b) => (
            <li key={b.matric} className="flex items-center gap-3 px-3.5 py-2.5">
              <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-[#ffecec] text-[#c4001b] dark:bg-[#ff453a]/20 dark:text-[#ff6961]"><Ban className="h-4 w-4" /></span>
              <div className="min-w-0 flex-grow">
                <p className="truncate text-sm font-medium tabular-nums">{b.matric}{nameFor(b.matric) ? ` · ${nameFor(b.matric)}` : ""}</p>
                <p className="truncate text-xs text-muted-foreground">Blocked {new Date(b.createdAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}{b.reason ? ` · ${b.reason}` : ""}</p>
              </div>
              <Button variant="outline" size="sm" disabled={busy === b.matric} onClick={() => unblock(b.matric)} className="h-10 shrink-0 rounded-full border-0 bg-card px-4 font-semibold shadow-none hover:bg-card/80">
                {busy === b.matric ? <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" /> : <Undo2 className="mr-1.5 h-3.5 w-3.5" />} Unblock
              </Button>
            </li>
          ))}
        </ul>
      )}
      </div>
    </section>
  );
}
