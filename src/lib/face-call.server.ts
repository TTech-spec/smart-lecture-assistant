/**
 * Talks to our face server(s). Server only.
 *
 * Env: FACE_SERVER_URL + FACE_SERVER_KEY (main), and optionally
 * FACE_SERVER_URL_2 (+ FACE_SERVER_KEY_2, defaults to the main key) for a
 * backup copy of the same server. Order: main → backup → caller falls back
 * to the phone reader. The whole attempt never takes longer than ~8 s.
 */
const TOTAL_MS = 8000;

export type FaceFail = { ok: false; code: string };

function servers(): { url: string; key: string }[] {
  const key = process.env.FACE_SERVER_KEY || "";
  const list = [
    { url: process.env.FACE_SERVER_URL || "", key },
    { url: process.env.FACE_SERVER_URL_2 || "", key: process.env.FACE_SERVER_KEY_2 || key },
  ];
  return list.map((s) => ({ url: s.url.replace(/\/+$/, ""), key: s.key })).filter((s) => s.url && s.key);
}

async function callOne<T>(s: { url: string; key: string }, path: string, body: unknown, ms: number): Promise<T | FaceFail> {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), ms);
  try {
    const res = await fetch(s.url + path, {
      method: "POST",
      headers: { "content-type": "application/json", "x-face-key": s.key },
      body: JSON.stringify(body),
      signal: ctrl.signal,
    });
    const json = (await res.json().catch(() => null)) as (T & { ok?: boolean; code?: string }) | null;
    if (!json) return { ok: false, code: "UNAVAILABLE" };
    // 401 / 503 / gateway pages: treat as unavailable, never as "no face"
    if (!res.ok && (res.status !== 422 || !json.code)) return { ok: false, code: "UNAVAILABLE" };
    return json;
  } catch {
    return { ok: false, code: "UNAVAILABLE" };
  } finally {
    clearTimeout(t);
  }
}

/** POST to the main face server; if it can't be reached, to the backup. */
export async function callFace<T extends { ok: boolean }>(path: string, body: unknown): Promise<T | FaceFail> {
  const list = servers();
  if (!list.length) return { ok: false, code: "UNAVAILABLE" };
  // With a backup, the main server gets half the time so the backup still fits in.
  const each = list.length > 1 ? TOTAL_MS / 2 : TOTAL_MS;
  for (const s of list) {
    const r = await callOne<T>(s, path, body, each);
    if (r.ok || (r as FaceFail).code !== "UNAVAILABLE") return r;
  }
  return { ok: false, code: "UNAVAILABLE" };
}

/**
 * Daily keep-awake (Vercel cron → /api/face/ping): a tiny request to every
 * configured face server so a free one doesn't go to sleep. A sleeping server
 * may not answer in time, but the request itself starts it waking.
 */
export async function pingFaceServers(): Promise<Response> {
  const v = [1, ...Array(127).fill(0)];
  const results = await Promise.all(servers().map(async (s, i) => {
    const r = await callOne<{ ok: true }>(s, "/compare", { a: v, b: v }, 9_000);
    return { server: i + 1, awake: r.ok };
  }));
  return new Response(JSON.stringify({ ok: true, servers: results }), { headers: { "content-type": "application/json", "cache-control": "no-store" } });
}
