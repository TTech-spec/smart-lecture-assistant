import { createFileRoute } from "@tanstack/react-router";
import { friendlyError } from "@/lib/friendly-error";
import { useEffect, useState, useMemo } from "react";
import {
  Upload, BookOpen, Globe, Lock, FileText, Video, Plus, Pencil, Trash2, ExternalLink,
  CheckCircle2, X, ChevronDown, ChevronUp, Info, MoreHorizontal, MonitorPlay,
} from "lucide-react";
import { toast } from "sonner";
import { motion, AnimatePresence } from "framer-motion";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from "@/components/ui/select";
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  loadMaterials, addMaterial, updateMaterial, deleteMaterial, syncMaterialsFromSupabase,
  uploadMaterialFile, deleteMaterialFile, type Material, type MaterialFileType, type MaterialAccessType,
} from "@/lib/materials-store";
import { calcFees, NG_BANKS as FALLBACK_BANKS, OTHER_BANK } from "@/lib/payments-client";
import { listPayoutBanks, lookupBankAccount } from "@/lib/payments-server";
import { supabase } from "@/lib/supabase";
import { CheckCircle2 as AcctOk, Loader2 as AcctSpin, XCircle as AcctBad } from "lucide-react";

type MaterialsSearch = {
  accessType?: MaterialAccessType;
};

export const Route = createFileRoute("/admin/materials")({
  head: () => ({ meta: [{ title: "Materials — Attendly" }] }),
  validateSearch: (search: Record<string, unknown>): MaterialsSearch => ({
    accessType: search.accessType === "paid" ? "paid" : search.accessType === "free" ? "free" : undefined,
  }),
  component: MaterialsAdmin,
});

// Badge shown on each file's preview tile
const FILE_TYPE_CONFIG: Record<MaterialFileType, { label: string; icon: React.ElementType }> = {
  pdf:   { label: "PDF",   icon: FileText },
  video: { label: "VIDEO", icon: Video },
  doc:   { label: "DOC",   icon: FileText },
  ppt:   { label: "SLIDES", icon: MonitorPlay },
  link:  { label: "LINK",  icon: Globe },
};

// Shared looks (Apple-style)
const pillDark = "inline-flex h-10 items-center justify-center gap-2 rounded-full bg-[#1c1c1e] px-[17px] text-[15px] font-semibold text-white transition-opacity hover:opacity-90 disabled:opacity-50 dark:bg-white dark:text-black";
const pillGrey = "inline-flex h-10 items-center justify-center gap-2 rounded-full bg-secondary px-[17px] text-[15px] font-semibold text-foreground transition-colors hover:bg-[#e5e5ea] dark:hover:bg-[#3a3a3c]";
const fieldCls = "mt-1.5 h-11 rounded-xl border-0 bg-secondary text-[15px] shadow-none focus-visible:ring-2";
const labelCls = "text-[13px] font-semibold text-muted-foreground";

type Draft = {
  title: string;
  description: string;
  fileType: MaterialFileType;
  accessType: MaterialAccessType;
  price: string;
  currency: string;
  url: string;
  courseCode: string;
  topic: string;
  file: File | null;
  lecturerAccountNumber: string;
  lecturerBankCode: string;
  lecturerAccountName: string;
};

const emptyDraft: Draft = {
  title: "", description: "", fileType: "pdf", accessType: "free",
  price: "", currency: "NGN", url: "", courseCode: "", topic: "", file: null,
  lecturerAccountNumber: "", lecturerBankCode: "", lecturerAccountName: "",
};


function useMaterials() {
  const [materials, setMaterials] = useState<Material[]>(() => loadMaterials());
  useEffect(() => {
    syncMaterialsFromSupabase();
    const sync = () => setMaterials(loadMaterials());
    window.addEventListener("att:materials", sync);
    window.addEventListener("storage", sync);
    return () => {
      window.removeEventListener("att:materials", sync);
      window.removeEventListener("storage", sync);
    };
  }, []);
  return { materials, refresh: () => setMaterials(loadMaterials()) };
}

function MaterialsAdmin() {
  const { accessType: intentAccessType } = Route.useSearch();
  const { materials, refresh } = useMaterials();
  // null = not yet answered, false = dismissed, true = open form
  const [promptAnswer, setPromptAnswer] = useState<null | boolean>(null);
  const [formOpen, setFormOpen] = useState(false);
  const [draft, setDraft] = useState<Draft>(emptyDraft);
  const [saving, setSaving] = useState(false);
  // The material being edited (null = adding a new one)
  const [editing, setEditing] = useState<Material | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [expandedId, setExpandedId] = useState<string | null>(null);

  // If materials already exist, skip the prompt
  const hasExisting = materials.length > 0;

  // Arrived from the dashboard setup wizard with a free/paid intent — open the form pre-filled.
  useEffect(() => {
    if (!intentAccessType) return;
    setDraft({ ...emptyDraft, accessType: intentAccessType });
    setFormOpen(true);
    setPromptAnswer(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Banks with the codes Flutterwave pays out to (falls back to a built-in list)
  const [NG_BANKS, setBanks] = useState(FALLBACK_BANKS);
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const { data } = (await supabase?.auth.getSession()) ?? { data: { session: null } };
        const token = data.session?.access_token;
        if (!token) return;
        const r = await listPayoutBanks({ data: { accessToken: token } });
        if (!cancelled && r.ok && r.banks.length > 0) setBanks(r.banks);
      } catch { /* keep the built-in list */ }
    })();
    return () => { cancelled = true; };
  }, []);

  // Bank account check: shows the real account name before saving
  type Lookup = { state: "idle" | "checking" | "ok" | "fail" | "unavailable"; message?: string };
  const [lookup, setLookup] = useState<Lookup>({ state: "idle" });
  useEffect(() => {
    const code = draft.lecturerBankCode.trim();
    const acct = draft.lecturerAccountNumber;
    if (!/^\d{3,6}$/.test(code) || !/^\d{10}$/.test(acct)) { setLookup({ state: "idle" }); return; }
    let cancelled = false;
    setLookup({ state: "checking" });
    const t = setTimeout(async () => {
      try {
        const { data } = (await supabase?.auth.getSession()) ?? { data: { session: null } };
        const token = data.session?.access_token;
        if (!token) { if (!cancelled) setLookup({ state: "unavailable", message: "Sign in again to check the account name." }); return; }
        const r = await lookupBankAccount({ data: { accessToken: token, bankCode: code, accountNumber: acct } });
        if (cancelled) return;
        if (r.ok) {
          setLookup({ state: "ok" });
          setDraft((d) => ({ ...d, lecturerAccountName: r.accountName }));
        } else {
          setLookup({ state: /isn't set up|Sign in|SERVICE_ROLE/.test(r.message) ? "unavailable" : "fail", message: r.message });
        }
      } catch {
        if (!cancelled) setLookup({ state: "unavailable", message: "Couldn't reach the bank check. Type the name exactly as on the account." });
      }
    }, 500);
    return () => { cancelled = true; clearTimeout(t); };
  }, [draft.lecturerBankCode, draft.lecturerAccountNumber]);

  function upd<K extends keyof Draft>(k: K, v: Draft[K]) {
    setDraft((d) => ({ ...d, [k]: v }));
  }

  function openEditForm(m: Material) {
    setEditing(m);
    setDraft({
      title: m.title, description: m.description, fileType: m.fileType, accessType: m.accessType,
      price: m.price ? String(m.price) : "", currency: m.currency || "NGN", url: m.url,
      courseCode: m.courseCode, topic: m.topic, file: null,
      lecturerAccountNumber: m.lecturerAccountNumber ?? "", lecturerBankCode: m.lecturerBankCode ?? "", lecturerAccountName: m.lecturerAccountName ?? "",
    });
    setFormOpen(true);
    setPromptAnswer(true);
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  function openAddForm() {
    setEditing(null);
    setDraft(emptyDraft);
    setFormOpen(true);
    setPromptAnswer(true);
  }

  async function handleSave(e: React.FormEvent) {
    e.preventDefault();
    if (!draft.title.trim()) return toast.error("Please enter a material title.");

    // Either file or URL must be provided
    if (!draft.file && !draft.url.trim()) {
      return toast.error("Please upload a file or enter a URL.");
    }

    if (draft.accessType === "paid") {
      if (!draft.price || isNaN(Number(draft.price)) || Number(draft.price) <= 0) {
        return toast.error("Please enter a valid price for paid materials.");
      }
      if (!draft.lecturerAccountNumber.trim()) {
        return toast.error("Please enter your bank account number so students' payments can be sent to you.");
      }
      if (!/^\d{3,6}$/.test(draft.lecturerBankCode.trim())) {
        return toast.error(draft.lecturerBankCode.trim() ? "Bank code should be 3 to 6 digits." : "Please select your bank.");
      }
      if (lookup.state === "checking") {
        return toast.error("Still checking the bank account. Try again in a second.");
      }
      if (lookup.state === "fail") {
        return toast.error("That account number wasn't found at the selected bank. Check both before saving.");
      }
      if (!draft.lecturerAccountName.trim()) {
        return toast.error("Please enter your account name.");
      }
    }

    // An uploaded file lives in the free or the paid storage; switching needs the file again
    if (editing && !draft.file && draft.accessType !== editing.accessType && draft.url.trim() === editing.url
        && (editing.url.startsWith("storage:") || /\/storage\/v1\/object\//.test(editing.url))) {
      return toast.error(`To change this from ${editing.accessType} to ${draft.accessType}, choose the file again so it can be moved.`, { duration: 8000 });
    }

    setSaving(true);
    let finalUrl = draft.url.trim();
    let uploadedPath: string | null = null;
    try {
      // If file is uploaded, store it in Supabase Storage
      if (draft.file) {
        const tempId = crypto.randomUUID();
        const ext = draft.file.name.split(".").pop() || "bin";
        uploadedPath = `${tempId}.${ext}`;
        finalUrl = await uploadMaterialFile(draft.file, tempId, draft.accessType === "paid");
      }

      await (editing ? updateMaterial : addMaterial)({
        id: editing?.id ?? crypto.randomUUID(),
        title: draft.title.trim(),
        description: draft.description.trim(),
        fileType: draft.fileType,
        accessType: draft.accessType,
        price: draft.accessType === "paid" ? Number(draft.price) : 0,
        currency: draft.currency || "NGN",
        url: finalUrl,
        courseCode: draft.courseCode.trim().toUpperCase(),
        topic: draft.topic.trim(),
        uploadedAt: editing?.uploadedAt ?? new Date().toISOString(),
        ...(draft.accessType === "paid" && {
          lecturerAccountNumber: draft.lecturerAccountNumber.trim(),
          lecturerBankCode: draft.lecturerBankCode.trim(),
          lecturerAccountName: draft.lecturerAccountName.trim(),
        }),
      });
      toast.success(editing ? "Changes saved." : "Material uploaded and shared with students.");
      setEditing(null);
      setDraft(emptyDraft);
      setFormOpen(false);
      refresh();
    } catch (err) {
      // The file may have already landed in storage before this step failed —
      // remove it so a failed save never leaves an orphaned file students can't see.
      if (uploadedPath) await deleteMaterialFile(uploadedPath, draft.accessType === "paid");
      toast.error(`${editing ? "Your changes weren't saved." : "Your file wasn't published, so nothing was saved."} ${friendlyError(err, "Check your internet connection and try again.")}`, { duration: 8000 });
    } finally {
      setSaving(false);
    }
  }

  async function handleDelete(id: string) {
    setDeletingId(id);
    try {
      deleteMaterial(id);
      refresh();
      toast.success("Material removed.");
    } finally {
      setDeletingId(null);
    }
  }

  // Editing a material whose file was uploaded here: the file stays unless a new one is chosen
  const keepsFile = Boolean(editing && draft.url === editing.url && (editing.url.startsWith("storage:") || /\/storage\/v1\/object\//.test(editing.url)));

  const fees = useMemo(() => {
    const p = Number(draft.price);
    if (!draft.price || isNaN(p) || p <= 0) return null;
    return calcFees(p);
  }, [draft.price]);

  // Group the files by class (course code), keeping the store's order inside each group
  const groups = useMemo(() => {
    const map = new Map<string, Material[]>();
    for (const m of materials) {
      const key = m.courseCode.trim();
      map.set(key, [...(map.get(key) ?? []), m]);
    }
    return [...map.entries()].sort(([a], [b]) => (a === "" ? 1 : b === "" ? -1 : 0));
  }, [materials]);
  const classCount = groups.filter(([k]) => k !== "").length;

  return (
    <main className="mx-auto flex max-w-[1140px] flex-col gap-5 px-4 pb-16 pt-4 sm:px-6 lg:px-8 lg:pt-[18px]">
      {/* Page header */}
      <motion.div
        initial={{ opacity: 0, y: -8 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.35 }}
        className="flex flex-wrap items-end justify-between gap-3.5"
      >
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-x-2 text-[13px] font-semibold uppercase tracking-[0.4px] text-muted-foreground">
            {hasExisting ? (
              <>
                <span>
                  {materials.length} file{materials.length !== 1 ? "s" : ""}
                  {classCount > 0 && ` · ${classCount} class${classCount !== 1 ? "es" : ""}`}
                </span>
                <span className="inline-flex items-center gap-1 normal-case tracking-normal text-[#248a3d] dark:text-[#30d158]">
                  <BookOpen className="h-3.5 w-3.5" /> Visible to students
                </span>
              </>
            ) : (
              <span>Study materials</span>
            )}
          </div>
          <h1 className="mt-1 text-[34px] font-bold leading-tight tracking-[-0.6px]">Materials</h1>
          <p className="mt-0.5 text-[15px] text-muted-foreground">
            Share resources for students to read ahead of exams or tests.
          </p>
        </div>
        {hasExisting && (
          <button type="button" onClick={openAddForm} className={pillDark}>
            <Plus className="h-4 w-4" /> Upload
          </button>
        )}
      </motion.div>

      {/* ── PROMPT CARD (shown when no materials yet and not dismissed) ── */}
      <AnimatePresence>
        {!hasExisting && promptAnswer !== false && (
          <motion.section
            initial={{ opacity: 0, y: 12 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.97 }}
            transition={{ delay: 0.1, duration: 0.4 }}
            className="relative rounded-[22px] border-[1.5px] border-dashed border-[#c7c7cc] bg-card p-5 sm:p-[26px] dark:border-[#48484a]"
          >
            {/* Dismiss */}
            <button
              type="button"
              onClick={() => setPromptAnswer(false)}
              className="absolute right-3 top-3 flex h-10 w-10 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground"
              aria-label="Dismiss"
            >
              <X className="h-4 w-4" />
            </button>

            <div className="flex flex-wrap items-start gap-4 pr-8">
              <span className="flex h-[52px] w-[52px] shrink-0 items-center justify-center rounded-[14px] bg-secondary text-[#3a3a3c] dark:text-[#d1d1d6]">
                <Upload className="h-[26px] w-[26px]" />
              </span>
              <div className="min-w-0 flex-[1_1_260px]">
                <h2 className="text-[17px] font-semibold leading-snug">
                  Would you like to share study materials with your students?
                </h2>
                <p className="mt-0.5 text-[14px] text-muted-foreground">
                  Upload PDFs, videos, slides, or links for students to prepare ahead of their exams or tests.
                </p>
              </div>
            </div>

            {/* Access type teaser */}
            <div className="mt-5 overflow-hidden rounded-[14px] bg-secondary">
              <div className="flex items-start gap-3 p-3.5">
                <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-[9px] bg-[#34c759] text-white">
                  <Globe className="h-4 w-4" />
                </span>
                <div className="min-w-0">
                  <p className="text-[15px] font-semibold">Open Access (Free)</p>
                  <p className="text-[13px] text-muted-foreground">Any student can view or download with a direct link. No payment required.</p>
                </div>
              </div>
              <div className="ml-[58px] h-px bg-border" />
              <div className="flex items-start gap-3 p-3.5">
                <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-[9px] bg-[#ff9500] text-white">
                  <Lock className="h-4 w-4" />
                </span>
                <div className="min-w-0">
                  <p className="text-[15px] font-semibold">Paid Access</p>
                  <p className="text-[13px] text-muted-foreground">Set a price per material. Students see the cost before clicking through.</p>
                </div>
              </div>
            </div>

            {/* CTA row */}
            <div className="mt-5 flex flex-wrap gap-2">
              <button type="button" onClick={openAddForm} className={pillDark}>
                <Upload className="h-4 w-4" /> Yes, upload materials
              </button>
              <button type="button" data-tour="add-material" onClick={() => setPromptAnswer(false)} className={pillGrey}>
                Maybe later
              </button>
            </div>
          </motion.section>
        )}
      </AnimatePresence>

      {/* ── Upload strip (when files exist and the form is closed) ── */}
      {hasExisting && !formOpen && (
        <section className="flex flex-wrap items-center gap-4 rounded-[22px] border-[1.5px] border-dashed border-[#c7c7cc] bg-card p-5 sm:p-[26px] dark:border-[#48484a]">
          <span className="flex h-[52px] w-[52px] shrink-0 items-center justify-center rounded-[14px] bg-secondary text-[#3a3a3c] dark:text-[#d1d1d6]">
            <Upload className="h-[26px] w-[26px]" />
          </span>
          <div className="min-w-0 flex-[1_1_220px]">
            <div className="text-[17px] font-semibold">Share another file with a class</div>
            <div className="text-[14px] text-muted-foreground">PDF, Word, slides, a video or a link. Free or paid. Students see it in their study materials.</div>
          </div>
          <button type="button" onClick={openAddForm} className={pillGrey}>Choose file</button>
        </section>
      )}

      {/* ── ADD MATERIAL FORM ── */}
      <AnimatePresence>
        {formOpen && (
          <motion.form
            initial={{ opacity: 0, y: 10 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -6 }}
            transition={{ duration: 0.3 }}
            onSubmit={handleSave}
            className="rounded-[20px] bg-card p-5 sm:p-6"
          >
            <div className="flex items-center justify-between gap-3">
              <h2 className="min-w-0 truncate text-[22px] font-bold tracking-[-0.3px]">{editing ? `Edit: ${editing.title}` : "Add new material"}</h2>
              <button
                type="button"
                onClick={() => setFormOpen(false)}
                aria-label="Close form"
                className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-secondary text-foreground transition-colors hover:bg-[#e5e5ea] dark:hover:bg-[#3a3a3c]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="mt-4 grid gap-4 sm:grid-cols-2">
              {/* Title */}
              <div className="sm:col-span-2">
                <Label htmlFor="mat-title" className={labelCls}>Title <span className="text-destructive">*</span></Label>
                <Input
                  id="mat-title"
                  value={draft.title}
                  onChange={(e) => upd("title", e.target.value)}
                  placeholder="e.g. PSY101 Chapter 3 Notes"
                  className={fieldCls}
                />
              </div>

              {/* Description */}
              <div className="sm:col-span-2">
                <Label htmlFor="mat-desc" className={labelCls}>Description</Label>
                <Textarea
                  id="mat-desc"
                  value={draft.description}
                  onChange={(e) => upd("description", e.target.value)}
                  placeholder="What does this material cover? Any instructions for students?"
                  rows={2}
                  className="mt-1.5 resize-none rounded-xl border-0 bg-secondary text-[15px] shadow-none focus-visible:ring-2"
                />
              </div>

              {/* File Upload */}
              <div className="sm:col-span-2">
                <Label htmlFor="mat-file" className={labelCls}>Upload file (PDF, DOC, PPT)</Label>
                <label
                  htmlFor="mat-file"
                  className="mt-1.5 flex cursor-pointer flex-wrap items-center gap-3 rounded-[14px] border-[1.5px] border-dashed border-[#c7c7cc] p-3.5 transition-colors hover:bg-secondary/60 dark:border-[#48484a]"
                >
                  <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-[12px] bg-secondary text-[#3a3a3c] dark:text-[#d1d1d6]">
                    <Upload className="h-5 w-5" />
                  </span>
                  <span className="min-w-0 flex-1 break-words text-[15px] font-semibold">
                    {draft.file ? draft.file.name : keepsFile ? "Current file kept" : "Choose a file"}
                  </span>
                  <span className={pillGrey + " pointer-events-none h-9 bg-card text-[14px] dark:bg-[#3a3a3c]"}>{draft.file ? "Change" : "Browse"}</span>
                </label>
                <input
                  id="mat-file"
                  type="file"
                  accept=".pdf,.doc,.docx,.ppt,.pptx"
                  onChange={(e) => upd("file", e.target.files?.[0] || null)}
                  className="sr-only"
                />
                <p className="mt-1 text-[13px] text-muted-foreground">
                  {keepsFile ? "Your current file is kept. Choose a file only if you want to replace it." : "Upload a file directly. Stored in Supabase Storage. Recommended max: 50MB."}
                </p>
              </div>

              {/* URL */}
              <div className={keepsFile ? "hidden" : "sm:col-span-2"}>
                <Label htmlFor="mat-url" className={labelCls}>Or paste a link</Label>
                <Input
                  id="mat-url"
                  type="url"
                  value={draft.url}
                  onChange={(e) => upd("url", e.target.value)}
                  placeholder="https://drive.google.com/… or YouTube link"
                  className={fieldCls}
                />
                <p className="mt-1 text-[13px] text-muted-foreground">Paste a Google Drive, YouTube, Dropbox, or any public link.</p>
              </div>

              {/* File type */}
              <div>
                <Label className={labelCls}>File type</Label>
                <Select value={draft.fileType} onValueChange={(v) => upd("fileType", v as MaterialFileType)}>
                  <SelectTrigger className={fieldCls}>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="pdf">PDF Document</SelectItem>
                    <SelectItem value="video">Video</SelectItem>
                    <SelectItem value="doc">Word / Doc</SelectItem>
                    <SelectItem value="ppt">Slides / PPT</SelectItem>
                    <SelectItem value="link">Web Link</SelectItem>
                  </SelectContent>
                </Select>
              </div>

              {/* Course code */}
              <div>
                <Label htmlFor="mat-course" className={labelCls}>Course code</Label>
                <Input
                  id="mat-course"
                  value={draft.courseCode}
                  onChange={(e) => upd("courseCode", e.target.value)}
                  placeholder="e.g. PSY101"
                  className={fieldCls}
                />
              </div>

              {/* Topic */}
              <div>
                <Label htmlFor="mat-topic" className={labelCls}>Topic / tag</Label>
                <Input
                  id="mat-topic"
                  value={draft.topic}
                  onChange={(e) => upd("topic", e.target.value)}
                  placeholder="e.g. Cognition"
                  className={fieldCls}
                />
              </div>

              {/* Access type: iOS segmented control */}
              <div>
                <Label id="mat-access-label" className={labelCls}>Who can open it</Label>
                <div role="radiogroup" aria-labelledby="mat-access-label" className="mt-1.5 grid h-11 grid-cols-2 gap-0.5 rounded-xl bg-secondary p-[3px]">
                  {([
                    { v: "free", label: "Free", icon: Globe },
                    { v: "paid", label: "Paid", icon: Lock },
                  ] as const).map(({ v, label, icon: I }) => {
                    const on = draft.accessType === v;
                    return (
                      <button
                        key={v}
                        type="button"
                        role="radio"
                        aria-checked={on}
                        onClick={() => upd("accessType", v)}
                        className={`flex items-center justify-center gap-1.5 rounded-[9px] text-[14px] font-semibold transition-all ${on ? "bg-card text-foreground shadow-[0_1px_3px_rgba(0,0,0,0.12)] dark:bg-[#636366]" : "text-muted-foreground hover:text-foreground"}`}
                      >
                        <I className={`h-3.5 w-3.5 ${on ? (v === "free" ? "text-[#248a3d] dark:text-[#30d158]" : "text-[#c93400] dark:text-[#ff9f0a]") : ""}`} /> {label}
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Price + bank details (conditional on paid) */}
              <AnimatePresence>
                {draft.accessType === "paid" && (
                  <motion.div
                    initial={{ opacity: 0, height: 0 }}
                    animate={{ opacity: 1, height: "auto" }}
                    exit={{ opacity: 0, height: 0 }}
                    className="sm:col-span-2 space-y-4"
                  >
                    {/* ── Price row ── */}
                    <div className="grid gap-4 sm:grid-cols-2">
                      <div>
                        <Label htmlFor="mat-price" className={labelCls}>Your price (what you receive) <span className="text-destructive">*</span></Label>
                        <Input
                          id="mat-price"
                          type="number"
                          min={1}
                          step="1"
                          value={draft.price}
                          onChange={(e) => upd("price", e.target.value)}
                          placeholder="e.g. 2000"
                          className={fieldCls}
                        />
                      </div>
                      <div>
                        <Label className={labelCls}>Currency</Label>
                        <Select value={draft.currency} onValueChange={(v) => upd("currency", v)}>
                          <SelectTrigger className={fieldCls}><SelectValue /></SelectTrigger>
                          <SelectContent>
                            <SelectItem value="NGN">NGN (₦)</SelectItem>
                          </SelectContent>
                        </Select>
                      </div>
                    </div>

                    {/* ── Live fee breakdown (grouped list) ── */}
                    <AnimatePresence>
                      {fees && (
                        <motion.div
                          initial={{ opacity: 0, y: -4 }}
                          animate={{ opacity: 1, y: 0 }}
                          exit={{ opacity: 0, y: -4 }}
                        >
                          <div className="mb-1.5 flex items-center gap-1.5 px-1 text-[13px] font-semibold uppercase tracking-[0.4px] text-muted-foreground">
                            <Info className="h-3.5 w-3.5 shrink-0" /> What the student will be charged
                          </div>
                          <div className="overflow-hidden rounded-[14px] bg-secondary text-[15px]">
                            {[
                              ["Your price (you receive this)", fees.lecturerPrice],
                              ["Processing fee (payment gateway)", fees.platformFee],
                              ["Transfer fee (bank payout)", fees.transferFee],
                              ["Flutterwave fee (1.4%, max ₦2,000)", fees.gatewayFee],
                            ].map(([label, amt]) => (
                              <div key={label as string} className="flex justify-between gap-3 border-b border-border px-4 py-2.5">
                                <span className="min-w-0 text-muted-foreground">{label}</span>
                                <span className="shrink-0 tabular-nums">₦{(amt as number).toLocaleString()}</span>
                              </div>
                            ))}
                            <div className="flex justify-between gap-3 px-4 py-3 font-bold">
                              <span>Total student pays</span>
                              <span className="tabular-nums">₦{fees.totalCharge.toLocaleString()}</span>
                            </div>
                          </div>
                        </motion.div>
                      )}
                    </AnimatePresence>

                    {/* ── Lecturer bank details ── */}
                    <div className="space-y-3 rounded-[14px] bg-secondary p-4">
                      <div className="flex items-start gap-3">
                        <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-[9px] bg-[#ff9500] text-white">
                          <Lock className="h-4 w-4" />
                        </span>
                        <div className="min-w-0">
                          <p className="text-[15px] font-semibold">Your payout bank details</p>
                          <p className="text-[13px] text-muted-foreground">
                            Payments go directly to your bank account after each purchase. A ₦50 processing fee covers payment gateway charges.
                          </p>
                        </div>
                      </div>
                      <div className="grid gap-3 sm:grid-cols-2">
                        <div>
                          <Label htmlFor="mat-bank" className={labelCls}>Your bank <span className="text-destructive">*</span></Label>
                          <Select
                            value={draft.lecturerBankCode === "" ? "" : NG_BANKS.some((b) => b.code === draft.lecturerBankCode) ? draft.lecturerBankCode : OTHER_BANK}
                            onValueChange={(v) => { upd("lecturerBankCode", v === OTHER_BANK ? " " : v); }}>
                            <SelectTrigger id="mat-bank" className={fieldCls + " bg-card"}>
                              <SelectValue placeholder="Select bank" />
                            </SelectTrigger>
                            <SelectContent className="max-h-60">
                              {NG_BANKS.map((b) => (
                                <SelectItem key={b.code} value={b.code}>{b.name}</SelectItem>
                              ))}
                              <SelectItem value={OTHER_BANK}>Other bank (enter its code)</SelectItem>
                            </SelectContent>
                          </Select>
                          {/^\d{6}$/.test(draft.lecturerBankCode.trim()) && !NG_BANKS.some((b) => b.code === draft.lecturerBankCode.trim()) && (
                            <p className="mt-1.5 text-[12px] font-medium text-[#d70015] dark:text-[#ff453a]">This is an old 6-digit bank code. Payouts now go through Flutterwave: pick your bank from the list again.</p>
                          )}
                          {draft.lecturerBankCode !== "" && !NG_BANKS.some((b) => b.code === draft.lecturerBankCode) && (
                            <div className="mt-2">
                              <Input
                                id="mat-bank-code"
                                value={draft.lecturerBankCode.trim()}
                                onChange={(e) => upd("lecturerBankCode", e.target.value.replace(/\D/g, "").slice(0, 6) || " ")}
                                placeholder="Bank code, e.g. 058"
                                inputMode="numeric"
                                className={fieldCls + " mt-0 bg-card font-mono tracking-wider"}
                              />
                              <p className="mt-1 text-[12px] text-muted-foreground">Use the code from Flutterwave's bank list (usually 3 digits). A wrong code makes the payout fail.</p>
                            </div>
                          )}
                        </div>
                        <div>
                          <Label htmlFor="mat-acct" className={labelCls}>Account number <span className="text-destructive">*</span></Label>
                          <Input
                            id="mat-acct"
                            value={draft.lecturerAccountNumber}
                            onChange={(e) => upd("lecturerAccountNumber", e.target.value.replace(/\D/g, "").slice(0, 10))}
                            placeholder="0123456789"
                            maxLength={10}
                            className={fieldCls + " bg-card font-mono tracking-wider"}
                          />
                        </div>
                        <div className="sm:col-span-2">
                          <Label htmlFor="mat-acct-name" className={labelCls}>Account name <span className="text-destructive">*</span></Label>
                          <Input
                            id="mat-acct-name"
                            value={draft.lecturerAccountName}
                            onChange={(e) => upd("lecturerAccountName", e.target.value)}
                            readOnly={lookup.state === "ok" || lookup.state === "checking"}
                            placeholder={lookup.state === "unavailable" ? "Type the name exactly as on the account" : "Filled in from your bank"}
                            className={`${fieldCls} bg-card ${lookup.state === "ok" ? "font-semibold" : ""}`}
                          />
                          <p className={`mt-1.5 flex items-center gap-1.5 text-[13px] ${lookup.state === "ok" ? "text-[#248a3d] dark:text-[#30d158]" : lookup.state === "fail" ? "text-[#d70015] dark:text-[#ff453a]" : "text-muted-foreground"}`} aria-live="polite">
                            {lookup.state === "idle" && "Choose your bank and enter the 10-digit account number. We'll fetch the name from the bank."}
                            {lookup.state === "checking" && <><AcctSpin className="h-3.5 w-3.5 animate-spin" /> Checking with the bank…</>}
                            {lookup.state === "ok" && <><AcctOk className="h-3.5 w-3.5" /> Verified with the bank. Make sure this is your name.</>}
                            {lookup.state === "fail" && <><AcctBad className="h-3.5 w-3.5" /> {lookup.message}</>}
                          </p>
                          {lookup.state === "fail" && (
                            <button type="button" className="mt-1.5 min-h-10 text-left text-[13px] font-semibold text-foreground underline underline-offset-2"
                              onClick={() => setLookup({ state: "unavailable", message: "Type the name exactly as it appears on the account. Payouts go to this account, so double-check the number." })}>
                              These details are correct. Let me type the name myself
                            </button>
                          )}
                          <p className="hidden">
                            {lookup.state === "unavailable" && (lookup.message ?? "Couldn't check the account automatically.")}
                          </p>
                        </div>
                      </div>
                    </div>
                  </motion.div>
                )}
              </AnimatePresence>
            </div>

            <div className="mt-5 flex flex-wrap gap-2">
              <button type="submit" disabled={saving} className={pillDark}>
                {saving
                  ? <><span className="h-4 w-4 animate-spin rounded-full border-2 border-current border-t-transparent" /> Saving…</>
                  : <><CheckCircle2 className="h-4 w-4" /> {editing ? "Save changes" : "Save material"}</>
                }
              </button>
              <button type="button" onClick={() => setFormOpen(false)} className={pillGrey}>Cancel</button>
            </div>
          </motion.form>
        )}
      </AnimatePresence>

      {/* ── EXISTING MATERIALS, grouped by class ── */}
      {groups.map(([code, items], gi) => (
        <motion.section
          key={code || "__none"}
          initial={{ opacity: 0, y: 10 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ delay: 0.1 + gi * 0.05, duration: 0.35 }}
        >
          <h2 className="mb-2.5 text-[22px] font-bold tracking-[-0.3px]">
            {code || (classCount > 0 ? "Other materials" : "All materials")}
            <span className="ml-2 text-[15px] font-semibold text-muted-foreground">{items.length}</span>
          </h2>
          <div className="grid grid-cols-[repeat(auto-fill,minmax(220px,1fr))] gap-3.5">
            <AnimatePresence>
              {items.map((mat) => {
                const ft = FILE_TYPE_CONFIG[mat.fileType] || FILE_TYPE_CONFIG.link;
                const Icon = ft.icon;
                const isPaid = mat.accessType === "paid";
                const isExpanded = expandedId === mat.id;

                return (
                  <motion.article
                    key={mat.id}
                    layout
                    initial={{ opacity: 0, y: 8 }}
                    animate={{ opacity: 1, y: 0 }}
                    exit={{ opacity: 0, scale: 0.96 }}
                    transition={{ duration: 0.25 }}
                    className="flex min-w-0 flex-col gap-3.5 rounded-[20px] bg-card p-4"
                  >
                    {/* Preview tile */}
                    <a
                      href={mat.url}
                      target="_blank"
                      rel="noopener noreferrer"
                      aria-label={`Open ${mat.title}`}
                      className="relative flex aspect-[16/7] items-center sm:aspect-[16/10] justify-center rounded-[14px] bg-background transition-opacity hover:opacity-80 dark:bg-[#2c2c2e]"
                    >
                      <Icon className="h-10 w-10 text-[#c7c7cc] dark:text-[#636366]" />
                      <span className="absolute left-2.5 top-2.5 flex h-[22px] items-center rounded-md bg-[#1c1c1e] px-2 text-[11px] font-bold tracking-[0.5px] text-white dark:bg-white dark:text-black">
                        {ft.label}
                      </span>
                      {isPaid ? (
                        <span className="absolute right-2.5 top-2.5 inline-flex h-[22px] items-center gap-1 rounded-full bg-[#ff9500] px-2 text-[11px] font-bold text-white">
                          <Lock className="h-2.5 w-2.5" /> {mat.currency} {mat.price.toLocaleString()}
                        </span>
                      ) : (
                        <span className="absolute right-2.5 top-2.5 inline-flex h-[22px] items-center rounded-full bg-[#34c759] px-2 text-[11px] font-bold text-white">
                          Free
                        </span>
                      )}
                    </a>

                    <div className="min-w-0">
                      <div className="break-words text-[15px] font-semibold leading-snug">{mat.title}</div>
                      <div className="text-[13px] text-muted-foreground">
                        {mat.topic && <>{mat.topic} · </>}Added {new Date(mat.uploadedAt).toLocaleDateString()}
                      </div>
                      {mat.description && (
                        <p className={`mt-1 break-words text-[13px] text-muted-foreground ${isExpanded ? "" : "line-clamp-2"}`}>
                          {mat.description}
                        </p>
                      )}
                    </div>

                    <div className="mt-auto flex items-center justify-between gap-2">
                      <span className={`flex min-w-0 items-center gap-1.5 text-[13px] ${isPaid ? "text-[#c93400] dark:text-[#ff9f0a]" : "text-[#248a3d] dark:text-[#30d158]"}`}>
                        {isPaid ? <Lock className="h-3.5 w-3.5 shrink-0" /> : <Globe className="h-3.5 w-3.5 shrink-0" />}
                        <span className="truncate">{isPaid ? "Paid" : "Free for all"}</span>
                      </span>
                      <div className="flex shrink-0 items-center gap-1.5">
                        <a
                          href={mat.url}
                          target="_blank"
                          rel="noopener noreferrer"
                          title="Open link"
                          aria-label={`Open link for ${mat.title}`}
                          className="flex h-10 w-10 items-center justify-center rounded-full bg-secondary text-foreground transition-colors hover:bg-[#e5e5ea] dark:hover:bg-[#3a3a3c]"
                        >
                          <ExternalLink className="h-4 w-4" />
                        </a>
                        <DropdownMenu>
                          <DropdownMenuTrigger asChild>
                            <button
                              type="button"
                              aria-label={`More for ${mat.title}`}
                              disabled={deletingId === mat.id}
                              className="flex h-10 w-10 items-center justify-center rounded-full bg-secondary text-foreground transition-colors hover:bg-[#e5e5ea] disabled:opacity-50 dark:hover:bg-[#3a3a3c]"
                            >
                              <MoreHorizontal className="h-4 w-4" />
                            </button>
                          </DropdownMenuTrigger>
                          <DropdownMenuContent align="end" className="min-w-[180px] rounded-[14px]">
                            <DropdownMenuItem onClick={() => openEditForm(mat)} className="min-h-10 gap-2">
                              <Pencil className="h-4 w-4" /> Edit
                            </DropdownMenuItem>
                            {mat.description && (
                              <DropdownMenuItem onClick={() => setExpandedId(isExpanded ? null : mat.id)} className="min-h-10 gap-2">
                                {isExpanded ? <ChevronUp className="h-4 w-4" /> : <ChevronDown className="h-4 w-4" />}
                                {isExpanded ? "Show less" : "Show full description"}
                              </DropdownMenuItem>
                            )}
                            <DropdownMenuSeparator />
                            <DropdownMenuItem
                              onClick={() => handleDelete(mat.id)}
                              className="min-h-10 gap-2 text-[#d70015] focus:text-[#d70015] dark:text-[#ff453a] dark:focus:text-[#ff453a]"
                            >
                              <Trash2 className="h-4 w-4" /> Delete
                            </DropdownMenuItem>
                          </DropdownMenuContent>
                        </DropdownMenu>
                      </div>
                    </div>
                  </motion.article>
                );
              })}
            </AnimatePresence>
          </div>
        </motion.section>
      ))}

      {/* Empty after dismissing prompt */}
      {!hasExisting && promptAnswer === false && (
        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          transition={{ duration: 0.3 }}
          className="flex flex-col items-center rounded-[20px] bg-card px-6 py-12 text-center"
        >
          <span className="flex h-[52px] w-[52px] items-center justify-center rounded-[14px] bg-secondary text-muted-foreground">
            <BookOpen className="h-[26px] w-[26px]" />
          </span>
          <p className="mt-3 text-[17px] font-semibold">No materials uploaded yet.</p>
          <p className="mt-0.5 text-[14px] text-muted-foreground">Share a PDF, slides, a video or a link with your class.</p>
          <button type="button" onClick={openAddForm} className={pillDark + " mt-4"}>
            <Plus className="h-4 w-4" /> Upload your first material
          </button>
        </motion.div>
      )}
    </main>
  );
}
