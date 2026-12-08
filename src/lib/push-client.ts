/** Browser side of phone notifications (see push-server.ts and public/push-sw.js). */
import { getPushPublicKey, removePushSub, savePushSub } from "@/lib/push-server";
import { getDeviceId, getRegisteredMatric } from "@/lib/attendance-store";

export type PushState = "unsupported" | "needs-install" | "blocked" | "off" | "on";

export function isStandalone(): boolean {
  if (typeof window === "undefined") return false;
  return window.matchMedia?.("(display-mode: standalone)").matches || (navigator as unknown as { standalone?: boolean }).standalone === true;
}
export function isIOS(): boolean {
  return typeof navigator !== "undefined" && /iphone|ipad|ipod/i.test(navigator.userAgent);
}

export async function pushState(): Promise<PushState> {
  if (typeof window === "undefined") return "unsupported";
  const supported = "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;
  // iPhone only allows notifications for apps added to the home screen
  if (!supported) return isIOS() && !isStandalone() ? "needs-install" : "unsupported";
  if (Notification.permission === "denied") return "blocked";
  try {
    const reg = await navigator.serviceWorker.getRegistration();
    const sub = await reg?.pushManager.getSubscription();
    return sub && Notification.permission === "granted" ? "on" : "off";
  } catch { return "off"; }
}

/** The service worker reads the database address from here to fetch the notice text. */
async function saveConfigForWorker() {
  const url = (import.meta.env.VITE_SUPABASE_URL || import.meta.env.NEXT_PUBLIC_SUPABASE_URL) as string | undefined;
  const key = (import.meta.env.VITE_SUPABASE_ANON_KEY || import.meta.env.NEXT_PUBLIC_SUPABASE_ANON_KEY || import.meta.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY) as string | undefined;
  if (!url || !key) return;
  const cache = await caches.open("attendly-config");
  await cache.put("/__attendly_config", new Response(JSON.stringify({ url, key }), { headers: { "Content-Type": "application/json" } }));
}

const fromB64url = (s: string) => {
  const b = atob(s.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((s.length + 3) % 4));
  return Uint8Array.from(b, (c) => c.charCodeAt(0));
};

const SAVED_KEY = "att.push.saved.v1"; // when this phone last told the server where to reach it

async function tellServer(sub: PushSubscription, hello: boolean): Promise<{ ok: true; hello: boolean } | { ok: false; reason: string }> {
  const json = sub.toJSON() as { endpoint?: string; keys?: { p256dh?: string; auth?: string } };
  if (!json.endpoint || !json.keys?.p256dh || !json.keys.auth) return { ok: false, reason: "This phone didn't give a notification address. Try again." };
  const r = await savePushSub({ data: { deviceId: getDeviceId(), endpoint: json.endpoint, p256dh: json.keys.p256dh, auth: json.keys.auth, matric: getRegisteredMatric() ?? "", hello, origin: window.location.origin } }).catch(() => null);
  if (!r) return { ok: false, reason: "We couldn't reach the server. Check your connection and try again." };
  if (!r.ok) return { ok: false, reason: r.reason === "not_configured" ? "Notifications aren't set up yet. Please let your lecturer know. (Reason: no server key)" : r.reason === "bad_phone" ? "This browser's notifications aren't supported. Use Chrome on Android, or Safari on iPhone." : r.reason === "too_many" ? "Too many tries. Wait a little, then try again." : "We couldn't save it. Try again." };
  try { localStorage.setItem(SAVED_KEY, String(Date.now())); } catch { /* private mode */ }
  return { ok: true, hello: r.hello };
}

export async function turnOnNotifications(): Promise<{ ok: true; hello: boolean } | { ok: false; reason: string }> {
  const state = await pushState();
  if (state === "needs-install") return { ok: false, reason: "Add Attendly to your home screen first, then open it from there and turn on notifications." };
  if (state === "unsupported") return { ok: false, reason: "This browser can't show notifications. Use Chrome on Android, or Safari on iPhone after adding to home screen." };
  const perm = await Notification.requestPermission();
  if (perm !== "granted") return { ok: false, reason: "Notifications are blocked. Allow them for this site in your phone's settings, then try again." };
  const keyRes = await getPushPublicKey().catch(() => null);
  if (!keyRes) return { ok: false, reason: "We couldn't reach the server. Check your connection and try again." };
  if (!keyRes.ok) return { ok: false, reason: `Notifications aren't set up yet. Please let your lecturer know. (Reason: ${keyRes.why})` };
  try {
    await saveConfigForWorker().catch(() => null);
    const reg = await navigator.serviceWorker.ready;
    const key = fromB64url(keyRes.key);
    let sub = await reg.pushManager.getSubscription();
    // Made with an older key: this site can't send to it any more, so make a new one
    const old = sub?.options.applicationServerKey ? new Uint8Array(sub.options.applicationServerKey) : null;
    if (sub && old && (old.length !== key.length || old.some((b, i) => b !== key[i]))) { await sub.unsubscribe(); sub = null; }
    sub = sub ?? await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
    return await tellServer(sub, true);
  } catch {
    return { ok: false, reason: "We couldn't turn on notifications on this phone. Try again." };
  }
}

/**
 * Phones that already have notifications on tell the server again now and
 * then (at most once a day): the address can change, and phones that turned
 * them on before this version are moved over without the student doing anything.
 */
export async function refreshNotifications(): Promise<void> {
  try {
    if ((await pushState()) !== "on") return;
    const last = Number(localStorage.getItem(SAVED_KEY) || 0);
    if (Date.now() - last < 24 * 60 * 60 * 1000) return;
    const reg = await navigator.serviceWorker.getRegistration();
    const sub = await reg?.pushManager.getSubscription();
    if (sub) await tellServer(sub, false);
  } catch { /* try again next visit */ }
}

export async function turnOffNotifications(): Promise<void> {
  try {
    const reg = await navigator.serviceWorker.getRegistration();
    const sub = await reg?.pushManager.getSubscription();
    await removePushSub({ data: { deviceId: getDeviceId() } }).catch(() => null);
    if (sub) await sub.unsubscribe();
    localStorage.removeItem(SAVED_KEY);
  } catch { /* ignore */ }
}
