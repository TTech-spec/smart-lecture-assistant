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
import { findKey, Image, isEmb, saveEmbedding } from "./face-server";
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
      // The face server's reading of the new scan; if this face is already another student's, stop here
      let emb: number[] | null = null;
      const { data: img } = await d.storage.from(BUCKET).download(`img/${f}.jpg`);
      if (img) {
        const b64 = Buffer.from(await img.arrayBuffer()).toString("base64");
        const r = await callFace<Embed>("/embed", { image: `data:image/jpeg;base64,${b64}` });
        if (r.ok && isEmb(r.embedding)) emb = r.embedding;
      }
      // Save the server reading first: if this face is already another student's, nothing is changed
      if (emb) {
        const s = await saveEmbedding(d, req.key, emb);
        if (s === "face_exists") return { ok: false, reason: "face_exists" };
        if (s !== "saved") emb = null;
      }
      const upd = await d.from("students").update({
        descriptor: req.descriptor, photo: req.photo, face_source: "student", status: "active",
        device_id: st.device_id || req.device, updated_at: now,
      }).eq("matric_number", req.key);
      if (upd.error) return { ok: false, reason: "error" };
      // The old server reading would still say "not you": clear it when the server couldn't read the new scan
      if (!emb) await d.from("students").update({ face_embedding_sface: null }).eq("matric_number", req.key).then(() => null, () => null);
    }

    await finish(d, f, req, data.decision === "approve" ? "approved" : "rejected", now);
    const hashes = await Promise.all([...new Set([req.device, st.device_id].filter((x): x is string => !!x))].map((x) => deviceHash(x)));
    const note = data.decision === "approve"
      ? { title: "Your face is confirmed", body: "Your lecturer checked your face. Open the app to finish your profile.", url: `/check-profile?id=${encodeURIComponent(req.key)}`, tag: "face-help" }
      : { title: "Face not confirmed", body: "Your lecturer couldn't confirm the scan was you. Please see your lecturer in person.", url: "/notifications", tag: "face-help" };
    const reached = await pushToDevices(d, hashes, note, data.origin);
    return { ok: true, notified: reached > 0 };
  });

async function finish(d: Db, f: string, req: Req, status: FaceHelpStatus, at: string) {
  await putJson(d, `req/${f}.json`, { ...req, status, decidedAt: at });
  await d.storage.from(BUCKET).remove([`pending/${f}`]);
}
