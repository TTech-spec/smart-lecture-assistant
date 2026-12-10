/**
 * "A number is missing": a student registered with a JAMB (UTME) number that
 * has one digit missing, one extra or one wrong. When they later type the
 * right number on Check profile, nothing is found. This finds the record they
 * registered with (exactly one, one character away), shows a masked name, and
 * lets them correct it once they prove it's them: the same phone they
 * registered with, or a live face scan that matches the face on file.
 *
 * Each fix is logged in a private Storage bucket the server creates (no SQL):
 *   log/<FK>.json   [{ from, to, by, at }]   FK = the record's matric_number, tidied
 */
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { adminClient } from "./payments-adapters.server";
import { callFace } from "./face-call.server";
import { isLecturer } from "./lecturer-auth.server";

const BUCKET = "number-fixes";
type Db = ReturnType<typeof adminClient>;
type Embed = { ok: true; embedding: number[] } | { ok: false; code: string };
export type NearKind = "missing" | "extra" | "wrong";
export type NumberFix = { from: string; to: string; by: "phone" | "face"; at: string };

const tidy = (v: string) => v.toUpperCase().replace(/\s+/g, "");
const isJamb = (v: string) => /^\d{10,12}[A-Z]{2}$/.test(v);
const fk = (matric: string) => tidy(matric).replace(/[^A-Z0-9.-]/g, "_").slice(0, 60);

let bucketReady: Promise<void> | null = null;
function ensureBucket(d: Db): Promise<void> {
  if (!bucketReady) {
    bucketReady = (async () => {
      const { data } = await d.storage.getBucket(BUCKET);
      if (!data) {
        const { error } = await d.storage.createBucket(BUCKET, { public: false, fileSizeLimit: 256 * 1024 });
        if (error && !/exist/i.test(error.message)) throw new Error(error.message);
      }
    })();
    bucketReady.catch(() => { bucketReady = null; });
  }
  return bucketReady;
}

// Tries per phone in the last hour (per server copy), so nobody can fish for other students' records
const tries = new Map<string, number[]>();
function tooMany(what: string, device: string, max: number): boolean {
  const k = what + ":" + device, now = Date.now();
  const list = (tries.get(k) ?? []).filter((t) => now - t < 60 * 60 * 1000);
  if (list.length >= max) return true;
  list.push(now); tries.set(k, list);
  return false;
}

/** How `onFile` differs from `typed` by exactly one character, and where (index in the longer one). */
export function nearDiff(typed: string, onFile: string): { kind: NearKind; at: number } | null {
  const a = tidy(typed), b = tidy(onFile);
  if (a === b) return null;
  if (a.length === b.length + 1) { // a character missing from the number on file
    let i = 0; while (i < b.length && a[i] === b[i]) i++;
    return a.slice(i + 1) === b.slice(i) ? { kind: "missing", at: i } : null;
  }
  if (b.length === a.length + 1) { // an extra character in the number on file
    let i = 0; while (i < a.length && a[i] === b[i]) i++;
    return b.slice(i + 1) === a.slice(i) ? { kind: "extra", at: i } : null;
  }
  if (a.length === b.length) { // one character typed wrong
    const diff = [...a].map((c, i) => (c === b[i] ? -1 : i)).filter((i) => i >= 0);
    return diff.length === 1 ? { kind: "wrong", at: diff[0] } : null;
  }
  return null;
}

/** Every number one character away from `t`. */
function neighbours(t: string): string[] {
  const out = new Set<string>();
  const D = "0123456789", L = "ABCDEFGHIJKLMNOPQRSTUVWXYZ";
  const digits = t.length - 2; // the last two are letters
  for (let i = 0; i < t.length; i++) out.add(t.slice(0, i) + t.slice(i + 1)); // one missing
  for (let i = 0; i <= digits; i++) for (const c of D) out.add(t.slice(0, i) + c + t.slice(i)); // one extra digit
  for (let i = 0; i < t.length; i++) for (const c of i < digits ? D : L) if (c !== t[i]) out.add(t.slice(0, i) + c + t.slice(i + 1)); // one wrong
  out.delete(t);
  return [...out];
}

type Row = { matric_number: string; utme_reg_no: string | null; full_name: string | null; department: string | null; level: string | null };

/** The one record whose number is one character away from `t`, with the number it is filed under. */
async function findNear(d: Db, t: string): Promise<{ st: Row; onFile: string } | "none" | "error"> {
  const list = neighbours(t);
  const found = new Map<string, { st: Row; onFile: string }>();
  for (let i = 0; i < list.length; i += 150) {
    const part = list.slice(i, i + 150);
    for (const col of ["utme_reg_no", "matric_number"] as const) {
      const { data, error } = await d.from("students").select("matric_number, utme_reg_no, full_name, department, level").in(col, part);
      if (error) return "error";
      for (const r of (data || []) as Row[]) {
        const onFile = tidy(col === "utme_reg_no" ? r.utme_reg_no || "" : r.matric_number);
        if (!found.has(r.matric_number) && nearDiff(t, onFile)) found.set(r.matric_number, { st: r, onFile });
      }
    }
  }
  return found.size === 1 ? [...found.values()][0] : "none";
}

/** "Ada Bello Musa" → "Ada B**** M***": enough to recognise yourself, not enough to look people up. */
function mask(name: string): string {
  const parts = name.replace(/\s+/g, " ").trim().split(" ").filter(Boolean);
  return parts.map((p, i) => (i === 0 ? p : p[0] + "*".repeat(Math.max(2, p.length - 1)))).join(" ");
}

/**
 * Student, on Check profile, when the typed JAMB number isn't on file: is there
 * exactly one record that is one character away?
 */
export const findNearNumber = createServerFn({ method: "POST" })
  .validator((d: unknown) => z.object({
    id: z.string().trim().min(5).max(40),
    device: z.string().trim().min(1).max(80),
  }).parse(d))
  .handler(async ({ data }): Promise<{ ok: true; near: null | { onFile: string; kind: NearKind; at: number; name: string; department: string; level: string } } | { ok: false; reason: "busy" | "not_configured" | "error" }> => {
    const t = tidy(data.id);
    if (!isJamb(t)) return { ok: true, near: null }; // only JAMB numbers: matric numbers have their own formats
    if (tooMany("find", data.device, 15)) return { ok: false, reason: "busy" };
    let d: Db;
    try { d = adminClient(); } catch { return { ok: false, reason: "not_configured" }; }
    // The typed number must really be free
    for (const col of ["matric_number", "utme_reg_no"]) {
      const { data: hit, error } = await d.from("students").select("matric_number").eq(col, t).limit(1);
      if (error) return { ok: false, reason: "error" };
      if (hit?.length) return { ok: true, near: null };
    }
    const r = await findNear(d, t);
    if (r === "error") return { ok: false, reason: "error" };
    if (r === "none") return { ok: true, near: null };
    const diff = nearDiff(t, r.onFile)!;
    return { ok: true, near: { onFile: r.onFile, kind: diff.kind, at: diff.at, name: mask(r.st.full_name || ""), department: r.st.department || "", level: r.st.level || "" } };
  });

const MATCH = 0.55; // same as the phone's check-in threshold
const SERVER_SAME = 0.4; // face server (SFace) cosine similarity
const isEmb = (v: unknown): v is number[] => Array.isArray(v) && v.length === 128;
function cosine(a: number[], b: number[]) { let s = 0, x = 0, y = 0; for (let i = 0; i < 128; i++) { s += a[i] * b[i]; x += a[i] * a[i]; y += b[i] * b[i]; } return x && y ? s / Math.sqrt(x * y) : 0; }
function dist(a: number[], b: number[]) { let s = 0; for (let i = 0; i < 128; i++) { const v = a[i] - b[i]; s += v * v; } return Math.sqrt(s); }
/** True only when the face server positively says the live scan is the student on file. */
async function serverSaysSame(d: Db, matric: string, live: string): Promise<boolean> {
  try {
    const mine = await callFace<Embed>("/embed", { image: live });
    if (!mine.ok) return false;
    let { data: row } = await d.from("students").select("photo, face_embedding_sface").eq("matric_number", matric).maybeSingle();
    if (!row) ({ data: row } = await d.from("students").select("photo").eq("matric_number", matric).maybeSingle() as never);
    const r = (row || {}) as { photo?: unknown; face_embedding_sface?: unknown };
    if (isEmb(r.face_embedding_sface) && cosine(mine.embedding, r.face_embedding_sface) >= SERVER_SAME) return true;
    if (typeof r.photo === "string" && r.photo.startsWith("data:image/")) {
      const theirs = await callFace<Embed>("/embed", { image: r.photo, relaxed: true });
      if (theirs.ok && cosine(mine.embedding, theirs.embedding) >= SERVER_SAME) return true;
    }
    return false;
  } catch { return false; }
}

/** Everything else filed under the old number moves with it (same as the lecturer's "Correct JAMB number"). */
async function moveRest(d: Db, from: string, to: string, keyMoved: boolean): Promise<string[]> {
  const missed: string[] = [];
  if (keyMoved) {
    const must: [string, string, string][] = [["attendance_records", "matric_number", "check-ins"], ["test_submissions", "matric_number", "test results"]];
    const maybe: [string, string][] = [["material_purchases", "matric_number"], ["session_blocks", "matric"]];
    for (const [table, col, name] of must) {
      const { error } = await d.from(table).update({ [col]: to }).ilike(col, from);
      if (error && !/does not exist|schema cache|could not find/i.test(error.message)) missed.push(name);
    }
    for (const [table, col] of maybe) await d.from(table).update({ [col]: to }).ilike(col, from).then(() => null, () => null);
  }
  const k = (s: string) => s.replace(/[^A-Z0-9.-]/g, "_");
  const pics = d.storage.from("profile-photos");
  for (const f of ["photos", "meta", "flags"]) await pics.move(`${f}/${k(from)}.${f === "photos" ? "jpg" : "json"}`, `${f}/${k(to)}.${f === "photos" ? "jpg" : "json"}`).then(() => null, () => null);
  const mk = (s: string) => s.replace(/[^A-Z0-9]/g, "_");
  await d.storage.from("push-data").move(`matric/${mk(from)}.json`, `matric/${mk(to)}.json`).then(() => null, () => null);
  return missed;
}

async function readLog(d: Db, matric: string): Promise<NumberFix[]> {
  const { data } = await d.storage.from(BUCKET).download(`log/${fk(matric)}.json`);
  if (!data) return [];
  try { const v = JSON.parse(await data.text()); return Array.isArray(v) ? v : []; } catch { return []; }
}
async function addLog(d: Db, oldMatric: string, newMatric: string, entry: NumberFix) {
  try {
    await ensureBucket(d);
    const list = [...(await readLog(d, oldMatric)), entry].slice(-20);
    await d.storage.from(BUCKET).upload(`log/${fk(newMatric)}.json`, JSON.stringify(list), { contentType: "application/json", upsert: true, cacheControl: "0" });
    if (fk(oldMatric) !== fk(newMatric)) await d.storage.from(BUCKET).remove([`log/${fk(oldMatric)}.json`]).then(() => null, () => null);
  } catch { /* the fix itself is done; the note is a nice-to-have */ }
}

/**
 * Student: correct the number on their record to the one they typed. Allowed
 * when this is the phone they registered with, or a live face scan matches
 * the face on file.
 */
export const fixMyNumber = createServerFn({ method: "POST" })
  .validator((d: unknown) => z.object({
    typed: z.string().trim().min(5).max(40),
    onFile: z.string().trim().min(4).max(40),
    device: z.string().trim().min(1).max(80),
    descriptor: z.array(z.number().finite()).length(128).optional(),
    serverPhoto: z.string().max(1_500_000).regex(/^data:image\/(jpeg|png|webp);base64,/).optional(),
  }).parse(d))
  .handler(async ({ data }): Promise<{ ok: true; key: string; missed: string[] } | { ok: false; reason: "need_face" | "no_face" | "no_match" | "taken" | "not_found" | "busy" | "not_configured" | "error" }> => {
    const t = tidy(data.typed), old = tidy(data.onFile);
    if (!isJamb(t) || !nearDiff(t, old)) return { ok: false, reason: "not_found" };
    let d: Db;
    try { d = adminClient(); } catch { return { ok: false, reason: "not_configured" }; }
    // The record must still be the only near match (never trust the phone's word for it)
    const near = await findNear(d, t);
    if (near === "error") return { ok: false, reason: "error" };
    if (near === "none" || near.onFile !== old) return { ok: false, reason: "not_found" };
    const { data: rows, error } = await d.from("students").select("matric_number, utme_reg_no, device_id, descriptor").eq("matric_number", near.st.matric_number).limit(1);
    if (error) return { ok: false, reason: "error" };
    const st = rows?.[0] as { matric_number: string; utme_reg_no: string | null; device_id: string | null; descriptor: unknown } | undefined;
    if (!st) return { ok: false, reason: "not_found" };

    // Prove it's them
    const samePhone = !!st.device_id && st.device_id === data.device;
    let by: NumberFix["by"] = "phone";
    if (!samePhone) {
      if (!data.descriptor || !data.serverPhoto) return { ok: false, reason: isEmb(st.descriptor) ? "need_face" : "no_face" };
      if (!isEmb(st.descriptor)) return { ok: false, reason: "no_face" };
      if (tooMany("face", data.device, 8)) return { ok: false, reason: "busy" };
      if (dist(st.descriptor, data.descriptor) > MATCH && !(await serverSaysSame(d, st.matric_number, data.serverPhoto))) return { ok: false, reason: "no_match" };
      by = "face";
    }

    // The right number must be free
    for (const col of ["matric_number", "utme_reg_no"]) {
      const { data: clash, error: e } = await d.from("students").select("matric_number").eq(col, t).neq("matric_number", st.matric_number).limit(1);
      if (e) return { ok: false, reason: "error" };
      if (clash?.length) return { ok: false, reason: "taken" };
    }
    // Filed under the wrong number (no matric number yet, or the JAMB number typed as the matric): the key moves too
    const keyMoved = tidy(st.matric_number) === old;
    const change = keyMoved ? { matric_number: t, utme_reg_no: t } : { utme_reg_no: t };
    const { data: done, error: e2 } = await d.from("students").update({ ...change, updated_at: new Date().toISOString() }).eq("matric_number", st.matric_number).select("matric_number");
    if (e2) return { ok: false, reason: /duplicate|unique/i.test(e2.message) ? "taken" : "error" };
    if (!done?.length) return { ok: false, reason: "not_found" };
    const key = keyMoved ? t : st.matric_number;
    const missed = await moveRest(d, old, t, keyMoved);
    await addLog(d, st.matric_number, key, { from: old, to: t, by, at: new Date().toISOString() });
    return { ok: true, key, missed };
  });

/** Lecturer: numbers this student corrected themselves. */
export const numberFixLog = createServerFn({ method: "POST" })
  .validator((d: unknown) => z.object({ accessToken: z.string().min(20).max(4000), matric: z.string().trim().min(1).max(40) }).parse(d))
  .handler(async ({ data }): Promise<NumberFix[]> => {
    if (!(await isLecturer(data.accessToken))) return [];
    try { const d = adminClient(); await ensureBucket(d); return await readLog(d, data.matric); } catch { return []; }
  });
