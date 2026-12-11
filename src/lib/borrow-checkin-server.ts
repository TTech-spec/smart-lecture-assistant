/**
 * Check in on a friend's phone (for a student whose own phone is broken).
 *
 * The database allows one check-in per phone, per course, per day: that stops
 * one student checking in absent friends. A borrowed check-in goes round that
 * rule only here, on the server, and only when:
 *   - the phone's owner already checked in to this class on this phone,
 *   - this phone has checked in fewer than MAX_BORROW friends for this class,
 *   - the friend's live photo matches their saved face on BOTH readers
 *     (the phone reader and our face server). No "submit anyway".
 * Everything else (link open, room code, location, duplicates) is checked by
 * the normal check-in function in the database, exactly as for any student.
 * The record is marked "borrowed_phone", with whose phone it was, for review.
 */
import { createServerFn } from "@tanstack/react-start";
import { createClient } from "@supabase/supabase-js";
import { z } from "zod";
import { adminClient } from "./payments-adapters.server";
import { callFace } from "./face-call.server";
import { findKey, Image, isEmb, SFACE_MATCH } from "./face-server";

/** How many friends one phone can check in, per class. */
export const MAX_BORROW = 2;
const PHONE_MATCH = 0.55;
type Verify = { ok: true; best: number | null } | { ok: false; code: string };
type Admin = ReturnType<typeof adminClient>;

export type BorrowFail =
  | "owner_not_in" | "limit" | "no_face" | "no_server_face" | "no_match" | "face_server"
  | "busy" | "not_found" | "not_configured" | "error";
export type BorrowResult =
  | { ok: true; id: string; distance: number; classCode: string | null; dayKey: string; submittedAt: string }
  | { ok: false; reason: BorrowFail }
  /** The database refused it: same codes as a normal check-in (out_of_range, closed, duplicate_matric…) */
  | { ok: false; reason: "refused"; raw: string };

/** The database's check-in function is meant for the public (student) key: call it with that, as the phone would. */
function publicClient() {
  const env = (...names: string[]) => { for (const n of names) { const v = process.env[n]; if (v && v.trim()) return v.trim().replace(/^["']|["']$/g, ""); } return ""; };
  const url = env("SUPABASE_URL", "VITE_SUPABASE_URL", "NEXT_PUBLIC_SUPABASE_URL");
  const anon = env("SUPABASE_ANON_KEY", "VITE_SUPABASE_ANON_KEY", "NEXT_PUBLIC_SUPABASE_ANON_KEY", "NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", "VITE_SUPABASE_PUBLISHABLE_KEY");
  if (!url || !anon) return null;
  return createClient(url, anon, { auth: { persistSession: false, autoRefreshToken: false } });
}

// Tries per phone in the last hour (per server copy)
const recent = new Map<string, number[]>();
function tooMany(device: string): boolean {
  const now = Date.now();
  const list = (recent.get(device) ?? []).filter((t) => now - t < 60 * 60 * 1000);
  if (list.length >= 12) return true;
  list.push(now); recent.set(device, list);
  return false;
}
function dist(a: number[], b: number[]) { let s = 0; for (let i = 0; i < 128; i++) { const d = a[i] - b[i]; s += d * d; } return Math.sqrt(s); }

const Input = z.object({
  id: z.string().uuid(),
  token: z.string().min(4).max(200),
  deviceId: z.string(),
  fullName: z.string().max(200),
  matricNumber: z.string().trim().min(4).max(40),
  department: z.string().max(200),
  phone: z.string().max(40),
  level: z.string().max(20),
  gender: z.string().max(20),
  topic: z.string().max(300),
  sessionId: z.string().max(100),
  roomCode: z.string().max(10),
  roomPass: z.string().max(80).nullable().optional(),
  lat: z.number().finite().nullable(),
  lng: z.number().finite().nullable(),
  accuracy: z.number().finite().nullable(),
  faceDistance: z.number().finite().nullable(),
  faceDescriptor: z.array(z.number().finite()).length(128),
  gps: z.object({ n: z.number(), coordDistinct: z.number(), accDistinct: z.number(), spreadM: z.number() }).optional(),
  customFields: z.record(z.string(), z.string().max(400_000)),
});

export const borrowCheckIn = createServerFn({ method: "POST" })
  .validator((d: unknown) => z.object({
    input: Input,
    /** This phone (the owner's): the one that already checked in */
    owner: z.string().trim().regex(/^[A-Za-z0-9-]{8,80}$/),
    /** The friend's live photo, full frame, for the face server */
    image: Image,
  }).parse(d))
  .handler(async ({ data }): Promise<BorrowResult> => {
    const { input, owner } = data;
    if (tooMany(owner)) return { ok: false, reason: "busy" };
    let d: Admin;
    try { d = adminClient(); } catch { return { ok: false, reason: "not_configured" }; }

    // The class, and the owner's own check-in to it on this phone
    const { data: link, error: le } = await d.from("attendance_links").select("id").eq("token", input.token).maybeSingle();
    if (le) return { ok: false, reason: "error" };
    if (!link) return { ok: false, reason: "not_found" };
    const linkId = String(link.id);
    const { data: mine, error: me } = await d.from("attendance_records").select("id, matric_number, full_name")
      .eq("link_id", linkId).eq("device_id", owner).limit(1);
    if (me) return { ok: false, reason: "error" };
    const ownerRec = mine?.[0] as { id: string; matric_number: string; full_name: string } | undefined;
    if (!ownerRec) return { ok: false, reason: "owner_not_in" };
    const { count, error: ce } = await d.from("attendance_records").select("id", { count: "exact", head: true })
      .eq("link_id", linkId).like("device_id", `${owner}~%`);
    if (ce) return { ok: false, reason: "error" };
    if ((count ?? 0) >= MAX_BORROW) return { ok: false, reason: "limit" };

    // The friend: their saved face must match this live photo on both readers
    const key = findKey(input.matricNumber);
    if (!/^[A-Z0-9/.-]+$/.test(key)) return { ok: false, reason: "not_found" };
    const { data: rows, error: se } = await d.from("students").select("matric_number, device_id, descriptor, face_embedding_sface")
      .or(`matric_number.eq.${key},utme_reg_no.eq.${key}`).limit(1);
    if (se) return { ok: false, reason: "error" };
    const st = rows?.[0] as { matric_number: string; device_id: string | null; descriptor: unknown; face_embedding_sface: unknown } | undefined;
    if (!st) return { ok: false, reason: "not_found" };
    if (st.matric_number.toUpperCase() === ownerRec.matric_number.toUpperCase()) return { ok: false, reason: "owner_not_in" };
    if (!isEmb(st.descriptor)) return { ok: false, reason: "no_face" };
    if (!isEmb(st.face_embedding_sface)) return { ok: false, reason: "no_server_face" };
    if (dist(input.faceDescriptor, st.descriptor) > PHONE_MATCH) return { ok: false, reason: "no_match" };
    const v = await callFace<Verify>("/verify", { image: data.image, embeddings: [st.face_embedding_sface] });
    if (!v.ok) return { ok: false, reason: v.code === "UNAVAILABLE" ? "face_server" : "no_match" };
    if ((v.best ?? 0) < SFACE_MATCH) return { ok: false, reason: "no_match" };

    // Its own "phone" for the database's one-check-in-per-phone rule: this phone + the friend's number
    const device = `${owner}~${st.matric_number.replace(/[^A-Z0-9]/gi, "").toUpperCase()}`.slice(0, 120);
    // A room pass belongs to the phone that claimed it: copy the owner's for the friend
    let roomPass: string | null = null;
    if (input.roomPass) {
      const { data: pass } = await d.from("room_passes").select("expires_at").eq("id", input.roomPass)
        .eq("link_id", linkId).eq("device_id", owner).gt("expires_at", new Date().toISOString()).maybeSingle();
      if (pass) {
        const { data: copy } = await d.from("room_passes").insert({ link_id: linkId, device_id: device, expires_at: pass.expires_at }).select("id").single();
        roomPass = copy ? String(copy.id) : null;
      }
    }

    const pub = publicClient();
    if (!pub) return { ok: false, reason: "not_configured" };
    const { data: res, error: re } = await pub.rpc("submit_attendance", { p: { ...input, deviceId: device, roomPass } });
    const raw = re ? re.message : res && typeof res === "object" && "error" in res && (res as { error?: string }).error ? String((res as { error: string }).error) : null;
    if (raw) return { ok: false, reason: "refused", raw };
    const r = res as { id: string; distance: number; classCode: string | null; dayKey: string; submittedAt: string; flags?: string };

    // An imported student's first check-in ties the record to the phone used: undo that, it isn't their phone
    if (!st.device_id) await d.from("students").update({ device_id: st.device_id ?? "" }).eq("matric_number", st.matric_number).then(() => null, () => null);
    // Mark it for the lecturer
    const { data: rec } = await d.from("attendance_records").select("custom_fields").eq("id", r.id).maybeSingle();
    const cf = ((rec?.custom_fields ?? {}) as Record<string, unknown>);
    const flags = [String(cf.flags ?? ""), "borrowed_phone"].filter(Boolean).join(",");
    await d.from("attendance_records").update({
      custom_fields: { ...cf, flags, borrowedFrom: ownerRec.matric_number, borrowedFromName: ownerRec.full_name, borrowedServerFace: Math.round((v.best ?? 0) * 1000) / 1000 },
    }).eq("id", r.id).then(() => null, () => null);
    return { ok: true, id: r.id, distance: r.distance, classCode: r.classCode ?? null, dayKey: r.dayKey, submittedAt: r.submittedAt };
  });
