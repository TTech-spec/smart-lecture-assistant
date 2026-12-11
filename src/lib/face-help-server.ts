/**
 * "Ask my lecturer to check my face".
 *
 * A student whose live scan keeps failing against the face on file (usually an
 * old or unclear picture) sends their latest live scan to the lecturer. The
 * lecturer compares it with the saved face and decides:
 *   It's them  → the old face is replaced by this scan, the student is told.
 *   Not them   → nothing changes, the request is kept as "Not them", and the
 *                number can't ask again for 24 hours.
 *
 * Everything lives in a private Storage bucket the server creates (no SQL):
 *   req/<FK>.json     the request (who, when, which phone, the scan's face reading)
 *   img/<FK>.jpg      the live scan picture the lecturer looks at
 *   pending/<FK>      marker: waiting for the lecturer (counted for the badge)
 * FK = the student's matric_number with anything but A-Z 0-9 . - turned into _.
 */
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { adminClient } from "./payments-adapters.server";
import { callFace } from "./face-call.server";
import { findFaceClash, findKey, forgetServerFace, Image, isEmb, saveEmbedding } from "./face-server";
import { isLecturer } from "./lecturer-auth.server";
import { photoKeys } from "./profile-photo";
import { deviceHash, pushToDevices } from "./push-core.server";

const BUCKET = "face-help";
const DAY = 24 * 60 * 60 * 1000;
type Db = ReturnType<typeof adminClient>;
type Embed = { ok: true; embedding: number[] } | { ok: false; code: string };

export type FaceHelpStatus = "pending" | "approved" | "rejected";
type Req = {
  key: string; name: string; department: string; level: string;
  at: string; firstAt: string; asks: number;
  device: string; descriptor: number[]; photo: string;
  status: FaceHelpStatus; decidedAt?: string;
};
export type FaceHelpItem = Pick<Req, "key" | "name" | "department" | "level" | "at" | "firstAt" | "asks" | "status" | "decidedAt">;

const fk = (matric: string) => matric.toUpperCase().replace(/[^A-Z0-9.-]/g, "_").slice(0, 60);

let bucketReady: Promise<void> | null = null;
function ensureBucket(d: Db): Promise<void> {
  if (!bucketReady) {
    bucketReady = (async () => {
      const { data } = await d.storage.getBucket(BUCKET);
      if (!data) {
        const { error } = await d.storage.createBucket(BUCKET, { public: false, fileSizeLimit: 2 * 1024 * 1024 });
        if (error && !/exist/i.test(error.message)) throw new Error(error.message);
      }
    })();
    bucketReady.catch(() => { bucketReady = null; });
  }
  return bucketReady;
}
async function db(): Promise<Db | null> {
  try { const d = adminClient(); await ensureBucket(d); return d; } catch { return null; }
}
async function readReq(d: Db, f: string): Promise<Req | null> {
  const { data } = await d.storage.from(BUCKET).download(`req/${f}.json`);
  if (!data) return null;
  try { return JSON.parse(await data.text()) as Req; } catch { return null; }
}
const putJson = (d: Db, path: string, v: unknown) =>
  d.storage.from(BUCKET).upload(path, JSON.stringify(v), { contentType: "application/json", upsert: true, cacheControl: "0" });
function toBytes(dataUrl: string): Uint8Array {
  const b64 = dataUrl.slice(dataUrl.indexOf(",") + 1);
  return Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
}

// Asks per phone in the last hour (per server copy)
const recent = new Map<string, number[]>();
function tooMany(device: string): boolean {
  const now = Date.now();
  const list = (recent.get(device) ?? []).filter((t) => now - t < 60 * 60 * 1000);
  if (list.length >= 6) return true;
  list.push(now); recent.set(device, list);
  return false;
}

type StudentRow = { matric_number: string; utme_reg_no: string | null; full_name: string | null; department: string | null; level: string | null; device_id: string | null; descriptor: number[] | null; photo?: string | null };

/** Student: send my latest live scan to the lecturer. */
export const askFaceHelp = createServerFn({ method: "POST" })
  .validator((d: unknown) => z.object({
    id: z.string().trim().min(5).max(40),
    device: z.string().trim().min(1).max(80),
    descriptor: z.array(z.number().finite()).length(128),
    photo: z.string().max(200000).regex(/^data:image\/(jpeg|png|webp);base64,/),
    serverPhoto: Image.optional(),
  }).parse(d))
  .handler(async ({ data }): Promise<{ ok: true } | { ok: false; reason: "not_found" | "no_face" | "rejected" | "too_many" | "not_configured" | "error" }> => {
    if (tooMany(data.device)) return { ok: false, reason: "too_many" };
    const d = await db();
    if (!d) return { ok: false, reason: "not_configured" };
    const key = findKey(data.id);
    if (!/^[A-Z0-9/.-]+$/.test(key)) return { ok: false, reason: "not_found" };
    const { data: rows, error } = await d.from("students").select("matric_number, utme_reg_no, full_name, department, level, device_id, descriptor")
      .or(`matric_number.eq.${key},utme_reg_no.eq.${key}`).limit(1);
    if (error) return { ok: false, reason: "error" };
    const st = rows?.[0] as StudentRow | undefined;
    if (!st) return { ok: false, reason: "not_found" };
    if (!isEmb(st.descriptor)) return { ok: false, reason: "no_face" }; // nothing to compare with: they just add their face
    const f = fk(st.matric_number);
    const old = await readReq(d, f);
    // "Not them" stands for a day: the student has to see the lecturer in person
    if (old?.status === "rejected" && old.decidedAt && Date.now() - new Date(old.decidedAt).getTime() < DAY) return { ok: false, reason: "rejected" };
    const now = new Date().toISOString();
    const req: Req = {
      key: st.matric_number, name: st.full_name || "", department: st.department || "", level: String(st.level ?? ""),
      at: now, firstAt: old?.status === "pending" ? old.firstAt : now, asks: (old?.status === "pending" ? old.asks : 0) + 1,
      device: data.device, descriptor: data.descriptor, photo: data.photo, status: "pending",
    };
    const img = data.serverPhoto || data.photo;
    const up = await d.storage.from(BUCKET).upload(`img/${f}.jpg`, toBytes(img), { contentType: "image/jpeg", upsert: true, cacheControl: "0" });
    if (up.error) return { ok: false, reason: "error" };
    const saved = await putJson(d, `req/${f}.json`, req);
    if (saved.error) return { ok: false, reason: "error" };
    await d.storage.from(BUCKET).upload(`pending/${f}`, "1", { contentType: "text/plain", upsert: true, cacheControl: "0" });
    return { ok: true };
  });

/** Lecturer: how many students are waiting (for the sidebar badge). */
export const countFaceHelp = createServerFn({ method: "POST" })
  .validator((d: unknown) => z.object({ accessToken: z.string().min(20).max(4000) }).parse(d))
  .handler(async ({ data }): Promise<{ ok: true; waiting: number } | { ok: false }> => {
    if (!(await isLecturer(data.accessToken))) return { ok: false };
    const d = await db();
    if (!d) return { ok: false };
    const { data: files, error } = await d.storage.from(BUCKET).list("pending", { limit: 1000 });
    if (error) return { ok: false };
    return { ok: true, waiting: (files ?? []).filter((x) => x.name && !x.name.startsWith(".")).length };
  });

/** Lecturer: every request, waiting ones first (no pictures: those load per card). */
export const listFaceHelp = createServerFn({ method: "POST" })
  .validator((d: unknown) => z.object({ accessToken: z.string().min(20).max(4000) }).parse(d))
  .handler(async ({ data }): Promise<{ ok: true; items: FaceHelpItem[] } | { ok: false; reason: "not_lecturer" | "not_configured" | "error" }> => {
    if (!(await isLecturer(data.accessToken))) return { ok: false, reason: "not_lecturer" };
    const d = await db();
    if (!d) return { ok: false, reason: "not_configured" };
    const { data: files, error } = await d.storage.from(BUCKET).list("req", { limit: 1000 });
    if (error) return { ok: false, reason: "error" };
    const names = (files ?? []).map((x) => x.name).filter((n) => n.endsWith(".json")).map((n) => n.slice(0, -5));
    const items: FaceHelpItem[] = [];
    for (let i = 0; i < names.length; i += 20) {
      const got = await Promise.all(names.slice(i, i + 20).map((n) => readReq(d, n)));
      for (const r of got) if (r?.key) items.push({ key: r.key, name: r.name, department: r.department, level: r.level, at: r.at, firstAt: r.firstAt, asks: r.asks, status: r.status, decidedAt: r.decidedAt });
    }
    items.sort((a, b) => (a.status === "pending") !== (b.status === "pending") ? (a.status === "pending" ? -1 : 1) : (b.decidedAt || b.at).localeCompare(a.decidedAt || a.at));
    return { ok: true, items };
  });

/** Lecturer: the pictures for one request: the new live scan, the saved face, and the profile picture. */
export const faceHelpPictures = createServerFn({ method: "POST" })
  .validator((d: unknown) => z.object({ accessToken: z.string().min(20).max(4000), key: z.string().trim().min(1).max(40) }).parse(d))
  .handler(async ({ data }): Promise<{ ok: true; live: string | null; saved: string | null; profile: string | null } | { ok: false }> => {
    if (!(await isLecturer(data.accessToken))) return { ok: false };
    const d = await db();
    if (!d) return { ok: false };
    const f = fk(data.key);
    const [live, st] = await Promise.all([
      d.storage.from(BUCKET).createSignedUrl(`img/${f}.jpg`, 60 * 60),
      d.from("students").select("matric_number, utme_reg_no, photo").eq("matric_number", data.key).maybeSingle(),
    ]);
    const row = st.data as { matric_number: string; utme_reg_no: string | null; photo: string | null } | null;
    let profile: string | null = null;
    if (row) {
      const paths = photoKeys(row.matric_number, row.utme_reg_no).map((k) => `photos/${k}.jpg`);
      const { data: signed } = await d.storage.from("profile-photos").createSignedUrls(paths, 60 * 60);
      profile = (signed ?? []).find((s) => s.signedUrl && !s.error)?.signedUrl ?? null;
    }
    const saved = row && typeof row.photo === "string" && row.photo.startsWith("data:image/") ? row.photo : null;
    return { ok: true, live: live.data?.signedUrl ?? null, saved, profile };
  });

/** Lecturer: "It's them" (the scan becomes their face) or "Not them". */
export const decideFaceHelp = createServerFn({ method: "POST" })
  .validator((d: unknown) => z.object({
    accessToken: z.string().min(20).max(4000),
    key: z.string().trim().min(1).max(40),
    decision: z.enum(["approve", "reject"]),
    origin: z.string().max(200).optional(),
  }).parse(d))
  .handler(async ({ data }): Promise<{ ok: true; notified: boolean } | { ok: false; reason: "not_lecturer" | "not_configured" | "not_found" | "already" | "face_exists" | "error" }> => {
    if (!(await isLecturer(data.accessToken))) return { ok: false, reason: "not_lecturer" };
    const d = await db();
    if (!d) return { ok: false, reason: "not_configured" };
    const f = fk(data.key);
    const req = await readReq(d, f);
    if (!req) return { ok: false, reason: "not_found" };
    if (req.status !== "pending") return { ok: false, reason: "already" };
    const { data: st, error } = await d.from("students").select("matric_number, device_id").eq("matric_number", req.key).maybeSingle();
    if (error) return { ok: false, reason: "error" };
    if (!st) return { ok: false, reason: "not_found" };
    const now = new Date().toISOString();

    if (data.decision === "approve") {
      const saved = await putScan(d, req, req.key, st.device_id, await embedScan(d, f));
      if (saved !== "saved") return { ok: false, reason: saved };
    }

    await finish(d, f, req, data.decision === "approve" ? "approved" : "rejected", now);
    const hashes = await Promise.all([...new Set([req.device, st.device_id].filter((x): x is string => !!x))].map((x) => deviceHash(x)));
    const note = data.decision === "approve"
      ? { title: "Your face is confirmed", body: "Your lecturer checked your face. Open the app to finish your profile.", url: `/check-profile?id=${encodeURIComponent(req.key)}`, tag: "face-help" }
      : { title: "Face not confirmed", body: "Your lecturer couldn't confirm the scan was you. Please see your lecturer in person.", url: "/notifications", tag: "face-help" };
    const reached = await pushToDevices(d, hashes, note, data.origin);
    return { ok: true, notified: reached > 0 };
  });

/** The face server's reading of the request's live scan (null when it can't read it). */
async function embedScan(d: Db, f: string): Promise<number[] | null> {
  const { data: img } = await d.storage.from(BUCKET).download(`img/${f}.jpg`);
  if (!img) return null;
  const b64 = Buffer.from(await img.arrayBuffer()).toString("base64");
  const r = await callFace<Embed>("/embed", { image: `data:image/jpeg;base64,${b64}` });
  return r.ok && isEmb(r.embedding) ? r.embedding : null;
}

/** The request's live scan becomes this student's face. */
async function putScan(d: Db, req: Req, matric: string, deviceId: string | null, emb: number[] | null): Promise<"saved" | "face_exists" | "error"> {
  // Save the server reading first: if this face is already another student's, nothing is changed
  if (emb) {
    const s = await saveEmbedding(d, matric, emb);
    if (s === "face_exists") return "face_exists";
    if (s !== "saved") emb = null;
  }
  const upd = await d.from("students").update({
    descriptor: req.descriptor, photo: req.photo, face_source: "student", status: "active",
    device_id: deviceId || req.device, updated_at: new Date().toISOString(),
  }).eq("matric_number", matric);
  if (upd.error) return "error";
  // The old server reading would still say "not you": clear it when the server couldn't read the new scan
  if (!emb) {
    await d.from("students").update({ face_embedding_sface: null }).eq("matric_number", matric).then(() => null, () => null);
    forgetServerFace(matric);
  }
  return "saved";
}

async function finish(d: Db, f: string, req: Req, status: FaceHelpStatus, at: string) {
  await putJson(d, `req/${f}.json`, { ...req, status, decidedAt: at });
  await d.storage.from(BUCKET).remove([`pending/${f}`]);
}

// ---------------------------------------------------------------------------
// "It's them" stopped because the new scan is already another student's face.
// The lecturer sees both students side by side and decides:
//   join  → same person with two records: one record is kept, everything from
//           the other moves onto it, the other is removed, the scan is saved.
//   clear → different people: the other student's face is cleared (they scan
//           again before their next check-in) and the scan is saved here.
// ---------------------------------------------------------------------------

type FullRow = {
  matric_number: string; utme_reg_no: string | null; full_name: string | null; department: string | null; level: string | null;
  device_id: string | null; photo: string | null; created_at: string | null;
  phone: string | null; whatsapp: string | null; hostel: string | null; next_of_kin: string | null; next_of_kin_phone: string | null;
};
const FULL = "matric_number, utme_reg_no, full_name, department, level, device_id, photo, created_at, phone, whatsapp, hostel, next_of_kin, next_of_kin_phone";
export type ClashSide = {
  key: string; utme: string | null; name: string; department: string; level: string;
  registered: string | null; checkins: number | null; face: string | null; hasMatric: boolean;
};
type ClashFail = "not_lecturer" | "not_configured" | "not_found" | "already" | "face_server" | "no_clash" | "changed" | "another_clash" | "error";

const hasMatric = (r: FullRow) => !(r.utme_reg_no && r.utme_reg_no === r.matric_number);
const picKey = (s: string) => s.replace(/[^A-Z0-9.-]/g, "_");
const pushKey = (s: string) => s.replace(/[^A-Z0-9]/g, "_");

async function getRow(d: Db, matric: string): Promise<FullRow | null | "error"> {
  const { data, error } = await d.from("students").select(FULL).eq("matric_number", matric).limit(1);
  if (error) return "error";
  return ((data ?? [])[0] as FullRow | undefined) ?? null;
}
async function checkins(d: Db, matric: string): Promise<number | null> {
  const { count, error } = await d.from("attendance_records").select("id", { count: "exact", head: true }).ilike("matric_number", matric);
  return error ? null : count ?? 0;
}
async function profileUrl(d: Db, r: FullRow): Promise<string | null> {
  const paths = photoKeys(r.matric_number, r.utme_reg_no).map((k) => `photos/${k}.jpg`);
  const { data } = await d.storage.from("profile-photos").createSignedUrls(paths, 60 * 60);
  return (data ?? []).find((s) => s.signedUrl && !s.error)?.signedUrl ?? null;
}

/** Load the request and work out, on the server, who else has this face. */
async function loadClash(d: Db, key: string): Promise<{ f: string; req: Req; emb: number[]; other: string; score: number } | ClashFail> {
  const f = fk(key);
  const req = await readReq(d, f);
  if (!req) return "not_found";
  if (req.status !== "pending") return "already";
  const emb = await embedScan(d, f);
  if (!emb) return "face_server";
  const clash = await findFaceClash(d, emb, [req.key]);
  if (clash === "error") return "error";
  if (!clash) return "no_clash";
  return { f, req, emb, other: clash.matric, score: clash.score };
}

/** Lecturer: both students, side by side. */
export const faceHelpClash = createServerFn({ method: "POST" })
  .validator((d: unknown) => z.object({ accessToken: z.string().min(20).max(4000), key: z.string().trim().min(1).max(40) }).parse(d))
  .handler(async ({ data }): Promise<{ ok: true; score: number; mine: ClashSide; other: ClashSide } | { ok: false; reason: ClashFail }> => {
    if (!(await isLecturer(data.accessToken))) return { ok: false, reason: "not_lecturer" };
    const d = await db();
    if (!d) return { ok: false, reason: "not_configured" };
    const c = await loadClash(d, data.key);
    if (typeof c === "string") return { ok: false, reason: c };
    const [me, them] = await Promise.all([getRow(d, c.req.key), getRow(d, c.other)]);
    if (me === "error" || them === "error") return { ok: false, reason: "error" };
    if (!me || !them) return { ok: false, reason: "not_found" };
    const [myIns, theirIns, live, theirPic] = await Promise.all([
      checkins(d, me.matric_number), checkins(d, them.matric_number),
      d.storage.from(BUCKET).createSignedUrl(`img/${c.f}.jpg`, 60 * 60),
      typeof them.photo === "string" && them.photo.startsWith("data:image/") ? Promise.resolve(them.photo) : profileUrl(d, them),
    ]);
    const side = (r: FullRow, ins: number | null, face: string | null): ClashSide => ({
      key: r.matric_number, utme: r.utme_reg_no, name: r.full_name || "", department: r.department || "", level: String(r.level ?? ""),
      registered: r.created_at, checkins: ins, face, hasMatric: hasMatric(r),
    });
    return { ok: true, score: Math.round(c.score * 100), mine: side(me, myIns, live.data?.signedUrl ?? null), other: side(them, theirIns, theirPic) };
  });

/** Lecturer: "Same person: join the two records" or "Different people: clear the other face". */
export const resolveFaceHelpClash = createServerFn({ method: "POST" })
  .validator((d: unknown) => z.object({
    accessToken: z.string().min(20).max(4000),
    key: z.string().trim().min(1).max(40),
    other: z.string().trim().min(1).max(40),
    action: z.enum(["join", "clear"]),
    keep: z.enum(["mine", "other"]).optional(),
    origin: z.string().max(200).optional(),
  }).parse(d))
  .handler(async ({ data }): Promise<{ ok: true; key: string; notified: boolean; missed: string[] } | { ok: false; reason: ClashFail | "face_exists" }> => {
    if (!(await isLecturer(data.accessToken))) return { ok: false, reason: "not_lecturer" };
    const d = await db();
    if (!d) return { ok: false, reason: "not_configured" };
    const c = await loadClash(d, data.key);
    if (typeof c === "string") return { ok: false, reason: c };
    // What the lecturer looked at must still be true
    if (c.other !== data.other) return { ok: false, reason: "changed" };
    const third = await findFaceClash(d, c.emb, [c.req.key, c.other]);
    if (third === "error") return { ok: false, reason: "error" };
    if (third) return { ok: false, reason: "another_clash" };
    const [me, them] = await Promise.all([getRow(d, c.req.key), getRow(d, c.other)]);
    if (me === "error" || them === "error") return { ok: false, reason: "error" };
    if (!me || !them) return { ok: false, reason: "not_found" };
    const now = new Date().toISOString();

    if (data.action === "clear") {
      // Different people: the other student scans again before their next check-in. Their check-ins stay.
      const cleared = await d.from("students").update({ descriptor: [], face_source: null, face_embedding_sface: null, updated_at: now }).eq("matric_number", them.matric_number);
      if (cleared.error) return { ok: false, reason: "error" };
      forgetServerFace(them.matric_number);
      const saved = await putScan(d, c.req, me.matric_number, me.device_id, c.emb);
      if (saved !== "saved") return { ok: false, reason: saved };
      await finish(d, c.f, c.req, "approved", now);
      const notified = await tell(d, [c.req.device, me.device_id], me.matric_number, "Your lecturer checked your face. Open the app to finish your profile.", data.origin);
      return { ok: true, key: me.matric_number, notified, missed: [] };
    }

    // Same person: keep one record, move everything from the other onto it
    const keep = data.keep === "other" ? them : me;
    const drop = keep === me ? them : me;
    const moved = await joinRecords(d, keep, drop);
    if (moved === "error") return { ok: false, reason: "error" };
    forgetServerFace(drop.matric_number);
    // A request the removed record had of its own is no longer needed
    if (drop.matric_number !== c.req.key) {
      const df = fk(drop.matric_number);
      await d.storage.from(BUCKET).remove([`req/${df}.json`, `img/${df}.jpg`, `pending/${df}`]).then(() => null, () => null);
    }
    // The request now belongs to the kept number (moved first, so a retry finds it there)
    let f = c.f;
    const req: Req = { ...c.req, key: keep.matric_number };
    if (keep.matric_number !== c.req.key) {
      const nf = fk(keep.matric_number);
      await d.storage.from(BUCKET).remove([`req/${nf}.json`, `img/${nf}.jpg`, `pending/${nf}`]).then(() => null, () => null);
      const mv = await d.storage.from(BUCKET).move(`img/${c.f}.jpg`, `img/${nf}.jpg`);
      if (!mv.error && !(await putJson(d, `req/${nf}.json`, req)).error) {
        await d.storage.from(BUCKET).upload(`pending/${nf}`, "1", { contentType: "text/plain", upsert: true, cacheControl: "0" }).then(() => null, () => null);
        await d.storage.from(BUCKET).remove([`req/${c.f}.json`, `pending/${c.f}`]).then(() => null, () => null);
        f = nf;
      }
    }
    const saved = await putScan(d, req, keep.matric_number, keep.device_id || drop.device_id, c.emb);
    if (saved !== "saved") return { ok: false, reason: saved };
    await finish(d, f, req, "approved", now);
    const notified = await tell(d, [c.req.device, keep.device_id, drop.device_id], keep.matric_number,
      `Your lecturer checked your face and joined your two records into one. Your number is now ${keep.matric_number}.`, data.origin);
    return { ok: true, key: keep.matric_number, notified, missed: moved };
  });

async function tell(d: Db, devices: (string | null)[], key: string, body: string, origin?: string): Promise<boolean> {
  const hashes = await Promise.all([...new Set(devices.filter((x): x is string => !!x))].map((x) => deviceHash(x)));
  const reached = await pushToDevices(d, hashes, { title: "Your face is confirmed", body, url: `/check-profile?id=${encodeURIComponent(key)}`, tag: "face-help" }, origin);
  return reached > 0;
}

/** Everything filed under `drop` moves to `keep`, then `drop` is removed. Returns what couldn't be moved. */
async function joinRecords(d: Db, keep: FullRow, drop: FullRow): Promise<string[] | "error"> {
  const missed: string[] = [];
  const K = keep.matric_number, R = drop.matric_number;
  // Check-ins and test results: where both records have one for the same class or test, the kept record's stays
  const tables: [string, string, string][] = [["attendance_records", "session_id", "check-ins"], ["test_submissions", "test_id", "test results"]];
  for (const [table, by, name] of tables) {
    const [a, b] = await Promise.all([
      d.from(table).select(by).ilike("matric_number", K),
      d.from(table).select(by).ilike("matric_number", R),
    ]);
    if (a.error || b.error) {
      const e = (a.error || b.error)!;
      if (/does not exist|schema cache|could not find/i.test(e.message)) continue;
      return "error"; // nothing removed yet: stop before changing anything else
    }
    const kept = new Set(((a.data ?? []) as unknown as Record<string, unknown>[]).map((r) => String(r[by])));
    const both = [...new Set(((b.data ?? []) as unknown as Record<string, unknown>[]).map((r) => String(r[by])).filter((x) => kept.has(x)))];
    for (let i = 0; i < both.length; i += 100) {
      const del = await d.from(table).delete().ilike("matric_number", R).in(by, both.slice(i, i + 100));
      if (del.error) { missed.push(name); break; }
    }
    const up = await d.from(table).update({ matric_number: K }).ilike("matric_number", R);
    if (up.error) missed.push(name);
  }
  if (missed.length) return "error";
  for (const [table, col] of [["material_purchases", "matric_number"], ["session_blocks", "matric"]] as const) {
    await d.from(table).update({ [col]: K }).ilike(col, R).then(() => null, () => null);
  }
  // Profile picture: the kept record's stays; if it has none, the other one's moves over
  const pics = d.storage.from("profile-photos");
  const kk = picKey(K), rk = picKey(R);
  const keepHas = !(await pics.createSignedUrl(`photos/${kk}.jpg`, 60)).error;
  const ext = (x: string) => (x === "photos" ? "jpg" : "json");
  if (!keepHas && !(await pics.move(`photos/${rk}.jpg`, `photos/${kk}.jpg`)).error) {
    for (const x of ["meta", "flags"]) {
      await pics.remove([`${x}/${kk}.${ext(x)}`]).then(() => null, () => null);
      await pics.move(`${x}/${rk}.${ext(x)}`, `${x}/${kk}.${ext(x)}`).then(() => null, () => null);
    }
  } else {
    await pics.remove(["photos", "meta", "flags"].map((x) => `${x}/${rk}.${ext(x)}`)).then(() => null, () => null);
  }
  // Notifications: the kept record's phone stays; if it has none, the other one's moves over
  const push = d.storage.from("push-data");
  const pm = await push.move(`matric/${pushKey(R)}.json`, `matric/${pushKey(K)}.json`).then((r) => r, () => ({ error: true }));
  if (pm.error) await push.remove([`matric/${pushKey(R)}.json`]).then(() => null, () => null);
  // Remove the other record, then fill in what the kept one is missing
  const gone = await d.from("students").delete().eq("matric_number", R);
  if (gone.error) return "error";
  const fill: Record<string, unknown> = {};
  if (!keep.utme_reg_no && drop.utme_reg_no && drop.utme_reg_no !== K) fill.utme_reg_no = drop.utme_reg_no;
  for (const col of ["phone", "whatsapp", "hostel", "next_of_kin", "next_of_kin_phone"] as const) if (!keep[col] && drop[col]) fill[col] = drop[col];
  if (Object.keys(fill).length) await d.from("students").update(fill).eq("matric_number", K).then(() => null, () => null);
  return missed;
}
