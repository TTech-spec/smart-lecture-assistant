/**
 * The student-facing switches (Check my profile, Registration, Profile picture
 * required), read and saved by the server with the service key. The home page
 * and the lecturer's dashboard both ask here, so they always show the same
 * thing: what is really in the database, whatever the phone's own connection
 * to the database is allowed to read or write.
 */
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { adminClient } from "./payments-adapters.server";
import { isLecturer } from "./lecturer-auth.server";

export type LiveSwitches = { profile: boolean; register: boolean; photoRequired: boolean };
const KEYS = ["profileCheckEnabled", "registrationEnabled", "profilePhotoRequired"] as const;

type Row = Record<string, unknown>;
const asSwitches = (d: Row | null): LiveSwitches => ({
  profile: d?.profileCheckEnabled === true,
  register: d?.registrationEnabled !== false,
  photoRequired: d?.profilePhotoRequired !== false,
});

async function readRow(): Promise<{ ok: true; data: Row | null } | { ok: false; message: string }> {
  let db;
  try { db = adminClient(); } catch { return { ok: false, message: "Server is not set up." }; }
  const { data, error } = await db.from("admin_settings").select("data").eq("id", "default").maybeSingle();
  if (error) return { ok: false, message: error.message };
  return { ok: true, data: (data?.data as Row | undefined) ?? null };
}

export const getLiveSwitches = createServerFn({ method: "GET" })
  .handler(async (): Promise<({ ok: true } & LiveSwitches) | { ok: false }> => {
    const r = await readRow().catch(() => null);
    if (!r || !r.ok) return { ok: false };
    return { ok: true, ...asSwitches(r.data) };
  });

export const setLiveSwitch = createServerFn({ method: "POST" })
  .validator((d: unknown) => z.object({ accessToken: z.string().min(10), setting: z.enum(KEYS), value: z.boolean() }).parse(d))
  .handler(async ({ data }): Promise<({ ok: true } & LiveSwitches) | { ok: false; reason: "not_lecturer" | "error"; message?: string }> => {
    if (!(await isLecturer(data.accessToken))) return { ok: false, reason: "not_lecturer" };
    const before = await readRow();
    if (!before.ok) return { ok: false, reason: "error", message: before.message };
    const db = adminClient();
    const next = { ...(before.data ?? {}), [data.setting]: data.value };
    const { error } = await db.from("admin_settings").upsert({ id: "default", data: next });
    if (error) return { ok: false, reason: "error", message: error.message };
    // Read it back, so the dashboard shows what was really saved
    const after = await readRow();
    if (!after.ok) return { ok: false, reason: "error", message: after.message };
    return { ok: true, ...asSwitches(after.data) };
  });
