import { useCallback, useEffect, useState } from "react";
import { CheckCircle2, Loader2, RefreshCw, ScanFace, XCircle, AlertTriangle } from "lucide-react";
import { supabase } from "@/lib/supabase";
import { getFaceServerHealth, type FaceServerHealth } from "@/lib/face-status";

type View = { tone: "green" | "amber" | "red"; title: string; detail: string };

function describe(h: Extract<FaceServerHealth, { ok: true }>): View {
  const s = h.settings;
  const missing = (["FACE_SERVER_URL", "FACE_SERVER_KEY"] as const).filter((n) => s[n] !== "set");
  if (missing.length) {
    return {
      tone: "red", title: "Not connected",
      detail: `This site can't see ${missing.join(" and ")}. Add ${missing.length > 1 ? "them" : "it"} where this site is hosted (Vercel or Lovable), for the live site, then redeploy. Until then, only the phone's own face reader is used.`,
    };
  }
  const main = h.servers[0];
  if (!main?.awake && s.url_looks_right === false) {
    return { tone: "red", title: "Not connected", detail: `FACE_SERVER_URL points to ${s.url_host}. It should be the Space's direct address, ending in .hf.space.` };
  }
  if (!main?.awake) {
    return {
      tone: "amber", title: "Set up, but not answering",
      detail: "The settings are there, but the face server didn't answer. It may be waking up (free Spaces sleep): try again in a minute. If it keeps failing while the Space shows Running, the key here doesn't match the key on the Space.",
    };
  }
  if (h.columnMissing) {
    return { tone: "amber", title: "Connected, but faces can't be saved", detail: "The face server answers, but the database has no place for its face readings yet (face_embedding_sface column)." };
  }
  const n = h.enrolled;
  return {
    tone: "green", title: "Connected",
    detail: `The face server answered in ${main.ms < 1000 ? `${Math.max(1, main.ms)} ms` : `${(main.ms / 1000).toFixed(1)} s`}.${n != null ? ` ${n} student${n === 1 ? " has" : "s have"} a server face saved.` : ""} Every check-in is now also checked by the server.`,
  };
}

const TONES = {
  green: "border-emerald-200 bg-emerald-50 text-emerald-900 dark:border-emerald-900 dark:bg-emerald-950/30 dark:text-emerald-100",
  amber: "border-amber-200 bg-amber-50 text-amber-900 dark:border-amber-900 dark:bg-amber-950/30 dark:text-amber-100",
  red: "border-red-200 bg-red-50 text-red-900 dark:border-red-900 dark:bg-red-950/30 dark:text-red-100",
};

/** "Is Attendly using the face server?" in one line, with a button to check again. */
export function FaceServerStatus() {
  const [view, setView] = useState<View | null>(null);
  const [busy, setBusy] = useState(false);

  const check = useCallback(async () => {
    setBusy(true);
    try {
      const { data } = (await supabase?.auth.getSession()) ?? { data: { session: null } };
      const token = data.session?.access_token;
      if (!token) return;
      const h = await getFaceServerHealth({ data: { accessToken: token } });
      if (h.ok) setView(describe(h));
    } catch {
      setView({ tone: "amber", title: "Couldn't check", detail: "The check itself failed. Try again in a moment." });
    } finally {
      setBusy(false);
    }
  }, []);
  useEffect(() => { check(); }, [check]);

  const Icon = !view ? Loader2 : view.tone === "green" ? CheckCircle2 : view.tone === "amber" ? AlertTriangle : XCircle;
  return (
    <div className={`mt-4 flex items-start gap-3 rounded-2xl border px-4 py-3 text-sm ${view ? TONES[view.tone] : "bg-card text-muted-foreground"}`} role="status">
      <ScanFace className="mt-0.5 h-5 w-5 shrink-0 opacity-70" />
      <div className="min-w-0 flex-1">
        <p className="flex items-center gap-1.5 font-semibold">
          Face server: <Icon className={`h-4 w-4 ${!view ? "animate-spin" : ""}`} /> {view ? view.title : "checking…"}
        </p>
        {view && <p className="mt-0.5 leading-snug opacity-90">{view.detail}</p>}
      </div>
      <button type="button" onClick={check} disabled={busy} aria-label="Check the face server again"
        className="flex h-8 shrink-0 items-center gap-1.5 rounded-full border border-current/20 bg-background/60 px-3 text-xs font-semibold disabled:opacity-60">
        {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="h-3.5 w-3.5" />} Check
      </button>
    </div>
  );
}
