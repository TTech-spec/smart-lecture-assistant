/**
 * Nova "views": the AI plans a small answer screen (a table, list, chart or number) from the
 * lecturer's question, and the app runs that plan here, on the lecturer's own device.
 * The AI only ever sees the plan's vocabulary below, never student data.
 */
import { z } from "zod";
import type { AttendanceLink, AttendanceRecord, StudentProfile, TestConfig } from "./attendance-store";

export type NovaSource = "students" | "checkins" | "sessions" | "tests";
type FieldKind = "text" | "number" | "date" | "bool";

/** The only fields a view may read, per source. Nothing private (photos, phones, faces, devices) is here. */
export const VIEW_FIELDS: Record<NovaSource, Record<string, FieldKind>> = {
  students: {
    fullName: "text", matricNumber: "text", department: "text", level: "text", gender: "text", status: "text",
    createdAt: "date", source: "text", matricSource: "text", hasFace: "bool", faceSource: "text", needsMatric: "bool", hostel: "text",
  },
  checkins: {
    fullName: "text", matricNumber: "text", department: "text", level: "text", gender: "text", courseCode: "text",
    submittedAt: "date", distanceMeters: "number", status: "text",
  },
  sessions: { title: "text", courseCode: "text", createdAt: "date", expiresAt: "date", active: "bool", radius: "number" },
  tests: { title: "text", courseCode: "text", createdAt: "date", active: "bool", durationMinutes: "number", questionCount: "number" },
};

/** The date each source is ordered and charted by when the plan doesn't say. */
const DATE_FIELD: Record<NovaSource, string> = { students: "createdAt", checkins: "submittedAt", sessions: "createdAt", tests: "createdAt" };

export const DEFAULT_COLUMNS: Record<NovaSource, string[]> = {
  students: ["fullName", "matricNumber", "department", "level", "source", "hasFace"],
  checkins: ["fullName", "matricNumber", "courseCode", "submittedAt", "status"],
  sessions: ["title", "courseCode", "createdAt", "active"],
  tests: ["title", "courseCode", "questionCount", "active"],
};

export const FIELD_LABELS: Record<string, string> = {
  fullName: "Name", matricNumber: "Matric number", department: "Department", level: "Level", gender: "Gender",
  status: "Status", createdAt: "Added", source: "How they joined", matricSource: "Matric from", hasFace: "Face on file",
  faceSource: "Face from", needsMatric: "Needs matric", hostel: "Hostel", courseCode: "Course", submittedAt: "Checked in",
  distanceMeters: "Distance (m)", title: "Title", expiresAt: "Ends", active: "Running", radius: "Radius (m)",
  durationMinutes: "Minutes", questionCount: "Questions",
};

const nullish = <T extends z.ZodTypeAny>(t: T) => t.nullish().transform((v) => v ?? undefined);

export const NovaViewSchema = z.object({
  title: z.string().min(1).max(120),
  subtitle: nullish(z.string().max(200)),
  source: z.enum(["students", "checkins", "sessions", "tests"]),
  filters: z.array(z.object({
    field: z.string().max(40),
    op: z.enum(["eq", "neq", "contains", "gte", "lte", "isTrue", "isFalse", "within_days"]),
    value: nullish(z.union([z.string().max(200), z.number(), z.boolean()])),
  })).max(10).nullish().transform((v) => v ?? []),
  groupBy: nullish(z.string().max(40)),
  metric: nullish(z.enum(["count", "avg", "sum"])),
  metricField: nullish(z.string().max(40)),
  sort: nullish(z.object({ field: z.string().max(40), dir: z.enum(["asc", "desc"]) })),
  limit: nullish(z.number().int().min(1).max(500)),
  display: z.enum(["table", "list", "bar", "line", "pie", "number"]),
  columns: nullish(z.array(z.string().max(40)).max(12)),
});
export type NovaView = z.infer<typeof NovaViewSchema>;

export type ViewRow = Record<string, string | number | boolean | null>;
export type ViewResult =
  | { kind: "rows"; columns: string[]; rows: ViewRow[]; total: number; notes: string[] }
  | { kind: "groups"; groupBy: string; groups: { label: string; value: number }[]; notes: string[] }
  | { kind: "number"; value: number; notes: string[] };

/* ---------- Turning app data into plain rows (whitelisted fields only) ---------- */

export function studentRows(list: StudentProfile[]): ViewRow[] {
  return list.map((s) => ({
    fullName: s.fullName, matricNumber: s.matricNumber, department: s.department, level: s.level, gender: s.gender,
    status: s.status, createdAt: s.createdAt ?? null, source: s.source ?? "registered", matricSource: s.matricSource ?? null,
    hasFace: !!s.hasFace, faceSource: s.faceSource ?? null, needsMatric: !!s.needsMatric, hostel: s.hostel ?? null,
  }));
}

export function checkinRows(list: AttendanceRecord[], statusOf: (r: AttendanceRecord) => string): ViewRow[] {
  return list.map((r) => ({
    fullName: r.fullName, matricNumber: r.matricNumber, department: r.department, level: r.level, gender: r.gender,
    courseCode: r.courseCode, submittedAt: r.submittedAt, distanceMeters: r.distanceMeters, status: statusOf(r),
  }));
}

export function sessionRows(list: AttendanceLink[]): ViewRow[] {
  return list.filter((l) => (l.linkType ?? "attendance") === "attendance").map((l) => ({
    title: l.title, courseCode: l.courseCode, createdAt: l.createdAt, expiresAt: l.expiresAt, active: l.isActive, radius: l.anchorRadius ?? null,
  }));
}

export function testRows(list: TestConfig[]): ViewRow[] {
  return list.map((t) => ({
    title: t.title, courseCode: t.courseCode, createdAt: t.createdAt, active: t.isActive, durationMinutes: t.durationMinutes, questionCount: t.questions.length,
  }));
}

/* ---------- Running a view ---------- */

const DAY = 86_400_000;
const low = (v: unknown) => String(v ?? "").trim().toLowerCase();
const truthy = (v: unknown) => v === true || low(v) === "true" || low(v) === "yes";
const time = (v: unknown) => { const t = Date.parse(String(v ?? "")); return Number.isNaN(t) ? null : t; };

function compare(a: unknown, b: unknown, kind: FieldKind): number {
  if (kind === "number") return (Number(a) || 0) - (Number(b) || 0);
  if (kind === "date") return (time(a) ?? 0) - (time(b) ?? 0);
  if (kind === "bool") return Number(truthy(a)) - Number(truthy(b));
  return low(a).localeCompare(low(b), undefined, { numeric: true });
}

/** Runs a checked view over plain rows. Unknown fields are dropped (with a note), never trusted. */
export function runView(view: NovaView, data: ViewRow[], now = Date.now()): ViewResult {
  const fields = VIEW_FIELDS[view.source];
  const notes: string[] = [];
  const known = (f: string | undefined, what: string) => {
    if (!f) return undefined;
    if (fields[f]) return f;
    notes.push(`Ignored ${what} "${f}": not something I can read.`);
    return undefined;
  };

  let rows = data;
  for (const f of view.filters) {
    const field = known(f.field, "filter");
    if (!field) continue;
    const kind = fields[field];
    const needsValue = !["isTrue", "isFalse"].includes(f.op);
    if (needsValue && (f.value === undefined || f.value === "")) { notes.push(`Ignored a filter on "${field}": no value.`); continue; }
    if (f.op === "within_days" && (kind !== "date" || !(Number(f.value) > 0))) { notes.push(`Ignored a filter on "${field}": not a date range.`); continue; }
    rows = rows.filter((r) => {
      const v = r[field];
      switch (f.op) {
        case "eq": return kind === "bool" ? truthy(v) === truthy(f.value) : low(v) === low(f.value);
        case "neq": return kind === "bool" ? truthy(v) !== truthy(f.value) : low(v) !== low(f.value);
        case "contains": return low(v).includes(low(f.value));
        case "gte": return v != null && compare(v, f.value, kind) >= 0;
        case "lte": return v != null && compare(v, f.value, kind) <= 0;
        case "isTrue": return truthy(v);
        case "isFalse": return !truthy(v);
        case "within_days": { const t = time(v); return t != null && t >= now - Number(f.value) * DAY; }
      }
    });
  }

  const metric = view.metric ?? "count";
  let metricField = metric === "count" ? undefined : known(view.metricField ?? undefined, "number field");
  if (metricField && fields[metricField] !== "number") { notes.push(`Counted instead: "${metricField}" isn't a number.`); metricField = undefined; }
  const measure = (set: ViewRow[]) => {
    if (!metricField) return set.length;
    const nums = set.map((r) => Number(r[metricField!])).filter((n) => Number.isFinite(n));
    const sum = nums.reduce((a, b) => a + b, 0);
    return metric === "sum" ? sum : nums.length ? Math.round((sum / nums.length) * 10) / 10 : 0;
  };

  if (view.display === "number") return { kind: "number", value: measure(rows), notes };

  const chart = view.display === "bar" || view.display === "line" || view.display === "pie";
  let groupBy = known(view.groupBy ?? undefined, "grouping");
  if (!groupBy && chart) groupBy = DATE_FIELD[view.source];

  if (groupBy) {
    const byDay = fields[groupBy] === "date";
    const buckets = new Map<string, ViewRow[]>();
    for (const r of rows) {
      const v = r[groupBy];
      const t = byDay ? time(v) : null;
      const label = byDay ? (t == null ? "Unknown" : new Date(t).toISOString().slice(0, 10))
        : fields[groupBy] === "bool" ? (truthy(v) ? "Yes" : "No")
        : String(v ?? "").trim() || "Unknown";
      const b = buckets.get(label);
      if (b) b.push(r); else buckets.set(label, [r]);
    }
    let groups = [...buckets].map(([label, set]) => ({ label, value: measure(set) }));
    const byLabel = view.sort ? view.sort.field !== "value" : byDay;
    const dir = view.sort?.dir ?? (byLabel ? "asc" : "desc");
    groups.sort((a, b) => (byLabel ? a.label.localeCompare(b.label, undefined, { numeric: true }) : a.value - b.value) * (dir === "asc" ? 1 : -1));
    if (view.limit) groups = groups.slice(0, view.limit);
    return { kind: "groups", groupBy, groups, notes };
  }

  const sortField = view.sort && view.sort.field !== "value" ? known(view.sort.field, "sort") : undefined;
  const by = sortField ?? DATE_FIELD[view.source];
  const dir = sortField ? view.sort!.dir : "desc";
  rows = [...rows].sort((a, b) => compare(a[by], b[by], fields[by]) * (dir === "asc" ? 1 : -1));
  const total = rows.length;
  if (view.limit) rows = rows.slice(0, view.limit);
  let columns = (view.columns ?? []).map((c) => known(c, "column")).filter((c): c is string => !!c);
  if (!columns.length) columns = DEFAULT_COLUMNS[view.source];
  return { kind: "rows", columns, rows, total, notes };
}

const NOUN: Record<NovaSource, [string, string]> = {
  students: ["student", "students"], checkins: ["check-in", "check-ins"], sessions: ["class session", "class sessions"], tests: ["test", "tests"],
};

/** One short line Nova can say out loud about a result. */
export function viewSummary(view: NovaView, res: ViewResult): string {
  if (res.kind === "number") return `${view.title}: ${res.value.toLocaleString("en-GB")}.`;
  if (res.kind === "groups") {
    const top = res.groups[0];
    return top ? `${view.title}. ${top.label} leads with ${top.value.toLocaleString("en-GB")}.` : "Nothing matches that yet.";
  }
  if (!res.total) return "Nothing matches that yet.";
  const [one, many] = NOUN[view.source];
  return `Here ${res.total === 1 ? "is" : "are"} the ${res.total} ${res.total === 1 ? one : many}: ${view.title}.`;
}
