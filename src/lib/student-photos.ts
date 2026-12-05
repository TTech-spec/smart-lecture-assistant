/**
 * Student photos, loaded only when they're needed. The student list itself is
 * fetched without photos (hundreds of photos are many megabytes); each photo
 * on screen asks for itself and requests are grouped into small batches.
 */
import { useEffect, useState } from "react";
import { supabase } from "./supabase";

type Photo = string | null;   // null = student has no photo
const cache = new Map<string, Photo>();
const listeners = new Map<string, Set<(p: Photo) => void>>();
const queue = new Set<string>();
let timer: ReturnType<typeof setTimeout> | null = null;

function emit(key: string, p: Photo) {
  cache.set(key, p);
  listeners.get(key)?.forEach((f) => f(p));
}

async function flush() {
  timer = null;
  const keys = [...queue].slice(0, 60);
  keys.forEach((k) => queue.delete(k));
  if (queue.size) timer = setTimeout(flush, 50);
  if (!keys.length || !supabase) return;
  try {
    const { data, error } = await supabase.from("students").select("matric_number, photo").in("matric_number", keys);
    if (error) throw error;
    const got = new Map((data || []).map((r) => [r.matric_number as string, (r.photo as string | null) || null]));
    keys.forEach((k) => emit(k, got.get(k) ?? null));
  } catch {
    // Let them be asked for again next time they're shown
    keys.forEach((k) => listeners.get(k)?.size && cache.delete(k));
  }
}

function request(key: string) {
  if (cache.has(key) || queue.has(key)) return;
  queue.add(key);
  if (!timer) timer = setTimeout(flush, 80);
}

/** Put a photo we already have (e.g. just saved) into the cache. */
export function setStudentPhoto(key: string, photo: Photo) { emit(key, photo); }
export function forgetStudentPhoto(key: string) { cache.delete(key); }

/**
 * The photo for one student: undefined while loading, null if there's none.
 * Pass `enabled = false` until the row is on screen.
 */
export function useStudentPhoto(key: string | null | undefined, enabled = true): Photo | undefined {
  const [p, setP] = useState<Photo | undefined>(key ? cache.get(key) : undefined);
  useEffect(() => {
    if (!key) { setP(undefined); return; }
    setP(cache.get(key));
    const set = listeners.get(key) ?? new Set();
    set.add(setP);
    listeners.set(key, set);
    if (enabled) request(key);
    return () => { set.delete(setP); };
  }, [key, enabled]);
  return p;
}
