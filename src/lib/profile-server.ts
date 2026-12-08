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
import { callFace } from "./face-call.server";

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
// Face server (SFace) cosine similarity: the same person sits well above this, different people well below.
const SERVER_SAME = 0.4;
type Embed = { ok: true; embedding: number[] } | { ok: false; code: string };
const isEmb = (v: unknown): v is number[] => Array.isArray(v) && v.length === 128;
function cosine(a: number[], b: number[]) { let d = 0, x = 0, y = 0; for (let i = 0; i < 128; i++) { d += a[i] * b[i]; x += a[i] * a[i]; y += b[i] * b[i]; } return x && y ? d / Math.sqrt(x * y) : 0; }
/** True only when the face server positively says the live scan is the student on file. Asleep or unsure = false. */
async function serverSaysSame(admin: ReturnType<typeof adminClient>, matric: string, live: string): Promise<boolean> {
  try {
    const mine = await callFace<Embed>("/embed", { image: live });
    if (!mine.ok) return false;
    let { data: row } = await admin.from("students").select("photo, face_embedding_sface").eq("matric_number", matric).maybeSingle();
    if (!row) ({ data: row } = await admin.from("students").select("photo").eq("matric_number", matric).maybeSingle() as never); // older database without the server-face column
    const r = (row || {}) as { photo?: unknown; face_embedding_sface?: unknown };
    if (isEmb(r.face_embedding_sface) && cosine(mine.embedding, r.face_embedding_sface) >= SERVER_SAME) return true;
    if (typeof r.photo === "string" && r.photo.startsWith("data:image/")) {
      const theirs = await callFace<Embed>("/embed", { image: r.photo, relaxed: true }); // a saved photo is a small crop
      if (theirs.ok && cosine(mine.embedding, theirs.embedding) >= SERVER_SAME) return true;
    }
    return false;
  } catch { return false; }
}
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
    serverPhoto: z.string().max(1_500_000).regex(/^data:image\/(jpeg|png|webp);base64,/).optional(),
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
    // The phone's reader is the weaker one (old uploaded photos trip it up), so
    // before saying "no match" the face server gets the final say.
    if (dist(st.descriptor as number[], data.descriptor) > MATCH && !(await serverSaysSame(admin, st.matric_number, data.serverPhoto || data.photo))) {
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


/**
 * Lecturer: correct a student's UTME (JAMB) reg number. A student who has no
 * matric number yet is filed under their UTME number, so for them every
 * check-in, test result and picture moves to the new number too.
 * Safe to run again with the same numbers if it was interrupted.
 */
export const changeStudentUtme = createServerFn({ method: "POST" })
  .validator((d: unknown) => z.object({
    accessToken: z.string().min(20).max(4000),
    matric: z.string().trim().min(1).max(40),
    utme: z.string().trim().min(5).max(40),
  }).parse(d))
  .handler(async ({ data }): Promise<{ ok: true; missed: string[] } | { ok: false; reason: "not_lecturer" | "not_found" | "not_configured" | "invalid" | "taken" | "same" | "error" }> => {
    if (!(await isLecturer(data.accessToken))) return { ok: false, reason: "not_lecturer" };
    let admin;
    try { admin = adminClient(); } catch { return { ok: false, reason: "not_configured" }; }
    const tidy = (v: string) => v.toUpperCase().replace(/\s+/g, "");
    const key = data.matric, next = tidy(data.utme);
    if (!/^[A-Z0-9/.-]{5,40}$/.test(next)) return { ok: false, reason: "invalid" };

    /** Everything else filed under the old number. Returns the parts that could not be moved. */
    const moveRest = async (from: string, to: string, keyMoved: boolean): Promise<string[]> => {
      const missed: string[] = [];
      if (keyMoved) {
        const must: [string, string, string][] = [["attendance_records", "matric_number", "check-ins"], ["test_submissions", "matric_number", "test results"]];
        const maybe: [string, string][] = [["material_purchases", "matric_number"], ["session_blocks", "matric"]];
        for (const [table, col, name] of must) {
          const { error } = await admin.from(table).update({ [col]: to }).ilike(col, from);
          if (error && !/does not exist|schema cache|could not find/i.test(error.message)) missed.push(name);
        }
        for (const [table, col] of maybe) await admin.from(table).update({ [col]: to }).ilike(col, from).then(() => null, () => null);
      }
      // Pictures and "retake" requests are filed under the UTME number
      const k = (s: string) => s.replace(/[^A-Z0-9.-]/g, "_");
      const pics = admin.storage.from("profile-photos");
      for (const f of ["photos", "meta", "flags"]) await pics.move(`${f}/${k(from)}.${f === "photos" ? "jpg" : "json"}`, `${f}/${k(to)}.${f === "photos" ? "jpg" : "json"}`).then(() => null, () => null);
      const mk = (s: string) => s.replace(/[^A-Z0-9]/g, "_");
      await admin.storage.from("push-data").move(`matric/${mk(from)}.json`, `matric/${mk(to)}.json`).then(() => null, () => null);
      return missed;
    };

    const { data: rows, error } = await admin.from("students").select("matric_number, utme_reg_no").eq("matric_number", key).limit(1);
    if (error) return { ok: false, reason: "error" };
    const st = rows?.[0] as { matric_number: string; utme_reg_no: string | null } | undefined;
    if (!st) {
      // Interrupted last time after the student moved? Finish moving the rest.
      const { data: moved } = await admin.from("students").select("matric_number").eq("matric_number", next).eq("utme_reg_no", next).limit(1);
      if (moved?.length && /^[A-Z0-9/.-]{1,40}$/.test(tidy(key)) && tidy(key) !== next) return { ok: true, missed: await moveRest(tidy(key), next, true) };
      return { ok: false, reason: "not_found" };
    }
    const old = st.utme_reg_no ? tidy(st.utme_reg_no) : "";
    if (old === next) return { ok: false, reason: "same" };
    const onUtme = !!old && tidy(st.matric_number) === old; // no matric number yet: filed under the UTME number
    // A student who registered with their JAMB number as a matric number: file it as a JAMB number
    // ("no matric number yet"), so the real matric can be added the normal way. Nothing has to move.
    const fixWrongMatric = !old && tidy(st.matric_number) === next;
    if (!onUtme && !fixWrongMatric && tidy(st.matric_number) === next) return { ok: false, reason: "invalid" };
    for (const col of ["matric_number", "utme_reg_no"]) {
      const { data: clash, error: e } = await admin.from("students").select("matric_number").eq(col, next).neq("matric_number", st.matric_number).limit(1);
      if (e) return { ok: false, reason: "error" };
      if (clash?.length) return { ok: false, reason: "taken" };
    }
    const change = onUtme ? { matric_number: next, utme_reg_no: next } : { utme_reg_no: next };
    const { data: done, error: e2 } = await admin.from("students").update({ ...change, updated_at: new Date().toISOString() }).eq("matric_number", st.matric_number).select("matric_number");
    if (e2) return { ok: false, reason: /duplicate|unique/i.test(e2.message) ? "taken" : "error" };
    if (!done?.length) return { ok: false, reason: "not_found" };
    return { ok: true, missed: old ? await moveRest(old, next, onUtme) : [] };
  });


/**
 * Lecturer: every listed student whose "matric number" is really a JAMB number
 * (typed at registration) gets it filed as their JAMB number, so they show as
 * "no matric number yet". Nothing moves; check-ins stay under the same number.
 */
export const fileJambNumbers = createServerFn({ method: "POST" })
  .validator((d: unknown) => z.object({
    accessToken: z.string().min(20).max(4000),
    matrics: z.array(z.string().trim().min(5).max(40)).min(1).max(100),
  }).parse(d))
  .handler(async ({ data }): Promise<{ ok: true; fixed: number } | { ok: false; reason: "not_lecturer" | "not_configured" | "error" }> => {
    if (!(await isLecturer(data.accessToken))) return { ok: false, reason: "not_lecturer" };
    let admin;
    try { admin = adminClient(); } catch { return { ok: false, reason: "not_configured" }; }
    const list = [...new Set(data.matrics)].filter((m) => /^\d{10,12}[A-Z]{2}$/.test(m.toUpperCase().replace(/\s+/g, "")));
    if (!list.length) return { ok: true, fixed: 0 };
    // Skip any number another student already has as their JAMB number (one lookup for the whole batch)
    const { data: clash, error: e0 } = await admin.from("students").select("matric_number, utme_reg_no").in("utme_reg_no", list);
    if (e0) return { ok: false, reason: "error" };
    const taken = new Set((clash || []).filter((r) => r.matric_number !== r.utme_reg_no).map((r) => r.utme_reg_no as string));
    const todo = list.filter((m) => !taken.has(m));
    let fixed = 0, failed = false;
    const now = new Date().toISOString();
    // Ten at a time, only where no JAMB number is on file yet
    for (let i = 0; i < todo.length; i += 10) {
      const out = await Promise.all(todo.slice(i, i + 10).map((m) => admin.from("students").update({ utme_reg_no: m, updated_at: now })
        .eq("matric_number", m).is("utme_reg_no", null).select("matric_number").then((r) => (r.error ? -1 : r.data?.length ?? 0), () => -1)));
      for (const n of out) { if (n < 0) failed = true; else fixed += n; }
    }
    if (failed && !fixed) return { ok: false, reason: "error" };
    return { ok: true, fixed };
  });


/**
 * Student, straight after registering with a JAMB number (no matric yet):
 * file it as their JAMB number so they show as "no matric number yet" and can
 * add the real matric later. Only from the phone they registered with, and only
 * when no JAMB number is on file. Nothing else changes.
 */
export const fileMyJamb = createServerFn({ method: "POST" })
  .validator((d: unknown) => z.object({ id: z.string().trim().min(5).max(40), device: z.string().trim().min(1).max(80) }).parse(d))
  .handler(async ({ data }): Promise<{ ok: boolean }> => {
    let admin;
    try { admin = adminClient(); } catch { return { ok: false }; }
    const m = data.id.toUpperCase().replace(/\s+/g, "");
    if (!/^\d{10,12}[A-Z]{2}$/.test(m)) return { ok: false };
    const { data: done, error } = await admin.from("students").update({ utme_reg_no: m, updated_at: new Date().toISOString() })
      .eq("matric_number", m).eq("device_id", data.device).is("utme_reg_no", null).select("matric_number");
    return { ok: !error && !!done?.length };
  });
