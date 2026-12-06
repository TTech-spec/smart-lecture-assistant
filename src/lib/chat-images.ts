/** Pictures in report chats: shrunk on the phone before upload (max 1280 px, JPEG). */
export async function shrinkPicture(file: File): Promise<string> {
  if (!file.type.startsWith("image/")) throw new Error("not_image");
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = url; });
    const scale = Math.min(1, 1280 / Math.max(img.naturalWidth, img.naturalHeight));
    const c = document.createElement("canvas");
    c.width = Math.round(img.naturalWidth * scale); c.height = Math.round(img.naturalHeight * scale);
    const g = c.getContext("2d")!;
    g.fillStyle = "#fff"; g.fillRect(0, 0, c.width, c.height); // transparent PNG screenshots: white, not black
    g.drawImage(img, 0, 0, c.width, c.height);
    for (const q of [0.75, 0.6, 0.45]) {
      const out = c.toDataURL("image/jpeg", q);
      if (out.length < 850_000) return out;
    }
    throw new Error("too_big");
  } finally {
    URL.revokeObjectURL(url);
  }
}

/** Short time for a chat bubble: "14:05", or "Mon 14:05" / "6 Dec" when older. */
export function chatTime(iso: string): string {
  const d = new Date(iso);
  const now = new Date();
  const time = d.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });
  if (d.toDateString() === now.toDateString()) return time;
  if (now.getTime() - d.getTime() < 6 * 86400_000) return `${d.toLocaleDateString(undefined, { weekday: "short" })} ${time}`;
  return d.toLocaleDateString(undefined, { day: "numeric", month: "short" });
}
