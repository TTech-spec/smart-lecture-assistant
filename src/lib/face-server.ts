/**
 * Our own face server (Hugging Face Space, OpenCV YuNet + SFace).
 *
 * The phone's face-api reader stays as it is; this is a second, stronger
 * reading done on the server. If the server is asleep, slow or not set up,
 * everything here quietly returns "unavailable" and the phone reader decides,
 * exactly as before.
 *
 * SFace numbers are stored in students.face_embedding_sface (separate column:
 * they can never be compared with the phone's numbers). Scale: cosine
 * similarity, HIGHER = more alike (phone reader: distance, lower = closer).
 *
 * Env (server only): FACE_SERVER_URL, FACE_SERVER_KEY.
 */
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { adminClient } from "./payments-adapters.server";

/** SFace's published "same person" line. */
export const SFACE_MATCH = 0.363;
/** Another student's face this close is treated as the same person (clash). */
const SFACE_SAME_FACE = 0.55;
/** Phone reader's limit, used to decide a first check-in can enrol the face. */
const PHONE_MATCH = 0.55;
const TIMEOUT_MS = 8000;

type Embed = { ok: true; embedding: number[] } | { ok: false; code: string };
type Verify = { ok: true; embedding: number[]; best: number | null; same_person: boolean } | { ok: false; code: string };

async function callFace<T>(path: string, body: unknown): Promise<T | { ok: false; code: string }> {
  const url = (process.env.FACE_SERVER_URL || "").replace(/\/+$/, "");
  const key = process.env.FACE_SERVER_KEY || "";
  if (!url || !key) return { ok: false, code: "UNAVAILABLE" };
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(url + path, {
      method: "POST",
      headers: { "content-type": "application/json", "x-face-key": key },
      body: JSON.stringify(body),
      signal: ctrl.signal,
    });
    const json = (await res.json().catch(() => null)) as (T & { ok?: boolean; code?: string }) | null;
    if (!json) return { ok: false, code: "UNAVAILABLE" };
    // 401 / 503 / gateway pages: treat as unavailable, never as "no face"
    if (!res.ok && (res.status !== 422 || !json.code)) return { ok: false, code: "UNAVAILABLE" };
    return json;
  } catch {
    return { ok: false, code: "UNAVAILABLE" };
  } finally {
    clearTimeout(t);
  }
}

function cosine(a: number[], b: number[]): number {
  let dot = 0, na = 0, nb = 0;
  for (let i = 0; i < a.length; i++) { dot += a[i] * b[i]; na += a[i] * a[i]; nb += b[i] * b[i]; }
  return na && nb ? dot / Math.sqrt(na * nb) : 0;
}
const isEmb = (v: unknown): v is number[] => Array.isArray(v) && v.length === 128;

type Admin = ReturnType<typeof adminClient>;

/** Another student whose server face is (almost) the same as this one? */
async function sfaceClash(admin: Admin, emb: number[], except: string): Promise<boolean | "error"> {
  for (let from = 0; ; from += 1000) {
    const { data, error } = await admin.from("students").select("matric_number, face_embedding_sface")
      .not("face_embedding_sface", "is", null).range(from, from + 999);
    if (error) return "error";
    for (const r of (data || []) as { matric_number: string; face_embedding_sface: unknown }[]) {
      if (r.matric_number !== except && isEmb(r.face_embedding_sface) && cosine(r.face_embedding_sface, emb) >= SFACE_SAME_FACE) return true;
    }
    if (!data || data.length < 1000) return false;
  }
}

async function saveEmbedding(admin: Admin, matric: string, emb: number[]): Promise<"saved" | "face_exists" | "error"> {
  const clash = await sfaceClash(admin, emb, matric);
  if (clash === "error") return "error";
  if (clash) return "face_exists";
  const { error } = await admin.from("students")
    .update({ face_embedding_sface: emb, face_sface_at: new Date().toISOString() }).eq("matric_number", matric);
  return error ? "error" : "saved";
}

const Image = z.string().max(1_500_000).regex(/^data:image\/(jpeg|png|webp);base64,/);
const findKey = (id: string) => id.toUpperCase().replace(/\s+/g, "");

/**
 * After a live face scan (registration / "confirm your face"): read the same
 * picture on the face server and save its numbers. Only for the student's own
 * registered phone. Never blocks the student: the phone reader's result was
 * already saved.
 */
export const enrollServerFace = createServerFn({ method: "POST" })
  .validator((d: unknown) => z.object({ id: z.string().trim().min(5).max(40), device: z.string().trim().min(1).max(80), image: Image }).parse(d))
  .handler(async ({ data }): Promise<{ ok: true } | { ok: false; reason: string }> => {
    let admin: Admin;
    try { admin = adminClient(); } catch { return { ok: false, reason: "not_configured" }; }
    const key = findKey(data.id);
    if (!/^[A-Z0-9/.-]+$/.test(key)) return { ok: false, reason: "not_found" };
    const { data: rows, error } = await admin.from("students").select("matric_number, device_id")
      .or(`matric_number.eq.${key},utme_reg_no.eq.${key}`).limit(1);
    if (error) return { ok: false, reason: "error" };
    const st = rows?.[0];
    if (!st) return { ok: false, reason: "not_found" };
    if (!st.device_id || st.device_id !== data.device) return { ok: false, reason: "wrong_phone" };
    const r = await callFace<Embed>("/embed", { image: data.image });
    if (!r.ok) return { ok: false, reason: r.code };
    const saved = await saveEmbedding(admin, st.matric_number, r.embedding);
    return saved === "saved" ? { ok: true } : { ok: false, reason: saved };
  });

export type ServerFaceCheck =
  | { status: "match" | "mismatch"; score: number }
  | { status: "not_enrolled" | "noface" | "unavailable" };

/** Check-in page: does this selfie match the student's server face? (Display only.) */
export const checkServerFace = createServerFn({ method: "POST" })
  .validator((d: unknown) => z.object({ id: z.string().trim().min(5).max(40), image: Image }).parse(d))
  .handler(async ({ data }): Promise<ServerFaceCheck> => {
    let admin: Admin;
    try { admin = adminClient(); } catch { return { status: "unavailable" }; }
    const key = findKey(data.id);
    if (!/^[A-Z0-9/.-]+$/.test(key)) return { status: "not_enrolled" };
    const { data: rows, error } = await admin.from("students").select("face_embedding_sface")
      .or(`matric_number.eq.${key},utme_reg_no.eq.${key}`).limit(1);
    if (error) return { status: "unavailable" };
    const emb = rows?.[0]?.face_embedding_sface;
    if (!isEmb(emb)) return { status: "not_enrolled" };
    const r = await callFace<Verify>("/verify", { image: data.image, embeddings: [emb] });
    if (!r.ok) return { status: r.code === "UNAVAILABLE" ? "unavailable" : "noface" };
    const score = Math.round((r.best ?? 0) * 1000) / 1000;
    return { status: score >= SFACE_MATCH ? "match" : "mismatch", score };
  });

/**
 * After a check-in is saved: re-read the selfie on the server and write the
 * result onto that record (the database keeps only its own fields, so the
 * page can't add these itself). The first check-in of a student with no
 * server face yet enrols it, if the phone reader matched and it's their
 * registered phone: that is everyone's one-time "re-scan".
 */
export const attachServerFace = createServerFn({ method: "POST" })
  .validator((d: unknown) => z.object({ recordId: z.string().trim().min(8).max(80), image: Image }).parse(d))
  .handler(async ({ data }): Promise<{ ok: boolean; result?: string }> => {
    let admin: Admin;
    try { admin = adminClient(); } catch { return { ok: false }; }
    const { data: rec, error } = await admin.from("attendance_records")
      .select("id, matric_number, device_id, submitted_at, custom_fields").eq("id", data.recordId).maybeSingle();
    if (error || !rec) return { ok: false };
    const cf = (rec.custom_fields || {}) as Record<string, unknown>;
    if (cf.serverFace) return { ok: true, result: String(cf.serverFace) };        // done once only
    if (Date.now() - new Date(rec.submitted_at).getTime() > 15 * 60_000) return { ok: false };
    const { data: st } = await admin.from("students").select("matric_number, device_id, face_embedding_sface")
      .eq("matric_number", rec.matric_number).maybeSingle();

    let result: string; let score: number | null = null;
    if (st && isEmb(st.face_embedding_sface)) {
      const r = await callFace<Verify>("/verify", { image: data.image, embeddings: [st.face_embedding_sface] });
      if (!r.ok) result = r.code === "UNAVAILABLE" ? "unavailable" : "noface";
      else { score = Math.round((r.best ?? 0) * 1000) / 1000; result = score >= SFACE_MATCH ? "match" : "mismatch"; }
    } else {
      const r = await callFace<Embed>("/embed", { image: data.image });
      if (!r.ok) result = r.code === "UNAVAILABLE" ? "unavailable" : "noface";
      else {
        const phoneDist = typeof cf.faceDistance === "number" ? cf.faceDistance : Number(cf.faceDistance);
        const canEnrol = !!st && !!st.device_id && st.device_id === rec.device_id && Number.isFinite(phoneDist) && phoneDist <= PHONE_MATCH;
        if (!canEnrol) result = "not_enrolled";
        else {
          const saved = await saveEmbedding(admin, st!.matric_number, r.embedding);
          result = saved === "saved" ? "enrolled" : saved === "face_exists" ? "face_exists" : "not_enrolled";
        }
      }
    }
    // "unavailable" is written too, so the Records page can show the server didn't answer
    const { error: e2 } = await admin.from("attendance_records")
      .update({ custom_fields: { ...cf, serverFace: result, ...(score != null ? { serverFaceScore: score } : {}) } })
      .eq("id", rec.id);
    return { ok: !e2, result };
  });
