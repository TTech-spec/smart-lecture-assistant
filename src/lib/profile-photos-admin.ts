/**
 * Lecturer side: which students have a profile picture, and view links for
 * the ones on screen (asked for in small batches; links last an hour).
 */
import { useEffect, useState } from "react";
import { supabase } from "./supabase";
import { photoKeys } from "./profile-photo";
import { listProfilePhotos, profilePhotoLinks } from "./profile-photo-server";

async function token(): Promise<string | null> {
  const { data } = (await supabase?.auth.getSession()) ?? { data: { session: null } };
  return data.session?.access_token ?? null;
}

// ── The full list (for the count and the "no profile picture" filter) ──
let keysJob: Promise<Set<string> | null> | null = null;
export function refreshProfilePhotoKeys() { keysJob = null; }
function loadKeys(): Promise<Set<string> | null> {
  keysJob ??= (async () => {
    const t = await token();
    if (!t) return null;
    const r = await listProfilePhotos({ data: { accessToken: t } }).catch(() => null);
    return r?.ok ? new Set(r.keys) : null;
  })();
  keysJob.then((v) => { if (!v) keysJob = null; }, () => { keysJob = null; });
  return keysJob;
}

/** Every stored picture's key; null while loading or if it couldn't be read. */
export function useProfilePhotoKeys(reload = 0): Set<string> | null {
  const [keys, setKeys] = useState<Set<string> | null>(null);
  useEffect(() => {
    let alive = true;
    if (reload) refreshProfilePhotoKeys();
    loadKeys().then((k) => { if (alive) setKeys(k); });
    return () => { alive = false; };
  }, [reload]);
  return keys;
}

export const hasProfilePhoto = (keys: Set<string>, matric: string, utme?: string | null) =>
  photoKeys(matric, utme).some((k) => keys.has(k));

// ── View links, batched ──
type Url = string | null;
const cache = new Map<string, { url: Url; at: number }>();
const listeners = new Map<string, Set<(u: Url) => void>>();
const queue = new Map<string, string | null>(); // matric → utme
let timer: ReturnType<typeof setTimeout> | null = null;
const FRESH_MS = 50 * 60_000; // links last an hour

function emit(matric: string, url: Url) {
  cache.set(matric, { url, at: Date.now() });
  listeners.get(matric)?.forEach((f) => f(url));
}

async function flush() {
  timer = null;
  const batch = [...queue.entries()].slice(0, 80);
  batch.forEach(([m]) => queue.delete(m));
  if (queue.size) timer = setTimeout(flush, 50);
  if (!batch.length) return;
  const t = await token();
  const r = t ? await profilePhotoLinks({ data: { accessToken: t, students: batch.map(([matric, utme]) => ({ matric, utme })) } }).catch(() => null) : null;
  if (!r?.ok) { batch.forEach(([m]) => cache.delete(m)); return; }
  batch.forEach(([m]) => emit(m, r.urls[m] ?? null));
}

/** A student's profile picture: undefined while loading, null when they have none. */
export function useProfilePhoto(matric: string | null | undefined, utme?: string | null, enabled = true): Url | undefined {
  const fresh = (m: string) => { const c = cache.get(m); return c && Date.now() - c.at < FRESH_MS ? c.url : undefined; };
  const [url, setUrl] = useState<Url | undefined>(matric ? fresh(matric) : undefined);
  useEffect(() => {
    if (!matric) { setUrl(undefined); return; }
    setUrl(fresh(matric));
    const set = listeners.get(matric) ?? new Set();
    set.add(setUrl);
    listeners.set(matric, set);
    if (enabled && fresh(matric) === undefined && !queue.has(matric)) {
      queue.set(matric, utme ?? null);
      if (!timer) timer = setTimeout(flush, 60);
    }
    return () => { set.delete(setUrl); };
  }, [matric, utme, enabled]);
  return url;
}
