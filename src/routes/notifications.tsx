import { useEffect, useState } from "react";
import { createFileRoute, Link } from "@tanstack/react-router";
import { ArrowLeft, ArrowRight, Bell, BellOff, Loader2 } from "lucide-react";
import { listMyNotices } from "@/lib/push-server";
import { getDeviceId } from "@/lib/attendance-store";

/**
 * Every notice sent to this phone, newest first. Tapping a notification on
 * the phone opens this page on that notice (…?n=<id>).
 */
export const Route = createFileRoute("/notifications")({
  head: () => ({ meta: [{ title: "Notifications — Attendly" }] }),
  component: NotificationsPage,
});

type Notice = { id: string; title: string; body: string; url: string; at: string; personal: boolean };
export const NOTICES_SEEN_KEY = "att.notices.seen.v1";

/** What the button on a notice says, from where it leads. */
function actionFor(url: string): string | null {
  if (url === "/" || url.startsWith("/notifications")) return null;
  if (url.startsWith("/check-profile")) return "Open my profile";
  if (url.startsWith("/face")) return "Verify my face";
  if (url.startsWith("/profile-photo")) return "Open my profile picture";
  if (url.startsWith("/report")) return "Open the chat";
  if (url.startsWith("/attend")) return "Sign my attendance";
  if (url.startsWith("/test")) return "Open the test";
  if (url.startsWith("/materials")) return "Open materials";
  if (url.startsWith("/me")) return "Open my attendance";
  return "Open";
}

function when(at: string): string {
  const t = new Date(at).getTime();
  if (!Number.isFinite(t)) return "";
  const min = Math.round((Date.now() - t) / 60000);
  if (min < 1) return "Just now";
  if (min < 60) return `${min} min ago`;
  if (min < 24 * 60) return `${Math.round(min / 60)} h ago`;
  if (min < 48 * 60) return "Yesterday";
  return new Date(t).toLocaleDateString(undefined, { day: "numeric", month: "short" });
}

function NotificationsPage() {
  const [list, setList] = useState<Notice[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [picked, setPicked] = useState("");

  async function load() {
    setFailed(false);
    const r = await listMyNotices({ data: { deviceId: getDeviceId() } }).catch(() => null);
    if (!r || !r.ok) { setFailed(true); setList((l) => l ?? []); return; }
    setList(r.notices);
    try { if (r.notices[0]) localStorage.setItem(NOTICES_SEEN_KEY, r.notices[0].at); } catch { /* private mode */ }
  }
  useEffect(() => {
    setPicked(new URLSearchParams(window.location.search).get("n") ?? "");
    void load();
  }, []);
  // Bring the tapped notice into view
  useEffect(() => {
    if (!picked || !list) return;
    document.getElementById(`n-${picked}`)?.scrollIntoView({ block: "center" });
  }, [picked, list]);

  return (
    <main className="mx-auto flex min-h-[100svh] w-full max-w-md flex-col bg-background px-5 py-6">
      <Link to="/" className="inline-flex items-center gap-1.5 text-sm font-medium text-muted-foreground"><ArrowLeft className="h-4 w-4" /> Home</Link>
      <h1 className="mt-6 font-display text-[28px] font-bold leading-8 tracking-tight">Notifications</h1>
      <p className="mt-2 text-sm text-muted-foreground">Notices from your lecturer and reminders about your profile.</p>

      {list === null && <p className="mt-10 flex items-center justify-center gap-2 text-sm text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" /> Loading…</p>}

      {failed && (
        <div className="mt-6 rounded-2xl border border-amber-300 bg-amber-50 p-4 text-sm text-amber-950 dark:border-amber-700 dark:bg-amber-950/40 dark:text-amber-100" role="alert">
          We couldn't load your notifications. Check your internet.
          <button type="button" onClick={() => void load()} className="mt-2 block font-semibold underline">Try again</button>
        </div>
      )}

      {list && list.length === 0 && !failed && (
        <div className="mt-10 text-center" data-testid="notices-empty">
          <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-full bg-secondary text-muted-foreground"><BellOff className="h-6 w-6" /></div>
          <p className="mt-3 font-display text-lg font-bold">No notifications yet</p>
          <p className="mt-1 text-sm text-muted-foreground">When your lecturer sends a notice, it shows here.</p>
          <Link to="/app" className="mt-5 inline-flex h-11 items-center justify-center rounded-full bg-foreground px-5 text-sm font-semibold text-background">Turn on notifications</Link>
        </div>
      )}

      {list && list.length > 0 && (
        <ul className="mt-6 space-y-3" data-testid="notices">
          {list.map((n) => {
            const action = actionFor(n.url);
            const on = n.id === picked;
            return (
              <li key={`${n.personal ? "p" : "a"}-${n.id}`} id={`n-${n.id}`} data-testid="notice" data-picked={on ? "1" : undefined}
                className={`rounded-2xl border p-4 ${on ? "border-primary bg-accent/50 ring-2 ring-primary/30" : "bg-card"}`}>
                <div className="flex items-start gap-3">
                  <div className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-accent text-primary"><Bell className="h-4 w-4" /></div>
                  <div className="min-w-0 flex-1">
                    <p className="font-semibold leading-5">{n.title}</p>
                    {n.body && <p className="mt-1 whitespace-pre-line break-words text-sm text-muted-foreground">{n.body}</p>}
                    <p className="mt-1.5 text-xs text-muted-foreground">{when(n.at)}{n.personal ? " · For you" : " · For the class"}</p>
                    {action && (
                      <a href={n.url} className="mt-3 inline-flex h-10 items-center gap-1.5 rounded-full bg-primary px-4 text-sm font-semibold text-primary-foreground">
                        {action} <ArrowRight className="h-4 w-4" />
                      </a>
                    )}
                  </div>
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </main>
  );
}
