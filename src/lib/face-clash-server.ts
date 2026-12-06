/**
 * Second opinion when the database says "this face is already registered".
 *
 * The database check compares a new face with every face on file, including
 * faces read from passport photos the lecturer uploaded. Those are weak
 * evidence (small, sometimes unclear), and a student who is already on the
 * list matches their own uploaded photo. Here the clash is looked at again:
 *  - it clearly matches a face a student scanned live (or matches and the
 *    names agree)                                   → a real duplicate, refused
 *  - it matches an uploaded photo with the same name → they're already on the list
 *  - it only matches other people's uploaded photos  → not a real clash, saved
 * Third look (face server): the phone's face reader often puts two different
 * students close together. When the scan's full photo came along, our face
 * server (a stronger reader) compares the new face with each student it
 * supposedly clashes with. Only if the face server also says "same person"
 * is it refused (code F2). If the face server can't be reached or can't read
 * a photo, the phone reader's verdict stands (code F1), as before.
 * Done with the service role key (no SQL to run).
 */
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { adminClient } from "./payments-adapters.server";
import { callFace } from "./face-call.server";

const SAME_FACE = 0.45; // same limit the database uses
// In a big class, different students often land under SAME_FACE of each other
// with this face reader, and were wrongly told "already registered". A face on
// its own now only blocks when it is nearly identical. Between that and
// SAME_FACE it only counts when the names clearly agree too (two words, since
// many students share one name).
const SURELY_SAME = 0.3;
function dist(a: number[], b: number[]) { let s = 0; for (let i = 0; i < 128; i++) { const d = a[i] - b[i]; s += d * d; } return Math.sqrt(s); }
const words = (n: string) => n.toUpperCase().split(/[^A-Z]+/).filter((w) => w.length >= 3);
const sameName = (a: string, b: string) => {
  const x = new Set(words(a)); const y = words(b);
  const shared = y.filter((w) => x.has(w)).length;
  return shared >= Math.min(2, x.size, y.length) && shared > 0;
};
const mask = (k: string) => (k.length > 6 ? `${k.slice(0, 3)}***${k.slice(-3)}` : "***");

type Row = { matric_number: string; full_name: string | null; descriptor: number[] | null; face_source: string | null; source: string | null; utme_reg_no: string | null };
/** A face the student scanned live themselves; an uploaded passport photo isn't. */
const scannedLive = (r: Row) => r.source !== "imported" || r.face_source === "student" || r.face_source === "registered";

type Clash =
  | { kind: "none" }
  | { kind: "live"; hint: string; byServer: boolean }                // really another student's own face
  | { kind: "on_list"; key: string; name: string; hint: string };    // their own uploaded photo

// Face server (SFace): cosine similarity, higher = more alike. Different people
// sit well below this; the same person scanned twice sits well above.
const SERVER_SAME = 0.4;
type Embed = { ok: true; embedding: number[] } | { ok: false; code: string };
const isEmb = (v: unknown): v is number[] => Array.isArray(v) && v.length === 128;
function cosine(a: number[], b: number[]) { let d = 0, x = 0, y = 0; for (let i = 0; i < 128; i++) { d += a[i] * b[i]; x += a[i] * a[i]; y += b[i] * b[i]; } return x && y ? d / Math.sqrt(x * y) : 0; }

/**
 * Ask the face server whether the new scan really is one of these students.
 * Returns the student it matches, "none" if it matches nobody, or "unsure"
 * when the server couldn't settle it (asleep, or a stored photo it can't read).
 */
async function serverLook(admin: ReturnType<typeof adminClient>, serverPhoto: string | undefined, suspects: Row[]): Promise<Row | "none" | "unsure"> {
  if (!serverPhoto || !suspects.length) return "unsure";
  const mine = await callFace<Embed>("/embed", { image: serverPhoto });
  if (!mine.ok) return "unsure";
  const { data, error } = await admin.from("students").select("matric_number, photo, face_embedding_sface")
    .in("matric_number", suspects.map((s) => s.matric_number));
  if (error) return "unsure"; // also when the new column isn't there yet
  let unsure = false;
  for (const s of suspects) {
    const row = (data || []).find((r) => r.matric_number === s.matric_number);
    let theirs: number[] | null = row && isEmb(row.face_embedding_sface) ? row.face_embedding_sface : null;
    if (!theirs && row && typeof row.photo === "string" && row.photo.startsWith("data:image/")) {
      // A saved photo is a small crop: ask for the looser "photo on file" rules
      const e = await callFace<Embed>("/embed", { image: row.photo, relaxed: true });
      if (e.ok) theirs = e.embedding;
    }
    if (!theirs) { unsure = true; continue; }
    if (cosine(mine.embedding, theirs) >= SERVER_SAME) return s;
  }
  return unsure ? "unsure" : "none";
}

async function findClash(admin: ReturnType<typeof adminClient>, descriptor: number[], fullName: string, except?: string, serverPhoto?: string): Promise<Clash | "error"> {
  const lives: { d: number; r: Row }[] = [];
  let mine: { d: number; r: Row } | null = null;
  for (let from = 0; ; from += 1000) {
    const { data, error } = await admin.from("students").select("matric_number, full_name, descriptor, face_source, source, utme_reg_no").range(from, from + 999);
    if (error) return "error";
    for (const r of (data || []) as Row[]) {
      if (r.matric_number === except || !Array.isArray(r.descriptor) || r.descriptor.length !== 128) continue;
      const d = dist(r.descriptor, descriptor);
      if (d >= SAME_FACE) continue;
      if (scannedLive(r)) { if (d < SURELY_SAME || sameName(r.full_name || "", fullName)) lives.push({ d, r }); }
      else if (sameName(r.full_name || "", fullName)) { if (!mine || d < mine.d) mine = { d, r }; }
      // an uploaded photo under a different name: not counted
    }
    if (!data || data.length < 1000) break;
  }
  if (lives.length) {
    lives.sort((a, b) => a.d - b.d);
    // The phone reader thinks these are the same person. Let the face server decide.
    const look = await serverLook(admin, serverPhoto, lives.slice(0, 5).map((l) => l.r));
    if (look === "unsure") return { kind: "live", hint: mask(lives[0].r.matric_number), byServer: false };
    if (look !== "none") return { kind: "live", hint: mask(look.matric_number), byServer: true };
    // "none": the face server says it's a different person → not a clash
  }
  if (mine) return { kind: "on_list", key: mine.r.utme_reg_no || mine.r.matric_number, name: mine.r.full_name || "", hint: mask(mine.r.utme_reg_no || mine.r.matric_number) };
  return { kind: "none" };
}

const Face = {
  descriptor: z.array(z.number().finite()).length(128),
  photo: z.string().max(200000).regex(/^data:image\/(jpeg|png|webp);base64,/),
  /** The scan's full frame, for the face server's look (optional) */
  serverPhoto: z.string().max(1_500_000).regex(/^data:image\/(jpeg|png|webp);base64,/).optional(),
};

export type RegisterClashResult =
  | { ok: true }
  | { ok: false; reason: "face_exists"; hint: string; byServer?: boolean }
  | { ok: false; reason: "on_list"; hint: string; name: string }
  | { ok: false; reason: "matric_taken" | "device_taken" | "closed" | "not_configured" | "error" };

/** Registration was refused for "face exists": check again, and register if it wasn't a real clash. */
export const registerAfterFaceClash = createServerFn({ method: "POST" })
  .validator((d: unknown) => z.object({
    fullName: z.string().trim().min(2).max(120),
    matricNumber: z.string().trim().min(5).max(40).regex(/^[A-Za-z0-9/.-]+$/),
    department: z.string().max(120), level: z.string().max(10), phone: z.string().max(30),
    gender: z.enum(["male", "female", "other"]),
    deviceId: z.string().trim().min(1).max(80),
    ...Face,
  }).parse(d))
  .handler(async ({ data }): Promise<RegisterClashResult> => {
    let admin;
    try { admin = adminClient(); } catch { return { ok: false, reason: "not_configured" }; }
    const { data: set } = await admin.from("admin_settings").select("data").eq("id", "default").maybeSingle();
    if ((set?.data as { registrationEnabled?: boolean } | null)?.registrationEnabled === false) return { ok: false, reason: "closed" };
    const matric = data.matricNumber.toUpperCase();
    const { data: taken, error: e1 } = await admin.from("students").select("matric_number").or(`matric_number.eq.${matric},utme_reg_no.eq.${matric}`).limit(1);
    if (e1) return { ok: false, reason: "error" };
    if (taken?.length) return { ok: false, reason: "matric_taken" };
    const { data: dev, error: e2 } = await admin.from("students").select("matric_number").eq("device_id", data.deviceId).limit(1);
    if (e2) return { ok: false, reason: "error" };
    if (dev?.length) return { ok: false, reason: "device_taken" };
    const clash = await findClash(admin, data.descriptor, data.fullName, undefined, data.serverPhoto);
    if (clash === "error") return { ok: false, reason: "error" };
    if (clash.kind === "live") return { ok: false, reason: "face_exists", hint: clash.hint, byServer: clash.byServer };
    if (clash.kind === "on_list") return { ok: false, reason: "on_list", hint: clash.hint, name: clash.name };
    const { error } = await admin.from("students").insert({
      matric_number: matric, full_name: data.fullName, department: data.department, level: data.level,
      phone: data.phone, gender: data.gender, device_id: data.deviceId, descriptor: data.descriptor, photo: data.photo,
      face_source: "registered",
    });
    return error ? { ok: false, reason: /duplicate|unique/i.test(error.message) ? "matric_taken" : "error" } : { ok: true };
  });

/** Adding a face on the list was refused for "face exists": check again, and save if it wasn't a real clash. */
export const addFaceAfterClash = createServerFn({ method: "POST" })
  .validator((d: unknown) => z.object({ id: z.string().trim().min(5).max(40), device: z.string().trim().min(1).max(80), ...Face }).parse(d))
  .handler(async ({ data }): Promise<{ ok: true; matricNumber: string; fullName: string } | { ok: false; reason: "face_exists" | "not_found" | "has_face" | "wrong_phone" | "not_configured" | "error" }> => {
    let admin;
    try { admin = adminClient(); } catch { return { ok: false, reason: "not_configured" }; }
    const key = data.id.toUpperCase().replace(/\s+/g, "");
    if (!/^[A-Z0-9/.-]+$/.test(key)) return { ok: false, reason: "not_found" };
    const { data: rows, error } = await admin.from("students").select("matric_number, full_name, descriptor, device_id")
      .or(`matric_number.eq.${key},utme_reg_no.eq.${key}`).limit(1);
    if (error) return { ok: false, reason: "error" };
    const st = rows?.[0];
    if (!st) return { ok: false, reason: "not_found" };
    if (Array.isArray(st.descriptor) && st.descriptor.length === 128) return { ok: false, reason: "has_face" };
    if (st.device_id && st.device_id !== data.device) return { ok: false, reason: "wrong_phone" };
    const clash = await findClash(admin, data.descriptor, st.full_name || "", st.matric_number, data.serverPhoto);
    if (clash === "error") return { ok: false, reason: "error" };
    if (clash.kind === "live") return { ok: false, reason: "face_exists" };
    const { error: e2 } = await admin.from("students").update({
      descriptor: data.descriptor, photo: data.photo, device_id: data.device, face_source: "student", status: "active", updated_at: new Date().toISOString(),
    }).eq("matric_number", st.matric_number);
    return e2 ? { ok: false, reason: "error" } : { ok: true, matricNumber: st.matric_number, fullName: st.full_name || "" };
  });
