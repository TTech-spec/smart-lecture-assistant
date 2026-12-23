import { addFaceAfterClash, registerAfterFaceClash } from "./face-clash-server";
import { clearStudentFaces, type ClearFacesResult } from "./face-admin-server";
import { supabase } from "./supabase";

// Fire-and-forget wrapper — keeps the UI fast, never throws
function sync(p: PromiseLike<{ error: unknown }> | undefined): void {
  if (!p) return;
  Promise.resolve(p).catch(() => {});
}

export type Gender = "male" | "female" | "other";

export type CustomField = {
  id: string;
  label: string;
  placeholder: string;
  required: boolean;
};

export type AttendanceRecord = {
  id: string;
  fullName: string;
  matricNumber: string;
  department: string;
  phone: string;
  courseCode: string;
  topic: string;
  level: string;
  gender: Gender;
  submittedAt: string;
  dayKey: string;
  deviceId: string;
  distanceMeters: number;
  lat: number;
  lng: number;
  sessionId: string;
  customFields: Record<string, string>;
  assignedClassCode?: string;
  linkId?: string; // References attendance_links.id — which shareable link was used
};

export type AdminSettings = {
  classLat: number | null;
  classLng: number | null;
  radiusMeters: number;
  /** Comma-separated starts of campus internet addresses, e.g. "102.89.,41.58." (optional) */
  campusIpPrefixes?: string;
  windowMinutes: number;
  windowOpenedAt: string | null;
  courseCode: string;
  topic: string;
  level: string;
  levelRestricted: boolean;
  customFields: CustomField[];
  classCode: string;
  classCodeEnabled: boolean;
  /** "Check my profile" button on the home page (read live from the database) */
  profileCheckEnabled?: boolean;
  /** New students can register in the app. Missing = on (registration was always open before). */
  registrationEnabled?: boolean;
  /** A profile picture (proven with a live scan) is needed to finish registering. Missing = on. */
  profilePhotoRequired?: boolean;
  classCodeFormat: "numbers" | "id";
  classCodeLevel: string;
  sessionOpenCount: number;
  activeSessionId: string | null;
  courses: string[];
  departments: string[];
  /** Lecture halls saved by the lecturer (exact spot, set once) */
  venues?: Venue[];
};

export type Venue = {
  id: string;
  name: string;
  lat: number;
  lng: number;
  /** Metres; small when the pin was placed by hand on the map */
  accuracy: number;
};

export type AttendanceSession = {
  id: string;
  courseCode: string;
  level: string;
  topic: string;
  openedAt: string;
  closedAt?: string;
};

export type AttendanceLink = {
  id: string;
  courseCode: string;
  title: string;
  token: string;       // unique random string used in /attend/{token}
  isActive: boolean;
  createdBy: string;
  createdAt: string;
  expiresAt: string;
  /** When true, a unique class code is auto-generated and shown to the student on submission */
  assignClassCode: boolean;
  /** Students must type the code shown on the projector (off by default) */
  requireRoomCode?: boolean;
  /** Type of link: 'attendance' or 'test' */
  linkType?: "attendance" | "test";
  /** For test links, the ID of the test to associate with */
  testId?: string;
  /** Lecturer-verified location: students must be within anchorRadius metres of it */
  anchorLat?: number;
  anchorLng?: number;
  anchorAccuracy?: number;
  anchorRadius?: number;
  anchorAt?: string;
};

/**
 * A shareable link that opens /test/{token} and lets the student take a
 * specific test directly — without needing the test to be globally activated.
 */
export type TestLink = {
  id: string;
  testId: string;       // References test_configs.id
  courseCode: string;
  title: string;        // Human label, e.g. "PSY202 C1 — Group A"
  token: string;        // URL-safe random token used in /test/{token}
  isActive: boolean;
  createdAt: string;
  expiresAt: string;
};

export type TestQuestion = {
  id: string;
  text: string;
  options: [string, string, string, string];
  correctIndex: 0 | 1 | 2 | 3;
  /** "theory" = the student types a written answer the lecturer marks */
  kind?: "objective" | "theory";
  /** Marks for a theory question (objective questions are worth 1) */
  marks?: number;
  /** What a good answer should contain (only the lecturer and the AI marker see it) */
  modelAnswer?: string;
};

export const isTheory = (q: Pick<TestQuestion, "kind">) => q.kind === "theory";
export const questionMarks = (q: Pick<TestQuestion, "kind" | "marks">) => (isTheory(q) ? Math.max(1, q.marks ?? 5) : 1);

/** A typed theory answer plus how it was typed (to spot pasted / AI-written text) */
export type TheoryAnswer = {
  text: string;
  /** Time spent typing in this box (ms) */
  typingMs: number;
  /** Keys pressed */
  keystrokes: number;
  /** Times a big block of text appeared at once (paste, autofill, dictation) */
  bigInserts: number;
  /** Paste attempts that were blocked */
  pasteAttempts: number;
  /** Lecturer's mark (null/undefined = not marked yet) */
  marks?: number | null;
  /** AI marking suggestion */
  ai?: { suggested: number; aiLikely: "low" | "medium" | "high"; note: string };
};

export type TestType = "C1" | "C2" | "C3";

/** Fisher–Yates shuffle of [0..n). Each student gets their own question order
 *  (generated client-side, once per attempt) so question numbers don't match
 *  between students — copying "the answer to Q4" or a screenshot of one
 *  student's screen won't line up with anyone else's paper. Answers are still
 *  stored against the original question index, so scoring is unaffected.
 */
export function shuffledIndices(n: number): number[] {
  const arr = Array.from({ length: n }, (_, i) => i);
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

export type TestConfig = {
  id: string;
  title: string;
  courseCode: string;
  durationMinutes: number;
  isActive: boolean;
  createdAt: string;
  questions: TestQuestion[];
  testType: TestType;
  /** Lecturer's message about cheating, shown to students before they start */
  warning?: string;
};

export type TestSubmission = {
  id: string;
  testId: string;
  studentName: string;
  matricNumber: string;
  level: string;
  answers: (number | null)[];
  score: number;
  total: number;
  submittedAt: string;
  cheated: boolean;
  testType: TestType;
  deviceId: string;
  /** What the test page noticed: left the screen, split screen / floating window, copy attempts */
  integrity?: TestIntegrity;
  /** Theory answers, keyed by the question's position in the test */
  theory?: Record<string, TheoryAnswer>;
};

/** Theory questions in this submission that the lecturer hasn't marked yet */
export function unmarkedTheory(s: TestSubmission): number {
  return Object.values(s.theory ?? {}).filter((a) => a.marks == null).length;
}

export type TestIntegrity = { focusLost: number; splitScreen: number; copyAttempts: number };

// ── Storage keys ──────────────────────────────────────────────────────────────
const REC_KEY      = "att.records.v1";
const SET_KEY      = "att.settings.v1";
const DEV_KEY      = "att.deviceId.v1";
const SES_KEY      = "att.sessions.v1";
const TST_KEY      = "att.tests.v1";
const TSUB_KEY     = "att.test-submissions.v1";
const CODE_USED_KEY = "att.code.used.v1";
const LINKS_KEY    = "att.links.v1";
const TEST_LINKS_KEY = "att.test-links.v1";

// ── DB row mappers ────────────────────────────────────────────────────────────
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Row = Record<string, any>;

function recordToDb(r: AttendanceRecord): Row {
  return {
    id: r.id,
    full_name: r.fullName,
    matric_number: r.matricNumber,
    department: r.department,
    phone: r.phone,
    course_code: r.courseCode,
    topic: r.topic,
    level: r.level,
    gender: r.gender,
    submitted_at: r.submittedAt,
    day_key: r.dayKey,
    device_id: r.deviceId,
    distance_meters: r.distanceMeters,
    lat: r.lat,
    lng: r.lng,
    session_id: r.sessionId,
    custom_fields: r.customFields,
    assigned_class_code: r.assignedClassCode || null,
    link_id: r.linkId || null,
  };
}

function recordFromDb(row: Row): AttendanceRecord {
  return {
    id: row.id,
    fullName: row.full_name,
    matricNumber: row.matric_number,
    department: row.department,
    phone: row.phone || "",
    courseCode: row.course_code,
    topic: row.topic || "",
    level: row.level || "",
    gender: row.gender as Gender,
    submittedAt: row.submitted_at,
    dayKey: row.day_key,
    deviceId: row.device_id,
    distanceMeters: row.distance_meters || 0,
    lat: row.lat || 0,
    lng: row.lng || 0,
    sessionId: row.session_id || "",
    customFields: row.custom_fields || {},
    assignedClassCode: row.assigned_class_code || undefined,
    linkId: row.link_id || undefined,
  };
}

function sessionToDb(s: AttendanceSession): Row {
  return {
    id: s.id,
    course_code: s.courseCode,
    level: s.level,
    topic: s.topic,
    opened_at: s.openedAt,
    closed_at: s.closedAt ?? null,
  };
}

function sessionFromDb(row: Row): AttendanceSession {
  return {
    id: row.id,
    courseCode: row.course_code || "",
    level: row.level || "",
    topic: row.topic || "",
    openedAt: row.opened_at,
    closedAt: row.closed_at ?? undefined,
  };
}

function testToDb(t: TestConfig): Row {
  return {
    id: t.id,
    title: t.title,
    course_code: t.courseCode,
    duration_minutes: t.durationMinutes,
    is_active: t.isActive,
    created_at: t.createdAt,
    questions: t.questions,
    test_type: t.testType,
    ...(t.warning !== undefined ? { warning: t.warning } : {}),
  };
}

function testFromDb(row: Row): TestConfig {
  return {
    id: row.id,
    title: row.title,
    courseCode: row.course_code,
    durationMinutes: row.duration_minutes || 30,
    isActive: Boolean(row.is_active),
    createdAt: row.created_at,
    questions: (row.questions as TestQuestion[]) || [],
    testType: (row.test_type as TestType) || "C1",
    warning: (row.warning as string | null) ?? undefined,
  };
}

function testLinkToDb(t: TestLink): Row {
  return {
    id: t.id,
    test_id: t.testId,
    course_code: t.courseCode,
    title: t.title,
    token: t.token,
    is_active: t.isActive,
    created_at: t.createdAt,
    expires_at: t.expiresAt,
  };
}

function testLinkFromDb(row: Row): TestLink {
  return {
    id: row.id,
    testId: row.test_id,
    courseCode: row.course_code || "",
    title: row.title || "",
    token: row.token,
    isActive: Boolean(row.is_active),
    createdAt: row.created_at,
    expiresAt: row.expires_at,
  };
}

function submissionToDb(s: TestSubmission): Row {
  return {
    id: s.id,
    test_id: s.testId,
    student_name: s.studentName,
    matric_number: s.matricNumber,
    level: s.level,
    answers: s.answers,
    score: s.score,
    total: s.total,
    submitted_at: s.submittedAt,
    cheated: s.cheated,
    test_type: s.testType,
    device_id: s.deviceId,
    ...(s.integrity ? { integrity: s.integrity } : {}),
    ...(s.theory ? { theory: s.theory } : {}),
  };
}

function submissionFromDb(row: Row): TestSubmission {
  return {
    id: row.id,
    testId: row.test_id,
    studentName: row.student_name,
    matricNumber: row.matric_number,
    level: row.level || "",
    answers: (row.answers as (number | null)[]) || [],
    score: row.score || 0,
    total: row.total || 0,
    submittedAt: row.submitted_at,
    cheated: Boolean(row.cheated),
    testType: (row.test_type as TestType) || "C1",
    deviceId: row.device_id || "",
    integrity: (row.integrity as TestIntegrity | null) ?? undefined,
    theory: (row.theory as Record<string, TheoryAnswer> | null) ?? undefined,
  };
}

// ── Device ID ─────────────────────────────────────────────────────────────────
export function getDeviceId(): string {
  if (typeof window === "undefined") return "ssr";
  let id = localStorage.getItem(DEV_KEY);
  if (!id) {
    id = (crypto as Crypto & { randomUUID?: () => string }).randomUUID?.() ||
      `dev-${Math.random().toString(36).slice(2)}-${Date.now()}`;
    localStorage.setItem(DEV_KEY, id);
  }
  return id;
}

export function todayKey(d = new Date()): string {
  return d.toISOString().slice(0, 10);
}

// ── Default settings ──────────────────────────────────────────────────────────
export const defaultSettings: AdminSettings = {
  classLat: null,
  classLng: null,
  radiusMeters: 100,
  windowMinutes: 15,
  windowOpenedAt: null,
  courseCode: "",
  topic: "",
  level: "",
  levelRestricted: false,
  customFields: [],
  classCode: "",
  classCodeEnabled: false,
  profileCheckEnabled: false,
  classCodeFormat: "numbers",
  classCodeLevel: "",
  sessionOpenCount: 0,
  activeSessionId: null,
  courses: ["PSY101", "PSY103", "PSY102"],
  departments: ["Law", "Sociology", "Psychology", "Social", "Management Science"],
};

// ── Settings ──────────────────────────────────────────────────────────────────
export function loadSettings(): AdminSettings {
  if (typeof window === "undefined") return defaultSettings;
  try {
    const raw = localStorage.getItem(SET_KEY);
    if (!raw) return defaultSettings;
    return { ...defaultSettings, ...JSON.parse(raw) };
  } catch {
    return defaultSettings;
  }
}

/** Keep this device's copy in step without writing to the database (the server already saved it). */
export function saveSettingsLocal(s: AdminSettings) {
  localStorage.setItem(SET_KEY, JSON.stringify(s));
  window.dispatchEvent(new Event("att:settings"));
}

export function saveSettings(s: AdminSettings) {
  localStorage.setItem(SET_KEY, JSON.stringify(s));
  window.dispatchEvent(new Event("att:settings"));
  sync(supabase?.from("admin_settings").upsert({ id: "default", data: s }));
}

// ── Records ───────────────────────────────────────────────────────────────────
// Records live in memory; browser storage (about 5 MB) gets a copy, without
// photos if they don't fit, so a class of 2,000 selfies never breaks saving.
let recCache: AttendanceRecord[] | null = null;

function writeRecords(recs: AttendanceRecord[]) {
  recCache = recs;
  try {
    localStorage.setItem(REC_KEY, JSON.stringify(recs));
  } catch {
    try {
      const slim = recs.map((r) => {
        if (!r.customFields?.photo) return r;
        const { photo: _photo, ...rest } = r.customFields;
        return { ...r, customFields: rest };
      });
      localStorage.setItem(REC_KEY, JSON.stringify(slim));
    } catch { /* storage full or blocked: memory copy still works */ }
  }
}

// Another tab changed the records: drop the in-memory copy so we re-read
if (typeof window !== "undefined") {
  window.addEventListener("storage", (e) => { if (e.key === REC_KEY) recCache = null; });
}

export function loadRecords(): AttendanceRecord[] {
  if (typeof window === "undefined") return [];
  if (recCache) return recCache;
  try {
    recCache = JSON.parse(localStorage.getItem(REC_KEY) || "[]") as AttendanceRecord[];
    return recCache;
  } catch {
    return [];
  }
}

export function findStudentByMatric(matricNumber: string): AttendanceRecord | null {
  const records = loadRecords();
  return records.find(r => r.matricNumber === matricNumber) || null;
}

export function updateStudentClassCode(matricNumber: string, classCode: string): void {
  const records = loadRecords();
  const updated = records.map(r => {
    if (r.matricNumber === matricNumber) {
      return { ...r, assignedClassCode: classCode };
    }
    return r;
  });
  writeRecords(updated);
  window.dispatchEvent(new Event("att:records"));
  
  // Sync to Supabase
  if (supabase) {
    const student = updated.find(r => r.matricNumber === matricNumber);
    if (student) {
      sync(supabase.from("attendance_records").update({ assigned_class_code: classCode }).eq("matric_number", matricNumber));
    }
  }
}

export function saveRecords(records: AttendanceRecord[]) {
  writeRecords(records);
  window.dispatchEvent(new Event("att:records"));
}

export async function addRecord(r: AttendanceRecord): Promise<void> {
  if (supabase) {
    const { error } = await supabase.from("attendance_records").upsert(recordToDb(r));
    if (error) throw new Error(error.message);
  }
  const all = loadRecords();
  all.push(r);
  saveRecords(all);
}

export function syncRecord(r: AttendanceRecord) {
  sync(supabase?.from("attendance_records").upsert(recordToDb(r)));
}

export function deleteRecordById(id: string, current: AttendanceRecord[]) {
  saveRecords(current.filter((r) => r.id !== id));
  sync(supabase?.from("attendance_records").delete().eq("id", id));
}

export function clearAllRecords() {
  saveRecords([]);
  sync(supabase?.from("attendance_records").delete().gte("created_at", "1970-01-01T00:00:00Z"));
}

// ── Sessions ──────────────────────────────────────────────────────────────────
export function loadSessions(): AttendanceSession[] {
  if (typeof window === "undefined") return [];
  try {
    return JSON.parse(localStorage.getItem(SES_KEY) || "[]") as AttendanceSession[];
  } catch {
    return [];
  }
}

export function saveSessions(sessions: AttendanceSession[]) {
  localStorage.setItem(SES_KEY, JSON.stringify(sessions));
  window.dispatchEvent(new Event("att:sessions"));
}

export function addSession(s: AttendanceSession) {
  const all = loadSessions();
  all.push(s);
  saveSessions(all);
  sync(supabase?.from("attendance_sessions").upsert(sessionToDb(s)));
}

export function closeSession(id: string, closedAt: string) {
  saveSessions(loadSessions().map((s) => (s.id === id ? { ...s, closedAt } : s)));
  sync(supabase?.from("attendance_sessions").update({ closed_at: closedAt }).eq("id", id));
}

export function clearSessions() {
  saveSessions([]);
  // Mark that sessions were intentionally cleared so syncFromSupabase won't re-populate them
  localStorage.setItem("att.sessions.cleared.v1", "true");
  sync(supabase?.from("attendance_sessions").delete().gte("opened_at", "1970-01-01T00:00:00Z"));
}

// ── Attendance links ──────────────────────────────────────────────────────────

/**
 * "Mark from anywhere" links: the lecturer chose not to check that students are
 * in the hall. The link gets a circle bigger than the Earth, so the check-in
 * server accepts any location. Students still share their location, so the
 * live photo carries where they were.
 */
export const ANYWHERE_RADIUS = 20_100_000;
/** Any fixed point works as the centre of an anywhere circle (Ado-Ekiti). */
export const ANYWHERE_CENTRE = { lat: 7.718624, lng: 5.253971 };
export function isAnywhereLink(l: { anchorRadius?: number | null } | null | undefined): boolean {
  return (l?.anchorRadius ?? 0) >= ANYWHERE_RADIUS;
}
/** Flags that only mean something when the student had to be in the hall. */
const HALL_FLAGS = new Set(["gps_too_still", "gps_round", "same_spot", "on_pin", "off_campus_net", "loc_far", "loc_code"]);
let anywhereCache: { raw: string | null; ids: Set<string> } = { raw: null, ids: new Set() };
/**
 * Was this check-in made through a link open from anywhere? Decided from the
 * lecturer's own copy of the link, never from what the student's phone sent.
 */
export function isAnywhereRecord(linkId: string | null | undefined): boolean {
  if (!linkId || typeof window === "undefined") return false;
  let raw: string | null = null;
  try { raw = localStorage.getItem(LINKS_KEY); } catch { return false; }
  if (raw !== anywhereCache.raw) {
    let ids = new Set<string>();
    try { ids = new Set((JSON.parse(raw || "[]") as AttendanceLink[]).filter(isAnywhereLink).map((l) => l.id)); } catch { /* keep empty */ }
    anywhereCache = { raw, ids };
  }
  return anywhereCache.ids.has(linkId);
}
/** The record's flags, without the location ones when it came from an anywhere link. */
export function activeFlags(cf: Record<string, unknown> | undefined, linkId?: string | null): string {
  const f = String(cf?.flags ?? "");
  if (!isAnywhereRecord(linkId)) return f;
  return f.split(",").filter((x) => x && !HALL_FLAGS.has(x.trim())).join(",");
}

function linkToDb(l: AttendanceLink): Row {
  return {
    id: l.id,
    course_code: l.courseCode,
    title: l.title,
    token: l.token,
    is_active: l.isActive,
    created_by: l.createdBy,
    created_at: l.createdAt,
    expires_at: l.expiresAt,
    assign_class_code: l.assignClassCode ?? false,
    ...(l.requireRoomCode ? { require_room_code: true } : {}),
    link_type: l.linkType ?? "attendance",
    test_id: l.testId ?? null,
    // Only sent when the lecturer verified a location, so databases that
    // haven't run lecturer-location-migration.sql keep working.
    ...(l.anchorLat != null && l.anchorLng != null
      ? {
          anchor_lat: l.anchorLat,
          anchor_lng: l.anchorLng,
          anchor_accuracy: l.anchorAccuracy ?? null,
          anchor_radius: l.anchorRadius ?? null,
          anchor_at: l.anchorAt ?? null,
        }
      : {}),
  };
}

function linkFromDb(row: Row): AttendanceLink {
  return {
    id: row.id,
    courseCode: row.course_code || "",
    title: row.title || "",
    token: row.token,
    isActive: Boolean(row.is_active),
    createdBy: row.created_by || "admin",
    createdAt: row.created_at,
    expiresAt: row.expires_at,
    assignClassCode: Boolean(row.assign_class_code),
    requireRoomCode: Boolean(row.require_room_code),
    linkType: (row.link_type as "attendance" | "test" | undefined) || undefined,
    testId: row.test_id || undefined,
    anchorLat: row.anchor_lat ?? undefined,
    anchorLng: row.anchor_lng ?? undefined,
    anchorAccuracy: row.anchor_accuracy ?? undefined,
    anchorRadius: row.anchor_radius ?? undefined,
    anchorAt: row.anchor_at ?? undefined,
  };
}

// Ensure backward compatibility for links created before linkType was added
function ensureLinkType(link: AttendanceLink): AttendanceLink {
  if (!link.linkType) {
    return { ...link, linkType: "attendance" as const };
  }
  return link;
}

// Ensure backward compatibility for test links
function ensureTestLinkType(link: TestLink): TestLink {
  // Test links don't have linkType field since they're inherently test links
  return link;
}

export function loadLinks(): AttendanceLink[] {
  if (typeof window === "undefined") return [];
  try {
    const links = JSON.parse(localStorage.getItem(LINKS_KEY) || "[]") as AttendanceLink[];
    return links.map(ensureLinkType);
  } catch {
    return [];
  }
}

export function saveLinks(links: AttendanceLink[]) {
  localStorage.setItem(LINKS_KEY, JSON.stringify(links));
  window.dispatchEvent(new Event("att:links"));
}

async function addLinkInner(l: AttendanceLink): Promise<void> {
  // Save locally first so the lecturer sees it immediately
  const all = loadLinks();
  all.push(l);
  saveLinks(all);

  if (supabase) {
    const row = linkToDb(l);
    let { error } = await supabase.from("attendance_links").upsert(row);

    if (error && /anchor_/.test(error.message)) {
      throw new Error(
        "Lecturer location columns are missing. Run lecturer-location-migration.sql in the Supabase SQL Editor, then try again.",
      );
    }
    if (error && /require_room_code/.test(error.message)) {
      throw new Error("The projector code option needs simple-checkin.sql. Run it in the Supabase SQL Editor, or switch the projector code off.");
    }
    if (error) {
      // If the error is because assign_class_code or link_type column doesn't exist yet
      // (migration not run), retry without those columns so the link still saves.
      if (
        error.message.includes("assign_class_code") ||
        error.message.includes("link_type") ||
        error.message.includes("schema cache")
      ) {
        const { assign_class_code: _dropped, link_type: _dropped2, ...rowWithout } = row as Record<string, unknown>;
        const retry = await supabase.from("attendance_links").upsert(rowWithout);
        if (retry.error) {
          throw new Error(retry.error.message);
        }
        // Warn the lecturer without blocking them
        console.warn(
          "attendance_links.assign_class_code or link_type column not found. " +
          "Run attendance-links-migration.sql in Supabase to enable the class-code and link-type features on links."
        );
        return;
      }
      // Any other error — surface it
      throw new Error(error.message);
    }
  }
}

/**
 * Save a new link. If the database refuses it, take it back off this device
 * too, so a QR code is never shown for a link students can't open.
 */
export async function addLink(l: AttendanceLink): Promise<void> {
  try {
    await addLinkInner(l);
  } catch (e) {
    saveLinks(loadLinks().filter((x) => x.id !== l.id));
    throw e;
  }
}

export function disableLink(id: string) {
  saveLinks(loadLinks().map((l) => (l.id === id ? { ...l, isActive: false } : l)));
  sync(supabase?.from("attendance_links").update({ is_active: false }).eq("id", id));
}

export function deleteLink(id: string) {
  saveLinks(loadLinks().filter((l) => l.id !== id));
  sync(supabase?.from("attendance_links").delete().eq("id", id));
}

/** Lecturer only: how many check-ins a link has in the database (null when it can't be reached). */
export async function countLinkRecords(linkId: string): Promise<number | null> {
  if (!supabase) return null;
  const { count, error } = await supabase.from("attendance_records").select("id", { count: "exact", head: true }).eq("link_id", linkId);
  return error ? null : count ?? 0;
}

/** Lecturer only: delete every check-in made through one link. The link itself stays. */
export async function deleteLinkRecords(linkId: string): Promise<{ ok: true } | { ok: false; message: string }> {
  if (!supabase) return { ok: false, message: "Database not configured." };
  const { error } = await supabase.from("attendance_records").delete().eq("link_id", linkId);
  if (error) return { ok: false, message: error.message };
  saveRecords(loadRecords().filter((r) => r.linkId !== linkId));
  return { ok: true };
}

/** The made-up check-ins a load test leaves behind (matric LOADTEST/…, phone loadtest-device-…). Never matches a real student. */
function loadTestRows<T extends { like: (c: string, v: string) => T }>(q: T): T {
  return q.like("matric_number", "LOADTEST/%").like("device_id", "loadtest-device-%");
}
export async function countLoadTestRecords(): Promise<number | null> {
  if (!supabase) return null;
  const { count, error } = await loadTestRows(supabase.from("attendance_records").select("id", { count: "exact", head: true }));
  return error ? null : count ?? 0;
}
export async function deleteLoadTestRecords(): Promise<boolean> {
  if (!supabase) return false;
  const { error } = await loadTestRows(supabase.from("attendance_records").delete());
  if (error) return false;
  saveRecords(loadRecords().filter((r) => !(r.matricNumber.startsWith("LOADTEST/") && r.deviceId.startsWith("loadtest-device-"))));
  return true;
}

export function getLinkByToken(token: string): AttendanceLink | null {
  return loadLinks().find((l) => l.token === token) || null;
}

export function isLinkValid(l: AttendanceLink, now = new Date()): boolean {
  return l.isActive && new Date(l.expiresAt) > now;
}

/** Generate a cryptographically-random URL-safe token */
export function generateToken(): string {
  const arr = new Uint8Array(18);
  crypto.getRandomValues(arr);
  return Array.from(arr)
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

/**
 * Fetch a single link by token.
 * Returns the link, null if not found, or throws with message "db_error" if
 * Supabase is reachable but the query failed (e.g. migration not yet run).
 */
export async function fetchLinkByToken(token: string): Promise<AttendanceLink | null> {
  return (await fetchLinkOrUnknown(token)) ?? null;
}

/**
 * Same lookup, but `undefined` means "couldn't check right now" (the database
 * is busy or down). The check-in page then keeps what it already shows and
 * asks our own site again later. It must NOT go to the database itself here:
 * with a thousand pages open, every one of them piling slow requests onto a
 * struggling database is what keeps it down.
 */
export async function fetchLinkOrUnknown(token: string): Promise<AttendanceLink | null | undefined> {
  // Always try localStorage first (covers the lecturer's own device without a round-trip)
  const local = getLinkByToken(token);

  if (!supabase) return local;

  // First ask our own site, which repeats one answer to everybody for a few seconds.
  // In a big class this keeps thousands of identical questions away from the database.
  if (typeof window !== "undefined") {
    try {
      const res = await fetch(`/api/link/${encodeURIComponent(token)}`, { signal: AbortSignal.timeout(6000), headers: { accept: "application/json" } });
      if (res.ok && (res.headers.get("content-type") || "").includes("json")) {
        const body = (await res.json()) as { row?: Record<string, unknown> | null };
        if (body && "row" in body) return body.row ? linkFromDb(body.row as never) : null;
      }
      // Only a site without this route (404) may ask the database directly
      if (res.status !== 404) return local ?? undefined;
    } catch { return local ?? undefined; }
  }

  try {
    // Students: server function that returns only this link, without the lecturer's GPS
    const rpc = await supabase.rpc("get_attendance_link", { p_token: token });
    if (!rpc.error) {
      const row = Array.isArray(rpc.data) ? rpc.data[0] : rpc.data;
      return row ? linkFromDb(row) : null;
    }

    // Older databases without security-fixes.sql: read the table directly
    const { data, error } = await supabase
      .from("attendance_links")
      .select("*")
      .eq("token", token)
      .maybeSingle();

    if (error) {
      // If the table doesn't exist yet (migration not run), fall back to local
      // so the lecturer's own device still works. For students on other devices,
      // local will be null and they'll see the "not found" state.
      console.warn("fetchLinkByToken Supabase error:", error.message);
      return local;
    }

    if (!data) return null; // Link genuinely not found in DB
    return linkFromDb(data);
  } catch {
    return local;
  }
}

/**
 * Fetch a test link by token (for test-specific links).
 * Returns the test link, null if not found, or throws with message "db_error" if
 * Supabase is reachable but the query failed.
 */
/** Test link plus its test (without answers) for the student page */
export async function fetchTestLinkWithTest(token: string): Promise<{ link: TestLink; test: TestConfig | null } | null | "legacy"> {
  if (!supabase) return null;
  const r = await supabase.rpc("get_test_link", { p_token: token });
  if (r.error) return rpcMissing(r.error) ? "legacy" : null;
  const d = r.data as { link?: Row; test?: Row } | null;
  if (!d?.link) return null;
  return { link: testLinkFromDb(d.link), test: d.test ? testFromDb(d.test) : null };
}

export async function fetchTestLinkByToken(token: string): Promise<TestLink | null> {
  if (!supabase) return null;

  try {
    const { data, error } = await supabase
      .from("test_links")
      .select("*")
      .eq("token", token)
      .maybeSingle();

    if (error) {
      console.warn("fetchTestLinkByToken Supabase error:", error.message);
      return null;
    }

    if (!data) return null; // Link genuinely not found in DB
    return testLinkFromDb(data);
  } catch {
    return null;
  }
}

/** Fetch all links for a course directly from Supabase */
export async function fetchLinksFromSupabase(): Promise<AttendanceLink[]> {
  if (!supabase) return loadLinks();
  const { data, error } = await supabase
    .from("attendance_links")
    .select("*")
    .order("created_at", { ascending: false });
  if (error || !data) return loadLinks();
  return data.map(linkFromDb).map(ensureLinkType);
}

/**
 * Check if a student has already marked attendance for a given course today
 * across ALL links (Option B — once per course per day).
 */
export function hasMarkedAttendanceForCourseToday(
  matricNumber: string,
  courseCode: string,
  dayKey: string
): boolean {
  return loadRecords().some(
    (r) =>
      r.matricNumber.toLowerCase() === matricNumber.toLowerCase() &&
      r.courseCode.toUpperCase() === courseCode.toUpperCase() &&
      r.dayKey === dayKey
  );
}

/**
 * Check if a device has already submitted attendance for a given course today.
 * This is the phone-level lock — even if someone clears cookies, the Supabase
 * check (below) is the authoritative source; this is the fast local check.
 */
export function hasDeviceMarkedAttendanceToday(
  deviceId: string,
  courseCode: string,
  dayKey: string
): boolean {
  return loadRecords().some(
    (r) =>
      r.deviceId === deviceId &&
      r.courseCode.toUpperCase() === courseCode.toUpperCase() &&
      r.dayKey === dayKey
  );
}

/**
 * Server-side (Supabase) check: has this device already submitted for this
 * course today? Returns false if Supabase is unavailable (fails open so
 * students aren't blocked offline).
 */
export async function hasDeviceMarkedAttendanceTodayRemote(
  deviceId: string,
  courseCode: string,
  dayKey: string
): Promise<boolean> {
  if (!supabase) return false;
  try {
    void dayKey; // the server works out today's date itself
    const { data } = await supabase.rpc("device_checked_in_today", { p_device: deviceId, p_course: courseCode });
    return data === true;
  } catch {
    return false; // fail open — don't block students if DB is unreachable
  }
}

// ── Tests ─────────────────────────────────────────────────────────────────────
export function loadTests(): TestConfig[] {
  if (typeof window === "undefined") return [];
  try {
    return JSON.parse(localStorage.getItem(TST_KEY) || "[]") as TestConfig[];
  } catch {
    return [];
  }
}

export function saveTests(tests: TestConfig[]) {
  localStorage.setItem(TST_KEY, JSON.stringify(tests));
  window.dispatchEvent(new Event("att:tests"));
}

/**
 * Fetch the currently active test directly from Supabase.
 * This is what students call on page load so they always see the live state
 * regardless of what's in their localStorage.
 */
/** True when a server function from tests-secure.sql isn't installed yet */
const rpcMissing = (e: { message?: string; code?: string } | null) =>
  !!e && (e.code === "PGRST202" || /could not find the function|does not exist/i.test(e.message ?? ""));

/** Student-safe test from get_active_test()/get_test_link(): no answers, no marking guide */
async function fetchStudentActiveTest(): Promise<{ data: Row | null; legacy: boolean }> {
  const r = await supabase!.rpc("get_active_test");
  if (!r.error) return { data: (r.data as Row | null) ?? null, legacy: false };
  if (!rpcMissing(r.error)) return { data: null, legacy: false };
  // tests-secure.sql not run yet: old direct read
  const { data } = await supabase!.from("test_configs").select("*").eq("is_active", true).limit(1).maybeSingle();
  return { data: data ?? null, legacy: true };
}

/** Keep a lecturer's full copy (with answers) when a stripped student copy arrives */
function mergeTestLocally(test: TestConfig, all: TestConfig[]): TestConfig[] {
  const idx = all.findIndex((t) => t.id === test.id);
  const stripped = test.questions.some((q) => q.correctIndex === undefined);
  if (idx >= 0) all[idx] = stripped ? { ...test, questions: all[idx].questions } : test;
  else all.push(test);
  return all;
}

export async function fetchActiveTestFromSupabase(): Promise<TestConfig | null> {
  if (!supabase) return getActiveTest();
  try {
    const { data } = await fetchStudentActiveTest();
    if (!data) return null;
    const test = testFromDb(data);
    // Sync into localStorage so getActiveTest() stays consistent
    const all = mergeTestLocally(test, loadTests());
    // Deactivate any other tests locally
    const synced = all.map((t) => ({ ...t, isActive: t.id === test.id }));
    localStorage.setItem(TST_KEY, JSON.stringify(synced));
    window.dispatchEvent(new Event("att:tests"));
    return test;
  } catch {
    return getActiveTest(); // fall back to local
  }
}

/**
 * Poll Supabase for the active test state (called by the landing page on a timer).
 * Also handles the case where the lecturer deactivates a test — clears it locally.
 */
export async function pollActiveTest(): Promise<TestConfig | null> {
  if (!supabase) return getActiveTest();
  try {
    const { data } = await fetchStudentActiveTest();

    if (!data) {
      // No active test in DB — make sure local state reflects that
      const local = loadTests();
      if (local.some((t) => t.isActive)) {
        const cleared = local.map((t) => ({ ...t, isActive: false }));
        localStorage.setItem(TST_KEY, JSON.stringify(cleared));
        window.dispatchEvent(new Event("att:tests"));
      }
      return null;
    }

    const test = testFromDb(data);
    const local = loadTests();
    const needsUpdate = !local.some((t) => t.id === test.id && t.isActive);
    if (needsUpdate) {
      const merged = mergeTestLocally(test, local);
      const synced = merged.map((t) => ({ ...t, isActive: t.id === test.id }));
      localStorage.setItem(TST_KEY, JSON.stringify(synced));
      window.dispatchEvent(new Event("att:tests"));
    }
    return test;
  } catch {
    return getActiveTest();
  }
}

export function addTest(t: TestConfig) {
  const all = loadTests();
  all.push(t);
  saveTests(all);
  upsertTestRemote(t);
}

/** Save a test; if tests-secure.sql hasn't added the warning column yet, save without it */
function upsertTestRemote(t: TestConfig) {
  if (!supabase) return;
  supabase.from("test_configs").upsert(testToDb(t)).then(({ error }) => {
    if (error && /warning/.test(error.message)) {
      const { warning: _w, ...rest } = testToDb(t);
      sync(supabase?.from("test_configs").upsert(rest));
    } else if (error) {
      console.warn("Saving test failed:", error.message);
    }
  });
}

export function updateTest(t: TestConfig) {
  saveTests(loadTests().map((x) => (x.id === t.id ? t : x)));
  upsertTestRemote(t);
}

export function deleteTest(id: string) {
  saveTests(loadTests().filter((t) => t.id !== id));
  sync(supabase?.from("test_configs").delete().eq("id", id));
}

export function setTestActive(id: string, isActive: boolean) {
  const updated = loadTests().map((t) => ({ ...t, isActive: t.id === id ? isActive : false }));
  saveTests(updated);
  updated.forEach((t) => sync(supabase?.from("test_configs").upsert(testToDb(t))));
}

export function getActiveTest(): TestConfig | null {
  return loadTests().find((t) => t.isActive) ?? null;
}

// ── Test submissions ───────────────────────────────────────────────────────────
export function loadTestSubmissions(): TestSubmission[] {
  if (typeof window === "undefined") return [];
  try {
    return JSON.parse(localStorage.getItem(TSUB_KEY) || "[]") as TestSubmission[];
  } catch {
    return [];
  }
}

export function saveTestSubmissions(subs: TestSubmission[]) {
  localStorage.setItem(TSUB_KEY, JSON.stringify(subs));
  window.dispatchEvent(new Event("att:test-submissions"));
}

export function addTestSubmission(s: TestSubmission) {
  const all = loadTestSubmissions();
  all.push(s);
  saveTestSubmissions(all);
  if (!supabase) return;
  // If test-integrity.sql hasn't been run yet, save the result without the flags
  supabase.from("test_submissions").upsert(submissionToDb(s)).then(({ error }) => {
    if (error && /theory/.test(error.message)) {
      console.error("Theory answers need test-integrity.sql", error.message);
    }
    if (error && /integrity/.test(error.message)) {
      const { integrity: _skip, ...rest } = submissionToDb(s);
      sync(supabase?.from("test_submissions").upsert(rest));
    }
  });
}

/**
 * Student submit: the server marks the paper (tests-secure.sql). Returns the
 * saved result plus the correct options for the answer review.
 */
export async function submitTestRemote(s: TestSubmission): Promise<
  | { ok: true; submission: TestSubmission; correct: (number | null)[] | null }
  | { ok: false; reason: "already_taken" | "test_closed" | "error"; message: string }
> {
  if (!supabase) { addTestSubmission(s); return { ok: true, submission: s, correct: null }; }
  const r = await supabase.rpc("submit_test", { p: submissionToDb(s) });
  if (r.error) {
    if (rpcMissing(r.error)) { addTestSubmission(s); return { ok: true, submission: s, correct: null }; }
    if (/already_taken/.test(r.error.message)) return { ok: false, reason: "already_taken", message: "You have already taken this test." };
    if (/test_closed/.test(r.error.message)) return { ok: false, reason: "test_closed", message: "This test has been closed by your lecturer." };
    return { ok: false, reason: "error", message: "Couldn't submit your test. Check your internet and tap Submit again." };
  }
  const row = r.data as Row & { correct?: (number | null)[] };
  const saved = submissionFromDb(row);
  const all = loadTestSubmissions(); all.push(saved); saveTestSubmissions(all);
  return { ok: true, submission: saved, correct: row.correct ?? null };
}

export function syncTestSubmission(s: TestSubmission) {
  sync(supabase?.from("test_submissions").upsert(submissionToDb(s)));
}

/**
 * Fast local check: has this device already submitted this test?
 * Same device-level lock used for attendance — checked independently of
 * matric number so re-entering a different matric on the same phone doesn't
 * unlock a second attempt.
 */
export function hasDeviceTakenTest(deviceId: string, testId: string): TestSubmission | null {
  return loadTestSubmissions().find((s) => s.deviceId === deviceId && s.testId === testId) ?? null;
}

/**
 * Server-side (Supabase) check: has this device already submitted this test?
 * Returns null if Supabase is unavailable (fails open so students aren't
 * blocked offline) or if the app was never synced from Supabase locally.
 */
export async function hasDeviceTakenTestRemote(
  deviceId: string,
  testId: string
): Promise<TestSubmission | null> {
  if (!supabase) return null;
  try {
    const r = await supabase.rpc("test_taken", { p_test_id: testId, p_device_id: deviceId });
    if (!r.error) return r.data ? submissionFromDb(r.data as Row) : null;
    if (!rpcMissing(r.error)) return null;
    const { data } = await supabase
      .from("test_submissions")
      .select("*")
      .eq("device_id", deviceId)
      .eq("test_id", testId)
      .limit(1)
      .maybeSingle();
    return data ? submissionFromDb(data) : null;
  } catch {
    return null; // fail open — don't block students if DB is unreachable
  }
}

// ── Class code tracking ───────────────────────────────────────────────────────

/** Key: matric (lower) → unique code assigned to that student */
const STUDENT_CODES_KEY = "att.student.codes.v1";

/** Key: matric (lower) → flagged for sharing someone else's code */
const CODE_FRAUD_KEY = "att.code.fraud.v1";

export function getUsedClassCodes(): string[] {
  if (typeof window === "undefined") return [];
  try {
    return JSON.parse(localStorage.getItem(CODE_USED_KEY) || "[]") as string[];
  } catch {
    return [];
  }
}

export function hasUsedClassCode(matricNumber: string): boolean {
  return getUsedClassCodes().includes(matricNumber.trim().toLowerCase());
}

export function markClassCodeUsed(matricNumber: string) {
  const used = getUsedClassCodes();
  const key = matricNumber.trim().toLowerCase();
  if (!used.includes(key)) {
    used.push(key);
    localStorage.setItem(CODE_USED_KEY, JSON.stringify(used));
  }
}

/** Returns the matric→code map */
function getStudentCodeMap(): Record<string, string> {
  if (typeof window === "undefined") return {};
  try {
    return JSON.parse(localStorage.getItem(STUDENT_CODES_KEY) || "{}") as Record<string, string>;
  } catch {
    return {};
  }
}

function randomCodeSuffix(format: "numbers" | "id"): string {
  return format === "numbers"
    ? String(Math.floor(1000 + Math.random() * 9000))
    : Math.random().toString(36).slice(2, 6).toUpperCase();
}

/** Checks whether a candidate class code is already assigned to anyone — locally
 *  (this device) or in Supabase (any other student's device). Students each
 *  generate their code on their own phone, so the local-only map alone can't
 *  catch collisions between two different students; this closes that gap.
 */
async function isClassCodeTaken(code: string): Promise<boolean> {
  if (Object.values(getStudentCodeMap()).includes(code)) return true;
  if (!supabase) return false;
  try {
    const { data } = await supabase
      .from("attendance_records")
      .select("id")
      .eq("assigned_class_code", code)
      .limit(1)
      .maybeSingle();
    return Boolean(data);
  } catch {
    return false; // fail open — don't block a student if the DB is unreachable
  }
}

/** Generate (or retrieve) a unique class code for a specific student.
 *  The code is derived from the global classCode prefix + a short unique suffix,
 *  so the lecturer's format preference is preserved. Retries against Supabase
 *  until the suffix doesn't collide with any other student's code, since each
 *  student generates theirs independently on their own device.
 */
export async function generateStudentClassCode(
  matricNumber: string,
  globalCode: string,
  format: "numbers" | "id" = "numbers"
): Promise<string> {
  const map = getStudentCodeMap();
  const key = matricNumber.trim().toLowerCase();

  // Already assigned — return the same code every time
  if (map[key]) return map[key];

  let code: string | null = null;
  for (let attempt = 0; attempt < 15 && !code; attempt++) {
    const candidate = `${globalCode}-${randomCodeSuffix(format)}`;
    if (!(await isClassCodeTaken(candidate))) code = candidate;
  }
  // Astronomically unlikely fallback: a timestamp-derived suffix is unique by construction
  if (!code) code = `${globalCode}-${Date.now().toString(36).toUpperCase().slice(-5)}`;

  map[key] = code;
  localStorage.setItem(STUDENT_CODES_KEY, JSON.stringify(map));
  return code;
}

/** Return the unique code stored for a matric, or null if none assigned yet */
export function getStudentCode(matricNumber: string): string | null {
  const map = getStudentCodeMap();
  return map[matricNumber.trim().toLowerCase()] ?? null;
}

/** Validate that the code a student typed matches their own assigned code.
 *  Returns true = valid, false = wrong code (possibly someone else's).
 */
export function validateStudentCode(matricNumber: string, enteredCode: string): boolean {
  const assigned = getStudentCode(matricNumber);
  if (!assigned) return false;
  return assigned.trim().toLowerCase() === enteredCode.trim().toLowerCase();
}

/** Mark a student as having attempted to use a code that wasn't theirs */
export function flagCodeFraud(matricNumber: string, enteredCode: string) {
  if (typeof window === "undefined") return;
  try {
    const fraudMap: Record<string, { enteredCode: string; at: string }[]> =
      JSON.parse(localStorage.getItem(CODE_FRAUD_KEY) || "{}");
    const key = matricNumber.trim().toLowerCase();
    if (!fraudMap[key]) fraudMap[key] = [];
    fraudMap[key].push({ enteredCode, at: new Date().toISOString() });
    localStorage.setItem(CODE_FRAUD_KEY, JSON.stringify(fraudMap));
    // Sync fraud flag to Supabase so the lecturer can see it
    sync(supabase?.rpc("flag_code_fraud", { p_matric: matricNumber.trim(), p_entered: enteredCode }));
  } catch {
    // non-fatal
  }
}

/** Get all flagged fraud attempts (for admin display) */
export function getCodeFraudMap(): Record<string, { enteredCode: string; at: string }[]> {
  if (typeof window === "undefined") return {};
  try {
    return JSON.parse(localStorage.getItem(CODE_FRAUD_KEY) || "{}");
  } catch {
    return {};
  }
}

/** Clear all stored student codes and fraud flags (call when lecturer resets class code) */
export function clearStudentCodes() {
  localStorage.removeItem(STUDENT_CODES_KEY);
  localStorage.removeItem(CODE_FRAUD_KEY);
}

// ── Test links ───────────────────────────────────────────────────────────────────
export function loadTestLinks(): TestLink[] {
  if (typeof window === "undefined") return [];
  try {
    const links = JSON.parse(localStorage.getItem(TEST_LINKS_KEY) || "[]") as TestLink[];
    return links.map(ensureTestLinkType);
  } catch {
    return [];
  }
}

export function saveTestLinks(links: TestLink[]) {
  localStorage.setItem(TEST_LINKS_KEY, JSON.stringify(links));
  window.dispatchEvent(new Event("att:test-links"));
}

export async function addTestLink(t: TestLink): Promise<void> {
  // Save locally first so the lecturer sees it immediately
  const all = loadTestLinks();
  all.push(t);
  saveTestLinks(all);

  if (supabase) {
    const row = testLinkToDb(t);
    let { error } = await supabase.from("test_links").upsert(row);

    if (error) {
      // If the table doesn't exist yet (migration not run), still save locally
      console.warn("test_links table may not exist. Run migration to enable cloud sync.");
      return;
    }
  }
}

export function deleteTestLink(id: string) {
  saveTestLinks(loadTestLinks().filter((t) => t.id !== id));
  sync(supabase?.from("test_links").delete().eq("id", id));
}

export function getTestLinkByToken(token: string): TestLink | null {
  return loadTestLinks().find((l) => l.token === token) || null;
}

// ── Window helpers ────────────────────────────────────────────────────────────
export function isWindowOpen(s: AdminSettings, now = new Date()): boolean {
  if (!s.windowOpenedAt) return false;
  if (s.windowMinutes <= 0) return true;
  const opened = new Date(s.windowOpenedAt).getTime();
  return now.getTime() - opened <= s.windowMinutes * 60_000;
}

export function minutesRemaining(s: AdminSettings, now = new Date()): number {
  if (!s.windowOpenedAt) return 0;
  if (s.windowMinutes <= 0) return Infinity;
  const opened = new Date(s.windowOpenedAt).getTime();
  const remainingMs = s.windowMinutes * 60_000 - (now.getTime() - opened);
  return Math.max(0, Math.ceil(remainingMs / 60_000));
}

// ── Supabase fetch — populates localStorage from remote ───────────────────────
type AllData = {
  settings: AdminSettings | null;
  records: AttendanceRecord[];
  sessions: AttendanceSession[];
  tests: TestConfig[];
  testSubmissions: TestSubmission[];
  links: AttendanceLink[];
};

/**
 * How far back the app loads records at first. Older ones load on request
 * ("Load older" on Records), so a big school doesn't download years of
 * check-ins every time a lecturer opens the dashboard.
 */
export const RECORD_WINDOW_DAYS = 60;
let recordsLoadedSince: string | null = null;
export function getRecordsLoadedSince(): string | null { return recordsLoadedSince; }

/** Records in a time range, 1,000 at a time (Supabase returns at most 1,000 rows per request). */
async function fetchAllRecordRows(sinceIso?: string | null, beforeIso?: string | null): Promise<{ data: Row[] | null }> {
  if (!supabase) return { data: null };
  const since = sinceIso === undefined ? new Date(Date.now() - RECORD_WINDOW_DAYS * 86_400_000).toISOString() : sinceIso;
  if (sinceIso === undefined) recordsLoadedSince = since;
  const all: Row[] = [];
  for (let from = 0; from < 100_000; from += 1000) {
    let q = supabase.from("attendance_records").select("*");
    if (since) q = q.gte("submitted_at", since);
    if (beforeIso) q = q.lt("submitted_at", beforeIso);
    const { data, error } = await q.order("submitted_at", { ascending: false }).range(from, from + 999);
    if (error) return { data: all.length ? all : null };
    all.push(...(data as Row[]));
    if (!data || data.length < 1000) break;
  }
  return { data: all };
}

export async function fetchAllFromSupabaseOnce(): Promise<AllData | null> {
  if (!supabase) return null;
  try {
    const [settingsRes, recordsRes, sessionsRes, testsRes, subsRes, linksRes] = await Promise.all([
      supabase.from("admin_settings").select("data").eq("id", "default").maybeSingle(),
      fetchAllRecordRows(),
      supabase.from("attendance_sessions").select("*"),
      supabase.from("test_configs").select("*"),
      supabase.from("test_submissions").select("*"),
      supabase.from("attendance_links").select("*").order("created_at", { ascending: false }),
    ]);

    return {
      settings: settingsRes.data ? (settingsRes.data.data as AdminSettings) : null,
      records: (recordsRes.data || []).map(recordFromDb),
      sessions: (sessionsRes.data || []).map(sessionFromDb),
      tests: (testsRes.data || []).map(testFromDb),
      testSubmissions: (subsRes.data || []).map(submissionFromDb),
      links: (linksRes.data || []).map(linkFromDb),
    };
  } catch {
    return null;
  }
}

// Every dashboard screen (and the frame and Nova around it) asks for a sync
// when it opens. Without these guards each page change downloaded the whole
// 60-day window several times over. Now: one download at a time, a full one
// at most every 10 minutes, and in between only the newest check-ins.
const FULL_SYNC_EVERY_MS = 10 * 60_000;
/** Recent check-ins are fetched again so late face results and flags arrive. */
const RECENT_OVERLAP_MS = 15 * 60_000;
let lastFullSync = 0;
let syncing: Promise<void> | null = null;

/** Brings the dashboard's data up to date. `force` always does a full download. */
export function syncFromSupabase(opts: { force?: boolean } = {}): Promise<void> {
  if (syncing) return syncing;
  const full = opts.force || Date.now() - lastFullSync > FULL_SYNC_EVERY_MS;
  syncing = (full ? fullSync() : syncRecentRecords()).finally(() => { syncing = null; });
  return syncing;
}

/** Check-ins from the last few minutes before our newest one, merged in by id. */
async function syncRecentRecords(): Promise<void> {
  if (!supabase || typeof window === "undefined") return;
  const current = loadRecords();
  const newest = current.reduce((m, r) => (r.submittedAt > m ? r.submittedAt : m), "");
  if (!newest) return fullSync();
  const since = new Date(new Date(newest).getTime() - RECENT_OVERLAP_MS).toISOString();
  const [{ data, error }, linksRes] = await Promise.all([
    supabase.from("attendance_records").select("*").gte("submitted_at", since).order("submitted_at", { ascending: false }).limit(1000),
    supabase.from("attendance_links").select("*").order("created_at", { ascending: false }),
  ]);
  if (!error && data) {
    if (data.length >= 1000) return fullSync(); // a lot arrived: take the full window instead
    const byId = new Map(current.map((r) => [r.id, r]));
    let changed = false;
    for (const row of data as Row[]) {
      const fresh = recordFromDb(row);
      const old = byId.get(fresh.id);
      if (!old || JSON.stringify(old) !== JSON.stringify(fresh)) { byId.set(fresh.id, fresh); changed = true; }
    }
    if (changed) {
      writeRecords([...byId.values()].sort((x, y) => y.submittedAt.localeCompare(x.submittedAt)));
      window.dispatchEvent(new Event("att:records"));
    }
  }
  if (!linksRes.error && linksRes.data && linksRes.data.length > 0) {
    localStorage.setItem(LINKS_KEY, JSON.stringify(linksRes.data.map(linkFromDb)));
    window.dispatchEvent(new Event("att:links"));
  }
}

async function fullSync(): Promise<void> {
  const data = await fetchAllFromSupabaseOnce();
  if (!data || typeof window === "undefined") return;
  lastFullSync = Date.now();

  if (data.settings) {
    localStorage.setItem(SET_KEY, JSON.stringify(data.settings));
    window.dispatchEvent(new Event("att:settings"));
  }
  if (data.records.length > 0) {
    writeRecords(data.records);
    window.dispatchEvent(new Event("att:records"));
  }
  const sessionsClearedFlag = localStorage.getItem("att.sessions.cleared.v1");
  if (data.sessions.length > 0 && !sessionsClearedFlag) {
    localStorage.setItem(SES_KEY, JSON.stringify(data.sessions));
    window.dispatchEvent(new Event("att:sessions"));
  }
  if (data.tests.length > 0) {
    localStorage.setItem(TST_KEY, JSON.stringify(data.tests));
    window.dispatchEvent(new Event("att:tests"));
  }
  if (data.testSubmissions.length > 0) {
    localStorage.setItem(TSUB_KEY, JSON.stringify(data.testSubmissions));
    window.dispatchEvent(new Event("att:test-submissions"));
  }
  if (data.links.length > 0) {
    localStorage.setItem(LINKS_KEY, JSON.stringify(data.links));
    window.dispatchEvent(new Event("att:links"));
  }
}

export { fetchAllFromSupabaseOnce as fetchAllFromSupabase };

// ── Lightweight settings-only fetch (used for student-side polling) ───────────
export async function fetchSettingsFromSupabase(): Promise<AdminSettings | null> {
  if (!supabase) return null;
  try {
    const { data } = await supabase
      .from("admin_settings")
      .select("data")
      .eq("id", "default")
      .maybeSingle();
    return data ? (data.data as AdminSettings) : null;
  } catch {
    return null;
  }
}


// ── Server-side check-in (security-hardening.sql) ────────────────────────────

export type SubmitAttendanceInput = {
  id: string;
  token: string;
  deviceId: string;
  fullName: string;
  matricNumber: string;
  department: string;
  phone: string;
  level: string;
  gender: Gender;
  topic: string;
  sessionId: string;
  roomCode: string;
  /** Pass from scanning the projector QR (stands in for the typed code) */
  roomPass?: string | null;
  lat: number | null;
  lng: number | null;
  accuracy: number | null;
  /** Distance between the selfie and the registered face (lower = closer); null if not registered */
  faceDistance: number | null;
  /** The selfie's face fingerprint, so the server can spot one face checking in under two names */
  faceDescriptor?: number[] | null;
  /** How the GPS behaved while the selfie camera was open (for fake-GPS flags) */
  gps?: { n: number; coordDistinct: number; accDistinct: number; spreadM: number };
  customFields: Record<string, string>;
};

export type ActiveAttendance = { token: string; courseCode: string; title: string; expiresAt: string };

/** Check-ins that are open right now, for the "Mark attendance now" button. */
export async function fetchActiveAttendance(): Promise<ActiveAttendance[]> {
  if (!supabase) return [];
  try {
    const { data, error } = await supabase.rpc("get_active_attendance");
    if (error || !Array.isArray(data)) return [];
    return (data as { token: string; course_code: string; title: string; expires_at: string }[])
      .map((r) => ({ token: r.token, courseCode: r.course_code, title: r.title, expiresAt: r.expires_at }));
  } catch { return []; }
}

/** Swap the live code in the projector QR for a 10-minute pass on this phone. */
export async function claimRoomPass(token: string, code: string, deviceId: string): Promise<string | null> {
  try {
    if (!supabase) return null;
    const { data, error } = await supabase.rpc("claim_room_pass", { p_token: token, p_code: code, p_device: deviceId });
    if (error) return null;
    return typeof data === "string" && data ? data : null;
  } catch { return null; }
}

export type SubmitAttendanceResult = {
  id: string;
  distance: number;
  classCode: string | null;
  dayKey: string;
  submittedAt: string;
};

/** Structured reason the server refused a check-in. */
export type CheckInErrorCode =
  | "not_found" | "closed" | "locked" | "wrong_code" | "weak_gps" | "no_gps"
  | "out_of_range" | "duplicate_device" | "duplicate_matric" | "invalid"
  | "no_location" | "not_configured" | "blocked" | "need_room_code" | "same_face" | "unknown";

export class CheckInError extends Error {
  code: CheckInErrorCode;
  /** out_of_range (older servers) → metres away; weak_gps → reported accuracy in metres */
  meters?: number;
  /** out_of_range (older servers) → the allowed radius */
  radius?: number;
  /** out_of_range → the phone is over 1.5 km from the class (no distance is sent back) */
  far?: boolean;
  constructor(code: CheckInErrorCode, message: string, meters?: number, radius?: number) {
    super(message);
    this.code = code;
    this.meters = meters;
    this.radius = radius;
  }
}

export function parseCheckInError(raw: string): CheckInError {
  const m = raw.match(/(need_room_code|same_face|not_found|closed|locked|wrong_code|weak_gps|no_gps|out_of_range|duplicate_device|duplicate_matric|no_location|invalid|blocked)(?::(\d+))?(?::(\d+))?/);
  if (!m) {
    if (/function .*submit_attendance.* does not exist|schema cache/i.test(raw)) {
      return new CheckInError("not_configured", "Check-in isn't switched on yet. Please let your lecturer know.");
    }
    return new CheckInError("unknown", raw);
  }
  const code = m[1] as CheckInErrorCode;
  const err = new CheckInError(code, raw, m[2] ? Number(m[2]) : undefined, m[3] ? Number(m[3]) : undefined);
  if (code === "out_of_range" && /out_of_range:far\b/.test(raw)) err.far = true;
  return err;
}

/**
 * Sends a check-in to the server, which re-does every check (link open,
 * room code, distance from the lecturer, GPS accuracy, duplicates).
 * Throws CheckInError with a structured code on refusal.
 */
export async function submitAttendance(input: SubmitAttendanceInput): Promise<SubmitAttendanceResult> {
  if (!supabase) throw new CheckInError("not_configured", "Database not configured.");
  const { data, error } = await supabase.rpc("submit_attendance", { p: input });
  if (error) throw parseCheckInError(error.message);
  // Refusals the server logs (wrong code, out of range…) come back as {"error": "..."}
  if (data && typeof data === "object" && "error" in data && (data as { error?: string }).error) {
    throw parseCheckInError(String((data as { error: string }).error));
  }
  const r = data as SubmitAttendanceResult;
  // Mirror locally so the device/matric checks work offline too
  const all = loadRecords();
  all.push({
    id: r.id,
    fullName: input.fullName,
    matricNumber: input.matricNumber.toUpperCase(),
    department: input.department,
    phone: input.phone,
    courseCode: "",
    topic: input.topic,
    level: input.level,
    gender: input.gender,
    submittedAt: r.submittedAt,
    dayKey: r.dayKey,
    deviceId: input.deviceId,
    distanceMeters: r.distance,
    lat: input.lat ?? 0,
    lng: input.lng ?? 0,
    sessionId: input.sessionId,
    customFields: input.customFields,
    assignedClassCode: r.classCode ?? undefined,
  });
  saveRecords(all);
  return r;
}

/** Lecturer only: the room code currently showing for a link. */
export async function fetchRoomCode(linkId: string): Promise<{ code: string; secondsLeft: number } | null> {
  if (!supabase) return null;
  const { data, error } = await supabase.rpc("get_room_code", { p_link_id: linkId });
  if (error) throw new Error(error.message);
  const row = Array.isArray(data) ? data[0] : data;
  if (!row) return null;
  return { code: row.code as string, secondsLeft: Number(row.seconds_left) };
}

/** Student: look up own attendance record by matric (name, level, class code). */
export async function lookupStudentRemote(matric: string): Promise<{ fullName: string; level: string; matricNumber: string; classCode: string | null } | null> {
  if (!supabase) return null;
  const { data } = await supabase.rpc("lookup_student", { p_matric: matric.trim() });
  const row = Array.isArray(data) ? data[0] : data;
  if (!row) return null;
  return { fullName: row.full_name, level: row.level || "", matricNumber: row.matric_number, classCode: row.assigned_class_code ?? null };
}

// ── Student registration (students-migration.sql) ────────────────────────────

export type StudentProfile = {
  matricNumber: string;
  fullName: string;
  department: string;
  level: string;
  phone: string;
  gender: Gender;
  descriptor: number[];
  status: "active" | "reset_requested";
  photo?: string | null;
  deviceId?: string;
  createdAt?: string;
  /** UTME reg number (imported students) */
  utmeRegNo?: string | null;
  /** True while the student is still on their UTME number only */
  needsMatric?: boolean;
  whatsapp?: string;
  hostel?: string;
  nextOfKin?: string;
  nextOfKinPhone?: string;
  source?: "registered" | "imported";
  matricSource?: "student" | "lecturer" | "csv" | null;
  matricAddedAt?: string | null;
  /** A face is on file (imported students may not have one yet) */
  hasFace?: boolean;
  faceSource?: "import" | "student" | "registered" | "mismatch" | null;
  /** Last change on the server (for light refreshes) */
  updatedAt?: string | null;
};

export type RegisterErrorCode = "invalid" | "matric_taken" | "device_taken" | "face_exists" | "on_list" | "closed" | "not_configured" | "unknown";

export class RegisterError extends Error {
  code: RegisterErrorCode;
  hint?: string;
  /** Which check refused it (shown small, so the lecturer can report it) */
  ref?: string;
  constructor(code: RegisterErrorCode, message: string, hint?: string, ref?: string) {
    super(message);
    this.code = code;
    this.hint = hint;
    this.ref = ref;
  }
}

export async function registerStudent(input: {
  fullName: string; matricNumber: string; department: string; level: string;
  phone: string; gender: Gender; deviceId: string; descriptor: number[]; photo: string;
  /** The scan's full frame: only used if the face must be looked at again by the face server */
  serverPhoto?: string;
}): Promise<void> {
  if (!supabase) throw new RegisterError("not_configured", "Database not configured.");
  // The lecturer may have closed registration while this student was filling in the form
  const live = await fetchSettingsFromSupabase();
  if (live?.registrationEnabled === false) throw new RegisterError("closed", "Registration is closed.");
  const { serverPhoto: _frame, ...forDb } = input; // the big frame never goes to the database
  void _frame;
  const { error } = await supabase.rpc("register_student", { p: forDb });
  if (error) {
    const m = error.message.match(/(invalid|matric_taken|device_taken|face_exists)(?::([^\s"]+))?/);
    if (m && m[1] === "face_exists") {
      // The database counts uploaded passport photos too. Look again: only a
      // face another student scanned live is a real clash.
      const again = await registerAfterFaceClash({ data: input }).catch(() => null);
      if (again?.ok) { try { localStorage.setItem("att.student.matric", input.matricNumber.toUpperCase()); } catch { /* ignore */ } return; }
      if (again && again.reason === "on_list") throw new RegisterError("on_list", again.name, again.hint);
      // F2: our face server also says it's the same person. F1: only the phone reader says so (face server couldn't check).
      if (again && again.reason === "face_exists") throw new RegisterError("face_exists", error.message, again.hint, again.byServer ? "F2" : "F1");
      if (again && (again.reason === "matric_taken" || again.reason === "device_taken" || again.reason === "closed")) throw new RegisterError(again.reason, error.message);
    }
    // F0: the second look could not run on the server, so this is the database's wider check
    if (m) throw new RegisterError(m[1] as RegisterErrorCode, error.message, m[2], m[1] === "face_exists" ? "F0" : undefined);
    if (/does not exist|schema cache/i.test(error.message)) {
      throw new RegisterError("not_configured", "Registration isn't switched on yet. Please let your lecturer know.");
    }
    throw new RegisterError("unknown", error.message);
  }
  try { localStorage.setItem("att.student.matric", input.matricNumber.toUpperCase()); } catch { /* ignore */ }
}

/** The matric number registered on this phone, if any. */
export function getRegisteredMatric(): string | null {
  if (typeof window === "undefined") return null;
  return localStorage.getItem("att.student.matric");
}

export async function fetchStudentProfile(matric: string): Promise<StudentProfile | null> {
  if (!supabase || !matric.trim()) return null;
  const { data, error } = await supabase.rpc("get_student_profile", { p_matric: matric.trim() });
  if (error) return null;
  const row = Array.isArray(data) ? data[0] : data;
  if (!row) return null;
  return {
    matricNumber: row.matric_number, fullName: row.full_name, department: row.department || "",
    level: row.level || "", phone: row.phone || "", gender: (row.gender as Gender) || "other",
    descriptor: (row.descriptor as number[]) || [], status: row.status || "active",
    utmeRegNo: row.utme_reg_no ?? null, needsMatric: row.needs_matric === true,
    hasFace: row.has_face === undefined ? ((row.descriptor as number[] | null)?.length === 128) : row.has_face === true,
  };
}

export async function requestStudentReset(matric: string): Promise<void> {
  if (!supabase) return;
  await supabase.rpc("request_student_reset", { p_matric: matric.trim() });
}

/** Lecturer only. */
// Every column the list needs except the photo (photos load per row, see student-photos.ts)
const STUDENT_LIST_COLUMNS = "matric_number, full_name, department, level, phone, gender, descriptor, status, device_id, created_at, updated_at, utme_reg_no, whatsapp, hostel, next_of_kin, next_of_kin_phone, source, matric_source, matric_added_at, face_source";

export async function fetchStudents(): Promise<StudentProfile[]> {
  if (!supabase) return [];
  // The database hands back at most 1,000 rows per request, so read page by page until all are in
  const PAGE = 1000;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const all: any[] = [];
  let cols = STUDENT_LIST_COLUMNS;
  for (let from = 0; from < 100_000; from += PAGE) {
    const page = () => supabase!.from("students").select(cols).order("created_at", { ascending: false }).order("matric_number", { ascending: true }).range(from, from + PAGE - 1);
    let { data, error } = await page();
    // A database missing one of the newer columns: fall back to everything
    if (error && cols !== "*" && /column|does not exist|schema cache/i.test(error.message)) {
      cols = "*";
      ({ data, error } = await page());
    }
    if (error) throw new Error(error.message);
    all.push(...(data || []));
    if (!data || data.length < PAGE) break;
  }
  return all.map((row) => ({
    matricNumber: row.matric_number, fullName: row.full_name, department: row.department || "",
    level: row.level || "", phone: row.phone || "", gender: (row.gender as Gender) || "other",
    descriptor: [], status: row.status || "active", photo: row.photo, deviceId: row.device_id,
    createdAt: row.created_at,
    utmeRegNo: row.utme_reg_no ?? null,
    needsMatric: !!row.utme_reg_no && row.utme_reg_no === row.matric_number,
    whatsapp: row.whatsapp || "", hostel: row.hostel || "", nextOfKin: row.next_of_kin || "",
    nextOfKinPhone: row.next_of_kin_phone || "", source: row.source === "imported" ? "imported" : "registered",
    matricSource: row.matric_source ?? null, matricAddedAt: row.matric_added_at ?? null,
    hasFace: Array.isArray(row.descriptor) ? row.descriptor.length === 128 : !!row.photo, faceSource: row.face_source ?? null,
    updatedAt: row.updated_at ?? null,
  }));
}

/** Lecturer only: how many students, without downloading them (photos are heavy). */
export async function countStudents(): Promise<number> {
  if (!supabase) return 0;
  const { count, error } = await supabase.from("students").select("matric_number", { count: "exact", head: true });
  if (error) throw new Error(error.message);
  return count ?? 0;
}

/** Lecturer only: only the students changed after `since` (the newest updated_at seen so far). */
export async function fetchStudentsChangedSince(since: string): Promise<StudentProfile[]> {
  if (!supabase) return [];
  const { data, error } = await supabase.from("students").select("matric_number").gt("updated_at", since).limit(500);
  if (error) throw new Error(error.message);
  const keys = (data || []).map((r) => r.matric_number as string);
  if (!keys.length) return [];
  // Only now pull the full rows (with photos) for the few that changed
  const all = await fetchStudentsByKeys(keys);
  return all;
}

async function fetchStudentsByKeys(keys: string[]): Promise<StudentProfile[]> {
  if (!supabase || !keys.length) return [];
  const { data, error } = await supabase.from("students").select("*").in("matric_number", keys.slice(0, 200));
  if (error) throw new Error(error.message);
  return (data || []).map((row) => ({
    matricNumber: row.matric_number, fullName: row.full_name, department: row.department || "",
    level: row.level || "", phone: row.phone || "", gender: (row.gender as Gender) || "other",
    descriptor: [], status: row.status || "active", photo: row.photo, deviceId: row.device_id,
    createdAt: row.created_at,
    utmeRegNo: row.utme_reg_no ?? null,
    needsMatric: !!row.utme_reg_no && row.utme_reg_no === row.matric_number,
    whatsapp: row.whatsapp || "", hostel: row.hostel || "", nextOfKin: row.next_of_kin || "",
    nextOfKinPhone: row.next_of_kin_phone || "", source: row.source === "imported" ? "imported" : "registered",
    matricSource: row.matric_source ?? null, matricAddedAt: row.matric_added_at ?? null,
    hasFace: Array.isArray(row.descriptor) ? row.descriptor.length === 128 : !!row.photo, faceSource: row.face_source ?? null,
    updatedAt: row.updated_at ?? null,
  }));
}

// ── Student list import and matric numbers (student-import.sql) ─────────────

export type ImportStudent = {
  fullName: string; utme: string; department: string; level: string; gender: string;
  whatsapp: string; hostel: string; nextOfKin: string; nextOfKinPhone: string;
  descriptor: number[]; photo: string | null;
};

/** Lecturer only: add or update students from the uploaded list (matched by UTME number). */
const NEEDS_IMPORT_SQL = /utme_reg_no|whatsapp|hostel|next_of_kin|face_source|matric_source|"source"|set_matric_numbers|does not exist|schema cache|could not find the/i;
const IMPORT_SQL_MSG = "Student upload isn't set up in your database yet. In Supabase, open SQL Editor and run student-import.sql (or RUN-THESE-NOW.sql), then try again.";

export async function importStudents(rows: ImportStudent[]): Promise<{ added: number; updated: number }> {
  if (!supabase) throw new Error("Database not configured.");
  const utmes = rows.map((r) => r.utme);
  const existing = new Map<string, { matric_number: string; descriptor: number[] | null; photo: string | null }>();
  for (let i = 0; i < utmes.length; i += 200) {
    const { data, error } = await supabase.from("students").select("matric_number, utme_reg_no, descriptor, photo").in("utme_reg_no", utmes.slice(i, i + 200));
    if (error) throw new Error(NEEDS_IMPORT_SQL.test(error.message) ? IMPORT_SQL_MSG : error.message);
    for (const d of data || []) existing.set(d.utme_reg_no as string, d as never);
  }
  let added = 0, updated = 0;
  const now = new Date().toISOString();
  const fresh = [];
  for (const r of rows) {
    const details = {
      full_name: r.fullName.slice(0, 120), department: r.department.slice(0, 120), level: r.level.slice(0, 10),
      gender: (r.gender || "other").slice(0, 10), phone: r.whatsapp.slice(0, 30), whatsapp: r.whatsapp.slice(0, 30),
      hostel: r.hostel.slice(0, 200), next_of_kin: r.nextOfKin.slice(0, 120), next_of_kin_phone: r.nextOfKinPhone.slice(0, 30),
      updated_at: now,
    };
    const old = existing.get(r.utme);
    if (old) {
      // Keep a face already on file unless this upload brought a new one;
      // a photo with no readable face is only added where there's no photo yet
      const face = r.descriptor.length === 128 ? { descriptor: r.descriptor, photo: r.photo, face_source: "import" }
        : r.photo && !old.photo ? { photo: r.photo } : {};
      const { error } = await supabase.from("students").update({ ...details, ...face }).eq("matric_number", old.matric_number);
      if (error) throw new Error(NEEDS_IMPORT_SQL.test(error.message) ? IMPORT_SQL_MSG : error.message);
      updated++;
    } else {
      fresh.push({ ...details, matric_number: r.utme, utme_reg_no: r.utme, source: "imported", device_id: "", descriptor: r.descriptor, photo: r.photo, face_source: r.descriptor.length === 128 ? "import" : null });
    }
  }
  for (let i = 0; i < fresh.length; i += 100) {
    const { error } = await supabase.from("students").insert(fresh.slice(i, i + 100));
    if (error) throw new Error(/duplicate key/i.test(error.message) ? "Some UTME numbers in the file are already used by another student." : NEEDS_IMPORT_SQL.test(error.message) ? IMPORT_SQL_MSG : error.message);
    added += Math.min(100, fresh.length - i);
  }
  return { added, updated };
}

export type MatricProblem = { utme: string; matric: string; error: string };

/** Lecturer only: attach matric numbers to students by UTME number. */
export async function setMatricNumbers(rows: { utme: string; matric: string }[], source: "csv" | "lecturer" = "csv"): Promise<{ updated: number; problems: MatricProblem[] }> {
  if (!supabase) throw new Error("Database not configured.");
  const { data, error } = await supabase.rpc("set_matric_numbers", { p_rows: rows, p_source: source });
  if (error) throw new Error(NEEDS_IMPORT_SQL.test(error.message) ? IMPORT_SQL_MSG : error.message);
  const d = data as { updated: number; problems: MatricProblem[] };
  return { updated: d.updated ?? 0, problems: d.problems ?? [] };
}

export const MATRIC_ERROR: Record<string, string> = {
  not_found: "No student with that UTME number",
  has_matric: "Already has a matric number",
  matric_taken: "That matric number is used by another student",
  invalid: "That doesn't look like a matric number",
  wrong_phone: "Use the phone you check in with",
};
export const UTME_NOT_MATRIC = "That is your UTME (JAMB) number, not a matric number. Type the matric number your school gave you. Don't have one yet? Tap \"I'll add it later\".";
/** True when what was typed in a matric box is really a UTME (JAMB) reg number: the one on file, or shaped like one. */
export function looksLikeUtme(typed: string, onFile = ""): boolean {
  const tidy = (v: string) => v.toUpperCase().replace(/\s+/g, "");
  return (tidy(onFile).length > 0 && tidy(typed) === tidy(onFile)) || /^\d{10,12}[A-Z]{2}$/.test(tidy(typed));
}
export const matricErrorText = (raw: string) => {
  const k = Object.keys(MATRIC_ERROR).find((x) => raw.includes(x));
  return k ? MATRIC_ERROR[k] : "Couldn't save it. Try again.";
};

export const FACE_ERROR: Record<string, string> = {
  not_found: "We can't find that number on your lecturer's list.",
  has_face: "Your face is already on file. If it needs changing, ask your lecturer.",
  wrong_phone: "Use the phone you check in with. Changed phones? Ask your lecturer.",
  face_exists: "This face matches another student who already scanned their face. If that's a mistake, tell your lecturer.",
  invalid: "The face scan didn't come through. Try again.",
};

/** Student on the lecturer's list: add their face without registering. */
export async function addMyFace(id: string, deviceId: string, descriptor: number[], photo: string, serverPhoto?: string): Promise<{ matricNumber: string; fullName: string }> {
  if (!supabase) throw new Error("Database not configured.");
  const { data, error } = await supabase.rpc("add_my_face", { p_id: id.trim(), p_device: deviceId, p_descriptor: descriptor, p_photo: photo });
  if (error && error.message.includes("face_exists")) {
    // Same second look as registration: uploaded passport photos don't count as a clash
    const again = await addFaceAfterClash({ data: { id: id.trim(), device: deviceId, descriptor, photo, serverPhoto } }).catch(() => null);
    if (again?.ok) {
      try { localStorage.setItem("att.student.matric", again.matricNumber); } catch { /* ignore */ }
      return { matricNumber: again.matricNumber, fullName: again.fullName };
    }
    if (again && again.reason !== "face_exists" && FACE_ERROR[again.reason]) throw new Error(FACE_ERROR[again.reason]);
  }
  if (error) {
    const k = Object.keys(FACE_ERROR).find((x) => error.message.includes(x));
    throw new Error(k ? FACE_ERROR[k] : /does not exist|schema cache/i.test(error.message) ? "This isn't switched on yet. Let your lecturer know." : "We couldn't save your face. Check your internet and try again.");
  }
  const d = data as { matricNumber: string; fullName: string };
  try { localStorage.setItem("att.student.matric", d.matricNumber); } catch { /* ignore */ }
  return d;
}

/** Student: add a matric number from the phone they check in with. */
/** What "Check my profile" may show: name and department only, plus what is missing. */
export type ProfileCheckResult = {
  /** The number the student typed, used for follow-up calls */
  key: string;
  fullName: string;
  department: string;
  needsMatric: boolean;
  /** No male/female on file yet (e.g. the uploaded list had no gender) */
  needsGender: boolean;
  /** No level (100, 200…) on file yet */
  needsLevel: boolean;
  hasFace: boolean;
  /** There's a face on file that hasn't been confirmed yet: a live scan is compared with it */
  faceFromUpload?: boolean;
  /** false = no profile picture yet (undefined = couldn't tell) */
  hasPhoto?: boolean;
  /** The lecturer asked for a new profile picture. */
  photoReverify?: boolean;
};

/**
 * Live lookup for "Check my profile": always asks the database, never a saved
 * copy. Returns null when the number isn't on any list; throws when the server
 * can't be reached, so the student isn't wrongly told they're missing.
 */
export async function lookupProfileLive(id: string): Promise<ProfileCheckResult | null> {
  if (!supabase) throw new Error("Database not configured.");
  const key = id.trim();
  const { data, error } = await supabase.rpc("get_student_profile", { p_matric: key });
  if (error) throw new Error(error.message);
  const row = Array.isArray(data) ? data[0] : data;
  if (!row) return null;
  return {
    key,
    fullName: row.full_name || "",
    department: row.department || "",
    needsMatric: row.needs_matric === true,
    needsGender: row.gender !== "male" && row.gender !== "female",
    needsLevel: !/\d{3}/.test(String(row.level ?? "")),
    hasFace: row.has_face === undefined ? ((row.descriptor as number[] | null)?.length === 128) : row.has_face === true,
  };
}

export async function addMyMatric(id: string, matric: string, deviceId: string): Promise<string> {
  if (!supabase) throw new Error("Database not configured.");
  // A UTME (JAMB) number typed into the matric box: say so, instead of a save that can only fail
  if (looksLikeUtme(matric, id)) throw new Error(UTME_NOT_MATRIC);
  const { data, error } = await supabase.rpc("add_my_matric", { p_id: id.trim(), p_matric: matric.trim(), p_device: deviceId });
  if (error) {
    if (error.message.includes("wrong_phone")) throw new Error("This is not the phone linked to your record. Use the phone you verified your face and check in with. Changed phones? Ask your lecturer to add your matric number for you.");
    throw new Error(matricErrorText(error.message));
  }
  const m = (data as { matricNumber?: string })?.matricNumber ?? matric.trim().toUpperCase();
  try { localStorage.setItem("att.student.matric", m); } catch { /* ignore */ }
  return m;
}

/** Lecturer only: remove many students at once (their attendance records are kept). */
export async function deleteStudents(matrics: string[]): Promise<number> {
  if (!supabase || matrics.length === 0) return 0;
  let done = 0;
  for (let i = 0; i < matrics.length; i += 200) {
    const part = matrics.slice(i, i + 200);
    const { error } = await supabase.from("students").delete().in("matric_number", part);
    if (error) throw new Error(error.message);
    done += part.length;
  }
  return done;
}

/**
 * Lecturer only: save a photo from the photo upload. A readable face replaces
 * what's on file; a photo with no readable face is only kept where there's
 * no photo yet. Returns what was saved.
 */
export async function saveStudentPhoto(matric: string, face: { descriptor: number[]; photo: string }): Promise<"face" | "photo" | "nothing"> {
  if (!supabase) throw new Error("Database not configured.");
  const now = new Date().toISOString();
  if (face.descriptor.length === 128) {
    const { error } = await supabase.from("students").update({ descriptor: face.descriptor, photo: face.photo, face_source: "import", updated_at: now }).eq("matric_number", matric);
    if (error) throw new Error(NEEDS_IMPORT_SQL.test(error.message) ? IMPORT_SQL_MSG : error.message);
    return "face";
  }
  // No readable face: only where there's no photo yet (checked by the database, not a stale list)
  const { data, error } = await supabase.from("students").update({ photo: face.photo, updated_at: now })
    .eq("matric_number", matric).is("photo", null).select("matric_number");
  if (error) throw new Error(NEEDS_IMPORT_SQL.test(error.message) ? IMPORT_SQL_MSG : error.message);
  return data && data.length ? "photo" : "nothing";
}

/** Lecturer only: the saved photo for each of these students (null where there's none). */
export async function fetchStudentPhotoMap(keys: string[]): Promise<Map<string, string | null>> {
  const out = new Map<string, string | null>();
  if (!supabase || !keys.length) return out;
  const { data, error } = await supabase.from("students").select("matric_number, photo").in("matric_number", keys);
  if (error) throw new Error(error.message);
  for (const r of data || []) out.set(r.matric_number as string, (r.photo as string | null) || null);
  return out;
}

/** Lecturer only: save a face read from the student's existing photo (the photo stays as it is). */
export async function saveStudentDescriptor(matric: string, descriptor: number[]): Promise<void> {
  if (!supabase) throw new Error("Database not configured.");
  if (descriptor.length !== 128) return;
  const { error } = await supabase.from("students")
    .update({ descriptor, face_source: "import", updated_at: new Date().toISOString() })
    .eq("matric_number", matric);
  if (error) throw new Error(NEEDS_IMPORT_SQL.test(error.message) ? IMPORT_SQL_MSG : error.message);
}

/**
 * Lecturer only: drop a face reading that came from an unclear uploaded photo
 * (the photo itself stays). Only touches faces read from uploads, never one
 * the student scanned. They're then asked to verify their face.
 */
export async function clearUploadedFace(matric: string): Promise<void> {
  await clearFacesOnServer([matric], { uploadedOnly: true });
}

/**
 * Lecturer only: remove the saved face reading for these students so they scan
 * their face again on their phone. Their details and attendance stay. With
 * `dropPhoto`, the unclear picture they scanned goes too, so it can never be
 * read back into a face. Returns how many students were really cleared.
 */
export async function clearFaces(matrics: string[], opts: { dropPhoto?: boolean } = {}): Promise<number> {
  if (!matrics.length) return 0;
  return clearFacesOnServer(matrics, opts);
}

async function clearFacesOnServer(matrics: string[], opts: { dropPhoto?: boolean; uploadedOnly?: boolean }): Promise<number> {
  if (!supabase) throw new Error("Database not configured.");
  const { data: s } = await supabase.auth.getSession();
  const token = s.session?.access_token;
  if (!token) throw new Error("Sign in again, then try once more.");
  let res: ClearFacesResult | null = null;
  try { res = await clearStudentFaces({ data: { accessToken: token, matrics, ...opts } }); } catch { res = null; }
  if (res?.ok) return res.cleared;
  if (res && res.reason === "not_lecturer") throw new Error("Only a lecturer account can clear faces. Sign in again.");
  // Server couldn't do it (not set up, or unreachable): do it from this browser, and count what changed
  let cleared = 0;
  const change: Record<string, unknown> = { descriptor: [], face_source: null, updated_at: new Date().toISOString() };
  if (opts.dropPhoto) change.photo = null;
  for (let i = 0; i < matrics.length; i += 100) {
    let q = supabase.from("students").update(change).in("matric_number", matrics.slice(i, i + 100));
    if (opts.uploadedOnly) q = q.in("face_source", ["import", "mismatch"]);
    const { data, error } = await q.select("matric_number");
    if (error) throw new Error(error.message);
    cleared += data?.length ?? 0;
  }
  return cleared;
}

/** Lecturer only: remove a registration so the student can register again. */
export async function deleteStudent(matric: string): Promise<void> {
  if (!supabase) return;
  const { error } = await supabase.from("students").delete().eq("matric_number", matric);
  if (error) throw new Error(error.message);
}

// ── Lecturer: blocked/failed check-in attempts (security-hardening.sql) ─────

export type CheckInAttempt = {
  id: number;
  linkId: string | null;
  deviceId: string | null;
  matric: string | null;
  reason: string;
  detail: string | null;
  lat: number | null;
  lng: number | null;
  accuracy: number | null;
  at: string;
};

/** Lecturer only. Most recent first. */
export async function fetchAttempts(opts: { linkId?: string; sinceDays?: number; limit?: number } = {}): Promise<CheckInAttempt[]> {
  if (!supabase) return [];
  let q = supabase.from("attendance_attempts").select("*").order("at", { ascending: false }).limit(opts.limit ?? 200);
  if (opts.linkId) q = q.eq("link_id", opts.linkId);
  if (opts.sinceDays) q = q.gte("at", new Date(Date.now() - opts.sinceDays * 86_400_000).toISOString());
  const { data, error } = await q;
  if (error) return [];
  return (data || []).map((r) => ({
    id: r.id, linkId: r.link_id, deviceId: r.device_id, matric: r.matric, reason: r.reason,
    detail: r.detail, lat: r.lat, lng: r.lng, accuracy: r.accuracy, at: r.at,
  }));
}

/** Lecturer decision on a flagged check-in. Approve keeps it; reject removes it. */
export function reviewRecord(record: AttendanceRecord, decision: "approved" | "rejected") {
  const all = loadRecords();
  if (decision === "rejected") {
    deleteRecordById(record.id, all);
    return;
  }
  const updated: AttendanceRecord = {
    ...record,
    customFields: { ...record.customFields, reviewed: "approved", reviewedAt: new Date().toISOString() },
  };
  saveRecords(all.map((r) => (r.id === record.id ? updated : r)));
  syncRecord(updated);
}

/** Move a link's closing time (lecturer). */
export function setLinkExpiry(id: string, expiresAt: string) {
  saveLinks(loadLinks().map((l) => (l.id === id ? { ...l, expiresAt } : l)));
  sync(supabase?.from("attendance_links").update({ expires_at: expiresAt }).eq("id", id));
}

// ── Student: view and correct own check-ins (student-edits.sql) ─────────────

export type MyCheckIn = {
  id: string;
  courseCode: string;
  submittedAt: string;
  fullName: string;
  matricNumber: string;
  department: string;
  distanceMeters: number | null;
  photo: string | null;
  flags: string;
  reviewed: string | null;
  edited: boolean;
};

export type MyAttendance = {
  profile: { matricNumber: string; fullName: string; department: string; level: string; photo: string | null } | null;
  records: MyCheckIn[];
};

/** Check-ins submitted from this phone (and its registered profile). */
export async function fetchMyAttendance(matric: string): Promise<MyAttendance> {
  if (!supabase) return { profile: null, records: [] };
  const { data, error } = await supabase.rpc("get_my_attendance", { p_device: getDeviceId(), p_matric: matric.trim() });
  if (error) {
    if (/does not exist|schema cache|Could not find/i.test(error.message)) throw new Error("not_configured");
    throw new Error(error.message);
  }
  const d = (data ?? {}) as MyAttendance;
  return { profile: d.profile ?? null, records: d.records ?? [] };
}

export type EditErrorCode = "invalid" | "not_owner" | "matric_taken" | "matric_conflict" | "too_many_edits" | "not_configured" | "unknown";

export class EditError extends Error {
  code: EditErrorCode;
  constructor(code: EditErrorCode, message: string) { super(message); this.code = code; }
}

/** Correct name / matric / department on this phone's check-ins (and profile). */
export async function updateMyDetails(input: { matricNumber: string; newMatricNumber: string; fullName: string; department: string }) {
  if (!supabase) throw new EditError("not_configured", "Database not configured.");
  const { data, error } = await supabase.rpc("update_my_details", { p: { deviceId: getDeviceId(), ...input } });
  if (error) {
    const m = error.message.match(/(invalid|not_owner|matric_taken|matric_conflict|too_many_edits)/);
    if (m) throw new EditError(m[1] as EditErrorCode, error.message);
    if (/does not exist|schema cache|Could not find/i.test(error.message)) throw new EditError("not_configured", "This page isn't switched on yet. Please let your lecturer know.");
    throw new EditError("unknown", error.message);
  }
  const r = data as { matricNumber: string };
  // Keep this phone's remembered matric in step with the change
  try {
    if (localStorage.getItem("att.student.matric")) localStorage.setItem("att.student.matric", r.matricNumber);
  } catch { /* ignore */ }
  return r;
}


// ── Session blocks (lecturer only) ─────────────────────────────────────────
export type SessionBlock = { matric: string; reason: string | null; createdAt: string };

export async function fetchSessionBlocks(linkId: string): Promise<SessionBlock[]> {
  if (!supabase) return [];
  const { data, error } = await supabase.from("session_blocks").select("matric, reason, created_at").eq("link_id", linkId).order("created_at", { ascending: false });
  if (error) throw new Error(/session_blocks/.test(error.message) && /exist|schema cache/i.test(error.message) ? "Blocking isn't set up yet: run session-blocks.sql in Supabase." : error.message);
  return (data ?? []).map((r) => ({ matric: r.matric, reason: r.reason, createdAt: r.created_at }));
}

export async function blockStudent(linkId: string, matric: string, reason?: string): Promise<void> {
  if (!supabase) throw new Error("Database not configured.");
  const { error } = await supabase.from("session_blocks").upsert({ link_id: linkId, matric: matric.trim().toUpperCase(), reason: reason?.trim() || null });
  if (error) throw new Error(/exist|schema cache/i.test(error.message) ? "Blocking isn't set up yet: run session-blocks.sql in Supabase." : error.message);
}

export async function unblockStudent(linkId: string, matric: string): Promise<void> {
  if (!supabase) throw new Error("Database not configured.");
  const { error } = await supabase.from("session_blocks").delete().eq("link_id", linkId).eq("matric", matric.trim().toUpperCase());
  if (error) throw new Error(error.message);
}

// ── Personal class code, issued by the server (class-codes.sql) ─────────────
export type ClaimCodeResult =
  | { ok: true; code: string; existing: boolean }
  | { ok: false; reason: "invalid" | "not_signed" | "name_mismatch" | "level_mismatch" | "disabled" | "not_configured" | "offline" };

/** Get (or create) this student's class code. Same code every time, on any phone. */
export async function claimClassCode(matric: string, name: string, level: string): Promise<ClaimCodeResult> {
  if (!supabase) return { ok: false, reason: "offline" };
  const { data, error } = await supabase.rpc("claim_class_code", { p_matric: matric.trim(), p_name: name.trim(), p_level: level.trim() });
  if (error) {
    if (/does not exist|schema cache|Could not find the function/i.test(error.message)) return { ok: false, reason: "not_configured" };
    return { ok: false, reason: "offline" };
  }
  const r = data as { code?: string; existing?: boolean; error?: string };
  if (r?.code) {
    try {
      const map = JSON.parse(localStorage.getItem(STUDENT_CODES_KEY) || "{}") as Record<string, string>;
      map[matric.trim().toLowerCase()] = r.code;
      localStorage.setItem(STUDENT_CODES_KEY, JSON.stringify(map));
    } catch { /* storage unavailable */ }
    markClassCodeUsed(matric);
    return { ok: true, code: r.code, existing: Boolean(r.existing) };
  }
  return { ok: false, reason: (r?.error as "invalid") ?? "offline" };
}

/** This student's class code, only if this phone is theirs (class-codes.sql). */
export async function fetchMyClassCode(matric: string): Promise<string | null> {
  if (!supabase || matric.trim().length < 5) return null;
  const { data, error } = await supabase.rpc("get_my_class_code", { p_matric: matric.trim(), p_device: getDeviceId() });
  if (error || !data) return null;
  return String(data);
}

// ── Live records for the lecturer (Records page) ────────────────────────────
/** Pull only attendance records and update the store. Returns the new records. */
export async function refreshRecordsFromSupabase(): Promise<AttendanceRecord[] | null> {
  if (!supabase || typeof window === "undefined") return null;
  const { data } = await fetchAllRecordRows();
  if (!data) return null;
  const recs = data.map(recordFromDb);
  writeRecords(recs);
  window.dispatchEvent(new Event("att:records"));
  return recs;
}

/**
 * Keep records live: poll every `ms` and also listen for Supabase realtime
 * inserts (works when Realtime is on for attendance_records). Calls
 * onNew with records that weren't there before. Returns a stop function.
 */
/** Flags that put a check-in on the To review list (keep in sync with needsReview). "different_phone" on its own is shown on the record but does not need review: the face check still runs. */
export const REVIEW_FLAGS = ["borrowed_phone", "srv_face_no", "srv_face_other", "same_face_maybe", "face_is_other_student", "face_mismatch", "no_face_check", "matric_changed", "gps_too_still", "gps_round", "same_spot", "on_pin", "off_campus_net", "loc_far"];

/**
 * Flagged check-ins straight from the database (any date), merged into the
 * local copy so the To review page never depends on what happened to be
 * downloaded when the dashboard opened.
 */
export async function fetchReviewQueue(): Promise<{ ok: true; count: number } | { ok: false; message: string }> {
  if (!supabase) return { ok: true, count: 0 };
  const orFilter = REVIEW_FLAGS.map((f) => `custom_fields->>flags.ilike.*${f}*`).join(",");
  const { data, error } = await supabase
    .from("attendance_records")
    .select("*")
    .or(orFilter)
    .is("custom_fields->>reviewed", null) // decided ones arrive with the regular sync
    .order("submitted_at", { ascending: false })
    .limit(1000);
  if (error) return { ok: false, message: error.message };
  // Unverified check-ins: never checked by the server, not reviewed, not added by hand
  const unv = await supabase
    .from("attendance_records")
    .select("*")
    .is("custom_fields->>serverChecked", null)
    .is("custom_fields->>reviewed", null)
    .is("custom_fields->>addedByLecturer", null)
    .not("id", "like", "manual-%")
    .order("submitted_at", { ascending: false })
    .limit(1000);
  const fresh = [...(data as Row[]), ...((unv.data as Row[] | null) ?? [])].map(recordFromDb);
  const byId = new Map(loadRecords().map((r) => [r.id, r]));
  for (const r of fresh) byId.set(r.id, r);
  const merged = [...byId.values()].sort((x, y) => y.submittedAt.localeCompare(x.submittedAt));
  writeRecords(merged);
  window.dispatchEvent(new Event("att:records"));
  return { ok: true, count: fresh.filter((r) => !r.customFields?.reviewed).length };
}

export function watchRecords(onNew: (fresh: AttendanceRecord[]) => void, ms = 10_000): () => void {
  let stopped = false;
  let busy = false;
  let pending: ReturnType<typeof setTimeout> | null = null;
  // Only ask for rows newer than the newest one we have (with a 2-minute
  // overlap for clock differences), so 2,000 photos aren't re-downloaded
  // every 10 seconds.
  const newest = () => loadRecords().reduce((m, r) => (r.submittedAt > m ? r.submittedAt : m), "");
  const tick = async () => {
    if (!supabase || busy || stopped) return;
    busy = true;
    try {
      const since = newest();
      let q = supabase.from("attendance_records").select("*").order("submitted_at", { ascending: false }).limit(500);
      if (since) q = q.gt("submitted_at", new Date(new Date(since).getTime() - 120_000).toISOString());
      const { data, error } = await q;
      if (error || !data || stopped) return;
      const current = loadRecords();
      const known = new Set(current.map((r) => r.id));
      const fresh = data.map(recordFromDb).filter((r) => !known.has(r.id));
      if (!fresh.length) return;
      writeRecords([...fresh, ...current]);
      window.dispatchEvent(new Event("att:records"));
      onNew(fresh);
    } finally {
      busy = false;
    }
  };
  const timer = setInterval(tick, ms);
  const onFocus = () => { if (document.visibilityState === "visible") tick(); };
  document.addEventListener("visibilitychange", onFocus);
  const channel = supabase
    ?.channel("records-live")
    .on("postgres_changes", { event: "INSERT", schema: "public", table: "attendance_records" }, () => {
      // A busy class sends many inserts at once: check at most every 2 s
      if (!pending) pending = setTimeout(() => { pending = null; tick(); }, 2000);
    })
    .subscribe();
  return () => {
    stopped = true;
    clearInterval(timer);
    if (pending) clearTimeout(pending);
    document.removeEventListener("visibilitychange", onFocus);
    if (channel) supabase?.removeChannel(channel);
  };
}

// ── GPS help: the lecturer scans the student's phone (gps-help.sql) ─────────
export async function createHelpRequest(input: SubmitAttendanceInput, reason: string): Promise<{ id: string } | { error: string }> {
  if (!supabase) return { error: "offline" };
  const { data, error } = await supabase.rpc("create_help_request", { p: input, p_reason: reason });
  if (error) return { error: /does not exist|schema cache|Could not find/i.test(error.message) ? "not_configured" : "offline" };
  const r = data as { id?: string; error?: string };
  return r?.id ? { id: r.id } : { error: r?.error ?? "offline" };
}

export async function getHelpRequest(id: string): Promise<{ status: string; result: SubmitAttendanceResult | null } | null> {
  if (!supabase) return null;
  const { data, error } = await supabase.rpc("get_help_request", { p_id: id, p_device: getDeviceId() });
  if (error || !data) return null;
  return data as { status: string; result: SubmitAttendanceResult | null };
}

export type HelpPreview = {
  status: string; matric: string; name: string; registered: boolean; registeredPhoto: string | null;
  photo: string | null; reason: string | null; course: string; title: string; createdAt: string; error?: string;
};

export async function peekHelpRequest(id: string): Promise<HelpPreview | { error: string }> {
  if (!supabase) return { error: "offline" };
  const { data, error } = await supabase.rpc("peek_help_request", { p_id: id });
  if (error) return { error: /not_authorised/.test(error.message) ? "not_lecturer" : /does not exist|schema cache|Could not find/i.test(error.message) ? "not_configured" : "offline" };
  return data as HelpPreview;
}

export async function decideHelpRequest(id: string, approve: boolean): Promise<{ ok: true } | { error: string }> {
  if (!supabase) return { error: "offline" };
  const { data, error } = await supabase.rpc("decide_help_request", { p_id: id, p_approve: approve });
  if (error) return { error: /not_authorised/.test(error.message) ? "not_lecturer" : "offline" };
  const r = data as { error?: string };
  return r?.error ? { error: r.error } : { ok: true };
}


/**
 * Load the next older block of records (another RECORD_WINDOW_DAYS) and add
 * them to the store. Returns how many were added, or null if offline.
 */
export async function loadOlderRecords(): Promise<{ added: number; since: string } | null> {
  if (!supabase || typeof window === "undefined") return null;
  const before = recordsLoadedSince ?? new Date(Date.now() - RECORD_WINDOW_DAYS * 86_400_000).toISOString();
  const since = new Date(new Date(before).getTime() - RECORD_WINDOW_DAYS * 86_400_000).toISOString();
  const { data } = await fetchAllRecordRows(since, before);
  if (!data) return null;
  recordsLoadedSince = since;
  const current = loadRecords();
  const known = new Set(current.map((r) => r.id));
  const older = data.map(recordFromDb).filter((r) => !known.has(r.id));
  if (older.length) {
    writeRecords([...current, ...older]);
    window.dispatchEvent(new Event("att:records"));
  }
  return { added: older.length, since };
}

/** Load every record ever (for a full export). */
export async function loadAllRecordsEver(): Promise<number | null> {
  if (!supabase || typeof window === "undefined") return null;
  const { data } = await fetchAllRecordRows(null, null);
  if (!data) return null;
  recordsLoadedSince = null;
  writeRecords(data.map(recordFromDb));
  window.dispatchEvent(new Event("att:records"));
  return data.length;
}
