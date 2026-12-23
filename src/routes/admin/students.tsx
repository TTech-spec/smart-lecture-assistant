import { askConfirm } from "@/components/ConfirmHost";
import { createFileRoute } from "@tanstack/react-router";
import { friendlyError } from "@/lib/friendly-error";
import { useEffect, useMemo, useRef, useState, type SyntheticEvent } from "react";
import { createPortal } from "react-dom";
import { Bell, Camera, ChevronDown, CheckCircle2, AlertTriangle, FileUp, IdCard, Images, ScanFace, ToggleLeft, ToggleRight, UserPlus, Loader2, Pencil, RefreshCw, Search, Trash2, Upload, Users, X } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  defaultSettings, deleteStudent, deleteStudents, fetchSettingsFromSupabase, fetchStudents, importStudents, loadSettings, matricErrorText, saveSettingsLocal, saveStudentPhoto, setMatricNumbers, fetchStudentsChangedSince, fetchStudentPhotoMap, saveStudentDescriptor, clearUploadedFace, clearFaces,
  type AdminSettings, type ImportStudent, type MatricProblem, type StudentProfile,
} from "@/lib/attendance-store";
import {
  FIELDS, PHOTO_PROBLEM, cleanId, driveFileId, checkSavedPhoto, parseCsv, photoToFace, readTable, type FieldKey, type PhotoIssue,
} from "@/lib/student-import";
import { fetchDrivePhoto } from "@/lib/drive-server";
import { setStudentPhoto, useStudentPhoto } from "@/lib/student-photos";
import { askForNewPhoto, auditProfilePhotos, hasProfilePhoto, useProfilePhoto, useProfilePhotoKeys } from "@/lib/profile-photos-admin";
import { PHOTO_ISSUE } from "@/lib/profile-photo-quality";
import { makeMatcher, personInFileName, readPicked, type Match, type PhotoEntry } from "@/lib/photo-zip";
import { supabase } from "@/lib/supabase";
import { getLiveSwitches, setLiveSwitch, type LiveSwitches } from "@/lib/live-switches";
import { remindProfiles } from "@/lib/push-server";
import { changeStudentUtme, editStudentDetails, fileJambNumbers, LEVELS } from "@/lib/profile-server";
import { NumberFixNote } from "@/components/admin/NumberFixNote";

export const Route = createFileRoute("/admin/students")({
  head: () => ({ meta: [{ title: "Students — Attendly" }] }),
  component: StudentsPage,
});

type Filter = "all" | "no_matric" | "by_student" | "no_face" | "mismatch" | "no_photo" | "reverify";

const NO_DEPT = "__none__";
/** "Computer  Science " and "computer science" are the same department. */
const deptKey = (d: string | null | undefined) => (d ?? "").trim().replace(/\s+/g, " ").toLowerCase();

function StudentsPage() {
  const [students, setStudents] = useState<StudentProfile[]>([]);
  const [loading, setLoading] = useState(true);
  const [q, setQ] = useState("");
  const [filter, setFilter] = useState<Filter>("all");
  const [dept, setDept] = useState("");      // "" = every department
  const [gender, setGender] = useState("");  // "" = everyone
  const [error, setError] = useState<string | null>(null);
  const [panel, setPanel] = useState<"import" | "matric" | "photos" | "faces" | null>(null);
  // Profile pictures (proven with a live scan): re-read with every refresh
  const [photoReload, setPhotoReload] = useState(0);
  const photoLists = useProfilePhotoKeys(photoReload);
  const photoKeys = photoLists?.keys ?? null;
  const [audit, setAudit] = useState<{ done: number; total: number } | null>(null);

  async function load() {
    setLoading(true);
    try {
      setStudents(await fetchStudents());
      setPhotoReload((n) => n + 1);
      setError(null);
    } catch (e) {
      const msg = friendlyError(e, "Could not load students.");
      setError(/does not exist|schema cache/i.test(msg) ? "Run students-migration.sql in Supabase to enable registration." : msg);
    } finally {
      setLoading(false);
    }
  }
  useEffect(() => { load(); }, []);
  // Stay live: faces and matric numbers students add show up without a reload
  // Only rows changed since the last look are downloaded (photos make the full list heavy)
  const latest = useRef(students);
  latest.current = students;
  useEffect(() => {
    const quiet = async () => {
      if (document.visibilityState !== "visible") return;
      const since = latest.current.reduce((m, s) => (s.updatedAt && s.updatedAt > m ? s.updatedAt : m), "");
      if (!since) return;
      try {
        const changed = await fetchStudentsChangedSince(since);
        if (!changed.length) return;
        const byKey = new Map(changed.map((c) => [c.matricNumber, c]));
        setStudents((now) => {
          const kept = now.map((s) => byKey.get(s.matricNumber) ?? s);
          const fresh = changed.filter((c) => !now.some((s) => s.matricNumber === c.matricNumber));
          return [...fresh, ...kept];
        });
      } catch { /* the next try will catch up */ }
    };
    const t = setInterval(quiet, 60_000);
    document.addEventListener("visibilitychange", quiet);
    return () => { clearInterval(t); document.removeEventListener("visibilitychange", quiet); };
  }, []);

  const noMatric = students.filter((s) => s.needsMatric);
  const byStudent = students.filter((s) => s.matricSource === "student");
  const noFace = students.filter((s) => !s.hasFace);
  // Check faces: no face yet, or a face read from a photo the lecturer uploaded
  const mismatch = students.filter((s) => s.faceSource === "mismatch");
  const noPhoto = photoKeys ? students.filter((s) => !hasProfilePhoto(photoKeys, s.matricNumber, s.utmeRegNo)) : [];
  const reverify = photoLists ? students.filter((s) => hasProfilePhoto(photoLists.flagged, s.matricNumber, s.utmeRegNo)) : [];
  const toCheck = students;

  // Students who still have something to do: no face (or a face that didn't match), no picture, or asked to retake it
  const toRemind = useMemo(() => {
    const m = new Map<string, { matric: string; utme: string | null; deviceId?: string; need: "face" | "photo" | "retake" }>();
    const add = (list: typeof students, need: "face" | "photo" | "retake") => list.forEach((s) => { if (!m.has(s.matricNumber)) m.set(s.matricNumber, { matric: s.matricNumber, utme: s.utmeRegNo || null, deviceId: s.deviceId || undefined, need }); });
    add(mismatch, "face"); add(noFace, "face"); add(reverify, "retake"); add(noPhoto, "photo");
    return [...m.values()];
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [students, photoKeys, photoLists]);
  const [reminding, setReminding] = useState<{ done: number; total: number } | null>(null);

  /** Send each of them a notice on their phone that opens their own profile check. */
  // Students who typed their JAMB number as a matric number when registering
  const jambAsMatric = students.filter((s) => !s.utmeRegNo && !s.needsMatric && /^\d{10,12}[A-Z]{2}$/.test(s.matricNumber.toUpperCase().replace(/\s+/g, "")));
  const [fixingJamb, setFixingJamb] = useState<{ done: number; total: number } | null>(null);
  async function fixJamb() {
    const all = jambAsMatric.map((s) => s.matricNumber);
    if (fixingJamb || !all.length) return;
    if (!(await askConfirm(`${all.length} ${all.length === 1 ? "student has" : "students have"} a JAMB number saved as their matric number. Save it as their JAMB number instead? They will show as "No matric number yet", and they or you can then add the real matric number. Their check-ins stay.`, { okText: all.length === 1 ? "Fix it" : `Fix all ${all.length}`, danger: false }))) return;
    const { data: sess } = (await supabase?.auth.getSession()) ?? { data: { session: null } };
    const token = sess.session?.access_token;
    if (!token) return toast.error("Sign in again to do this.");
    setFixingJamb({ done: 0, total: all.length });
    let fixed = 0;
    for (let i = 0; i < all.length; i += 50) {
      const r = await fileJambNumbers({ data: { accessToken: token, matrics: all.slice(i, i + 50) } }).catch(() => null);
      if (!r || !r.ok) { setFixingJamb(null); void load(); return toast.error(`Stopped after ${fixed} students. Check your internet and tap the button again to finish.`); }
      fixed += r.fixed;
      setFixingJamb({ done: Math.min(i + 50, all.length), total: all.length });
    }
    setFixingJamb(null);
    toast.success(`${fixed} ${fixed === 1 ? "student" : "students"} fixed. They now show as "No matric number yet".${fixed < all.length ? ` ${all.length - fixed} could not be changed.` : ""}`);
    void load();
  }

  async function remind() {
    if (reminding || !toRemind.length) return;
    if (!(await askConfirm(`Send a reminder to ${toRemind.length} ${toRemind.length === 1 ? "student" : "students"}? Each one gets a notice on their phone asking them to verify their face or fix their profile picture. Only students who turned on notifications will receive it.`, { okText: "Send reminders", danger: false }))) return;
    const { data: sess } = (await supabase?.auth.getSession()) ?? { data: { session: null } };
    const token = sess.session?.access_token;
    if (!token) return toast.error("Sign in again to send reminders.");
    setReminding({ done: 0, total: toRemind.length });
    let reached = 0, noPhone = 0;
    for (let i = 0; i < toRemind.length; i += 40) {
      const part = toRemind.slice(i, i + 40);
      const r = await remindProfiles({ data: { accessToken: token, origin: window.location.origin, students: part } }).catch(() => null);
      if (!r || !r.ok) { setReminding(null); return toast.error(r && r.reason === "not_configured" ? "Notifications aren't set up on the server yet (server key missing)." : `Stopped after ${reached} reminders. Check your internet and try again.`); }
      reached += r.reached; noPhone += r.noPhone;
      setReminding({ done: Math.min(i + 40, toRemind.length), total: toRemind.length });
    }
    setReminding(null);
    if (reached) toast.success(`Reminder sent to ${reached} ${reached === 1 ? "student" : "students"}.${noPhone ? ` ${noPhone} haven't turned on notifications, so they didn't get it.` : ""}`);
    else toast.info(`None of these ${toRemind.length} students has turned on notifications yet, so no reminder could be sent.`);
  }

  /** Look at every saved profile picture and ask for a new one where it isn't good enough. */
  async function checkPictures() {
    if (!photoKeys || audit) return;
    const withPhoto = students.filter((s) => hasProfilePhoto(photoKeys, s.matricNumber, s.utmeRegNo)).map((s) => ({ matric: s.matricNumber, utme: s.utmeRegNo || null }));
    if (!withPhoto.length) { toast.info("No student has added a profile picture yet. Students without one are already asked for it."); return; }
    setAudit({ done: 0, total: withPhoto.length });
    const r = await auditProfilePhotos(withPhoto, (done, total) => setAudit({ done, total })).catch(() => null);
    setAudit(null);
    setPhotoReload((n) => n + 1);
    if (!r) return toast.error("We couldn't finish checking the pictures. Check your internet and try again.");
    if (r.bad.length) { toast.success(`Checked ${r.checked} pictures. ${r.bad.length} ${r.bad.length === 1 ? "is" : "are"} not good enough: ${r.bad.length === 1 ? "that student is" : "those students are"} now asked to re-verify.`); setFilter("reverify"); }
    else toast.success(`Checked ${r.checked} pictures. All are good.`);
    if (r.unread) toast.info(`${r.unread} could not be opened and were left as they are.`);
  }
  // Departments as typed on the list, grouped ignoring case and extra spaces
  const departments = useMemo(() => {
    const m = new Map<string, { label: string; n: number }>();
    for (const st of students) {
      const k = deptKey(st.department);
      if (!k) continue;
      const e = m.get(k);
      if (e) e.n++; else m.set(k, { label: st.department.trim().replace(/\s+/g, " "), n: 1 });
    }
    return [...m.entries()].map(([key, v]) => ({ key, ...v })).sort((a, b) => a.label.localeCompare(b.label));
  }, [students]);
  const noDept = students.filter((st) => !deptKey(st.department)).length;
  const genderCount = (g: string) => students.filter((st) => (st.gender || "") === g).length;
  // A department that's gone after a refresh or removal shouldn't leave the list stuck on "No matches"
  useEffect(() => {
    if (dept && dept !== NO_DEPT && !departments.some((d) => d.key === dept)) setDept("");
  }, [departments, dept]);

  const filtered = useMemo(() => {
    const s = q.trim().toLowerCase();
    const base = filter === "no_matric" ? noMatric : filter === "by_student" ? byStudent : filter === "no_face" ? noFace : filter === "mismatch" ? mismatch : filter === "no_photo" ? noPhoto : filter === "reverify" ? reverify : students;
    return base.filter((st) =>
      (!dept || (dept === NO_DEPT ? !deptKey(st.department) : deptKey(st.department) === dept))
      && (!gender || (st.gender || "") === gender)
      && (!s || st.fullName.toLowerCase().includes(s) || st.matricNumber.toLowerCase().includes(s)
        || (st.utmeRegNo ?? "").toLowerCase().includes(s) || st.department.toLowerCase().includes(s)));
  }, [students, q, filter, noMatric, byStudent, noFace, mismatch, noPhoto, dept, gender]);
  const narrowed = Boolean(dept || gender);
  const resets = students.filter((s) => s.status === "reset_requested");

  // With a search, filter or tab on, Clear removes only the students shown
  const scoped = Boolean(q.trim() || dept || gender || filter !== "all");
  const toClear = scoped ? filtered : students;
  const [clearing, setClearing] = useState(false);
  async function clearList() {
    const n = toClear.length;
    if (!n) return;
    const what = scoped ? `the ${n} student${n === 1 ? "" : "s"} shown` : `all ${n} student${n === 1 ? "" : "s"} on your list`;
    const ok = await askConfirm(
      `Remove ${what}? Their attendance records are kept, but their details, photos and faces are deleted. This can't be undone; you can upload the list again.`,
      { okText: `Remove ${n} student${n === 1 ? "" : "s"}` },
    );
    if (!ok) return;
    setClearing(true);
    try {
      const gone = new Set(toClear.map((s) => s.matricNumber));
      await deleteStudents([...gone]);
      setStudents((all) => all.filter((s) => !gone.has(s.matricNumber)));
      toast.success(`${n} student${n === 1 ? "" : "s"} removed.`);
    } catch (e) {
      toast.error(friendlyError(e, "Couldn't clear the list."));
      load();
    } finally {
      setClearing(false);
    }
  }

  async function reset(st: StudentProfile) {
    const imported = st.source === "imported";
    const ok = await askConfirm(imported
      ? `Remove ${st.fullName} from your list? Their attendance records are kept.`
      : `Remove ${st.fullName}'s registration (${st.matricNumber})? They will register again with a new face scan.`, { okText: "Remove" });
    if (!ok) return;
    try {
      await deleteStudent(st.matricNumber);
      setStudents((all) => all.filter((x) => x.matricNumber !== st.matricNumber));
      toast.success(imported ? "Student removed." : "Registration removed. The student can register again.");
    } catch (e) {
      toast.error(friendlyError(e, "Could not remove."));
    }
  }

  const tabs = ([["all", "All", students.length], ["no_matric", "No matric yet", noMatric.length], ["by_student", "Added by student", byStudent.length], ["no_face", "No face yet", noFace.length], ...(mismatch.length ? [["mismatch", "Face didn't match", mismatch.length]] : []), ...(photoKeys ? [["no_photo", "No profile picture", noPhoto.length]] : []), ...(reverify.length ? [["reverify", "Asked to re-verify", reverify.length]] : [])] as [Filter, string, number][]);
  const rowProps = (st: StudentProfile) => ({ st, onReset: reset, onChanged: load, asked: !!photoLists && hasProfilePhoto(photoLists.flagged, st.matricNumber, st.utmeRegNo), hasPic: !!photoKeys && hasProfilePhoto(photoKeys, st.matricNumber, st.utmeRegNo), onPhotoAsked: () => setPhotoReload((n) => n + 1) });
  const pill = "inline-flex h-10 items-center gap-2 rounded-full px-4 text-[15px] font-semibold transition-colors disabled:pointer-events-none disabled:opacity-50";
  const smallPill = "inline-flex h-10 shrink-0 items-center gap-1.5 rounded-full bg-secondary px-4 text-sm font-semibold text-foreground transition-colors hover:bg-muted disabled:pointer-events-none disabled:opacity-60";
  const hasTodo = (photoKeys && students.length > 0) || toRemind.length > 0 || jambAsMatric.length > 0;

  return (
    <main className="mx-auto flex max-w-[1180px] flex-col gap-5 px-4 pb-10 pt-4 sm:px-6 lg:px-8 lg:pt-[18px]">
      <div className="mt-3 flex flex-wrap items-end justify-between gap-4">
        <div className="min-w-0">
          <p className="text-[13px] font-semibold uppercase tracking-[0.02em] text-muted-foreground">Your class list</p>
          <h1 className="mt-0.5 text-[34px] font-bold leading-tight tracking-[-0.025em]">Students</h1>
        </div>
        <div className="grid w-full grid-cols-2 gap-2 sm:flex sm:w-auto sm:flex-wrap sm:justify-end">
          <button type="button" className={`${pill} justify-center bg-card text-foreground hover:bg-secondary`} onClick={() => setPanel("photos")} data-tour="students-photos"><Images className="h-[17px] w-[17px]" /> Upload photos</button>
          <button type="button" className={`${pill} justify-center bg-card text-foreground hover:bg-secondary`} onClick={() => setPanel("matric")}><FileUp className="h-[17px] w-[17px]" /> Matric numbers</button>
          <button type="button" className={`${pill} justify-center bg-card text-foreground hover:bg-secondary`} onClick={() => setPanel("faces")} disabled={toCheck.length === 0} data-tour="students-check-faces"><ScanFace className="h-[17px] w-[17px]" /> Check faces</button>
          <button type="button" className={`${pill} order-first col-span-2 justify-center whitespace-nowrap bg-foreground text-background hover:opacity-90 sm:order-none`} onClick={() => setPanel("import")}><Upload className="h-[17px] w-[17px]" /> Upload student list</button>
        </div>
      </div>

      {students.length > 0 && (
        <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
          <Tile label="On your list" n={students.length} />
          <Tile label="Have a matric number" n={students.length - noMatric.length} />
          <Tile label="Face saved" n={students.length - noFace.length} />
          {photoKeys ? <Tile label="Profile picture" n={students.length - noPhoto.length} /> : <Tile label="Need to verify" n={toRemind.length} alert={toRemind.length > 0} />}
        </div>
      )}

      {hasTodo && (
        <section aria-label="To do" className="overflow-hidden rounded-[20px] bg-card">
          {photoKeys && students.length > 0 && (
            <TodoRow icon={Camera} tone="plain"
              title={<>Profile pictures: {students.length - noPhoto.length} of {students.length}</>}
              text={<>Each one proven with a live face scan.{reverify.length > 0 && <> <strong className="text-[#b25000] dark:text-[#ffb340]">{reverify.length} asked to re-verify.</strong></>}</>}>
              <button type="button" className={smallPill} onClick={checkPictures} disabled={!!audit}>
                {audit ? <><Loader2 className="h-3.5 w-3.5 animate-spin" /> Checking {audit.done} of {audit.total}…</> : <><ScanFace className="h-3.5 w-3.5" /> Check profile pictures</>}
              </button>
            </TodoRow>
          )}
          {toRemind.length > 0 && (
            <TodoRow icon={Bell} tone="warn" testId="remind-row"
              title={<>{toRemind.length} {toRemind.length === 1 ? "student needs" : "students need"} to verify their face or fix their picture.</>}
              text="They get a notice on their phone if they turned on notifications.">
              <button type="button" className={smallPill} onClick={remind} disabled={!!reminding}>
                {reminding ? <><Loader2 className="h-3.5 w-3.5 animate-spin" /> Sending {reminding.done} of {reminding.total}…</> : "Send them a reminder"}
              </button>
            </TodoRow>
          )}
          {jambAsMatric.length > 0 && (
            <TodoRow icon={IdCard} tone="warn" testId="jamb-row"
              title={<>{jambAsMatric.length} {jambAsMatric.length === 1 ? "student has" : "students have"} a JAMB number saved as their matric number.</>}
              text="Fixing it keeps their check-ins.">
              <button type="button" className={smallPill} onClick={fixJamb} disabled={!!fixingJamb}>
                {fixingJamb ? <><Loader2 className="h-3.5 w-3.5 animate-spin" /> Fixing {fixingJamb.done} of {fixingJamb.total}…</> : jambAsMatric.length === 1 ? "Fix it" : "Fix all"}
              </button>
            </TodoRow>
          )}
        </section>
      )}

      <section aria-label="Student settings" className="overflow-hidden rounded-[20px] bg-card">
        <SettingSwitch setting="registrationEnabled" />
        <SettingSwitch setting="profilePhotoRequired" />
      </section>

      <div className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center gap-2.5">
          <label className="flex h-10 min-w-0 flex-[1_1_260px] items-center gap-2 rounded-[12px] bg-[#e3e3e8] px-3.5 text-muted-foreground dark:bg-[#1c1c1e]">
            <Search className="h-4 w-4 shrink-0" />
            <span className="sr-only">Search students</span>
            <input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search name, UTME or matric"
              className="h-full min-w-0 flex-1 border-0 bg-transparent text-[15px] text-foreground outline-none placeholder:text-muted-foreground" />
          </label>
          <label className="relative min-w-0 flex-[1_1_150px] sm:flex-none">
            <span className="sr-only">Department</span>
            <select value={dept} onChange={(e) => setDept(e.target.value)}
              className={`h-10 w-full appearance-none truncate rounded-full bg-card pl-4 pr-9 text-sm sm:w-56 ${dept ? "font-semibold ring-2 ring-foreground" : ""}`}>
              <option value="">All depts</option>
              {departments.map((d) => <option key={d.key} value={d.key}>{d.label} ({d.n})</option>)}
              {noDept > 0 && <option value={NO_DEPT}>No department ({noDept})</option>}
            </select>
            <ChevronDown className="pointer-events-none absolute right-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
          </label>
          <label className="relative min-w-0 flex-[1_1_120px] sm:flex-none">
            <span className="sr-only">Gender</span>
            <select value={gender} onChange={(e) => setGender(e.target.value)}
              className={`h-10 w-full appearance-none rounded-full bg-card pl-4 pr-9 text-sm sm:w-40 ${gender ? "font-semibold ring-2 ring-foreground" : ""}`}>
              <option value="">All genders</option>
              <option value="male">Male ({genderCount("male")})</option>
              <option value="female">Female ({genderCount("female")})</option>
              {genderCount("other") > 0 && <option value="other">Other ({genderCount("other")})</option>}
            </select>
            <ChevronDown className="pointer-events-none absolute right-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
          </label>
          <button type="button" onClick={load} disabled={loading} aria-label="Refresh"
            className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-card text-foreground hover:bg-secondary disabled:opacity-60">
            <RefreshCw className={`h-4 w-4 ${loading ? "animate-spin" : ""}`} />
          </button>
        </div>
        <div className="-mx-4 overflow-x-auto px-4 sm:mx-0 sm:px-0">
          <div role="group" aria-label="Show" className="inline-flex gap-0.5 rounded-[10px] bg-[#e3e3e8] p-0.5 dark:bg-[#1c1c1e]">
            {tabs.map(([k, label, n]) => (
              <button key={k} type="button" onClick={() => setFilter(k)} aria-pressed={filter === k}
                className={`h-9 shrink-0 whitespace-nowrap rounded-[8px] px-3.5 text-sm font-semibold transition-colors ${filter === k ? "bg-card shadow-[0_1px_3px_rgba(0,0,0,0.12)] dark:bg-[#636366]" : "text-foreground/80 hover:text-foreground"}`}>
                {label} <span className="font-normal tabular-nums opacity-60">{n}</span>
              </button>
            ))}
          </div>
        </div>
        {(narrowed || students.length > 0) && (
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-1">
              {narrowed && (
                <>
                  <span className="text-sm text-muted-foreground">
                    {filtered.filter((s) => s.status !== "reset_requested").length} of {students.length} shown
                  </span>
                  <button type="button" onClick={() => { setDept(""); setGender(""); }}
                    className="inline-flex h-10 items-center gap-1 rounded-full px-3 text-sm font-semibold text-foreground hover:bg-card">
                    <X className="h-3.5 w-3.5" /> Clear filters
                  </button>
                </>
              )}
            </div>
            <button type="button" onClick={clearList} disabled={clearing || toClear.length === 0} data-tour="students-clear"
              className="inline-flex h-10 items-center gap-1.5 rounded-full px-3.5 text-sm font-semibold text-[#d70015] hover:bg-[#ff3b30]/10 disabled:pointer-events-none disabled:opacity-50 dark:text-[#ff6961]">
              {clearing ? <Loader2 className="h-4 w-4 animate-spin" /> : <Trash2 className="h-4 w-4" />}
              {scoped ? `Clear ${toClear.length} shown` : "Clear list"}
            </button>
          </div>
        )}
      </div>

      {resets.length > 0 && (
        <section>
          <p className="mb-2 px-1 text-[13px] font-semibold uppercase tracking-[0.02em] text-[#b25000] dark:text-[#ffb340]">Reset requested ({resets.length})</p>
          <StudentList>
            {resets.map((st) => <Row key={st.matricNumber} {...rowProps(st)} label="Approve reset" />)}
          </StudentList>
        </section>
      )}

      <section>
        {error ? (
          <p className="rounded-[20px] bg-amber-50 p-4 text-sm text-amber-800 dark:bg-amber-900/20 dark:text-amber-300">{error}</p>
        ) : loading && students.length === 0 ? (
          <div className="flex items-center justify-center rounded-[20px] bg-card py-16 text-muted-foreground"><Loader2 className="mr-2 h-5 w-5 animate-spin" /> Loading…</div>
        ) : filtered.length === 0 ? (
          <div className="flex flex-col items-center gap-2 rounded-[20px] bg-card px-6 py-16 text-center text-muted-foreground">
            <span className="mb-1 flex h-14 w-14 items-center justify-center rounded-full bg-secondary"><Users className="h-7 w-7 text-foreground/60" /></span>
            <p className="text-[17px] font-semibold text-foreground">{students.length === 0 ? "No students yet" : "No matches"}</p>
            {students.length === 0 && <p className="max-w-md text-sm">Upload the list you collected (Google Form → Sheet → Download as CSV), or share <code className="rounded bg-secondary px-1">/register</code> with your class.</p>}
            {students.length === 0 && (
              <button type="button" className={`${pill} mt-3 bg-foreground text-background hover:opacity-90`} onClick={() => setPanel("import")}><Upload className="h-[17px] w-[17px]" /> Upload student list</button>
            )}
          </div>
        ) : (
          <StudentList>
            {filtered.filter((s) => s.status !== "reset_requested").map((st) => <Row key={st.matricNumber} {...rowProps(st)} label="Remove" />)}
          </StudentList>
        )}
      </section>

      {panel === "import" && <ImportPanel onClose={() => setPanel(null)} onDone={load} onPhotos={() => setPanel("photos")} />}
      {panel === "photos" && <PhotosPanel students={students} onClose={() => setPanel(null)} onDone={load} />}
      {panel === "faces" && <FaceCheckPanel students={toCheck} onClose={() => setPanel(null)} onDone={load} onShowNeedy={() => { setPanel(null); setFilter("no_face"); }} />}
      {panel === "matric" && <MatricPanel onClose={() => setPanel(null)} onDone={load} />}
    </main>
  );
}

function Tile({ label, n, alert }: { label: string; n: number; alert?: boolean }) {
  return (
    <div className="rounded-[18px] bg-card px-[18px] py-3.5">
      <p className={`text-[13px] font-semibold ${alert ? "text-[#d70015] dark:text-[#ff6961]" : "text-muted-foreground"}`}>{label}</p>
      <p className="mt-1.5 text-[28px] font-bold leading-none tabular-nums">{n}</p>
    </div>
  );
}

function TodoRow({ icon: Icon, tone, title, text, testId, children }: { icon: typeof Camera; tone: "plain" | "warn"; title: React.ReactNode; text: React.ReactNode; testId?: string; children: React.ReactNode }) {
  return (
    <div data-testid={testId} className="flex flex-wrap items-center gap-3 px-4 py-3 [&+&]:border-t [&+&]:border-border sm:flex-nowrap">
      <span className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-[10px] ${tone === "warn" ? "bg-[#ff9500] text-white" : "bg-[#1c1c1e] text-white dark:bg-[#3a3a3c]"}`}><Icon className="h-[18px] w-[18px]" /></span>
      <div className="min-w-0 flex-1 text-sm">
        <p className="font-semibold text-foreground">{title}</p>
        <p className="text-[13px] text-muted-foreground">{text}</p>
      </div>
      <div className="w-full pl-12 sm:w-auto sm:pl-0">{children}</div>
    </div>
  );
}

/** The student table: column names on wide screens, stacked rows on phones. */
function StudentList({ children }: { children: React.ReactNode }) {
  return (
    <div className="overflow-hidden rounded-[20px] bg-card">
      <div aria-hidden className={`hidden border-b border-border px-4 pb-2.5 pt-3.5 text-[12px] font-semibold uppercase tracking-[0.03em] text-muted-foreground md:grid ${ROW_COLS}`}>
        <span>Student</span><span>Department</span><span>Face</span><span>Matric</span><span />
      </div>
      <div className="divide-y divide-border">{children}</div>
    </div>
  );
}
const ROW_COLS = "md:grid-cols-[minmax(0,2.3fr)_minmax(0,1.6fr)_minmax(0,0.9fr)_minmax(0,1.3fr)_88px] md:gap-4 md:items-center";

type SwitchKey = "profileCheckEnabled" | "registrationEnabled" | "profilePhotoRequired";
/** Missing setting: Check my profile starts off; registration and the profile picture start on. */
const readSwitch = (s: Partial<AdminSettings> | null | undefined, key: SwitchKey) =>
  key === "profileCheckEnabled" ? s?.profileCheckEnabled === true : s?.[key] !== false;

const fromServer = (sw: LiveSwitches, key: SwitchKey) =>
  key === "profileCheckEnabled" ? sw.profile : key === "registrationEnabled" ? sw.register : sw.photoRequired;

const SWITCH_TEXT: Record<SwitchKey, { title: string; on: string; off: string; toastOn: string; toastOff: string; icon: typeof IdCard; tour: string }> = {
  profileCheckEnabled: {
    title: "Check my profile", icon: IdCard, tour: "students-profile-check-toggle",
    on: "Active: students can check their name and department on the home page, and add a missing matric number or face.",
    off: "Inactive: the button is hidden from the home page.",
    toastOn: "Check my profile is active. Students now see the button on the home page.",
    toastOff: "Check my profile is inactive. The button is hidden from the home page.",
  },
  registrationEnabled: {
    title: "Registration", icon: UserPlus, tour: "students-registration-toggle",
    on: "Active: new students can register in the app and scan their face.",
    off: "Inactive: the Register buttons are hidden, and anyone who opens the register link is told registration is closed. Students already registered can still check in.",
    toastOn: "Registration is active. New students can register.",
    toastOff: "Registration is inactive. New students can't register until you turn it back on.",
  },
  profilePhotoRequired: {
    title: "Profile picture required", icon: Camera, tour: "students-photo-required-toggle",
    on: "Active: new students must add a profile picture, proven with a live face scan, to finish registering. If the photo checker can't be reached, they finish now and are asked again later.",
    off: "Inactive: students can skip the profile picture. Use this if the face server is down.",
    toastOn: "Profile picture is required again for new students.",
    toastOff: "Profile picture is now optional. Students can skip it.",
  },
};

/**
 * Active / Inactive switch for one student-facing setting. Read live from the
 * database (same setting as Tests & settings) and saved back there.
 */
function SettingSwitch({ setting }: { setting: SwitchKey }) {
  const [on, setOn] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);
  const t = SWITCH_TEXT[setting];

  useEffect(() => {
    let alive = true;
    const read = async () => {
      // What is really in the database (read by the server), not this device's copy
      const sw = await getLiveSwitches().catch(() => null);
      if (sw?.ok) { if (alive) setOn(fromServer(sw, setting)); return; }
      const remote = await fetchSettingsFromSupabase();
      if (alive) setOn(readSwitch(remote ?? loadSettings(), setting));
    };
    read();
    const again = () => { if (document.visibilityState === "visible") read(); };
    // A change made on this device is already the newest value;
    // re-reading the database at that moment could return the old one before the save lands
    const local = () => { if (alive) setOn(readSwitch(loadSettings(), setting)); };
    window.addEventListener("att:settings", local);
    document.addEventListener("visibilitychange", again);
    return () => { alive = false; window.removeEventListener("att:settings", local); document.removeEventListener("visibilitychange", again); };
  }, [setting]);

  async function flip() {
    if (on === null || busy) return;
    const next = !on;
    if (setting === "registrationEnabled" && !next && !(await askConfirm("Close registration? New students won't be able to register until you turn it back on. Students already registered can still check in.", { okText: "Close registration" }))) return;
    setBusy(true);
    try {
      // The server saves it and reads it back, so "Active" here means students really get it
      const { data: auth } = (await supabase?.auth.getSession()) ?? { data: { session: null } };
      const token = auth.session?.access_token;
      if (!token) { toast.error("Your sign-in has expired. Sign in again, then change it."); return; }
      const saved = await setLiveSwitch({ data: { accessToken: token, setting, value: next } });
      if (!saved.ok) { toast.error(saved.reason === "not_lecturer" ? "Your sign-in has expired. Sign in again, then change it." : "Couldn't save it to the database. Try again."); return; }
      const now = fromServer(saved, setting);
      // Only this one switch changes, and only on the server: nothing else can be overwritten
      saveSettingsLocal({ ...defaultSettings, ...loadSettings(), [setting]: now });
      setOn(now);
      if (now !== next) { toast.error("The database didn't keep the change. Try again."); return; }
      toast.success(next ? t.toastOn : t.toastOff);
    } catch (e) {
      toast.error(friendlyError(e, "Couldn't change it. Try again."));
    } finally {
      setBusy(false);
    }
  }

  const Icon = t.icon;
  return (
    <div className="flex items-center gap-3 px-4 py-3 [&+&]:border-t [&+&]:border-border">
      <span className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-[10px] text-white ${on ? "bg-[#34c759]" : "bg-[#8e8e93] dark:bg-[#3a3a3c]"}`}><Icon className="h-[18px] w-[18px]" /></span>
      <div className="min-w-0 flex-1">
        <p className="text-[15px] font-semibold">{t.title}</p>
        <p className="text-[13px] text-muted-foreground">{on === null ? "Checking…" : on ? t.on : t.off}</p>
      </div>
      <button type="button" onClick={flip} disabled={on === null || busy} aria-pressed={Boolean(on)} data-tour={t.tour}
        className={`inline-flex h-10 shrink-0 items-center gap-1.5 rounded-full px-3.5 text-sm font-semibold transition disabled:opacity-60 ${on ? "bg-[#34c759]/15 text-[#248a3d] dark:bg-[#30d158]/20 dark:text-[#30d158]" : "bg-[#ff3b30]/10 text-[#d70015] dark:bg-[#ff453a]/20 dark:text-[#ff6961]"}`}>
        {on === null || busy ? <Loader2 className="h-4 w-4 animate-spin" /> : on ? <ToggleRight className="h-5 w-5" /> : <ToggleLeft className="h-5 w-5" />}
        {on === null ? "Checking…" : on ? "Active" : "Inactive"}
      </button>
    </div>
  );
}

function Tag({ st }: { st: StudentProfile }) {
  const [text, cls] = st.needsMatric
    ? ["UTME only", "bg-secondary text-muted-foreground"]
    : st.matricSource === "student" ? ["Matric added by student", "bg-[#ff9500]/15 text-[#b25000] dark:bg-[#ff9f0a]/20 dark:text-[#ffb340]"]
    : st.matricSource === "csv" ? ["Matric from department list", "bg-accent text-primary"]
    : st.matricSource === "lecturer" ? ["Matric added by you", "bg-accent text-primary"]
    : st.source === "imported" ? ["Imported", "bg-secondary text-muted-foreground"]
    : ["Registered in app", "bg-accent text-primary"];
  return <span className={`inline-block max-w-full truncate whitespace-nowrap rounded-full px-2.5 py-1 text-xs font-semibold ${cls}`}>{text}</span>;
}

function Row({ st, onReset, onChanged, label, asked, hasPic, onPhotoAsked }: { st: StudentProfile; onReset: (s: StudentProfile) => void; onChanged: () => void; label: string; asked: boolean; hasPic: boolean; onPhotoAsked: () => void }) {
  const [asking, setAsking] = useState(false);
  /** Ask this student for a new profile picture, or take the request back. */
  async function askPhoto(on: boolean) {
    setAsking(true);
    const who = { matric: st.matricNumber, utme: st.utmeRegNo || null };
    const ok = await askForNewPhoto(on ? [{ ...who, reason: "lecturer" }] : [], on ? [] : [who]).catch(() => false);
    setAsking(false);
    if (!ok) return toast.error("We couldn't save that. Check your internet and try again.");
    toast.success(on ? `${st.fullName.split(" ")[0]} will be asked to re-verify their profile picture.` : "Request taken back.");
    onPhotoAsked();
  }
  const [open, setOpen] = useState(false);
  const shownPhoto = useStudentPhoto(st.matricNumber, open);
  const profilePhoto = useProfilePhoto(st.matricNumber, st.utmeRegNo, open);
  const [editing, setEditing] = useState(false);
  const [matric, setMatric] = useState("");
  const [saving, setSaving] = useState(false);

  async function saveMatric() {
    if (!st.utmeRegNo) return;
    setSaving(true);
    try {
      const r = await setMatricNumbers([{ utme: st.utmeRegNo, matric }], "lecturer");
      if (r.problems.length) toast.error(matricErrorText(r.problems[0].error));
      else { toast.success("Matric number saved. Both numbers now work at check-in."); setEditing(false); onChanged(); }
    } catch (e) {
      toast.error(friendlyError(e, "Couldn't save it."));
    } finally { setSaving(false); }
  }

  // Correct this student's details
  const blank = () => ({ fullName: st.fullName, department: st.department || "", level: st.level || "", gender: st.gender === "male" || st.gender === "female" ? st.gender : "",
    phone: st.whatsapp || st.phone || "", hostel: st.hostel || "", nextOfKin: st.nextOfKin || "", nextOfKinPhone: st.nextOfKinPhone || "" });
  const [form, setForm] = useState<ReturnType<typeof blank> | null>(null);
  const [savingForm, setSavingForm] = useState(false);
  const set = (k: keyof ReturnType<typeof blank>, v: string) => setForm((f) => (f ? { ...f, [k]: v } : f));
  async function saveDetails() {
    if (!form || savingForm) return;
    if (form.fullName.trim().split(/\s+/).length < 2) return toast.error("Enter the student's first and last name.");
    const { data: sess } = (await supabase?.auth.getSession()) ?? { data: { session: null } };
    const token = sess.session?.access_token;
    if (!token) return toast.error("Sign in again to save changes.");
    setSavingForm(true);
    const r = await editStudentDetails({ data: { accessToken: token, matric: st.matricNumber, ...form, level: form.level as (typeof LEVELS)[number] | "", gender: form.gender as "male" | "female" | "" } }).catch(() => null);
    setSavingForm(false);
    if (!r) return toast.error("Couldn't reach the server. Check your internet and try again.");
    if (!r.ok) return toast.error(r.reason === "not_configured" ? "This can't be saved right now (server key missing)." : r.reason === "not_found" ? "This student is no longer on the list. Refresh the page." : r.reason === "not_lecturer" ? "Sign in again to save changes." : "Couldn't save it. Try again.");
    toast.success(`${form.fullName.trim().split(" ")[0]}'s details saved.`);
    setForm(null); onChanged();
  }

  // Correct a wrong JAMB (UTME) reg number
  const [utme, setUtme] = useState<string | null>(null);
  const [savingUtme, setSavingUtme] = useState(false);
  // Registered with a JAMB number typed as the matric number
  const jambAsMatric = !st.utmeRegNo && !st.needsMatric && /^\d{10,12}[A-Z]{2}$/.test(st.matricNumber.toUpperCase().replace(/\s+/g, ""));
  async function saveUtme(fix?: string) {
    const next = (fix ?? utme ?? "").toUpperCase().replace(/\s+/g, "");
    if (savingUtme || next.length < 5) return;
    if (!(await askConfirm(fix ? `${st.matricNumber} is ${st.fullName}'s JAMB number, not a matric number. Save it as their JAMB number? They will show as "No matric number yet", and they or you can then add the real matric number. Their check-ins stay.` : `Change ${st.fullName}'s JAMB reg number${st.utmeRegNo ? ` from ${st.utmeRegNo}` : ""} to ${next}? ${st.needsMatric ? "Their check-ins, test results and picture move to the new number. From now on they sign in with the new number." : "Their matric number stays the same."}`, { okText: fix ? "Save as JAMB number" : "Change number", danger: false }))) return;
    const { data: sess } = (await supabase?.auth.getSession()) ?? { data: { session: null } };
    const token = sess.session?.access_token;
    if (!token) return toast.error("Sign in again to save changes.");
    setSavingUtme(true);
    const send = () => changeStudentUtme({ data: { accessToken: token, matric: st.matricNumber, utme: next } }).catch(() => null);
    let r = await send();
    // The number changed but some records didn't follow: sending it again finishes the move
    if (r && r.ok && r.missed.length) r = (await send()) ?? r;
    setSavingUtme(false);
    if (!r) return toast.error("Couldn't reach the server. Check your internet and try again.");
    if (!r.ok) return toast.error(({ taken: "Another student already has that number.", same: "That is the number already on file.", invalid: "That doesn't look like a JAMB reg number. Check it and try again.", not_found: "This student is no longer on the list. Refresh the page.", not_configured: "This can't be saved right now (server key missing).", not_lecturer: "Sign in again to save changes.", error: "Couldn't save it. Try again." } as const)[r.reason]);
    // Keep the box open so Save can finish the move
    if (r.missed.length) return void toast.warning(`Number changed, but their ${r.missed.join(" and ")} could not be moved yet. Tap Save again to finish.`, { duration: 12000 });
    toast.success(fix ? `Saved as a JAMB number. You can now add ${st.fullName.split(" ")[0]}'s matric number.` : `JAMB reg number changed to ${next}.`);
    setUtme(null); onChanged();
  }

  const matricShown = st.needsMatric ? "—" : st.matricNumber;
  return (
    <div className="px-4 py-2.5">
      <div className={`grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1.5 ${ROW_COLS}`}>
        <div className="flex min-w-0 items-center gap-3">
          <Avatar st={st} hasPic={hasPic} />
          <div className="min-w-0">
            <p className="truncate text-[15px] font-medium">{st.fullName}</p>
            <p className={`truncate text-[13px] ${st.needsMatric ? "text-[#b25000] dark:text-[#ffb340]" : "text-muted-foreground"}`}>
              {st.needsMatric ? "No matric number yet" : st.matricNumber}
            </p>
          </div>
        </div>
        <div className="col-span-2 row-start-2 min-w-0 pl-[52px] text-[13px] md:col-span-1 md:row-start-auto md:pl-0 md:text-sm">
          <p className="truncate">{st.department || <span className="text-muted-foreground">No department</span>}{st.level ? <span className="text-muted-foreground"> · {st.level} L</span> : ""}</p>
          {st.utmeRegNo && <p className="truncate text-[13px] text-muted-foreground">UTME {st.utmeRegNo}</p>}
        </div>
        <div className="col-span-2 row-start-3 flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 pl-[52px] md:contents">
          <FaceState st={st} />
          <div className="min-w-0"><Tag st={st} /></div>
        </div>
        <div className="col-start-2 row-start-1 flex items-center justify-end gap-0.5 md:col-start-auto md:row-start-auto">
          <button type="button" onClick={() => setOpen((v) => !v)} aria-expanded={open} aria-label="Details"
            className="flex h-10 w-10 items-center justify-center rounded-full text-muted-foreground hover:bg-secondary hover:text-foreground">
            <ChevronDown className={`h-4 w-4 transition-transform ${open ? "rotate-180" : ""}`} />
          </button>
          <button type="button" onClick={() => onReset(st)} aria-label={`${label}: ${st.fullName}`} title={label}
            className={`flex h-10 w-10 items-center justify-center rounded-full ${label === "Remove" ? "text-[#d70015] hover:bg-[#ff3b30]/10 dark:text-[#ff6961]" : "text-[#248a3d] hover:bg-[#34c759]/10 dark:text-[#30d158]"}`}>
            {label === "Remove" ? <Trash2 className="h-4 w-4" /> : <CheckCircle2 className="h-4 w-4" />}
          </button>
        </div>
      </div>
      {open && (
        <div className="mb-1.5 mt-3 grid gap-3 rounded-[14px] bg-secondary/70 p-3.5 text-sm sm:grid-cols-2">
          <div className="flex items-center gap-3 sm:col-span-2">
            {profilePhoto ? <img src={profilePhoto} alt={`${st.fullName}'s profile picture`} className="h-20 w-20 shrink-0 rounded-2xl object-cover" />
              : <div className="flex h-20 w-20 shrink-0 items-center justify-center rounded-2xl border-2 border-dashed text-muted-foreground">{profilePhoto === undefined ? <Loader2 className="h-4 w-4 animate-spin" /> : <Camera className="h-5 w-5" />}</div>}
            <div>
              <p className="text-xs text-muted-foreground">Profile picture</p>
              <p className="font-medium">{asked ? "Asked to re-verify" : profilePhoto ? "Added, proven with a live face scan" : profilePhoto === undefined ? "Loading…" : "Not added yet"}</p>
              {asked && <p className="text-xs text-amber-700 dark:text-amber-400">Their page shows "Re-verify your profile picture" until they add a good one.</p>}
              {!asked && profilePhoto === null && <p className="text-xs text-muted-foreground">Their page already asks them to add it.</p>}
              {(asked || profilePhoto) && (
                <Button type="button" variant="outline" size="sm" className="mt-2 h-10 rounded-full px-4" disabled={asking} onClick={() => askPhoto(!asked)}>
                  {asking ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : asked ? "Take the request back" : "Ask for a new photo"}
                </Button>
              )}
            </div>
          </div>
          <Detail k="UTME reg number" v={st.utmeRegNo || "—"} mono />
          <Detail k="Matric number" v={matricShown} mono />
          <Detail k="WhatsApp" v={st.whatsapp || st.phone || "—"} />
          <Detail k="Hostel address" v={st.hostel || "—"} />
          <Detail k="Next of kin" v={st.nextOfKin || "—"} />
          <Detail k="Next of kin's number" v={st.nextOfKinPhone || "—"} />
          <div className="sm:col-span-2 flex flex-wrap items-center gap-2"><Tag st={st} />
            {!st.hasFace ? <span className="text-xs text-amber-700 dark:text-amber-300"><strong>Needs to verify their face.</strong> {(st.photo ?? shownPhoto) ? "The face in their photo couldn't be read." : "No photo or face on file."} They'll be asked at check-in and in Check my profile, or send them to <strong>/face</strong>.</span>
              : st.faceSource === "mismatch" ? <span className="text-xs text-amber-700 dark:text-amber-300"><strong>Live scan didn't match the picture on file.</strong> They've been asked to scan again. If the picture on file is wrong or unclear, <button type="button" className="font-semibold underline" onClick={async () => { try { await clearUploadedFace(st.matricNumber); toast.success("Old face cleared. They can now scan afresh."); onChanged(); } catch (e) { toast.error(friendlyError(e, "Couldn't clear it.")); } }}>clear the old face</button> so they can scan afresh.</span>
              : st.faceSource === "student" ? <span className="text-xs text-muted-foreground">Face added by the student</span>
              : st.faceSource === "import" ? <span className="text-xs text-muted-foreground">Face from passport photo</span> : null}
          </div>
          {st.utmeRegNo && st.needsMatric && (
            <div className="sm:col-span-2">
              {editing ? (
                <div className="flex flex-wrap gap-2">
                  <Input value={matric} onChange={(e) => setMatric(e.target.value)} placeholder="Matric number, e.g. CSC/2024/031" className="h-10 min-w-0 flex-1" aria-label="Matric number" />
                  <Button className="h-10" onClick={saveMatric} disabled={saving || matric.trim().length < 5}>{saving ? <Loader2 className="h-4 w-4 animate-spin" /> : "Save"}</Button>
                  <Button variant="ghost" className="h-10" onClick={() => setEditing(false)}>Cancel</Button>
                </div>
              ) : (
                <Button variant="outline" size="sm" className="h-10 rounded-full px-4" onClick={() => setEditing(true)}><Pencil className="mr-1.5 h-3.5 w-3.5" /> Add matric number</Button>
              )}
            </div>
          )}
          {jambAsMatric && (
            <div className="sm:col-span-2 rounded-lg border border-amber-300 bg-amber-50 p-3 text-xs text-amber-950 dark:border-amber-700 dark:bg-amber-950/40 dark:text-amber-100" data-testid="jamb-as-matric">
              <strong>This matric number looks like a JAMB number.</strong> Save it as their JAMB number, then add the real matric number.
              <Button type="button" size="sm" className="mt-2 flex h-10 rounded-full px-4" disabled={savingUtme} onClick={() => void saveUtme(st.matricNumber)}>{savingUtme ? "Saving…" : "Save as JAMB number"}</Button>
            </div>
          )}
          <NumberFixNote matric={st.matricNumber} />
          <div className="sm:col-span-2" data-testid="edit-utme">
            {utme !== null ? (
              <form className="flex flex-wrap items-end gap-2 rounded-lg border bg-background p-3" onSubmit={(e) => { e.preventDefault(); void saveUtme(); }}>
                <div className="min-w-0 flex-1">
                  <label htmlFor={`ed-utme-${st.matricNumber}`} className="mb-1 block text-xs font-medium text-muted-foreground">Correct JAMB (UTME) reg number</label>
                  <Input id={`ed-utme-${st.matricNumber}`} value={utme} onChange={(e) => setUtme(e.target.value.toUpperCase())} placeholder="e.g. 202660732335HC" autoCapitalize="characters" spellCheck={false} className="h-10 font-mono" maxLength={40} />
                </div>
                <Button type="submit" className="h-10" disabled={savingUtme || utme.trim().length < 5}>{savingUtme ? <Loader2 className="h-4 w-4 animate-spin" /> : "Save"}</Button>
                <Button type="button" variant="ghost" className="h-10" onClick={() => setUtme(null)} disabled={savingUtme}>Cancel</Button>
              </form>
            ) : (
              <Button type="button" variant="outline" size="sm" className="h-10 rounded-full px-4" onClick={() => setUtme(st.utmeRegNo || "")}><Pencil className="mr-1.5 h-3.5 w-3.5" /> {st.utmeRegNo ? "Correct JAMB number" : "Add JAMB number"}</Button>
            )}
          </div>
          <div className="sm:col-span-2" data-testid="edit-details">
            {form ? (
              <form className="grid gap-3 rounded-lg border bg-background p-3 sm:grid-cols-2" onSubmit={(e) => { e.preventDefault(); void saveDetails(); }}>
                <p className="font-semibold sm:col-span-2">Edit details</p>
                <EditField id={`ed-name-${st.matricNumber}`} label="Full name" className="sm:col-span-2"><Input id={`ed-name-${st.matricNumber}`} value={form.fullName} onChange={(e) => set("fullName", e.target.value)} className="h-10" maxLength={120} /></EditField>
                <EditField id={`ed-dept-${st.matricNumber}`} label="Department"><Input id={`ed-dept-${st.matricNumber}`} value={form.department} onChange={(e) => set("department", e.target.value)} className="h-10" maxLength={120} /></EditField>
                <EditField id={`ed-level-${st.matricNumber}`} label="Level">
                  <select id={`ed-level-${st.matricNumber}`} value={form.level} onChange={(e) => set("level", e.target.value)} className="h-10 w-full rounded-md border bg-background px-3 text-sm">
                    <option value="">Not set</option>{LEVELS.map((l) => <option key={l} value={l}>{l} level</option>)}
                  </select>
                </EditField>
                <EditField id={`ed-gender-${st.matricNumber}`} label="Gender">
                  <select id={`ed-gender-${st.matricNumber}`} value={form.gender} onChange={(e) => set("gender", e.target.value)} className="h-10 w-full rounded-md border bg-background px-3 text-sm">
                    <option value="">Not set</option><option value="male">Male</option><option value="female">Female</option>
                  </select>
                </EditField>
                <EditField id={`ed-phone-${st.matricNumber}`} label="Phone / WhatsApp"><Input id={`ed-phone-${st.matricNumber}`} type="tel" value={form.phone} onChange={(e) => set("phone", e.target.value)} className="h-10" maxLength={30} /></EditField>
                <EditField id={`ed-hostel-${st.matricNumber}`} label="Hostel address" className="sm:col-span-2"><Input id={`ed-hostel-${st.matricNumber}`} value={form.hostel} onChange={(e) => set("hostel", e.target.value)} className="h-10" maxLength={200} /></EditField>
                <EditField id={`ed-kin-${st.matricNumber}`} label="Next of kin"><Input id={`ed-kin-${st.matricNumber}`} value={form.nextOfKin} onChange={(e) => set("nextOfKin", e.target.value)} className="h-10" maxLength={120} /></EditField>
                <EditField id={`ed-kinphone-${st.matricNumber}`} label="Next of kin's number"><Input id={`ed-kinphone-${st.matricNumber}`} type="tel" value={form.nextOfKinPhone} onChange={(e) => set("nextOfKinPhone", e.target.value)} className="h-10" maxLength={30} /></EditField>
                <p className="text-xs text-muted-foreground sm:col-span-2">The matric number can't be changed here. To fix a wrong JAMB number, use "Correct JAMB number" above.</p>
                <div className="flex gap-2 sm:col-span-2">
                  <Button type="submit" className="h-10" disabled={savingForm}>{savingForm ? <Loader2 className="h-4 w-4 animate-spin" /> : "Save changes"}</Button>
                  <Button type="button" variant="ghost" className="h-10" onClick={() => setForm(null)} disabled={savingForm}>Cancel</Button>
                </div>
              </form>
            ) : (
              <Button type="button" variant="outline" size="sm" className="h-10 rounded-full px-4" onClick={() => setForm(blank())}><Pencil className="mr-1.5 h-3.5 w-3.5" /> Edit details</Button>
            )}
          </div>
          <p className="sm:col-span-2 text-xs text-muted-foreground">Only lecturers can see these details.</p>
        </div>
      )}
    </div>
  );
}

/** Face column: saved, didn't match, or still needed. */
function FaceState({ st }: { st: StudentProfile }) {
  if (!st.hasFace) return <span className="inline-flex items-center gap-1.5 whitespace-nowrap text-sm text-[#b25000] dark:text-[#ffb340]"><AlertTriangle className="h-4 w-4 text-[#ff9500]" />Needed</span>;
  if (st.faceSource === "mismatch") return <span className="inline-flex items-center gap-1.5 whitespace-nowrap text-sm text-[#d70015] dark:text-[#ff6961]"><AlertTriangle className="h-4 w-4" />Didn't match</span>;
  return <span className="inline-flex items-center gap-1.5 whitespace-nowrap text-sm"><CheckCircle2 className="h-4 w-4 text-[#34c759]" />Saved</span>;
}

function EditField({ id, label, className = "", children }: { id: string; label: string; className?: string; children: React.ReactNode }) {
  return <div className={className}><label htmlFor={id} className="mb-1 block text-xs font-medium text-muted-foreground">{label}</label>{children}</div>;
}

/** The student's profile picture when they have one, else their face-scan photo (loaded once the row is on screen); a dashed circle with initials when there's none. */
function Avatar({ st, hasPic }: { st: StudentProfile; hasPic: boolean }) {
  const ref = useRef<HTMLSpanElement>(null);
  const [seen, setSeen] = useState(false);
  useEffect(() => {
    if (!ref.current || seen) return;
    const io = new IntersectionObserver(([e]) => { if (e.isIntersecting) { setSeen(true); io.disconnect(); } }, { rootMargin: "300px" });
    io.observe(ref.current);
    return () => io.disconnect();
  }, [seen]);
  const loaded = useStudentPhoto(st.matricNumber, seen);
  const pic = useProfilePhoto(st.matricNumber, st.utmeRegNo, seen && hasPic);
  const [picBroken, setPicBroken] = useState(false);
  // An old scan picture that came out black (some iPhones) is no use: show the initials instead
  const [blank, setBlank] = useState(false);
  const old = blank ? null : st.photo ?? loaded;
  const photo = (hasPic && pic && !picBroken ? pic : null) ?? old;
  const onLoad = (e: SyntheticEvent<HTMLImageElement>) => {
    const img = e.currentTarget;
    if (!img.src.startsWith("data:")) return;
    try {
      const c = document.createElement("canvas"); c.width = 8; c.height = 8;
      const g = c.getContext("2d", { willReadFrequently: true })!;
      g.drawImage(img, 0, 0, 8, 8);
      const d = g.getImageData(0, 0, 8, 8).data;
      let sum = 0; for (let i = 0; i < d.length; i += 4) sum += d[i] + d[i + 1] + d[i + 2];
      if (sum / (64 * 3) < 10) setBlank(true);
    } catch { /* leave the picture as it is */ }
  };
  const initials = st.fullName.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]).join("").toUpperCase();
  if (photo) return <span ref={ref} className="shrink-0"><img src={photo} alt={`${st.fullName}'s picture`} onLoad={onLoad} onError={() => { if (photo === pic) setPicBroken(true); }} className="h-10 w-10 rounded-full object-cover" /></span>;
  if (photo === undefined) return <span ref={ref} aria-hidden className="block h-10 w-10 shrink-0 animate-pulse rounded-full bg-secondary" />;
  if (blank) return <div title="Their scan picture came out blank. Their face is still on file." className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-[#e5e5ea] text-[13px] font-semibold text-[#3a3a3c] dark:bg-[#3a3a3c] dark:text-[#d1d1d6]">{initials || "?"}</div>;
  return (
    <div title="No face yet" className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full border-2 border-dashed border-[#ff9500] bg-[#ff9500]/10 text-[13px] font-semibold text-[#b25000] dark:text-[#ffb340]">
      {initials || "?"}
    </div>
  );
}

function Detail({ k, v, mono }: { k: string; v: string; mono?: boolean }) {
  return <div><p className="text-xs text-muted-foreground">{k}</p><p className={`break-words ${mono ? "font-mono" : ""}`}>{v}</p></div>;
}

function Sheet({ title, onClose, children }: { title: string; onClose: () => void; children: React.ReactNode }) {
  if (typeof document === "undefined") return null;
  return createPortal(
    <div className="fixed inset-0 z-[70] flex items-end justify-center bg-black/55 sm:items-center sm:p-4" role="dialog" aria-modal="true" aria-label={title}>
      <div className="max-h-[92svh] w-full max-w-2xl overflow-y-auto rounded-t-[20px] bg-card p-5 shadow-2xl sm:rounded-[20px] sm:p-6">
        <div className="mb-4 flex items-center justify-between gap-3">
          <h2 className="text-[22px] font-bold tracking-[-0.02em]">{title}</h2>
          <button type="button" onClick={onClose} aria-label="Close" className="flex h-10 w-10 items-center justify-center rounded-full bg-secondary hover:bg-muted"><X className="h-4 w-4" /></button>
        </div>
        {children}
      </div>
    </div>,
    document.body,
  );
}

async function readCsvFile(f: File): Promise<string[][]> {
  if (/\.(xlsx?|ods|numbers)$/i.test(f.name)) throw new Error("That's a spreadsheet file, not a CSV. In Excel: File → Save As → CSV (Comma delimited). In Google Sheets: File → Download → Comma-separated values (.csv). Then choose the .csv file.");
  if (!/\.(csv|txt)$/i.test(f.name) && !/csv|text/i.test(f.type)) throw new Error("Choose a .csv file. In Google Sheets: File → Download → Comma-separated values (.csv). In Excel: File → Save As → CSV.");
  const rows = parseCsv(await f.text());
  if (rows.length < 2) throw new Error("That file has no rows under the headings.");
  return rows;
}

type RowResult = { name: string; utme: string; problem: string | null };

function ImportPanel({ onClose, onDone, onPhotos }: { onClose: () => void; onDone: () => void; onPhotos: () => void }) {
  const fileRef = useRef<HTMLInputElement>(null);
  const [rows, setRows] = useState<string[][] | null>(null);
  const [cols, setCols] = useState<Record<FieldKey, number> | null>(null);
  const [phase, setPhase] = useState<"pick" | "map" | "running" | "done">("pick");
  const [progress, setProgress] = useState({ done: 0, total: 0 });
  const [results, setResults] = useState<RowResult[]>([]);
  const [summary, setSummary] = useState<{ added: number; updated: number } | null>(null);
  const cancelled = useRef(false);

  async function pick(f: File | undefined) {
    if (!f) return;
    try {
      const r = await readCsvFile(f);
      const table = readTable(r, ["fullName", "utme"]);
      setRows([table.headers, ...table.body]); setCols(table.cols); setPhase("map");
    } catch (e) { toast.error(e instanceof Error ? e.message : "Couldn't read that file."); }
  }

  const headers = rows?.[0] ?? [];
  const body = rows?.slice(1) ?? [];
  const get = (r: string[], k: FieldKey) => (cols && cols[k] >= 0 ? (r[cols[k]] ?? "").trim() : "");
  const missing = cols ? FIELDS.filter((f) => f.required && cols[f.key] < 0).map((f) => f.label) : [];
  const usable = body.filter((r) => get(r, "fullName") && get(r, "utme"));

  async function run() {
    if (!cols) return;
    cancelled.current = false;
    setPhase("running");
    const { data: sess } = await supabase!.auth.getSession();
    const token = sess.session?.access_token ?? "";
    const out: ImportStudent[] = [];
    const res: RowResult[] = [];
    const seen = new Set<string>();
    setProgress({ done: 0, total: usable.length });
    let i = 0;
    const worker = async () => {
      while (i < usable.length && !cancelled.current) {
        const r = usable[i++];
        const utme = cleanId(get(r, "utme"));
        const name = get(r, "fullName");
        if (seen.has(utme)) { res.push({ name, utme, problem: "Same UTME number twice in the file (kept the first)" }); setProgress((p) => ({ ...p, done: p.done + 1 })); continue; }
        seen.add(utme);
        let descriptor: number[] = [], photo: string | null = null, problem: string | null = null;
        const link = get(r, "photo");
        const id = link ? driveFileId(link.split(/[,\s]+/)[0]) : null;
        if (!id) problem = cols.photo < 0 ? NO_PHOTO_COLUMN : link ? NOT_A_DRIVE_LINK : PHOTO_PROBLEM.no_link;
        else {
          try {
            const d = await fetchDrivePhoto({ data: { accessToken: token, fileId: id } });
            if (!d.ok) problem = PHOTO_PROBLEM[d.reason];
            else {
              const bytes = Uint8Array.from(atob(d.base64), (c) => c.charCodeAt(0));
              const face = await photoToFace(bytes, d.contentType, d.name);
              descriptor = face.descriptor; photo = face.photo;
              if (face.noFace) problem = PHOTO_PROBLEM.no_face;
            }
          } catch (e) {
            problem = PHOTO_PROBLEM[e instanceof Error ? e.message : ""] ?? PHOTO_PROBLEM.error;
          }
        }
        out.push({
          fullName: name, utme, department: get(r, "department"), level: get(r, "level").replace(/\D/g, "").slice(0, 3),
          gender: /^f/i.test(get(r, "gender")) ? "female" : /^m/i.test(get(r, "gender")) ? "male" : "other",
          whatsapp: get(r, "whatsapp"), hostel: get(r, "hostel"), nextOfKin: get(r, "nextOfKin"), nextOfKinPhone: get(r, "nextOfKinPhone"),
          descriptor, photo,
        });
        res.push({ name, utme, problem });
        setProgress((p) => ({ ...p, done: p.done + 1 }));
      }
    };
    await Promise.all([worker(), worker(), worker()]);
    if (cancelled.current) { setPhase("map"); return; }
    try {
      const s = await importStudents(out);
      // Matric numbers already in the file (optional column)
      const withMatric = usable.map((r) => ({ utme: cleanId(get(r, "utme")), matric: get(r, "matric") })).filter((x) => x.matric);
      if (withMatric.length) await setMatricNumbers(withMatric, "csv").catch(() => null);
      setSummary(s); setResults(res); setPhase("done"); onDone();
    } catch (e) {
      toast.error(friendlyError(e, "Couldn't save the students."));
      setPhase("map");
    }
  }

  const problems = results.filter((r) => r.problem);
  return (
    <Sheet title="Upload student list" onClose={() => { cancelled.current = true; onClose(); }}>
      {phase === "pick" && (
        <div className="space-y-4 text-sm">
          <ol className="space-y-2.5">
            <li className="flex gap-3"><Num n={1} /> <span>Open the Google Sheet with the form answers, then <strong>File → Download → Comma-separated values (.csv)</strong>.</span></li>
            <li className="flex gap-3"><Num n={2} /> <span>In Google Drive, open the folder the form made for the photos (it ends in <em>“(File responses)”</em>). Share it as <strong>Anyone with the link · Viewer</strong>.</span></li>
            <li className="flex gap-3"><Num n={3} /> <span>Choose the CSV below. When the import is done, set the folder back to <strong>Restricted</strong>.</span></li>
          </ol>
          <input ref={fileRef} type="file" accept=".csv,text/csv" className="hidden" onChange={(e) => pick(e.target.files?.[0])} />
          <Button className="h-12 rounded-full w-full" onClick={() => fileRef.current?.click()}><Upload className="mr-2 h-4 w-4" /> Choose CSV file</Button>
          <p className="text-xs text-muted-foreground">Photos can be JPG, PNG or PDF. Students already on your list are updated, not added twice (matched by UTME number).</p>
        </div>
      )}

      {phase === "map" && cols && (
        <div className="space-y-4 text-sm">
          <p className="text-muted-foreground">{body.length} rows found. Check each field points at the right column.</p>
          <div className="grid gap-3 sm:grid-cols-2">
            {FIELDS.map((f) => (
              <label key={f.key} className="block">
                <span className="text-xs font-medium">{f.label}{f.required && " *"}</span>
                <select value={cols[f.key]} onChange={(e) => setCols({ ...cols, [f.key]: Number(e.target.value) })}
                  className="mt-1 h-10 w-full rounded-lg border bg-background px-2 text-sm">
                  <option value={-1}>— Not in the file —</option>
                  {headers.map((h, i) => <option key={i} value={i}>{h || `Column ${i + 1}`}</option>)}
                </select>
              </label>
            ))}
          </div>
          {usable[0] && (
            <div className="rounded-lg bg-secondary/60 p-3 text-xs">
              <p className="font-semibold">First student</p>
              <p className="mt-1">{get(usable[0], "fullName")} · {cleanId(get(usable[0], "utme"))} · {get(usable[0], "department") || "no department"}</p>
            </div>
          )}
          {missing.length > 0 && <p className="text-amber-700 dark:text-amber-300">Choose a column for: {missing.join(", ")}.</p>}
          {cols.photo < 0 && (
            <p className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-xs text-amber-800 dark:border-amber-700 dark:bg-amber-900/20 dark:text-amber-300">
              <strong>No photo column chosen</strong>, so no pictures will be added. If your file has a column of Google Drive photo links, pick it under "Passport photo (Drive link)" above.
            </p>
          )}
          <div className="flex gap-2">
            <Button variant="ghost" className="h-11" onClick={() => setPhase("pick")}>Back</Button>
            <Button className="h-11 rounded-full flex-1" disabled={missing.length > 0 || usable.length === 0} onClick={run}>Import {usable.length} students</Button>
          </div>
        </div>
      )}

      {phase === "running" && (
        <div className="space-y-3 py-4 text-center text-sm">
          <Loader2 className="mx-auto h-8 w-8 animate-spin text-primary" />
          <p className="font-medium">Reading passport photos… {progress.done} of {progress.total}</p>
          <div className="h-2 overflow-hidden rounded-full bg-secondary"><div className="h-full bg-primary transition-all" style={{ width: `${progress.total ? (progress.done / progress.total) * 100 : 0}%` }} /></div>
          <p className="text-xs text-muted-foreground">Keep this page open. About 1–2 seconds per student.</p>
        </div>
      )}

      {phase === "done" && summary && (
        <div className="space-y-4 text-sm">
          <p className="rounded-lg bg-accent p-3 font-medium text-primary">
            {summary.added} added · {summary.updated} updated · {results.length - problems.length} photos OK
          </p>
          {problems.length > 0 && (
            <div>
              <p className="font-semibold">{problems.length} need attention</p>
              <p className="text-xs text-muted-foreground">They're on your list and can check in; their check-ins just can't be face-matched until this is fixed. Fix the photo and upload the list again, or ask them to register in the app.</p>
              <div className="mt-2 space-y-2">
                {groupProblems(problems).map(([reason, list]) => (
                  <details key={reason} className="rounded-[12px] border" open={list.length <= 5}>
                    <summary className="cursor-pointer list-none px-3 py-2.5">
                      <span className="flex items-start gap-2">
                        <span className="mt-0.5 inline-flex h-5 min-w-5 shrink-0 items-center justify-center rounded-full bg-amber-100 px-1.5 text-[11px] font-bold text-amber-800 dark:bg-amber-900/40 dark:text-amber-200">{list.length}</span>
                        <span>
                          <span className="block font-medium text-amber-800 dark:text-amber-300">{reason}</span>
                          {PHOTO_FIX[reason] && <span className="mt-0.5 block text-xs text-muted-foreground">{PHOTO_FIX[reason]}</span>}
                        </span>
                      </span>
                    </summary>
                    <ul className="max-h-48 divide-y overflow-y-auto border-t">
                      {list.map((p) => <li key={p.utme} className="px-3 py-1.5 text-xs"><span className="font-medium">{p.name}</span> <span className="font-mono text-muted-foreground">{p.utme}</span></li>)}
                    </ul>
                  </details>
                ))}
              </div>
            </div>
          )}
          {problems.some((p) => p.problem === PHOTO_PROBLEM.not_shared || p.problem === PHOTO_PROBLEM.error) && (
            <div className="rounded-lg border border-primary/30 bg-accent p-3 text-xs">
              <p className="font-semibold text-primary">Can't share the Drive folder?</p>
              <p className="mt-1 text-muted-foreground">Download the photo folder from Drive as a zip and upload it here instead. Nothing has to be shared.</p>
              <Button size="sm" className="mt-2 h-10 rounded-full px-4" onClick={onPhotos}><Images className="mr-2 h-4 w-4" /> Upload photos as a zip</Button>
            </div>
          )}
          <p className="text-xs text-muted-foreground">Remember to set the Drive photo folder back to <strong>Restricted</strong>.</p>
          <Button className="h-11 rounded-full w-full" onClick={onClose}>Done</Button>
        </div>
      )}
    </Sheet>
  );
}

const NO_PHOTO_COLUMN = "No photo column chosen";
const NOT_A_DRIVE_LINK = "The photo cell isn't a Google Drive link";
/** What the lecturer can do about each kind of photo problem. */
const PHOTO_FIX: Record<string, string> = {
  [NO_PHOTO_COLUMN]: "Upload the list again and, on the column screen, set \"Passport photo (Drive link)\" to the column with the photo links.",
  [NOT_A_DRIVE_LINK]: "The photo column must hold links like https://drive.google.com/open?id=… (what Google Forms puts there).",
  [PHOTO_PROBLEM.no_link]: "These rows have an empty photo cell: the student didn't upload one.",
  [PHOTO_PROBLEM.not_shared]: "In Google Drive, right-click the form's \"(File responses)\" photo folder → Share → General access → Anyone with the link (Viewer). Then upload the list again; students already added are updated, not doubled.",
  [PHOTO_PROBLEM.not_found]: "The file was deleted or moved in Drive. Ask the student to send the photo again.",
  [PHOTO_PROBLEM.too_big]: "Photos must be under 12 MB.",
  [PHOTO_PROBLEM.not_a_photo]: "The uploaded file isn't a picture or PDF.",
  [PHOTO_PROBLEM.no_face]: "The photo shows on your Students page; the student adds their face once so check-ins can be matched.",
  [PHOTO_PROBLEM.server_setup]: "In Vercel → Settings → Environment Variables, check VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY are set for Production, then redeploy.",
  [PHOTO_PROBLEM.not_signed_in]: "Your sign-in ran out. Sign out, sign in again and upload the list again.",
  [PHOTO_PROBLEM.error]: "Google didn't send the file. Try the upload again in a few minutes.",
};
function groupProblems(rows: RowResult[]): [string, RowResult[]][] {
  const m = new Map<string, RowResult[]>();
  for (const r of rows) { const k = r.problem ?? ""; m.set(k, [...(m.get(k) ?? []), r]); }
  return [...m.entries()].sort((a, b) => b[1].length - a[1].length);
}

// ── Photos from a zip (no Drive sharing needed) ─────────────────────────────

type PhotoItem = { entry: PhotoEntry; match: Match; pick: string; dup?: boolean };
const SOMEONE_ELSE = "__other__";
const NOT_CHOSEN = "No student chosen for this photo";
const ALREADY_HAS_FACE = "Already has a face (left as it was)";
const KEPT_OLD_PHOTO = "No clear face in this photo (kept their current photo)";
Object.assign(PHOTO_FIX, {
  [NOT_CHOSEN]: "Upload the zip again and pick the student for these, or ask them to add their face themselves (Check my profile).",
  [ALREADY_HAS_FACE]: "To replace their faces, upload again and tick \"replace\" before saving.",
  [KEPT_OLD_PHOTO]: "Ask the student to add their face themselves (Check my profile or /face).",
  [PHOTO_PROBLEM.iphone_heic]: "iPhone photos in HEIC can't be read here. Ask the student for a JPG, or open the photo on a computer and save it as JPG.",
});

function PhotosPanel({ students, onClose, onDone }: { students: StudentProfile[]; onClose: () => void; onDone: () => void }) {
  const zipRef = useRef<HTMLInputElement>(null);
  const dirRef = useRef<HTMLInputElement>(null);
  const [phase, setPhase] = useState<"pick" | "reading" | "review" | "running" | "done">("pick");
  const [items, setItems] = useState<PhotoItem[]>([]);
  const [skippedFiles, setSkippedFiles] = useState(0);
  const [replace, setReplace] = useState(false);
  const [progress, setProgress] = useState({ done: 0, total: 0 });
  const [results, setResults] = useState<RowResult[]>([]);
  const [saved, setSaved] = useState({ faces: 0, photos: 0 });
  const [showMatched, setShowMatched] = useState(false);
  const cancelled = useRef(false);

  const byMatric = useMemo(() => new Map(students.map((s) => [s.matricNumber, s])), [students]);
  const sorted = useMemo(() => [...students].sort((a, b) => a.fullName.localeCompare(b.fullName)), [students]);

  useEffect(() => {
    // Folder picking (Chrome, Edge, Firefox) — set outside JSX so React doesn't drop the attribute
    dirRef.current?.setAttribute("webkitdirectory", "");
  }, [phase]);

  async function pick(list: FileList | null) {
    const files = list ? [...list] : [];
    if (zipRef.current) zipRef.current.value = "";
    if (dirRef.current) dirRef.current.value = "";
    if (!files.length) return;
    setPhase("reading");
    try {
      const { entries, skipped, badZips } = await readPicked(files);
      if (badZips.length) toast.error(`Couldn't open ${badZips.join(", ")}. Download it from Drive again; it may not have finished.`);
      if (!entries.length) { toast.error("No photos found. Choose the .zip Drive gave you, or the photos themselves."); setPhase("pick"); return; }
      const match = makeMatcher(students.map((s) => ({ matric: s.matricNumber, fullName: s.fullName, utme: s.utmeRegNo })));
      const taken = new Set<string>();
      const next = entries
        .sort((a, b) => a.name.localeCompare(b.name))
        .map((entry): PhotoItem => {
          const m = match(entry.name);
          if (m.kind !== "matched") return { entry, match: m, pick: "" };
          // A second photo for the same student goes to "check" so the lecturer picks one
          if (taken.has(m.matric)) return { entry, match: { kind: "unsure", options: [m.matric] }, pick: "", dup: true };
          taken.add(m.matric);
          return { entry, match: m, pick: m.matric };
        });
      setItems(next); setSkippedFiles(skipped); setShowMatched(false); setPhase("review");
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Couldn't read those files.");
      setPhase("pick");
    }
  }

  const setPick = (key: string, matric: string) => setItems((all) => all.map((it) => (it.entry.key === key ? { ...it, pick: matric } : it)));
  const matched = items.filter((it) => it.match.kind === "matched");
  const unsure = items.filter((it) => it.match.kind === "unsure");
  const none = items.filter((it) => it.match.kind === "none");
  // Each student once: the first photo chosen for them wins
  const pickCount = new Map<string, number>();
  for (const it of items) if (it.pick) pickCount.set(it.pick, (pickCount.get(it.pick) ?? 0) + 1);
  const chosen = items.filter((it) => it.pick);
  const firstFor = new Map<string, PhotoItem>();
  for (const it of chosen) if (!firstFor.has(it.pick)) firstFor.set(it.pick, it);
  const jobs = [...firstFor.values()];
  const haveFace = jobs.filter((it) => byMatric.get(it.pick)?.hasFace).length;
  const toSave = replace ? jobs.length : jobs.length - haveFace;

  async function run() {
    cancelled.current = false;
    setPhase("running");
    const res: RowResult[] = [];
    let faces = 0, photos = 0, i = 0;
    const queue = jobs.filter((it) => replace || !byMatric.get(it.pick)?.hasFace);
    for (const it of jobs) if (!queue.includes(it)) res.push({ name: byMatric.get(it.pick)?.fullName ?? it.pick, utme: it.entry.key, problem: ALREADY_HAS_FACE });
    for (const it of items) if (!it.pick) res.push({ name: it.entry.name, utme: it.entry.key, problem: NOT_CHOSEN });
    setProgress({ done: 0, total: queue.length });
    const worker = async () => {
      while (i < queue.length && !cancelled.current) {
        const it = queue[i++];
        const st = byMatric.get(it.pick);
        const name = st?.fullName ?? it.pick;
        let problem: string | null = null;
        try {
          if (it.entry.size > 25 * 1024 * 1024) throw new Error("too_big");
          const bytes = await it.entry.load();
          const face = await photoToFace(bytes, it.entry.type, it.entry.name);
          const r = await saveStudentPhoto(it.pick, face);
          if (r !== "nothing") setStudentPhoto(it.pick, face.photo);
          if (r === "face") faces++;
          else if (r === "photo") { photos++; problem = PHOTO_PROBLEM.no_face; }
          else problem = KEPT_OLD_PHOTO;
        } catch (e) {
          const k = e instanceof Error ? e.message : "";
          problem = PHOTO_PROBLEM[k] ?? (k && k.length < 140 ? `Couldn't save: ${k}` : "Couldn't read or save this photo");
        }
        res.push({ name, utme: it.entry.key, problem });
        setProgress((p) => ({ ...p, done: p.done + 1 }));
      }
    };
    await Promise.all([worker(), worker(), worker()]);
    setSaved({ faces, photos }); setResults(res); setPhase("done"); onDone();
  }

  const problems = results.filter((r) => r.problem);
  return (
    <Sheet title="Upload photos" onClose={() => { cancelled.current = true; onClose(); }}>
      {phase === "pick" && (
        <div className="space-y-4 text-sm">
          {students.length === 0 && (
            <p className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-xs text-amber-800 dark:border-amber-700 dark:bg-amber-900/20 dark:text-amber-300">
              Upload the student list first. Photos are matched to students already on your list.
            </p>
          )}
          <ol className="space-y-2.5">
            <li className="flex gap-3"><Num n={1} /> <span>In Google Drive, find the folder the form made for the photos (it ends in <em>“(File responses)”</em>). Right-click it → <strong>Download</strong>. Drive gives you a <strong>.zip</strong> (a big folder comes as several zips).</span></li>
            <li className="flex gap-3"><Num n={2} /> <span>Choose the zip file(s) below. <strong>Nothing has to be shared.</strong></span></li>
            <li className="flex gap-3"><Num n={3} /> <span>Check the matches, then save.</span></li>
          </ol>
          <input ref={zipRef} type="file" multiple accept=".zip,application/zip,image/*,.heic,.pdf" className="hidden" onChange={(e) => pick(e.target.files)} />
          <input ref={dirRef} type="file" multiple className="hidden" onChange={(e) => pick(e.target.files)} />
          <Button className="h-12 rounded-full w-full" disabled={students.length === 0} onClick={() => zipRef.current?.click()}><Upload className="mr-2 h-4 w-4" /> Choose zip or photos</Button>
          <button type="button" disabled={students.length === 0} onClick={() => dirRef.current?.click()}
            className="w-full text-center text-sm font-medium text-primary underline-offset-2 hover:underline disabled:opacity-50">Or choose an unzipped folder</button>
          <p className="text-xs text-muted-foreground">Google Forms puts the student's name in each file name (“IMG_2041 - Adewale Ojo.jpg”), so each photo is matched by name. A UTME or matric number in the file name works too. Photos can be JPG, PNG or PDF.</p>
        </div>
      )}

      {phase === "reading" && (
        <div className="flex items-center justify-center gap-2 py-10 text-sm text-muted-foreground"><Loader2 className="h-5 w-5 animate-spin" /> Opening the zip…</div>
      )}

      {phase === "review" && (
        <div className="space-y-4 text-sm">
          <div className="grid grid-cols-3 gap-2 text-center">
            <Stat n={matched.length} label="Matched" tone="ok" />
            <Stat n={unsure.length} label="To check" tone={unsure.length ? "warn" : "plain"} />
            <Stat n={none.length} label="No match" tone={none.length ? "warn" : "plain"} />
          </div>
          {skippedFiles > 0 && <p className="text-xs text-muted-foreground">{skippedFiles === 1 ? "1 file in the zip wasn't a photo and was left out." : `${skippedFiles} files in the zip weren't photos and were left out.`}</p>}

          {unsure.length > 0 && (
            <PhotoGroup title={`To check (${unsure.length})`} hint="These could be more than one student. Pick the right one, or leave as Skip.">
              {unsure.map((it) => <PhotoRow key={it.entry.key} it={it} byMatric={byMatric} sorted={sorted} onPick={setPick} twice={(pickCount.get(it.pick) ?? 0) > 1} />)}
            </PhotoGroup>
          )}
          {none.length > 0 && (
            <PhotoGroup title={`No match (${none.length})`} hint="No student on your list has this name. Pick them with Someone else…, or leave as Skip.">
              {none.map((it) => <PhotoRow key={it.entry.key} it={it} byMatric={byMatric} sorted={sorted} onPick={setPick} twice={(pickCount.get(it.pick) ?? 0) > 1} />)}
            </PhotoGroup>
          )}
          {matched.length > 0 && (
            <div className="rounded-[14px] border">
              <button type="button" onClick={() => setShowMatched((v) => !v)} aria-expanded={showMatched}
                className="flex w-full items-center justify-between gap-2 px-3 py-2.5 text-left font-semibold">
                Matched ({matched.length}) <ChevronDown className={`h-4 w-4 transition-transform ${showMatched ? "rotate-180" : ""}`} />
              </button>
              {showMatched && (
                <div className="max-h-[50svh] divide-y overflow-y-auto border-t">
                  {matched.map((it) => <PhotoRow key={it.entry.key} it={it} byMatric={byMatric} sorted={sorted} onPick={setPick} twice={(pickCount.get(it.pick) ?? 0) > 1} />)}
                </div>
              )}
            </div>
          )}

          {haveFace > 0 && (
            <label className="flex items-start gap-2.5 rounded-lg bg-secondary/60 p-3 text-xs">
              <input type="checkbox" checked={replace} onChange={(e) => setReplace(e.target.checked)} className="mt-0.5 h-4 w-4" />
              <span><strong>{haveFace === 1 ? "1 of these students already has a face." : `${haveFace} of these students already have a face.`}</strong> Tick to replace {haveFace === 1 ? "it" : "them"} with the photo from the zip; otherwise they're left as they are.</span>
            </label>
          )}
          <div className="flex gap-2">
            <Button variant="ghost" className="h-11" onClick={() => setPhase("pick")}>Back</Button>
            <Button className="h-11 rounded-full flex-1" disabled={toSave === 0} onClick={run}>{toSave === 0 ? "Nothing to save" : `Save ${toSave} photo${toSave === 1 ? "" : "s"}`}</Button>
          </div>
        </div>
      )}

      {phase === "running" && (
        <div className="space-y-3 py-4 text-center text-sm">
          <Loader2 className="mx-auto h-8 w-8 animate-spin text-primary" />
          <p className="font-medium">Reading faces… {progress.done} of {progress.total}</p>
          <div className="h-2 overflow-hidden rounded-full bg-secondary"><div className="h-full bg-primary transition-all" style={{ width: `${progress.total ? (progress.done / progress.total) * 100 : 0}%` }} /></div>
          <p className="text-xs text-muted-foreground">Keep this page open. About 1–2 seconds per photo.</p>
        </div>
      )}

      {phase === "done" && (
        <div className="space-y-4 text-sm">
          <p className="rounded-lg bg-accent p-3 font-medium text-primary">
            {saved.faces} face{saved.faces === 1 ? "" : "s"} added{saved.photos > 0 && <> · {saved.photos} photo{saved.photos === 1 ? "" : "s"} saved without a face</>}
          </p>
          {problems.length > 0 && (
            <div className="space-y-2">
              {groupProblems(problems).map(([reason, list]) => (
                <details key={reason} className="rounded-[12px] border" open={list.length <= 5}>
                  <summary className="cursor-pointer list-none px-3 py-2.5">
                    <span className="flex items-start gap-2">
                      <span className="mt-0.5 inline-flex h-5 min-w-5 shrink-0 items-center justify-center rounded-full bg-amber-100 px-1.5 text-[11px] font-bold text-amber-800 dark:bg-amber-900/40 dark:text-amber-200">{list.length}</span>
                      <span>
                        <span className="block font-medium text-amber-800 dark:text-amber-300">{reason}</span>
                        {PHOTO_FIX[reason] && <span className="mt-0.5 block text-xs text-muted-foreground">{PHOTO_FIX[reason]}</span>}
                      </span>
                    </span>
                  </summary>
                  <ul className="max-h-48 divide-y overflow-y-auto border-t">
                    {list.map((p) => <li key={p.utme} className="px-3 py-1.5 text-xs"><span className="font-medium">{p.name}</span> <span className="text-muted-foreground">{p.utme.split("/").pop()}</span></li>)}
                  </ul>
                </details>
              ))}
            </div>
          )}
          <Button className="h-11 rounded-full w-full" onClick={onClose}>Done</Button>
        </div>
      )}
    </Sheet>
  );
}

// ── Check faces: read faces from photos already saved ──────────────────────

type FaceCheckRow = { name: string; utme: string; problem: string | null; ownScan?: boolean; waiting?: boolean };
const NEEDS_VERIFY = "No clear face in the photo: they need to verify their face";
const NO_PHOTO = "No photo on file: they need to verify their face";
const ISSUE_TEXT: Record<PhotoIssue, string> = {
  noface: NEEDS_VERIFY,
  dark: "Photo is too dark to confirm the face: they need to verify their face",
  blurry: "Photo is blurry or too small to confirm the face: they need to verify their face",
  unsure: "Face in the photo can't be confirmed: they need to verify their face",
};

// Pictures already checked and found clear (matric → the student's last-changed time), kept on this computer
const SEEN_KEY = "att.faces.clear";
function loadSeenClear(): Record<string, string> { try { return JSON.parse(localStorage.getItem(SEEN_KEY) || "{}") || {}; } catch { return {}; } }
function saveSeenClear(v: Record<string, string>) { try { localStorage.setItem(SEEN_KEY, JSON.stringify(v)); } catch { /* storage full or blocked: just check again next time */ } }

const OWN_SCAN_TEXT: Record<PhotoIssue, string> = {
  noface: "Their own face scan shows no clear face",
  dark: "Their own face scan is too dark",
  blurry: "Their own face scan is blurry",
  unsure: "Their own face scan can't be confirmed",
};

function FaceCheckPanel({ students, onClose, onDone, onShowNeedy }: { students: StudentProfile[]; onClose: () => void; onDone: () => void; onShowNeedy: () => void }) {
  const [phase, setPhase] = useState<"intro" | "running" | "done">("intro");
  const [progress, setProgress] = useState({ done: 0, total: 0 });
  const [results, setResults] = useState<FaceCheckRow[]>([]);
  const cancelled = useRef(false);

  async function run() {
    cancelled.current = false;
    setPhase("running");
    const out: FaceCheckRow[] = [];
    // Students whose picture was clear last time, and who haven't changed since, aren't read again
    const seen = loadSeenClear();
    const todo: StudentProfile[] = [];
    for (const st of students) {
      if (st.hasFace && seen[st.matricNumber] && seen[st.matricNumber] === (st.updatedAt || "")) out.push({ name: st.fullName, utme: st.matricNumber, problem: null });
      else todo.push(st);
    }
    setProgress({ done: out.length, total: students.length });
    // Photos come down 40 at a time; the next lot downloads while this lot is being read
    const SIZE = 40;
    const getPhotos = (from: number) => fetchStudentPhotoMap(todo.slice(from, from + SIZE).map((s) => s.matricNumber));
    let next: Promise<Map<string, string | null>> | null = todo.length ? getPhotos(0) : null;
    for (let i = 0; i < todo.length && !cancelled.current; i += SIZE) {
      const part = todo.slice(i, i + SIZE);
      let photos = new Map<string, string | null>();
      try { photos = await next!; }
      catch (e) {
        toast.error(friendlyError(e, "Couldn't load the photos. Try again in a minute."));
        break;
      }
      next = i + SIZE < todo.length ? getPhotos(i + SIZE) : null;
      next?.catch(() => { /* reported when it's awaited */ });
      for (const st of part) {
        if (cancelled.current) break;
        const photo = photos.get(st.matricNumber) ?? null;
        // No face on file when the check started: already cleared, or never scanned. Nothing new to report.
        const row = { name: st.fullName, utme: st.matricNumber, waiting: !st.hasFace };
        if (!photo) { out.push({ ...row, problem: NO_PHOTO }); }
        else {
          try {
            // The face itself is only read where there isn't one saved yet (the slow part)
            const chk = await checkSavedPhoto(photo, { needDescriptor: !st.hasFace });
            if (!chk.issue && (st.hasFace || chk.descriptor)) {
              // Clear photo: save the face if there wasn't one; an existing one is left as it is
              if (!st.hasFace && chk.descriptor) await saveStudentDescriptor(st.matricNumber, chk.descriptor);
              else seen[st.matricNumber] = st.updatedAt || "";
              out.push({ ...row, problem: null });
            } else if (st.hasFace && st.faceSource !== "import" && st.faceSource !== "mismatch") {
              // The student's own scan looks unclear: listed for the lecturer to decide, nothing changed yet
              out.push({ ...row, problem: OWN_SCAN_TEXT[chk.issue ?? "noface"], ownScan: true });
            } else {
              // Not clear enough: a face read from it earlier can't be trusted either
              if (st.hasFace) await clearUploadedFace(st.matricNumber);
              out.push({ ...row, problem: ISSUE_TEXT[chk.issue ?? "noface"] });
            }
          } catch (e) {
            const msg = e instanceof Error ? e.message : "";
            out.push({ ...row, problem: /fetch|network|failed/i.test(msg) ? "Couldn't save (connection problem). Run Check faces again." : NEEDS_VERIFY });
          }
        }
        setProgress((p) => ({ ...p, done: p.done + 1 }));
      }
      saveSeenClear(seen);
    }
    setResults(out); setPhase("done"); onDone();
  }

  const read = results.filter((r) => !r.problem).length;
  const needy = results.filter((r) => r.problem && !r.ownScan && !r.waiting);
  const waiting = results.filter((r) => r.problem && !r.ownScan && r.waiting);
  const ownBad = results.filter((r) => r.ownScan);
  const [clearing, setClearing] = useState(false);
  const [cleared, setCleared] = useState(false);
  async function clearOwn() {
    setClearing(true);
    try {
      const n = await clearFaces(ownBad.map((r) => r.utme), { dropPhoto: true });
      if (n === 0) { toast.error("None of them could be cleared. Sign out, sign in again and try once more."); return; }
      setCleared(true);
      if (n < ownBad.length) toast.warning(`${n} of ${ownBad.length} faces cleared. Run Check faces again for the rest.`);
      else toast.success(`${n} face${n === 1 ? "" : "s"} cleared. Those students will be asked to scan again.`);
      onDone();
    }
    catch (e) { toast.error(friendlyError(e, "Couldn't clear them. Try again.")); }
    finally { setClearing(false); }
  }
  return (
    <Sheet title="Check faces" onClose={() => { cancelled.current = true; onClose(); }}>
      {phase === "intro" && (
        <div className="space-y-4 text-sm">
          <p>This checks the face picture saved for <strong>all {students.length} student{students.length === 1 ? "" : "s"}</strong> on your list.</p>
          <ul className="list-disc space-y-1.5 pl-5 text-muted-foreground">
            <li><strong className="text-foreground">Clear picture:</strong> the face is kept (or saved, if there wasn't one).</li>
            <li><strong className="text-foreground">Unclear picture you uploaded</strong> (dark, blurry, no clear face): the face read from it is removed and the student must verify their face.</li>
            <li><strong className="text-foreground">Unclear scan the student did themselves:</strong> listed for you at the end. Nothing is changed unless you choose to clear them.</li>
          </ul>
          <Button className="h-12 rounded-full w-full" onClick={run}><ScanFace className="mr-2 h-4 w-4" /> Check {students.length} student{students.length === 1 ? "" : "s"}</Button>
          <p className="text-xs text-muted-foreground">Keep this page open. Pictures found clear are remembered, so the next check only looks at new or changed students. Photos are never deleted.</p>
        </div>
      )}
      {phase === "running" && (
        <div className="space-y-3 py-4 text-center text-sm">
          <Loader2 className="mx-auto h-8 w-8 animate-spin text-primary" />
          <p className="font-medium">Reading faces… {progress.done} of {progress.total}</p>
          <div className="h-2 overflow-hidden rounded-full bg-secondary"><div className="h-full bg-primary transition-all" style={{ width: `${progress.total ? (progress.done / progress.total) * 100 : 0}%` }} /></div>
        </div>
      )}
      {phase === "done" && (
        <div className="space-y-4 text-sm">
          <div className="grid grid-cols-2 gap-2 text-center">
            <Stat n={read} label="Clear faces" tone="ok" />
            <Stat n={needy.length} label="Face removed just now" tone={needy.length ? "warn" : "plain"} />
          </div>
          {waiting.length > 0 && (
            <details className="rounded-lg border">
              <summary className="cursor-pointer list-none px-3 py-2.5">
                <span className="font-medium">{waiting.length} student{waiting.length === 1 ? " has" : "s have"} no face on file</span>
                <span className="mt-0.5 block text-xs text-muted-foreground">Already cleared, or never scanned. Nothing more for you to do: they scan their face in Check my profile, at check-in, or with the /face link.</span>
              </summary>
              <ul className="max-h-48 divide-y overflow-y-auto border-t">
                {waiting.map((p) => <li key={p.utme} className="px-3 py-1.5 text-xs"><span className="font-medium">{p.name}</span> <span className="font-mono text-muted-foreground">{p.utme}</span></li>)}
              </ul>
            </details>
          )}
          {needy.length > 0 && (
            <>
              <p className="text-xs text-muted-foreground">These students are asked to verify their face when they open Check my profile (switch it on at the top of the Students page) and when they check in. You can also send them the <strong>/face</strong> link.</p>
              {groupProblems(needy).map(([reason, list]) => (
                <details key={reason} className="rounded-[12px] border" open={list.length <= 5}>
                  <summary className="cursor-pointer list-none px-3 py-2.5">
                    <span className="flex items-start gap-2">
                      <span className="mt-0.5 inline-flex h-5 min-w-5 shrink-0 items-center justify-center rounded-full bg-amber-100 px-1.5 text-[11px] font-bold text-amber-800 dark:bg-amber-900/40 dark:text-amber-200">{list.length}</span>
                      <span className="font-medium text-amber-800 dark:text-amber-300">{reason}</span>
                    </span>
                  </summary>
                  <ul className="max-h-48 divide-y overflow-y-auto border-t">
                    {list.map((p) => <li key={p.utme} className="px-3 py-1.5 text-xs"><span className="font-medium">{p.name}</span> <span className="font-mono text-muted-foreground">{p.utme}</span></li>)}
                  </ul>
                </details>
              ))}
              <Button variant="outline" className="h-11 rounded-full w-full" onClick={onShowNeedy}>Show them on the list</Button>
            </>
          )}
          {ownBad.length > 0 && (
            <div className="rounded-lg border border-red-200 bg-red-50 p-3 dark:border-red-900 dark:bg-red-950/30">
              <p className="font-semibold text-red-800 dark:text-red-300">{ownBad.length} student{ownBad.length === 1 ? "" : "s"} scanned {ownBad.length === 1 ? "a face" : "faces"} that {ownBad.length === 1 ? "isn't" : "aren't"} clear</p>
              <p className="mt-1 text-xs text-muted-foreground">Unclear scans cause wrong matches: other students get told their face is already registered. Clear them and these students scan again on their phone (in Check my profile, at check-in, or with the /face link). Their details and attendance stay.</p>
              <div className="mt-2 space-y-2">
                {groupProblems(ownBad).map(([reason, list]) => (
                  <details key={reason} className="rounded-lg border bg-card">
                    <summary className="cursor-pointer list-none px-3 py-2 text-xs font-medium">{list.length} · {reason}</summary>
                    <ul className="max-h-40 divide-y overflow-y-auto border-t">
                      {list.map((p) => <li key={p.utme} className="px-3 py-1.5 text-xs"><span className="font-medium">{p.name}</span> <span className="font-mono text-muted-foreground">{p.utme}</span></li>)}
                    </ul>
                  </details>
                ))}
              </div>
              <Button variant="destructive" className="mt-3 h-11 rounded-full w-full" disabled={clearing || cleared} onClick={clearOwn}>{clearing ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : null}{cleared ? "Cleared" : `Clear ${ownBad.length === 1 ? "this face" : `these ${ownBad.length} faces`} so they scan again`}</Button>
            </div>
          )}
          <Button className="h-11 rounded-full w-full" onClick={onClose}>Done</Button>
        </div>
      )}
    </Sheet>
  );
}

function Stat({ n, label, tone }: { n: number; label: string; tone: "ok" | "warn" | "plain" }) {
  const c = tone === "ok" ? "bg-accent text-primary" : tone === "warn" ? "bg-amber-50 text-amber-800 dark:bg-amber-900/20 dark:text-amber-300" : "bg-secondary/60";
  return <div className={`rounded-[14px] p-3 ${c}`}><p className="text-[22px] font-bold tabular-nums">{n}</p><p className="text-xs">{label}</p></div>;
}

function PhotoGroup({ title, hint, children }: { title: string; hint: string; children: React.ReactNode }) {
  return (
    <div className="rounded-[14px] border">
      <div className="px-3 py-2.5"><p className="font-semibold">{title}</p><p className="text-xs text-muted-foreground">{hint}</p></div>
      <div className="max-h-[50svh] divide-y overflow-y-auto border-t">{children}</div>
    </div>
  );
}

function PhotoRow({ it, byMatric, sorted, onPick, twice }: {
  it: PhotoItem; byMatric: Map<string, StudentProfile>; sorted: StudentProfile[]; onPick: (key: string, matric: string) => void; twice: boolean;
}) {
  const [everyone, setEveryone] = useState(false);
  const selRef = useRef<HTMLSelectElement>(null);
  const options = it.match.kind === "matched" ? [it.match.matric] : it.match.kind === "unsure" ? it.match.options : [];
  const label = (m: string) => { const s = byMatric.get(m); return s ? `${s.fullName}${s.department ? ` · ${s.department}` : ""}${s.hasFace ? " · has face" : ""}` : m; };
  useEffect(() => { if (everyone) selRef.current?.focus(); }, [everyone]);
  const who = personInFileName(it.entry.name);
  return (
    <div className="flex items-center gap-3 px-3 py-2">
      <Thumb entry={it.entry} />
      <div className="min-w-0 flex-1">
        <p className="truncate text-xs text-muted-foreground" title={it.entry.key}>
          {who !== it.entry.name.replace(/\.[^.]+$/, "") ? <>File says <strong className="text-foreground">{who}</strong></> : it.entry.name}
        </p>
        <select ref={selRef} value={it.pick} aria-label={`Student for ${it.entry.name}`}
          onChange={(e) => (e.target.value === SOMEONE_ELSE ? setEveryone(true) : onPick(it.entry.key, e.target.value))}
          className={`mt-1 h-9 w-full rounded-lg border bg-background px-2 text-sm ${it.pick ? "" : "text-muted-foreground"}`}>
          <option value="">Skip this photo</option>
          {everyone
            ? sorted.map((s) => <option key={s.matricNumber} value={s.matricNumber}>{label(s.matricNumber)}</option>)
            : <>
                {options.map((m) => <option key={m} value={m}>{label(m)}</option>)}
                {it.pick && !options.includes(it.pick) && <option value={it.pick}>{label(it.pick)}</option>}
                <option value={SOMEONE_ELSE}>Someone else…</option>
              </>}
        </select>
        {it.dup && !it.pick && <p className="mt-0.5 text-[11px] text-amber-700 dark:text-amber-400">Another photo was also matched to this student.</p>}
        {twice && <p className="mt-0.5 text-[11px] text-destructive">Chosen for more than one photo: only the first is saved.</p>}
      </div>
    </div>
  );
}

/** Small preview, read from the zip only when it scrolls into view. */
function Thumb({ entry }: { entry: PhotoEntry }) {
  const ref = useRef<HTMLDivElement>(null);
  const [url, setUrl] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const shows = /^image\/(jpeg|png|webp|gif|bmp)$/.test(entry.type);
  useEffect(() => {
    if (!shows || !ref.current) return;
    let made: string | null = null, gone = false;
    const io = new IntersectionObserver(async ([e]) => {
      if (!e.isIntersecting) return;
      io.disconnect();
      try {
        const bytes = await entry.load();
        if (gone) return;
        made = URL.createObjectURL(new Blob([bytes as BlobPart], { type: entry.type }));
        setUrl(made);
      } catch { setFailed(true); }
    });
    io.observe(ref.current);
    return () => { gone = true; io.disconnect(); if (made) URL.revokeObjectURL(made); };
  }, [entry, shows]);
  const tag = /pdf/.test(entry.type) ? "PDF" : /heic/.test(entry.type) ? "HEIC" : failed ? "?" : "";
  return (
    <div ref={ref} className="flex h-12 w-12 shrink-0 items-center justify-center overflow-hidden rounded-lg bg-secondary text-[10px] font-bold text-muted-foreground">
      {url ? <img src={url} alt="" className="h-full w-full object-cover" onError={() => { setUrl(null); setFailed(true); }} /> : tag}
    </div>
  );
}

function MatricPanel({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const fileRef = useRef<HTMLInputElement>(null);
  const [table, setTable] = useState<{ headers: string[]; body: string[][] } | null>(null);
  const [utmeCol, setUtmeCol] = useState(-1);
  const [matricCol, setMatricCol] = useState(-1);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ updated: number; problems: MatricProblem[] } | null>(null);

  async function pick(f: File | undefined) {
    if (!f) return;
    try {
      const rows = await readCsvFile(f);
      const t = readTable(rows, ["utme", "matric"]);
      setTable({ headers: t.headers, body: t.body });
      setUtmeCol(t.cols.utme); setMatricCol(t.cols.matric);
    } catch (e) { toast.error(e instanceof Error ? e.message : "Couldn't read that file."); }
    finally { if (fileRef.current) fileRef.current.value = ""; }
  }

  const pairs = useMemo(() => {
    if (!table || utmeCol < 0 || matricCol < 0 || utmeCol === matricCol) return [];
    return table.body.map((r) => ({ utme: cleanId(r[utmeCol] ?? ""), matric: (r[matricCol] ?? "").trim() })).filter((p) => p.utme && p.matric);
  }, [table, utmeCol, matricCol]);

  async function save() {
    if (!pairs.length) return;
    setBusy(true);
    try {
      let updated = 0; const problems: MatricProblem[] = [];
      for (let i = 0; i < pairs.length; i += 200) {
        const r = await setMatricNumbers(pairs.slice(i, i + 200), "csv");
        updated += r.updated; problems.push(...r.problems);
      }
      setResult({ updated, problems }); onDone();
    } catch (e) { toast.error(friendlyError(e, "Couldn't save the matric numbers.")); }
    finally { setBusy(false); }
  }

  const colSelect = (label: string, value: number, set: (n: number) => void) => (
    <label className="block">
      <span className="text-xs font-medium">{label} *</span>
      <select value={value} onChange={(e) => set(Number(e.target.value))} className="mt-1 h-10 w-full rounded-lg border bg-background px-2 text-sm">
        <option value={-1}>— Choose the column —</option>
        {table?.headers.map((h, i) => <option key={i} value={i}>{h.trim() || `Column ${i + 1}`}{table.body[0]?.[i] ? ` (e.g. ${table.body[0][i].trim().slice(0, 20)})` : ""}</option>)}
      </select>
    </label>
  );

  return (
    <Sheet title="Upload matric numbers" onClose={onClose}>
      {!table && (
        <div className="space-y-4 text-sm">
          <p>Got the matric list from the department? Upload it as a CSV with each student's <strong>UTME (JAMB) reg number</strong> and <strong>matric number</strong>. Any headings work: you pick the columns next. Each student gets their matric number at once; their past attendance moves with them.</p>
          <pre className="overflow-x-auto rounded-lg bg-secondary p-3 text-xs">UTME reg number,Matric number{"\n"}202412345678AB,CSC/2024/031</pre>
          <input ref={fileRef} type="file" accept=".csv,text/csv,.txt" className="hidden" onChange={(e) => pick(e.target.files?.[0])} />
          <Button className="h-12 rounded-full w-full" onClick={() => fileRef.current?.click()}><Upload className="mr-2 h-4 w-4" /> Choose CSV file</Button>
          <p className="text-xs text-muted-foreground">Have an Excel file? In Excel: File → Save As → CSV. In Google Sheets: File → Download → Comma-separated values.</p>
        </div>
      )}
      {table && !result && (
        <div className="space-y-4 text-sm">
          <p className="text-muted-foreground">{table.body.length} rows found. Check each box points at the right column.</p>
          <div className="grid gap-3 sm:grid-cols-2">
            {colSelect("UTME / JAMB reg number", utmeCol, setUtmeCol)}
            {colSelect("Matric number", matricCol, setMatricCol)}
          </div>
          {utmeCol >= 0 && matricCol >= 0 && utmeCol === matricCol && <p className="text-amber-700 dark:text-amber-300">Pick two different columns.</p>}
          {pairs[0] ? (
            <div className="rounded-lg bg-secondary/60 p-3 text-xs">
              <p className="font-semibold">First student</p>
              <p className="mt-1 break-all font-mono">{pairs[0].utme} → {pairs[0].matric}</p>
            </div>
          ) : (utmeCol >= 0 && matricCol >= 0 && utmeCol !== matricCol) && (
            <p className="text-amber-700 dark:text-amber-300">No rows have both numbers in these columns. Check the columns you picked.</p>
          )}
          <div className="flex gap-2">
            <Button variant="ghost" className="h-11" onClick={() => setTable(null)}>Back</Button>
            <Button className="h-11 rounded-full flex-1" onClick={save} disabled={busy || pairs.length === 0}>{busy ? <Loader2 className="h-4 w-4 animate-spin" /> : `Save ${pairs.length} matric numbers`}</Button>
          </div>
        </div>
      )}
      {result && (
        <div className="space-y-4 text-sm">
          <p className="rounded-lg bg-accent p-3 font-medium text-primary">{result.updated} students now have a matric number.</p>
          {result.problems.length > 0 && (
            <ul className="max-h-64 divide-y overflow-y-auto rounded-lg border">
              {result.problems.map((p, i) => <li key={i} className="px-3 py-2"><span className="font-mono text-xs">{p.utme} → {p.matric}</span><br /><span className="text-xs text-amber-700 dark:text-amber-300">{matricErrorText(p.error)}</span></li>)}
            </ul>
          )}
          <Button className="h-11 rounded-full w-full" onClick={onClose}>Done</Button>
        </div>
      )}
    </Sheet>
  );
}

function Num({ n }: { n: number }) {
  return <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-foreground text-xs font-bold text-background">{n}</span>;
}
