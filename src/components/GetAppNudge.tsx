import { useEffect, useState } from "react";
import { Bell, Download, Loader2, X } from "lucide-react";
import { toast } from "sonner";
import { useInstallPrompt } from "@/hooks/use-install-prompt";
import { IOSInstallHelp } from "@/components/IOSInstallHelp";
import { isStandalone, pushState, refreshNotifications, turnOnNotifications, type PushState } from "@/lib/push-client";

const HIDE_KEY = "att.appNudge.hide.v1"; // { install?: time, notify?: time }
const HIDE_FOR = 5 * 24 * 60 * 60 * 1000;

function hidden(kind: "install" | "notify"): boolean {
  try { return Date.now() - Number(JSON.parse(localStorage.getItem(HIDE_KEY) || "{}")[kind] || 0) < HIDE_FOR; } catch { return false; }
}
function hide(kind: "install" | "notify") {
  try { localStorage.setItem(HIDE_KEY, JSON.stringify({ ...JSON.parse(localStorage.getItem(HIDE_KEY) || "{}"), [kind]: Date.now() })); } catch { /* private mode */ }
}

/**
 * Home page: one small card that gets a student set up on their phone.
 * First "Install Attendly" (when the phone can), then "Turn on notifications".
 * Closing a card hides it for a few days; it never covers the page.
 */
export function GetAppNudge({ className = "" }: { className?: string }) {
  const { canPromptInstall, isIOS, installed, promptInstall } = useInstallPrompt();
  const [push, setPush] = useState<PushState | null>(null);
  const [gone, setGone] = useState<{ install: boolean; notify: boolean }>({ install: true, notify: true });
  const [iosHelp, setIosHelp] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    setGone({ install: hidden("install"), notify: hidden("notify") });
    pushState().then(setPush);
    // Phones that already have notifications on stay reachable
    refreshNotifications();
  }, []);

  const onHome = installed || (typeof window !== "undefined" && isStandalone());
  const showInstall = !onHome && !gone.install && (canPromptInstall || isIOS);
  const showNotify = !showInstall && !gone.notify && push === "off";
  if (!showInstall && !showNotify) return <IOSInstallHelp open={iosHelp} onClose={() => setIosHelp(false)} />;

  const close = (kind: "install" | "notify") => { hide(kind); setGone((g) => ({ ...g, [kind]: true })); };
  async function install() {
    if (!canPromptInstall) { setIosHelp(true); return; }
    const r = await promptInstall();
    if (r === "accepted") toast.success("Attendly is on your home screen.");
  }
  async function notify() {
    setBusy(true);
    const r = await turnOnNotifications();
    setBusy(false);
    if (r.ok) toast.success(r.hello ? "Notifications are on. We just sent a test notice to this phone." : "Notifications are on.");
    else toast.error(r.reason);
    setPush(await pushState());
  }

  const kind = showInstall ? "install" : "notify";
  return (
    <>
      <div data-testid={`nudge-${kind}`} className={`flex items-center gap-3 rounded-2xl border bg-card p-3 shadow-soft ${className}`}>
        <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-accent text-primary">{showInstall ? <Download className="h-5 w-5" /> : <Bell className="h-5 w-5" />}</span>
        <div className="min-w-0 flex-1">
          <p className="text-sm font-semibold">{showInstall ? "Install Attendly on your phone" : "Turn on notifications"}</p>
          <p className="text-xs text-muted-foreground">{showInstall ? (isIOS && !canPromptInstall ? "Tap Share, then Add to Home Screen." : "Opens from your home screen like any app. No app store.") : "Know when check-in opens or your lecturer replies."}</p>
        </div>
        <button type="button" onClick={showInstall ? install : notify} disabled={busy}
          className="inline-flex h-9 shrink-0 items-center justify-center rounded-full bg-foreground px-3.5 text-[13px] font-semibold text-background disabled:opacity-60">
          {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : showInstall ? (isIOS && !canPromptInstall ? "Show me" : "Install") : "Turn on"}
        </button>
        <button type="button" onClick={() => close(kind)} aria-label="Not now" className="-mr-1 flex h-9 w-7 shrink-0 items-center justify-center rounded-full text-muted-foreground hover:bg-secondary"><X className="h-4 w-4" /></button>
      </div>
      <IOSInstallHelp open={iosHelp} onClose={() => setIosHelp(false)} />
    </>
  );
}
