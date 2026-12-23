import { useCallback, useEffect, useState } from "react";
import { createFileRoute } from "@tanstack/react-router";
import { Check, ChevronRight, HelpCircle, Loader2, Merge, RefreshCw, ScanFace, UserX, X } from "lucide-react";
import { toast } from "sonner";
import { askConfirm } from "@/components/ConfirmHost";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Avatar, StatusPill } from "@/components/admin/ui";
import { supabase } from "@/lib/supabase";
import { decideFaceHelp, faceHelpClash, faceHelpPictures, listFaceHelp, resolveFaceHelpClash, type ClashSide, type FaceHelpItem, type FaceHelpStatus } from "@/lib/face-help-server";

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

  const waiting = count("pending");
  return (
    <main className="mx-auto flex max-w-[1140px] flex-col gap-5 px-4 py-6 sm:px-8 lg:py-7">
      <div className="flex flex-wrap items-end justify-between gap-3.5">
        <div className="min-w-0">
          <p className="text-[13px] font-semibold uppercase tracking-[0.4px] text-muted-foreground">
            {items && !fail ? (waiting ? `${waiting} waiting` : "Nobody waiting") : "Students who can't pass the face check"}
          </p>
          <h1 className="mt-1 text-[28px] font-bold tracking-[-0.6px] sm:text-[34px]">Face help</h1>
        </div>
        <button type="button" onClick={() => void load()}
          className="inline-flex h-10 items-center gap-2 rounded-full bg-card px-[17px] text-[15px] font-semibold transition-colors hover:bg-secondary">
          <RefreshCw className="h-4 w-4" /> Refresh
        </button>
      </div>
      <p className="max-w-2xl text-[15px] leading-[1.45] text-muted-foreground">
        These students failed the face check 3 times and sent you their live scan. Compare it with the face on file.
        <strong className="text-foreground"> It's them</strong> replaces the old face with the new scan and tells the student.
        <strong className="text-foreground"> Not them</strong> changes nothing, and that number can't ask again for 24 hours.
      </p>
      <div role="tablist" aria-label="Show" className="flex max-w-full self-start overflow-x-auto rounded-[10px] bg-[#e3e3e8] p-0.5 dark:bg-[#2c2c2e]">
        {TABS.map((t) => (
          <button key={t.id} type="button" role="tab" aria-selected={tab === t.id} onClick={() => setTab(t.id)}
            className={`h-10 shrink-0 rounded-lg px-3.5 text-[14px] font-semibold transition-colors sm:h-8 sm:px-4 ${tab === t.id ? "bg-white text-[#1c1c1e] shadow-[0_1px_3px_rgba(0,0,0,0.12)] dark:bg-[#636366] dark:text-white" : "text-foreground"}`}>
            {t.label}{items ? ` (${count(t.id)})` : ""}
          </button>
        ))}
      </div>
      {fail && <p className="rounded-[18px] bg-[#fff0f0] p-4 text-[15px] font-medium text-[#d70015] dark:bg-[#ff453a]/15 dark:text-[#ff6961]" role="alert">{fail}</p>}
      {items === null ? (
        <p className="flex items-center justify-center gap-2 rounded-[24px] bg-card py-16 text-[15px] text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" /> Loading…</p>
      ) : shown.length === 0 ? (
        <div className="flex flex-col items-center gap-2.5 rounded-[24px] bg-card px-6 py-14 text-center">
          <span className="flex h-12 w-12 items-center justify-center rounded-[14px] bg-[#e8f8ec] dark:bg-[#30d158]/15"><ScanFace className="h-6 w-6 text-[#248a3d] dark:text-[#30d158]" /></span>
          <p className="max-w-sm text-[15px] text-muted-foreground" data-testid="fh-empty">{TABS.find((t) => t.id === tab)!.empty}</p>
        </div>
      ) : (
        <div className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,320px),1fr))] gap-4">
          {shown.map((it) => <Card key={it.key} it={it} onDone={load} />)}
        </div>
      )}
    </main>
  );
}

function Card({ it, onDone }: { it: FaceHelpItem; onDone: () => Promise<void> }) {
  const [pics, setPics] = useState<{ live: string | null; saved: string | null; profile: string | null } | null>(null);
  const [busy, setBusy] = useState<"approve" | "reject" | null>(null);
  const [clash, setClash] = useState<Clash | "loading" | null>(null);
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
    if (!r.ok && r.reason === "face_exists") return void showClash();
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

  async function showClash() {
    const t = await token();
    if (!t) return toast.error("Sign in again.");
    setClash("loading");
    const r = await faceHelpClash({ data: { accessToken: t, key: it.key } }).catch(() => null);
    if (r && r.ok) return setClash(r);
    setClash(null);
    if (r && (r.reason === "already" || r.reason === "not_found")) { toast.error("This request changed. Refreshing."); return void onDone(); }
    toast.error(r && r.reason === "no_clash" ? "The face no longer matches another student. Press It's them again."
      : r && r.reason === "face_server" ? "The face server couldn't read the scan just now. Try again in a minute."
      : "This face is already saved for another student, but they couldn't be loaded. Try again, or check both students in person.", { duration: 9000 });
  }

  const meta = [it.department, it.level && `${it.level} L`].filter(Boolean).join(" · ");
  return (
    <article className="flex min-w-0 flex-col gap-3.5 rounded-[24px] bg-card p-[18px]" data-testid="fh-card">
      <div className="flex min-w-0 items-center gap-3">
        <Avatar src={pics?.profile} name={it.name || "?"} size={40} />
        <div className="min-w-0 flex-1">
          <p className="truncate text-[16px] font-semibold">{it.name || "No name"}</p>
          <p className="truncate text-[13px] text-muted-foreground"><span className="font-mono">{it.key}</span>{meta ? ` · ${meta}` : ""}</p>
        </div>
        {it.status === "pending" ? <StatusPill tone="amber">Waiting</StatusPill> : it.status === "approved" ? <StatusPill tone="green">It's them</StatusPill> : <StatusPill tone="red">Not them</StatusPill>}
      </div>
      <div className="flex items-start gap-2">
        <Pic label="Face on file" src={pics?.saved} loading={!pics} />
        <span className="shrink-0 self-center pb-5" aria-hidden><ChevronRight className="h-3.5 w-3.5 text-[#c7c7cc] dark:text-[#636366]" /></span>
        <Pic label="New live scan" src={pics?.live} loading={!pics} strong />
        <Pic label="Profile picture" src={pics?.profile} loading={!pics} />
      </div>
      <p className="text-[13px] text-muted-foreground">
        Sent {when(it.at)}{it.asks > 1 ? ` · asked ${it.asks} times` : ""}{it.decidedAt ? ` · decided ${when(it.decidedAt)}` : ""}
      </p>
      {clash === "loading" && <p className="flex items-center gap-2 text-[14px] text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" /> Finding the other student…</p>}
      {clash && clash !== "loading" && it.status === "pending" && (
        <ClashView it={it} c={clash} onClose={() => setClash(null)} onReload={async () => { await showClash(); }} onDone={onDone} />
      )}
      {it.status === "pending" && !clash && (
        <div className="flex gap-2">
          <button type="button" onClick={() => void decide("approve")} disabled={!!busy}
            className="inline-flex h-[42px] flex-1 items-center justify-center gap-1.5 rounded-full bg-[#1c1c1e] text-[15px] font-semibold text-white transition-colors hover:bg-black disabled:opacity-50 dark:bg-white dark:text-[#1c1c1e] dark:hover:bg-white/90">
            {busy === "approve" ? <Loader2 className="h-4 w-4 animate-spin" /> : <><Check className="h-4 w-4" /> It's them</>}
          </button>
          <button type="button" onClick={() => void decide("reject")} disabled={!!busy}
            className="inline-flex h-[42px] flex-1 items-center justify-center gap-1.5 rounded-full bg-secondary text-[15px] font-semibold text-[#d70015] transition-colors hover:bg-[#ffecec] disabled:opacity-50 dark:text-[#ff6961] dark:hover:bg-[#ff453a]/20">
            {busy === "reject" ? <Loader2 className="h-4 w-4 animate-spin" /> : <><X className="h-4 w-4" /> Not them</>}
          </button>
        </div>
      )}
    </article>
  );
}

function Pic({ label, src, loading, strong }: { label: string; src?: string | null; loading: boolean; strong?: boolean }) {
  return (
    <figure className="m-0 flex min-w-0 flex-1 flex-col gap-1.5">
      <div className={`flex aspect-square items-center justify-center overflow-hidden rounded-[16px] bg-secondary ${strong ? "ring-2 ring-[#34c759] ring-offset-2 ring-offset-card" : ""}`}>
        {loading ? <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" />
          : src ? <img src={src} alt={label} className="h-full w-full object-cover" />
          : <span className="px-2 text-center text-[11px] text-muted-foreground">None</span>}
      </div>
      <figcaption className={`text-center text-[12px] leading-tight ${strong ? "font-semibold text-foreground" : "text-muted-foreground"}`}>{label}</figcaption>
    </figure>
  );
}

type Clash = { score: number; mine: ClashSide; other: ClashSide };
const day = (iso: string | null) => (iso ? new Date(iso).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" }) : "—");
const ins = (n: number | null) => (n === null ? "—" : `${n} check-in${n === 1 ? "" : "s"}`);

function ClashView({ it, c, onClose, onReload, onDone }: { it: FaceHelpItem; c: Clash; onClose: () => void; onReload: () => Promise<void>; onDone: () => Promise<void> }) {
  const [sheet, setSheet] = useState<"join" | "clear" | null>(null);
  // Keep the record that has a real matric number; if both or neither do, the one asking now
  const [keep, setKeep] = useState<"mine" | "other">(!c.mine.hasMatric && c.other.hasMatric ? "other" : "mine");
  const [busy, setBusy] = useState(false);
  const kept = keep === "mine" ? c.mine : c.other, gone = keep === "mine" ? c.other : c.mine;
  const first = (n: string) => n.split(" ")[0] || "this student";

  async function go(action: "join" | "clear") {
    const t = await token();
    if (!t) return toast.error("Sign in again.");
    setBusy(true);
    const r = await resolveFaceHelpClash({ data: { accessToken: t, key: it.key, other: c.other.key, action, keep, origin: window.location.origin } }).catch(() => null);
    setBusy(false);
    if (!r) return toast.error("Couldn't reach the server. Check your internet and try again.");
    if (!r.ok) {
      if (r.reason === "changed") { setSheet(null); toast.error("Something changed since you opened this. Loading it again."); return void onReload(); }
      if (r.reason === "already" || r.reason === "not_found" || r.reason === "no_clash") { setSheet(null); toast.error("This request changed. Refreshing."); return void onDone(); }
      return toast.error(({
        another_clash: "This face also matches a third student, so nothing was changed. Check them in person.",
        face_exists: "This face also matches a third student. Check them in person.",
        face_server: "The face server couldn't read the scan just now. Nothing was changed. Try again in a minute.",
        not_lecturer: "Sign in again.",
        not_configured: "Server key missing (SUPABASE_SERVICE_ROLE_KEY).",
        error: "Couldn't finish it. Nothing important was lost. Try again.",
      } as Record<string, string>)[r.reason] ?? "Couldn't finish it. Try again.", { duration: 9000 });
    }
    setSheet(null);
    const told = r.notified ? " They've been notified." : " They haven't turned on notifications, so tell them to open the app.";
    toast.success(action === "join" ? `Records joined under ${r.key}. The new scan is now the face.${told}` : `${first(c.other.name)}'s face is cleared and ${first(c.mine.name)}'s face is saved.${told}`, { duration: 9000 });
    await onDone();
  }

  return (
    <div className="space-y-3 rounded-[18px] bg-[#fff3e0] p-3.5 dark:bg-[#ff9f0a]/15" data-testid="fh-clash">
      <p className="text-[15px] font-semibold text-[#b25000] dark:text-[#ffb340]">This face is already saved for another student</p>
      <div className="grid grid-cols-2 gap-2">
        <Side label="Asking now" s={c.mine} strong />
        <Side label="Face saved here" s={c.other} />
      </div>
      <p className="text-sm" data-testid="fh-score">Face match: <strong>very close ({c.score}%)</strong></p>
      <p className="font-semibold">Are they the same person?</p>
      <div className="grid gap-2">
        <Button className="h-11 justify-start rounded-full bg-[#1c1c1e] text-white hover:bg-black dark:bg-white dark:text-[#1c1c1e] dark:hover:bg-white/90" onClick={() => setSheet("join")} data-testid="fh-join"><Merge className="mr-2 h-4 w-4" /> Same person: join the two records</Button>
        <Button variant="outline" className="h-11 justify-start rounded-full border-0 bg-card" onClick={() => setSheet("clear")} data-testid="fh-clear"><UserX className="mr-2 h-4 w-4" /> Different people: clear the other face</Button>
        <Button variant="ghost" className="h-11 justify-start rounded-full" data-testid="fh-unsure"
          onClick={() => { onClose(); toast("Nothing changed. The request stays waiting. Check both students in person."); }}>
          <HelpCircle className="mr-2 h-4 w-4" /> Not sure: leave both, check in person
        </Button>
      </div>

      <Dialog open={sheet === "join"} onOpenChange={(o) => !busy && setSheet(o ? "join" : null)}>
        <DialogContent className="max-w-md rounded-[20px]">
          <DialogHeader>
            <DialogTitle>Join the two records</DialogTitle>
            <DialogDescription>Choose the number to keep.</DialogDescription>
          </DialogHeader>
          <div className="space-y-2" role="radiogroup">
            {(["mine", "other"] as const).map((k) => {
              const s = k === "mine" ? c.mine : c.other;
              return (
                <label key={k} className={`flex min-h-[44px] cursor-pointer items-start gap-3 rounded-[14px] border p-3 ${keep === k ? "border-[#34c759] bg-[#e8f8ec] dark:bg-[#30d158]/15" : ""}`}>
                  <input type="radio" name={`keep-${it.key}`} className="mt-1" checked={keep === k} onChange={() => setKeep(k)} data-testid={`fh-keep-${k}`} />
                  <span className="min-w-0 text-sm">
                    <span className="block font-mono font-semibold">{s.key}</span>
                    <span className="block text-muted-foreground">{s.name} · {s.hasMatric ? "Matric number" : "JAMB number only"} · {ins(s.checkins)}</span>
                  </span>
                </label>
              );
            })}
          </div>
          <ul className="list-disc space-y-1 pl-5 text-sm">
            <li>All check-ins and test results move to <strong className="font-mono">{kept.key}</strong>.</li>
            <li>The new scan becomes the face. The profile picture is kept.</li>
            <li><strong className="font-mono">{gone.key}</strong> is removed.</li>
            <li>{c.mine.name || "The student"} is told “Your face is confirmed”.</li>
          </ul>
          <div className="flex gap-2">
            <Button variant="outline" className="h-11 flex-1 rounded-full" onClick={() => setSheet(null)} disabled={busy}>Cancel</Button>
            <Button className="h-11 flex-1 rounded-full" onClick={() => void go("join")} disabled={busy} data-testid="fh-join-ok">{busy ? <Loader2 className="h-4 w-4 animate-spin" /> : "Join records"}</Button>
          </div>
        </DialogContent>
      </Dialog>

      <Dialog open={sheet === "clear"} onOpenChange={(o) => !busy && setSheet(o ? "clear" : null)}>
        <DialogContent className="max-w-md rounded-[20px]">
          <DialogHeader>
            <DialogTitle>Clear the other face</DialogTitle>
            <DialogDescription>Only do this if they are two different people.</DialogDescription>
          </DialogHeader>
          <ul className="list-disc space-y-1 pl-5 text-sm">
            <li>The new scan becomes <strong>{c.mine.name || c.mine.key}</strong>'s face.</li>
            <li><strong>{c.other.name || c.other.key}</strong> ({c.other.key}) must scan their face again before their next check-in. They show as “No face yet” on Students.</li>
            <li>Their saved check-ins don't change.</li>
          </ul>
          <div className="flex gap-2">
            <Button variant="outline" className="h-11 flex-1 rounded-full" onClick={() => setSheet(null)} disabled={busy}>Cancel</Button>
            <Button className="h-11 flex-1 rounded-full" onClick={() => void go("clear")} disabled={busy} data-testid="fh-clear-ok">{busy ? <Loader2 className="h-4 w-4 animate-spin" /> : "Clear it and save the new face"}</Button>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}

function Side({ label, s, strong }: { label: string; s: ClashSide; strong?: boolean }) {
  return (
    <div className="min-w-0 space-y-1 text-xs" data-testid="fh-side">
      <p className={`text-[10px] font-bold uppercase tracking-wide ${strong ? "text-[#248a3d] dark:text-[#30d158]" : "text-muted-foreground"}`}>{label}</p>
      <div className={`flex aspect-[3/4] items-center justify-center overflow-hidden rounded-[14px] bg-card ${strong ? "ring-2 ring-[#34c759]" : ""}`}>
        {s.face ? <img src={s.face} alt={s.name} className="h-full w-full object-cover" /> : <span className="text-[11px] text-muted-foreground">No picture</span>}
      </div>
      <p className="truncate text-sm font-semibold">{s.name || "No name"}</p>
      <p className="truncate font-mono">{s.key}</p>
      {s.utme && s.utme !== s.key && <p className="truncate font-mono text-muted-foreground">JAMB {s.utme}</p>}
      <p className="truncate text-muted-foreground">{[s.department, s.level && `${s.level} L`].filter(Boolean).join(" · ")}</p>
      <p className="text-muted-foreground">Registered {day(s.registered)}</p>
      <p className="text-muted-foreground">{ins(s.checkins)}</p>
    </div>
  );
}
