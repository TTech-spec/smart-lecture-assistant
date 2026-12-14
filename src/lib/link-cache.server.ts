/**
 * Link details for students, remembered for a short time.
 *
 * Every student who opens a check-in link asks the same question ("which
 * class is this, and is it open?") and gets the same answer. Answering it
 * from here, and letting Vercel's network repeat the answer, keeps thousands
 * of identical questions away from the database during a rush.
 *
 * This is only what the page SHOWS. Marking attendance is still decided by
 * the database, which checks the link again itself.
 */
import { createClient } from "@supabase/supabase-js";

/** How long an answer is repeated before the database is asked again. */
export const LINK_CACHE_SECONDS = 30;
const NOT_FOUND_SECONDS = 5;
const MAX_ENTRIES = 300;

type Row = Record<string, unknown>;
export type LinkAnswer = { ok: true; row: Row | null } | { ok: false };

const cache = new Map<string, { at: number; row: Row | null }>();
const inFlight = new Map<string, Promise<LinkAnswer>>();

function env(...names: string[]) {
  for (const n of names) { const v = process.env[n]; if (v && v.trim()) return v.trim().replace(/^["']|["']$/g, ""); }
  return "";
}

async function ask(token: string): Promise<LinkAnswer> {
  const url = env("SUPABASE_URL", "VITE_SUPABASE_URL", "NEXT_PUBLIC_SUPABASE_URL");
  const anon = env("SUPABASE_ANON_KEY", "VITE_SUPABASE_ANON_KEY", "NEXT_PUBLIC_SUPABASE_ANON_KEY", "NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY");
  if (!url || !anon) return { ok: false };
  try {
    // The public (student) key: this returns exactly what a phone would get, without the lecturer's location
    const sb = createClient(url, anon, { auth: { persistSession: false, autoRefreshToken: false } });
    const { data, error } = await sb.rpc("get_attendance_link", { p_token: token }).abortSignal(AbortSignal.timeout(8000));
    if (error) return { ok: false };
    const row = ((Array.isArray(data) ? data[0] : data) ?? null) as Row | null;
    if (cache.size >= MAX_ENTRIES) cache.delete(cache.keys().next().value as string);
    cache.set(token, { at: Date.now(), row });
    return { ok: true, row };
  } catch {
    return { ok: false };
  }
}

/** The link's details, from memory when asked within the last few seconds. `ok: false` = the database could not be reached. */
export function getLinkRow(token: string): Promise<LinkAnswer> {
  const hit = cache.get(token);
  if (hit && Date.now() - hit.at < (hit.row ? LINK_CACHE_SECONDS : NOT_FOUND_SECONDS) * 1000) return Promise.resolve({ ok: true, row: hit.row });
  // Many phones asking at the same moment share one question to the database
  let job = inFlight.get(token);
  if (!job) {
    job = ask(token).finally(() => inFlight.delete(token));
    inFlight.set(token, job);
  }
  return job;
}

/** GET /api/link/<token>: the answer as JSON, with headers that let Vercel's network repeat it. */
export async function handleLinkRequest(token: string): Promise<Response> {
  const json = (body: unknown, status: number, cacheControl: string, cdn?: string) => new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": cacheControl, ...(cdn ? { "cdn-cache-control": cdn } : {}) },
  });
  if (!/^[A-Za-z0-9_-]{4,80}$/.test(token)) return json({ row: null }, 200, "no-store");
  const a = await getLinkRow(token);
  // Never repeat a failure: the next phone should get a fresh try
  if (!a.ok) return json({ error: "unavailable" }, 503, "no-store");
  const seconds = a.row ? LINK_CACHE_SECONDS : NOT_FOUND_SECONDS;
  // The phone itself always asks again; Vercel's network holds the answer for `seconds`
  return json({ row: a.row }, 200, "public, max-age=0, must-revalidate", `public, max-age=${seconds}`);
}
