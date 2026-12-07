import { askConfirm } from "@/components/ConfirmHost";
import { createFileRoute } from "@tanstack/react-router";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { ArrowLeft, Check, ChevronDown, Clock, Inbox, Loader2, Link2, MessageCircle, Phone, RefreshCw, RotateCcw, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { PageHeader, Panel, StatusPill } from "@/components/admin/ui";
import { ChatBubble, Composer, SystemNote } from "@/components/ReportChat";
import { supabase } from "@/lib/supabase";
import { countReports, deleteReport, deleteResolvedReports, getReport, listReports, updateReport, type ReportStatus, type ReportThread, type ThreadSummary } from "@/lib/reports-server";
import { TOPICS, topicLabel } from "@/lib/report-topics";
import { chatTime } from "@/lib/chat-images";

export const Route = createFileRoute("/admin/reports")({
  head: () => ({ meta: [{ title: "Reports — Attendly" }] }),
  component: ReportsPage,
});

const TABS: { id: ReportStatus; label: string; empty: string }[] = [
  { id: "new", label: "New", empty: "No new reports. When a student reports a problem, it appears here." },
  { id: "in_progress", label: "In progress", empty: "Nothing in progress. Reply to a new report and it moves here." },
  { id: "resolved", label: "Resolved", empty: "No resolved reports yet." },
];
const STATUS_PILL: Record<ReportStatus, { tone: "amber" | "grey" | "green"; text: string }> = {
  new: { tone: "amber", text: "New" },
  in_progress: { tone: "grey", text: "In progress" },
  resolved: { tone: "green", text: "Resolved" },
};
const FAIL: Record<string, string> = {
  not_lecturer: "Sign out and sign in again to see reports.",
  not_configured: "Reports need SUPABASE_SERVICE_ROLE_KEY in Vercel's environment variables.",
  error: "Couldn't load reports. Try again in a minute.",
};
/** One tap answers for the most common problems. */
const QUICK_REPLIES = [
  "Thanks, I'm looking into it.",
  "Can you send a screenshot of the error?",
  "I've cleared your face. Please scan your face again in Check my profile.",
  "Please try again now. It should work.",
  "Please see me after class with your phone.",
];

/** System notes are written for the student; say them from the lecturer's side here. */
const FOR_LECTURER: Record<string, string> = {
  "Sent to your lecturer. Their reply will appear here.": "Report received.",
  "Your lecturer is looking into this.": "Moved to In progress.",
  "Marked as resolved. Still a problem? Send a message to reopen it.": "Marked as resolved.",
  "Reopened: sent back to your lecturer.": "The student wrote again, so it was reopened.",
  "Moved back to new.": "Moved back to New.",
};

async function token(): Promise<string | null> {
  const { data } = (await supabase?.auth.getSession()) ?? { data: { session: null } };
  return data.session?.access_token ?? null;
}

/** WhatsApp link for a Nigerian number written the local way (0803…) or with +234. */
function whatsapp(contact: string): string | null {
  let d = contact.replace(/[^\d+]/g, "");
  if (d.startsWith("+")) d = d.slice(1);
  else if (d.startsWith("0") && d.length === 11) d = `234${d.slice(1)}`;
  return /^\d{10,15}$/.test(d) ? `https://wa.me/${d}` : null;
}

function ReportsPage() {
  const [tab, setTab] = useState<ReportStatus>("new");
  const [counts, setCounts] = useState<Record<ReportStatus, number> | null>(null);
  const [threads, setThreads] = useState<ThreadSummary[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const load = useCallback(async (which: ReportStatus, quiet = false) => {
    if (!quiet) setLoading(true);
    try {
      const t = await token();
      if (!t) { setError(FAIL.not_lecturer); return; }
      const [list, c] = await Promise.all([listReports({ data: { accessToken: t, status: which } }), countReports({ data: { accessToken: t } })]);
      if (!list.ok) { setError(list.message ? `${FAIL[list.reason]} (${list.message})` : FAIL[list.reason]); setThreads([]); return; }
      setError(null);
      setThreads(list.threads);
      if (c.ok) { setCounts(c.counts); window.dispatchEvent(new CustomEvent("att:reports", { detail: c.unread })); }
    } catch {
      if (!quiet) { setError(FAIL.error); setThreads([]); }
    } finally {
      setLoading(false);
    }
  }, []);

  // Free storage: delete every resolved report and its pictures
  const [clearing, setClearing] = useState(false);
  async function clearResolved() {
    const n = counts?.resolved ?? threads?.length ?? 0;
    if (!(await askConfirm(`Delete all ${n} resolved report${n === 1 ? "" : "s"} and their pictures? This frees storage and can't be undone. Students won't see them any more. New and In progress reports are kept.`, { okText: "Delete all" }))) return;
    setClearing(true);
    let deleted = 0, pictures = 0, failed = false;
    try {
      for (let i = 0; i < 60; i++) {
        const tk = await token();
        const r = tk ? await deleteResolvedReports({ data: { accessToken: tk } }).catch(() => null) : null;
        if (!r?.ok) { failed = true; break; }
        deleted += r.deleted; pictures += r.pictures;
        if (r.left <= 0) break;
      }
    } finally { setClearing(false); }
    setSelected(null);
    await load(tab);
    if (failed) toast.error(deleted ? `Deleted ${deleted}, then it stopped. Tap the button again for the rest.` : "Couldn't delete them. Try again in a minute.");
    else toast.success(`Deleted ${deleted} resolved report${deleted === 1 ? "" : "s"}${pictures ? ` and ${pictures} picture${pictures === 1 ? "" : "s"}` : ""}.`);
  }

  const follow = useRef<string | null>(null); // keep a conversation open when it moves tab
  useEffect(() => { setThreads(null); setSelected(follow.current); follow.current = null; load(tab); }, [tab, load]);
  // New student messages show up without refreshing
  useEffect(() => {
    const t = setInterval(() => { if (document.visibilityState === "visible") load(tab, true); }, 12_000);
    return () => clearInterval(t);
  }, [tab, load]);

  // The open conversation changed (reply, status, read): update the list and counts
  function changed(t: ReportThread | null, from: ReportStatus) {
    if (!t) {
      setThreads((l) => l?.filter((x) => x.file !== selected) ?? null);
      setSelected(null);
      setCounts((c) => (c ? { ...c, [from]: Math.max(0, c[from] - 1) } : c));
    } else if (t.status !== tab) {
      setCounts((c) => (c ? { ...c, [from]: Math.max(0, c[from] - 1), [t.status]: c[t.status] + 1 } : c));
      toast.success(t.status === "resolved" ? "Moved to Resolved." : t.status === "in_progress" ? "Moved to In progress." : "Moved back to New.");
      follow.current = t.file;
      setTab(t.status);
      return;
    } else {
      const last = [...t.messages].reverse().find((m) => m.from !== "system");
      setThreads((l) => l?.map((x) => x.file === t.file
        ? { ...x, unread: false, updatedAt: t.updatedAt, last: last ? { from: last.from, text: last.text, images: last.imageUrls?.length ?? 0, at: last.at } : x.last }
        : x) ?? null);
    }
    load(tab, true);
  }

  return (
    <main className="mx-auto flex max-w-[1240px] flex-col gap-5 px-4 py-6 sm:px-8 lg:py-7">
      <PageHeader eyebrow="From students" title="Reports"
        actions={<Button variant="outline" onClick={() => load(tab)} disabled={loading}>{loading ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <RefreshCw className="mr-2 h-4 w-4" />}Refresh</Button>} />
      <p className="max-w-2xl text-sm text-muted-foreground">Students chat with you here from the <strong className="text-foreground">Report a problem</strong> page. Reply, ask for a screenshot, and mark it resolved when it's fixed. They see your replies on their phone.</p>

      <div className="flex flex-wrap gap-2" role="tablist">
        {TABS.map((t) => (
          <button key={t.id} type="button" role="tab" aria-selected={tab === t.id} onClick={() => setTab(t.id)}
            className={`inline-flex h-9 items-center gap-1.5 rounded-full border px-3.5 text-sm font-medium transition-colors ${tab === t.id ? "border-foreground bg-foreground text-background" : "bg-card hover:bg-secondary"}`}>
            {t.label}
            {counts && <span className={`rounded-full px-1.5 text-xs font-bold ${tab === t.id ? "bg-background/20" : t.id === "new" && counts.new ? "bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-200" : "bg-secondary"}`}>{counts[t.id]}</span>}
          </button>
        ))}
        {tab === "resolved" && !!threads?.length && (
          <Button variant="outline" size="sm" className="ml-auto h-9 rounded-full text-destructive hover:text-destructive" onClick={clearResolved} disabled={clearing}>
            {clearing ? <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" /> : <Trash2 className="mr-1.5 h-3.5 w-3.5" />}{clearing ? "Deleting…" : "Delete all resolved"}
          </Button>
        )}
      </div>

      {error && <p className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800 dark:border-red-900 dark:bg-red-950/30 dark:text-red-300">{error}</p>}

      <div className="grid grid-cols-[minmax(0,1fr)] gap-4 lg:grid-cols-[minmax(0,360px)_minmax(0,1fr)]">
        <div className={`min-w-0 ${selected ? "hidden lg:block" : ""}`}>
          <Panel className="overflow-hidden !p-0">
            {threads === null ? (
              <div className="flex items-center justify-center gap-2 py-16 text-sm text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" /> Loading reports…</div>
            ) : threads.length === 0 ? (
              <div className="flex flex-col items-center gap-2 px-6 py-16 text-center text-sm text-muted-foreground">
                <Inbox className="h-8 w-8 opacity-60" />
                {TABS.find((t) => t.id === tab)!.empty}
              </div>
            ) : (
              <ul className="divide-y">
                {threads.map((r) => {
                  const Icon = TOPICS.find((t) => t.id === r.topic)?.icon ?? Inbox;
                  const on = r.file === selected;
                  return (
                    <li key={r.file}>
                      <button type="button" onClick={() => setSelected(r.file)} aria-current={on}
                        className={`flex w-full min-w-0 gap-3 px-4 py-3.5 text-left transition-colors ${on ? "bg-accent" : "hover:bg-secondary/60"}`}>
                        <span className="relative mt-0.5 flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-secondary">
                          <Icon className="h-4 w-4 text-primary" />
                          {r.unread && <span className="absolute -right-0.5 -top-0.5 h-3 w-3 rounded-full border-2 border-card bg-red-500" aria-label="Unread" />}
                        </span>
                        <span className="min-w-0 flex-1">
                          <span className="flex items-center gap-2">
                            <span className={`truncate text-sm ${r.unread ? "font-bold" : "font-semibold"}`}>{r.name || r.matric || "Student"}</span>
                            <span className="ml-auto shrink-0 text-xs text-muted-foreground">{chatTime(r.updatedAt)}</span>
                          </span>
                          <span className="block truncate text-xs text-muted-foreground">{topicLabel(r.topic)}{r.matric && r.name ? ` · ${r.matric}` : ""}</span>
                          <span className={`mt-0.5 block truncate text-sm ${r.unread ? "font-medium text-foreground" : "text-foreground/70"}`}>
                            {r.last ? `${r.last.from === "lecturer" ? "You: " : ""}${r.last.text || (r.last.images ? "📷 Picture" : "")}` : ""}
                          </span>
                          {(r.pictures > 0 || r.errorCode || r.count > 1) && (
                            <span className="mt-1 flex flex-wrap gap-1.5 text-[11px] text-muted-foreground">
                              {r.count > 1 && <span className="rounded-full bg-secondary px-2 py-0.5">{r.count} messages</span>}
                              {r.pictures > 0 && <span className="rounded-full bg-secondary px-2 py-0.5">📷 {r.pictures}</span>}
                              {r.errorCode && <span className="max-w-full truncate rounded-full bg-secondary px-2 py-0.5 font-mono">{r.errorCode}</span>}
                            </span>
                          )}
                        </span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </Panel>
        </div>

        {selected ? (
          <Conversation key={selected} file={selected} onBack={() => setSelected(null)} onChanged={changed} />
        ) : (
          <Panel className="hidden min-h-[420px] flex-col items-center justify-center gap-2 text-sm text-muted-foreground lg:flex">
            <MessageCircle className="h-8 w-8 opacity-50" />
            {threads?.length ? "Choose a report to open the chat." : " "}
          </Panel>
        )}
      </div>
    </main>
  );
}

function Conversation({ file, onBack, onChanged }: { file: string; onBack: () => void; onChanged: (t: ReportThread | null, from: ReportStatus) => void }) {
  const [t, setT] = useState<ReportThread | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [note, setNote] = useState("");
  const [showInfo, setShowInfo] = useState(false);
  const end = useRef<HTMLDivElement>(null);
  const first = useRef(true);
  const stamp = useRef(0); // goes up whenever this screen sends or changes something

  const load = useCallback(async (quiet = false) => {
    const tk = await token();
    if (!tk) { setFailed(FAIL.not_lecturer); return; }
    const at = stamp.current;
    const r = await getReport({ data: { accessToken: tk, file } }).catch(() => null);
    // A send finished while this was on its way: its answer is older than what is on screen
    if (at !== stamp.current) return;
    if (r?.ok) {
      setT((old) => (old && old.messages.length === r.thread.messages.length && old.status === r.thread.status && old.studentSeenAt === r.thread.studentSeenAt ? old : r.thread));
      if (first.current) { setNote(r.thread.note); first.current = false; onChanged(r.thread, r.thread.status); }
    } else if (!quiet) setFailed(r && !r.ok ? r.message ?? FAIL[r.reason] : FAIL.error);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [file]);
  useEffect(() => {
    load();
    const timer = setInterval(() => { if (document.visibilityState === "visible") load(true); }, 4_000);
    return () => clearInterval(timer);
  }, [load]);
  useLayoutEffect(() => { end.current?.scrollIntoView({ block: "end" }); }, [t?.messages.length]);

  async function act(label: string, change: { text?: string; images?: string[]; status?: ReportStatus; note?: string }) {
    if (!t) return false;
    setBusy(label);
    try {
      const tk = await token();
      if (!tk) { toast.error(FAIL.not_lecturer); return false; }
      const r = await updateReport({ data: { accessToken: tk, file, ...change, images: change.images?.length ? change.images : undefined, origin: window.location.origin } });
      stamp.current++;
      if (!r.ok) { toast.error(r.message ?? FAIL[r.reason]); return false; }
      const from = t.status;
      setT(r.thread);
      if (change.note !== undefined && !change.text && !change.status) toast.success("Note saved.");
      onChanged(r.thread, from);
      return true;
    } catch {
      toast.error("Couldn't send. Check your connection and try again.");
      return false;
    } finally {
      setBusy(null);
    }
  }

  async function remove() {
    if (!t || !(await askConfirm("Delete this report and its pictures? The student won't see it any more.", { okText: "Delete" }))) return;
    setBusy("delete");
    const tk = await token();
    const r = tk ? await deleteReport({ data: { accessToken: tk, file } }).catch(() => null) : null;
    setBusy(null);
    if (!r?.ok) { toast.error(r && !r.ok ? r.message ?? FAIL[r.reason] : FAIL.error); return; }
    toast.success("Report deleted.");
    onChanged(null, t.status);
  }

  if (failed) return <Panel className="text-sm text-muted-foreground"><button type="button" onClick={onBack} className="mb-3 inline-flex items-center gap-1.5 lg:hidden"><ArrowLeft className="h-4 w-4" /> All reports</button><p>{failed}</p></Panel>;
  if (!t) return <Panel className="flex min-h-[420px] items-center justify-center gap-2 text-sm text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" /> Opening…</Panel>;

  const pill = STATUS_PILL[t.status];
  const wa = t.contact ? whatsapp(t.contact) : null;
  // A link that opens this chat on the student's phone, in any browser
  const chatLink = t.key && typeof window !== "undefined" ? `${window.location.origin}/report?t=${encodeURIComponent(t.file)}&k=${t.key}` : null;
  const tellText = chatLink ? `Hello${t.name ? ` ${t.name.split(/\s+/)[0]}` : ""}, your lecturer replied to your Attendly report R-${t.ref}. Open this link to read it and reply: ${chatLink}` : "";
  const copyLink = async () => {
    try { await navigator.clipboard.writeText(tellText); toast.success("Copied. Paste it in a message to the student."); }
    catch { toast.error("Couldn't copy. Use the WhatsApp button instead."); }
  };
  const info: [string, string][] = [
    ["Reference", `R-${t.ref}`],
    ["Started", new Date(t.createdAt).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })],
    ...(t.errorCode ? [["Error code", t.errorCode] as [string, string]] : []),
    ...(t.page ? [["From page", t.page] as [string, string]] : []),
    ["Phone", t.device || "Unknown"],
    ["App version", t.appVersion || "Unknown"],
  ];

  return (
    <Panel className="fixed inset-0 z-50 flex min-w-0 flex-col overflow-hidden !rounded-none !border-0 !p-0 lg:static lg:z-auto lg:h-[calc(100svh-230px)] lg:min-h-[560px] lg:!rounded-[18px] lg:!border">
      {/* Header */}
      <div className="border-b px-4 pb-3 pt-[max(12px,env(safe-area-inset-top))] lg:pt-3">
        <div className="flex items-center gap-2">
          <button type="button" onClick={onBack} aria-label="All reports" className="-ml-1 flex h-9 w-9 items-center justify-center rounded-full hover:bg-secondary lg:hidden"><ArrowLeft className="h-5 w-5" /></button>
          <div className="min-w-0 flex-1">
            <p className="truncate font-semibold">{t.name || "No name given"}{t.matric ? <span className="font-normal text-muted-foreground"> · {t.matric}</span> : null}</p>
            <p className="truncate text-xs text-muted-foreground">{topicLabel(t.topic)} · R-{t.ref}</p>
          </div>
          <StatusPill tone={pill.tone}>{pill.text}</StatusPill>
        </div>
        <div className="mt-2.5 flex flex-wrap gap-2">
          {t.status !== "resolved" ? (
            <Button size="sm" disabled={!!busy} onClick={() => act("resolve", { status: "resolved" })}>
              {busy === "resolve" ? <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" /> : <Check className="mr-1.5 h-3.5 w-3.5" />}Mark resolved
            </Button>
          ) : (
            <Button size="sm" variant="outline" disabled={!!busy} onClick={() => act("reopen", { status: "in_progress" })}>
              {busy === "reopen" ? <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" /> : <RotateCcw className="mr-1.5 h-3.5 w-3.5" />}Reopen
            </Button>
          )}
          {t.status === "new" && (
            <Button size="sm" variant="outline" disabled={!!busy} onClick={() => act("progress", { status: "in_progress" })}>
              {busy === "progress" ? <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" /> : <Clock className="mr-1.5 h-3.5 w-3.5" />}I'm on it
            </Button>
          )}
          {t.contact && <Button asChild size="sm" variant="outline"><a href={`tel:${t.contact.replace(/[^\d+]/g, "")}`}><Phone className="mr-1.5 h-3.5 w-3.5" />Call</a></Button>}
          {wa && <Button asChild size="sm" variant="outline"><a href={chatLink ? `${wa}?text=${encodeURIComponent(tellText)}` : wa} target="_blank" rel="noreferrer" data-testid="tell-whatsapp"><MessageCircle className="mr-1.5 h-3.5 w-3.5" />{chatLink ? "Tell them on WhatsApp" : "WhatsApp"}</a></Button>}
          {chatLink && <Button size="sm" variant="outline" onClick={copyLink} data-testid="copy-chat-link"><Link2 className="mr-1.5 h-3.5 w-3.5" />Copy chat link</Button>}
          <Button size="sm" variant="ghost" onClick={() => setShowInfo((v) => !v)} aria-expanded={showInfo}>
            Details & note <ChevronDown className={`ml-1 h-3.5 w-3.5 transition-transform ${showInfo ? "rotate-180" : ""}`} />
          </Button>
        </div>
        {showInfo && (
          <div className="mt-3 max-h-[45svh] space-y-3 overflow-y-auto rounded-xl bg-secondary/50 p-3 text-sm lg:max-h-[50svh]">
            <dl className="grid gap-x-3 gap-y-1 sm:grid-cols-[100px_1fr]">
              {info.map(([k, v]) => <div key={k} className="contents"><dt className="text-muted-foreground">{k}</dt><dd className="min-w-0 break-words font-medium">{v}</dd></div>)}
              {t.contact && <div className="contents"><dt className="text-muted-foreground">Contact</dt><dd className="min-w-0 break-words font-medium">{t.contact}</dd></div>}
            </dl>
            <div>
              <label htmlFor="report-note" className="text-xs font-semibold">Your private note <span className="font-normal text-muted-foreground">(the student never sees this)</span></label>
              <Textarea id="report-note" value={note} onChange={(e) => setNote(e.target.value.slice(0, 1000))} rows={2} className="mt-1 rounded-xl bg-card" placeholder="e.g. Cleared their face on 6 Dec." />
              <div className="mt-2 flex gap-2">
                {note !== t.note && <Button size="sm" variant="outline" disabled={!!busy} onClick={() => act("note", { note })}>{busy === "note" && <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />}Save note</Button>}
                <Button size="sm" variant="ghost" className="ml-auto text-destructive hover:text-destructive" disabled={!!busy} onClick={remove}>
                  {busy === "delete" ? <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" /> : <Trash2 className="mr-1.5 h-3.5 w-3.5" />}Delete report
                </Button>
              </div>
            </div>
          </div>
        )}
      </div>

      {/* Messages */}
      <div className="flex-1 overflow-y-auto bg-secondary/25 px-3 py-4">
        <div className="flex flex-col gap-2.5">
          {t.messages.map((m) => m.from === "system"
            ? <SystemNote key={m.id} text={FOR_LECTURER[m.text] ?? m.text} at={m.at} />
            : <ChatBubble key={m.id} mine={m.from === "lecturer"} who={m.from === "student" ? (t.name || "Student") : "You"} text={m.text} images={m.imageUrls} at={m.at}
                receipt={m.from === "lecturer" ? (m.at <= (t.studentSeenAt || "") ? "seen" : "sent") : undefined} />)}
          <div ref={end} />
        </div>
      </div>

      {/* Quick replies + composer */}
      <div className="flex gap-2 overflow-x-auto border-t px-3 pt-2 [scrollbar-width:none]">
        {QUICK_REPLIES.map((q) => (
          <button key={q} type="button" disabled={!!busy} onClick={() => act("quick", { text: q })}
            className="shrink-0 rounded-full border bg-card px-3 py-1.5 text-xs font-medium hover:bg-secondary disabled:opacity-50">{q}</button>
        ))}
      </div>
      <div className="pb-[env(safe-area-inset-bottom)] lg:pb-0 lg:pr-[7.5rem]">{/* laptop: keeps Send clear of the floating Ask AI button */}
      <Composer keepOpen mode={{ kind: "text", placeholder: `Reply to ${t.name?.split(" ")[0] || "the student"}…`, attach: true, onSend: (text, images) => act("send", { text, images }) }} />
      </div>
    </Panel>
  );
}
