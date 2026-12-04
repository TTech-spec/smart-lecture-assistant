/**
 * After a new deploy, a browser holding the old page asks for page pieces
 * (code chunks) that no longer exist and the page fails to open. Instead of
 * showing an error, reload to pick up the new version: first a plain reload,
 * and if that still fails (the saved offline copy keeps serving the old
 * page), clear the saved copy and reload again. Only then show the error.
 */
const KEY = "att.chunk-reload-at";
const FRESH_KEY = "att.chunk-fresh-reload-at";

export function isChunkLoadError(e: unknown): boolean {
  const m = e instanceof Error ? `${e.name} ${e.message}` : String(e);
  return /Failed to fetch dynamically imported module|Importing a module script failed|error loading dynamically imported module|ChunkLoadError|Loading chunk [\w-]+ failed|Unable to preload CSS/i.test(m);
}

/** Remove old service workers and cached files, then load the newest version. */
export async function freshReload(): Promise<void> {
  try {
    const regs = await navigator.serviceWorker?.getRegistrations?.();
    await Promise.all((regs ?? []).map((r) => r.unregister()));
    const keys = await caches?.keys?.();
    await Promise.all((keys ?? []).map((k) => caches.delete(k)));
  } catch { /* still reload */ }
  window.location.reload();
}

function stamp(key: string, within: number): boolean {
  try {
    const last = Number(sessionStorage.getItem(key) || 0);
    if (Date.now() - last < within) return false;
    sessionStorage.setItem(key, String(Date.now()));
  } catch {
    // storage blocked: still act once
  }
  return true;
}

/**
 * Reload onto the new version. Returns true if a reload was started.
 * 1st failure: plain reload. 2nd within 30 s: clear the saved copy, reload.
 * 3rd within 2 min: give up so a real outage can't loop forever.
 */
export function reloadForNewVersion(): boolean {
  if (typeof window === "undefined") return false;
  if (stamp(KEY, 30_000)) {
    window.location.reload();
    return true;
  }
  if (stamp(FRESH_KEY, 120_000)) {
    void freshReload();
    return true;
  }
  return false;
}

// Vite reports a failed page-piece preload with this event; reload before the page breaks
if (typeof window !== "undefined") {
  window.addEventListener("vite:preloadError", (e) => {
    if (reloadForNewVersion()) e.preventDefault();
  });
}
