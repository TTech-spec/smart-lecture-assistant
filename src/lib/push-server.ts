/**
 * Phone notifications: the functions the app calls. The work is in
 * push-core.server.ts (no SQL, no extra library).
 *  - a student's phone saves where it can be reached (and gets a first
 *    "notifications are on" notice, which proves it works on that phone);
 *  - a lecturer sends a notice to every phone, a batch at a time, so a big
 *    class never runs past the server's time limit.
 */
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import type { SupabaseClient } from "@supabase/supabase-js";
import { adminClient } from "./payments-adapters.server";
import { isLecturer } from "./lecturer-auth.server";
import { PUSH_BUCKET, allowedEndpoint, deviceHash, ensurePushBucket, getVapidKeys, pushOne, pushSubject, pushToDevices, readNotices, saveNotice, viaInbox, type SavedNotice, type PushNote, type PushSub } from "./push-core.server";

const DeviceId = z.string().min(8).max(80);
const Origin = z.string().url().max(200);
const BATCH = 100;

function db(): SupabaseClient | null {
  try { return adminClient(); } catch { return null; }
}

// A phone can't save again and again (kept per server instance)
const recent = new Map<string, number[]>();
function tooMany(key: string, perHour: number): boolean {
  const now = Date.now();
  const list = (recent.get(key) ?? []).filter((t) => now - t < 60 * 60 * 1000);
  if (list.length >= perHour) return true;
  list.push(now); recent.set(key, list);
  if (recent.size > 5000) recent.clear();
  return false;
}

const matricKey = (m: string) => m.toUpperCase().replace(/[^A-Z0-9]/g, "_").slice(0, 40);

/** Students' phones need the public key to subscribe. */
export const getPushPublicKey = createServerFn({ method: "GET" }).handler(async (): Promise<{ ok: true; key: string } | { ok: false; why: string }> => {
  const sb = db();
  if (!sb) return { ok: false, why: "no server key" };
  // `why` is shown on the phone so a failed setup can be told apart and fixed (it holds no secret)
  try { return { ok: true, key: (await getVapidKeys(sb)).publicKey }; }
  catch (e) { return { ok: false, why: (e instanceof Error ? e.message : "failed").slice(0, 120) }; }
});

/** Student: this phone wants notices. `hello` sends a first notice to prove it works. */
export const savePushSub = createServerFn({ method: "POST" })
  .validator((d: unknown) => z.object({
    deviceId: DeviceId,
    endpoint: z.string().url().max(1000),
    p256dh: z.string().min(80).max(120),
    auth: z.string().min(16).max(60),
    matric: z.string().max(40).default(""),
    hello: z.boolean().default(false),
    origin: Origin.optional(),
  }).parse(d))
  .handler(async ({ data }): Promise<{ ok: true; hello: boolean } | { ok: false; reason: "not_configured" | "bad_phone" | "too_many" | "error" }> => {
    const sb = db();
    if (!sb) return { ok: false, reason: "not_configured" };
    if (!allowedEndpoint(data.endpoint)) return { ok: false, reason: "bad_phone" };
    if (tooMany(`sub:${data.deviceId}`, 20)) return { ok: false, reason: "too_many" };
    try {
      await ensurePushBucket(sb);
      const sub: PushSub = { endpoint: data.endpoint, p256dh: data.p256dh, auth: data.auth, matric: data.matric.toUpperCase().replace(/[^A-Z0-9/_-]/g, "").slice(0, 40), at: new Date().toISOString() };
      const { error } = await sb.storage.from(PUSH_BUCKET).upload(`subs/${await deviceHash(data.deviceId)}.json`, JSON.stringify(sub), { contentType: "application/json", upsert: true, cacheControl: "0" });
      if (error) return { ok: false, reason: "error" };
      // So a reminder for one student can find their phone by their number too
      if (sub.matric) await sb.storage.from(PUSH_BUCKET).upload(`matric/${matricKey(sub.matric)}.json`, JSON.stringify({ h: await deviceHash(data.deviceId) }), { contentType: "application/json", upsert: true, cacheControl: "0" });
      let hello = false;
      if (data.hello) {
        const r = await pushOne(await getVapidKeys(sb), sub, { title: "Notifications are on", body: "You'll get notices from your lecturer on this phone.", url: "/", tag: "hello" }, pushSubject(data.origin));
        hello = r === "sent";
      }
      return { ok: true, hello };
    } catch { return { ok: false, reason: "error" }; }
  });

/** Student: this phone no longer wants notices. */
export const removePushSub = createServerFn({ method: "POST" })
  .validator((d: unknown) => z.object({ deviceId: DeviceId }).parse(d))
  .handler(async ({ data }): Promise<{ ok: boolean }> => {
    const sb = db();
    if (!sb) return { ok: false };
    const { error } = await sb.storage.from(PUSH_BUCKET).remove([`subs/${await deviceHash(data.deviceId)}.json`]);
    return { ok: !error };
  });

type LecturerFail = { ok: false; message: string };
const NOT_SET = "Notifications need SUPABASE_SERVICE_ROLE_KEY on the server. Add it in Vercel, then redeploy.";

async function subNames(sb: SupabaseClient, offset: number, limit: number): Promise<string[]> {
  const { data, error } = await sb.storage.from(PUSH_BUCKET).list("subs", { limit, offset, sortBy: { column: "name", order: "asc" } });
  if (error) throw new Error(error.message);
  return (data ?? []).map((f) => f.name).filter((n) => /^[0-9a-f]{32}\.json$/.test(n));
}

/** Lecturer: how many phones have notifications on. */
export const countPushSubs = createServerFn({ method: "POST" })
  .validator((d: unknown) => z.object({ accessToken: z.string().min(10) }).parse(d))
  .handler(async ({ data }): Promise<{ ok: true; phones: number } | LecturerFail> => {
    const sb = db();
    if (!sb) return { ok: false, message: NOT_SET };
    if (!(await isLecturer(data.accessToken))) return { ok: false, message: "Sign in as a lecturer to send notices." };
    try {
      await ensurePushBucket(sb);
      let phones = 0;
      for (let from = 0; from < 20_000; from += 1000) {
        const names = await subNames(sb, from, 1000);
        phones += names.length;
        if (names.length < 1000) break;
      }
      return { ok: true, phones };
    } catch { return { ok: false, message: "Couldn't count the phones. Try again." }; }
  });

/**
 * Lecturer: send a notice to the next batch of phones. The page calls this
 * again with `next` until it comes back null.
 */
export const sendNotice = createServerFn({ method: "POST" })
  .validator((d: unknown) => z.object({
    accessToken: z.string().min(10),
    title: z.string().min(2).max(80),
    body: z.string().max(200).default(""),
    url: z.string().max(200).default("/"),
    origin: Origin,
    offset: z.number().int().min(0).max(100_000).default(0),
    tag: z.string().max(40).default("notice"),
  }).parse(d))
  .handler(async ({ data }): Promise<{ ok: true; sent: number; failed: number; removed: number; next: number | null } | LecturerFail> => {
    const sb = db();
    if (!sb) return { ok: false, message: NOT_SET };
    if (!(await isLecturer(data.accessToken))) return { ok: false, message: "Sign in as a lecturer to send notices." };
    try {
      await ensurePushBucket(sb);
      const names = await subNames(sb, data.offset, BATCH);
      const keys = await getVapidKeys(sb);
      const subject = pushSubject(data.origin);
      const target = data.url.startsWith("/") && !data.url.startsWith("//") ? data.url : "/";
      // One id for the whole send (it comes in batches), so every phone opens the same saved notice
      const id = `${data.tag.match(/\d{10,}/)?.[0] ?? Date.now()}-n`;
      if (data.offset === 0) await saveNotice(sb, "all", { id, title: data.title.trim(), body: data.body.trim(), url: target, at: new Date().toISOString() }).catch(() => null);
      const note: PushNote = { title: data.title.trim(), body: data.body.trim(), url: viaInbox(id), tag: data.tag };
      let sent = 0, failed = 0;
      const gone: string[] = [];
      // 20 at a time, so a big class doesn't swamp the server
      for (let i = 0; i < names.length; i += 20) {
        await Promise.all(names.slice(i, i + 20).map(async (name) => {
          const { data: file } = await sb.storage.from(PUSH_BUCKET).download(`subs/${name}`);
          let sub: PushSub | null = null;
          try { sub = file ? (JSON.parse(await file.text()) as PushSub) : null; } catch { sub = null; }
          if (!sub?.endpoint) { gone.push(`subs/${name}`); return; }
          const r = await pushOne(keys, sub, note, subject);
          if (r === "sent") sent++;
          else if (r === "gone") gone.push(`subs/${name}`);
          else failed++;
        }));
      }
      if (gone.length) await sb.storage.from(PUSH_BUCKET).remove(gone);
      // Removed files shift the list up, so the next batch starts that much earlier
      return { ok: true, sent, failed, removed: gone.length, next: names.length < BATCH ? null : data.offset + names.length - gone.length };
    } catch (e) {
      return { ok: false, message: e instanceof Error && /key/i.test(e.message) ? e.message : "Couldn't send the notice. Try again." };
    }
  });


/**
 * Lecturer: remind particular students to finish their profile (verify their
 * face, or add / retake their profile picture). Each notice opens that
 * student's own profile check. Only phones that turned notifications on can
 * be reached; the answer says how many were.
 */
export const remindProfiles = createServerFn({ method: "POST" })
  .validator((d: unknown) => z.object({
    accessToken: z.string().min(20).max(4000),
    origin: Origin.optional(),
    students: z.array(z.object({
      matric: z.string().trim().min(1).max(40),
      utme: z.string().max(40).nullable().optional(),
      deviceId: z.string().max(80).optional(),
      need: z.enum(["face", "photo", "retake"]),
    })).min(1).max(40),
  }).parse(d))
  .handler(async ({ data }): Promise<{ ok: true; reached: number; noPhone: number } | { ok: false; reason: "not_lecturer" | "not_configured" | "error" }> => {
    if (!(await isLecturer(data.accessToken))) return { ok: false, reason: "not_lecturer" };
    const sb = db();
    if (!sb) return { ok: false, reason: "not_configured" };
    try {
      await ensurePushBucket(sb);
      const byNumber = async (n: string | null | undefined): Promise<string | undefined> => {
        if (!n) return undefined;
        const { data: f } = await sb.storage.from(PUSH_BUCKET).download(`matric/${matricKey(n)}.json`);
        if (!f) return undefined;
        try { return (JSON.parse(await f.text()) as { h?: string }).h; } catch { return undefined; }
      };
      const NOTE: Record<"face" | "photo" | "retake", { title: string; body: string }> = {
        face: { title: "Verify your face", body: "Your lecturer needs you to scan your face again. Tap to do it now, it takes about 1 minute." },
        photo: { title: "Add your profile picture", body: "Your profile picture is missing. Tap to add it and verify your face, it takes about 1 minute." },
        retake: { title: "Retake your profile picture", body: "Your profile picture wasn't clear enough. Tap to take a new one and verify your face." },
      };
      let reached = 0;
      await Promise.all(data.students.map(async (s) => {
        const hashes = await Promise.all([s.deviceId && s.deviceId.length >= 8 ? deviceHash(s.deviceId) : undefined, byNumber(s.matric), byNumber(s.utme)]);
        const sent = await pushToDevices(sb, hashes, { ...NOTE[s.need], url: `/check-profile?id=${encodeURIComponent(s.matric)}`, tag: "profile-reminder" }, data.origin);
        if (sent > 0) reached++;
      }));
      return { ok: true, reached, noPhone: data.students.length - reached };
    } catch { return { ok: false, reason: "error" }; }
  });


/** Student: the notices for this phone (class notices and personal ones), newest first. */
export const listMyNotices = createServerFn({ method: "POST" })
  .validator((d: unknown) => z.object({ deviceId: DeviceId }).parse(d))
  .handler(async ({ data }): Promise<{ ok: true; notices: (SavedNotice & { personal: boolean })[] } | { ok: false }> => {
    const sb = db();
    if (!sb) return { ok: false };
    try {
      await ensurePushBucket(sb);
      const [all, mine] = await Promise.all([readNotices(sb, "all"), readNotices(sb, await deviceHash(data.deviceId))]);
      const safe = (u: string) => (typeof u === "string" && u.startsWith("/") && !u.startsWith("//") ? u.slice(0, 200) : "/");
      const notices = [...all.map((n) => ({ ...n, personal: false })), ...mine.map((n) => ({ ...n, personal: true }))]
        .map((n) => ({ ...n, url: safe(n.url) })).sort((a, b) => (a.at < b.at ? 1 : -1)).slice(0, 30);
      return { ok: true, notices };
    } catch { return { ok: false }; }
  });
