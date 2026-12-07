/**
 * Face detection, matching and liveness, all on the student's phone.
 * Models (~6 MB, plus ~6 MB for the stronger finder) are served from /models and cached by the browser.
 */
import type * as FaceApi from "@vladmandic/face-api";

type Api = typeof FaceApi;
let apiPromise: Promise<Api> | null = null;

export function loadFaceApi(): Promise<Api> {
  if (!apiPromise) {
    apiPromise = (async () => {
      const api = await import("@vladmandic/face-api");
      // GPU (WebGL) is several times faster than CPU on phones
      // (setBackend/ready exist in the bundled TensorFlow.js but aren't in face-api's types)
      const tf = api.tf as unknown as { setBackend?: (b: string) => Promise<boolean>; ready?: () => Promise<void> };
      try { await tf.setBackend?.("webgl"); } catch { /* fall back to default */ }
      await tf.ready?.();
      await Promise.all([
        api.nets.tinyFaceDetector.loadFromUri("/models"),
        api.nets.faceLandmark68TinyNet.loadFromUri("/models"),
        api.nets.faceRecognitionNet.loadFromUri("/models"),
      ]);
      // Warm-up: the first run compiles GPU shaders (1–3 s on phones).
      // Do it now, in the background, instead of on the student's first frame.
      try {
        const c = document.createElement("canvas");
        c.width = 160; c.height = 160;
        const ctx = c.getContext("2d")!;
        ctx.fillStyle = "#888"; ctx.fillRect(0, 0, 160, 160);
        for (const inputSize of [224, 320, 416]) {
          await api.detectSingleFace(c, new api.TinyFaceDetectorOptions({ inputSize })).withFaceLandmarks(true);
        }
        // The face-reading network too, so the first real reading isn't the slow one
        await api.computeFaceDescriptor(c);
      } catch { /* warm-up is best effort */ }
      return api;
    })();
    apiPromise.catch(() => { apiPromise = null; });
  }
  return apiPromise;
}

/**
 * The stronger face finder (about 6 MB more). Used when a face is saved or
 * confirmed, where getting it right matters more than speed. Check-in in class
 * keeps the fast one. Both feed the same face-reading network, so a face saved
 * with one still matches a scan made with the other.
 */
let strongPromise: Promise<boolean> | null = null;
export function loadStrongModels(): Promise<boolean> {
  if (!strongPromise) {
    strongPromise = (async () => {
      const api = await loadFaceApi();
      await Promise.all([
        api.nets.ssdMobilenetv1.loadFromUri("/models"),
        api.nets.faceLandmark68Net.loadFromUri("/models"),
      ]);
      try {
        const c = document.createElement("canvas");
        c.width = 160; c.height = 160;
        const ctx = c.getContext("2d")!;
        ctx.fillStyle = "#888"; ctx.fillRect(0, 0, 160, 160);
        await api.detectSingleFace(c, new api.SsdMobilenetv1Options({ minConfidence: 0.5 })).withFaceLandmarks();
      } catch { /* warm-up is best effort */ }
      return true;
    })();
    // Couldn't download: the scan carries on with the fast reader, and tries again next time
    strongPromise.catch(() => { strongPromise = null; });
  }
  return strongPromise;
}
/**
 * Off: on real phones the scan got stuck on "Looking for face" after the
 * stronger finder was added (its 6 MB of weights are too much for some phone
 * GPUs). Nothing below is downloaded or run while this is false.
 */
const STRONG_READER = false;
let strongReady = false;
let strongTrouble = 0;   // bad tries in a row with the stronger finder
let strongOff = false;   // this phone can't run it: use the fast reader

/** Switch TensorFlow to the CPU backend (slower, but works where the GPU path fails). */
export async function switchToCpuBackend(): Promise<void> {
  const api = await loadFaceApi();
  const tf = api.tf as unknown as { setBackend?: (b: string) => Promise<boolean>; ready?: () => Promise<void>; getBackend?: () => string };
  if (tf.getBackend?.() === "cpu") return;
  try { await tf.setBackend?.("cpu"); await tf.ready?.(); } catch { /* keep current backend */ }
}

/** Start downloading + warming up the face models early (no-op if already done). */
export function preloadFaceModels(opts: { strong?: boolean } = {}): void {
  if (typeof window === "undefined") return;
  loadFaceApi().catch(() => { /* retried when the scan starts */ });
  if (opts.strong && STRONG_READER) loadStrongModels().then(() => { strongReady = true; }, () => { /* fast reader is used instead */ });
}

export type FaceFrame = {
  descriptor: Float32Array;
  /** 0..1, how open the eyes are (eye aspect ratio); blinks dip below ~0.2 */
  eyeOpenness: number;
  /** Mouth height ÷ mouth width (outer lips): about 0.3–0.45 closed, 0.7+ wide open */
  mouthOpen: number;
  /** Nose-bridge-to-chin ÷ eye-corner-to-eye-corner: grows about 10%+ when the jaw drops */
  jawDrop: number;
  /** -1 (turned left) .. 0 (facing camera) .. 1 (turned right), from nose vs cheeks */
  yaw: number;
  /** Face box relative to the frame, 0..1 */
  box: { x: number; y: number; w: number; h: number };
  /** How sure the detector is that this is a face, 0..1 */
  score: number;
  /** Average light (0..255) on the face itself, before any brightening */
  faceLight: number;
};

/**
 * Copies the frame to a small canvas and, if it is dark, brightens it so the
 * detector can still find a face in a dim lecture hall. Also downsizes large
 * frames, which makes detection faster.
 */
let workCanvas: HTMLCanvasElement | null = null;
let lastLight = 128;
let lightCanvas: HTMLCanvasElement | null = null;
/** Average light (0..255) of the last frame looked at: low = a dark room. */
export function lastFrameLight(): number { return lastLight; }

/** Average light of one area of the camera frame (area given as 0..1 of the frame). */
function areaLight(source: HTMLVideoElement | HTMLCanvasElement, box: { x: number; y: number; w: number; h: number }): number {
  const sw = source instanceof HTMLVideoElement ? source.videoWidth : source.width;
  const sh = source instanceof HTMLVideoElement ? source.videoHeight : source.height;
  const c = (lightCanvas ??= document.createElement("canvas"));
  c.width = 16; c.height = 16;
  const g = c.getContext("2d", { willReadFrequently: true })!;
  // The middle of the face box: skin, not hair or background
  g.drawImage(source, (box.x + box.w * 0.2) * sw, (box.y + box.h * 0.2) * sh, Math.max(1, box.w * 0.6 * sw), Math.max(1, box.h * 0.6 * sh), 0, 0, 16, 16);
  const d = g.getImageData(0, 0, 16, 16).data;
  let sum = 0;
  for (let i = 0; i < d.length; i += 4) sum += 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
  return sum / (d.length / 4);
}
let probeCanvas: HTMLCanvasElement | null = null;
function prepareFrame(source: HTMLVideoElement | HTMLCanvasElement): HTMLCanvasElement {
  const sw = source instanceof HTMLVideoElement ? source.videoWidth : source.width;
  const sh = source instanceof HTMLVideoElement ? source.videoHeight : source.height;
  const w = Math.min(480, sw);
  const h = Math.round((sh / sw) * w);

  // Average brightness from a tiny 24×18 copy
  probeCanvas ??= document.createElement("canvas");
  probeCanvas.width = 24; probeCanvas.height = 18;
  const pctx = probeCanvas.getContext("2d", { willReadFrequently: true })!;
  pctx.drawImage(source, 0, 0, 24, 18);
  const px = pctx.getImageData(0, 0, 24, 18).data;
  let sum = 0;
  for (let i = 0; i < px.length; i += 4) sum += 0.299 * px[i] + 0.587 * px[i + 1] + 0.114 * px[i + 2];
  const mean = sum / (px.length / 4);
  lastLight = mean;

  workCanvas ??= document.createElement("canvas");
  workCanvas.width = w; workCanvas.height = h;
  const ctx = workCanvas.getContext("2d")!;
  // Aim for a mid-grey average; never darken, cap the boost at 4×
  const gain = mean < 110 ? Math.min(4, 120 / Math.max(mean, 8)) : 1;
  ctx.filter = gain > 1 ? `brightness(${gain.toFixed(2)}) contrast(1.15)` : "none";
  ctx.drawImage(source, 0, 0, w, h);
  ctx.filter = "none";
  return workCanvas;
}

/** Detect the single largest face; returns null when none is found. */
export async function analyseFace(
  source: HTMLVideoElement | HTMLCanvasElement,
  opts: { withDescriptor?: boolean; inputSize?: number; strong?: boolean } = {},
): Promise<FaceFrame | null> {
  const api = await loadFaceApi();
  const strong = Boolean(opts.strong && opts.withDescriptor && strongReady);
  // Small input = fast enough for live checks; the descriptor frame uses a
  // larger one for accuracy. A lower threshold copes with dim lecture halls.
  const frame = prepareFrame(source);
  const run = (inputSize: number) => {
    const task = api.detectSingleFace(frame, new api.TinyFaceDetectorOptions({ inputSize, scoreThreshold: 0.35 })).withFaceLandmarks(true);
    return opts.withDescriptor ? task.withFaceDescriptor() : task;
  };
  // Same search sizes for live checks and the fingerprint frame: a face the
  // live check found must also be found when the fingerprint is taken (the
  // fingerprint itself is read from the full-resolution face either way).
  // Fast size first; larger ones only when nothing was found.
  const sizes = opts.inputSize ? [opts.inputSize] : [224, 320, 416];
  let res = null;
  if (strong && !strongOff) {
    // The reading that gets saved: stronger finder and the full landmark model.
    // On some phones it finds nothing, fails, or takes far too long. The scan
    // must never get stuck on it: after two bad tries it is switched off for
    // this visit and the fast reader (below) carries on.
    const t0 = performance.now();
    try {
      res = await api.detectSingleFace(frame, new api.SsdMobilenetv1Options({ minConfidence: 0.5 })).withFaceLandmarks().withFaceDescriptor();
    } catch { res = null; }
    if (!res || performance.now() - t0 > 3500) { if (++strongTrouble >= 2) strongOff = true; }
    else strongTrouble = 0;
  }
  if (!res) {
    for (const size of sizes) {
      res = await run(size);
      if (res) break;
    }
  }
  if (!res) return null;

  const pts = res.landmarks.positions;
  const ear = (eye: FaceApi.Point[]) => {
    const d = (a: FaceApi.Point, b: FaceApi.Point) => Math.hypot(a.x - b.x, a.y - b.y);
    return (d(eye[1], eye[5]) + d(eye[2], eye[4])) / (2 * d(eye[0], eye[3]));
  };
  const eyeOpenness = (ear(res.landmarks.getLeftEye()) + ear(res.landmarks.getRightEye())) / 2;

  const dist = (a: FaceApi.Point, b: FaceApi.Point) => Math.hypot(a.x - b.x, a.y - b.y);
  const mouthOpen = dist(pts[51], pts[57]) / (dist(pts[48], pts[54]) || 1);
  const jawDrop = dist(pts[27], pts[8]) / (dist(pts[36], pts[45]) || 1);

  const nose = pts[30];
  const leftCheek = pts[2];
  const rightCheek = pts[14];
  const span = rightCheek.x - leftCheek.x || 1;
  const yaw = ((nose.x - leftCheek.x) / span - 0.5) * 2;

  const w = frame.width;
  const h = frame.height;
  const b = res.detection.box;
  const box = { x: b.x / w, y: b.y / h, w: b.width / w, h: b.height / h };
  let faceLight = 128;
  try { faceLight = areaLight(source, box); } catch { /* keep the neutral value */ }
  return {
    descriptor: "descriptor" in res ? (res as { descriptor: Float32Array }).descriptor : new Float32Array(0),
    eyeOpenness,
    mouthOpen,
    jawDrop,
    yaw,
    box,
    score: res.detection.score,
    faceLight,
  };
}

/** A full camera frame as a JPEG (longest side ≤ maxSide) for the face server. */
export function frameJpeg(source: HTMLVideoElement | HTMLCanvasElement, maxSide = 640): string {
  const w = source instanceof HTMLVideoElement ? source.videoWidth : source.width;
  const h = source instanceof HTMLVideoElement ? source.videoHeight : source.height;
  const k = Math.min(1, maxSide / Math.max(w, h || 1));
  const c = document.createElement("canvas");
  c.width = Math.max(1, Math.round(w * k)); c.height = Math.max(1, Math.round(h * k));
  c.getContext("2d")!.drawImage(source, 0, 0, c.width, c.height);
  return c.toDataURL("image/jpeg", 0.85);
}

/** Euclidean distance between two descriptors; < 0.5 is the same person. */
export function faceDistance(a: ArrayLike<number>, b: ArrayLike<number>): number {
  if (a.length !== b.length || a.length === 0) return 9;
  let s = 0;
  for (let i = 0; i < a.length; i++) s += (a[i] - b[i]) ** 2;
  return Math.sqrt(s);
}

/** Threshold used across the app: at or below = match. */
export const FACE_MATCH_THRESHOLD = 0.55;

/**
 * Small square JPEG of the face area for the lecturer's list.
 * The area is wider than the face, so on a close-up it reaches past the edge of
 * the camera frame. Only the part inside the frame is drawn: some iPhone
 * browsers draw nothing at all (a black picture) when asked for more.
 */
export function cropFacePhoto(source: HTMLVideoElement | HTMLCanvasElement, box: FaceFrame["box"], size = 160): string {
  const w = source instanceof HTMLVideoElement ? source.videoWidth : source.width;
  const h = source instanceof HTMLVideoElement ? source.videoHeight : source.height;
  const pad = 0.35;
  const cx = (box.x + box.w / 2) * w;
  const cy = (box.y + box.h / 2) * h;
  const side = Math.min(Math.max(box.w * w, box.h * h) * (1 + pad * 2), w, h) || Math.min(w, h);
  // Keep the square inside the frame: slide it back in rather than cut the face
  const sx = Math.min(Math.max(0, cx - side / 2), Math.max(0, w - side));
  const sy = Math.min(Math.max(0, cy - side / 2), Math.max(0, h - side));
  const c = document.createElement("canvas");
  c.width = size; c.height = size;
  const g = c.getContext("2d")!;
  g.fillStyle = "#9ca3af"; g.fillRect(0, 0, size, size);
  if (w > 0 && h > 0) g.drawImage(source, sx, sy, side, side, 0, 0, size, size);
  return c.toDataURL("image/jpeg", 0.75);
}
