import { askConfirm } from "@/components/ConfirmHost";
import { createFileRoute } from "@tanstack/react-router";
import { useCallback, useEffect, useMemo, useState } from "react";
import { ArrowLeft, Check, Clock, ImageIcon, Inbox, Loader2, MessageCircle, Phone, RefreshCw, RotateCcw, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { PageHeader, Panel, StatusPill } from "@/components/admin/ui";
import { supabase } from "@/lib/supabase";
import { countReports, deleteReport, listReports, updateReport, type ReportStatus, type StudentReport } from "@/lib/reports-server";
import { TOPICS, topicLabel } from "@/lib/report-topics";

export const Route = createFileRoute("/admin/reports")({
  head: () => ({ meta: [{ title: "Reports — Attendly" }] }),
  component: ReportsPage,
});

const TABS: { id: ReportStatus; label: string; empty: string }[] = [
  { id: "new", label: "New", empty: "No new reports. When a student reports a problem, it appears here." },
  { id: "in_progress", label: "In progress", empty: "Nothing in progress. Open a new report and tap \"I'm on it\"." },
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

async function token(): Promise<string | null> {
  const { data } = (await supabase?.auth.getSession()) ?? { data: { session: null } };
  return data.session?.access_token ?? null;
}

function ago(iso: string): string {
  const s = Math.max(0, (Date.now() - new Date(iso).getTime()) / 1000);
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  if (s < 7 * 86400) return `${Math.floor(s / 86400)} d ago`;
  return new Date(iso).toLocaleDateString(undefined, { day: "numeric", month: "short" });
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
  const [reports, setReports] = useState<StudentReport[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const load = useCallback(async (which: ReportStatus) => {
    setLoading(true);
    try {
      const t = await token();
      if (!t) { setError(FAIL.not_lecturer); return; }
      const [list, c] = await Promise.all([listReports({ data: { accessToken: t, status: which } }), countReports({ data: { accessToken: t } })]);
      if (!list.ok) { setError(list.message ? `${FAIL[list.reason]} (${list.message})` : FAIL[list.reason]); setReports([]); return; }
      setError(null);
      setReports(list.reports);
      if (c.ok) { setCounts(c.counts); window.dispatchEvent(new CustomEvent("att:reports", { detail: c.counts.new })); }
    } catch {
      setError(FAIL.error); setReports([]);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { setReports(null); setSelected(null); load(tab); }, [tab, load]);

  const current = useMemo(() => reports?.find((r) => r.file === selected) ?? null, [reports, selected]);

  function changed(r: StudentReport | null, removedFrom?: ReportStatus) {
    // Moved out of this tab or deleted: drop it from the list; otherwise update it in place
    if (!r || r.status !== tab) {
      setReports((list) => list?.filter((x) => x.file !== selected) ?? null);
      setSelected(null);
      setCounts((c) => {
        if (!c) return c;
        const next = { ...c, [removedFrom ?? tab]: Math.max(0, c[removedFrom ?? tab] - 1) };
        if (r) next[r.status] += 1;
        window.dispatchEvent(new CustomEvent("att:reports", { detail: next.new }));
        return next;
      });
    } else {
      setReports((list) => list?.map((x) => (x.file === r.file ? { ...x, ...r, shotUrl: x.shotUrl } : x)) ?? null);
    }
  }

  return (
    <main className="mx-auto flex max-w-[1240px] flex-col gap-5 px-4 py-6 sm:px-8 lg:py-7">
      <PageHeader eyebrow="From students" title="Reports"
        actions={<Button variant="outline" onClick={() => load(tab)} disabled={loading}>{loading ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <RefreshCw className="mr-2 h-4 w-4" />}Refresh</Button>} />
      <p className="max-w-2xl text-sm text-muted-foreground">Problems students sent from the <strong className="text-foreground">Report a problem</strong> page. Tap one to read it, contact the student, and mark it resolved when it's fixed.</p>

      <div className="flex flex-wrap gap-2" role="tablist">
        {TABS.map((t) => (
          <button key={t.id} type="button" role="tab" aria-selected={tab === t.id} onClick={() => setTab(t.id)}
            className={`inline-flex h-9 items-center gap-1.5 rounded-full border px-3.5 text-sm font-medium transition-colors ${tab === t.id ? "border-foreground bg-foreground text-background" : "bg-card hover:bg-secondary"}`}>
            {t.label}
            {counts && <span className={`rounded-full px-1.5 text-xs font-bold ${tab === t.id ? "bg-background/20" : t.id === "new" && counts.new ? "bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-200" : "bg-secondary"}`}>{counts[t.id]}</span>}
          </button>
        ))}
      </div>

      {error && <p className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800 dark:border-red-900 dark:bg-red-950/30 dark:text-red-300">{error}</p>}

      <div className="grid gap-4 lg:grid-cols-[minmax(0,380px)_minmax(0,1fr)]">
        {/* List (hidden on phones while a report is open) */}
        <div className={current ? "hidden lg:block" : ""}>
          <Panel className="p-0">
            {reports === null ? (
              <div className="flex items-center justify-center gap-2 py-16 text-sm text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" /> Loading reports…</div>
            ) : reports.length === 0 ? (
              <div className="flex flex-col items-center gap-2 px-6 py-16 text-center text-sm text-muted-foreground">
                <Inbox className="h-8 w-8 opacity-60" />
                {TABS.find((t) => t.id === tab)!.empty}
              </div>
            ) : (
              <ul className="divide-y">
                {reports.map((r) => {
                  const Icon = TOPICS.find((t) => t.id === r.topic)?.icon ?? Inbox;
                  const on = r.file === selected;
                  return (
                    <li key={r.file}>
                      <button type="button" onClick={() => setSelected(r.file)} aria-current={on}
                        className={`flex w-full gap-3 px-4 py-3.5 text-left transition-colors ${on ? "bg-accent" : "hover:bg-secondary/60"}`}>
                        <span className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-secondary"><Icon className="h-4 w-4 text-primary" /></span>
                        <span className="min-w-0 flex-1">
                          <span className="flex items-center gap-2">
                            <span className="truncate text-sm font-semibold">{topicLabel(r.topic)}</span>
                            <span className="ml-auto shrink-0 text-xs text-muted-foreground">{ago(r.createdAt)}</span>
                          </span>
                          <span className="block truncate text-xs text-muted-foreground">{r.name || "No name"}{r.matric ? ` · ${r.matric}` : ""}</span>
                          <span className="mt-1 line-clamp-2 text-sm text-foreground/80">{r.message}</span>
                          {(r.hasShot || r.errorCode) && (
                            <span className="mt-1.5 flex gap-1.5 text-[11px] text-muted-foreground">
                              {r.hasShot && <span className="inline-flex items-center gap-1 rounded-full bg-secondary px-2 py-0.5"><ImageIcon className="h-3 w-3" /> Screenshot</span>}
                              {r.errorCode && <span className="rounded-full bg-secondary px-2 py-0.5 font-mono">{r.errorCode}</span>}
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

        {/* Detail */}
        {current ? (
          <ReportDetail key={current.file} report={current} onBack={() => setSelected(null)} onChanged={changed} />
        ) : (
          <Panel className="hidden min-h-[320px] items-center justify-center text-sm text-muted-foreground lg:flex">
            {reports?.length ? "Choose a report to read it." : " "}
          </Panel>
        )}
      </div>
    </main>
  );
}

function ReportDetail({ report: r, onBack, onChanged }: { report: StudentReport; onBack: () => void; onChanged: (r: StudentReport | null, removedFrom?: ReportStatus) => void }) {
  const [note, setNote] = useState(r.note);
  const [busy, setBusy] = useState<string | null>(null);
  const wa = r.contact ? whatsapp(r.contact) : null;
  const pill = STATUS_PILL[r.status];

  async function move(to: ReportStatus, label: string) {
    setBusy(label);
    try {
      const t = await token();
      if (!t) { toast.error(FAIL.not_lecturer); return; }
      const res = await updateReport({ data: { accessToken: t, file: r.file, from: r.status, to, note } });
      if (!res.ok) { toast.error(res.message ?? FAIL[res.reason]); return; }
      toast.success(to === r.status ? "Note saved." : to === "resolved" ? "Marked resolved." : to === "in_progress" ? "Moved to In progress." : "Moved back to New.");
      onChanged(res.report, r.status);
    } catch {
      toast.error("Couldn't save. Check your connection and try again.");
    } finally {
      setBusy(null);
    }
  }

  async function remove() {
    if (!(await askConfirm("Delete this report? It can't be brought back.", { okText: "Delete" }))) return;
    setBusy("delete");
    try {
      const t = await token();
      if (!t) { toast.error(FAIL.not_lecturer); return; }
      const res = await deleteReport({ data: { accessToken: t, file: r.file, status: r.status } });
      if (!res.ok) { toast.error(res.message ?? FAIL[res.reason]); return; }
      toast.success("Report deleted.");
      onChanged(null);
    } finally {
      setBusy(null);
    }
  }

  const facts: [string, string][] = [
    ["Reference", `R-${r.ref}`],
    ["Sent", new Date(r.createdAt).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })],
    ...(r.errorCode ? [["Error code", r.errorCode] as [string, string]] : []),
    ...(r.page ? [["Page", r.page] as [string, string]] : []),
    ["Phone", r.device || "Unknown"],
    ["App version", r.appVersion || "Unknown"],
  ];

  return (
    <Panel className="space-y-5">
      <button type="button" onClick={onBack} className="-mt-1 inline-flex items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground lg:hidden">
        <ArrowLeft className="h-4 w-4" /> All reports
      </button>

      <div className="flex flex-wrap items-start gap-3">
        <div className="min-w-0 flex-1">
          <h2 className="font-display text-xl font-semibold">{topicLabel(r.topic)}</h2>
          <p className="mt-0.5 text-sm text-muted-foreground">{r.name || "No name given"}{r.matric ? ` · ${r.matric}` : ""}</p>
        </div>
        <StatusPill tone={pill.tone}>{pill.text}</StatusPill>
      </div>

      <p className="whitespace-pre-wrap break-words rounded-2xl bg-secondary/60 p-4 text-[15px] leading-6">{r.message}</p>

      {r.hasShot && (
        r.shotUrl ? (
          <a href={r.shotUrl} target="_blank" rel="noreferrer" className="block overflow-hidden rounded-2xl border bg-secondary" title="Open full size">
            <img src={r.shotUrl} alt="Screenshot from the student" className="max-h-80 w-full object-contain" />
          </a>
        ) : <p className="text-xs text-muted-foreground">The screenshot couldn't be loaded. Refresh to try again.</p>
      )}

      <div>
        <p className="text-sm font-semibold">Contact</p>
        {r.contact ? (
          <div className="mt-2 flex flex-wrap gap-2">
            <Button asChild variant="outline" className="h-10"><a href={`tel:${r.contact.replace(/[^\d+]/g, "")}`}><Phone className="mr-2 h-4 w-4" /> Call {r.contact}</a></Button>
            {wa && <Button asChild variant="outline" className="h-10"><a href={wa} target="_blank" rel="noreferrer"><MessageCircle className="mr-2 h-4 w-4" /> WhatsApp</a></Button>}
          </div>
        ) : <p className="mt-1 text-sm text-muted-foreground">The student didn't leave a phone number.</p>}
      </div>

      <dl className="grid gap-x-4 gap-y-1.5 text-sm sm:grid-cols-[110px_1fr]">
        {facts.map(([k, v]) => (
          <div key={k} className="contents">
            <dt className="text-muted-foreground">{k}</dt>
            <dd className="min-w-0 break-words font-medium">{v}</dd>
          </div>
        ))}
      </dl>

      <div>
        <label htmlFor="report-note" className="text-sm font-semibold">Your note <span className="font-normal text-muted-foreground">(only you see this)</span></label>
        <Textarea id="report-note" value={note} onChange={(e) => setNote(e.target.value.slice(0, 1000))} rows={3} className="mt-2 rounded-xl" placeholder="e.g. Cleared their face, asked them to scan again." />
        {note !== r.note && (
          <Button variant="outline" size="sm" className="mt-2" disabled={!!busy} onClick={() => move(r.status, "note")}>
            {busy === "note" && <Loader2 className="mr-2 h-3.5 w-3.5 animate-spin" />}Save note
          </Button>
        )}
      </div>

      <div className="flex flex-wrap gap-2 border-t pt-4">
        {r.status === "new" && (
          <Button variant="outline" disabled={!!busy} onClick={() => move("in_progress", "progress")}>
            {busy === "progress" ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Clock className="mr-2 h-4 w-4" />}I'm on it
          </Button>
        )}
        {r.status !== "resolved" ? (
          <Button disabled={!!busy} onClick={() => move("resolved", "resolve")}>
            {busy === "resolve" ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Check className="mr-2 h-4 w-4" />}Mark resolved
          </Button>
        ) : (
          <Button variant="outline" disabled={!!busy} onClick={() => move("new", "reopen")}>
            {busy === "reopen" ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <RotateCcw className="mr-2 h-4 w-4" />}Reopen
          </Button>
        )}
        <Button variant="ghost" className="ml-auto text-destructive hover:text-destructive" disabled={!!busy} onClick={remove}>
          {busy === "delete" ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Trash2 className="mr-2 h-4 w-4" />}Delete
        </Button>
      </div>
    </Panel>
  );
}
