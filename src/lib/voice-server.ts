/**
 * Nova's voice: Fish Audio text-to-speech, called from the server so the API
 * key never reaches the browser. Lecturers only.
 *
 * Settings (server environment, e.g. Vercel → Settings → Environment Variables):
 *   FISH_AUDIO_API_KEY   required: your Fish Audio API key
 *   FISH_AUDIO_VOICE_ID  the voice to use: the id at the end of the voice's
 *                        page on fish.audio (fish.audio/m/<id>)
 *   FISH_AUDIO_MODEL     optional, default "s3-pro-free" (free under Fair Use; set "s3-pro" for the paid model)
 * Without the key, the app keeps using the phone's or computer's own voice.
 */
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { isLecturer } from "./lecturer-auth.server";

function env(name: string): string {
  return (process.env[name] ?? "").trim().replace(/^["']|["']$/g, "");
}

export type NovaVoiceResult =
  | { ok: true; audio: string } // base64 mp3
  | { ok: false; reason: "not_set" | "not_allowed" | "failed"; message?: string };

export const novaSpeech = createServerFn({ method: "POST" })
  .validator((d: unknown) => z.object({
    accessToken: z.string().min(10).max(4000),
    text: z.string().trim().min(1).max(1200),
  }).parse(d))
  .handler(async ({ data }): Promise<NovaVoiceResult> => {
    const key = env("FISH_AUDIO_API_KEY");
    if (!key) return { ok: false, reason: "not_set" };
    if (!(await isLecturer(data.accessToken))) return { ok: false, reason: "not_allowed" };
    const voice = env("FISH_AUDIO_VOICE_ID");
    const res = await fetch("https://api.fish.audio/v1/tts", {
      method: "POST",
      headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json", model: env("FISH_AUDIO_MODEL") || "s3-pro-free" },
      body: JSON.stringify({
        text: data.text,
        ...(voice ? { reference_id: voice } : {}),
        format: "mp3",
        mp3_bitrate: 64,
        latency: "balanced",
      }),
      signal: AbortSignal.timeout(25_000),
    }).catch((e: unknown) => ({ ok: false, status: 0, text: async () => String(e) }) as const);
    if (!res.ok) {
      const body = await res.text().catch(() => "");
      console.error("[nova-voice] Fish Audio said", res.status, body.slice(0, 300));
      return { ok: false, reason: "failed", message: `Fish Audio error ${res.status}` };
    }
    const buf = Buffer.from(await (res as Response).arrayBuffer());
    return { ok: true, audio: buf.toString("base64") };
  });
