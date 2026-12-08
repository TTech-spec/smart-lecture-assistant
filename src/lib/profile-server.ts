/**
 * "Check my profile": a student on the lecturer's uploaded list sets their
 * gender. Done on the server with the service role key (no SQL to run).
 * It only fills a gender that's missing; a gender already on file can't be
 * changed from here.
 */
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { isLecturer } from "./lecturer-auth.server";
import { adminClient } from "./payments-adapters.server";

type Result = { ok: true } | { ok: false; reason: "not_found" | "already_set" | "not_configured" | "error" };

export const setMyGender = createServerFn({ method: "POST" })
  .validator((d: unknown) => z.object({
    id: z.string().trim().min(5).max(40),
    gender: z.enum(["male", "female"]),
  }).parse(d))
  .handler(async ({ data }): Promise<Result> => {
    let admin;
    try { admin = adminClient(); } catch { return { ok: false, reason: "not_configured" }; }
    const key = data.id.toUpperCase().replace(/\s+/g, "");
    if (!/^[A-Z0-9/.-]+$/.test(key)) return { ok: false, reason: "not_found" };
    const { data: rows, error } = await admin.from("students").select("matric_number, gender")
      .or(`matric_number.eq.${key},utme_reg_no.eq.${key}`).limit(1);
    if (error) return { ok: false, reason: "error" };
    const st = rows?.[0];
    if (!st) return { ok: false, reason: "not_found" };
    if (st.gender === "male" || st.gender === "female") return st.gender === data.gender ? { ok: true } : { ok: false, reason: "already_set" };
    const { error: e2 } = await admin.from("students").update({ gender: data.gender, updated_at: new Date().toISOString() })
      .eq("matric_number", st.matric_number);
    return e2 ? { ok: false, reason: "error" } : { ok: true };
  });

export const LEVELS = ["100", "200", "300", "400", "500", "600"] as const;

/** Same idea for the level: only fills a level that's missing. */
export const setMyLevel = createServerFn({ method: "POST" })
  .validator((d: unknown) => z.object({
    id: z.string().trim().min(5).max(40),
    level: z.enum(LEVELS),
  }).parse(d))
  .handler(async ({ data }): Promise<Result> => {
    let admin;
    try { admin = adminClient(); } catch { return { ok: false, reason: "not_configured" }; }
    const key = data.id.toUpperCase().replace(/\s+/g, "");
    if (!/^[A-Z0-9/.-]+$/.test(key)) return { ok: false, reason: "not_found" };
    const { data: rows, error } = await admin.from("students").select("matric_number, level")
      .or(`matric_number.eq.${key},utme_reg_no.eq.${key}`).limit(1);
    if (error) return { ok: false, reason: "error" };
    const st = rows?.[0];
    if (!st) return { ok: false, reason: "not_found" };
    const has = /\d{3}/.test(String(st.level ?? ""));
    if (has) return String(st.level).includes(data.level) ? { ok: true } : { ok: false, reason: "already_set" };
    const { error: e2 } = await admin.from("students").update({ level: data.level, updated_at: new Date().toISOString() })
      .eq("matric_number", st.matric_number);
    return e2 ? { ok: false, reason: "error" } : { ok: true };
  });

type FaceState = "none" | "confirm" | "verified";
// A face the student scanned live themselves ("student") or already confirmed
// ("registered") is settled. Anything else on file (read from an uploaded
// photo, an older registration, or a scan that didn't match) must be
// confirmed with a live scan.
const settled = (source: unknown) => source === "student" || source === "registered";
const hasFace = (d: unknown) => Array.isArray(d) && d.length === 128;

/**
 * Does this student still need to confirm their face? "none" = no face on
 * file, "confirm" = there's a face that a live scan must be compared with,
 * "verified" = done.
 */
export const getMyFaceStatus = createServerFn({ method: "POST" })
  .validator((d: unknown) => z.object({ id: z.string().trim().min(5).max(40) }).parse(d))
  .handler(async ({ data }): Promise<{ ok: true; face: FaceState; fromUpload: boolean } | { ok: false; reason: "not_found" | "not_configured" | "error" }> => {
    let admin;
    try { admin = adminClient(); } catch { return { ok: false, reason: "not_configured" }; }
    const key = data.id.toUpperCase().replace(/\s+/g, "");
    if (!/^[A-Z0-9/.-]+$/.test(key)) return { ok: false, reason: "not_found" };
    const { data: rows, error } = await admin.from("students").select("descriptor, face_source, source")
      .or(`matric_number.eq.${key},utme_reg_no.eq.${key}`).limit(1);
    if (error) return { ok: false, reason: "error" };
    const st = rows?.[0];
    if (!st) return { ok: false, reason: "not_found" };
    return { ok: true, face: !hasFace(st.descriptor) ? "none" : settled(st.face_source) ? "verified" : "confirm", fromUpload: st.face_source === "import" || st.source === "imported" };
  });

const MATCH = 0.55; // same as FACE_MATCH_THRESHOLD used at check-in
function dist(a: number[], b: number[]) { let s = 0; for (let i = 0; i < 128; i++) { const d = a[i] - b[i]; s += d * d; } return Math.sqrt(s); }

/**
 * Compare a live scan with the face on file. If they match, the student is
 * confirmed (a face read from an uploaded photo is replaced by the clearer
 * live one). If they don't, nothing is replaced: the record is marked so the
 * lecturer can see it, and the student is asked to scan again.
 */
export const confirmMyFace = createServerFn({ method: "POST" })
  .validator((d: unknown) => z.object({
    id: z.string().trim().min(5).max(40),
    device: z.string().trim().min(1).max(80),
    descriptor: z.array(z.number().finite()).length(128),
    photo: z.string().max(200000).regex(/^data:image\/(jpeg|png|webp);base64,/),
  }).parse(d))
  .handler(async ({ data }): Promise<{ ok: true; fullName: string; matricNumber: string } | { ok: false; reason: "not_found" | "no_face" | "no_match" | "not_configured" | "error" }> => {
    let admin;
    try { admin = adminClient(); } catch { return { ok: false, reason: "not_configured" }; }
    const key = data.id.toUpperCase().replace(/\s+/g, "");
    if (!/^[A-Z0-9/.-]+$/.test(key)) return { ok: false, reason: "not_found" };
    const { data: rows, error } = await admin.from("students").select("matric_number, full_name, descriptor, face_source, device_id, source")
      .or(`matric_number.eq.${key},utme_reg_no.eq.${key}`).limit(1);
    if (error) return { ok: false, reason: "error" };
    const st = rows?.[0];
    if (!st) return { ok: false, reason: "not_found" };
    if (!hasFace(st.descriptor)) return { ok: false, reason: "no_face" };
    const done = { ok: true as const, fullName: st.full_name || "", matricNumber: st.matric_number };
    if (settled(st.face_source)) return done;
    const now = new Date().toISOString();
    if (dist(st.descriptor as number[], data.descriptor) > MATCH) {
      if (st.face_source !== "mismatch") await admin.from("students").update({ face_source: "mismatch", updated_at: now }).eq("matric_number", st.matric_number);
      return { ok: false, reason: "no_match" };
    }
    // Same person. A face from an uploaded photo is swapped for the live scan;
    // a registered student's own face stays as it is.
    const fromUpload = st.face_source === "import" || st.source === "imported";
    const { error: e2 } = await admin.from("students").update(fromUpload
      ? { descriptor: data.descriptor, photo: data.photo, device_id: st.device_id || data.device, face_source: "student", status: "active", updated_at: now }
      : { face_source: "registered", updated_at: now }).eq("matric_number", st.matric_number);
    return e2 ? { ok: false, reason: "error" } : done;
  });


/**
 * Lecturer: correct a student's details. The matric and UTME numbers are not
 * changed here: check-ins, the face and the profile picture all hang on them.
 */
export const editStudentDetails = createServerFn({ method: "POST" })
  .validator((d: unknown) => z.object({
    accessToken: z.string().min(20).max(4000),
    matric: z.string().trim().min(1).max(40),
    fullName: z.string().trim().min(3).max(120),
    department: z.string().trim().max(120),
    level: z.enum(LEVELS).or(z.literal("")),
    gender: z.enum(["male", "female", ""]),
    phone: z.string().trim().max(30),
    hostel: z.string().trim().max(200),
    nextOfKin: z.string().trim().max(120),
    nextOfKinPhone: z.string().trim().max(30),
  }).parse(d))
  .handler(async ({ data }): Promise<{ ok: true } | { ok: false; reason: "not_lecturer" | "not_found" | "not_configured" | "error" }> => {
    if (!(await isLecturer(data.accessToken))) return { ok: false, reason: "not_lecturer" };
    let admin;
    try { admin = adminClient(); } catch { return { ok: false, reason: "not_configured" }; }
    const one = (v: string) => v.replace(/\s+/g, " ").trim();
    const change: Record<string, string> = {
      full_name: one(data.fullName), department: one(data.department), phone: one(data.phone), whatsapp: one(data.phone),
      hostel: one(data.hostel), next_of_kin: one(data.nextOfKin), next_of_kin_phone: one(data.nextOfKinPhone),
      updated_at: new Date().toISOString(),
    };
    // Level and gender are only written when chosen, so an empty box never wipes what is on file
    if (data.level) change.level = data.level;
    if (data.gender) change.gender = data.gender;
    const { data: rows, error } = await admin.from("students").update(change).eq("matric_number", data.matric).select("matric_number");
    if (error) return { ok: false, reason: "error" };
    return rows?.length ? { ok: true } : { ok: false, reason: "not_found" };
  });
