/** Admin: is Attendly connected to its face server? (Lecturers only.) */
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { faceServerStatus, type FaceServerStatus } from "./face-call.server";
import { isLecturer } from "./lecturer-auth.server";
import { adminClient } from "./payments-adapters.server";

export type FaceServerHealth =
  | { ok: false; reason: "not_lecturer" }
  | (FaceServerStatus & {
      ok: true;
      /** Students with a saved server face; null if the database column isn't there yet. */
      enrolled: number | null;
      columnMissing: boolean;
    });

export const getFaceServerHealth = createServerFn({ method: "POST" })
  .validator((d: unknown) => z.object({ accessToken: z.string().min(20).max(4000) }).parse(d))
  .handler(async ({ data }): Promise<FaceServerHealth> => {
    if (!(await isLecturer(data.accessToken))) return { ok: false, reason: "not_lecturer" };
    const [status, count] = await Promise.all([
      faceServerStatus(),
      (async () => {
        try {
          const { count, error } = await adminClient().from("students")
            .select("matric_number", { count: "exact" }).not("face_embedding_sface", "is", null).limit(1);
          if (error) return { enrolled: null, columnMissing: /face_embedding_sface/.test(error.message ?? "") || error.code === "42703" };
          return { enrolled: count ?? 0, columnMissing: false };
        } catch { return { enrolled: null, columnMissing: false }; }
      })(),
    ]);
    return { ok: true, ...status, ...count };
  });
