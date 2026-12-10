import { useCallback, useEffect, useState } from "react";
import { createFileRoute } from "@tanstack/react-router";
import { Check, Loader2, RefreshCw, X } from "lucide-react";
import { toast } from "sonner";
import { askConfirm } from "@/components/ConfirmHost";
import { Button } from "@/components/ui/button";
import { PageHeader, Panel, StatusPill } from "@/components/admin/ui";
import { supabase } from "@/lib/supabase";
import { decideFaceHelp, faceHelpPictures, listFaceHelp, type FaceHelpItem, type FaceHelpStatus } from "@/lib/face-help-server";

export const Route = createFileRoute("/admin/face-help")({
  head: () => ({ meta: [{ title: "Face help — Attendly" }] }),
  component: FaceHelpPage,
});

const TABS: { id: FaceHelpStatus; label: string; empty: string }[] = [
  { id: "pending", label: "Waiting", empty: "Nobody is waiting. When a student's face check fails 3 times, they can ask you here." },
  { id: "approved", label: "It's them", empty: "No confirmed students yet." },
  { id: "rejected", label: "Not them", empty: "Nothing here." },
];
const FAIL: Record<string, string> = {
  not_lecturer: "Sign out and sign in again.",
  not_configured: "This needs SUPABASE_SERVICE_ROLE_KEY in Vercel's environment variables.",
  error: "Couldn't load the list. Try again in a minute.",
};

async function token(): Promise<string | null> {
  const { data } = (await supabase?.auth.getSession()) ?? { data: { session: null } };
  return data.session?.access_token ?? null;
}
const when = (iso?: string) => (iso ? new Date(iso).toLocaleString(undefined, { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" }) : "");

function FaceHelpPage() {
  const [items, setItems] = useState<FaceHelpItem[] | null>(null);
  const [fail, setFail] = useState<string | null>(null);
  const [tab, setTab] = useState<FaceHelpStatus>("pending");

  const load = useCallback(async () => {
    setFail(null);
    const t = await token();
    if (!t) return setFail(FAIL.not_lecturer);
    const r = await listFaceHelp({ data: { accessToken: t } }).catch(() => null);
    if (!r || !r.ok) { setFail(FAIL[r ? r.reason : "error"]); setItems((x) => x ?? []); return; }
    setItems(r.items);
    window.dispatchEvent(new CustomEvent("att:facehelp", { detail: r.items.filter((i) => i.status === "pending").length }));
  }, []);
  useEffect(() => { void load(); }, [load]);

  const shown = (items ?? []).filter((i) => i.status === tab);
  const count = (s: FaceHelpStatus) => (items ?? []).filter((i) => i.status === s).length;

  return (
    <div className="space-y-5">
      <PageHeader eyebrow="Students who can't pass the face check" title="Face help"
        actions={<Button variant="outline" size="sm" onClick={() => void load()}><RefreshCw className="mr-1.5 h-3.5 w-3.5" /> Refresh</Button>} />
      <p className="max-w-2xl text-sm text-muted-foreground">
        These students failed the face check 3 times and sent you their live scan. Compare it with the face on file.
        <strong className="text-foreground"> It's them</strong> replaces the old face with the new scan and tells the student.
        <strong className="text-foreground"> Not them</strong> changes nothing, and that number can't ask again for 24 hours.
      </p>
      <div className="flex flex-wrap gap-2" role="tablist">
        {TABS.map((t) => (
          <button key={t.id} type="button" role="tab" aria-selected={tab === t.id} onClick={() => setTab(t.id)}
            className={`rounded-full px-4 py-2 text-sm font-medium ${tab === t.id ? "bg-foreground text-background" : "bg-secondary text-muted-foreground"}`}>
            {t.label}{items ? ` (${count(t.id)})` : ""}
          </button>
        ))}
      </div>
      {fail && <p className="text-sm font-medium text-red-700 dark:text-red-400" role="alert">{fail}</p>}
      {items === null ? (
        <p className="flex items-center gap-2 text-sm text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" /> Loading…</p>
      ) : shown.length === 0 ? (
        <Panel><p className="text-sm text-muted-foreground" data-testid="fh-empty">{TABS.find((t) => t.id === tab)!.empty}</p></Panel>
      ) : (
        <div className="grid gap-4 xl:grid-cols-2">
          {shown.map((it) => <Card key={it.key} it={it} onDone={load} />)}
        </div>
      )}
    </div>
  );
}

function Card({ it, onDone }: { it: FaceHelpItem; onDone: () => Promise<void> }) {
  const [pics, setPics] = useState<{ live: string | null; saved: string | null; profile: string | null } | null>(null);
  const [busy, setBusy] = useState<"approve" | "reject" | null>(null);
  useEffect(() => {
    let alive = true;
    (async () => {
      const t = await token(); if (!t) return;
      const r = await faceHelpPictures({ data: { accessToken: t, key: it.key } }).catch(() => null);
      if (alive) setPics(r && r.ok ? r : { live: null, saved: null, profile: null });
    })();
    return () => { alive = false; };
  }, [it.key, it.at]);

  async function decide(decision: "approve" | "reject") {
    const first = it.name.split(" ")[0] || "this student";
    const ok = await askConfirm(decision === "approve"
      ? `Confirm this is ${it.name}? The old face on file is replaced with this new scan, and ${first} is told to finish their profile.`
      : `Mark this scan as not ${it.name}? Nothing on their record changes, ${first} is told to see you in person, and this number can't ask again for 24 hours.`,
      { okText: decision === "approve" ? "Yes, it's them" : "Not them", danger: decision === "reject" });
    if (!ok) return;
    const t = await token();
    if (!t) return toast.error("Sign in again.");
    setBusy(decision);
    const r = await decideFaceHelp({ data: { accessToken: t, key: it.key, decision, origin: window.location.origin } }).catch(() => null);
    setBusy(null);
    if (!r) return toast.error("Couldn't reach the server. Check your internet and try again.");
    if (!r.ok) {
      return toast.error(({
        face_exists: "This face is already saved for another student, so nothing was changed. Check both students in person.",
        already: "This one was already decided. Refreshing.",
        not_found: "This request or student is no longer there. Refreshing.",
        not_lecturer: "Sign in again.",
        not_configured: "Server key missing (SUPABASE_SERVICE_ROLE_KEY).",
        error: "Couldn't save it. Try again.",
      } as const)[r.reason], { duration: 9000 });
    }
    toast.success(decision === "approve"
      ? `${first}'s face is updated.${r.notified ? " They've been notified." : " They haven't turned on notifications, so tell them to open the app."}`
      : `Marked as not ${first}.${r.notified ? " They've been told to see you." : ""}`);
    await onDone();
  }

  return (
    <Panel className="space-y-3">
      <div className="flex flex-wrap items-start justify-between gap-2" data-testid="fh-card">
        <div className="min-w-0">
          <p className="truncate font-semibold">{it.name || "No name"}</p>
          <p className="truncate font-mono text-xs text-muted-foreground">{it.key}</p>
          <p className="text-xs text-muted-foreground">{[it.department, it.level && `${it.level} L`].filter(Boolean).join(" · ")}</p>
        </div>
        <div className="text-right text-xs text-muted-foreground">
          {it.status === "pending" ? <StatusPill tone="amber">Waiting</StatusPill> : it.status === "approved" ? <StatusPill tone="green">It's them</StatusPill> : <StatusPill tone="red">Not them</StatusPill>}
          <p className="mt-1">Sent {when(it.at)}{it.asks > 1 ? ` · asked ${it.asks} times` : ""}</p>
          {it.decidedAt && <p>Decided {when(it.decidedAt)}</p>}
        </div>
      </div>
      <div className="grid grid-cols-3 gap-2">
        <Pic label="New live scan" src={pics?.live} loading={!pics} strong />
        <Pic label="Face on file" src={pics?.saved} loading={!pics} />
        <Pic label="Profile picture" src={pics?.profile} loading={!pics} />
      </div>
      {it.status === "pending" && (
        <div className="flex flex-wrap gap-2">
          <Button className="h-10 flex-1" onClick={() => void decide("approve")} disabled={!!busy}>{busy === "approve" ? <Loader2 className="h-4 w-4 animate-spin" /> : <><Check className="mr-1.5 h-4 w-4" /> It's them</>}</Button>
          <Button variant="outline" className="h-10 flex-1 text-red-700 dark:text-red-400" onClick={() => void decide("reject")} disabled={!!busy}>{busy === "reject" ? <Loader2 className="h-4 w-4 animate-spin" /> : <><X className="mr-1.5 h-4 w-4" /> Not them</>}</Button>
        </div>
      )}
    </Panel>
  );
}

function Pic({ label, src, loading, strong }: { label: string; src?: string | null; loading: boolean; strong?: boolean }) {
  return (
    <figure className="min-w-0">
      <div className={`flex aspect-[3/4] items-center justify-center overflow-hidden rounded-xl bg-secondary ${strong ? "ring-2 ring-primary" : ""}`}>
        {loading ? <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" />
          : src ? <img src={src} alt={label} className="h-full w-full object-cover" />
          : <span className="px-2 text-center text-[11px] text-muted-foreground">None</span>}
      </div>
      <figcaption className={`mt-1 text-center text-[11px] ${strong ? "font-semibold" : "text-muted-foreground"}`}>{label}</figcaption>
    </figure>
  );
}
