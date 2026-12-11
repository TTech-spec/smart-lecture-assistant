import { useState } from "react";
import { Link } from "@tanstack/react-router";
import { CheckCircle2, Loader2, UserCheck } from "lucide-react";
import type { FaceScanResult } from "@/components/FaceScan";
import { askFaceHelp } from "@/lib/face-help-server";

/**
 * After 3 failed face checks: the student can send their latest live scan to
 * the lecturer, who compares it with the face on file and confirms it.
 * Failures are counted per number on this phone, so a reload doesn't reset them.
 */
export const FACE_HELP_AFTER = 3;
const missKey = (id: string) => `att.facemiss.${id.toUpperCase().replace(/\s+/g, "")}`;
export function faceMisses(id: string): number {
  try { return Number(localStorage.getItem(missKey(id))) || 0; } catch { return 0; }
}
/** One more failed check for this number. Returns the new total. */
export function noteFaceMiss(id: string): number {
  const n = faceMisses(id) + 1;
  try { localStorage.setItem(missKey(id), String(n)); } catch { /* private mode */ }
  return n;
}
export function clearFaceMisses(id: string) {
  try { localStorage.removeItem(missKey(id)); } catch { /* private mode */ }
}

const FAIL: Record<string, string> = {
  rejected: "Your lecturer already checked a scan for this number and couldn't confirm it was you. Please see your lecturer in person.",
  too_many: "You've sent this a few times already. Your lecturer will check it soon.",
  no_face: "There's no face on file for this number yet, so there's nothing to compare. Go back and add your face instead.",
  not_found: "We can't find this number on your lecturer's list.",
  not_configured: "This can't be sent right now. Please tell your lecturer.",
  error: "Couldn't send it. Check your internet and try again.",
};

export function FaceHelpAsk({ id, deviceId, scan, className = "", checkIn = false }: {
  id: string; deviceId: string; scan: FaceScanResult; className?: string;
  /** On the check-in page: the student still has to submit their attendance after asking. */
  checkIn?: boolean;
}) {
  const [state, setState] = useState<"idle" | "sending" | "sent">("idle");
  const [err, setErr] = useState<string | null>(null);

  async function send() {
    setState("sending"); setErr(null);
    const r = await askFaceHelp({ data: { id, device: deviceId, descriptor: scan.descriptor, photo: scan.photo, serverPhoto: scan.serverPhoto } }).catch(() => null);
    if (r?.ok) { setState("sent"); return; }
    setErr(FAIL[r ? r.reason : "error"]); setState("idle");
  }

  if (state === "sent") {
    let notifOn = false;
    try { notifOn = typeof Notification !== "undefined" && Notification.permission === "granted"; } catch { /* old browser */ }
    return (
      <div className={`rounded-2xl border border-primary/30 bg-primary/5 p-4 text-[15px] leading-6 ${className}`} role="status" data-testid="face-help-sent">
        <p className="flex items-center gap-2 font-semibold"><CheckCircle2 className="h-5 w-5 text-primary" /> Sent to your lecturer</p>
        <p className="mt-1 text-sm text-muted-foreground">{checkIn
          ? "Your lecturer will compare this photo with your saved face. If it's you, this photo becomes your face and you'll get a notification. Now submit your attendance: it still counts."
          : "They'll compare your scan with the face on file. When they confirm it's you, you'll get a notification and can finish your profile. You can close this page now."}</p>
        {!notifOn && <Link to="/app" className="mt-2 inline-block text-sm font-semibold text-primary underline-offset-4 hover:underline">Turn on notifications so you don't miss it</Link>}
      </div>
    );
  }

  return (
    <div className={`rounded-2xl border bg-card p-4 ${className}`} data-testid="face-help-ask">
      <p className="font-semibold">{checkIn ? "Still not matching?" : "Still not working?"}</p>
      <p className="mt-1 text-sm text-muted-foreground">{checkIn
        ? "The face saved for your number may be old or unclear. Send this photo to your lecturer: they'll check it's you and fix it."
        : "The face saved for your number may be old or unclear. Send your scan to your lecturer: they'll check it's you and fix it."}</p>
      {err && <p className="mt-2 text-sm font-medium text-red-700 dark:text-red-400" role="alert">{err}</p>}
      <button type="button" onClick={() => void send()} disabled={state === "sending"}
        className="mt-3 flex h-12 w-full items-center justify-center gap-2 rounded-full bg-foreground text-[15px] font-semibold text-background disabled:opacity-60">
        {state === "sending" ? <Loader2 className="h-4 w-4 animate-spin" /> : <><UserCheck className="h-4 w-4" /> Ask my lecturer to check my face</>}
      </button>
    </div>
  );
}
