/**
 * Looks at a chosen profile picture on the phone, before the live scan: one
 * face, big enough, straight, facing the camera, light and sharp. A photo that
 * fails is turned away at once with the reason, so the student retakes it.
 * (The face server still decides whether the photo matches the live scan.)
 */
import { loadFaceApi } from "./face";
import { lightAndDetail } from "./student-import";

export type PhotoIssue = "no_face" | "many_faces" | "small_face" | "cut_off" | "tilted" | "turned" | "looking_down" | "expression" | "dark" | "blurry";

export const PHOTO_ISSUE: Record<PhotoIssue, string> = {
  no_face: "We can't see a face in this photo. Take a clear photo of your face, looking straight at the camera.",
  many_faces: "There is more than one person in this photo. Use a photo with only you in it.",
  small_face: "Your face is too small in this photo. Take a closer photo, from the shoulders up.",
  cut_off: "Part of your face is cut off. Take the photo again with your whole face inside the picture.",
  tilted: "Your head is tilted in this photo. Hold the phone upright, keep your head straight, and try again.",
  turned: "You're not facing the camera in this photo. Look straight at the camera and try again.",
  looking_down: "You're looking down in this photo. Hold the phone at eye level, look straight into the camera with your eyes open, and try again.",
  expression: "Use a plain face in your photo, like an ID card: mouth closed, both eyes open, face relaxed or a small smile. No funny faces or poses.",
  dark: "This photo is too dark. Face a window or a light and try again.",
  blurry: "This photo isn't clear. Hold the phone still, in good light, and try again.",
};

/** What the reader measured (kept for testing and tuning). */
export type PhotoMeasure = {
  faces: number;
  /** Face width ÷ the photo's shorter side */
  size: number;
  /** How far the face box runs past the photo's edge, as a share of the box */
  outside: number;
  /** Head tilt in degrees (0 = eyes level) */
  roll: number;
  /** -1..1, 0 = facing the camera */
  yaw: number;
  /** Eyes-to-nose ÷ nose-to-chin, measured down the face: grows when looking down, shrinks when looking up */
  pitch: number;
  /** How open the eyes are (height ÷ width): low when looking down or eyes closed */
  eyes: number;
  /** Gap between the lips ÷ mouth width: about 0 closed, larger when open */
  mouth: number;
  /** The less open eye ÷ the more open eye: well under 1 = a wink */
  wink: number;
  /** How plain the face is (0..1), and the strongest other expression */
  neutral: number; happy: number; odd: number; oddName: string;
  brightness: number;
  sharpness: number;
  score: number;
};

// Limits. Set from test photos: a normal straight portrait passes with room to
// spare; a head leaning over, a side view, a far-away or cropped face doesn't.
// The light level is kept low on purpose, so darker skin in good light is never called a dark photo.
// "Looking down" needs both signs together (eyes nearly shut AND the nose low on the face),
// so narrow eyes or a smile alone never fail a photo.
// Expression: a wide-open mouth, a wink, or a face the reader is all but certain isn't plain.
// An ordinary smile passes. The certainty asked for is high on purpose: the reader sometimes
// calls a calm face "sad", and a real student must never be locked out for their resting face.
export const LIMITS = { size: 0.22, outside: 0.12, roll: 10, yaw: 0.25, eyes: 0.24, pitch: 0.6, mouth: 0.28, wink: 0.6, odd: 0.95, plain: 0.05, brightness: 40, sharpness: 0.8 };

type Pt = { x: number; y: number };
const mid = (p: Pt[]) => ({ x: p.reduce((s, q) => s + q.x, 0) / p.length, y: p.reduce((s, q) => s + q.y, 0) / p.length });

let exprReady: Promise<boolean> | null = null;
/** The expression reader (small extra download); false if it can't be loaded. */
function loadExpressions(api: Awaited<ReturnType<typeof loadFaceApi>>): Promise<boolean> {
  exprReady ??= api.nets.faceExpressionNet.loadFromUri("/models").then(() => true, () => { exprReady = null; return false; });
  return exprReady;
}

export async function measurePhoto(src: string): Promise<PhotoMeasure | null> {
  const api = await loadFaceApi();
  const withExpr = await loadExpressions(api);
  const img = new Image();
  if (/^https?:/i.test(src)) img.crossOrigin = "anonymous"; // a saved picture's link: needed to read its pixels
  img.src = src;
  await img.decode();
  const W = img.naturalWidth, H = img.naturalHeight;
  // The photo on a grey square with a margin: the finder does better when a
  // face doesn't touch the edge.
  const side = 608;
  const look = async (inner: number, inputSize: number) => {
    const k = inner / Math.max(W, H);
    const w = Math.round(W * k), h = Math.round(H * k), ox = Math.round((side - w) / 2), oy = Math.round((side - h) / 2);
    const c = document.createElement("canvas");
    c.width = side; c.height = side;
    const g = c.getContext("2d")!;
    g.fillStyle = "#c8ccd0"; g.fillRect(0, 0, side, side);
    g.drawImage(img, ox, oy, w, h);
    const found = await api.detectAllFaces(c, new api.TinyFaceDetectorOptions({ inputSize, scoreThreshold: 0.4 })).withFaceLandmarks(true);
    return { c, w, h, ox, oy, found };
  };
  let v = await look(500, 416);
  if (!v.found.length) v = await look(420, 608);
  if (!v.found.length) v = await look(560, 320);
  if (!v.found.length) return null;

  const sorted = [...v.found].sort((a, b) => b.detection.box.area - a.detection.box.area);
  const main = sorted[0];
  const b = main.detection.box;
  // Other people: clearly a face, and not a tiny one far in the background
  const faces = sorted.filter((f) => f.detection.score >= 0.5 && f.detection.box.area >= 0.2 * b.area).length || 1;

  const over = Math.max(0, v.ox - b.x) + Math.max(0, b.x + b.width - (v.ox + v.w));
  const overY = Math.max(0, v.oy - b.y) + Math.max(0, b.y + b.height - (v.oy + v.h));
  const outside = Math.max(over / b.width, overY / b.height);

  const le = mid(main.landmarks.getLeftEye()), re = mid(main.landmarks.getRightEye());
  const roll = Math.abs(Math.atan2(re.y - le.y, re.x - le.x) * 180 / Math.PI);
  const pts = main.landmarks.positions;
  // Measured along the eye line, so a tilted head isn't mistaken for a turned one
  const ux = (re.x - le.x) / (Math.hypot(re.x - le.x, re.y - le.y) || 1), uy = (re.y - le.y) / (Math.hypot(re.x - le.x, re.y - le.y) || 1);
  const along = (p: Pt) => p.x * ux + p.y * uy;
  const span = along(pts[14]) - along(pts[2]) || 1;
  const yaw = ((along(pts[30]) - along(pts[2])) / span - 0.5) * 2;

  const down = (p: Pt) => -p.x * uy + p.y * ux;
  const eyes = (down(le) + down(re)) / 2;
  const pitch = (down(pts[30]) - eyes) / (down(pts[8]) - down(pts[30]) || 1);

  const ear = (e: Pt[]) => (Math.hypot(e[1].x - e[5].x, e[1].y - e[5].y) + Math.hypot(e[2].x - e[4].x, e[2].y - e[4].y)) / (2 * Math.hypot(e[0].x - e[3].x, e[0].y - e[3].y) || 1);
  const eyesOpen = (ear(main.landmarks.getLeftEye()) + ear(main.landmarks.getRightEye())) / 2;

  const gap = (a: number, c: number) => Math.hypot(pts[a].x - pts[c].x, pts[a].y - pts[c].y);
  const mouth = (gap(61, 67) + gap(62, 66) + gap(63, 65)) / (3 * (gap(60, 64) || 1));
  const eL = ear(main.landmarks.getLeftEye()), eR = ear(main.landmarks.getRightEye());
  const wink = Math.min(eL, eR) / (Math.max(eL, eR) || 1);
  let neutral = 1, happy = 0, odd = 0, oddName = "";
  if (withExpr) {
    try {
      // Read from the face itself, cut out with a little room around it
      const m = 0.15, fx = Math.max(0, b.x - b.width * m), fy = Math.max(0, b.y - b.height * m);
      const fw = Math.min(side - fx, b.width * (1 + 2 * m)), fh = Math.min(side - fy, b.height * (1 + 2 * m));
      const fc = document.createElement("canvas"); fc.width = Math.round(fw); fc.height = Math.round(fh);
      fc.getContext("2d")!.drawImage(v.c, fx, fy, fw, fh, 0, 0, fc.width, fc.height);
      // Read twice, the second time mirrored, and averaged: one reading alone can be wrong
      const flip = document.createElement("canvas"); flip.width = fc.width; flip.height = fc.height;
      const fg = flip.getContext("2d")!; fg.translate(fc.width, 0); fg.scale(-1, 1); fg.drawImage(fc, 0, 0);
      const e1 = (await api.nets.faceExpressionNet.predictExpressions(fc)) as unknown as Record<string, number>;
      const e2 = (await api.nets.faceExpressionNet.predictExpressions(flip)) as unknown as Record<string, number>;
      const e = (k: string) => ((e1[k] ?? 0) + (e2[k] ?? 0)) / 2;
      neutral = e("neutral"); happy = e("happy");
      for (const k of ["surprised", "angry", "disgusted", "fearful", "sad"]) if (e(k) > odd) { odd = e(k); oddName = k; }
    } catch { /* keep the plain values: the other checks still apply */ }
  }

  const x0 = Math.max(v.ox, b.x), y0 = Math.max(v.oy, b.y);
  const x1 = Math.min(v.ox + v.w, b.x + b.width), y1 = Math.min(v.oy + v.h, b.y + b.height);
  const q = lightAndDetail(v.c, x0, y0, x1 - x0, y1 - y0);
  return { faces, size: b.width / Math.min(v.w, v.h), outside, roll, yaw, pitch, eyes: eyesOpen, mouth, wink, neutral, happy, odd, oddName, brightness: q.brightness, sharpness: q.sharpness, score: main.detection.score };
}

export function judgePhoto(m: PhotoMeasure | null): PhotoIssue | null {
  if (!m) return "no_face";
  if (m.faces > 1) return "many_faces";
  if (m.outside > LIMITS.outside) return "cut_off";
  if (m.size < LIMITS.size) return "small_face";
  if (m.brightness < LIMITS.brightness) return "dark";
  if (m.roll > LIMITS.roll) return "tilted";
  if (Math.abs(m.yaw) > LIMITS.yaw) return "turned";
  if (m.eyes < LIMITS.eyes && m.pitch > LIMITS.pitch) return "looking_down";
  if (m.mouth > LIMITS.mouth || m.wink < LIMITS.wink || (m.odd >= LIMITS.odd && m.neutral < LIMITS.plain)) return "expression";
  if (m.sharpness < LIMITS.sharpness) return "blurry";
  return null;
}

/**
 * The reason this photo can't be used, null when it's fine, or "unchecked"
 * when the reader couldn't run. An unchecked photo is NOT accepted: the same
 * reader does the live scan, so a phone that can't run it can't go on anyway.
 */
export async function checkPhotoQuality(src: string): Promise<PhotoIssue | "unchecked" | null> {
  const slow = new Promise<"slow">((res) => setTimeout(() => res("slow"), 45_000));
  let m: PhotoMeasure | null | "slow";
  try { m = await Promise.race([measurePhoto(src), slow]); } catch { return "unchecked"; }
  return m === "slow" ? "unchecked" : judgePhoto(m);
}
