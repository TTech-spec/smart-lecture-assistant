/** Profile pictures: shared by the phone and the server (no secrets here). */

export type PhotoReject =
  | "no_face_photo" | "many_faces_photo" | "small_face_photo" | "unclear_photo"
  | "no_face_scan" | "no_match" | "not_you" | "face_exists"
  | "server_busy" | "wrong_phone" | "no_face_on_file" | "not_found" | "too_many" | "not_configured" | "error";

/** What the student is told, and what they should do next. */
export const REJECT: Record<PhotoReject, { text: string; next: "photo" | "scan" | "wait" | "stop" }> = {
  no_face_photo: { text: "We couldn't find a face in your photo. Take a clear photo of your face, looking at the camera.", next: "photo" },
  many_faces_photo: { text: "Your photo has more than one face. Take a photo with only you in it.", next: "photo" },
  small_face_photo: { text: "Your face is too small in the photo. Take a closer photo, from the shoulders up.", next: "photo" },
  unclear_photo: { text: "Your photo isn't clear enough. Take a sharper, brighter photo of your face.", next: "photo" },
  no_face_scan: { text: "We couldn't read your face in the live scan. Scan again in good light, facing the camera.", next: "scan" },
  no_match: { text: "Your photo doesn't look like the person in the live scan. Take the photo again, facing the camera.", next: "photo" },
  not_you: { text: "The live scan doesn't match the face registered for this number. Scan again yourself, in good light, facing the camera.", next: "scan" },
  face_exists: { text: "This face is already registered to another student. If that's a mistake, tell your lecturer.", next: "stop" },
  server_busy: { text: "The photo checker is starting up. Wait a minute, then try again.", next: "wait" },
  wrong_phone: { text: "Use the phone you registered with. If you changed phones, ask your lecturer to reset it.", next: "stop" },
  no_face_on_file: { text: "Your face isn't registered for this number yet. Add your face first, then your profile picture.", next: "stop" },
  not_found: { text: "We can't find that number. Register first, then add your photo.", next: "stop" },
  too_many: { text: "You've tried many times in the last hour. Take a short break, then try again.", next: "wait" },
  not_configured: { text: "Profile pictures aren't set up yet. Tell your lecturer.", next: "wait" },
  error: { text: "Something went wrong. Check your internet and try again.", next: "wait" },
};

/**
 * Where a student's picture is stored. The UTME number never changes, so it
 * comes first when there is one; the matric number is the second place looked.
 */
export function photoKeys(matric: string, utme?: string | null): string[] {
  const k = (s: string) => s.trim().toUpperCase().replace(/[^A-Z0-9.-]/g, "_");
  const keys = [utme ? k(utme) : "", matric ? k(matric) : ""].filter(Boolean);
  return [...new Set(keys)];
}

/**
 * Turn the chosen file into a JPEG for upload: straightened, at most 960 px,
 * under about 600 KB. Throws "not_image" | "too_small" | "too_big".
 */
export async function preparePhoto(file: File): Promise<string> {
  if (file.type && !file.type.startsWith("image/")) throw new Error("not_image");
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((res, rej) => {
      const i = new Image(); i.onload = () => res(i); i.onerror = () => rej(new Error("not_image")); i.src = url;
    });
    const w = img.naturalWidth, h = img.naturalHeight;
    if (!w || !h) throw new Error("not_image");
    if (Math.min(w, h) < 200) throw new Error("too_small");
    const scale = Math.min(1, 960 / Math.max(w, h));
    const c = document.createElement("canvas");
    c.width = Math.round(w * scale); c.height = Math.round(h * scale);
    const g = c.getContext("2d");
    if (!g) throw new Error("not_image");
    g.fillStyle = "#fff"; g.fillRect(0, 0, c.width, c.height);
    g.drawImage(img, 0, 0, c.width, c.height);
    for (const q of [0.85, 0.75, 0.6]) {
      const out = c.toDataURL("image/jpeg", q);
      if (out.length < 800_000) return out;
    }
    throw new Error("too_big");
  } finally {
    URL.revokeObjectURL(url);
  }
}

export const PREPARE_ERROR: Record<string, string> = {
  not_image: "That file can't be opened as a photo. Take a photo, or choose a JPG or PNG picture.",
  too_small: "That picture is too small. Choose a bigger, clearer photo.",
  too_big: "That picture is too large. Choose another photo.",
};
