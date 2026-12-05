/**
 * Downloads one shared Google Drive file (server side). Kept apart from the
 * server function so it can be tested without Google.
 */
export const MAX_BYTES = 12 * 1024 * 1024;

export type Fail = "not_signed_in" | "server_setup" | "not_shared" | "too_big" | "not_found" | "error";
export type DrivePhotoResult =
  | { ok: true; contentType: string; base64: string; name: string }
  | { ok: false; reason: Fail };
type Result = DrivePhotoResult;

export async function downloadDrivePhoto(id: string): Promise<Result> {
    // Google answers differently depending on the file and on who is asking, so try
    // three addresses in turn. The last is Google's own picture of the file, which
    // also turns iPhone HEIC photos and PDFs into a normal JPEG.
    const tries = [
      `https://drive.google.com/uc?export=download&id=${id}`,
      `https://drive.usercontent.google.com/download?id=${id}&export=download&confirm=t`,
      `https://drive.google.com/thumbnail?id=${id}&sz=w1200`,
    ];
    const reasons: Fail[] = [];
    for (const url of tries) {
      const r = await download(url, id);
      if (r.ok && !/heic|heif/i.test(r.contentType + r.name)) return r;
      if (r.ok) { reasons.push("error"); continue; } // HEIC: the picture address gives a JPEG
      reasons.push(r.reason);
      if (r.reason === "too_big") return r;
    }
    // Most useful reason first: a sharing problem is the one the lecturer can fix
    const order: Fail[] = ["not_shared", "not_found", "error"];
    return { ok: false, reason: order.find((x) => reasons.includes(x)) ?? "error" };
}

async function download(url: string, id: string): Promise<Result> {
  try {
    let res = await fetch(url, { redirect: "follow", headers: { "User-Agent": "Mozilla/5.0 (compatible; Attendly photo import)" } });
    let type = res.headers.get("content-type") || "";
    // Bigger files get a "can't scan for viruses" page first: follow its confirm link
    if (res.ok && type.includes("text/html")) {
      const html = await res.text();
      if (/accounts\.google\.com|ServiceLogin|You need access|Request access/i.test(html)) return { ok: false, reason: "not_shared" };
      const m = html.match(/href="(\/uc\?export=download[^"]+confirm=[^"]+)"/) || html.match(/action="(https:\/\/drive\.usercontent\.google\.com\/download[^"]*)"/);
      if (!m) return { ok: false, reason: /not found|does not exist/i.test(html) ? "not_found" : "not_shared" };
      const next = m[1].startsWith("http") ? m[1].replace(/&amp;/g, "&") : `https://drive.google.com${m[1].replace(/&amp;/g, "&")}`;
      res = await fetch(next.includes("id=") ? next : `${next}${next.includes("?") ? "&" : "?"}id=${id}&export=download&confirm=t`, { redirect: "follow" });
      type = res.headers.get("content-type") || "";
      if (type.includes("text/html")) return { ok: false, reason: "not_shared" };
    }
    if (res.status === 404) return { ok: false, reason: "not_found" };
    if (!res.ok) return { ok: false, reason: res.status === 403 || res.status === 401 ? "not_shared" : "error" };
    const len = Number(res.headers.get("content-length") || 0);
    if (len > MAX_BYTES) return { ok: false, reason: "too_big" };
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length > MAX_BYTES) return { ok: false, reason: "too_big" };
    if (buf.length < 200) return { ok: false, reason: "error" };
    const cd = res.headers.get("content-disposition") || "";
    const name = decodeURIComponent((cd.match(/filename\*=UTF-8''([^;]+)/)?.[1] || cd.match(/filename="([^"]+)"/)?.[1] || "photo"));
    return { ok: true, contentType: type.split(";")[0] || "application/octet-stream", base64: buf.toString("base64"), name };
  } catch {
    return { ok: false, reason: "error" };
  }
}
