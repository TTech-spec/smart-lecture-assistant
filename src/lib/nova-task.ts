/**
 * What Nova can do for a lecturer, as a small fixed list of task kinds.
 * The AI (src/lib/ai-server.ts planNovaTask) and the offline keyword reader
 * below both produce one of these; nothing else can ever be run.
 */
import { z } from "zod";
import { AI_PAGES } from "./ai-app-guide";

export type NovaTask =
  | { kind: "start_attendance"; course?: string; title?: string; minutes?: number; location?: "here" | "anywhere" }
  | { kind: "end_attendance" }
  | { kind: "start_test"; testId: string }
  | { kind: "stop_test"; testId: string }
  | { kind: "notify"; title?: string; body?: string }
  | { kind: "analytics"; question: string }
  | { kind: "open_page"; page: string }
  | { kind: "refused"; reason: string; page?: string }
  | { kind: "unknown" };

const pagePath = z.enum(AI_PAGES.map((p) => p.path) as [string, ...string[]]);

const Schema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("start_attendance"),
    course: z.string().max(40).regex(/^[A-Za-z]{2,4}\s?\d{3}[A-Za-z]?$/).optional(),
    title: z.string().max(120).optional(),
    minutes: z.number().int().min(5).max(180).optional(),
    location: z.enum(["here", "anywhere"]).optional(),
  }),
  z.object({ kind: z.literal("end_attendance") }),
  z.object({ kind: z.literal("start_test"), testId: z.string().max(80) }),
  z.object({ kind: z.literal("stop_test"), testId: z.string().max(80) }),
  z.object({ kind: z.literal("notify"), title: z.string().max(120).optional(), body: z.string().max(400).optional() }),
  z.object({ kind: z.literal("analytics"), question: z.string().min(1).max(500) }),
  z.object({ kind: z.literal("open_page"), page: pagePath }),
  z.object({ kind: z.literal("refused"), reason: z.string().max(300), page: pagePath.optional() }),
  z.object({ kind: z.literal("unknown") }),
]);

/** Turns whatever the model replied into a safe task. Anything off-schema is "unknown". */
export function parseNovaTask(raw: unknown, testIds: string[]): NovaTask {
  let v = raw;
  if (typeof v === "string") {
    const m = v.match(/\{[\s\S]*\}/);
    try { v = m ? JSON.parse(m[0]) : null; } catch { v = null; }
  }
  if (v && typeof v === "object") {
    // The model sometimes sends null for an empty optional field
    v = Object.fromEntries(Object.entries(v as Record<string, unknown>).filter(([, x]) => x !== null && x !== ""));
  }
  const r = Schema.safeParse(v);
  if (!r.success) return { kind: "unknown" };
  const t = r.data as NovaTask;
  if ((t.kind === "start_test" || t.kind === "stop_test") && !testIds.includes(t.testId)) return { kind: "unknown" };
  if (t.kind === "start_attendance" && t.course) return { ...t, course: t.course.toUpperCase() };
  return t;
}

/** Where a lecturer does a refused job themselves. */
export function refusedPage(text: string): string {
  const s = text.toLowerCase();
  if (/password|email/.test(s)) return "/admin/manage";
  if (/student/.test(s) && !/record|present|attendance/.test(s)) return "/admin/students";
  if (/link/.test(s)) return "/admin/links";
  if (/test/.test(s)) return "/admin/manage";
  return "/admin/records";
}

/**
 * A spoken answer to "Shall I?". Only a whole, plain yes runs the task; a clear
 * no cancels; anything else ("okay", "not sure", "when does it start") is unclear.
 */
export function voiceConfirm(t: string): "yes" | "no" | "unclear" {
  const s = t.trim().toLowerCase().replace(/[.!?,;:\s]+$/, "").replace(/\s+/g, " ");
  if (/^(yes|yeah|yep|yes please|do it|go ahead|confirm|yes do it|yes go ahead|yes start( it)?|yes end( it)?)$/.test(s)) return "yes";
  if (/^(no|nope|cancel|stop|don't|do not|wait|hold on)\b/.test(s)) return "no";
  return "unclear";
}

const TITLE_SKIP = new Set(["the", "a", "an", "test", "quiz", "my", "for", "now", "please"]);
const words = (x: string) => x.toLowerCase().split(/[^a-z0-9]+/).filter((w) => w && !TITLE_SKIP.has(w));

/** The one test whose title holds every word the lecturer named, or null. */
function matchTest(name: string, tests: { id: string; title: string }[]): string | null {
  const want = words(name);
  if (!want.length) return null;
  const hits = tests.filter((t) => { const have = new Set(words(t.title)); return want.every((w) => have.has(w)); });
  return hits.length === 1 ? hits[0].id : null;
}

/** Offline reading of what the lecturer asked, used when the AI isn't available. */
export function keywordTask(text: string, tests: { id: string; title: string }[] = []): NovaTask {
  const s = text.toLowerCase();
  if (/\b(delete|remove|erase|wipe|clear|reset)\b|\bmark\b.*\bpresent\b|\bpassword\b|\b(change|edit)\b.*\brecords?\b/.test(s)) {
    return { kind: "refused", reason: "Deleting things, changing records, marking students present and changing passwords are left to you.", page: refusedPage(s) };
  }
  if (/\b(send|draft|write|make)\b.*\b(notice|notification|reminder|announcement)s?\b|\b(notify|remind)\b|\btell\s+(?:the\s+|my\s+|all\s+)?students\b/.test(s)) {
    const body = (text.match(/\bthat\s+(.+)$/i)?.[1] ?? text.match(/\btell\s+(?:the\s+|my\s+|all\s+)?students\s+(.+)$/i)?.[1] ?? "").trim().slice(0, 400);
    return { kind: "notify", ...(body ? { body } : {}) };
  }
  if (/\b(test|quiz)\b/.test(s)) {
    const on = s.match(/\b(?:activate|turn on|start|open)\s+(.+?)[.!?]*$/);
    const off = s.match(/\b(?:deactivate|turn off|stop|close|end)\s+(.+?)[.!?]*$/);
    const id = on ? matchTest(on[1], tests) : off ? matchTest(off[1], tests) : null;
    if (id) return { kind: on ? "start_test" : "stop_test", testId: id };
  }
  if (/\b(end|close|stop|finish)\b.*\b(attendance|check-?in|class)\b/.test(s)) return { kind: "end_attendance" };
  if (/\b(start|create|open|begin|new|take)\b.*\b(attendance|check-?in|class)\b/.test(s)) {
    const course = text.match(/[A-Z]{3}\s?\d{3}/i)?.[0];
    const mins = text.match(/(\d+)\s*(min|minute)/i)?.[1];
    const n = mins ? Number(mins) : undefined;
    return {
      kind: "start_attendance",
      ...(course ? { course: course.toUpperCase() } : {}),
      ...(n && n >= 5 && n <= 180 ? { minutes: n } : {}),
      ...(/\b(anywhere|online|remote)\b/.test(s) ? { location: "anywhere" as const } : {}),
    };
  }
  const go = s.match(/\b(?:go to|open|take me to|show me)\s+(?:the\s+)?(.+?)\s*(?:page)?[.!?]*$/);
  if (go) {
    const page = AI_PAGES.find((p) => p.label.toLowerCase() === go[1] || p.label.toLowerCase().split(/\s|&/)[0] === go[1].split(/\s/)[0]);
    if (page) return { kind: "open_page", page: page.path };
  }
  return { kind: "analytics", question: text };
}
