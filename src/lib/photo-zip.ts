/**
 * Passport photos from a zip (Google Drive → folder → Download) or loose files,
 * matched to students by the name in each file name.
 *
 * Google Forms names uploads "<original name> - <respondent name>.<ext>", so the
 * part after the last " - " is usually the student's name. A UTME or matric
 * number anywhere in the file name wins over the name.
 *
 * Zips are read lazily from the File (central directory first, one photo at a
 * time), so a 1–2 GB Drive zip never sits in memory all at once.
 */
import { inflateSync } from "fflate";

export type PhotoEntry = {
  /** Path inside the zip, or the file name. Unique within one pick. */
  key: string;
  /** File name only, no folders. */
  name: string;
  type: string;
  size: number;
  load: () => Promise<Uint8Array>;
};

const PHOTO_EXT = /\.(jpe?g|jfif|png|webp|gif|bmp|heic|heif|pdf)$/i;

export function mimeOf(name: string): string {
  const e = name.toLowerCase().split(".").pop() ?? "";
  if (e === "jpg" || e === "jpeg" || e === "jfif") return "image/jpeg";
  if (e === "pdf") return "application/pdf";
  if (e === "heic" || e === "heif") return "image/heic";
  return `image/${e}`;
}

const isJunk = (path: string) => /(^|\/)(__MACOSX|\.)/.test(path) || /(^|\/)(thumbs\.db|desktop\.ini)$/i.test(path);

/** Turn the picked files (zips, photos, PDFs) into photo entries. */
export async function readPicked(files: File[]): Promise<{ entries: PhotoEntry[]; skipped: number; badZips: string[] }> {
  const entries: PhotoEntry[] = [];
  const badZips: string[] = [];
  let skipped = 0;
  const seen = new Set<string>();
  const add = (e: PhotoEntry) => {
    let key = e.key, n = 2;
    while (seen.has(key)) key = `${e.key} (${n++})`;
    seen.add(key);
    entries.push({ ...e, key });
  };
  for (const f of files) {
    if (/\.zip$/i.test(f.name) || /zip/i.test(f.type)) {
      try {
        const list = await listZip(f);
        for (const z of list) {
          if (z.dir || isJunk(z.path)) continue;
          if (!PHOTO_EXT.test(z.path)) { skipped++; continue; }
          const name = z.path.split("/").pop()!;
          add({ key: z.path, name, type: mimeOf(name), size: z.size, load: z.load });
        }
      } catch {
        badZips.push(f.name);
      }
    } else if (PHOTO_EXT.test(f.name) || /^image\//.test(f.type)) {
      const path = (f as File & { webkitRelativePath?: string }).webkitRelativePath || f.name;
      if (isJunk(path)) continue;
      add({ key: path, name: f.name, type: f.type || mimeOf(f.name), size: f.size, load: async () => new Uint8Array(await f.arrayBuffer()) });
    } else {
      skipped++;
    }
  }
  return { entries, skipped, badZips };
}

// ── Zip reading (stored + deflate, zip64 aware) ──────────────────────────────

type ZipItem = { path: string; dir: boolean; size: number; load: () => Promise<Uint8Array> };

const u16 = (b: Uint8Array, o: number) => b[o] | (b[o + 1] << 8);
const u32 = (b: Uint8Array, o: number) => (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0;
const u64 = (b: Uint8Array, o: number) => u32(b, o) + u32(b, o + 4) * 2 ** 32;
const slice = async (f: Blob, start: number, end: number) => new Uint8Array(await f.slice(start, end).arrayBuffer());

export async function listZip(f: Blob): Promise<ZipItem[]> {
  // End of central directory: in the last 22 + 65535 bytes
  const tailStart = Math.max(0, f.size - 22 - 65535);
  const tail = await slice(f, tailStart, f.size);
  let eocd = -1;
  for (let i = tail.length - 22; i >= 0; i--) {
    if (tail[i] === 0x50 && tail[i + 1] === 0x4b && tail[i + 2] === 0x05 && tail[i + 3] === 0x06) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error("not_a_zip");
  let count = u16(tail, eocd + 10);
  let cdSize = u32(tail, eocd + 12);
  let cdOffset = u32(tail, eocd + 16);
  // Zip64: the locator sits just before the normal end record
  if (count === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) {
    const loc = eocd - 20;
    if (loc >= 0 && u32(tail, loc) === 0x07064b50) {
      const z64At = u64(tail, loc + 8);
      const z = await slice(f, z64At, z64At + 56);
      if (u32(z, 0) === 0x06064b50) { count = u64(z, 32); cdSize = u64(z, 40); cdOffset = u64(z, 48); }
    }
  }
  const cd = await slice(f, cdOffset, cdOffset + cdSize);
  const out: ZipItem[] = [];
  const utf8 = new TextDecoder("utf-8");
  let p = 0;
  for (let n = 0; n < count && p + 46 <= cd.length; n++) {
    if (u32(cd, p) !== 0x02014b50) break;
    const method = u16(cd, p + 10);
    let csize = u32(cd, p + 20);
    let usize = u32(cd, p + 24);
    const nameLen = u16(cd, p + 28), extraLen = u16(cd, p + 30), commentLen = u16(cd, p + 32);
    let local = u32(cd, p + 42);
    const path = utf8.decode(cd.subarray(p + 46, p + 46 + nameLen)).replace(/\\/g, "/");
    // Zip64 sizes / offset live in extra field 0x0001, in this order, only when maxed out
    let x = p + 46 + nameLen;
    const xEnd = x + extraLen;
    while (x + 4 <= xEnd) {
      const id = u16(cd, x), len = u16(cd, x + 2);
      if (id === 0x0001) {
        let q = x + 4;
        if (usize === 0xffffffff) { usize = u64(cd, q); q += 8; }
        if (csize === 0xffffffff) { csize = u64(cd, q); q += 8; }
        if (local === 0xffffffff) { local = u64(cd, q); }
      }
      x += 4 + len;
    }
    p = xEnd + commentLen;
    const dir = path.endsWith("/");
    out.push({
      path, dir, size: usize,
      load: async () => {
        const h = await slice(f, local, local + 30);
        if (u32(h, 0) !== 0x04034b50) throw new Error("not_a_photo");
        const start = local + 30 + u16(h, 26) + u16(h, 28);
        const data = await slice(f, start, start + csize);
        if (method === 0) return data;
        if (method === 8) return inflateSync(data, { out: new Uint8Array(usize) });
        throw new Error("not_a_photo");
      },
    });
  }
  return out;
}

// ── Matching a file name to a student ────────────────────────────────────────

export type Candidate = { matric: string; fullName: string; utme?: string | null };
export type Match =
  | { kind: "matched"; matric: string; by: "number" | "name" }
  | { kind: "unsure"; options: string[] }   // matric numbers, best first
  | { kind: "none" };

const norm = (s: string) => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
const words = (s: string) => norm(s).split(/[^a-z]+/).filter((w) => w.length >= 2);
const digitsLetters = (s: string) => s.toUpperCase().replace(/[^A-Z0-9]/g, "");

/** "IMG_2041 - Adewale Ojo.jpg" → "Adewale Ojo". Without " - ", the whole name. */
export function personInFileName(fileName: string): string {
  const base = fileName.split("/").pop()!.replace(/\.[a-z0-9]{2,5}$/i, "").replace(/ \(\d+\)$/, "");
  const i = base.lastIndexOf(" - ");
  return (i >= 0 ? base.slice(i + 3) : base).trim();
}

export type Matcher = (fileName: string) => Match;

export function makeMatcher(students: Candidate[]): Matcher {
  const people = students.map((s) => ({
    matric: s.matric,
    words: [...new Set(words(s.fullName))],
    ids: [s.utme, s.matric].filter(Boolean).map((v) => digitsLetters(v!)).filter((v) => v.length >= 6 && /\d{4}/.test(v)),
  }));
  return (fileName: string) => {
    // 1. A UTME or matric number in the file name
    const flat = digitsLetters(fileName);
    const byId = people.filter((p) => p.ids.some((id) => flat.includes(id)));
    if (byId.length === 1) return { kind: "matched", matric: byId[0].matric, by: "number" };
    // 2. Name words. Joined words also catch "adewaleojo" from an email-style name.
    const who = personInFileName(fileName);
    const fw = new Set(words(who));
    const joined = [...fw].join("");
    if (fw.size === 0) return { kind: "none" };
    const scored = people
      .map((p) => {
        const hit = p.words.filter((w) => fw.has(w) || (w.length >= 3 && joined.includes(w))).length;
        // Ties on hits go to the name with fewer extra words
        return { p, hit, fit: p.words.length ? hit / p.words.length : 0 };
      })
      .filter((s) => s.hit > 0)
      .sort((a, b) => b.hit - a.hit || b.fit - a.fit);
    if (!scored.length) return { kind: "none" };
    const [a, b] = scored;
    const clear = a.hit >= 2 && (!b || b.hit < a.hit || (b.fit < a.fit && a.fit === 1));
    if (clear) return { kind: "matched", matric: a.p.matric, by: "name" };
    return { kind: "unsure", options: scored.slice(0, 6).map((s) => s.p.matric) };
  };
}
