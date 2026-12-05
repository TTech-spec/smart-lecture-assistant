/**
 * Downloads one passport photo from Google Drive for the student import.
 * Browsers can't read Drive files directly (Google blocks it), so the server
 * fetches it. Lecturers only; Google Drive only; 12 MB at most.
 */
import { createServerFn } from "@tanstack/react-start";
import { createClient } from "@supabase/supabase-js";
import { z } from "zod";
import { downloadDrivePhoto, type DrivePhotoResult as Result } from "./drive-fetch";

function env(...names: string[]): string {
  for (const n of names) {
    const v = process.env[n];
    if (v && v.trim()) return v.trim().replace(/^["']|["']$/g, "");
  }
  return "";
}

async function lecturerCheck(token: string): Promise<"ok" | "no" | "setup"> {
  // Same names the rest of the app reads; the values built into the app are the last resort
  const url = env("SUPABASE_URL", "VITE_SUPABASE_URL", "NEXT_PUBLIC_SUPABASE_URL")
    || (import.meta.env.VITE_SUPABASE_URL as string | undefined) || (import.meta.env.NEXT_PUBLIC_SUPABASE_URL as string | undefined) || "";
  const anon = env("SUPABASE_ANON_KEY", "VITE_SUPABASE_ANON_KEY", "NEXT_PUBLIC_SUPABASE_ANON_KEY", "NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY")
    || (import.meta.env.VITE_SUPABASE_ANON_KEY as string | undefined) || (import.meta.env.NEXT_PUBLIC_SUPABASE_ANON_KEY as string | undefined)
    || (import.meta.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY as string | undefined) || "";
  if (!url || !anon) return "setup";
  const sb = createClient(url, anon, {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { headers: { Authorization: `Bearer ${token}` } },
  });
  const { data, error } = await sb.rpc("is_lecturer");
  return !error && data === true ? "ok" : "no";
}

export const fetchDrivePhoto = createServerFn({ method: "POST" })
  .validator((d: unknown) => z.object({
    accessToken: z.string().min(10),
    fileId: z.string().regex(/^[A-Za-z0-9_-]{10,200}$/),
  }).parse(d))
  .handler(async ({ data }): Promise<Result> => {
    const who = await lecturerCheck(data.accessToken);
    if (who === "setup") return { ok: false, reason: "server_setup" };
    if (who === "no") return { ok: false, reason: "not_signed_in" };
    return downloadDrivePhoto(data.fileId);
  });
