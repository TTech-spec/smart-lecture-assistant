/**
 * Lecturer only: clear saved faces so those students scan again. Runs on the
 * server with the service key, so it works whatever the database's row rules
 * are, and reports how many students were really changed.
 */
import { createServerFn } from "@tanstack/react-start";
import { createClient } from "@supabase/supabase-js";
import { z } from "zod";
import { adminClient } from "./payments-adapters.server";

function env(...names: string[]): string {
  for (const n of names) {
    const v = process.env[n];
    if (v && v.trim()) return v.trim().replace(/^["']|["']$/g, "");
  }
  return "";
}

async function isLecturer(accessToken: string): Promise<boolean> {
  const url = env("SUPABASE_URL", "VITE_SUPABASE_URL", "NEXT_PUBLIC_SUPABASE_URL");
  const anon = env("SUPABASE_ANON_KEY", "VITE_SUPABASE_ANON_KEY", "NEXT_PUBLIC_SUPABASE_ANON_KEY", "NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY");
  if (!url || !anon) return false;
  const sb = createClient(url, anon, {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { headers: { Authorization: `Bearer ${accessToken}` } },
  });
  const { data, error } = await sb.rpc("is_lecturer");
  return !error && data === true;
}

export type ClearFacesResult =
  | { ok: true; cleared: number }
  | { ok: false; reason: "not_lecturer" | "not_configured" | "error"; message?: string };

export const clearStudentFaces = createServerFn({ method: "POST" })
  .validator((d: unknown) => z.object({
    accessToken: z.string().min(10),
    matrics: z.array(z.string().min(1).max(40)).min(1).max(2000),
    /** Also remove the saved picture (an unclear scan the student took). Uploaded pictures are kept. */
    dropPhoto: z.boolean().optional(),
    /** Only touch faces that came from an uploaded picture or a failed match. */
    uploadedOnly: z.boolean().optional(),
  }).parse(d))
  .handler(async ({ data }): Promise<ClearFacesResult> => {
    if (!(await isLecturer(data.accessToken))) return { ok: false, reason: "not_lecturer" };
    let db: ReturnType<typeof adminClient>;
    try { db = adminClient(); } catch { return { ok: false, reason: "not_configured" }; }
    const change: Record<string, unknown> = { descriptor: [], face_source: null, updated_at: new Date().toISOString() };
    if (data.dropPhoto) change.photo = null;
    let cleared = 0;
    for (let i = 0; i < data.matrics.length; i += 100) {
      let q = db.from("students").update(change).in("matric_number", data.matrics.slice(i, i + 100));
      if (data.uploadedOnly) q = q.in("face_source", ["import", "mismatch"]);
      const { data: rows, error } = await q.select("matric_number");
      if (error) return { ok: false, reason: "error", message: error.message };
      cleared += rows?.length ?? 0;
    }
    return { ok: true, cleared };
  });
