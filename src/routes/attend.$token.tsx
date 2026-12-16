import { createFileRoute, Link } from "@tanstack/react-router";
import { studentError } from "@/lib/friendly-error";
import { useEffect, useMemo, useRef, useState } from "react";
import { PhotoReminder } from "@/components/ProfilePhoto";
import { FaceHelpAsk } from "@/components/FaceHelpAsk";
import { borrowCheckIn, MAX_BORROW, type BorrowFail } from "@/lib/borrow-checkin-server";
import {
  CheckCircle2, XCircle, Loader2, ArrowLeft, ArrowRight, MapPin, ChevronDown, KeyRound, Copy, RotateCcw,
  ScanFace, IdCard, X, Users,
} from "lucide-react";
import { AnimatePresence, motion } from "framer-motion";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from "@/components/ui/select";
import {
  fetchLinkOrUnknown,
  fetchStudentProfile,
  createHelpRequest,
  getHelpRequest,
  type SubmitAttendanceInput,
  type SubmitAttendanceResult,
  fetchMyClassCode,
  getStudentCode,
  lookupStudentRemote,
  getRegisteredMatric,
  submitAttendance,
  CheckInError,
  parseCheckInError,
  type StudentProfile,
  getDeviceId,
  claimRoomPass,
  addMyMatric,
  looksLikeUtme,
  UTME_NOT_MATRIC,
  hasMarkedAttendanceForCourseToday,
  hasDeviceMarkedAttendanceToday,
  hasDeviceMarkedAttendanceTodayRemote,
  isLinkValid,
  loadSettings,
  todayKey,
  markClassCodeUsed,
  isAnywhereLink,
  type AttendanceLink,
  type Gender,
} from "@/lib/attendance-store";
import {
  getCurrentPosition, startGpsSampler, restartGpsSampler, getFusedFix, getSamplerStats, getSamplerAgeMs, getSamplerError, waitForFix,
  type Coords,
} from "@/lib/geo";
import { CheckInErrorScreen } from "@/components/CheckInErrorScreen";
import { RoomProofSheet } from "@/components/RoomProofSheet";
import { QrCode } from "@/components/QrCode";
import { uploadCheckinPhoto, withTimeout, shrinkInlinePhoto } from "@/lib/checkin-photos";
import { analyseFace, faceDistance, FACE_MATCH_THRESHOLD, frameJpeg, preloadFaceModels } from "@/lib/face";
import { attachServerFace, checkServerFace } from "@/lib/face-server";
import { StampedSelfie, type GpsStats } from "@/components/StampedSelfie";
import type { StampInfo } from "@/lib/photo-stamp";

export const Route = createFileRoute("/attend/$token")({
  head: () => ({
    meta: [
      { title: "Mark attendance — Attendly" },
      { name: "description", content: "Use your lecturer's attendance link to mark yourself present." },
    ],
  }),
  component: AttendTokenPage,
});

// ── Types & empty form ────────────────────────────────────────────────────────
type Form = {
  fullName: string;
  matricNumber: string;
  department: string;
  phone: string;
  level: string;
  gender: Gender | "";
};

const empty: Form = {
  fullName: "", matricNumber: "", department: "", phone: "", level: "", gender: "",
};

// ── Status banner ─────────────────────────────────────────────────────────────
function Banner({
  tone,
  title,
  children,
}: {
  tone: "ok" | "warn" | "error";
  title: string;
  children: React.ReactNode;
}) {
  const colours = {
    ok:    "border-[color:var(--color-success)]/30 bg-[color:var(--color-success)]/8 text-[color:var(--color-success)]",
    warn:  "border-amber-400/30 bg-amber-400/8 text-amber-700 dark:text-amber-400",
    error: "border-destructive/30 bg-destructive/8 text-destructive",
  };
  const Icon = tone === "ok" ? CheckCircle2 : XCircle;
  return (
    <div className={`flex gap-3 rounded-xl border p-3 text-sm ${colours[tone]}`}>
      <Icon className="mt-0.5 h-4 w-4 shrink-0" />
      <div>
        <p className="font-semibold leading-none">{title}</p>
        <p className="mt-1 text-xs opacity-80">{children}</p>
      </div>
    </div>
  );
}

function Field({ label, className, children }: { label: string; className?: string; children: React.ReactNode }) {
  return (
    <div className={className}>
      <Label className="text-sm">{label}</Label>
      <div className="mt-1">{children}</div>
    </div>
  );
}

// ── Main page component ───────────────────────────────────────────────────────
function AttendTokenPage() {
  const { token } = Route.useParams();

  const [link, setLink]             = useState<AttendanceLink | null | "loading">("loading");
  // When this phone's turn comes (big classes are let in a group at a time); null = no wait
  const [turnAt, setTurnAt] = useState<number | null>(null);
  const [form, setForm]             = useState<Form>(empty);
  const [deptManual, setDeptManual] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [done, setDone]             = useState(false);
  // The class code assigned to this student after successful submission
  const [assignedCode, setAssignedCode] = useState<string | null>(null);
  const [copied, setCopied]         = useState(false);
  // Device-level block: set to true if this phone already submitted today
  const [deviceBlocked, setDeviceBlocked] = useState(false);
  // Checking in a friend whose own phone isn't working (this phone already checked in)
  const [friend, setFriend] = useState(false);
  // Live stamped selfie (required before submit)
  const [photo, setPhoto] = useState<TakenPhoto | null>(null);
  // Registered profile for the typed matric (details come from it, not the form)
  const [profile, setProfile] = useState<StudentProfile | null>(null);
  const [profileLoading, setProfileLoading] = useState(false);
  // Not registered, but signed a class before: details found from that record
  const [pastMatch, setPastMatch] = useState<{ fullName: string; level: string } | null>(null);
  // The student's personal class code (only returned on their own phone)
  const [myCode, setMyCode] = useState<string | null>(null);
  const [codeCopied, setCodeCopied] = useState(false);
  // The form is three short screens: you → live selfie → class code
  const [stage, setStage] = useState<1 | 2 | 3>(1);
  // GPS help: the lecturer scans a code on this phone
  const lastInputRef = useRef<SubmitAttendanceInput | null>(null);
  // Upload the selfie as soon as it's taken, so submitting stays instant
  const uploadRef = useRef<{ dataUrl: string; job: Promise<{ photo: string; photoThumb: string } | null> } | null>(null);
  const [helpId, setHelpId] = useState<string | null>(null);
  const [helpState, setHelpState] = useState<"waiting" | "declined" | "expired" | "failed">("waiting");
  const [helpBusy, setHelpBusy] = useState(false);
  // Face comparison of the selfie against the registered face
  // server: the face server's verdict, when it answered (it overrides the phone's for display)
  const [face, setFace] = useState<{ state: "checking" | "match" | "mismatch" | "noface"; distance?: number; server?: boolean } | null>(null);
  const [roomCode, setRoomCode] = useState("");
  // Set when the student scanned the projector QR: the code is filled in for them
  const [roomPass, setRoomPass] = useState<string | null>(null);
  const [qrCode] = useState(() => {
    if (typeof window === "undefined") return "";
    const c = new URLSearchParams(window.location.hash.slice(1)).get("c") ?? "";
    return c.toUpperCase().replace(/[^A-Z2-9]/g, "").slice(0, 4);
  });
  // Set when the server refuses the check-in; shows a full-screen explanation
  const [failure, setFailure] = useState<CheckInError | null>(null);
  // The phone's location wasn't clear enough on its own: ask for the code on the lecturer's screen (a step, not an error)
  const [proofNeeded, setProofNeeded] = useState(false);
  // What the wait is for while a check-in is being sent ("Saving…" when null)
  const [busyNote, setBusyNote] = useState<string | null>(null);
  // Trying again from an error screen: a plain waiting screen instead of the form
  const [resending, setResending] = useState(false);
  // A pass claimed for a typed projector code, so a retry doesn't fail because the code has changed
  const heldPassRef = useRef<string | null>(null);
  // The pass already claimed on the "One more step" screen, reused if sending fails and the student confirms again
  const proofPassRef = useRef<{ code: string; pass: string } | null>(null);
  // Location read straight from the phone when it was switched on after the page opened
  const lateFixRef = useRef<Coords | null>(null);

  const pollRef = useRef<ReturnType<typeof setInterval> | null>(null);

  // The phone starts reading its location while the student fills in their details, and keeps going until they submit
  useEffect(() => startGpsSampler(), []);
  useEffect(() => { preloadFaceModels(); }, []); // face files download while the student types
  useEffect(() => {
    let cancelled = false;
    let loadedOnce = false;
    let retry: ReturnType<typeof setTimeout> | null = null;
    let entered = false;
    let turnTimer: ReturnType<typeof setTimeout> | null = null;

    async function loadLink() {
      const l = await fetchLinkOrUnknown(token);
      if (cancelled) return;
      if (l === undefined) {
        // Couldn't check (database busy): keep what's on screen; a first load tries again shortly
        if (!loadedOnce) retry = setTimeout(loadLink, 8000 + Math.random() * 6000);
        return;
      }
      loadedOnce = true;
      // Big classes: phones are let in a group at a time, so they don't all hit the database together
      const wait = !entered && l && l.isActive ? entryWaitMs(l, getDeviceId()) : 0;
      if (wait > 0) {
        setTurnAt(Date.now() + wait);
        if (!turnTimer) turnTimer = setTimeout(() => { turnTimer = null; entered = true; if (!cancelled) { setTurnAt(null); loadLink(); } }, wait);
        return;
      }
      entered = true;
      setTurnAt(null);
      setLink(l);
    }

    loadLink();
    // Looks again every 30 s (a closed link is also refused by the server when submitting)
    pollRef.current = setInterval(loadLink, 30_000);
    return () => {
      cancelled = true;
      if (retry) clearTimeout(retry);
      if (turnTimer) clearTimeout(turnTimer);
      if (pollRef.current) clearInterval(pollRef.current);
    };
  }, [token]);

  const settings = useMemo(() => loadSettings(), []);
  const deviceId = useMemo(() => getDeviceId(), []);

  // Prefill the matric registered on this phone
  useEffect(() => {
    const m = getRegisteredMatric();
    if (m) setForm((f) => (f.matricNumber ? f : { ...f, matricNumber: m }));
  }, []);

  // Look up the registered profile as the matric is typed (debounced)
  useEffect(() => {
    const m = form.matricNumber.trim();
    if (m.length < 5) { setProfile(null); setPastMatch(null); setMyCode(null); setProfileLoading(false); return; }
    let cancelled = false;
    setProfileLoading(true);
    const t = setTimeout(async () => {
      fetchMyClassCode(m).catch(() => null).then((c) => { if (!cancelled) setMyCode(c ?? getStudentCode(m)); });
      const p = await fetchStudentProfile(m).catch(() => null);
      if (cancelled) return;
      setProfile(p);
      if (p) {
        setPastMatch(null);
        setProfileLoading(false);
        preloadFaceModels(); // ready by the time the selfie is taken
        setForm((f) => ({ ...f, fullName: p.fullName, department: p.department, phone: p.phone, level: p.level, gender: p.gender }));
        return;
      }
      // Not registered: fill in what we know from a class they signed before
      const past = await lookupStudentRemote(m).catch(() => null);
      if (cancelled) return;
      setProfileLoading(false);
      setPastMatch(past ? { fullName: past.fullName, level: past.level } : null);
      if (past) setForm((f) => ({ ...f, fullName: f.fullName || past.fullName, level: f.level || past.level }));
    }, 450);
    return () => { cancelled = true; clearTimeout(t); };
  }, [form.matricNumber]);

  useEffect(() => {
    if (photo && uploadRef.current?.dataUrl !== photo.dataUrl) {
      uploadRef.current = { dataUrl: photo.dataUrl, job: uploadCheckinPhoto(photo.dataUrl, token) };
    }
  }, [photo]);

  // The projector code step only appears when the lecturer switched it on for this link
  const needsCode = Boolean(link && link !== "loading" && link.requireRoomCode);
  const totalSteps = needsCode && !roomPass ? 3 : 2;

  // Scanned QR: swap its live code for a pass straight away (the code changes every 30 s).
  // Done for every link: the pass also covers a phone whose location is unclear indoors.
  // Tried once only: the scanned code is long out of date by the time anything is retried.
  const qrTriedRef = useRef(false);
  useEffect(() => {
    if (!qrCode || qrTriedRef.current) return;
    qrTriedRef.current = true;
    claimRoomPass(token, qrCode, deviceId).then((pass) => {
      if (pass) setRoomPass(pass);
      else setRoomCode("");
      try { history.replaceState(null, "", window.location.pathname + window.location.search); } catch { /* ignore */ }
    });
  }, [qrCode, token, deviceId]);

  function goNext(e: React.FormEvent) {
    e.preventDefault();
    if (stage === 1) {
      if (form.matricNumber.trim().length < 5) return toast.error("Enter your matric number.");
      if (profileLoading) return toast.error("One moment, we're still finding your details.");
      if (!profile) {
        if (!form.fullName.trim()) return toast.error("Enter your full name.");
        if (!form.department.trim()) return toast.error("Enter your department.");
        if (!form.level) return toast.error("Choose your level.");
        if (!form.gender) return toast.error("Choose your gender.");
      }
      setStage(2);
    } else if (stage === 2) {
      if (!photo) return toast.error("Take your live photo first.");
      if (!needsCode || roomPass) { void onSubmit(e); return; }
      setStage(3);
    }
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  function copyMyCode(code: string) {
    navigator.clipboard?.writeText(code).then(() => { setCodeCopied(true); setTimeout(() => setCodeCopied(false), 2000); }).catch(() => {});
  }

  // Read the selfie's face once it's taken: compared with the registered face
  // here, and sent to the server so one face can't check in under two names
  const selfieDescRef = useRef<number[] | null>(null);
  const selfieJobRef = useRef<Promise<unknown> | null>(null);
  // The selfie as a full-frame JPEG for the face server (sent again after the check-in is saved)
  const serverImageRef = useRef<string | null>(null);
  useEffect(() => {
    selfieDescRef.current = null;
    serverImageRef.current = null;
    if (!photo) { setFace(null); return; }
    try { serverImageRef.current = frameJpeg(photo.frame); } catch { /* phone reader only */ }
    const hasFace = !!profile && profile.descriptor.length === 128;
    // On a friend's phone both checks must agree: either one saying "no" wins.
    const strict = friend;
    let phoneOk: boolean | null = null;
    let serverSays: "match" | "mismatch" | null = null;
    const strictState = (): "checking" | "match" | "mismatch" =>
      phoneOk === false || serverSays === "mismatch" ? "mismatch" : phoneOk ? "match" : "checking";
    let cancelled = false;
    if (hasFace) setFace({ state: "checking" }); else setFace(null);
    selfieJobRef.current = analyseFace(photo.frame, { withDescriptor: true })
      .then((f) => {
        if (cancelled) return;
        if (!f || f.descriptor.length !== 128) { if (hasFace) setFace({ state: "noface" }); return; }
        selfieDescRef.current = Array.from(f.descriptor);
        if (!hasFace) return;
        const d = faceDistance(f.descriptor, profile!.descriptor);
        phoneOk = d <= FACE_MATCH_THRESHOLD;
        if (strict) { setFace((cur) => ({ state: strictState(), distance: d, server: cur?.server })); return; }
        setFace((cur) => cur?.server ? { ...cur, distance: d } : { state: phoneOk ? "match" : "mismatch", distance: d });
      })
      .catch(() => { if (!cancelled && hasFace) setFace((cur) => cur?.server ? cur : { state: "noface" }); });
    // Second opinion from our face server. If it's asleep or slow, the phone's answer stands.
    const img = serverImageRef.current;
    if (hasFace && img) {
      checkServerFace({ data: { id: profile!.matricNumber, image: img } })
        .then((s) => {
          if (cancelled || (s.status !== "match" && s.status !== "mismatch")) return;
          serverSays = s.status;
          setFace((cur) => ({ state: strict ? strictState() : s.status as "match" | "mismatch", distance: cur?.distance, server: true }));
        })
        .catch(() => null);
    }
    return () => { cancelled = true; };
  }, [photo, profile, friend]);

  // ── Device-level duplicate check (runs once link is known) ─────────────────
  useEffect(() => {
    if (!link || link === "loading" || friend) return;
    const today = todayKey();

    // 1. Fast local check
    if (hasDeviceMarkedAttendanceToday(deviceId, link.courseCode, today)) {
      setDeviceBlocked(true);
      return;
    }
    // 2. Authoritative remote check (in case localStorage was cleared)
    hasDeviceMarkedAttendanceTodayRemote(deviceId, link.courseCode, today).then((blocked) => {
      if (blocked) setDeviceBlocked(true);
    });
  }, [link, deviceId, friend]);

  // Matric-level duplicate check (live as user types)
  const alreadyMarked = useMemo(() => {
    if (!link || link === "loading") return false;
    const today = todayKey();
    return hasMarkedAttendanceForCourseToday(form.matricNumber.trim(), link.courseCode, today);
  }, [link, form.matricNumber]);

  const now    = new Date();
  const isValid = link && link !== "loading" && isLinkValid(link, now);

  const update = <K extends keyof Form>(k: K, v: Form[K]) =>
    setForm((f) => ({ ...f, [k]: v }));

  // ── Submit ─────────────────────────────────────────────────────────────────
  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (submitting) return;
    if (!link || link === "loading") return;
    if (!isLinkValid(link, new Date())) return toast.error("This link is no longer valid.");

    if (!form.matricNumber.trim()) return toast.error("Please enter your matric number.");
    if (!profile) {
      if (!form.fullName.trim())     return toast.error("Please enter your full name.");
      if (!form.department.trim())   return toast.error("Please enter your department.");
      if (!form.phone.trim())        return toast.error("Please enter your phone number.");
      if (!form.level)               return toast.error("Please select your level.");
      if (!form.gender)              return toast.error("Please select your gender.");
    }
    if (profile && face?.state === "checking") return toast.error("Still checking your face — one moment.");
    if (profile && face?.state === "noface")   return toast.error("No face found in your photo. Retake it facing the light.");
    if (!photo)                    return toast.error("Please take your live photo first.");
    if (Date.now() - photo.info.takenAt.getTime() > 5 * 60_000)
      return toast.error("Your photo is older than 5 minutes. Please retake it.");
    if (needsCode && !roomPass && roomCode.trim().length !== 4) return toast.error("Enter the 4-character room code from the projector.");

    const today = todayKey();

    // On a friend's phone the face must match: there is no "submit anyway"
    if (friend) {
      if (!profile) return toast.error("Your number must be on your lecturer's list to check in on a friend's phone.");
      if (profile.descriptor.length !== 128) return toast.error("You haven't added your face yet, so you can't check in on a friend's phone. Use your own phone or see your lecturer.");
      if (face?.state !== "match") return toast.error("Your face must match your saved face to check in on a friend's phone. Retake the photo in better light.");
      if (!serverImageRef.current) return toast.error("Please retake your photo.");
    }

    // Fast local checks (the server repeats them authoritatively)
    if (!friend && hasDeviceMarkedAttendanceToday(deviceId, link.courseCode, today)) {
      setDeviceBlocked(true);
      return toast.error("This phone has already been used to mark attendance for this course today.");
    }
    if (hasMarkedAttendanceForCourseToday(form.matricNumber.trim(), link.courseCode, today)) {
      return toast.error(`You've already marked attendance for ${link.courseCode} today.`);
    }

    setSubmitting(true);
    try {
      await settleLocation();
      await attempt();
    } finally {
      setSubmitting(false);
      setBusyNote(null);
    }
  }

  const photoTooOld = () => !photo || Date.now() - photo.info.takenAt.getTime() > 5 * 60_000;

  /** Give the phone a moment when it has only just started reading its location. */
  async function settleLocation() {
    // Location refused when the page opened and allowed since: the old GPS watch is dead, so start a new one
    restartGpsSampler();
    if (getSamplerStats().n >= 3 && getSamplerAgeMs() >= 6000) return;
    setBusyNote("Confirming your location…");
    const fix = await waitForFix();
    if (fix || photo?.pos?.source === "gps" || getSamplerError() !== 1) return;
    // Location was switched on after the page first asked for it: ask the phone once more, directly
    const late = await getCurrentPosition({ timeout: 8000 }).catch(() => null);
    lateFixRef.current = late && late.source === "gps" ? late : null;
  }

  /** Build the check-in from the form, the photo and the phone's location right now, and send it. */
  async function send(extra?: { roomPass?: string }): Promise<SubmitAttendanceResult> {
    if (!photo) throw new Error("Take your live photo first.");
    // Where the phone is now (all readings since the page opened), not where it was when the photo was taken.
    // The rough network position is only ever stamped on the photo; it is never sent.
    // A link open from anywhere doesn't check the distance, so any reading the phone has will do.
    const anywhere = link !== "loading" && isAnywhereLink(link);
    const pos = getFusedFix() ?? (photo.pos?.source === "gps" ? photo.pos : lateFixRef.current) ?? (anywhere ? photo.pos ?? null : null);
    if (anywhere && !pos) throw new SayError("Turn on your phone's location, then try again. Your live photo needs it.");
    const stored = uploadRef.current?.dataUrl === photo.dataUrl ? await withTimeout(uploadRef.current.job, 8000) : null;
    // The selfie's face reading is usually done by now; wait a moment if not
    if (!selfieDescRef.current && selfieJobRef.current) await withTimeout(selfieJobRef.current, 4000).catch(() => null);
    const input: SubmitAttendanceInput = {
      id: crypto.randomUUID(),
      token,
      deviceId,
      fullName: form.fullName.trim(),
      matricNumber: form.matricNumber.trim().toUpperCase(),
      department: form.department.trim(),
      phone: form.phone.trim(),
      level: form.level,
      gender: form.gender as Gender,
      topic: settings.topic || "",
      sessionId: settings.activeSessionId || "",
      roomCode: needsCode ? roomCode.trim().toUpperCase() : "",
      roomPass: extra?.roomPass ?? roomPass ?? heldPassRef.current,
      lat: pos ? pos.lat : null,
      lng: pos ? pos.lng : null,
      // Anywhere links: a rough reading is fine, so it isn't refused for being rough
      accuracy: pos ? (anywhere ? Math.min(pos.accuracy ?? 100, 100) : pos.accuracy ?? null) : null,
      faceDistance: face?.distance ?? null,
      faceDescriptor: selfieDescRef.current,
      gps: getSamplerStats(),
      customFields: {
        photo: stored?.photo ?? await shrinkInlinePhoto(photo.dataUrl),
        ...(stored ? { photoThumb: stored.photoThumb } : {}),
        photoAddress: photo.info.address,
        photoTemperatureC: photo.info.temperatureC != null ? String(photo.info.temperatureC) : "",
        photoWeather: photo.info.weather,
        photoTakenAt: photo.info.takenAt.toISOString(),
        ...(anywhere && pos ? { gpsAccuracyReal: String(Math.round(pos.accuracy ?? 0)) } : {}),
      },
    };
    lastInputRef.current = input;
    setBusyNote(null);
    const saved = friend ? await sendForFriend(input) : await submitAttendance(input);
    // Face server: check the saved selfie and note the result on the record (background, never blocks)
    if (serverImageRef.current) void attachServerFace({ data: { recordId: saved.id, image: serverImageRef.current } }).catch(() => null);
    return saved;
  }

  /** Friend's phone: the server checks the face strictly, then sends the check-in under its own phone slot. */
  async function sendForFriend(input: SubmitAttendanceInput): Promise<SubmitAttendanceResult> {
    if (!input.faceDescriptor || !serverImageRef.current) throw new BorrowError(BORROW_FAIL.no_match);
    const r = await borrowCheckIn({ data: { input: { ...input, faceDescriptor: input.faceDescriptor }, owner: deviceId, image: serverImageRef.current } });
    if (r.ok) return { id: r.id, distance: r.distance, classCode: r.classCode, dayKey: r.dayKey, submittedAt: r.submittedAt } as SubmitAttendanceResult;
    if (r.reason === "refused") throw parseCheckInError(r.raw);
    throw new BorrowError(BORROW_FAIL[r.reason]);
  }

  /** Start over for a friend on this phone (keeps the class and this phone's room pass). */
  function checkInFriend() {
    setFriend(true);
    setDone(false); setDeviceBlocked(false); setFailure(null); setProofNeeded(false);
    setForm(empty); setProfile(null); setPastMatch(null); setMyCode(null);
    setPhoto(null); setFace(null); setAssignedCode(null); setStage(1);
    lastInputRef.current = null;
    window.scrollTo({ top: 0 });
  }

  /**
   * The server just accepted the typed projector code but not the location. Swap the
   * code for a pass now, because the code will have changed by the time we send again.
   */
  async function holdTypedCode() {
    if (!needsCode || roomPass || heldPassRef.current || roomCode.trim().length !== 4) return;
    const pass = await claimRoomPass(token, roomCode.trim().toUpperCase(), deviceId);
    if (pass) heldPassRef.current = pass;
  }

  /**
   * Send the check-in and act on the answer. Returns:
   * "saved" (done), "need_code" (the "One more step" screen is showing),
   * "refused" (an explanation screen is showing) or "offline" (a message was shown).
   */
  async function attempt(extra?: { roomPass?: string }, resample = true): Promise<"saved" | "need_code" | "refused" | "offline"> {
    let heldCode = false;
    try {
      let result: SubmitAttendanceResult;
      try {
        result = await send(extra);
      } catch (err) {
        // A doubtful location often settles by itself: read it for 10 more seconds and send once more, quietly.
        // (weak_gps and a numbered out_of_range are what the older server says in the same situation.)
        const doubtful = err instanceof CheckInError
          && (err.code === "need_room_code" || err.code === "weak_gps" || (err.code === "out_of_range" && !err.far));
        if (!doubtful || !resample) throw err;
        setBusyNote("Confirming your location…");
        heldCode = true;
        await Promise.all([waitForFix({ minMs: 10_000, maxMs: 10_000 }), holdTypedCode()]);
        result = await send(extra);
      }
      if (result.classCode) {
        markClassCodeUsed(form.matricNumber.trim());
        setAssignedCode(result.classCode);
      }
      setProofNeeded(false);
      setDone(true);
      toast.success("Attendance marked successfully!");
      return "saved";
    } catch (err) {
      if (err instanceof BorrowError || err instanceof SayError) {
        toast.error(err.message, { duration: 12000 });
        return "refused";
      }
      if (err instanceof CheckInError) {
        if (err.code === "need_room_code") {
          // Not an error: the photo and details are kept and the student adds the code on the lecturer's screen
          setProofNeeded(true);
          return "need_code";
        }
        setProofNeeded(false);
        if (err.code === "duplicate_device") setDeviceBlocked(true);
        else setFailure(err);
        if (!heldCode && (err.code === "weak_gps" || err.code === "out_of_range" || err.code === "no_gps")) void holdTypedCode();
        return "refused";
      }
      toast.error(studentError(err, "We couldn't save your attendance. Check your internet and try again."));
      return "offline";
    }
  }

  /** "One more step": swap the code on the lecturer's screen for a pass and send again. False = wrong code. */
  async function confirmRoomCode(code: string): Promise<boolean> {
    const pass = proofPassRef.current?.code === code ? proofPassRef.current.pass : await claimRoomPass(token, code, deviceId);
    if (!pass) {
      if (typeof navigator !== "undefined" && navigator.onLine === false) {
        toast.error("You're offline. Check your internet and try again.");
        return true;
      }
      return false;
    }
    proofPassRef.current = { code, pass };
    setRoomPass(pass);
    setSubmitting(true);
    try {
      const outcome = await attempt({ roomPass: pass }, false);
      if (outcome === "need_code") proofPassRef.current = null;
      return outcome !== "need_code";
    } finally {
      setSubmitting(false);
      setBusyNote(null);
    }
  }

  /**
   * Location trouble: the photo and details are kept, so read the location again and send straight away.
   * Returns what attempt() returns.
   */
  async function resend() {
    setResending(true);
    setSubmitting(true);
    setBusyNote("Confirming your location…");
    try {
      lateFixRef.current = null;
      await settleLocation();
      return await attempt(undefined, false);
    } finally {
      setResending(false);
      setSubmitting(false);
      setBusyNote(null);
    }
  }

  function retryAfterFailure() {
    const code = failure?.code;
    setFailure(null);
    // A wrong code only needs a new code
    if (code === "wrong_code") {
      heldPassRef.current = null;
      setRoomPass(null);
      setRoomCode("");
      setStage(3);
      return;
    }
    // The location is read again when sending, so the photo is kept until it is 5 minutes old
    if (photoTooOld()) {
      if (photo) toast.error("Your photo is older than 5 minutes. Please retake it.");
      setPhoto(null); setFace(null); setRoomCode(""); setStage(2);
      return;
    }
    const typedCodeGone = needsCode && !roomPass && !heldPassRef.current;
    if ((code === "weak_gps" || code === "out_of_range" || code === "no_gps") && !typedCodeGone) {
      void resend();
      return;
    }
    // The projector code has changed since it was typed: ask for the one showing now
    setRoomCode("");
    setStage(typedCodeGone ? 3 : 2);
  }

  function copyCode() {
    if (!assignedCode) return;
    navigator.clipboard.writeText(assignedCode).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    });
  }

  // ── Loading ────────────────────────────────────────────────────────────────
  if (link === "loading") {
    if (turnAt) return <TurnWait at={turnAt} />;
    return (
      <div className="flex min-h-screen items-center justify-center bg-gradient-hero">
        <Loader2 className="h-8 w-8 animate-spin text-muted-foreground" />
      </div>
    );
  }

  // ── Device-blocked screen ──────────────────────────────────────────────────
  if (deviceBlocked) {
    return (
      <div className="min-h-screen bg-gradient-hero">
        <div className="mx-auto max-w-md px-4 py-16 text-center sm:px-6 sm:py-24">
          <div className="mx-auto flex h-16 w-16 items-center justify-center rounded-full bg-amber-100 dark:bg-amber-900/30">
            <XCircle className="h-8 w-8 text-amber-600 dark:text-amber-400" />
          </div>
          <h1 className="mt-6 text-2xl font-bold sm:text-3xl">Already submitted</h1>
          <p className="mt-3 text-sm text-muted-foreground sm:text-base">
            This phone has already been used to mark attendance for{" "}
            <span className="font-semibold text-foreground">
              {link ? (link as AttendanceLink).courseCode : "this course"}
            </span>{" "}
            today. Only one submission per device per course per day is allowed.
          </p>
          <p className="mt-2 text-xs text-muted-foreground">
            If you believe this is a mistake, contact your lecturer.
          </p>
          <FriendButton onClick={checkInFriend} className="mt-8" />
          <Button asChild className="mt-3 w-full sm:w-auto" variant="outline">
            <Link to="/">Back to home</Link>
          </Button>
        </div>
      </div>
    );
  }

  // ── Server refused the check-in ────────────────────────────────────────────
  async function askHelp(reason: string) {
    const input = lastInputRef.current;
    if (!input) return;
    setHelpBusy(true);
    const r = await createHelpRequest(input, reason);
    setHelpBusy(false);
    if ("error" in r) {
      toast.error(r.error === "not_configured" ? "GPS help isn't switched on yet. Please tell your lecturer." : r.error === "closed" ? "This check-in has closed." : "We couldn't reach the server. Check your connection and try again.");
      return;
    }
    setHelpState("waiting");
    setHelpId(r.id);
  }

  if (helpId) {
    return (
      <HelpQrScreen id={helpId} state={helpState} courseCode={link ? (link as AttendanceLink).courseCode : ""}
        onState={setHelpState}
        onApproved={(res) => {
          if (res?.classCode) { markClassCodeUsed(form.matricNumber.trim()); setAssignedCode(res.classCode); }
          // GPS-help check-ins are saved when the lecturer scans: give them the face server's check too
          if (res?.id && serverImageRef.current) void attachServerFace({ data: { recordId: res.id, image: serverImageRef.current } }).catch(() => null);
          setHelpId(null); setFailure(null); setProofNeeded(false); setDone(true);
          toast.success("Your lecturer confirmed you. Attendance marked!");
        }}
        onCancel={() => setHelpId(null)} />
    );
  }

  if (failure) {
    const reason = failure.code + (failure.meters != null ? `:${failure.meters}` : "");
    return <CheckInErrorScreen error={failure} courseCode={link ? (link as AttendanceLink).courseCode : "this course"} onRetry={retryAfterFailure}
      onAskHelp={lastInputRef.current && !helpBusy ? () => askHelp(reason) : undefined} />;
  }

  // ── Success / done screen ──────────────────────────────────────────────────
  if (done) {
    return (
      <div className="min-h-screen bg-gradient-hero">
        <div className="mx-auto max-w-md px-4 py-16 sm:px-6 sm:py-24">
          <div className="text-center">
            <div className="mx-auto flex h-16 w-16 items-center justify-center rounded-full bg-gradient-primary text-primary-foreground shadow-glow">
              <CheckCircle2 className="h-8 w-8" />
            </div>
            <h1 className="mt-6 text-2xl font-bold sm:text-3xl">{friend ? `${form.fullName.split(" ")[0] || "Your friend"} is checked in!` : "You're checked in!"}</h1>
            <p className="mt-2 text-sm text-muted-foreground sm:text-base">
              Attendance for{" "}
              <span className="font-semibold text-foreground">{(link as AttendanceLink).courseCode}</span>{" "}
              has been recorded via "{(link as AttendanceLink).title}".
            </p>
          </div>

          {!friend && <PhotoReminder id={form.matricNumber} className="mt-6" />}
          <FriendButton onClick={checkInFriend} again={friend} className="mt-6" />

          {/* Class code reveal — only shown if the link had assignClassCode=true */}
          {assignedCode && (
            <div className="mt-8 rounded-2xl border-2 border-amber-300 bg-amber-50 dark:border-amber-700 dark:bg-amber-900/20 p-6 text-center">
              <div className="mx-auto mb-3 flex h-12 w-12 items-center justify-center rounded-xl bg-amber-100 dark:bg-amber-900/40">
                <KeyRound className="h-6 w-6 text-amber-600 dark:text-amber-400" />
              </div>
              <p className="text-sm font-semibold text-amber-800 dark:text-amber-300">
                Your personal class code
              </p>
              <p className="mt-1 text-xs text-amber-600 dark:text-amber-400">
                Attached to your name — do not share with anyone else
              </p>

              <div className="mt-4 rounded-xl border border-amber-300 bg-white dark:bg-background px-6 py-4 dark:border-amber-700">
                <p className="font-mono text-3xl font-bold tracking-widest text-amber-700 dark:text-amber-300 select-all">
                  {assignedCode}
                </p>
              </div>

              <button
                onClick={copyCode}
                className="mt-3 inline-flex items-center gap-1.5 rounded-lg border border-amber-300 bg-white dark:bg-background dark:border-amber-700 px-4 py-2 text-sm font-medium text-amber-700 dark:text-amber-300 hover:bg-amber-50 dark:hover:bg-amber-900/30 transition-colors"
              >
                <Copy className="h-3.5 w-3.5" />
                {copied ? "Copied!" : "Copy code"}
              </button>

              <p className="mt-3 text-xs text-amber-600 dark:text-amber-400">
                You'll need this code to access the test. Screenshot or copy it now.
              </p>
            </div>
          )}

          {profile && (profile.hasFace === false || profile.needsMatric) && (
            <NextSteps>
              {profile.hasFace === false && (
                <NextStep key="face" icon={<ScanFace className="h-5 w-5" />} title="Add your face" sub="30 seconds · no registration">
                  <Link to="/face" search={{ id: profile.matricNumber }}
                    className="inline-flex h-9 items-center gap-1 rounded-lg bg-foreground px-3.5 text-[13px] font-semibold text-background transition active:scale-95">
                    Add <ArrowRight className="h-3.5 w-3.5" />
                  </Link>
                </NextStep>
              )}
              {profile.needsMatric && <AddMatricCard key="matric" id={profile.matricNumber} deviceId={deviceId} />}
            </NextSteps>
          )}

          <div className="mt-6 flex flex-col items-center gap-2">
            {!friend && (
              <Button asChild variant="outline">
                <Link to="/me">Review or correct my details</Link>
              </Button>
            )}
            <Button asChild variant="ghost">
              <Link to="/">Back to home</Link>
            </Button>
          </div>
        </div>
      </div>
    );
  }

  // ── One more step: the code on the lecturer's screen (photo and details are kept) ──
  if (proofNeeded) {
    return <RoomProofSheet onCode={confirmRoomCode} busy={submitting || helpBusy}
      // The phone keeps reading its location while this screen is open, so a second look often passes without the code
      onRecheck={async () => (await resend()) === "need_code"}
      onBack={() => setProofNeeded(false)}
      onAskHelp={lastInputRef.current ? () => askHelp("need_room_code") : undefined} />;
  }

  // ── Trying again after a location problem ──────────────────────────────────
  if (resending) {
    return (
      <div className="flex min-h-screen flex-col items-center justify-center gap-3 bg-gradient-hero px-6 text-center">
        <Loader2 className="h-8 w-8 animate-spin text-primary" />
        <p className="text-base font-medium">{busyNote ?? "Saving…"}</p>
        <p className="text-sm text-muted-foreground">Keep this page open. Your photo and details are saved.</p>
      </div>
    );
  }

  // ── Invalid link states ────────────────────────────────────────────────────
  const renderInvalidState = () => {
    if (!link) {
      return (
        <Banner tone="error" title="Link not found">
          This attendance link doesn't exist. Ask your lecturer to share the correct link.
        </Banner>
      );
    }
    if (!link.isActive) {
      return (
        <Banner tone="error" title="Link disabled">
          Your lecturer has disabled this attendance link. Contact them for a new one.
        </Banner>
      );
    }
    if (new Date(link.expiresAt) <= now) {
      return (
        <Banner tone="error" title="Link expired">
          This link expired on {new Date(link.expiresAt).toLocaleString()}. Ask your lecturer to generate a new one.
        </Banner>
      );
    }
    return null;
  };

  const invalidBanner = renderInvalidState();

  const minsLeft = isValid
    ? Math.max(0, Math.ceil((new Date((link as AttendanceLink).expiresAt).getTime() - now.getTime()) / 60_000))
    : 0;

  const departments = settings.departments || [];

  return (
    <div className="min-h-screen bg-gradient-hero">
      <header className="mx-auto flex max-w-2xl items-center justify-between px-4 py-4 sm:px-6 sm:py-6">
        <Link to="/" className="inline-flex items-center gap-2 text-sm text-muted-foreground hover:text-foreground">
          <ArrowLeft className="h-4 w-4" /> Home
        </Link>
        <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
          <MapPin className="h-3.5 w-3.5 shrink-0" />
          <span className="hidden sm:inline">GPS required</span>
          <span className="sm:hidden">GPS</span>
        </div>
      </header>

      <main className="mx-auto max-w-2xl px-4 pb-12 sm:px-6 sm:pb-16">
        {/* Title block */}
        {link && (
          <div className="mb-1">
            <p className="text-xs font-medium uppercase tracking-wider text-muted-foreground">
              {link.courseCode}
            </p>
            <h1 className="text-2xl font-bold tracking-tight sm:text-3xl">{link.title}</h1>
            {link.assignClassCode && (
              <p className="mt-1 inline-flex items-center gap-1 text-xs text-amber-600 dark:text-amber-400">
                <KeyRound className="h-3 w-3" /> You will receive a class code after submitting
              </p>
            )}
          </div>
        )}
        {!link && (
          <h1 className="text-2xl font-bold tracking-tight sm:text-3xl">Mark attendance</h1>
        )}

        {/* Status banner */}
        <div className="mt-4 rounded-2xl border bg-card p-3 shadow-soft">
          {invalidBanner ?? (
            alreadyMarked && form.matricNumber.trim() ? (
              <Banner tone="warn" title="Already submitted">
                You've already marked attendance for {(link as AttendanceLink).courseCode} today.
              </Banner>
            ) : (
              <Banner tone="ok" title="Link is active">
                Closes in about {minsLeft} min — submit before it expires.
              </Banner>
            )
          )}
        </div>

        {isValid && friend && (
          <div className="mt-4 rounded-2xl border-2 border-primary/40 bg-primary/5 p-4 text-sm" data-testid="friend-mode">
            <p className="flex items-center gap-2 font-semibold"><Users className="h-4 w-4 text-primary" /> Checking in a friend on this phone</p>
            <p className="mt-1 text-muted-foreground">Your own check-in is already saved. Your friend types their own number and takes their own live photo. Their face must match their saved face. This phone can check in up to {MAX_BORROW} friends for this class, and your lecturer sees that it was a friend's phone.</p>
          </div>
        )}

        {/* Form */}
        {isValid && (
          <form
            onSubmit={stage < 3 ? goNext : onSubmit}
            className="mt-4 grid gap-3 rounded-2xl border bg-card p-4 shadow-soft sm:mt-6 sm:gap-4 sm:p-6 sm:grid-cols-2"
          >
            <div className="sm:col-span-2">
              <p className="flex items-center gap-2 text-[11px] font-bold uppercase tracking-[0.1em] text-muted-foreground">
                <span className="h-2 w-2 rounded-full bg-primary" /> Step {stage} of {totalSteps} · {["Your details", "Live selfie", "Projector code"][stage - 1]}
              </p>
              <div className={`mt-2 grid gap-1.5 ${totalSteps === 3 ? "grid-cols-3" : "grid-cols-2"}`}>
                {Array.from({ length: totalSteps }, (_, k) => k + 1).map((i) => <div key={i} className={`h-[5px] rounded-full transition-colors duration-300 ${i <= stage ? "bg-primary" : "bg-border"}`} />)}
              </div>
            </div>

            <div className={stage === 1 ? "contents" : "hidden"}>
            <Field label="Matric number or UTME reg number" className="sm:col-span-2">
              <Input
                value={form.matricNumber}
                onChange={(e) => update("matricNumber", e.target.value)}
                placeholder="CSC/2021/001 or your UTME number"
                autoCapitalize="characters"
              />
              <p className="mt-1.5 text-[13px] text-muted-foreground">No matric number yet? Use your UTME reg number.</p>
              {profileLoading && (
                <p className="mt-2 flex items-center gap-2 text-[13px] text-muted-foreground">
                  <Loader2 className="h-3.5 w-3.5 animate-spin text-primary" /> Finding your details…
                </p>
              )}
              {profile && !profileLoading && (
                <div className="mt-3 overflow-hidden rounded-2xl border border-primary/30 bg-primary/5">
                  <div className="flex items-center gap-2 border-b border-primary/20 px-4 py-2.5 text-sm font-semibold text-primary">
                    <CheckCircle2 className="h-4 w-4" /> Welcome back, {profile.fullName.split(" ")[0]}
                  </div>
                  <dl className="grid grid-cols-2 gap-x-4 gap-y-2.5 px-4 py-3 text-sm">
                    {[
                      ["Full name", profile.fullName],
                      [profile.needsMatric ? "UTME reg number" : "Matric number", profile.matricNumber],
                      ["Department", profile.department || "—"],
                      ["Level", profile.level ? `${profile.level} Level` : "—"],
                      ["Gender", profile.gender ? profile.gender[0].toUpperCase() + profile.gender.slice(1) : "—"],
                    ].map(([k, v]) => (
                      <div key={k} className={k === "Full name" ? "col-span-2" : ""}>
                        <dt className="text-[11px] font-bold uppercase tracking-[0.08em] text-muted-foreground">{k}</dt>
                        <dd className="mt-0.5 font-medium">{v}</dd>
                      </div>
                    ))}
                  </dl>
                  {myCode && <MyCodeRow code={myCode} copied={codeCopied} onCopy={() => copyMyCode(myCode)} />}
                  {profile.hasFace === false && (
                    <p className="border-t border-primary/20 px-4 py-2.5 text-[13px] text-muted-foreground">
                      You need to verify your face. You can still check in now. <Link to="/face" search={{ id: profile.matricNumber }} className="font-semibold text-primary">Verify my face</Link> so your check-ins are matched to you.
                    </p>
                  )}
                  <p className="border-t border-primary/20 px-4 py-2 text-[12px] text-muted-foreground">
                    Not you? <button type="button" className="font-medium text-primary underline-offset-4 hover:underline" onClick={() => update("matricNumber", "")}>Use a different matric number</button>
                  </p>
                </div>
              )}
              {!profile && !profileLoading && pastMatch && (
                <div className="mt-2 overflow-hidden rounded-xl bg-accent/60">
                  <p className="px-3 py-2 text-[13px] leading-5">
                    We found <strong>{pastMatch.fullName}</strong> from a class you signed before and filled it in below. Check it, then add anything missing.
                  </p>
                  {myCode && <MyCodeRow code={myCode} copied={codeCopied} onCopy={() => copyMyCode(myCode)} />}
                </div>
              )}
              {!profile && !profileLoading && !pastMatch && form.matricNumber.trim().length >= 5 && (
                <p className="mt-2 text-[13px] leading-5 text-amber-700 dark:text-amber-400">
                  We don't have this matric number yet. Fill in your details below, and <Link to="/register" className="font-medium underline">register once</Link> so they fill in by themselves next time.
                </p>
              )}
            </Field>

            {!profile && (<>
            <Field label="Full name" className="sm:col-span-2">
              <Input
                value={form.fullName}
                onChange={(e) => update("fullName", e.target.value)}
                placeholder="Jane Doe"
              />
            </Field>

            <Field label="Department">
              {deptManual ? (
                <div className="flex gap-2">
                  <Input
                    value={form.department}
                    onChange={(e) => update("department", e.target.value)}
                    placeholder="e.g. Computer Science"
                    className="flex-1"
                    autoFocus
                  />
                  {departments.length > 0 && (
                    <Button
                      type="button" size="sm" variant="outline" className="shrink-0 px-2.5"
                      onClick={() => { setDeptManual(false); update("department", ""); }}
                      title="Switch to dropdown"
                    >
                      <ChevronDown className="h-4 w-4" />
                    </Button>
                  )}
                </div>
              ) : departments.length > 0 ? (
                <div className="flex gap-2">
                  <Select value={form.department} onValueChange={(v) => update("department", v)}>
                    <SelectTrigger className="flex-1 w-full">
                      <SelectValue placeholder="Select department" />
                    </SelectTrigger>
                    <SelectContent>
                      {departments.map((d) => <SelectItem key={d} value={d}>{d}</SelectItem>)}
                    </SelectContent>
                  </Select>
                  <Button
                    type="button" size="sm" variant="outline" className="shrink-0 px-2.5"
                    onClick={() => setDeptManual(true)}
                    title="Type manually"
                  >
                    <ChevronDown className="h-4 w-4 rotate-90" />
                  </Button>
                </div>
              ) : (
                <Input
                  value={form.department}
                  onChange={(e) => update("department", e.target.value)}
                  placeholder="e.g. Computer Science"
                />
              )}
            </Field>

            <Field label="Phone number">
              <Input
                type="tel"
                value={form.phone}
                onChange={(e) => update("phone", e.target.value)}
                placeholder="080..."
              />
            </Field>

            <Field label="Level">
              <Select value={form.level} onValueChange={(v) => update("level", v)}>
                <SelectTrigger><SelectValue placeholder="Select level" /></SelectTrigger>
                <SelectContent>
                  {["100","200","300","400","500","600"].map((l) => (
                    <SelectItem key={l} value={l}>{l} Level</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </Field>

            <Field label="Gender">
              <Select value={form.gender} onValueChange={(v) => update("gender", v as Gender)}>
                <SelectTrigger><SelectValue placeholder="Select gender" /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="male">Male</SelectItem>
                  <SelectItem value="female">Female</SelectItem>
                  <SelectItem value="other">Other</SelectItem>
                </SelectContent>
              </Select>
            </Field>

            </>)}

            <div className="sm:col-span-2 pt-1">
              <Button type="submit" className="h-12 w-full rounded-full text-base">Continue <ArrowRight className="ml-1 h-4 w-4" /></Button>
            </div>
            </div>

            <div className={stage === 3 ? "contents" : "hidden"}>
            {profile || form.fullName ? (
              <div className="sm:col-span-2 flex items-center gap-3 rounded-2xl bg-secondary/60 p-3">
                {photo && <img src={photo.dataUrl} alt="" className="h-12 w-12 rounded-xl object-cover" />}
                <div className="min-w-0 text-sm">
                  <p className="truncate font-semibold">{profile?.fullName ?? form.fullName}</p>
                  <p className="truncate text-muted-foreground">{form.matricNumber.trim().toUpperCase()}{myCode ? ` · ${myCode}` : ""}</p>
                </div>
              </div>
            ) : null}
            <Field label="Projector code — look at the screen" className="sm:col-span-2">
              <Input
                value={roomCode}
                onChange={(e) => setRoomCode(e.target.value.toUpperCase().replace(/[^A-Z2-9]/g, "").slice(0, 4))}
                placeholder="e.g. K7P2"
                inputMode="text"
                autoCapitalize="characters"
                autoComplete="off"
                className="h-14 text-center font-mono text-2xl font-bold tracking-[0.4em]"
              />
              <p className="mt-1 text-xs text-muted-foreground">The code changes every 30 seconds. Letters are never O or I.</p>
            </Field>
            </div>

            <div className={stage === 2 ? "contents" : "hidden"}>
            <Field label="Live photo (with location stamp)" className="sm:col-span-2">
              <SelfieStep photo={photo} onChange={setPhoto} />
              {profile && photo && face && (
                <p className={`mt-2 flex items-center gap-2 rounded-xl px-3 py-2 text-sm ${
                  face.state === "match" ? "bg-primary/10 text-primary"
                  : face.state === "checking" ? "bg-secondary text-muted-foreground"
                  : "bg-amber-50 text-amber-800 dark:bg-amber-900/20 dark:text-amber-300"}`}>
                  {face.state === "checking" && <><Loader2 className="h-4 w-4 animate-spin" /> Comparing with your registered face…</>}
                  {face.state === "match" && <><CheckCircle2 className="h-4 w-4" /> Face matches your registration</>}
                  {face.state === "mismatch" && (friend
                    ? <>Face doesn't clearly match the saved face. On a friend's phone it must match.</>
                    : <>Face doesn't clearly match your saved face. You can still submit: your lecturer will review it.</>)}
                  {face.state === "noface" && <>No face found in the photo. Retake it facing the light.</>}
                </p>
              )}
              {profile && photo && face?.state === "mismatch" && (
                <FaceMissHelp allowAsk={!friend} id={profile.matricNumber} deviceId={deviceId} frame={photo.frame}
                  descriptor={selfieDescRef.current} serverPhoto={serverImageRef.current} onRetake={() => setPhoto(null)} />
              )}
            </Field>
            <div className="sm:col-span-2 flex flex-col gap-2 pt-1">
              {needsCode && roomPass && (
                <p className="flex items-center gap-2 rounded-xl bg-primary/10 px-3 py-2 text-sm text-primary">
                  <CheckCircle2 className="h-4 w-4" /> Projector code filled in from the QR you scanned
                </p>
              )}
              {needsCode && !roomPass ? (
                <Button type="submit" disabled={!photo} className="h-12 w-full rounded-full text-base">Continue <ArrowRight className="ml-1 h-4 w-4" /></Button>
              ) : (
                <Button type="submit" disabled={submitting || !photo || (alreadyMarked && !!form.matricNumber.trim())} className="h-12 w-full rounded-full text-base">
                  {submitting ? <><Loader2 className="mr-2 h-4 w-4 animate-spin" /> {busyNote ?? "Saving…"}</> : <><CheckCircle2 className="mr-2 h-4 w-4" /> Mark my attendance</>}
                </Button>
              )}
              <Button type="button" variant="ghost" disabled={submitting} className="h-11 w-full rounded-full" onClick={() => setStage(1)}>Back</Button>
            </div>
            </div>

            <div className={stage === 3 ? "sm:col-span-2 pt-1" : "hidden"}>
              <Button
                type="submit"
                className="h-12 w-full rounded-full text-base"
                disabled={submitting || !photo || (needsCode && !roomPass && roomCode.length !== 4) || (alreadyMarked && !!form.matricNumber.trim())}
              >
                {submitting
                  ? <><Loader2 className="mr-2 h-4 w-4 animate-spin" /> {busyNote ?? "Saving…"}</>
                  : <><CheckCircle2 className="mr-2 h-4 w-4" /> Mark my attendance</>
                }
              </Button>
              <p className="mt-2 text-center text-xs text-muted-foreground">
                Your projector code, location and photo are checked on the server before attendance is saved.
              </p>
              <Button type="button" variant="ghost" disabled={submitting} className="mt-1 h-11 w-full rounded-full" onClick={() => setStage(2)}>Back</Button>
            </div>
          </form>
        )}

        {!isValid && (
          <div className="mt-6 text-center">
            <Button asChild variant="outline">
              <Link to="/">Go to home</Link>
            </Button>
          </div>
        )}
      </main>
    </div>
  );
}

/** A refusal from the friend's-phone check-in, shown as a message (not the full error screen). */
class BorrowError extends Error {}
/** A plain message for the student, shown as it is. */
class SayError extends Error {}
const BORROW_FAIL: Record<BorrowFail, string> = {
  owner_not_in: "The owner of this phone has to check in first, on this phone. Then they can check in a friend.",
  limit: `This phone has already checked in ${MAX_BORROW} friends for this class. Use another phone or see your lecturer.`,
  no_face: "You haven't added your face yet, so you can't check in on a friend's phone. Use your own phone or see your lecturer.",
  no_server_face: "Your face isn't fully set up yet, so you can't check in on a friend's phone today. Use your own phone or see your lecturer.",
  no_match: "Your face didn't match your saved face, so you can't check in on a friend's phone. Retake the photo in better light, or see your lecturer.",
  face_server: "We couldn't confirm your face right now. Try again in a minute, or see your lecturer.",
  busy: "Too many tries on this phone. Wait a while or see your lecturer.",
  not_found: "We can't find that number on your lecturer's list.",
  not_configured: "This isn't switched on yet. Please tell your lecturer.",
  error: "Something went wrong. Check your internet and try again.",
};

function FriendButton({ onClick, again = false, className = "" }: { onClick: () => void; again?: boolean; className?: string }) {
  return (
    <div className={`rounded-2xl border bg-card p-4 text-left ${className}`}>
      <p className="font-semibold">{again ? "Another friend with a bad phone?" : "Is a friend's phone not working?"}</p>
      <p className="mt-1 text-sm text-muted-foreground">They can check in on this phone. Their face must match their saved face. Up to {MAX_BORROW} friends per phone, per class.</p>
      <Button type="button" className="mt-3 h-11 w-full rounded-full" onClick={onClick} data-testid="friend-start">
        <Users className="mr-2 h-4 w-4" /> {again ? "Check in another friend" : "Check in a friend"}
      </Button>
    </div>
  );
}

/**
 * The check-in photo didn't match the saved face: light tips and a retake first,
 * then the student can send this photo to the lecturer (Face help), who decides
 * whether it becomes their face. Submitting the check-in still works either way.
 */
function FaceMissHelp({ id, deviceId, frame, descriptor, serverPhoto, onRetake, allowAsk = true }: {
  id: string; deviceId: string; frame: HTMLCanvasElement; descriptor: number[] | null; serverPhoto: string | null; onRetake: () => void;
  /** Off on a friend's phone: the lecturer's fix would tie the friend's phone to this student */
  allowAsk?: boolean;
}) {
  // A small copy of the photo for the lecturer to look at
  const small = useMemo(() => {
    try {
      const k = Math.min(1, 400 / Math.max(frame.width, frame.height));
      const c = document.createElement("canvas");
      c.width = Math.round(frame.width * k); c.height = Math.round(frame.height * k);
      c.getContext("2d")!.drawImage(frame, 0, 0, c.width, c.height);
      return c.toDataURL("image/jpeg", 0.75);
    } catch { return null; }
  }, [frame]);
  return (
    <div className="mt-2 space-y-3 rounded-2xl border-2 border-amber-300 bg-amber-50 p-4 text-amber-900 dark:border-amber-700 dark:bg-amber-900/20 dark:text-amber-200" data-testid="face-miss">
      <div>
        <p className="font-semibold">Your face didn't match your saved face</p>
        <p className="mt-1 text-sm">This is usually poor light, or an old picture on file.</p>
        <ul className="mt-2 space-y-1 text-sm">
          <li>💡 Face a window or a light</li>
          <li>🚫 The light must not be behind you</li>
          <li>🧢 Remove your cap or scarf</li>
        </ul>
      </div>
      <Button type="button" className="h-11 w-full rounded-full" onClick={onRetake} data-testid="face-miss-retake">
        <RotateCcw className="mr-2 h-4 w-4" /> Retake in better light
      </Button>
      {!allowAsk && <p className="text-sm">On a friend's phone your face must match. If it still doesn't, use your own phone or see your lecturer.</p>}
      {allowAsk && descriptor && descriptor.length === 128 && small && (
        <FaceHelpAsk checkIn id={id} deviceId={deviceId} scan={{ descriptor, photo: small, serverPhoto: serverPhoto ?? undefined }} />
      )}
    </div>
  );
}

type TakenPhoto = { dataUrl: string; info: StampInfo; pos: Coords | null; frame: HTMLCanvasElement; gps: GpsStats };

/**
 * The live selfie. When the student comes back to the form from another screen
 * (the camera was closed meanwhile), the photo they already took is shown
 * instead of an empty camera, so they are not asked to take it again.
 */
function SelfieStep({ photo, onChange }: { photo: TakenPhoto | null; onChange: (p: TakenPhoto | null) => void }) {
  const [kept, setKept] = useState(() => photo !== null);
  if (kept && photo) {
    return (
      <div className="rounded-xl border bg-secondary/30 p-3">
        <div className="space-y-2">
          <img src={photo.dataUrl} alt="Your stamped attendance photo" className="w-full rounded-lg" />
          <Button type="button" variant="outline" size="sm" onClick={() => { setKept(false); onChange(null); }}>
            <RotateCcw className="mr-2 h-3.5 w-3.5" /> Retake
          </Button>
        </div>
      </div>
    );
  }
  // The rough network position is only ever used to stamp the photo. The phone's own
  // GPS gets 3 s here (the shared sampler is already listening to it), so the answer
  // comes back while the photo step is still waiting for it.
  return <StampedSelfie onChange={onChange} getPosition={() => getCurrentPosition({ timeout: 3000 })} />;
}

/** "Your class code" strip shown with the student's details. */
function MyCodeRow({ code, copied, onCopy }: { code: string; copied: boolean; onCopy: () => void }) {
  return (
    <div className="flex items-center justify-between gap-3 border-t border-primary/20 bg-background/60 px-4 py-3">
      <div className="min-w-0">
        <p className="text-[11px] font-bold uppercase tracking-[0.08em] text-muted-foreground">Your class code</p>
        <p className="mt-0.5 font-display text-xl font-bold tracking-[0.08em] tabular-nums">{code}</p>
      </div>
      <button type="button" onClick={onCopy} className="flex shrink-0 items-center gap-1.5 rounded-full border px-3 py-1.5 text-[13px] font-medium hover:bg-secondary">
        <Copy className="h-3.5 w-3.5" /> {copied ? "Copied" : "Copy"}
      </button>
    </div>
  );
}

/** The student's phone shows this QR for the lecturer to scan, and waits for approval. */
function HelpQrScreen({ id, state, courseCode, onState, onApproved, onCancel }: {
  id: string; state: "waiting" | "declined" | "expired" | "failed"; courseCode: string;
  onState: (s: "waiting" | "declined" | "expired" | "failed") => void;
  onApproved: (r: SubmitAttendanceResult | null) => void; onCancel: () => void;
}) {
  useEffect(() => {
    if (state !== "waiting") return;
    let stop = false;
    const tick = async () => {
      const r = await getHelpRequest(id);
      if (stop || !r) return;
      if (r.status === "approved") onApproved(r.result);
      else if (r.status === "declined" || r.status === "expired" || r.status === "failed") onState(r.status);
    };
    const t = setInterval(tick, 2000);
    return () => { stop = true; clearInterval(t); };
  }, [id, state, onApproved, onState]);

  return (
    <div className="min-h-[100svh] bg-background">
      <div className="mx-auto flex min-h-[100svh] max-w-md flex-col items-center px-6 py-10 text-center">
        <p className="text-[11px] font-bold uppercase tracking-[0.1em] text-muted-foreground">{courseCode} · GPS help</p>
        {state === "waiting" ? (<>
          <h1 className="mt-2 font-display text-[28px] font-bold leading-8 tracking-tight">Show this to your lecturer</h1>
          <p className="mt-2 text-base leading-6 text-muted-foreground">They'll scan it from their laptop or phone to confirm you're in the hall. Keep this screen open.</p>
          <div className="mt-6 rounded-3xl bg-white p-4 shadow-soft">
            <QrCode value={`ATTHELP:${id}`} size={240} alt="Your check-in code for the lecturer to scan" />
          </div>
          <p className="mt-4 flex items-center gap-2 text-sm text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" /> Waiting for your lecturer…</p>
          <p className="mt-1 text-[12px] text-muted-foreground">This code works once and expires in 10 minutes.</p>
        </>) : (<>
          <h1 className="mt-2 font-display text-[28px] font-bold leading-8 tracking-tight">
            {state === "declined" ? "Your lecturer didn't approve this" : state === "expired" ? "This code expired" : "That didn't go through"}
          </h1>
          <p className="mt-2 text-base leading-6 text-muted-foreground">
            {state === "declined" ? "Speak to your lecturer if you think this is a mistake." : state === "expired" ? "Ask for help again to get a new code." : "You may already be marked for this class today, or the check-in has closed. Speak to your lecturer."}
          </p>
        </>)}
        <div className="flex-grow" />
        <Button variant="ghost" className="mt-8 h-11 w-full rounded-full" onClick={onCancel}>Back</Button>
      </div>
    </div>
  );
}

const ease = [0.22, 1, 0.36, 1] as const;

/** Small cards that slide up one after another once the check-in tick has landed. */
function NextSteps({ children }: { children: React.ReactNode }) {
  return (
    <motion.div className="mt-7 space-y-2.5" initial="hidden" animate="show"
      variants={{ hidden: {}, show: { transition: { delayChildren: 0.55, staggerChildren: 0.12 } } }}>
      <motion.p variants={{ hidden: { opacity: 0 }, show: { opacity: 1 } }}
        className="px-1 text-[11px] font-bold uppercase tracking-[0.12em] text-muted-foreground">Finish setting up</motion.p>
      {children}
    </motion.div>
  );
}

const stepAnim = {
  hidden: { opacity: 0, y: 14, scale: 0.98, filter: "blur(4px)" },
  show: { opacity: 1, y: 0, scale: 1, filter: "blur(0px)", transition: { duration: 0.45, ease } },
};

function NextStep({ icon, title, sub, children, onDismiss, below }: {
  icon: React.ReactNode; title: string; sub: string; children?: React.ReactNode; onDismiss?: () => void; below?: React.ReactNode;
}) {
  return (
    <motion.div variants={stepAnim} layout className="overflow-hidden rounded-xl border bg-card/90 shadow-[0_1px_2px_rgba(16,24,40,0.06)] backdrop-blur">
      <div className="flex items-center gap-3 p-3">
        <span className="relative flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary">
          {icon}
          {/* one soft ping as the card arrives */}
          <motion.span aria-hidden className="absolute inset-0 rounded-lg ring-2 ring-primary/40"
            initial={{ opacity: 0.8, scale: 1 }} animate={{ opacity: 0, scale: 1.45 }} transition={{ delay: 1.1, duration: 0.9, ease: "easeOut" }} />
        </span>
        <div className="min-w-0 flex-1">
          <p className="truncate text-[15px] font-semibold leading-5">{title}</p>
          <p className="truncate text-[12.5px] leading-4 text-muted-foreground">{sub}</p>
        </div>
        {children}
        {onDismiss && (
          <button type="button" onClick={onDismiss} aria-label="Not now"
            className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md text-muted-foreground transition hover:bg-secondary">
            <X className="h-4 w-4" />
          </button>
        )}
      </div>
      <AnimatePresence initial={false}>{below}</AnimatePresence>
    </motion.div>
  );
}

/** Shown after check-in to students still on their UTME number. */
function AddMatricCard({ id, deviceId }: { id: string; deviceId: string }) {
  const [step, setStep] = useState<"ask" | "form" | "saved" | "later">("ask");
  const [a, setA] = useState("");
  const [b, setB] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const clean = (v: string) => v.toUpperCase().replace(/\s+/g, "");
  async function save(e: React.FormEvent) {
    e.preventDefault();
    setErr(null);
    if (clean(a).length < 5) return setErr("Enter your matric number.");
    // A UTME number in the matric box: say so first, before anything about the second box
    if (looksLikeUtme(a, id) || looksLikeUtme(b, id)) return setErr(UTME_NOT_MATRIC);
    if (!clean(b)) return setErr("Type your matric number again in the second box.");
    if (clean(a) !== clean(b)) return setErr("The two matric numbers don't match. Check both boxes.");
    setBusy(true);
    try { await addMyMatric(id, a, deviceId); setStep("saved"); }
    catch (e2) { setErr(e2 instanceof Error ? e2.message : "Couldn't save it. Try again."); }
    finally { setBusy(false); }
  }
  if (step === "later") return null;
  if (step === "saved") {
    return (
      <NextStep icon={<CheckCircle2 className="h-5 w-5" />} title="Matric number saved" sub="Both numbers work from now on" />
    );
  }
  return (
    <NextStep icon={<IdCard className="h-5 w-5" />} title="Got your matric number?" sub="Add it once · records stay together"
      onDismiss={step === "ask" ? () => setStep("later") : undefined}
      below={step === "form" ? (
        <motion.form key="f" onSubmit={save} initial={{ height: 0, opacity: 0 }} animate={{ height: "auto", opacity: 1 }} exit={{ height: 0, opacity: 0 }}
          transition={{ duration: 0.3, ease }} className="border-t">
          <div className="space-y-2 p-3">
            <p className="text-[11px] font-extrabold uppercase tracking-widest text-muted-foreground">UTME reg only</p>
            <p data-testid="utme-sign" className="!mt-1 flex h-11 items-center justify-between gap-2 rounded-lg border border-dashed bg-secondary/60 px-3 font-mono text-[15px] text-muted-foreground"><span className="truncate">{id.toUpperCase()}</span><span className="shrink-0 font-sans text-xs font-semibold">Already saved</span></p>
            <p data-testid="matric-sign" className="!mt-4 inline-flex rounded-md bg-amber-300 px-2 py-1 text-[12px] font-extrabold uppercase tracking-widest text-amber-950">Matric number only</p>
            <p className="!mt-1 text-xs font-medium text-amber-800 dark:text-amber-300">Do not type your UTME reg number in the boxes below.</p>
            <Input value={a} onChange={(e) => setA(e.target.value)} autoCapitalize="characters" placeholder="Matric number" aria-label="Matric number" className="h-11 rounded-lg text-[15px]" />
            <Input value={b} onChange={(e) => setB(e.target.value)} autoCapitalize="characters" placeholder="Type your matric number again" aria-label="Type your matric number again" className="h-11 rounded-lg text-[15px]" />
            {err && <p className="text-[13px] font-medium text-red-700 dark:text-red-400">{err}</p>}
            <div className="flex gap-2 pt-1">
              <button type="button" onClick={() => { setStep("ask"); setErr(null); }} className="h-10 rounded-lg px-3 text-[13px] text-muted-foreground hover:bg-secondary">Cancel</button>
              <button type="submit" disabled={busy} className="flex h-10 flex-1 items-center justify-center rounded-lg bg-foreground text-[13px] font-semibold text-background transition active:scale-[0.98] disabled:opacity-60">
                {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : "Save matric number"}
              </button>
            </div>
            <p className="text-[11.5px] text-muted-foreground">Works only on the phone you check in with.</p>
          </div>
        </motion.form>
      ) : null}>
      {step === "ask" && (
        <button type="button" onClick={() => setStep("form")}
          className="inline-flex h-9 items-center gap-1 rounded-lg border px-3.5 text-[13px] font-semibold transition hover:bg-secondary active:scale-95">
          Add
        </button>
      )}
    </NextStep>
  );
}


// ── Entry in turns ────────────────────────────────────────────────────────────
// For the first few minutes after a link is created, phones are let in a group
// at a time (the group comes from the phone and the link, so refreshing doesn't
// change it). A phone that is waiting asks the database nothing at all.
const ENTRY_GROUPS = 10;
const ENTRY_STEP_MS = 30_000;

function entryWaitMs(l: AttendanceLink, deviceId: string): number {
  if (l.linkType === "test") return 0;
  const start = new Date(l.createdAt).getTime();
  if (!Number.isFinite(start)) return 0;
  const key = deviceId + l.id;
  let h = 0;
  for (let i = 0; i < key.length; i++) h = (h * 31 + key.charCodeAt(i)) >>> 0;
  const mine = (h % ENTRY_GROUPS) * ENTRY_STEP_MS;
  const wait = start + mine - Date.now();
  // A phone whose clock is wrong never waits longer than its own group's delay
  return Math.max(0, Math.min(wait, mine));
}

function TurnWait({ at }: { at: number }) {
  const [left, setLeft] = useState(() => Math.max(0, Math.ceil((at - Date.now()) / 1000)));
  useEffect(() => {
    const t = setInterval(() => setLeft(Math.max(0, Math.ceil((at - Date.now()) / 1000))), 1000);
    return () => clearInterval(t);
  }, [at]);
  const mm = Math.floor(left / 60), ss = String(left % 60).padStart(2, "0");
  return (
    <div className="min-h-screen bg-gradient-hero" data-testid="turn-wait">
      <div className="mx-auto max-w-md px-4 py-16 text-center sm:px-6 sm:py-24">
        <div className="mx-auto flex h-16 w-16 items-center justify-center rounded-full bg-emerald-100 dark:bg-emerald-900/30">
          <Loader2 className="h-8 w-8 animate-spin text-emerald-600 dark:text-emerald-400" />
        </div>
        <h1 className="mt-6 text-2xl font-bold sm:text-3xl">Your turn is coming</h1>
        <p className="mt-3 text-muted-foreground">This is a big class, so students are let in a few at a time.</p>
        <p className="mt-6 text-5xl font-bold tabular-nums" aria-live="polite">{mm}:{ss}</p>
        <p className="mt-6 text-sm text-muted-foreground">Keep this page open. It opens by itself when it is your turn. Refreshing will not make it faster.</p>
      </div>
    </div>
  );
}
