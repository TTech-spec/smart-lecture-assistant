import type { ReactNode } from "react";
import { activeFlags, isAnywhereRecord } from "@/lib/attendance-store";

/** Page header used by the redesigned admin pages. */
export function PageHeader({ eyebrow, title, actions }: { eyebrow?: ReactNode; title: ReactNode; actions?: ReactNode }) {
  return (
    <div className="flex flex-wrap items-end gap-3">
      <div className="min-w-0 flex-grow">
        {eyebrow && <p className="text-[13px] text-muted-foreground">{eyebrow}</p>}
        <h1 className="mt-0.5 break-words font-display text-2xl font-semibold sm:text-[28px]">{title}</h1>
      </div>
      {actions && <div className="grid grid-cols-2 gap-2 sm:flex sm:flex-wrap [&>*]:min-w-0">{actions}</div>}
    </div>
  );
}

/** Raised surface: one step up from the page with a hairline border. */
export function Panel({ children, className = "" }: { children: ReactNode; className?: string }) {
  return <section className={`min-w-0 rounded-[18px] border border-[rgba(27,36,57,0.08)] bg-card p-5 shadow-[0_1px_3px_rgba(0,0,0,0.04)] ${className}`}>{children}</section>;
}

export function PanelTitle({ children, action }: { children: ReactNode; action?: ReactNode }) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
      <h2 className="min-w-0 text-[15px] font-semibold">{children}</h2>
      {action}
    </div>
  );
}

export function Stat({ label, value, hint, tone }: { label: string; value: ReactNode; hint?: ReactNode; tone?: "green" | "amber" }) {
  return (
    <div className="rounded-2xl border border-[rgba(27,36,57,0.08)] bg-card px-5 py-4">
      <p className="text-[13px] text-muted-foreground">{label}</p>
      <p className={`mt-1.5 font-display text-[30px] font-semibold leading-none ${tone === "amber" ? "text-amber-700 dark:text-amber-400" : ""}`}>{value}</p>
      {hint && <p className={`mt-1.5 text-xs ${tone === "green" ? "text-[#0f8a66]" : "text-muted-foreground"}`}>{hint}</p>}
    </div>
  );
}

export function StatusPill({ tone, children }: { tone: "green" | "amber" | "grey" | "red"; children: ReactNode }) {
  const cls = {
    green: "bg-[#e7f8f1] text-[#0b6b4f] dark:bg-emerald-900/30 dark:text-emerald-300",
    amber: "bg-[#fdf3e2] text-[#92400e] dark:bg-amber-900/30 dark:text-amber-300",
    grey: "bg-secondary text-muted-foreground",
    red: "bg-red-50 text-red-700 dark:bg-red-900/30 dark:text-red-300",
  }[tone];
  return <span className={`inline-flex rounded-full px-2 py-0.5 text-xs font-semibold ${cls}`}>{children}</span>;
}

export function Avatar({ src, name, size = 32 }: { src?: string | null; name: string; size?: number }) {
  if (src) return <img src={src} alt="" className="shrink-0 rounded-full object-cover" style={{ width: size, height: size }} />;
  const initials = name.split(/\s+/).map((p) => p[0]).filter(Boolean).slice(0, 2).join("").toUpperCase();
  return (
    <span className="flex shrink-0 items-center justify-center rounded-full bg-secondary text-[11px] font-semibold text-muted-foreground" style={{ width: size, height: size }}>
      {initials || "?"}
    </span>
  );
}

/** Human label + tone for a record's server flags. */
export function checkStatus(customFields: Record<string, unknown> | undefined, linkId?: string | null): { label: string; tone: "green" | "amber" | "grey" } {
  const f = activeFlags(customFields, linkId);
  if (customFields?.reviewed === "approved") return { label: "Approved", tone: "green" };
  if (customFields?.addedByLecturer) return { label: "Added by you", tone: "grey" };
  if (f.includes("borrowed_phone")) return { label: "Friend's phone", tone: "amber" };
  if (f.includes("matric_changed")) return { label: "Matric changed", tone: "amber" };
  if (/gps_too_still|gps_round|same_spot|on_pin|off_campus_net/.test(f)) return { label: "Suspicious location", tone: "amber" };
  if (f.includes("loc_far")) return { label: "Location unconfirmed", tone: "amber" };
  if (f.includes("gps_help") && !/face_mismatch|different_phone|no_face_check/.test(f)) return { label: "GPS help", tone: "green" };
  if (f.includes("srv_face_other")) return { label: "Looks like another student", tone: "amber" };
  if (f.includes("srv_face_no")) return { label: "Face server mismatch", tone: "amber" };
  if (f.includes("face_is_other_student")) return { label: "Looks like another student", tone: "amber" };
  if (f.includes("same_face_maybe")) return { label: "Face seen under another name", tone: "amber" };
  if (f.includes("face_mismatch")) return { label: "Face mismatch", tone: "amber" };
  if (f.includes("different_phone")) return { label: "Different phone", tone: "amber" };
  if (f.includes("no_face_check")) return { label: "No face check", tone: "amber" };
  if (f.includes("not_registered")) return { label: "Not registered", tone: "grey" };
  if (f.includes("loc_code")) return { label: "Room code used", tone: "grey" };
  if (customFields?.serverChecked) {
    const edited = Array.isArray(customFields?.edits) && (customFields.edits as unknown[]).length > 0;
    const where = isAnywhereRecord(linkId) ? " · anywhere" : "";
    return { label: (edited ? "Verified · edited" : "Verified") + where, tone: "green" };
  }
  return { label: "Unverified", tone: "grey" };
}

export const ATTEMPT_LABEL: Record<string, string> = {
  out_of_range: "Out of range",
  same_face: "Same face, different name",
  wrong_code: "Wrong class code",
  weak_gps: "Weak GPS",
  no_gps: "Location off",
  closed: "After closing",
  need_room_code: "Asked for room code",
};

/** Phones over this distance from the pin are refused outright (same number as gps-zones.sql) */
const FAR_M = 1500;

/**
 * Warnings for the lecturer when the pin on a link looks misplaced.
 * `records` and `attempts` must already be limited to one link.
 * Attempts are counted per phone: one student trying again and again is one phone.
 */
export function PinBanners({ records, attempts }: {
  records: { customFields?: Record<string, unknown> }[];
  attempts: { reason: string; detail?: string | null; deviceId?: string | null; matric?: string | null }[];
}) {
  const phones = (rows: typeof attempts) => new Set(rows.map((a) => a.deviceId || a.matric || "")).size;
  const asked = phones(attempts.filter((a) => a.reason === "need_room_code"))
    + records.filter((r) => /loc_code|loc_far/.test(String(r.customFields?.flags ?? ""))).length;
  // Only rows that logged a distance over 1.5 km: before gps-zones.sql is run,
  // "out_of_range" also covers phones just outside the circle
  const far = phones(attempts.filter((a) => a.reason === "out_of_range" && Number(a.detail) > FAR_M));
  const showAsked = asked >= Math.max(10, Math.ceil(records.length * 0.3));
  const showFar = far >= 5;
  if (!showAsked && !showFar) return null;
  const cls = "rounded-2xl border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900 dark:border-amber-700/50 dark:bg-amber-900/20 dark:text-amber-200";
  return (
    <div className="flex flex-col gap-2" role="status">
      {showFar && (
        <p className={cls}>
          <strong>{far} phones were placed over 1.5 km from your pin.</strong> The pin is probably wrong. Create a new link from the hall.
        </p>
      )}
      {showAsked && (
        <p className={cls}>
          <strong>{asked} students were asked for the room code.</strong> Your pin may be off. Keep the Projector screen open; next time place the pin on the hall.
        </p>
      )}
    </div>
  );
}

/** When the face server went live: check-ins before this never had a server check. */
const FACE_SERVER_SINCE = Date.parse("2026-12-06T19:32:00Z");

/**
 * Our face server's verdict on one check-in, for the Records page. Null for
 * check-ins from before the face server existed.
 */
export function serverFaceMark(r: { submittedAt: string; customFields?: Record<string, unknown> }): { label: string; short: string; tone: "green" | "amber" | "grey" } | null {
  const at = Date.parse(r.submittedAt);
  if (!Number.isFinite(at) || at < FACE_SERVER_SINCE) return null;
  const cf = r.customFields ?? {};
  const v = typeof cf.serverFace === "string" ? cf.serverFace : null;
  const score = cf.serverFaceScore != null && Number.isFinite(Number(cf.serverFaceScore)) ? Number(cf.serverFaceScore).toFixed(2) : null;
  switch (v) {
    case "match": return { label: `Matches${score ? ` (score ${score})` : ""}`, short: "Server ✓", tone: "green" };
    case "enrolled": return { label: "First check-in: face saved on the server", short: "Server: face saved", tone: "green" };
    case "mismatch": return { label: `Doesn't match${score ? ` (score ${score})` : ""}`, short: "Server ✗", tone: "amber" };
    case "face_exists": return { label: "Looks like another student's face", short: "Server: other student", tone: "amber" };
    case "noface": return { label: "No face found in the selfie", short: "Server: no face", tone: "amber" };
    case "not_enrolled": return { label: "No server face for this student yet (saved on a later matched check-in)", short: "Server: no face yet", tone: "grey" };
    case "unavailable": return { label: "The face server didn't answer (asleep, slow or not connected)", short: "Server: no answer", tone: "grey" };
    case null:
      return Date.now() - at < 2 * 60_000
        ? { label: "Checking…", short: "Server: checking", tone: "grey" }
        : { label: "No answer from the face server", short: "Server: no answer", tone: "grey" };
    default: return { label: v, short: `Server: ${v}`, tone: "grey" };
  }
}
