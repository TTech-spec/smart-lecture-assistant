/**
 * "Check my profile": a student on the lecturer's uploaded list sets their
 * gender. Done on the server with the service role key (no SQL to run).
 * It only fills a gender that's missing; a gender already on file can't be
 * changed from here.
 */
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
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

/**
 * Where the student's saved face came from: "none" (no face yet), "import"
 * (read from a photo the lecturer uploaded, so it must be verified with a live
 * scan) or "verified" (the student scanned it themselves).
 */
export const getMyFaceStatus = createServerFn({ method: "POST" })
  .validator((d: unknown) => z.object({ id: z.string().trim().min(5).max(40) }).parse(d))
  .handler(async ({ data }): Promise<{ ok: true; face: "none" | "import" | "verified" } | { ok: false; reason: "not_found" | "not_configured" | "error" }> => {
    let admin;
    try { admin = adminClient(); } catch { return { ok: false, reason: "not_configured" }; }
    const key = data.id.toUpperCase().replace(/\s+/g, "");
    if (!/^[A-Z0-9/.-]+$/.test(key)) return { ok: false, reason: "not_found" };
    const { data: rows, error } = await admin.from("students").select("descriptor, face_source")
      .or(`matric_number.eq.${key},utme_reg_no.eq.${key}`).limit(1);
    if (error) return { ok: false, reason: "error" };
    const st = rows?.[0];
    if (!st) return { ok: false, reason: "not_found" };
    const has = Array.isArray(st.descriptor) && st.descriptor.length === 128;
    return { ok: true, face: !has ? "none" : st.face_source === "import" ? "import" : "verified" };
  });

const MATCH = 0.45; // same threshold as add_my_face / register_student
function dist(a: number[], b: number[]) { let s = 0; for (let i = 0; i < 128; i++) { const d = a[i] - b[i]; s += d * d; } return Math.sqrt(s); }

/**
 * Replace a face read from an uploaded photo with the student's own live
 * scan. Same rules as adding a face: their phone, and a face that isn't
 * already saved for someone else.
 */
export const reverifyMyFace = createServerFn({ method: "POST" })
  .validator((d: unknown) => z.object({
    id: z.string().trim().min(5).max(40),
    device: z.string().trim().min(1).max(80),
    descriptor: z.array(z.number().finite()).length(128),
    photo: z.string().max(200000).regex(/^data:image\/(jpeg|png|webp);base64,/),
  }).parse(d))
  .handler(async ({ data }): Promise<{ ok: true; fullName: string; matricNumber: string } | { ok: false; reason: "not_found" | "verified" | "wrong_phone" | "face_exists" | "not_configured" | "error" }> => {
    let admin;
    try { admin = adminClient(); } catch { return { ok: false, reason: "not_configured" }; }
    const key = data.id.toUpperCase().replace(/\s+/g, "");
    if (!/^[A-Z0-9/.-]+$/.test(key)) return { ok: false, reason: "not_found" };
    const { data: rows, error } = await admin.from("students").select("matric_number, full_name, descriptor, face_source, device_id")
      .or(`matric_number.eq.${key},utme_reg_no.eq.${key}`).limit(1);
    if (error) return { ok: false, reason: "error" };
    const st = rows?.[0];
    if (!st) return { ok: false, reason: "not_found" };
    const has = Array.isArray(st.descriptor) && st.descriptor.length === 128;
    if (has && st.face_source !== "import") return { ok: false, reason: "verified" };
    if (st.device_id && st.device_id !== data.device) return { ok: false, reason: "wrong_phone" };
    // Is this face already saved for another student? (only id + face, a page at a time)
    for (let from = 0; ; from += 1000) {
      const { data: page, error: e } = await admin.from("students").select("matric_number, descriptor")
        .neq("matric_number", st.matric_number).range(from, from + 999);
      if (e) return { ok: false, reason: "error" };
      for (const o of page || []) {
        if (Array.isArray(o.descriptor) && o.descriptor.length === 128 && dist(o.descriptor as number[], data.descriptor) < MATCH) return { ok: false, reason: "face_exists" };
      }
      if (!page || page.length < 1000) break;
    }
    const { error: e2 } = await admin.from("students").update({
      descriptor: data.descriptor, photo: data.photo, device_id: data.device,
      face_source: "student", status: "active", updated_at: new Date().toISOString(),
    }).eq("matric_number", st.matric_number);
    return e2 ? { ok: false, reason: "error" } : { ok: true, fullName: st.full_name || "", matricNumber: st.matric_number };
  });
