/**
 * Phone notifications (Web Push), server side, with no extra library and no
 * database tables: everything lives in a private Storage bucket that the
 * server creates itself (so there is no SQL to run).
 *
 *   push-data/keys/vapid.json        this site's sending keys (made on first use)
 *   push-data/subs/<hash>.json       one phone: where to send, and its keys
 *
 * <hash> is the same hash of the phone's device id that reports use, so a
 * reply to a report can be sent to the phone that reported.
 *
 * The notice text travels inside the push, encrypted for that one phone
 * (RFC 8291, "aes128gcm"), so the phone shows it without asking anyone.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

export const PUSH_BUCKET = "push-data";
export type PushSub = { endpoint: string; p256dh: string; auth: string; matric?: string; at?: string };
export type PushNote = { title: string; body: string; url: string; tag?: string };
type VapidKeys = { publicKey: string; privateJwk: JsonWebKey };

type Bytes = Uint8Array<ArrayBuffer>;
const enc = (s: string): Bytes => new Uint8Array(new TextEncoder().encode(s));
export const b64url = (buf: ArrayBuffer | Uint8Array) => {
  const bytes = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
};
export const fromB64url = (s: string): Bytes => {
  const b = atob(s.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((s.length + 3) % 4));
  return Uint8Array.from(b, (c) => c.charCodeAt(0));
};
const join = (...parts: Uint8Array[]): Bytes => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) { out.set(p, at); at += p.length; }
  return out;
};

/** Same hash as reports use for a phone (see reports-server.ts). */
export async function deviceHash(deviceId: string): Promise<string> {
  const buf = await crypto.subtle.digest("SHA-256", enc(`attendly-report:${deviceId}`));
  return Array.from(new Uint8Array(buf).slice(0, 16), (b) => b.toString(16).padStart(2, "0")).join("");
}

/**
 * Only real phone-notification services. The server posts to this address,
 * so it must never be an address a visitor made up.
 */
export function allowedEndpoint(endpoint: string): boolean {
  try {
    const u = new URL(endpoint);
    if (u.protocol !== "https:" || u.username || u.password || (u.port && u.port !== "443")) return false;
    const h = u.hostname.toLowerCase();
    return h === "fcm.googleapis.com" || h === "android.googleapis.com" || h.endsWith(".push.apple.com")
      || h.endsWith(".push.services.mozilla.com") || h.endsWith(".notify.windows.com");
  } catch { return false; }
}

let bucketReady: Promise<void> | null = null;
export function ensurePushBucket(db: SupabaseClient): Promise<void> {
  if (!bucketReady) {
    bucketReady = (async () => {
      const { data } = await db.storage.getBucket(PUSH_BUCKET);
      if (!data) {
        const { error } = await db.storage.createBucket(PUSH_BUCKET, { public: false, fileSizeLimit: 64 * 1024 });
        if (error && !/exist/i.test(error.message)) throw new Error(error.message);
      }
    })();
    bucketReady.catch(() => { bucketReady = null; });
  }
  return bucketReady;
}

async function readJson<T>(db: SupabaseClient, path: string): Promise<T | null> {
  const { data } = await db.storage.from(PUSH_BUCKET).download(path);
  if (!data) return null;
  try { return JSON.parse(await data.text()) as T; } catch { return null; }
}

let keysMemo: VapidKeys | null = null;
/**
 * This site's sending keys. If the old database table has a pair (sites that
 * ran push-notifications.sql), that pair is kept, so phones that already
 * turned notifications on keep working. Otherwise one is made and kept in
 * the bucket; the first one saved wins.
 */
export async function getVapidKeys(db: SupabaseClient): Promise<VapidKeys> {
  if (keysMemo) return keysMemo;
  try {
    const { data } = await db.from("app_keys").select("value").eq("name", "vapid").maybeSingle();
    if (data?.value) return (keysMemo = JSON.parse(data.value) as VapidKeys);
  } catch { /* no such table: use the bucket */ }
  try { await ensurePushBucket(db); } catch (e) { throw new Error(`bucket: ${e instanceof Error ? e.message : "failed"}`); }
  const saved = await readJson<VapidKeys>(db, "keys/vapid.json");
  if (saved?.publicKey && saved.privateJwk) return (keysMemo = saved);
  const pair = (await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"])) as CryptoKeyPair;
  const keys: VapidKeys = { publicKey: b64url(await crypto.subtle.exportKey("raw", pair.publicKey)), privateJwk: await crypto.subtle.exportKey("jwk", pair.privateKey) };
  // No overwrite: if another request saved a pair at the same moment, that one is used
  const { error } = await db.storage.from(PUSH_BUCKET).upload("keys/vapid.json", JSON.stringify(keys), { contentType: "application/json", upsert: false, cacheControl: "0" });
  // Saved just now: use it as it is. (Reading it straight back can miss a file that was only just written.)
  if (!error) return (keysMemo = keys);
  // Someone else's pair is already there: read that one, waiting a moment if it isn't visible yet
  for (let i = 0; i < 4; i++) {
    const winner = await readJson<VapidKeys>(db, "keys/vapid.json");
    if (winner?.publicKey && winner.privateJwk) return (keysMemo = winner);
    await new Promise((r) => setTimeout(r, 400));
  }
  throw new Error(`keys: ${error.message}`);
}

async function vapidHeader(endpoint: string, keys: VapidKeys, subject: string): Promise<string> {
  const part = (o: unknown) => b64url(enc(JSON.stringify(o)));
  const unsigned = `${part({ typ: "JWT", alg: "ES256" })}.${part({ aud: new URL(endpoint).origin, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: subject })}`;
  const key = await crypto.subtle.importKey("jwk", keys.privateJwk, { name: "ECDSA", namedCurve: "P-256" }, false, ["sign"]);
  const sig = await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, key, enc(unsigned));
  return `vapid t=${unsigned}.${b64url(sig)}, k=${keys.publicKey}`;
}

async function hkdf(salt: Bytes, ikm: Bytes, info: Bytes, bytes: number): Promise<Bytes> {
  const key = await crypto.subtle.importKey("raw", ikm, "HKDF", false, ["deriveBits"]);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: "HKDF", hash: "SHA-256", salt, info }, key, bytes * 8));
}

/** Encrypt a message so only that phone can read it (RFC 8291, aes128gcm, one record). */
export async function encryptForPhone(sub: Pick<PushSub, "p256dh" | "auth">, plain: Uint8Array): Promise<Bytes> {
  const phoneKey = fromB64url(sub.p256dh);
  const authSecret = fromB64url(sub.auth);
  if (phoneKey.length !== 65 || authSecret.length < 16) throw new Error("bad_keys");
  const mine = (await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"])) as CryptoKeyPair;
  const myPublic = new Uint8Array(await crypto.subtle.exportKey("raw", mine.publicKey));
  const theirs = await crypto.subtle.importKey("raw", phoneKey, { name: "ECDH", namedCurve: "P-256" }, false, []);
  const shared = new Uint8Array(await crypto.subtle.deriveBits({ name: "ECDH", public: theirs }, mine.privateKey, 256));
  const ikm = await hkdf(authSecret, shared, join(enc("WebPush: info\0"), phoneKey, myPublic), 32);
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const cek = await hkdf(salt, ikm, enc("Content-Encoding: aes128gcm\0"), 16);
  const nonce = await hkdf(salt, ikm, enc("Content-Encoding: nonce\0"), 12);
  const key = await crypto.subtle.importKey("raw", cek, "AES-GCM", false, ["encrypt"]);
  // 0x02 marks the last (only) record
  const sealed = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv: nonce }, key, join(plain, new Uint8Array([2]))));
  // header: salt, record size (4096), length of my public key, my public key
  return join(salt, new Uint8Array([0, 0, 16, 0, myPublic.length]), myPublic, sealed);
}

export type PushResult = "sent" | "gone" | "failed";
/** Send one notice to one phone. "gone" = the phone turned notifications off or removed the app. */
export async function pushOne(keys: VapidKeys, sub: PushSub, note: PushNote, subject: string): Promise<PushResult> {
  if (!allowedEndpoint(sub.endpoint)) return "gone";
  try {
    const body = await encryptForPhone(sub, enc(JSON.stringify(note)));
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), 8000);
    const res = await fetch(sub.endpoint, {
      method: "POST", redirect: "error", signal: ctl.signal, body,
      headers: { Authorization: await vapidHeader(sub.endpoint, keys, subject), TTL: "86400", Urgency: "high", "Content-Encoding": "aes128gcm", "Content-Type": "application/octet-stream" },
    }).finally(() => clearTimeout(timer));
    if (res.status === 404 || res.status === 410) return "gone";
    return res.ok ? "sent" : "failed";
  } catch (e) {
    return e instanceof Error && e.message === "bad_keys" ? "gone" : "failed";
  }
}

/** Who the push says it is from: the site's own address (push services require an https or mailto contact). */
export function pushSubject(origin: string | undefined): string {
  try { const u = new URL(origin ?? ""); if (u.protocol === "https:") return u.origin; } catch { /* fall through */ }
  const host = (process.env.VERCEL_PROJECT_PRODUCTION_URL || process.env.VERCEL_URL || "").replace(/^https?:\/\//, "").replace(/\/.*$/, "");
  return host ? `https://${host}` : "https://attendly.invalid";
}

/** Send to particular phones (by device hash). Never throws: a notice is a bonus, not part of saving. */
/** A notice kept so the student can read it again on the Notifications page. */
export type SavedNotice = { id: string; title: string; body: string; url: string; at: string };
/** Sorts by time: the newest id is the largest. */
export const noticeId = (at = Date.now()) => `${at}-${Math.random().toString(36).slice(2, 8)}`;
/** Where a tapped notice opens: the Notifications page, on that notice. */
export const viaInbox = (id: string) => `/notifications?n=${encodeURIComponent(id)}`;
/** `who` is "all" for a class notice, or one phone's hash for a personal one. */
export async function saveNotice(db: SupabaseClient, who: string, n: SavedNotice): Promise<void> {
  const path = who === "all" ? `notices/all/${n.id}.json` : `notices/p/${who}/${n.id}.json`;
  await db.storage.from(PUSH_BUCKET).upload(path, JSON.stringify(n), { contentType: "application/json", upsert: true, cacheControl: "0" });
}
export async function readNotices(db: SupabaseClient, who: string, limit = 20): Promise<SavedNotice[]> {
  const folder = who === "all" ? "notices/all" : `notices/p/${who}`;
  const { data: files } = await db.storage.from(PUSH_BUCKET).list(folder, { limit: 100, sortBy: { column: "name", order: "desc" } });
  const names = (files ?? []).map((f) => f.name).filter((n) => n.endsWith(".json")).sort().reverse().slice(0, limit);
  const out = await Promise.all(names.map((n) => readJson<SavedNotice>(db, `${folder}/${n}`)));
  return out.filter((n): n is SavedNotice => !!n?.id && !!n.title);
}

export async function pushToDevices(db: SupabaseClient, hashes: (string | undefined)[], note: PushNote, origin?: string): Promise<number> {
  try {
    const list = [...new Set(hashes.filter((h): h is string => !!h && /^[0-9a-f]{32}$/.test(h)))].slice(0, 6);
    if (!list.length) return 0;
    await ensurePushBucket(db);
    // Kept for each of the student's phones, so it is on their Notifications page even if the push never arrives
    const saved: SavedNotice = { id: noticeId(), title: note.title, body: note.body, url: note.url, at: new Date().toISOString() };
    await Promise.all(list.map((h) => saveNotice(db, h, saved).catch(() => null)));
    note = { ...note, url: viaInbox(saved.id) };
    const subs = (await Promise.all(list.map(async (h) => ({ h, sub: await readJson<PushSub>(db, `subs/${h}.json`) })))).filter((x) => x.sub?.endpoint);
    if (!subs.length) return 0;
    const keys = await getVapidKeys(db);
    const subject = pushSubject(origin);
    let sent = 0;
    await Promise.all(subs.map(async ({ h, sub }) => {
      const r = await pushOne(keys, sub as PushSub, note, subject);
      if (r === "sent") sent++;
      else if (r === "gone") await db.storage.from(PUSH_BUCKET).remove([`subs/${h}.json`]);
    }));
    return sent;
  } catch { return 0; }
}
