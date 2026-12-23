import { askConfirm } from "@/components/ConfirmHost";
import { createFileRoute } from "@tanstack/react-router";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { ArrowLeft, Inbox, Info, Link2, Loader2, MessageCircle, MoreHorizontal, Phone, RefreshCw, Search, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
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
/** Status switcher in the chat header (iOS segmented control). */
const SWITCH: { id: ReportStatus; label: string }[] = [
  { id: "new", label: "New" },
  { id: "in_progress", label: "Working on it" },
  { id: "resolved", label: "Solved" },
];
const SEG = "flex rounded-[9px] bg-secondary p-0.5";
const SEG_BTN = "inline-flex h-9 min-w-0 items-center justify-center gap-1 rounded-[7px] px-3 text-[13px] font-semibold transition-colors disabled:cursor-default";
const SEG_ON = "bg-card shadow-[0_1px_3px_rgba(0,0,0,0.12)] dark:bg-[#636366]";
const PILL = "inline-flex h-10 items-center justify-center gap-1.5 rounded-full bg-card px-4 text-[15px] font-medium transition-colors hover:bg-secondary disabled:opacity-50 sm:h-9";
const MENU = "w-[250px] overflow-hidden rounded-[16px] border-0 bg-card p-0 shadow-[0_12px_32px_rgba(0,0,0,0.14)]";
const MENU_ITEM = "flex min-h-11 cursor-pointer items-center gap-3 rounded-none border-b border-border px-4 py-3 text-[15px] last:border-b-0 focus:bg-secondary";

function initials(name: string): string {
  return name.split(/\s+/).map((p) => p[0]).filter(Boolean).slice(0, 2).join("").toUpperCase() || "?";
}
function Initials({ name }: { name: string }) {
  return <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-[#e5e5ea] text-[13px] font-semibold text-[#3a3a3c] dark:bg-[#3a3a3c] dark:text-[#e5e5ea]">{initials(name)}</span>;
}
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
  const [unread, setUnread] = useState<number | null>(null);
  const [query, setQuery] = useState("");

  const load = useCallback(async (which: ReportStatus, quiet = false) => {
    if (!quiet) setLoading(true);
    try {
      const t = await token();
      if (!t) { setError(FAIL.not_lecturer); return; }
      const [list, c] = await Promise.all([listReports({ data: { accessToken: t, status: which } }), countReports({ data: { accessToken: t } })]);
      if (!list.ok) { setError(list.message ? `${FAIL[list.reason]} (${list.message})` : FAIL[list.reason]); setThreads([]); return; }
      setError(null);
      setThreads(list.threads);
      if (c.ok) { setCounts(c.counts); setUnread(c.unread); window.dispatchEvent(new CustomEvent("att:reports", { detail: c.unread })); }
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

  // Search only filters the reports already on screen
  const q = query.trim().toLowerCase();
  const shown = !threads || !q ? threads : threads.filter((r) =>
    [r.name, r.matric, topicLabel(r.topic), r.last?.text].some((v) => v?.toLowerCase().includes(q)));

  return (
    <main className="mx-auto flex max-w-[1240px] flex-col gap-5 px-4 py-6 sm:px-8 lg:py-7">
      <div className="flex flex-wrap items-end justify-between gap-3.5">
        <div className="min-w-0">
          <p className="text-[13px] font-semibold uppercase tracking-[0.03em] text-muted-foreground">{unread ? `${unread} unread` : "From students"}</p>
          <h1 className="mt-1 text-[34px] font-bold leading-tight tracking-[-0.02em]">Reports</h1>
        </div>
        <div className="flex flex-wrap gap-2">
          {tab === "resolved" && !!threads?.length && (
            <button type="button" className={`${PILL} text-[#d70015] dark:text-[#ff6961]`} onClick={clearResolved} disabled={clearing}>
              {clearing ? <Loader2 className="h-4 w-4 animate-spin" /> : <Trash2 className="h-4 w-4" />}{clearing ? "Deleting…" : "Delete all resolved"}
            </button>
          )}
          <button type="button" className={PILL} onClick={() => load(tab)} disabled={loading}>
            {loading ? <Loader2 className="h-4 w-4 animate-spin" /> : <RefreshCw className="h-4 w-4" />}Refresh
          </button>
        </div>
      </div>

      {error && <p className="rounded-[14px] bg-[#fff1f0] px-4 py-3 text-sm text-[#d70015] dark:bg-[#3a1d1b] dark:text-[#ff6961]">{error}</p>}

      <div className="grid grid-cols-[minmax(0,1fr)] items-start gap-4 lg:grid-cols-[minmax(0,360px)_minmax(0,1fr)]">
        <section className={`flex min-w-0 flex-col gap-2.5 ${selected ? "hidden lg:flex" : ""}`}>
          <div className={SEG} role="tablist" aria-label="Report status">
            {TABS.map((t) => (
              <button key={t.id} type="button" role="tab" aria-selected={tab === t.id} onClick={() => setTab(t.id)}
                className={`${SEG_BTN} flex-1 px-1.5 ${tab === t.id ? SEG_ON : "text-foreground"}`}>
                <span className="truncate">{t.label}</span>
                {counts && <span className={`rounded-full px-1.5 text-[11px] font-bold ${t.id === "new" && counts.new ? "bg-[#ff9500] text-white" : "text-muted-foreground"}`}>{counts[t.id]}</span>}
              </button>
            ))}
          </div>
          <label className="flex h-10 items-center gap-2 rounded-[12px] bg-[#e3e3e8] px-3.5 text-muted-foreground dark:bg-[#1c1c1e]">
            <Search className="h-4 w-4 shrink-0" />
            <span className="sr-only">Search reports</span>
            <input type="search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search"
              className="min-w-0 flex-1 border-0 bg-transparent text-[15px] text-foreground outline-none placeholder:text-muted-foreground" />
          </label>
          <div className="overflow-hidden rounded-[20px] bg-card">
            {shown === null ? (
              <div className="flex items-center justify-center gap-2 py-16 text-sm text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" /> Loading reports…</div>
            ) : shown.length === 0 ? (
              <div className="flex flex-col items-center gap-2 px-6 py-16 text-center text-[15px] text-muted-foreground">
                <Inbox className="h-8 w-8 opacity-60" />
                {q && threads?.length ? `No reports match “${query.trim()}”.` : TABS.find((t) => t.id === tab)!.empty}
              </div>
            ) : (
              <ul>
                {shown.map((r) => {
                  const on = r.file === selected;
                  const who = r.name || r.matric || "Student";
                  return (
                    <li key={r.file} className="border-b border-border last:border-b-0">
                      <button type="button" onClick={() => setSelected(r.file)} aria-current={on}
                        className={`flex w-full min-w-0 items-center gap-2.5 px-3.5 py-3 text-left transition-colors ${on ? "bg-[#e8f0ec] dark:bg-[#1f3a2f]" : "hover:bg-secondary/60"}`}>
                        <span className={`h-[9px] w-[9px] shrink-0 rounded-full ${r.unread ? "bg-[#0a84ff]" : ""}`} aria-label={r.unread ? "Unread" : undefined} />
                        <Initials name={who} />
                        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                          <span className="flex items-baseline justify-between gap-2">
                            <span className={`truncate text-[15px] ${r.unread ? "font-bold" : "font-semibold"}`}>{who}</span>
                            <span className="shrink-0 text-[13px] text-muted-foreground">{chatTime(r.updatedAt)}</span>
                          </span>
                          <span className="truncate text-[13px] font-semibold text-muted-foreground">{topicLabel(r.topic)}{r.matric && r.name ? ` · ${r.matric}` : ""}</span>
                          <span className={`truncate text-[14px] ${r.unread ? "font-medium text-foreground" : "text-muted-foreground"}`}>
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
          </div>
        </section>

        {selected ? (
          <Conversation key={selected} file={selected} onBack={() => setSelected(null)} onChanged={changed} />
        ) : (
          <section className="hidden min-h-[560px] flex-col items-center justify-center gap-2 rounded-[22px] bg-card px-8 text-center text-[15px] text-muted-foreground lg:flex">
            <MessageCircle className="h-8 w-8 opacity-50" />
            {threads?.length ? "Choose a report to open the chat." : "Students write to you from the Report a problem page. Their chats show up here."}
          </section>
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

  if (failed) return <section className="rounded-[22px] bg-card p-5 text-[15px] text-muted-foreground"><button type="button" onClick={onBack} className="mb-3 inline-flex min-h-10 items-center gap-1.5 lg:hidden"><ArrowLeft className="h-4 w-4" /> All reports</button><p>{failed}</p></section>;
  if (!t) return <section className="flex min-h-[560px] items-center justify-center gap-2 rounded-[22px] bg-card text-[15px] text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" /> Opening…</section>;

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

  // Status switcher: the same three calls the old buttons made (no way back to New, as before)
  const doing = busy === "resolve" ? "resolved" : busy === "progress" || busy === "reopen" ? "in_progress" : null;
  const move = (to: ReportStatus) => {
    if (busy || to === t.status) return;
    if (to === "resolved") act("resolve", { status: "resolved" });
    else if (to === "in_progress") act(t.status === "new" ? "progress" : "reopen", { status: "in_progress" });
  };
  const who = t.name || "No name given";

  return (
    <section className="fixed inset-0 z-50 flex min-w-0 flex-col overflow-hidden bg-card lg:static lg:z-auto lg:h-[calc(100svh-150px)] lg:min-h-[560px] lg:rounded-[22px]">
      {/* Header */}
      <div className="border-b border-border px-3.5 pb-3 pt-[max(12px,env(safe-area-inset-top))] sm:px-[18px] lg:pt-3.5">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2.5">
          <div className="flex min-w-0 flex-[1_1_220px] items-center gap-3">
            <button type="button" onClick={onBack} aria-label="All reports" className="-ml-1 flex h-10 w-10 shrink-0 items-center justify-center rounded-full hover:bg-secondary lg:hidden"><ArrowLeft className="h-5 w-5" /></button>
            <Initials name={t.name || t.matric || "Student"} />
            <div className="min-w-0 flex-1">
              <p className="truncate text-[16px] font-semibold">{who}</p>
              <p className="truncate text-[13px] text-muted-foreground">{[t.matric, topicLabel(t.topic), `R-${t.ref}`].filter(Boolean).join(" · ")}</p>
            </div>
          </div>
          <div className="flex min-w-0 flex-[1_1_auto] items-center justify-end gap-2">
            <div className={`${SEG} min-w-0 flex-1 sm:flex-none`} role="group" aria-label="Status">
              {SWITCH.map((s) => {
                const on = t.status === s.id;
                return (
                  <button key={s.id} type="button" aria-pressed={on} onClick={() => move(s.id)}
                    disabled={!!busy || on || s.id === "new"}
                    className={`${SEG_BTN} flex-auto px-2.5 sm:flex-none sm:px-3 ${on ? SEG_ON : s.id === "new" ? "text-muted-foreground" : "text-foreground hover:bg-card/60"}`}>
                    {doing === s.id && <Loader2 className="h-3.5 w-3.5 animate-spin" />}<span className="truncate">{s.id === "in_progress" ? <><span className="sm:hidden">Working</span><span className="max-sm:hidden">{s.label}</span></> : s.label}</span>
                  </button>
                );
              })}
            </div>
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <button type="button" aria-label="More actions" className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-secondary transition-colors hover:bg-[#e5e5ea] dark:hover:bg-[#3a3a3c]">
                  <MoreHorizontal className="h-4 w-4" />
                </button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className={MENU}>
                {t.contact && (
                  <DropdownMenuItem asChild className={MENU_ITEM}>
                    <a href={`tel:${t.contact.replace(/[^\d+]/g, "")}`}><Phone className="h-[17px] w-[17px]" />Call</a>
                  </DropdownMenuItem>
                )}
                {wa && (
                  <DropdownMenuItem asChild className={MENU_ITEM}>
                    <a href={chatLink ? `${wa}?text=${encodeURIComponent(tellText)}` : wa} target="_blank" rel="noreferrer" data-testid="tell-whatsapp"><MessageCircle className="h-[17px] w-[17px]" />{chatLink ? "Tell them on WhatsApp" : "WhatsApp"}</a>
                  </DropdownMenuItem>
                )}
                {chatLink && (
                  <DropdownMenuItem className={MENU_ITEM} onSelect={copyLink} data-testid="copy-chat-link">
                    <Link2 className="h-[17px] w-[17px]" />Copy chat link
                  </DropdownMenuItem>
                )}
                <DropdownMenuItem className={MENU_ITEM} onSelect={() => setShowInfo((v) => !v)}>
                  <Info className="h-[17px] w-[17px]" />{showInfo ? "Hide details & note" : "Details & note"}
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        </div>
        {showInfo && (
          <div className="mt-3 max-h-[45svh] space-y-3 overflow-y-auto rounded-[14px] bg-background p-3.5 text-sm lg:max-h-[50svh]">
            <dl className="grid gap-x-3 gap-y-1 sm:grid-cols-[100px_1fr]">
              {info.map(([k, v]) => <div key={k} className="contents"><dt className="text-muted-foreground">{k}</dt><dd className="min-w-0 break-words font-medium">{v}</dd></div>)}
              {t.contact && <div className="contents"><dt className="text-muted-foreground">Contact</dt><dd className="min-w-0 break-words font-medium">{t.contact}</dd></div>}
            </dl>
            <div>
              <label htmlFor="report-note" className="text-xs font-semibold">Your private note <span className="font-normal text-muted-foreground">(the student never sees this)</span></label>
              <Textarea id="report-note" value={note} onChange={(e) => setNote(e.target.value.slice(0, 1000))} rows={2} className="mt-1 rounded-xl bg-card" placeholder="e.g. Cleared their face on 6 Dec." />
              <div className="mt-2 flex gap-2">
                {note !== t.note && <Button size="sm" variant="outline" className="h-10 rounded-full sm:h-9" disabled={!!busy} onClick={() => act("note", { note })}>{busy === "note" && <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />}Save note</Button>}
                <Button size="sm" variant="ghost" className="ml-auto h-10 rounded-full text-[#d70015] hover:text-[#d70015] dark:text-[#ff6961] dark:hover:text-[#ff6961] sm:h-9" disabled={!!busy} onClick={remove}>
                  {busy === "delete" ? <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" /> : <Trash2 className="mr-1.5 h-3.5 w-3.5" />}Delete report
                </Button>
              </div>
            </div>
          </div>
        )}
      </div>

      {/* Messages: grey student bubbles, deep-green lecturer bubbles (shared bubbles, recoloured here only) */}
      <div className="flex-1 overflow-y-auto px-3.5 py-[18px] sm:px-[18px] [&_.bg-card]:bg-[#e9e9eb] [&_.bg-card]:shadow-none dark:[&_.bg-card]:bg-[#2c2c2e] [&_.bg-primary]:bg-[var(--panel)] [&_.bg-primary]:text-white [&_.bg-primary]:shadow-none">
        <div className="flex flex-col gap-3">
          {t.messages.map((m) => m.from === "system"
            ? <SystemNote key={m.id} text={FOR_LECTURER[m.text] ?? m.text} at={m.at} />
            : <ChatBubble key={m.id} mine={m.from === "lecturer"} who={m.from === "student" ? (t.name || "Student") : "You"} text={m.text} images={m.imageUrls} at={m.at}
                receipt={m.from === "lecturer" ? (m.at <= (t.studentSeenAt || "") ? "seen" : "sent") : undefined} />)}
          <div ref={end} />
        </div>
      </div>

      {/* Quick replies + composer */}
      <div className="flex gap-2 overflow-x-auto border-t border-border px-3.5 pt-2.5 [scrollbar-width:none]">
        {QUICK_REPLIES.map((q) => (
          <button key={q} type="button" disabled={!!busy} onClick={() => act("quick", { text: q })}
            className="min-h-9 shrink-0 rounded-full bg-secondary px-3.5 text-[13px] font-medium transition-colors hover:bg-[#e5e5ea] disabled:opacity-50 dark:hover:bg-[#3a3a3c]">{q}</button>
        ))}
      </div>
      {/* Composer (shared): white bar, grey round attach button, deep-green round send button */}
      <div className="pb-[env(safe-area-inset-bottom)] lg:pb-0 lg:pr-[7.5rem] [&>div]:border-t-0 [&>div]:bg-card [&_button[aria-label='Attach_pictures']]:bg-secondary [&_button[aria-label='Send']]:bg-[var(--panel)] [&_button[aria-label='Send']]:text-white [&_textarea]:bg-card [&_textarea]:border-[#d1d1d6] dark:[&_textarea]:border-[#38383a]">{/* laptop: keeps Send clear of the floating Ask AI button */}
      <Composer keepOpen mode={{ kind: "text", placeholder: `Reply to ${t.name?.split(" ")[0] || "the student"}…`, attach: true, onSend: (text, images) => act("send", { text, images }) }} />
      </div>
    </section>
  );
}
