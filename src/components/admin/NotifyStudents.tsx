import { useEffect, useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { Bell, Loader2, X } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { supabase } from "@/lib/supabase";
import { countPushSubs, sendNotice } from "@/lib/push-server";

/** Lecturer: send a notice to every student who turned on notifications. */
export function NotifyStudents({ defaultTitle, defaultBody, defaultUrl = "/attendance", label = "Notify students" }: {
  defaultTitle: string; defaultBody?: string; defaultUrl?: string; label?: string;
}) {
  const [open, setOpen] = useState(false);
  const [title, setTitle] = useState(defaultTitle);
  const [body, setBody] = useState(defaultBody ?? "");
  const [sending, setSending] = useState(false);
  const [phones, setPhones] = useState<number | null>(null);
  const [done, setDone] = useState(0);

  const token = async () => ((await supabase?.auth.getSession())?.data.session?.access_token ?? null);
  useEffect(() => {
    if (!open) return;
    let alive = true;
    setPhones(null);
    token().then((tk) => (tk ? countPushSubs({ data: { accessToken: tk } }) : null)).then((r) => { if (alive && r?.ok) setPhones(r.phones); }).catch(() => null);
    return () => { alive = false; };
  }, [open]);

  async function send(e: React.FormEvent) {
    e.preventDefault();
    if (title.trim().length < 2) return toast.error("Write a short title.");
    setSending(true); setDone(0);
    const tk = await token();
    if (!tk) { setSending(false); return toast.error("Sign in again to send notices."); }
    // A batch of phones at a time, so a big class always gets through
    const tag = `notice-${Date.now()}`;
    let sent = 0, failed = 0, next: number | null = 0, rounds = 0;
    while (next !== null && rounds++ < 400) {
      const r: Awaited<ReturnType<typeof sendNotice>> | null = await sendNotice({ data: { accessToken: tk, title: title.trim(), body: body.trim(), url: defaultUrl, origin: window.location.origin, offset: next, tag } }).catch(() => null);
      if (!r || !r.ok) {
        setSending(false);
        return toast.error(sent ? `Sent to ${sent} phone${sent > 1 ? "s" : ""}, then stopped: ${r && !r.ok ? r.message : "the server couldn't be reached"}` : r && !r.ok ? r.message : "We couldn't reach the server. Check your connection and try again.");
      }
      sent += r.sent; failed += r.failed; next = r.next;
      setDone(sent + failed);
    }
    setSending(false);
    toast.success(sent ? `Sent to ${sent} phone${sent > 1 ? "s" : ""}.${failed ? ` ${failed} couldn't be reached.` : ""}` : failed ? "The phones couldn't be reached. Try again in a minute." : "No students have turned on notifications yet.");
    if (sent || !failed) setOpen(false);
  }

  return (
    <>
      <Button data-tour="notify" variant="outline" className="h-10 rounded-xl" onClick={() => { setTitle(defaultTitle); setBody(defaultBody ?? ""); setOpen(true); }}>
        <Bell className="mr-1.5 h-4 w-4" /> {label}
      </Button>
      <AnimatePresence>
        {open && (
          <motion.div className="fixed inset-0 z-50 flex items-end justify-center bg-black/40 sm:items-center" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}
            onClick={(e) => { if (e.target === e.currentTarget) setOpen(false); }}>
            <motion.form onSubmit={send} initial={{ y: 30 }} animate={{ y: 0 }} exit={{ y: 30 }}
              className="flex w-full max-w-md flex-col gap-4 rounded-t-3xl bg-background p-5 sm:rounded-3xl" style={{ paddingBottom: "max(20px, env(safe-area-inset-bottom, 0px))" }}>
              <div className="flex items-start justify-between gap-3">
                <div>
                  <h2 className="font-display text-xl font-bold">Notify students</h2>
                  <p className="text-[13px] text-muted-foreground">Goes to every student who turned on notifications{phones !== null ? <> (<b data-testid="phones-on">{phones}</b> phone{phones === 1 ? "" : "s"} so far)</> : null}. Tapping it opens the app.</p>
                </div>
                <button type="button" onClick={() => setOpen(false)} aria-label="Close" className="rounded-full p-2 text-muted-foreground hover:bg-secondary"><X className="h-5 w-5" /></button>
              </div>
              <div>
                <Label htmlFor="notice-title">Title</Label>
                <Input id="notice-title" value={title} maxLength={80} onChange={(e) => setTitle(e.target.value)} className="mt-1 h-11 rounded-xl text-base" />
              </div>
              <div>
                <Label htmlFor="notice-body">Message (optional)</Label>
                <Input id="notice-body" value={body} maxLength={200} onChange={(e) => setBody(e.target.value)} className="mt-1 h-11 rounded-xl text-base" />
              </div>
              <div className="rounded-2xl bg-secondary/60 p-3">
                <p className="text-[11px] font-bold uppercase tracking-[0.08em] text-muted-foreground">Preview</p>
                <p className="mt-1 text-sm font-semibold">{title || "Title"}</p>
                {body && <p className="text-[13px] text-muted-foreground">{body}</p>}
              </div>
              <Button type="submit" disabled={sending} className="h-12 rounded-full text-base">
                {sending ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Bell className="mr-2 h-4 w-4" />} {sending ? (done ? `Sending… ${done}${phones ? ` of ${phones}` : ""}` : "Sending…") : "Send notice"}
              </Button>
            </motion.form>
          </motion.div>
        )}
      </AnimatePresence>
    </>
  );
}
