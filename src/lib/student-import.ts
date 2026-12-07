/**
 * Student list import (from a Google Form / Sheet CSV) — runs in the lecturer's browser.
 *  - parseCsv: plain CSV, quoted cells, commas and line breaks inside quotes
 *  - guessColumns: finds each field from the heading wording
 *  - photoToFace: Drive link / file → small face photo + face fingerprint
 */
import { analyseFace, cropFacePhoto, faceDistance, loadFaceApi } from "./face";

/** The separator a spreadsheet export used: comma, semicolon (Excel in some regions) or tab. */
function detectDelimiter(text: string): string {
  const firstLines = text.split(/\r?\n/).slice(0, 5).join("\n");
  const count = (d: string) => firstLines.split(d).length - 1;
  const c = count(","), s = count(";"), tab = count("\t");
  if (tab > c && tab >= s) return "\t";
  if (s > c) return ";";
  return ",";
}

export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [], cell = "", q = false;
  const t = text.replace(/^\uFEFF/, "");
  const d = detectDelimiter(t);
  for (let i = 0; i < t.length; i++) {
    const c = t[i];
    if (q) {
      if (c === '"') { if (t[i + 1] === '"') { cell += '"'; i++; } else q = false; }
      else cell += c;
    } else if (c === '"') q = true;
    else if (c === d) { row.push(cell); cell = ""; }
    else if (c === "\n" || c === "\r") {
      if (c === "\r" && t[i + 1] === "\n") i++;
      row.push(cell); cell = "";
      if (row.some((x) => x.trim() !== "")) rows.push(row);
      row = [];
    } else cell += c;
  }
  row.push(cell);
  if (row.some((x) => x.trim() !== "")) rows.push(row);
  return rows;
}

export type FieldKey = "fullName" | "utme" | "matric" | "department" | "level" | "gender" | "whatsapp" | "hostel" | "nextOfKin" | "nextOfKinPhone" | "photo";

export const FIELDS: { key: FieldKey; label: string; required?: boolean }[] = [
  { key: "fullName", label: "Full name", required: true },
  { key: "utme", label: "UTME reg number", required: true },
  { key: "department", label: "Department" },
  { key: "whatsapp", label: "WhatsApp number" },
  { key: "hostel", label: "Hostel address" },
  { key: "nextOfKin", label: "Next of kin" },
  { key: "nextOfKinPhone", label: "Next of kin's number (optional)" },
  { key: "photo", label: "Passport photo (Drive link)" },
  { key: "level", label: "Level (optional)" },
  { key: "gender", label: "Gender (optional)" },
  { key: "matric", label: "Matric number (optional)" },
];

const has = (h: string, ...w: RegExp[]) => w.some((r) => r.test(h));

/** Pick the column for each field from the heading wording (−1 = none). */
export function guessColumns(headers: string[]): Record<FieldKey, number> {
  const h = headers.map((x) => x.toLowerCase().trim());
  const used = new Set<number>();
  const find = (test: (s: string) => boolean) => {
    const i = h.findIndex((s, idx) => !used.has(idx) && test(s));
    if (i >= 0) used.add(i);
    return i;
  };
  // Order matters: the next-of-kin number before next of kin, etc.
  const nokPhone = find((s) => has(s, /kin|\bnok\b/) && has(s, /phone|number|no\b|tel|contact|mobile/));
  const nok = find((s) => has(s, /kin|\bnok\b/));
  const utme = find((s) => has(s, /utme|jamb|reg(istration)?[\s._/-]*(no|num|#)|^reg\.?$|application\s*(no|num)|candidate\s*(no|num)/));
  const matric = find((s) => has(s, /matric|^mat[\s._/-]*(no|num)|student[\s._-]*(id|no|num)|^id\s*(no|num)?$/));
  const photo = find((s) => has(s, /passport|photo|picture|image|upload/));
  const whatsapp = find((s) => has(s, /whats\s*app|phone|mobile|tel/));
  const hostel = find((s) => has(s, /hostel|address|residen|lodge/));
  const dept = find((s) => has(s, /depart|dept|course of study|programme|program/));
  const level = find((s) => has(s, /^level|\blevel\b/));
  const gender = find((s) => has(s, /gender|\bsex\b/));
  const name = find((s) => has(s, /full\s*name|^name|surname|names/));
  return { fullName: name, utme, matric, department: dept, level, gender, whatsapp, hostel, nextOfKin: nok, nextOfKinPhone: nokPhone, photo };
}

/** Google Drive file id from any Drive link (open?id=, /file/d/<id>/, uc?id=). */
export function driveFileId(link: string): string | null {
  const s = link.trim();
  const m = s.match(/[?&]id=([A-Za-z0-9_-]{10,})/) || s.match(/\/d\/([A-Za-z0-9_-]{10,})/);
  return m ? m[1] : null;
}

export const cleanId = (s: string) => s.toUpperCase().replace(/\s+/g, "");

/** Bytes → something we can draw (photos, and the first page of a PDF). */
async function toCanvas(bytes: Uint8Array, contentType: string, name: string): Promise<HTMLCanvasElement> {
  const isPdf = /pdf/i.test(contentType) || /\.pdf$/i.test(name) || (bytes[0] === 0x25 && bytes[1] === 0x50 && bytes[2] === 0x44 && bytes[3] === 0x46);
  const c = document.createElement("canvas");
  if (isPdf) {
    const pdfjs = await import("pdfjs-dist");
    pdfjs.GlobalWorkerOptions.workerSrc = `https://cdnjs.cloudflare.com/ajax/libs/pdf.js/${pdfjs.version}/pdf.worker.min.mjs`;
    const doc = await pdfjs.getDocument({ data: bytes }).promise;
    const page = await doc.getPage(1);
    const vp0 = page.getViewport({ scale: 1 });
    const vp = page.getViewport({ scale: Math.min(3, 1400 / Math.max(vp0.width, vp0.height)) });
    c.width = Math.round(vp.width); c.height = Math.round(vp.height);
    await page.render({ canvasContext: c.getContext("2d")!, viewport: vp, canvas: c } as never).promise;
    return c;
  }
  const blob = new Blob([bytes as BlobPart], { type: contentType || "image/jpeg" });
  let bmp: ImageBitmap;
  try { bmp = await createImageBitmap(blob); }
  catch { throw new Error(/heic|heif/i.test(contentType + name) ? "iphone_heic" : "not_a_photo"); }
  const scale = Math.min(1, 1400 / Math.max(bmp.width, bmp.height));
  c.width = Math.round(bmp.width * scale); c.height = Math.round(bmp.height * scale);
  c.getContext("2d")!.drawImage(bmp, 0, 0, c.width, c.height);
  return c;
}

/** `descriptor` is empty when no face could be read: the photo is still kept so the lecturer sees it. */
export type FaceResult = { descriptor: number[]; photo: string; noFace?: boolean };

/** A passport file → small face photo + fingerprint. Throws a short reason if it isn't a picture at all. */
export async function photoToFace(bytes: Uint8Array, contentType: string, name: string): Promise<FaceResult> {
  await loadFaceApi();
  const c = await toCanvas(bytes, contentType, name);
  const f = await analyseFace(c, { withDescriptor: true });
  if (f && f.descriptor.length === 128) return { descriptor: Array.from(f.descriptor), photo: cropFacePhoto(c, f.box) };
  // No readable face: keep the picture (top-centre, where a passport face sits) without a fingerprint
  const side = Math.min(c.width, c.height);
  const box = { x: (c.width - side) / 2 / c.width, y: 0.05, w: side / c.width, h: Math.min(0.9, side / c.height) };
  return { descriptor: [], photo: cropFacePhoto(c, { x: box.x + box.w * 0.15, y: box.y, w: box.w * 0.7, h: box.h * 0.7 }), noFace: true };
}

export const PHOTO_PROBLEM: Record<string, string> = {
  no_link: "No photo link",
  not_shared: "Photo isn't shared (set the Drive folder to Anyone with the link)",
  not_found: "Photo not found in Drive",
  too_big: "Photo file is too big",
  iphone_heic: "iPhone HEIC photo — ask for a JPG",
  not_a_photo: "File isn't a photo or PDF",
  no_face: "Photo saved, but no clear face in it. Ask them to add their face (Check my profile or /face)",
  not_signed_in: "Sign in again",
  server_setup: "The server can't reach your database to download photos",
  error: "Couldn't download the photo",
};

// ── Finding the columns when the headings don't say ──────────────────────────
/** UTME / JAMB registration numbers: 10+ digits, usually ending in two letters (202412345678AB). */
export const looksLikeUtme = (v: string) => /^\d{8,14}[A-Z]{0,3}$/.test(cleanId(v));
/** Matric numbers: letters and digits split by slashes or dashes (CSC/2024/031, EKSU/21/0042, 21-0042). */
export const looksLikeMatric = (v: string) => {
  const s = cleanId(v);
  // A date or a time (1/1/2025, 2025-01-31, 10:42) is not a matric number
  if (/^\d{1,4}[/\-.]\d{1,2}[/\-.]\d{1,4}/.test(s) || /\d:\d\d/.test(s)) return false;
  return s.length >= 5 && s.length <= 30 && /\d/.test(s) && /[A-Z]/.test(s) && /[/\-]/.test(s) && !looksLikeUtme(s);
};

/** The column whose cells mostly look like `test` (−1 if none reaches half the rows). */
export function columnByContent(rows: string[][], test: (v: string) => boolean, skip: number[] = []): number {
  const sample = rows.slice(0, 50);
  if (!sample.length) return -1;
  const width = Math.max(...sample.map((r) => r.length));
  let best = -1, bestHits = 0;
  for (let c = 0; c < width; c++) {
    if (skip.includes(c)) continue;
    const hits = sample.filter((r) => r[c] && test(r[c].trim())).length;
    if (hits > bestHits) { best = c; bestHits = hits; }
  }
  return bestHits >= Math.max(1, Math.ceil(sample.length / 2)) ? best : -1;
}

/**
 * Spreadsheets from a department often start with a title or a blank line
 * before the headings. Returns the row that holds the headings: the first of
 * the top ten rows where `need` columns are recognised, else the first row.
 */
export function findHeaderRow(rows: string[][], need: FieldKey[]): number {
  for (let i = 0; i < Math.min(10, rows.length); i++) {
    const g = guessColumns(rows[i]);
    if (need.every((k) => g[k] >= 0)) return i;
  }
  // Otherwise: the row just above the first row of real data (−1 = the file has no headings)
  for (let i = 0; i < Math.min(10, rows.length); i++) {
    if (rows[i].some((v) => looksLikeUtme(v) || looksLikeMatric(v))) return i - 1;
  }
  return 0;
}

/** Headings + data rows, with each field's column guessed from headings, then from the numbers themselves. */
export function readTable(rows: string[][], need: FieldKey[]): { headerIndex: number; headers: string[]; body: string[][]; cols: Record<FieldKey, number> } {
  const headerIndex = findHeaderRow(rows, need);
  const width = Math.max(0, ...rows.slice(0, 20).map((r) => r.length));
  const headers = headerIndex >= 0 ? rows[headerIndex] : Array.from({ length: width }, (_, i) => `Column ${i + 1}`);
  const body = rows.slice(headerIndex + 1).filter((r) => r.some((v) => v.trim()));
  const cols = guessColumns(headers);
  // Only fill in by content the columns this upload needs: a wrong guess on an
  // optional column would quietly save the wrong data
  if (cols.utme < 0 && need.includes("utme")) cols.utme = columnByContent(body, looksLikeUtme, [cols.matric]);
  if (cols.matric < 0 && need.includes("matric")) cols.matric = columnByContent(body, looksLikeMatric, [cols.utme]);
  return { headerIndex, headers, body, cols };
}

export type PhotoIssue = "noface" | "dark" | "blurry" | "unsure";
export type PhotoCheck = { descriptor: number[] | null; issue: PhotoIssue | null; brightness: number; sharpness: number; score: number; agreement: number };

// Below these a face reading can't be trusted. Set from test photos: clear
// ones pass, blurred, tiny and very dark ones don't. The light level is kept
// low on purpose so darker skin in good light is never called a dark photo.
const MIN_BRIGHTNESS = 40;   // average light on the face, 0..255
const DIM = 60;              // a failed reading below this is put down to darkness
const MIN_SHARPNESS = 0.8;   // edge detail relative to the picture's contrast
const MIN_SCORE = 0.5;       // detector's confidence that it is a face
const SURE_SCORE = 0.75;     // at or above this, one look is enough
const MAX_DISAGREE = 0.45;   // two readings of the same photo further apart than this = can't confirm

/** Average light and edge detail of one area of a canvas. */
export function lightAndDetail(c: HTMLCanvasElement, x: number, y: number, w: number, h: number) {
  const n = 96;
  const t = document.createElement("canvas");
  t.width = n; t.height = n;
  const g = t.getContext("2d", { willReadFrequently: true })!;
  g.drawImage(c, x, y, Math.max(1, w), Math.max(1, h), 0, 0, n, n);
  const d = g.getImageData(0, 0, n, n).data;
  const grey = new Float32Array(n * n);
  let sum = 0;
  for (let i = 0; i < n * n; i++) { grey[i] = 0.299 * d[i * 4] + 0.587 * d[i * 4 + 1] + 0.114 * d[i * 4 + 2]; sum += grey[i]; }
  let m = 0, m2 = 0, k = 0;
  for (let yy = 1; yy < n - 1; yy++) for (let xx = 1; xx < n - 1; xx++) {
    const i = yy * n + xx;
    const l = grey[i - 1] + grey[i + 1] + grey[i - n] + grey[i + n] - 4 * grey[i];
    m += l; m2 += l * l; k++;
  }
  const mean = sum / (n * n);
  let v = 0;
  for (let i = 0; i < n * n; i++) v += (grey[i] - mean) ** 2;
  // Edge detail relative to the picture's own contrast, so a dim but sharp photo isn't called blurry
  return { brightness: mean, sharpness: (100 * (m2 / k - (m / k) ** 2)) / Math.max(v / (n * n), 1) };
}

/**
 * Check a photo that's already saved (a small face picture or a link): is
 * there a face, and is the picture light and sharp enough to trust the
 * reading? Drawn larger and with a margin, which helps the detector on tight
 * crops. `issue` says why the face can't be confirmed (null = fine).
 */
export async function checkSavedPhoto(src: string, opts: { needDescriptor?: boolean } = {}): Promise<PhotoCheck> {
  const need = opts.needDescriptor !== false;
  await loadFaceApi();
  const img = new Image();
  if (/^https?:/i.test(src)) img.crossOrigin = "anonymous";
  img.src = src;
  await img.decode();
  const side = 480;
  // Draw the photo on a grey square; `mirror` flips it, `inner` sets its size
  const draw = (inner: number, mirror: boolean) => {
    const k = inner / Math.max(img.naturalWidth, img.naturalHeight);
    const w = Math.round(img.naturalWidth * k), h = Math.round(img.naturalHeight * k);
    const ox = (side - w) / 2, oy = (side - h) / 2;
    const c = document.createElement("canvas");
    c.width = side; c.height = side;
    const g = c.getContext("2d")!;
    g.fillStyle = "#c8ccd0"; g.fillRect(0, 0, side, side);
    if (mirror) { g.translate(side, 0); g.scale(-1, 1); }
    g.drawImage(img, ox, oy, w, h);
    return { c, ox, oy, w, h };
  };
  const a = draw(340, false);
  // Reading the face itself is the slow part: skipped when only the picture's quality is wanted
  let f = await analyseFace(a.c, { withDescriptor: need });
  if (!f || (need && f.descriptor.length !== 128)) {
    const whole = lightAndDetail(a.c, a.ox, a.oy, a.w, a.h);
    return { descriptor: null, issue: whole.brightness < DIM ? "dark" : "noface", ...whole, score: 0, agreement: 9 };
  }
  // Measure the face itself, kept inside the picture (not the grey margin)
  const x0 = Math.max(a.ox, f.box.x * side), y0 = Math.max(a.oy, f.box.y * side);
  const x1 = Math.min(a.ox + a.w, (f.box.x + f.box.w) * side), y1 = Math.min(a.oy + a.h, (f.box.y + f.box.h) * side);
  const q = lightAndDetail(a.c, x0, y0, x1 - x0, y1 - y0);
  // Already dark or blurry: no need to look further
  if (q.brightness < MIN_BRIGHTNESS || q.sharpness < MIN_SHARPNESS) {
    return { descriptor: need ? Array.from(f.descriptor) : null, issue: q.brightness < MIN_BRIGHTNESS ? "dark" : "blurry", ...q, score: f.score, agreement: 9 };
  }
  // A face the detector is very sure of, in a light and sharp picture, is fine.
  // Only a borderline one is read a second time (mirrored, a little smaller):
  // a clear face reads the same both times; a doubtful one doesn't.
  let agreement = 0;
  if (f.score < SURE_SCORE) {
    if (f.descriptor.length !== 128) f = (await analyseFace(a.c, { withDescriptor: true })) ?? f;
    const f2 = await analyseFace(draw(290, true).c, { withDescriptor: true });
    agreement = f.descriptor.length === 128 && f2 && f2.descriptor.length === 128 ? faceDistance(f.descriptor, f2.descriptor) : 9;
  }
  const shaky = f.score < MIN_SCORE || agreement > MAX_DISAGREE;
  const issue: PhotoIssue | null = shaky && q.brightness < DIM ? "dark" : shaky ? "unsure" : null;
  return { descriptor: f.descriptor.length === 128 ? Array.from(f.descriptor) : null, issue, ...q, score: f.score, agreement };
}
