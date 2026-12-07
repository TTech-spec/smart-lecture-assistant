/**
 * Student problem reports, as chat conversations between the student and the
 * lecturer, with pictures. Kept as small files in a private Supabase Storage
 * bucket (no new table, so no SQL to run). Everything goes through these
 * server functions with the service key:
 *  - a student can start a conversation, and read and answer only their own
 *    (matched by a hash of their phone's device id);
 *  - only a lecturer can read every conversation, reply, change status or delete.
 *
 *   student-reports/threads/<file>             the conversation (JSON)
 *   student-reports/status/<status>/<file>     empty marker: list / count by status
 *   student-reports/unread/<file>              empty marker: student wrote, lecturer hasn't read
 *   student-reports/device/<hash>/<file>       empty marker: this phone's conversations
 *   student-reports/img/<ref>/<id>.jpg         pictures
 * <file> = "<milliseconds>-<REF>.json", so names sort by time.
 */
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { adminClient } from "./payments-adapters.server";
import { isLecturer } from "./lecturer-auth.server";
import { pushToDevices } from "./push-core.server";

const BUCKET = "student-reports";
export const REPORT_STATUSES = ["new", "in_progress", "resolved"] as const;
export type ReportStatus = (typeof REPORT_STATUSES)[number];
export const REPORT_TOPICS = ["checkin", "face", "location", "register", "record", "code", "app", "other"] as const;
export type ReportTopic = (typeof REPORT_TOPICS)[number];
export const MAX_IMAGES = 3;

export type ChatMessage = {
  id: string;
  from: "student" | "lecturer" | "system";
  text: string;
  images: string[];          // storage paths (never sent to the browser)
  imageUrls?: string[];      // short-lived links, filled in when read
  at: string;
};

export type ReportThread = {
  ref: string;
  file: string;
  status: ReportStatus;
  topic: ReportTopic;
  matric: string;
  name: string;
  contact: string;
  page: string;
  errorCode: string;
  appVersion: string;
  device: string;
  deviceHash: string;
  createdAt: string;
  updatedAt: string;
  note: string;              // lecturer's private note (never sent to the student)
  messages: ChatMessage[];
  studentSeenAt: string;
  lecturerSeenAt: string;
  /** Secret in the chat link the lecturer can send the student (lecturer only). */
  key?: string;
  /** Other phones or browsers the student opened that link on (never sent to a browser). */
  devices?: string[];
};

/** What the lists show: no messages, just the latest one. */
export type ThreadSummary = Pick<ReportThread, "ref" | "file" | "status" | "topic" | "matric" | "name" | "createdAt" | "updatedAt" | "errorCode"> & {
  last: { from: ChatMessage["from"]; text: string; images: number; at: string } | null;
  count: number;
  unread: boolean;           // for whoever is asking
  pictures: number;
};

type Db = ReturnType<typeof adminClient>;

// ── helpers ────────────────────────────────────────────────────────────────

let bucketReady: Promise<void> | null = null;
function ensureBucket(db: Db): Promise<void> {
  if (!bucketReady) {
    bucketReady = (async () => {
      const { data } = await db.storage.getBucket(BUCKET);
      if (!data) {
        const { error } = await db.storage.createBucket(BUCKET, { public: false, fileSizeLimit: 2 * 1024 * 1024 });
        if (error && !/exist/i.test(error.message)) throw new Error(error.message);
      }
      await migrateOldReports(db);
    })();
    bucketReady.catch(() => { bucketReady = null; });
  }
  return bucketReady;
}

async function sha(s: string): Promise<string> {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`attendly-report:${s}`));
  return Array.from(new Uint8Array(buf).slice(0, 16), (b) => b.toString(16).padStart(2, "0")).join("");
}
/** The secret part of a chat link: 20 characters from the system's random source. */
function linkKey(): string {
  const abc = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  return Array.from(crypto.getRandomValues(new Uint8Array(20)), (b) => abc[b % 32]).join("");
}
const newId = (n = 6) => {
  const abc = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  let s = ""; for (let i = 0; i < n; i++) s += abc[Math.floor(Math.random() * abc.length)];
  return s;
};
const clean = (s: string | undefined, max: number) => (s ?? "").replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, "").trim().slice(0, max);
const EMPTY = new Uint8Array(0);
const mark = (db: Db, path: string) => db.storage.from(BUCKET).upload(path, EMPTY, { contentType: "text/plain", upsert: true });

const recent = new Map<string, number[]>(); // device → send times (per server instance)
function tooMany(key: string, perHour: number, gapMs: number): boolean {
  const now = Date.now();
  const list = (recent.get(key) ?? []).filter((t) => now - t < 60 * 60 * 1000);
  if (list.length >= perHour || (list.length && now - list[list.length - 1] < gapMs)) return true;
  list.push(now); recent.set(key, list);
  return false;
}

/**
 * Read a file that gets overwritten (a conversation, a seen time). Asked for
 * with a fresh address every time, so no cache in between can hand back an old copy.
 */
async function readText(db: Db, path: string): Promise<string | null> {
  const url = (process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL || "").trim().replace(/^["']|["']$/g, "").replace(/\/+$/, "");
  const key = (process.env.SUPABASE_SERVICE_ROLE_KEY || "").trim().replace(/^["']|["']$/g, "");
  if (url && key) {
    try {
      const r = await fetch(`${url}/storage/v1/object/${BUCKET}/${path}?v=${Date.now()}${Math.floor(Math.random() * 1e6)}`, { headers: { Authorization: `Bearer ${key}`, apikey: key, "cache-control": "no-cache" } });
      if (r.ok) return await r.text();
      if (r.status === 400 || r.status === 404) return null; // not there
    } catch { /* fall through to the library */ }
  }
  const { data } = await db.storage.from(BUCKET).download(path);
  return data ? await data.text() : null;
}
const FRESH = { contentType: "application/json", upsert: true, cacheControl: "0" } as const;

async function readThread(db: Db, file: string): Promise<ReportThread | null> {
  const text = await readText(db, `threads/${file}`);
  if (!text) return null;
  try { return { ...(JSON.parse(text) as ReportThread), file }; } catch { return null; }
}
async function writeThread(db: Db, t: ReportThread): Promise<boolean> {
  const { error } = await db.storage.from(BUCKET).upload(`threads/${t.file}`, JSON.stringify(t), FRESH);
  return !error;
}

/**
 * Change a conversation. The file store has no locking, so two saves at the
 * same moment could wipe one another: read the newest copy, apply the change,
 * save, read it back, and do it again if the change isn't there.
 * `apply` runs on a fresh copy each time, so it must add a message only once.
 * Returns the checked copy, or (if the check never came back right) the copy
 * that was saved; null only when nothing could be saved at all.
 */
async function changeThread(db: Db, file: string, apply: (t: ReportThread) => void, kept: (t: ReportThread) => boolean, tries = 3): Promise<ReportThread | null> {
  let saved: ReportThread | null = null;
  for (let i = 0; i < tries; i++) {
    const t = await readThread(db, file);
    if (!t) return saved;
    apply(t);
    if (!(await writeThread(db, t))) continue;
    saved = t;
    if (tries === 1) return t;
    await new Promise((r) => setTimeout(r, 120 + i * 150 + Math.random() * 100));
    const now = await readThread(db, file);
    if (now && kept(now)) return now;
  }
  return saved;
}
const addOnce = (t: ReportThread, m: ChatMessage) => { if (!t.messages.some((x) => x.id === m.id)) t.messages.push(m); };
const inOrder = (list: ChatMessage[]) => list.map((m, i) => ({ m, i })).sort((x, y) => x.m.at.localeCompare(y.m.at) || x.i - y.i).map((v) => v.m);

/**
 * Every message is saved for good in a small file of its own
 * (inbox/<file>/<id>.json). Nothing ever overwrites that file, so a message
 * can't be lost. The conversation file is the quick copy; whenever it is
 * missing a message, the message is read from its own file and put back.
 */
async function keepMessage(db: Db, file: string, m: ChatMessage): Promise<boolean> {
  const { error } = await db.storage.from(BUCKET).upload(`inbox/${file}/${m.id}.json`, JSON.stringify(m), { contentType: "application/json", upsert: true });
  return !error;
}
async function inboxNames(db: Db, file: string): Promise<string[]> {
  const { data } = await db.storage.from(BUCKET).list(`inbox/${file}`, { limit: 1000 });
  return (data ?? []).map((f) => f.name).filter((n) => n.endsWith(".json"));
}
/** The conversation with every message in it, whatever the quick copy holds. */
async function whole(db: Db, t: ReportThread): Promise<ReportThread> {
  const names = await inboxNames(db, t.file);
  const have = new Set(t.messages.map((m) => m.id));
  const absent = names.filter((x) => !have.has(x.slice(0, -5)));
  if (!absent.length) return t;
  const missing = (await Promise.all(absent.map(async (n) => {
    const { data } = await db.storage.from(BUCKET).download(`inbox/${t.file}/${n}`);
    try { return data ? (JSON.parse(await data.text()) as ChatMessage) : null; } catch { return null; }
  }))).filter((m): m is ChatMessage => !!m && typeof m.id === "string");
  if (!missing.length) return t;
  const fill = (x: ReportThread) => {
    for (const m of missing) addOnce(x, m);
    x.messages = inOrder(x.messages);
    x.updatedAt = later(x.updatedAt, x.messages[x.messages.length - 1]?.at ?? "");
  };
  // Put them back in the quick copy too (one try; the next reader tries again if it didn't take)
  await changeThread(db, t.file, fill, () => true, 1).catch(() => null);
  fill(t);
  return t;
}

/**
 * "Seen" times live in their own tiny files, one per side, so opening a chat
 * (which happens every few seconds) never rewrites the conversation itself.
 */
type Side = "student" | "lecturer";
async function readSeen(db: Db, who: Side, file: string): Promise<string> {
  const text = await readText(db, `seen/${who}/${file}`);
  if (!text) return "";
  try { const v = JSON.parse(text); return typeof v === "string" ? v : ""; } catch { return ""; }
}
async function writeSeen(db: Db, who: Side, file: string, at: string) {
  await db.storage.from(BUCKET).upload(`seen/${who}/${file}`, JSON.stringify(at), FRESH);
}
const later = (a: string | undefined, b: string) => ((a || "") > b ? a || "" : b);
/** Fill in the newest seen times (older conversations still carry them inside the file). */
async function withSeen(db: Db, t: ReportThread): Promise<ReportThread> {
  const [s, l] = await Promise.all([readSeen(db, "student", t.file), readSeen(db, "lecturer", t.file)]);
  t.studentSeenAt = later(t.studentSeenAt, s);
  t.lecturerSeenAt = later(t.lecturerSeenAt, l);
  return t;
}
async function setStatusMarker(db: Db, file: string, from: ReportStatus | null, to: ReportStatus) {
  await mark(db, `status/${to}/${file}`);
  if (from && from !== to) await db.storage.from(BUCKET).remove([`status/${from}/${file}`]);
}

async function saveImages(db: Db, ref: string, images: string[] | undefined): Promise<string[]> {
  const out: string[] = [];
  for (const img of (images ?? []).slice(0, MAX_IMAGES)) {
    const type = img.slice(5, img.indexOf(";"));
    const path = `img/${ref}/${Date.now()}-${newId(4)}.jpg`;
    const { error } = await db.storage.from(BUCKET).upload(path, Buffer.from(img.split(",")[1], "base64"), { contentType: type, upsert: false });
    if (!error) out.push(path);
  }
  return out;
}

/** Links to the pictures, valid for an hour; the student never sees the lecturer's note. */
async function forReading(db: Db, t: ReportThread, who: "student" | "lecturer"): Promise<ReportThread> {
  const paths = t.messages.flatMap((m) => m.images);
  const links = new Map<string, string>();
  if (paths.length) {
    const { data } = await db.storage.from(BUCKET).createSignedUrls(paths, 60 * 60);
    for (const s of data ?? []) if (s.path && s.signedUrl) links.set(s.path, s.signedUrl);
  }
  return {
    ...t,
    note: who === "lecturer" ? t.note : "",
    deviceHash: "",
    key: who === "lecturer" ? t.key ?? "" : "",
    devices: [],
    messages: t.messages.map((m) => ({ ...m, imageUrls: m.images.map((p) => links.get(p) ?? ""), images: [] })),
  };
}

function summary(t: ReportThread, who: "student" | "lecturer"): ThreadSummary {
  const last = [...t.messages].reverse().find((m) => m.from !== "system") ?? null;
  const other = who === "student" ? "lecturer" : "student";
  const seen = who === "student" ? t.studentSeenAt : t.lecturerSeenAt;
  return {
    ref: t.ref, file: t.file, status: t.status, topic: t.topic, matric: t.matric, name: t.name,
    createdAt: t.createdAt, updatedAt: t.updatedAt, errorCode: t.errorCode,
    last: last ? { from: last.from, text: last.text, images: last.images.length, at: last.at } : null,
    count: t.messages.filter((m) => m.from !== "system").length,
    unread: t.messages.some((m) => m.from === other && m.at > (seen || "")),
    pictures: t.messages.reduce((n, m) => n + m.images.length, 0),
  };
}

/** Reports sent with the first version (one message, one screenshot) become conversations. */
async function migrateOldReports(db: Db) {
  const store = db.storage.from(BUCKET);
  for (const s of REPORT_STATUSES) {
    const { data: files } = await store.list(s, { limit: 1000 });
    for (const f of files ?? []) {
      if (!f.name.endsWith(".json")) continue;
      // Already moved on an earlier try: don't overwrite the conversation, just tidy up
      if (await readThread(db, f.name)) { await store.remove([`${s}/${f.name}`]); continue; }
      const { data: blob } = await store.download(`${s}/${f.name}`);
      if (!blob) continue;
      try {
        const o = JSON.parse(await blob.text()) as Record<string, string | boolean>;
        const at = String(o.createdAt || new Date().toISOString());
        const t: ReportThread = {
          ref: String(o.ref), file: f.name, status: s, topic: (o.topic as ReportTopic) || "other",
          matric: String(o.matric ?? ""), name: String(o.name ?? ""), contact: String(o.contact ?? ""), page: String(o.page ?? ""),
          errorCode: String(o.errorCode ?? ""), appVersion: String(o.appVersion ?? ""), device: String(o.device ?? ""),
          deviceHash: o.deviceId ? await sha(String(o.deviceId)) : "", createdAt: at, updatedAt: String(o.updatedAt || at), note: String(o.note ?? ""),
          messages: [{ id: newId(), from: "student", text: String(o.message ?? ""), images: o.hasShot ? [`shots/${o.ref}.jpg`] : [], at }],
          studentSeenAt: at, lecturerSeenAt: s === "new" ? "" : String(o.updatedAt || at),
        };
        if (!(await writeThread(db, t))) continue;
        await mark(db, `status/${s}/${f.name}`);
        if (t.deviceHash) await mark(db, `device/${t.deviceHash}/${f.name}`);
        if (s === "new") await mark(db, `unread/${f.name}`);
        await store.remove([`${s}/${f.name}`]);
      } catch { /* leave it for the next try */ }
    }
  }
}

async function lecturerDb(token: string): Promise<Db | "not_lecturer" | "not_configured"> {
  if (!(await isLecturer(token))) return "not_lecturer";
  try { const db = adminClient(); await ensureBucket(db); return db; } catch { return "not_configured"; }
}
async function studentDb(): Promise<Db | null> {
  try { const db = adminClient(); await ensureBucket(db); return db; } catch { return null; }
}
/**
 * The student's own conversation: started on this phone, or opened here with
 * the chat link their lecturer sent (which then adds this phone, up to 5).
 */
async function ownThread(db: Db, deviceId: string, file: string, key?: string): Promise<ReportThread | null> {
  const t = await readThread(db, file);
  if (!t) return null;
  const h = await sha(deviceId);
  if ((t.deviceHash && t.deviceHash === h) || t.devices?.includes(h)) return t;
  if (key && t.key && key === t.key && (t.devices?.length ?? 0) < 5) {
    const u = await changeThread(db, file, (x) => { if (!x.devices?.includes(h)) x.devices = [...(x.devices ?? []), h]; }, (x) => !!x.devices?.includes(h));
    if (!u) return null;
    await mark(db, `device/${h}/${file}`);
    return u;
  }
  return null;
}

/** Every stored file that belongs to one conversation. */
function threadPaths(file: string, t: ReportThread | null): string[] {
  const paths = [`threads/${file}`, `unread/${file}`, `seen/student/${file}`, `seen/lecturer/${file}`, ...REPORT_STATUSES.map((st) => `status/${st}/${file}`)];
  if (t) {
    paths.push(...t.messages.flatMap((m) => m.images));
    for (const h of [t.deviceHash, ...(t.devices ?? [])]) if (h) paths.push(`device/${h}/${file}`);
  }
  return paths;
}

const FileName = z.string().regex(/^\d{10,16}-[A-Z0-9]{6}\.json$/);
const Images = z.array(z.string().max(900_000).regex(/^data:image\/(jpeg|png|webp);base64,/)).max(MAX_IMAGES).optional();
const DeviceId = z.string().trim().min(8).max(80);
const LinkKey = z.string().regex(/^[A-Z0-9]{20}$/).optional();

type Fail<R extends string> = { ok: false; reason: R; message?: string };
type LecturerFail = Fail<"not_lecturer" | "not_configured" | "error">;
type StudentFail = Fail<"not_found" | "too_many" | "not_configured" | "error">;

// ── Student ────────────────────────────────────────────────────────────────

/** Student: start a conversation. */
export const startReport = createServerFn({ method: "POST" })
  .validator((d: unknown) => z.object({
    deviceId: DeviceId,
    topic: z.enum(REPORT_TOPICS),
    text: z.string().trim().min(10).max(2000),
    images: Images,
    matric: z.string().max(40).optional(),
    name: z.string().max(120).optional(),
    contact: z.string().max(60).optional(),
    page: z.string().max(200).optional(),
    errorCode: z.string().max(40).optional(),
    appVersion: z.string().max(80).optional(),
    device: z.string().max(300).optional(),
    website: z.string().max(200).optional(), // left empty by people; bots fill it
  }).parse(d))
  .handler(async ({ data }): Promise<{ ok: true; ref: string; file: string } | StudentFail> => {
    const ref = newId();
    const file = `${Date.now()}-${ref}.json`;
    if (data.website) return { ok: true, ref, file };
    if (tooMany(`start:${data.deviceId}`, 5, 20_000)) return { ok: false, reason: "too_many" };
    const db = await studentDb();
    if (!db) return { ok: false, reason: "not_configured" };
    try {
      const now = new Date().toISOString();
      const images = await saveImages(db, ref, data.images);
      const t: ReportThread = {
        ref, file, status: "new", topic: data.topic, matric: clean(data.matric, 40).toUpperCase(), name: clean(data.name, 120),
        contact: clean(data.contact, 60), page: clean(data.page, 200), errorCode: clean(data.errorCode, 40),
        appVersion: clean(data.appVersion, 80), device: clean(data.device, 300), deviceHash: await sha(data.deviceId),
        createdAt: now, updatedAt: now, note: "", key: linkKey(),
        messages: [
          { id: newId(), from: "student", text: clean(data.text, 2000), images, at: now },
          { id: newId(), from: "system", text: "Sent to your lecturer. Their reply will appear here.", images: [], at: now },
        ],
        studentSeenAt: now, lecturerSeenAt: "",
      };
      if (!(await writeThread(db, t))) return { ok: false, reason: "error" };
      await Promise.all([mark(db, `status/new/${file}`), mark(db, `device/${t.deviceHash}/${file}`), mark(db, `unread/${file}`)]);
      return { ok: true, ref, file };
    } catch {
      return { ok: false, reason: "error" };
    }
  });

/** Student: this phone's conversations, newest first. */
export const myReports = createServerFn({ method: "POST" })
  .validator((d: unknown) => z.object({ deviceId: DeviceId }).parse(d))
  .handler(async ({ data }): Promise<{ ok: true; threads: ThreadSummary[] } | StudentFail> => {
    const db = await studentDb();
    if (!db) return { ok: false, reason: "not_configured" };
    const { data: files, error } = await db.storage.from(BUCKET).list(`device/${await sha(data.deviceId)}`, { limit: 100 });
    if (error) return { ok: false, reason: "error" };
    const names = (files ?? []).map((f) => f.name).filter((n) => n.endsWith(".json")).sort().reverse().slice(0, 30);
    const threads = (await Promise.all(names.map(async (n) => { const t = await readThread(db, n); return t ? withSeen(db, t) : null; }))).filter((t): t is ReportThread => !!t);
    return { ok: true, threads: threads.map((t) => summary(t, "student")).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)) };
  });

/** Student: open one of their conversations (marks the lecturer's replies as read). */
export const myThread = createServerFn({ method: "POST" })
  .validator((d: unknown) => z.object({ deviceId: DeviceId, file: FileName, key: LinkKey }).parse(d))
  .handler(async ({ data }): Promise<{ ok: true; thread: ReportThread } | StudentFail> => {
    if (data.key && tooMany(`key:${data.deviceId}`, 30, 500)) return { ok: false, reason: "too_many" };
    const db = await studentDb();
    if (!db) return { ok: false, reason: "not_configured" };
    const own = await ownThread(db, data.deviceId, data.file, data.key);
    if (!own) return { ok: false, reason: "not_found" };
    const t = await whole(db, own);
    await withSeen(db, t);
    const lastLecturer = [...t.messages].reverse().find((m) => m.from === "lecturer")?.at ?? "";
    if (lastLecturer > (t.studentSeenAt || "")) { t.studentSeenAt = new Date().toISOString(); await writeSeen(db, "student", t.file, t.studentSeenAt); }
    return { ok: true, thread: await forReading(db, t, "student") };
  });

/** Student: send a message (and pictures) in their conversation. Reopens a resolved one. */
export const studentMessage = createServerFn({ method: "POST" })
  .validator((d: unknown) => z.object({ deviceId: DeviceId, file: FileName, text: z.string().max(2000), images: Images })
    .refine((v) => v.text.trim().length > 0 || (v.images?.length ?? 0) > 0).parse(d))
  .handler(async ({ data }): Promise<{ ok: true; thread: ReportThread } | StudentFail> => {
    if (tooMany(`msg:${data.deviceId}`, 60, 300)) return { ok: false, reason: "too_many" };
    const db = await studentDb();
    if (!db) return { ok: false, reason: "not_configured" };
    const own = await ownThread(db, data.deviceId, data.file);
    if (!own) return { ok: false, reason: "not_found" };
    const now = new Date().toISOString();
    const images = await saveImages(db, own.ref, data.images);
    const msg: ChatMessage = { id: newId(10), from: "student", text: clean(data.text, 2000), images, at: now };
    const reopened: ChatMessage | null = own.status === "resolved" ? { id: newId(10), from: "system", text: "Reopened: sent back to your lecturer.", images: [], at: now } : null;
    // Saved in its own file first: from here on the message can't be lost
    if (!(await keepMessage(db, data.file, msg))) return { ok: false, reason: "error" };
    if (reopened) await keepMessage(db, data.file, reopened);
    const was: ReportStatus = own.status;
    const fill = (x: ReportThread) => {
      addOnce(x, msg);
      if (reopened) { if (x.status === "resolved") x.status = "new"; addOnce(x, reopened); }
      x.updatedAt = later(x.updatedAt, now);
    };
    let t = await changeThread(db, data.file, fill, (x) => x.messages.some((m) => m.id === msg.id));
    if (!t) { fill(own); t = own; } // the quick copy didn't take; the message is safe and is put back on the next read
    t = await whole(db, t);
    await writeSeen(db, "student", t.file, now);
    await withSeen(db, t);
    await mark(db, `unread/${t.file}`);
    if (was !== t.status) await setStatusMarker(db, t.file, was, t.status);
    return { ok: true, thread: await forReading(db, t, "student") };
  });

// ── Lecturer ───────────────────────────────────────────────────────────────

/** Lecturer: counts per status, and how many conversations have unread student messages. Cheap: no files are read. */
export const countReports = createServerFn({ method: "POST" })
  .validator((d: unknown) => z.object({ accessToken: z.string().min(10) }).parse(d))
  .handler(async ({ data }): Promise<{ ok: true; counts: Record<ReportStatus, number>; unread: number } | LecturerFail> => {
    const db = await lecturerDb(data.accessToken);
    if (typeof db === "string") return { ok: false, reason: db };
    const store = db.storage.from(BUCKET);
    const n = async (prefix: string) => {
      const { data: files, error } = await store.list(prefix, { limit: 1000 });
      if (error) throw new Error(error.message);
      return (files ?? []).filter((f) => f.name.endsWith(".json")).length;
    };
    try {
      const [a, b, c, unread] = await Promise.all([n("status/new"), n("status/in_progress"), n("status/resolved"), n("unread")]);
      return { ok: true, counts: { new: a, in_progress: b, resolved: c }, unread };
    } catch (e) {
      return { ok: false, reason: "error", message: e instanceof Error ? e.message : undefined };
    }
  });

/** Lecturer: the newest conversations with one status (up to 100). */
export const listReports = createServerFn({ method: "POST" })
  .validator((d: unknown) => z.object({ accessToken: z.string().min(10), status: z.enum(REPORT_STATUSES) }).parse(d))
  .handler(async ({ data }): Promise<{ ok: true; threads: ThreadSummary[] } | LecturerFail> => {
    const db = await lecturerDb(data.accessToken);
    if (typeof db === "string") return { ok: false, reason: db };
    const { data: files, error } = await db.storage.from(BUCKET).list(`status/${data.status}`, { limit: 1000 });
    if (error) return { ok: false, reason: "error", message: error.message };
    const names = (files ?? []).map((f) => f.name).filter((n) => n.endsWith(".json")).sort().reverse().slice(0, 100);
    const [threads, waiting] = await Promise.all([
      Promise.all(names.map((n) => readThread(db, n))).then((all) => all.filter((t): t is ReportThread => !!t)),
      db.storage.from(BUCKET).list("unread", { limit: 1000 }).then((r) => new Set((r.data ?? []).map((f) => f.name))),
    ]);
    // "Unread" = the student wrote and the lecturer hasn't opened it since (its marker file is still there)
    return { ok: true, threads: threads.map((t) => ({ ...summary(t, "lecturer"), unread: waiting.has(t.file) })).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)) };
  });

/** Lecturer: open a conversation (marks the student's messages as read). */
export const getReport = createServerFn({ method: "POST" })
  .validator((d: unknown) => z.object({ accessToken: z.string().min(10), file: FileName }).parse(d))
  .handler(async ({ data }): Promise<{ ok: true; thread: ReportThread } | LecturerFail> => {
    const db = await lecturerDb(data.accessToken);
    if (typeof db === "string") return { ok: false, reason: db };
    let t = await readThread(db, data.file);
    if (!t) return { ok: false, reason: "error", message: "That report was deleted. Refresh the list." };
    if (!t.key) { // reports from before chat links existed
      const k = linkKey();
      t = (await changeThread(db, data.file, (x) => { if (!x.key) x.key = k; }, (x) => !!x.key)) ?? t;
    }
    t = await whole(db, t);
    await withSeen(db, t);
    const lastStudent = [...t.messages].reverse().find((m) => m.from === "student")?.at ?? "";
    if (lastStudent > (t.lecturerSeenAt || "")) { t.lecturerSeenAt = new Date().toISOString(); await writeSeen(db, "lecturer", t.file, t.lecturerSeenAt); }
    await db.storage.from(BUCKET).remove([`unread/${t.file}`]);
    return { ok: true, thread: await forReading(db, t, "lecturer") };
  });

/** Lecturer: reply, change status and/or save the private note, in one go. */
export const updateReport = createServerFn({ method: "POST" })
  .validator((d: unknown) => z.object({
    accessToken: z.string().min(10),
    file: FileName,
    text: z.string().max(2000).optional(),
    images: Images,
    status: z.enum(REPORT_STATUSES).optional(),
    note: z.string().max(1000).optional(),
    origin: z.string().url().max(200).optional(),
  }).parse(d))
  .handler(async ({ data }): Promise<{ ok: true; thread: ReportThread } | LecturerFail> => {
    const db = await lecturerDb(data.accessToken);
    if (typeof db === "string") return { ok: false, reason: db };
    const first = await readThread(db, data.file);
    if (!first) return { ok: false, reason: "error", message: "That report was deleted. Refresh the list." };
    const now = new Date().toISOString();
    const text = clean(data.text, 2000);
    const images = await saveImages(db, first.ref, data.images);
    const msg: ChatMessage | null = text || images.length ? { id: newId(10), from: "lecturer", text, images, at: now } : null;
    const note = data.note !== undefined ? clean(data.note, 1000) : undefined;
    const was: ReportStatus = first.status;
    // Replying to a new report means the lecturer is on it
    const want: ReportStatus | undefined = data.status ?? (msg && first.status === "new" ? "in_progress" : undefined);
    const say = want && want !== was ? { new: "Moved back to new.", in_progress: "Your lecturer is looking into this.", resolved: "Marked as resolved. Still a problem? Send a message to reopen it." }[want] : "";
    const sys: ChatMessage | null = say ? { id: newId(10), from: "system", text: say, images: [], at: now } : null;
    // Saved in their own files first: from here on the reply can't be lost
    if (msg && !(await keepMessage(db, data.file, msg))) return { ok: false, reason: "error", message: "Couldn't send. Try again." };
    if (sys) await keepMessage(db, data.file, sys);
    const fill = (x: ReportThread) => {
      if (msg) addOnce(x, msg);
      if (sys && want) { x.status = want; addOnce(x, sys); }
      if (note !== undefined) x.note = note;
      x.updatedAt = later(x.updatedAt, now);
    };
    let t = await changeThread(db, data.file, fill, (x) => (!msg || x.messages.some((m) => m.id === msg.id)) && (!sys || x.messages.some((m) => m.id === sys.id)) && (note === undefined || x.note === note));
    if (!t) {
      // Only a status or note change with nothing saved is a real failure; a reply is already safe
      if (!msg) return { ok: false, reason: "error", message: "Couldn't save. Try again." };
      fill(first); t = first;
    }
    t = await whole(db, t);
    await writeSeen(db, "lecturer", t.file, now);
    await withSeen(db, t);
    // The student's phone gets a notice (if they turned notifications on). Never holds up the reply.
    if (msg) await pushToDevices(db, [t.deviceHash, ...(t.devices ?? [])], { title: "Your lecturer replied", body: (msg.text || "Sent you a picture.").slice(0, 140), url: `/report?t=${encodeURIComponent(t.file)}`, tag: `report-${t.ref}` }, data.origin);
    if (t.status !== was) await setStatusMarker(db, t.file, was, t.status);
    await db.storage.from(BUCKET).remove([`unread/${t.file}`]);
    return { ok: true, thread: await forReading(db, t, "lecturer") };
  });

/** Lecturer: delete a conversation and its pictures. */
export const deleteReport = createServerFn({ method: "POST" })
  .validator((d: unknown) => z.object({ accessToken: z.string().min(10), file: FileName }).parse(d))
  .handler(async ({ data }): Promise<{ ok: true } | LecturerFail> => {
    const db = await lecturerDb(data.accessToken);
    if (typeof db === "string") return { ok: false, reason: db };
    const t = await readThread(db, data.file);
    const { error } = await db.storage.from(BUCKET).remove([...threadPaths(data.file, t), ...(await inboxNames(db, data.file)).map((n) => `inbox/${data.file}/${n}`)]);
    return error ? { ok: false, reason: "error", message: error.message } : { ok: true };
  });

/**
 * Lecturer: delete resolved conversations and their pictures, to free storage.
 * Works through them a batch at a time; call again while `left` is above zero.
 * A report the student reopened in the meantime is no longer resolved and is kept.
 */
export const deleteResolvedReports = createServerFn({ method: "POST" })
  .validator((d: unknown) => z.object({ accessToken: z.string().min(10) }).parse(d))
  .handler(async ({ data }): Promise<{ ok: true; deleted: number; pictures: number; left: number } | LecturerFail> => {
    const db = await lecturerDb(data.accessToken);
    if (typeof db === "string") return { ok: false, reason: db };
    const store = db.storage.from(BUCKET);
    const { data: files, error } = await store.list("status/resolved", { limit: 1000 });
    if (error) return { ok: false, reason: "error", message: error.message };
    const names = (files ?? []).map((f) => f.name).filter((n) => n.endsWith(".json"));
    const batch = names.slice(0, 40);
    let deleted = 0, pictures = 0;
    for (const file of batch) {
      const t = await readThread(db, file);
      if (t && t.status !== "resolved") { await store.remove([`status/resolved/${file}`]); continue; } // reopened: only the stale marker goes
      const r = await store.remove([...threadPaths(file, t), ...(await inboxNames(db, file)).map((n) => `inbox/${file}/${n}`)]);
      if (r.error) return { ok: false, reason: "error", message: r.error.message };
      deleted++; pictures += t ? t.messages.reduce((n, m) => n + m.images.length, 0) : 0;
    }
    return { ok: true, deleted, pictures, left: names.length - batch.length };
  });
