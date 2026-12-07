/**
 * Profile pictures, proven with a live scan.
 *
 * The student picks a photo, then does the usual live face scan. The face
 * server reads both; the photo is kept only when they show the same person
 * AND that person is the student on file. The live scan's picture is used for
 * the check and then dropped: it is never stored.
 *
 * Photos live in a private Storage bucket the server creates itself (no SQL):
 *   photos/<KEY>.jpg    the profile picture
 *   meta/<KEY>.json     when it was checked, and the match score
 *   flags/<KEY>.json    the lecturer asked for a new photo (removed when a good one is saved)
 * KEY = the UTME number when the student has one (it never changes), else the
 * matric number; slashes become underscores.
 */
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { adminClient } from "./payments-adapters.server";
import { callFace } from "./face-call.server";
import { cosine, findKey, Image, isEmb, saveEmbedding, SFACE_MATCH } from "./face-server";
import { isLecturer } from "./lecturer-auth.server";
import { photoKeys, type PhotoReject } from "./profile-photo";

const BUCKET = "profile-photos";
/** Phone reader: the scan must be this close to the face on file (same line as check-in). */
const PHONE_SAME = 0.55;
type Db = ReturnType<typeof adminClient>;
type Embed = { ok: true; embedding: number[] } | { ok: false; code: string };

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

function toBytes(dataUrl: string): Uint8Array {
  const b64 = dataUrl.slice(dataUrl.indexOf(",") + 1);
  return Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
}

// Tries per phone in the last hour (per server copy): retries are free, abuse isn't
const recent = new Map<string, number[]>();
function tooMany(device: string): boolean {
  const now = Date.now();
  const list = (recent.get(device) ?? []).filter((t) => now - t < 60 * 60 * 1000);
  if (list.length >= 40) return true;
  list.push(now); recent.set(device, list);
  return false;
}

function photoReason(code: string): PhotoReject {
  const c = code.toUpperCase();
  if (c === "UNAVAILABLE") return "server_busy";
  if (c.includes("MANY")) return "many_faces_photo";
  if (c.includes("SMALL")) return "small_face_photo";
  if (c.includes("NO_FACE") || c.includes("NOFACE")) return "no_face_photo";
  return "unclear_photo";
}

type StudentRow = { matric_number: string; utme_reg_no: string | null; device_id: string | null; descriptor: number[] | null; face_embedding_sface?: unknown };
async function findStudent(d: Db, id: string): Promise<StudentRow | "error" | null> {
  const key = findKey(id);
  if (!/^[A-Z0-9/.-]+$/.test(key)) return null;
  const q = (cols: string) => d.from("students").select(cols).or(`matric_number.eq.${key},utme_reg_no.eq.${key}`).limit(1);
  let { data, error } = await q("matric_number, utme_reg_no, device_id, descriptor, face_embedding_sface");
  // Before the face server column exists, still work with the phone reader alone
  if (error && /face_embedding_sface/.test(error.message)) ({ data, error } = await q("matric_number, utme_reg_no, device_id, descriptor"));
  if (error) return "error";
  return ((data ?? [])[0] as unknown as StudentRow) ?? null;
}

/** Signed link to the student's picture, or null when they have none. */
async function signedPhoto(d: Db, st: { matric_number: string; utme_reg_no: string | null }): Promise<string | null> {
  const paths = photoKeys(st.matric_number, st.utme_reg_no).map((k) => `photos/${k}.jpg`);
  const { data } = await d.storage.from(BUCKET).createSignedUrls(paths, 60 * 60);
  return data?.find((s) => s.signedUrl && !s.error)?.signedUrl ?? null;
}

/** The student's picture link (null = none) and whether the lecturer asked for a new one. */
async function photoState(d: Db, st: { matric_number: string; utme_reg_no: string | null }): Promise<{ url: string | null; reverify: boolean }> {
  const keys = photoKeys(st.matric_number, st.utme_reg_no);
  const paths = [...keys.map((k) => `photos/${k}.jpg`), ...keys.map((k) => `flags/${k}.json`)];
  const { data } = await d.storage.from(BUCKET).createSignedUrls(paths, 60 * 60);
  const there = (data ?? []).filter((s) => s.signedUrl && !s.error);
  return {
    url: there.find((s) => (s.path ?? "").startsWith("photos/"))?.signedUrl ?? null,
    reverify: there.some((s) => (s.path ?? "").startsWith("flags/")),
  };
}

const euclid = (a: number[], b: number[]) => Math.sqrt(a.reduce((s, v, i) => s + (v - b[i]) ** 2, 0));

export type SavePhotoResult = { ok: true; url: string | null; score: number } | { ok: false; reason: PhotoReject };

/**
 * Check the chosen photo against a live scan and, if they match, save it.
 * `live` is the scan's picture: read once here, then thrown away.
 */
export const saveProfilePhoto = createServerFn({ method: "POST" })
  .validator((d: unknown) => z.object({
    id: z.string().trim().min(5).max(40),
    device: z.string().trim().min(1).max(80),
    photo: z.string().max(1_200_000).regex(/^data:image\/jpeg;base64,/),
    live: Image,
    descriptor: z.array(z.number().finite()).length(128),
  }).parse(d))
  .handler(async ({ data }): Promise<SavePhotoResult> => {
    const fail = (reason: PhotoReject) => ({ ok: false as const, reason });
    if (tooMany(data.device)) return fail("too_many");
    const d = await db();
    if (!d) return fail("not_configured");
    const st = await findStudent(d, data.id);
    if (st === "error") return fail("error");
    if (!st) return fail("not_found");
    // Any phone may be used: what proves it is this student is the live scan
    // matching the face registered for this number. So a face must be on file.
    if (!isEmb(st.descriptor)) return fail("no_face_on_file");

    // 1. The live scan must be the student on file (phone reader)
    if (euclid(data.descriptor, st.descriptor) > PHONE_SAME) return fail("not_you");

    // 2. The face server reads both pictures
    const [p, l] = await Promise.all([
      callFace<Embed>("/embed", { image: data.photo }),
      callFace<Embed>("/embed", { image: data.live }),
    ]);
    if (!l.ok) return fail(l.code === "UNAVAILABLE" ? "server_busy" : "no_face_scan");
    if (!p.ok) return fail(photoReason(p.code));
    if (!isEmb(p.embedding) || !isEmb(l.embedding)) return fail("server_busy");

    // 3. …and the server's own face on file, when there is one
    const stored = st.face_embedding_sface;
    if (isEmb(stored) && cosine(l.embedding, stored) < SFACE_MATCH) return fail("not_you");

    // 4. Photo and live scan: the same person?
    const score = Math.round(cosine(p.embedding, l.embedding) * 1000) / 1000;
    if (score < SFACE_MATCH) return fail("no_match");

    // First server reading of this student: keep its numbers (never the picture)
    // A look-alike elsewhere on the list must not cost this student their photo:
    // the photo matched their own live scan on their own phone, so it is saved either way.
    if (!isEmb(stored) && "face_embedding_sface" in st) {
      await saveEmbedding(d, st.matric_number, l.embedding).catch(() => null);
    }

    const [key, other] = photoKeys(st.matric_number, st.utme_reg_no);
    const store = d.storage.from(BUCKET);
    const up = await store.upload(`photos/${key}.jpg`, toBytes(data.photo), { contentType: "image/jpeg", upsert: true });
    if (up.error) return fail("error");
    await store.upload(`meta/${key}.json`, new TextEncoder().encode(JSON.stringify({ at: new Date().toISOString(), score })), { contentType: "application/json", upsert: true });
    // An older picture saved under the other number would otherwise shadow this one
    if (other) await store.remove([`photos/${other}.jpg`, `meta/${other}.json`]).catch(() => null);
    // A good new photo answers the lecturer's request for one
    await store.remove([key, other].filter(Boolean).map((k) => `flags/${k}.json`)).catch(() => null);
    const { data: signed } = await store.createSignedUrl(`photos/${key}.jpg`, 60 * 60);
    return { ok: true, url: signed?.signedUrl ?? null, score };
  });

/**
 * Registration, before anything is saved: do the chosen photo and the live
 * scan show the same person? Nothing is stored here. A student whose photo
 * doesn't match isn't registered until they bring one that does.
 */
export const matchProfilePhoto = createServerFn({ method: "POST" })
  .validator((d: unknown) => z.object({
    device: z.string().trim().min(1).max(80),
    photo: z.string().max(1_200_000).regex(/^data:image\/jpeg;base64,/),
    live: Image,
  }).parse(d))
  .handler(async ({ data }): Promise<{ ok: true; score: number } | { ok: false; reason: PhotoReject }> => {
    const fail = (reason: PhotoReject) => ({ ok: false as const, reason });
    if (tooMany(data.device)) return fail("too_many");
    const [p, l] = await Promise.all([
      callFace<Embed>("/embed", { image: data.photo }),
      callFace<Embed>("/embed", { image: data.live }),
    ]);
    if (!l.ok) return fail(l.code === "UNAVAILABLE" ? "server_busy" : "no_face_scan");
    if (!p.ok) return fail(photoReason(p.code));
    if (!isEmb(p.embedding) || !isEmb(l.embedding)) return fail("server_busy");
    const score = Math.round(cosine(p.embedding, l.embedding) * 1000) / 1000;
    return score < SFACE_MATCH ? fail("no_match") : { ok: true, score };
  });

/** The student's picture state. has=false when they haven't added one. */
export const myProfilePhoto = createServerFn({ method: "POST" })
  .validator((d: unknown) => z.object({ id: z.string().trim().min(5).max(40), device: z.string().trim().min(1).max(80) }).parse(d))
  .handler(async ({ data }): Promise<{ ok: true; has: boolean; url: string | null; reverify: boolean; needsFace: boolean } | { ok: false; reason: "not_found" | "error" }> => {
    const d = await db();
    if (!d) return { ok: false, reason: "error" };
    const st = await findStudent(d, data.id);
    if (st === "error") return { ok: false, reason: "error" };
    if (!st) return { ok: false, reason: "not_found" };
    const { url, reverify } = await photoState(d, st);
    // The picture itself is only shown on the student's own registered phone;
    // on any other phone they can still replace it, after the live scan proves who they are.
    const own = !!st.device_id && st.device_id === data.device;
    return { ok: true, has: !!url, url: own ? url : null, reverify, needsFace: !isEmb(st.descriptor) };
  });

/** Has this number got a profile picture? Yes/no only, to decide what to ask for in Check my profile. */
export const profilePhotoStatus = createServerFn({ method: "POST" })
  .validator((d: unknown) => z.object({ id: z.string().trim().min(5).max(40) }).parse(d))
  .handler(async ({ data }): Promise<{ ok: true; has: boolean; reverify: boolean } | { ok: false }> => {
    const d = await db();
    if (!d) return { ok: false };
    const st = await findStudent(d, data.id);
    if (!st || st === "error") return { ok: false };
    const { url, reverify } = await photoState(d, st);
    return { ok: true, has: !!url, reverify };
  });

/** Lecturer: the keys of every student with a profile picture (for the count and "missing" filter). */
export const listProfilePhotos = createServerFn({ method: "POST" })
  .validator((d: unknown) => z.object({ accessToken: z.string().min(20).max(4000) }).parse(d))
  .handler(async ({ data }): Promise<{ ok: true; keys: string[]; flagged: string[] } | { ok: false; reason: "not_lecturer" | "not_configured" }> => {
    if (!(await isLecturer(data.accessToken))) return { ok: false, reason: "not_lecturer" };
    const d = await db();
    if (!d) return { ok: false, reason: "not_configured" };
    const names = async (folder: string, ext: string): Promise<string[] | null> => {
      const out: string[] = [];
      for (let offset = 0; ; offset += 1000) {
        const { data: files, error } = await d.storage.from(BUCKET).list(folder, { limit: 1000, offset });
        if (error) return null;
        for (const f of files ?? []) if (f.name.endsWith(ext)) out.push(f.name.slice(0, -ext.length));
        if (!files || files.length < 1000) break;
      }
      return out;
    };
    const [keys, flagged] = await Promise.all([names("photos", ".jpg"), names("flags", ".json")]);
    if (!keys) return { ok: false, reason: "not_configured" };
    return { ok: true, keys, flagged: flagged ?? [] };
  });

/**
 * Lecturer: ask students for a new profile picture (their page then shows
 * "Re-verify"), or take the request back. The request ends by itself when the
 * student saves a good photo.
 */
export const flagProfilePhotos = createServerFn({ method: "POST" })
  .validator((d: unknown) => {
    const who = z.object({ matric: z.string().trim().min(1).max(40), utme: z.string().max(40).nullable().optional() });
    return z.object({
      accessToken: z.string().min(20).max(4000),
      ask: z.array(who.extend({ reason: z.string().max(40) })).max(200).default([]),
      clear: z.array(who).max(200).default([]),
    }).parse(d);
  })
  .handler(async ({ data }): Promise<{ ok: true; asked: number; cleared: number } | { ok: false; reason: "not_lecturer" | "not_configured" | "error" }> => {
    if (!(await isLecturer(data.accessToken))) return { ok: false, reason: "not_lecturer" };
    const d = await db();
    if (!d) return { ok: false, reason: "not_configured" };
    const store = d.storage.from(BUCKET);
    let asked = 0;
    for (const a of data.ask) {
      const key = photoKeys(a.matric, a.utme ?? null)[0];
      if (!key) continue;
      const body = new TextEncoder().encode(JSON.stringify({ at: new Date().toISOString(), reason: a.reason }));
      const { error } = await store.upload(`flags/${key}.json`, body, { contentType: "application/json", upsert: true });
      if (error) return { ok: false, reason: "error" };
      asked++;
    }
    const gone = data.clear.flatMap((c) => photoKeys(c.matric, c.utme ?? null).map((k) => `flags/${k}.json`));
    if (gone.length) { const { error } = await store.remove(gone); if (error) return { ok: false, reason: "error" }; }
    return { ok: true, asked, cleared: data.clear.length };
  });

/** Lecturer: view links for these students' pictures (missing ones are left out). */
export const profilePhotoLinks = createServerFn({ method: "POST" })
  .validator((d: unknown) => z.object({
    accessToken: z.string().min(20).max(4000),
    students: z.array(z.object({ matric: z.string().max(40), utme: z.string().max(40).nullable().optional() })).max(100),
  }).parse(d))
  .handler(async ({ data }): Promise<{ ok: true; urls: Record<string, string> } | { ok: false; reason: "not_lecturer" | "not_configured" }> => {
    if (!(await isLecturer(data.accessToken))) return { ok: false, reason: "not_lecturer" };
    const d = await db();
    if (!d) return { ok: false, reason: "not_configured" };
    // A check-in may carry the matric or the UTME number: look up both for each student
    const ids = [...new Set(data.students.map((s) => findKey(s.matric)).filter((k) => /^[A-Z0-9/.-]+$/.test(k)))];
    const other = new Map<string, string[]>();
    if (ids.length) {
      const [a, b] = await Promise.all([
        d.from("students").select("matric_number, utme_reg_no").in("matric_number", ids),
        d.from("students").select("matric_number, utme_reg_no").in("utme_reg_no", ids),
      ]);
      for (const r of [...(a.data ?? []), ...(b.data ?? [])] as { matric_number: string; utme_reg_no: string | null }[]) {
        const both = photoKeys(r.matric_number, r.utme_reg_no);
        for (const id of [r.matric_number, r.utme_reg_no]) if (id) other.set(findKey(id), both);
      }
    }
    const want = data.students.map((s) => ({
      matric: s.matric,
      keys: [...new Set([...photoKeys(s.matric, s.utme ?? null), ...(other.get(findKey(s.matric)) ?? [])])],
    }));
    const paths = [...new Set(want.flatMap((w) => w.keys.map((k) => `photos/${k}.jpg`)))];
    if (!paths.length) return { ok: true, urls: {} };
    const { data: signed } = await d.storage.from(BUCKET).createSignedUrls(paths, 60 * 60);
    const byPath = new Map((signed ?? []).filter((s) => s.signedUrl && !s.error && s.path).map((s) => [s.path as string, s.signedUrl]));
    const urls: Record<string, string> = {};
    for (const w of want) {
      const hit = w.keys.map((k) => byPath.get(`photos/${k}.jpg`)).find(Boolean);
      if (hit) urls[w.matric] = hit;
    }
    return { ok: true, urls };
  });
