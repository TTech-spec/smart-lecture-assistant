import { askConfirm } from "@/components/ConfirmHost";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useEffect, useMemo, useState } from "react";
import { ArrowLeft, Check, CheckCircle2, ChevronRight, KeyRound, MapPin, ScanFace, Smartphone } from "lucide-react";
import { AnimatePresence, motion } from "framer-motion";
import { toast } from "sonner";
import { useStore } from "@/hooks/use-store";
import { activeFlags, isAnywhereRecord, fetchStudents, fetchReviewQueue, reviewRecord, type AttendanceRecord, type StudentProfile } from "@/lib/attendance-store";
import { needsReview } from "@/components/admin/AdminSidebar";
import { useStudentPhoto } from "@/lib/student-photos";
import { useProfilePhoto } from "@/lib/profile-photos-admin";
import { Avatar, checkStatus } from "@/components/admin/ui";

export const Route = createFileRoute("/admin/review")({
  head: () => ({ meta: [{ title: "To review — Attendly" }] }),
  validateSearch: (s: Record<string, unknown>) => ({ id: typeof s.id === "string" ? s.id : undefined }),
  component: ReviewPage,
});

type Kind = "all" | "face" | "location" | "phone";
const KINDS: { k: Kind; label: string }[] = [
  { k: "all", label: "All" }, { k: "face", label: "Face" }, { k: "location", label: "Location" }, { k: "phone", label: "Phone" },
];
function kindsOf(r: AttendanceRecord): Kind[] {
  const f = activeFlags(r.customFields, r.linkId);
  const out: Kind[] = [];
  if (/face_mismatch|no_face_check|srv_face|face_is_other_student|same_face_maybe/.test(f)) out.push("face");
  if (/gps_|same_spot|on_pin|off_campus_net|loc_far|loc_code/.test(f)) out.push("location");
  if (/different_phone|borrowed_phone/.test(f)) out.push("phone");
  return out;
}

function ReviewPage() {
  const { records } = useStore();
  const { id } = Route.useSearch();
  const navigate = useNavigate();
  const [students, setStudents] = useState<StudentProfile[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [kind, setKind] = useState<Kind>("all");
  useEffect(() => { fetchStudents().then(setStudents).catch(() => setStudents([])); }, []);
  // Pull flagged check-ins from the database now and every 15 seconds
  useEffect(() => {
    let alive = true;
    const pull = () => fetchReviewQueue().then((r) => {
      if (!alive) return;
      setLoadError(r.ok ? null : r.message);
      setLoading(false);
    });
    pull();
    // Every 30 s, and only while this tab is on screen
    const t = setInterval(() => { if (document.visibilityState === "visible") pull(); }, 30_000);
    const onShow = () => { if (document.visibilityState === "visible") pull(); };
    document.addEventListener("visibilitychange", onShow);
    return () => { alive = false; clearInterval(t); document.removeEventListener("visibilitychange", onShow); };
  }, []);

  const queue = useMemo(
    () => records.filter(needsReview).sort((a, b) => b.submittedAt.localeCompare(a.submittedAt)),
    [records],
  );
  const shown = useMemo(() => kind === "all" ? queue : queue.filter((r) => kindsOf(r).includes(kind)), [queue, kind]);
  const current = shown.find((r) => r.id === id) ?? queue.find((r) => r.id === id) ?? shown[0] ?? null;
  const resets = students.filter((s) => s.status === "reset_requested");

  async function decide(r: AttendanceRecord, decision: "approved" | "rejected") {
    if (decision === "rejected" && !(await askConfirm(`Reject ${r.fullName}'s check-in? It will be removed and they'll be marked absent.`, { okText: "Reject" }))) return;
    reviewRecord(r, decision);
    toast.success(decision === "approved" ? "Approved." : "Rejected — check-in removed.");
    const next = shown.find((q) => q.id !== r.id) ?? queue.find((q) => q.id !== r.id);
    navigate({ to: "/admin/review", search: { id: next?.id } });
  }

  const oldest = queue.length ? queue[queue.length - 1] : null;

  return (
    <main className="mx-auto flex max-w-[1140px] flex-col gap-5 px-4 py-6 sm:gap-6 sm:px-8 lg:py-7">
      <div className="flex flex-wrap items-end justify-between gap-3.5">
        <div className="min-w-0">
          <p className="text-[13px] font-semibold uppercase tracking-[0.4px] text-muted-foreground">
            {queue.length ? `${queue.length} waiting${oldest ? ` · oldest ${timeAgo(oldest.submittedAt)}` : ""}` : "All caught up"}
          </p>
          <h1 className="mt-1 text-[28px] font-bold tracking-[-0.6px] sm:text-[34px]">To review</h1>
        </div>
        {queue.length > 0 && (
          <div role="group" aria-label="Show" className="flex max-w-full overflow-x-auto rounded-[10px] bg-[#e3e3e8] p-0.5 dark:bg-[#2c2c2e]">
            {KINDS.map(({ k, label }) => {
              const on = kind === k;
              const n = k === "all" ? queue.length : queue.filter((r) => kindsOf(r).includes(k)).length;
              return (
                <button key={k} type="button" aria-pressed={on} onClick={() => setKind(k)}
                  className={`h-10 shrink-0 rounded-lg px-3.5 text-[14px] font-semibold transition-colors sm:h-8 sm:px-4 ${on ? "bg-white text-[#1c1c1e] shadow-[0_1px_3px_rgba(0,0,0,0.12)] dark:bg-[#636366] dark:text-white" : "text-foreground"}`}>
                  {label}{n ? ` ${n}` : ""}
                </button>
              );
            })}
          </div>
        )}
      </div>

      {loadError && (
        <div className="rounded-[18px] bg-[#fff3e0] p-4 text-[15px] text-[#b25000] dark:bg-[#ff9f0a]/15 dark:text-[#ffb340]">
          Couldn't load check-ins to review from the database. Check your internet, then refresh. ({loadError})
        </div>
      )}
      {queue.length === 0 && resets.length === 0 && loading ? (
        <div className="rounded-[24px] bg-card py-16 text-center text-[15px] text-muted-foreground">Loading check-ins to review…</div>
      ) : queue.length === 0 && resets.length === 0 ? (
        <div className="flex flex-col items-center gap-2.5 rounded-[24px] bg-card px-6 py-16 text-center">
          <CheckCircle2 className="h-11 w-11 text-[#34c759]" />
          <p className="text-[22px] font-bold">All caught up</p>
          <p className="max-w-sm text-[15px] text-muted-foreground">Unverified check-ins, and ones where the face didn't match, a different phone was used or the location looks suspicious, appear here.</p>
        </div>
      ) : (
        <div className="grid grid-cols-[minmax(0,1fr)] gap-5 lg:grid-cols-[300px_minmax(0,1fr)] lg:items-start">
          <div className="flex min-w-0 flex-col gap-3">
            {shown.length > 0 ? (
              <div className="divide-y-[0.5px] divide-border overflow-hidden rounded-[20px] bg-card">
                {shown.map((r) => {
                  const active = current?.id === r.id;
                  return (
                    <Link
                      key={r.id}
                      to="/admin/review"
                      search={{ id: r.id }}
                      aria-current={active ? "true" : undefined}
                      className={`flex min-w-0 items-center gap-3 px-4 py-3 transition-colors ${active ? "bg-secondary" : "hover:bg-secondary/60"}`}
                    >
                      <Avatar src={r.customFields?.photoThumb || r.customFields?.photo} name={r.fullName} size={40} />
                      <div className="min-w-0 flex-grow">
                        <p className="truncate text-[15px] font-semibold">{r.fullName}</p>
                        <p className="truncate text-[13px] text-[#b25000] dark:text-[#ffb340]">{checkStatus(r.customFields, r.linkId).label} · {r.courseCode}</p>
                      </div>
                      <span className="shrink-0 whitespace-nowrap text-[13px] tabular-nums text-[#8e8e93]">{new Date(r.submittedAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}</span>
                    </Link>
                  );
                })}
              </div>
            ) : queue.length > 0 ? (
              <div className="flex flex-col items-center gap-2 rounded-[20px] bg-card px-4 py-10 text-center">
                <p className="text-[15px] font-semibold">Nothing in this group</p>
                <button type="button" onClick={() => setKind("all")} className="h-10 rounded-full bg-secondary px-4 text-[14px] font-semibold">Show all</button>
              </div>
            ) : null}
            {resets.length > 0 && (
              <Link to="/admin/students" className="flex items-center gap-3 rounded-[20px] bg-card px-4 py-3.5 hover:bg-secondary/60">
                <Smartphone className="h-5 w-5 shrink-0 text-[#ff9500]" />
                <span className="min-w-0 flex-1">
                  <strong className="block text-[15px]">{resets.length} reset request{resets.length > 1 ? "s" : ""}</strong>
                  <span className="block text-[13px] text-muted-foreground">Students who changed phones — handle them on the Students page.</span>
                </span>
                <ChevronRight className="h-4 w-4 shrink-0 text-[#c7c7cc]" />
              </Link>
            )}
          </div>

          {/* Laptop: details beside the list */}
          <div className="hidden min-w-0 lg:block">
            {current ? (
              <ReviewDetail
                r={current}
                registered={students.find((s) => s.matricNumber.toUpperCase() === current.matricNumber.toUpperCase()) ?? null}
                onDecide={(d) => decide(current, d)}
              />
            ) : (
              <div className="rounded-[24px] bg-card py-16 text-center text-[15px] text-muted-foreground">No check-ins waiting.</div>
            )}
          </div>
        </div>
      )}

      {/* Phone / tablet: tapping a student opens their details full screen */}
      <AnimatePresence>
        {id && current && current.id === id && (
          <motion.div key="sheet" className="fixed inset-0 z-50 flex flex-col bg-background lg:hidden"
            initial={{ y: "100%" }} animate={{ y: 0 }} exit={{ y: "100%" }} transition={{ type: "spring", stiffness: 320, damping: 34 }}
            role="dialog" aria-modal="true" aria-label={`Review ${current.fullName}`}>
            <div className="flex items-center gap-3 border-b border-border bg-card px-4 pb-3 pt-[max(12px,env(safe-area-inset-top))]">
              <button type="button" onClick={() => navigate({ to: "/admin/review", search: { id: undefined } })}
                className="flex h-10 w-10 items-center justify-center rounded-full hover:bg-secondary" aria-label="Back to the list">
                <ArrowLeft className="h-5 w-5" />
              </button>
              <div className="min-w-0 flex-1">
                <p className="truncate font-semibold">{current.fullName}</p>
                <p className="text-xs text-muted-foreground">{queue.findIndex((q) => q.id === current.id) + 1} of {queue.length} to review</p>
              </div>
            </div>
            <div className="flex-1 overflow-y-auto px-3 pt-3">
              <ReviewDetail
                r={current}
                registered={students.find((s) => s.matricNumber.toUpperCase() === current.matricNumber.toUpperCase()) ?? null}
                onDecide={(d) => decide(current, d)}
              />
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </main>
  );
}

function ReviewDetail({ r, registered, onDecide }: { r: AttendanceRecord; registered: StudentProfile | null; onDecide: (d: "approved" | "rejected") => void }) {
  const cf = r.customFields ?? {};
  const flags = activeFlags(cf, r.linkId);
  const anywhere = isAnywhereRecord(r.linkId);
  const faceDist = cf.faceDistance != null && cf.faceDistance !== "" ? Number(cf.faceDistance) : null;
  const matchPct = faceDist != null ? Math.max(0, Math.round((1 - faceDist / 1.2) * 100)) : null;
  // Our own face server's reading (written on the record after the check-in)
  const serverFace = typeof cf.serverFace === "string" ? cf.serverFace : null;
  const serverScore = cf.serverFaceScore != null ? Number(cf.serverFaceScore) : null;
  const SERVER_FACE: Record<string, string> = {
    match: `Matches${serverScore != null ? ` (score ${serverScore.toFixed(2)})` : ""}`,
    mismatch: `Doesn't match${serverScore != null ? ` (score ${serverScore.toFixed(2)})` : ""}`,
    enrolled: "First check-in: face saved",
    not_enrolled: "No server face yet",
    noface: "No face found in selfie",
    face_exists: "Looks like another student's face",
  };
  const LOC_REASONS: Record<string, string> = {
    gps_too_still: "GPS never moved while the camera was open (common with fake-GPS apps)",
    gps_round: "Coordinates look typed in (too few decimals)",
    same_spot: "Exactly the same coordinates as another student",
    on_pin: "Exactly on your pin (real phones land a few metres away)",
    off_campus_net: `Not on a campus internet address${cf.ip ? ` (network ${cf.ip})` : ""}`,
    gps_help: "You scanned this student in the hall because their GPS failed",
    loc_far: `Phone's location was ${r.distanceMeters ?? 0} m from your pin and the student used the room code. Check the selfie background.`,
    loc_code: `GPS put this phone ${r.distanceMeters ?? 0} m from your pin, so the student confirmed with the code on your screen.`,
  };
  // loc_far / loc_code are not signs of a faked location, so they get their own wording
  const locReasons = Object.keys(LOC_REASONS).filter((k) => !k.startsWith("loc_") && flags.includes(k)).map((k) => LOC_REASONS[k]);
  const locFar = flags.includes("loc_far");
  const locCode = flags.includes("loc_code");
  const locNote = locFar ? LOC_REASONS.loc_far : locCode ? LOC_REASONS.loc_code : null;
  const checks = [
    { label: "Class code", ok: Boolean(cf.roomCodeOk), value: cf.roomCodeOk ? "Correct" : "Not checked" },
    anywhere
      ? { label: "Location", ok: true, value: "Not checked (link open from anywhere)" }
      : { label: "Location", ok: Boolean(cf.serverChecked) && locReasons.length === 0 && !locFar, value: locReasons.length ? `Suspicious · ${r.distanceMeters ?? 0} m away` : locFar ? `Unconfirmed · ${r.distanceMeters ?? 0} m away` : locCode ? `Room code · ${r.distanceMeters ?? 0} m away` : r.distanceMeters ? `${r.distanceMeters} m away` : "No location" },
    { label: "Phone", ok: !flags.includes("different_phone") && !flags.includes("borrowed_phone"), value: flags.includes("borrowed_phone") ? `Friend's phone${cf.borrowedFromName ? ` (${String(cf.borrowedFromName)})` : ""}` : flags.includes("different_phone") ? "Different phone" : "Registered phone" },
    { label: "Face", ok: !flags.includes("face_mismatch") && !flags.includes("no_face_check"), value: flags.includes("no_face_check") ? "Not checked" : matchPct != null ? `${matchPct}% match` : "—" },
    ...(serverFace ? [{ label: "Face server", ok: serverFace === "match" || serverFace === "enrolled", value: SERVER_FACE[serverFace] ?? serverFace }] : []),
  ];
  const edits = (Array.isArray(cf.edits) ? cf.edits : []) as { at: string; from: Record<string, string>; to: Record<string, string> }[];
  const hint = flags.includes("borrowed_phone")
    ? `Checked in on ${cf.borrowedFromName ? `${String(cf.borrowedFromName)}'s` : "a friend's"} phone (their own phone wasn't working). The face matched on both face checks. Look at the selfie: if it's this student in your lecture hall, approve it.`
    : locReasons.length
    ? `The location may be faked: ${locReasons.join("; ")}. Look at the selfie background: is it your lecture hall? If yes, approve; if it's a room or outdoors elsewhere, reject.`
    : locFar
    ? "Look at the selfie background: is it your lecture hall? If yes, approve; if it's a room or outdoors elsewhere, reject."
    : flags.includes("matric_changed")
    ? "The student changed the matric number on this check-in after submitting. Make sure the person in the selfie is the student with the new matric number — a swap to an absent friend's number would show here."
    : flags.includes("srv_face_other")
    ? "Our face server thinks this selfie looks like another registered student. Compare the two photos: approve only if it's clearly the same person."
    : flags.includes("srv_face_no") && !flags.includes("face_mismatch")
    ? "The phone said the face matched, but our face server said it doesn't. Compare the two photos: if it's clearly the same person, approve it."
    : flags.includes("face_mismatch") && !flags.includes("different_phone")
    ? "The class code, location and phone all check out. A low face match is usually bad lighting — if the two photos are clearly the same person, approve it."
    : flags.includes("different_phone")
      ? "This student used a phone other than the one they registered. Check the selfie, then approve if it's them."
      : "Compare the two photos and approve if it's the same person.";

  const registeredPhoto = useStudentPhoto(registered?.matricNumber);
  const profilePhoto = useProfilePhoto(r.matricNumber, registered?.utmeRegNo);
  const ICON: Record<string, typeof MapPin> = { "Class code": KeyRound, Location: MapPin, Phone: Smartphone, Face: ScanFace, "Face server": ScanFace };
  return (
    <article className="flex min-w-0 flex-col gap-5 rounded-[24px] bg-card p-4 sm:p-5">
      <div className="flex min-w-0 flex-wrap items-start gap-[22px]">
        <div className={`grid min-w-0 flex-[1_1_300px] gap-2.5 ${profilePhoto ? "grid-cols-3" : "grid-cols-2"}`}>
          {profilePhoto && <Photo src={profilePhoto} caption="Profile picture" empty="" />}
          <Photo src={registered?.photo ?? registeredPhoto ?? undefined} caption={registered?.createdAt ? `Registered · ${new Date(registered.createdAt).toLocaleDateString()}` : "Registered photo"} empty="No registered photo" />
          <Photo src={cf.photo} caption={`Check-in selfie${matchPct != null ? ` · ${matchPct}% match` : ""}`} empty="No selfie" />
        </div>

        <div className="flex min-w-0 flex-[1_1_300px] flex-col gap-3.5">
          <div className="min-w-0">
            <p className="text-[13px] font-semibold uppercase tracking-[0.4px] text-[#b25000] dark:text-[#ffb340]">{checkStatus(cf, r.linkId).label}</p>
            <h2 className="mt-0.5 break-words text-[22px] font-bold tracking-[-0.3px]">{r.fullName}</h2>
            <p className="break-words text-[15px] text-muted-foreground"><span className="tabular-nums">{r.matricNumber}</span> · {r.courseCode}</p>
            <p className="mt-0.5 text-[13px] text-muted-foreground">{new Date(r.submittedAt).toLocaleString()} · {r.level ? `${r.level} Level · ` : ""}{r.department}</p>
          </div>

          <div className="divide-y-[0.5px] divide-border overflow-hidden rounded-[14px] bg-background">
            {checks.map((c) => {
              const Icon = ICON[c.label] ?? Check;
              return (
                <div key={c.label} className="flex items-center gap-2.5 px-3.5 py-2.5">
                  <Icon className={`h-[17px] w-[17px] shrink-0 ${c.ok ? "text-[#34c759]" : "text-[#ff9500]"}`} />
                  <span className="shrink-0 text-[15px]">{c.label}</span>
                  <span className={`min-w-0 flex-1 break-words text-right text-[15px] font-semibold ${c.ok ? "text-foreground" : "text-[#b25000] dark:text-[#ffb340]"}`}>{c.value}</span>
                </div>
              );
            })}
          </div>
        </div>
      </div>

      {edits.length > 0 && (
        <div className="rounded-[14px] bg-background p-4">
          <p className="text-[13px] font-semibold text-muted-foreground">Changed by the student</p>
          <ul className="mt-2 space-y-1.5 text-[13px]">
            {edits.map((e, i) => (
              <li key={i} className="flex flex-wrap gap-x-2 [overflow-wrap:anywhere]">
                <span className="text-muted-foreground">{new Date(e.at).toLocaleString([], { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}</span>
                {(["fullName", "matricNumber", "department"] as const).filter((k) => e.from?.[k] !== e.to?.[k]).map((k) => (
                  <span key={k}><span className="line-through opacity-60">{e.from?.[k] || "—"}</span> → <strong>{e.to?.[k]}</strong></span>
                ))}
              </li>
            ))}
          </ul>
        </div>
      )}

      {locNote && <p className="text-[14px] leading-relaxed text-muted-foreground">{locNote}</p>}
      <p className="text-[14px] leading-relaxed text-muted-foreground">{hint}</p>

      <div className="sticky bottom-0 -mx-4 -mb-4 grid grid-cols-2 gap-2.5 rounded-b-[inherit] border-t border-border bg-card px-4 pb-[max(12px,env(safe-area-inset-bottom))] pt-3 sm:static sm:m-0 sm:flex sm:flex-row sm:flex-wrap sm:border-0 sm:p-0">
        <button type="button" data-tour="approve" onClick={() => onDecide("approved")}
          className="inline-flex h-11 items-center justify-center gap-2 rounded-full bg-[#1c1c1e] px-[22px] text-[15px] font-semibold text-white transition-colors hover:bg-black dark:bg-white dark:text-[#1c1c1e] dark:hover:bg-white/90">
          <Check className="h-[15px] w-[15px]" /> Approve
        </button>
        <button type="button" data-tour="reject" onClick={() => onDecide("rejected")}
          className="inline-flex h-11 items-center justify-center rounded-full bg-secondary px-[22px] text-[15px] font-semibold text-[#d70015] transition-colors hover:bg-[#ffecec] dark:text-[#ff6961] dark:hover:bg-[#ff453a]/20">
          Reject<span className="hidden sm:inline">&nbsp;· mark absent</span>
        </button>
      </div>
    </article>
  );
}

function Photo({ src, caption, empty }: { src?: string | null; caption: string; empty: string }) {
  return (
    <figure className="flex min-w-0 flex-col gap-1.5">
      <div className="flex aspect-[4/5] items-center justify-center overflow-hidden rounded-[16px] bg-secondary">
        {src ? <img src={src} alt={caption} className="h-full w-full object-cover" /> : <span className="px-2 text-center text-[13px] text-muted-foreground">{empty}</span>}
      </div>
      <figcaption className="text-center text-[12px] text-muted-foreground">{caption}</figcaption>
    </figure>
  );
}

function timeAgo(iso: string) {
  const m = Math.round((Date.now() - new Date(iso).getTime()) / 60000);
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  return h < 24 ? `${h} h ago` : `${Math.round(h / 24)} d ago`;
}
