import { useEffect, useState } from "react";
import { Link } from "@tanstack/react-router";
import { MessageCircle } from "lucide-react";
import { getDeviceId } from "@/lib/attendance-store";
import { myReports } from "@/lib/reports-server";

/**
 * Home page: tells a student their lecturer replied to a report they sent from
 * this phone. Only phones that have sent a report ask the server.
 */
export function ReportReplyNotice({ className = "" }: { className?: string }) {
  const [reply, setReply] = useState<{ file: string; count: number } | null>(null);
  useEffect(() => {
    let alive = true;
    let sent = false;
    try { sent = !!(localStorage.getItem("att.report.has") || localStorage.getItem("att.report.matric")); } catch { /* private mode */ }
    if (!sent) return;
    const check = () => myReports({ data: { deviceId: getDeviceId() } }).then((r) => {
      if (!alive || !r.ok) return;
      const unread = r.threads.filter((t) => t.unread);
      setReply(unread.length ? { file: unread[0].file, count: unread.length } : null);
    }, () => null);
    check();
    const back = () => { if (document.visibilityState === "visible") check(); };
    document.addEventListener("visibilitychange", back);
    const timer = setInterval(back, 20_000);
    return () => { alive = false; clearInterval(timer); document.removeEventListener("visibilitychange", back); };
  }, []);
  if (!reply) return null;
  return (
    <Link to="/report" search={reply.count === 1 ? { t: reply.file } : {}} data-testid="report-reply"
      className={`flex items-center gap-3 rounded-2xl border border-primary/40 bg-accent px-4 py-3 text-left ${className}`}>
      <span className="relative flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-primary text-primary-foreground">
        <MessageCircle className="h-5 w-5" />
        <span className="absolute -right-0.5 -top-0.5 h-3 w-3 rounded-full border-2 border-accent bg-red-500" />
      </span>
      <span className="min-w-0 flex-1">
        <span className="block text-sm font-bold">Your lecturer replied</span>
        <span className="block text-sm text-muted-foreground">{reply.count === 1 ? "Tap to read the reply to your report." : `${reply.count} of your reports have a new reply. Tap to read.`}</span>
      </span>
      <span className="shrink-0 rounded-full bg-foreground px-3 py-1.5 text-xs font-semibold text-background">Open</span>
    </Link>
  );
}
