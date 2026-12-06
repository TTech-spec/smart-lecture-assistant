/**
 * Student problem reports. Kept as small files in a private Supabase Storage
 * bucket (no new table, so no SQL to run). Students can only send; only a
 * lecturer can read, update or delete, all through these server functions
 * with the service key.
 *
 *   student-reports/new/<time>-<ref>.json          waiting for the lecturer
 *   student-reports/in_progress/<time>-<ref>.json  lecturer is on it
 *   student-reports/resolved/<time>-<ref>.json     done
 *   student-reports/shots/<ref>.jpg                optional screenshot
 */
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { adminClient } from "./payments-adapters.server";
import { isLecturer } from "./lecturer-auth.server";

const BUCKET = "student-reports";
export const REPORT_STATUSES = ["new", "in_progress", "resolved"] as const;
export type ReportStatus = (typeof REPORT_STATUSES)[number];
export const REPORT_TOPICS = ["checkin", "face", "location", "register", "record", "code", "app", "other"] as const;
export type ReportTopic = (typeof REPORT_TOPICS)[number];

export type StudentReport = {
  ref: string;
  file: string;               // "<time>-<ref>.json", same in every status folder
  status: ReportStatus;
  topic: ReportTopic;
  message: string;
  matric: string;
  name: string;
  contact: string;
  page: string;
  errorCode: string;
  appVersion: string;
  device: string;             // browser / phone description
  deviceId: string;
  createdAt: string;
  updatedAt: string;
  note: string;               // lecturer's own note
  hasShot: boolean;
  shotUrl?: string | null;    // short-lived link, only in lecturer lists
};

let bucketReady: Promise<void> | null = null;
function ensureBucket(db: ReturnType<typeof adminClient>): Promise<void> {
  if (!bucketReady) {
    bucketReady = (async () => {
      const { data } = await db.storage.getBucket(BUCKET);
      if (data) return;
      const { error } = await db.storage.createBucket(BUCKET, { public: false, fileSizeLimit: 2 * 1024 * 1024 });
      if (error && !/exist/i.test(error.message)) throw new Error(error.message);
    })();
    bucketReady.catch(() => { bucketReady = null; });
  }
  return bucketReady;
}

const recent = new Map<string, number[]>(); // device → send times (per server instance)
function tooMany(deviceId: string): boolean {
  const now = Date.now();
  const list = (recent.get(deviceId) ?? []).filter((t) => now - t < 60 * 60 * 1000);
  if (list.length >= 5 || (list.length && now - list[list.length - 1] < 20_000)) return true;
  list.push(now); recent.set(deviceId, list);
  return false;
}

const newRef = () => {
  const abc = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  let s = ""; for (let i = 0; i < 6; i++) s += abc[Math.floor(Math.random() * abc.length)];
  return s;
};
const clean = (s: string | undefined, max: number) => (s ?? "").replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, "").trim().slice(0, max);

export type SubmitReportResult = { ok: true; ref: string } | { ok: false; reason: "too_many" | "not_configured" | "error" };

/** Student: send a report. */
export const submitReport = createServerFn({ method: "POST" })
  .validator((d: unknown) => z.object({
    topic: z.enum(REPORT_TOPICS),
    message: z.string().trim().min(10).max(2000),
    matric: z.string().max(40).optional(),
    name: z.string().max(120).optional(),
    contact: z.string().max(60).optional(),
    page: z.string().max(200).optional(),
    errorCode: z.string().max(40).optional(),
    appVersion: z.string().max(80).optional(),
    device: z.string().max(300).optional(),
    deviceId: z.string().trim().min(1).max(80),
    screenshot: z.string().max(900_000).regex(/^data:image\/(jpeg|png|webp);base64,/).optional(),
    website: z.string().max(200).optional(), // left empty by people; bots fill it
  }).parse(d))
  .handler(async ({ data }): Promise<SubmitReportResult> => {
    const ref = newRef();
    if (data.website) return { ok: true, ref };
    if (tooMany(data.deviceId)) return { ok: false, reason: "too_many" };
    let db: ReturnType<typeof adminClient>;
    try { db = adminClient(); } catch { return { ok: false, reason: "not_configured" }; }
    try {
      await ensureBucket(db);
      let hasShot = false;
      if (data.screenshot) {
        const bytes = Buffer.from(data.screenshot.split(",")[1], "base64");
        const type = data.screenshot.slice(5, data.screenshot.indexOf(";"));
        const { error } = await db.storage.from(BUCKET).upload(`shots/${ref}.jpg`, bytes, { contentType: type, upsert: true });
        hasShot = !error;
      }
      const now = new Date().toISOString();
      const report: StudentReport = {
        ref, file: `${Date.now()}-${ref}.json`, status: "new", topic: data.topic,
        message: clean(data.message, 2000), matric: clean(data.matric, 40).toUpperCase(), name: clean(data.name, 120),
        contact: clean(data.contact, 60), page: clean(data.page, 200), errorCode: clean(data.errorCode, 40),
        appVersion: clean(data.appVersion, 80), device: clean(data.device, 300), deviceId: clean(data.deviceId, 80),
        createdAt: now, updatedAt: now, note: "", hasShot,
      };
      const { error } = await db.storage.from(BUCKET).upload(`new/${report.file}`, JSON.stringify(report), { contentType: "application/json", upsert: false });
      if (error) return { ok: false, reason: "error" };
      return { ok: true, ref };
    } catch {
      return { ok: false, reason: "error" };
    }
  });

type LecturerResult<T> = { ok: true } & T | { ok: false; reason: "not_lecturer" | "not_configured" | "error"; message?: string };

async function lecturerDb(token: string): Promise<ReturnType<typeof adminClient> | "not_lecturer" | "not_configured"> {
  if (!(await isLecturer(token))) return "not_lecturer";
  try { const db = adminClient(); await ensureBucket(db); return db; } catch { return "not_configured"; }
}

/** Lecturer: how many reports are in each folder (cheap: no files are read). */
export const countReports = createServerFn({ method: "POST" })
  .validator((d: unknown) => z.object({ accessToken: z.string().min(10) }).parse(d))
  .handler(async ({ data }): Promise<LecturerResult<{ counts: Record<ReportStatus, number> }>> => {
    const db = await lecturerDb(data.accessToken);
    if (typeof db === "string") return { ok: false, reason: db };
    const counts = { new: 0, in_progress: 0, resolved: 0 } as Record<ReportStatus, number>;
    for (const s of REPORT_STATUSES) {
      const { data: files, error } = await db.storage.from(BUCKET).list(s, { limit: 1000 });
      if (error) return { ok: false, reason: "error", message: error.message };
      counts[s] = (files ?? []).filter((f) => f.name.endsWith(".json")).length;
    }
    return { ok: true, counts };
  });

/** Lecturer: the newest reports in one folder (up to 100). */
export const listReports = createServerFn({ method: "POST" })
  .validator((d: unknown) => z.object({ accessToken: z.string().min(10), status: z.enum(REPORT_STATUSES) }).parse(d))
  .handler(async ({ data }): Promise<LecturerResult<{ reports: StudentReport[] }>> => {
    const db = await lecturerDb(data.accessToken);
    if (typeof db === "string") return { ok: false, reason: db };
    const store = db.storage.from(BUCKET);
    const { data: files, error } = await store.list(data.status, { limit: 1000 });
    if (error) return { ok: false, reason: "error", message: error.message };
    const names = (files ?? []).map((f) => f.name).filter((n) => n.endsWith(".json")).sort().reverse().slice(0, 100);
    const reports = (await Promise.all(names.map(async (n) => {
      const { data: blob } = await store.download(`${data.status}/${n}`);
      if (!blob) return null;
      try { return { ...(JSON.parse(await blob.text()) as StudentReport), status: data.status, file: n }; } catch { return null; }
    }))).filter((r): r is StudentReport => !!r);
    const shots = reports.filter((r) => r.hasShot).map((r) => `shots/${r.ref}.jpg`);
    if (shots.length) {
      const { data: signed } = await store.createSignedUrls(shots, 60 * 60);
      const byPath = new Map((signed ?? []).map((s) => [s.path, s.signedUrl]));
      for (const r of reports) if (r.hasShot) r.shotUrl = byPath.get(`shots/${r.ref}.jpg`) ?? null;
    }
    return { ok: true, reports };
  });

/** Lecturer: move a report to another status and/or save a note. */
export const updateReport = createServerFn({ method: "POST" })
  .validator((d: unknown) => z.object({
    accessToken: z.string().min(10),
    file: z.string().regex(/^\d{10,16}-[A-Z0-9]{6}\.json$/),
    from: z.enum(REPORT_STATUSES),
    to: z.enum(REPORT_STATUSES),
    note: z.string().max(1000).optional(),
  }).parse(d))
  .handler(async ({ data }): Promise<LecturerResult<{ report: StudentReport }>> => {
    const db = await lecturerDb(data.accessToken);
    if (typeof db === "string") return { ok: false, reason: db };
    const store = db.storage.from(BUCKET);
    const { data: blob, error } = await store.download(`${data.from}/${data.file}`);
    if (error || !blob) return { ok: false, reason: "error", message: "That report was moved or deleted. Refresh the list." };
    const report = JSON.parse(await blob.text()) as StudentReport;
    report.status = data.to;
    report.updatedAt = new Date().toISOString();
    if (data.note !== undefined) report.note = clean(data.note, 1000);
    const { error: e1 } = await store.upload(`${data.to}/${data.file}`, JSON.stringify(report), { contentType: "application/json", upsert: true });
    if (e1) return { ok: false, reason: "error", message: e1.message };
    if (data.to !== data.from) await store.remove([`${data.from}/${data.file}`]);
    return { ok: true, report: { ...report, file: data.file } };
  });

/** Lecturer: delete a report and its screenshot. */
export const deleteReport = createServerFn({ method: "POST" })
  .validator((d: unknown) => z.object({
    accessToken: z.string().min(10),
    file: z.string().regex(/^\d{10,16}-[A-Z0-9]{6}\.json$/),
    status: z.enum(REPORT_STATUSES),
  }).parse(d))
  .handler(async ({ data }): Promise<LecturerResult<object>> => {
    const db = await lecturerDb(data.accessToken);
    if (typeof db === "string") return { ok: false, reason: db };
    const ref = data.file.slice(data.file.indexOf("-") + 1, -5);
    const { error } = await db.storage.from(BUCKET).remove([`${data.status}/${data.file}`, `shots/${ref}.jpg`]);
    return error ? { ok: false, reason: "error", message: error.message } : { ok: true };
  });
