/**
 * "Check my profile": a student on the lecturer's uploaded list sets their
 * gender. Done on the server with the service role key (no SQL to run).
 * It only fills a gender that's missing; a gender already on file can't be
 * changed from here.
 */
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { adminClient } from "./payments-adapters.server";

type Result = { ok: true } | { ok: false; reason: "not_found" | "already_set" | "not_configured" | "error" };

export const setMyGender = createServerFn({ method: "POST" })
  .validator((d: unknown) => z.object({
    id: z.string().trim().min(5).max(40),
    gender: z.enum(["male", "female"]),
  }).parse(d))
  .handler(async ({ data }): Promise<Result> => {
    let admin;
    try { admin = adminClient(); } catch { return { ok: false, reason: "not_configured" }; }
    const key = data.id.toUpperCase().replace(/\s+/g, "");
    if (!/^[A-Z0-9/.-]+$/.test(key)) return { ok: false, reason: "not_found" };
    const { data: rows, error } = await admin.from("students").select("matric_number, gender")
      .or(`matric_number.eq.${key},utme_reg_no.eq.${key}`).limit(1);
    if (error) return { ok: false, reason: "error" };
    const st = rows?.[0];
    if (!st) return { ok: false, reason: "not_found" };
    if (st.gender === "male" || st.gender === "female") return st.gender === data.gender ? { ok: true } : { ok: false, reason: "already_set" };
    const { error: e2 } = await admin.from("students").update({ gender: data.gender, updated_at: new Date().toISOString() })
      .eq("matric_number", st.matric_number);
    return e2 ? { ok: false, reason: "error" } : { ok: true };
  });

export const LEVELS = ["100", "200", "300", "400", "500", "600"] as const;

/** Same idea for the level: only fills a level that's missing. */
export const setMyLevel = createServerFn({ method: "POST" })
  .validator((d: unknown) => z.object({
    id: z.string().trim().min(5).max(40),
    level: z.enum(LEVELS),
  }).parse(d))
  .handler(async ({ data }): Promise<Result> => {
    let admin;
    try { admin = adminClient(); } catch { return { ok: false, reason: "not_configured" }; }
    const key = data.id.toUpperCase().replace(/\s+/g, "");
    if (!/^[A-Z0-9/.-]+$/.test(key)) return { ok: false, reason: "not_found" };
    const { data: rows, error } = await admin.from("students").select("matric_number, level")
      .or(`matric_number.eq.${key},utme_reg_no.eq.${key}`).limit(1);
    if (error) return { ok: false, reason: "error" };
    const st = rows?.[0];
    if (!st) return { ok: false, reason: "not_found" };
    const has = /\d{3}/.test(String(st.level ?? ""));
    if (has) return String(st.level).includes(data.level) ? { ok: true } : { ok: false, reason: "already_set" };
    const { error: e2 } = await admin.from("students").update({ level: data.level, updated_at: new Date().toISOString() })
      .eq("matric_number", st.matric_number);
    return e2 ? { ok: false, reason: "error" } : { ok: true };
  });
