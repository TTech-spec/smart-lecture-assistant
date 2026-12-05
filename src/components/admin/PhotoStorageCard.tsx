/**
 * "Where are my photos going?" Checks that Cloudinary is set up and working,
 * and counts where each check-in photo is actually stored.
 */
import { useState } from "react";
import { CheckCircle2, Cloud, Loader2, TriangleAlert } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { supabase } from "@/lib/supabase";
import { checkCloudinary, type CloudinaryCheck } from "@/lib/cloudinary-server";

type Counts = { total: number; cloudinary: number; supabase: number; inline: number; none: number; latest: "cloudinary" | "supabase" | "inline" | "none" | null; latestAt: string | null; studentPhotos: number };

const where = (photo: string | undefined): "cloudinary" | "supabase" | "inline" | "none" =>
  !photo ? "none" : photo.includes("res.cloudinary.com") ? "cloudinary" : photo.startsWith("data:") ? "inline" : photo.includes("/storage/v1/object/") ? "supabase" : "none";

async function countPhotos(): Promise<Counts> {
  if (!supabase) throw new Error("Database not configured.");
  const n = async (pattern?: string) => {
    let q = supabase!.from("attendance_records").select("id", { count: "exact", head: true });
    if (pattern) q = q.like("custom_fields->>photo", pattern);
    const { count, error } = await q;
    if (error) throw new Error(error.message);
    return count ?? 0;
  };
  const [total, cloudinary, sb, inline] = [await n(), await n("%res.cloudinary.com%"), await n("%/storage/v1/object/%"), await n("data:%")];
  const { count: studentPhotos } = await supabase.from("students").select("matric_number", { count: "exact", head: true }).not("photo", "is", null);
  // The newest check-in: only the start of its photo value, enough to tell where it went
  const { data: last } = await supabase.from("attendance_records").select("created_at, photo:custom_fields->>photo").order("created_at", { ascending: false }).limit(1);
  const row = (last?.[0] ?? null) as { created_at?: string; photo?: string } | null;
  return { total, cloudinary, supabase: sb, inline, none: Math.max(0, total - cloudinary - sb - inline), latest: row ? where(row.photo) : null, latestAt: row?.created_at ?? null, studentPhotos: studentPhotos ?? 0 };
}

const mb = (bytes: number) => bytes >= 1e9 ? `${(bytes / 1e9).toFixed(2)} GB` : `${(bytes / 1e6).toFixed(1)} MB`;

export function PhotoStorageCard() {
  const [busy, setBusy] = useState(false);
  const [cloud, setCloud] = useState<CloudinaryCheck | null>(null);
  const [counts, setCounts] = useState<Counts | null>(null);

  async function run() {
    setBusy(true);
    try {
      const { data } = (await supabase?.auth.getSession()) ?? { data: { session: null } };
      const t = data.session?.access_token;
      if (!t) { toast.error("Sign in again to run this check."); return; }
      const [c, k] = await Promise.all([
        checkCloudinary({ data: { accessToken: t } }).catch(() => ({ ok: false as const, message: "Couldn't run the Cloudinary check." })),
        countPhotos().catch(() => null),
      ]);
      setCloud(c); setCounts(k);
      if (!k) toast.error("Couldn't count the photos just now. Try again in a minute.");
    } finally { setBusy(false); }
  }

  const good = cloud?.ok && cloud.state === "working";
  return (
    <section className="rounded-2xl border bg-card p-4 shadow-soft sm:p-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="flex items-center gap-2 text-lg font-semibold"><Cloud className="h-5 w-5 text-primary" /> Photo storage</h2>
        <Button variant="outline" className="h-10" onClick={run} disabled={busy}>{busy ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : null}{cloud || counts ? "Check again" : "Check where photos go"}</Button>
      </div>
      <p className="mt-1 text-sm text-muted-foreground">Check-in photos should go to Cloudinary. This checks that it's set up and shows where your photos really are.</p>

      {cloud && (
        <div className={`mt-4 flex items-start gap-2.5 rounded-xl border p-3 text-sm ${good ? "border-primary/30 bg-primary/5" : "border-amber-300 bg-amber-50 dark:border-amber-800 dark:bg-amber-900/20"}`}>
          {good ? <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-primary" /> : <TriangleAlert className="mt-0.5 h-4 w-4 shrink-0 text-amber-700 dark:text-amber-300" />}
          <div className="min-w-0">
            {!cloud.ok && <p className="font-medium">{cloud.message}</p>}
            {cloud.ok && cloud.state === "working" && (<>
              <p className="font-medium">Cloudinary is connected and the keys work.</p>
              <p className="text-muted-foreground">Cloud “{cloud.cloudName}”{cloud.plan ? ` · ${cloud.plan} plan` : ""} · {cloud.files.toLocaleString()} files · {mb(cloud.storageBytes)} used</p>
            </>)}
            {cloud.ok && cloud.state === "not_configured" && (<>
              <p className="font-medium">Cloudinary is not set up on the server, so photos are going to Supabase.</p>
              <p className="text-muted-foreground">Missing in Vercel → Settings → Environment Variables: <span className="font-mono text-xs">{cloud.missing.join(", ")}</span>. Add them, then redeploy.</p>
            </>)}
            {cloud.ok && cloud.state === "bad_keys" && (<>
              <p className="font-medium">Cloudinary keys are saved but don't work, so photos are going to Supabase.</p>
              <p className="text-muted-foreground">{cloud.detail} Check the three CLOUDINARY values in Vercel, then redeploy.</p>
            </>)}
          </div>
        </div>
      )}

      {counts && (
        <div className="mt-4 text-sm">
          <p className="font-medium">Your {counts.total.toLocaleString()} check-in photos are stored:</p>
          <ul className="mt-2 divide-y rounded-xl border">
            <Line label="On Cloudinary" n={counts.cloudinary} note="Where they should be" />
            <Line label="In Supabase Storage" n={counts.supabase} note="Backup used when Cloudinary isn't available" warn={counts.supabase > 0} />
            <Line label="Inside the Supabase database" n={counts.inline} note="Heaviest: used when both uploads fail" warn={counts.inline > 0} />
            {counts.none > 0 && <Line label="No photo" n={counts.none} note="" />}
          </ul>
          {counts.latest && counts.latestAt && (
            <p className="mt-3 text-muted-foreground">Newest check-in ({new Date(counts.latestAt).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}): its photo went to <strong className="text-foreground">{counts.latest === "cloudinary" ? "Cloudinary" : counts.latest === "supabase" ? "Supabase Storage" : counts.latest === "inline" ? "the Supabase database" : "nowhere (no photo)"}</strong>.</p>
          )}
          <p className="mt-2 text-muted-foreground">Also in the database: {counts.studentPhotos.toLocaleString()} small student face pictures (about 8 KB each). These stay in Supabase so faces can be matched.</p>
        </div>
      )}
    </section>
  );
}

function Line({ label, n, note, warn }: { label: string; n: number; note: string; warn?: boolean }) {
  return (
    <li className="flex items-center justify-between gap-3 px-3 py-2.5">
      <span className="min-w-0"><span className="font-medium">{label}</span>{note && <span className="block text-xs text-muted-foreground">{note}</span>}</span>
      <span className={`shrink-0 text-base font-bold tabular-nums ${warn ? "text-amber-700 dark:text-amber-300" : ""}`}>{n.toLocaleString()}</span>
    </li>
  );
}
