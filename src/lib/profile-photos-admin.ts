/**
 * Lecturer side: which students have a profile picture, and view links for
 * the ones on screen (asked for in small batches; links last an hour).
 */
import { useEffect, useState } from "react";
import { supabase } from "./supabase";
import { photoKeys } from "./profile-photo";
import { flagProfilePhotos, listProfilePhotos, profilePhotoLinks } from "./profile-photo-server";
import { measurePhoto, judgePhoto, type PhotoIssue } from "./profile-photo-quality";

async function token(): Promise<string | null> {
  const { data } = (await supabase?.auth.getSession()) ?? { data: { session: null } };
  return data.session?.access_token ?? null;
}

// ── The full list (for the count and the "no profile picture" filter) ──
export type PhotoLists = { keys: Set<string>; flagged: Set<string> };
let keysJob: Promise<PhotoLists | null> | null = null;
export function refreshProfilePhotoKeys() { keysJob = null; }
function loadKeys(): Promise<PhotoLists | null> {
  keysJob ??= (async () => {
    const t = await token();
    if (!t) return null;
    const r = await listProfilePhotos({ data: { accessToken: t } }).catch(() => null);
    return r?.ok ? { keys: new Set(r.keys), flagged: new Set(r.flagged) } : null;
  })();
  keysJob.then((v) => { if (!v) keysJob = null; }, () => { keysJob = null; });
  return keysJob;
}

/** Every stored picture's key, and who was asked for a new one; null while loading or if it couldn't be read. */
export function useProfilePhotoKeys(reload = 0): PhotoLists | null {
  const [keys, setKeys] = useState<PhotoLists | null>(null);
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

// ── Asking for a new photo ──
type Who = { matric: string; utme?: string | null };

/** Ask these students for a new photo, or take the request back. */
export async function askForNewPhoto(ask: (Who & { reason: string })[], clear: Who[] = []): Promise<boolean> {
  const t = await token();
  if (!t) return false;
  for (let i = 0; i < Math.max(ask.length, clear.length); i += 150) {
    const r = await flagProfilePhotos({ data: { accessToken: t, ask: ask.slice(i, i + 150), clear: clear.slice(i, i + 150) } }).catch(() => null);
    if (!r?.ok) return false;
  }
  refreshProfilePhotoKeys();
  return true;
}

/**
 * Look at every saved profile picture with the same rules a new photo must
 * pass (one face, straight, facing the camera, light and clear) and ask for a
 * new one where it fails. Runs in the lecturer's browser, a few at a time.
 */
export async function auditProfilePhotos(students: Who[], onProgress: (done: number, total: number) => void): Promise<{ checked: number; bad: (Who & { reason: PhotoIssue })[]; unread: number } | null> {
  const t = await token();
  if (!t) return null;
  const bad: (Who & { reason: PhotoIssue })[] = [];
  let checked = 0, unread = 0;
  for (let i = 0; i < students.length; i += 40) {
    const part = students.slice(i, i + 40);
    const r = await profilePhotoLinks({ data: { accessToken: t, students: part } }).catch(() => null);
    if (!r?.ok) return null;
    for (const s of part) {
      const url = r.urls[s.matric];
      if (url) {
        try {
          const issue = judgePhoto(await measurePhoto(url));
          if (issue) bad.push({ ...s, reason: issue });
        } catch { unread++; } // couldn't be opened here: left alone, never flagged by guess
      }
      onProgress(++checked, students.length);
    }
  }
  if (bad.length && !(await askForNewPhoto(bad))) return null;
  return { checked, bad, unread };
}
