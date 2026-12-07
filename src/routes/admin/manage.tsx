import { askConfirm } from "@/components/ConfirmHost";
import { createFileRoute, useLocation } from "@tanstack/react-router";
import { Textarea } from "@/components/ui/textarea";
import { LeafletMap } from "@/components/LeafletMap";
import { friendlyError } from "@/lib/friendly-error";
import { useEffect, useMemo, useRef, useState } from "react";
import { MapPin, Lock, Unlock, Users, Loader2, Plus, X, GraduationCap, ClipboardList, Activity, FileQuestion, Trash2, ToggleLeft, ToggleRight, ChevronDown, ChevronUp, Upload, Hash, KeyRound, RefreshCw, ChevronRight, Settings2, Banknote, History, Clock, Wifi, ListChecks, IdCard } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from "@/components/ui/select";
import {
  loadSettings, saveSettings, isWindowOpen, minutesRemaining, addSession, closeSession, clearSessions,
  addTest, deleteTest, setTestActive, updateTest,
  type AdminSettings, type AttendanceRecord, type AttendanceSession,
  type CustomField, type TestConfig, type TestType,
} from "@/lib/attendance-store";
import { parsePdfQuestions } from "@/lib/pdf-parser";
import { surveyAnchor } from "@/lib/geo";
import { AccountSettings } from "@/components/admin/AccountSettings";
import { PhotoStorageCard } from "@/components/admin/PhotoStorageCard";
import { useStore } from "@/hooks/use-store";
import { lecturerPayOutstanding, lecturerPaymentsSummary, paymentSetupCheck } from "@/lib/payments-server";
import { supabase } from "@/lib/supabase";
import { setLiveSwitch } from "@/lib/live-switches";

export const Route = createFileRoute("/admin/manage")({
  head: () => ({ meta: [{ title: "Tests & settings — Attendly" }] }),
  component: AdminDashboard,
});

type Tab = "settings" | "tests" | "stats" | "history";

const TABS: { key: Tab; label: string; icon: typeof Settings2 }[] = [
  { key: "settings", label: "Settings", icon: Settings2 },
  { key: "tests", label: "Tests", icon: FileQuestion },
  { key: "stats", label: "Earnings", icon: Banknote },
  { key: "history", label: "History", icon: History },
];

/** Which section a guided-tour marker lives in, so the tour can open it. */
const TOUR_TAB: Record<string, Tab> = {
  "auto-detect": "settings", radius: "settings", "custom-fields": "settings", "class-code-toggle": "settings",
  "save-settings": "settings", "open-form": "settings", "lock-form": "settings", "account-card": "settings",
  "new-test": "tests", "upload-pdf": "tests", "add-theory": "tests", "save-test": "tests", "test-toggle": "tests",
  earnings: "stats", payout: "stats",
};

function tabFromHash(hash: string): Tab | null {
  const h = hash.replace(/^#/, "");
  if (h === "tests-quizzes" || h === "tests") return "tests";
  if (h === "earnings" || h === "stats") return "stats";
  if (h === "history") return "history";
  if (h === "settings") return "settings";
  return null;
}

function AdminDashboard() {
  const location = useLocation();
  const [tab, setTab] = useState<Tab>(() => tabFromHash(location.hash) ?? "settings");
  const { settings, records, sessions, tests } = useStore();
  const [now, setNow] = useState(() => new Date());

  useEffect(() => {
    const t = setInterval(() => setNow(new Date()), 30_000);
    return () => clearInterval(t);
  }, []);

  // Links such as /admin/manage#tests-quizzes open the right section
  useEffect(() => {
    const t = tabFromHash(location.hash);
    if (t) setTab(t);
  }, [location.hash]);

  // The guided tour points at controls in other sections: switch to them
  useEffect(() => {
    const onStep = (e: Event) => {
      const mark = (e as CustomEvent<{ tour?: string }>).detail?.tour;
      const t = mark ? TOUR_TAB[mark] : undefined;
      if (t) setTab(t);
    };
    window.addEventListener("att:tour-step", onStep);
    return () => window.removeEventListener("att:tour-step", onStep);
  }, []);

  const todays = useMemo(() => {
    const k = new Date().toISOString().slice(0, 10);
    return records.filter((r) => r.dayKey === k);
  }, [records]);

  const open = isWindowOpen(settings, now);
  const minsLeft = minutesRemaining(settings, now);

  return (
    <main className="mx-auto w-full max-w-6xl px-4 pb-28 pt-5 sm:px-6 sm:pt-7 lg:pb-12">
      <div className="flex flex-wrap items-end justify-between gap-x-6 gap-y-3">
        <div className="min-w-0">
          <p className="text-[13px] text-muted-foreground">Class setup</p>
          <h1 className="mt-0.5 font-display text-2xl font-semibold tracking-tight sm:text-[28px]">Tests &amp; settings</h1>
        </div>
        <div className="inline-flex items-center gap-2 rounded-full border bg-card px-3 py-1.5 text-xs font-medium sm:text-sm">
          <span className={`h-2 w-2 rounded-full ${open ? "bg-[color:var(--color-success)]" : "bg-[color:var(--color-warning)]"}`} />
          {open ? <span>Form open · {minsLeft === Infinity ? "no limit" : `${minsLeft} min left`}</span> : <span>Form locked</span>}
        </div>
      </div>

      {/* Section switcher: one section at a time on every screen size */}
      <nav aria-label="Sections" className="sticky top-0 z-20 -mx-4 mt-5 bg-[#f6f8f8] px-4 py-2 dark:bg-background sm:-mx-6 sm:px-6">
        <div role="tablist" className="grid grid-cols-4 gap-1 rounded-2xl border bg-card p-1 sm:inline-grid sm:min-w-[420px]">
          {TABS.map(({ key, label, icon: Icon }) => {
            const active = tab === key;
            return (
              <button key={key} id={`tab-${key}`} role="tab" type="button" aria-selected={active} aria-controls={`panel-${key}`}
                onClick={() => { setTab(key); if (window.scrollY > 120) window.scrollTo({ top: 0 }); }}
                className={`flex h-10 min-w-0 items-center justify-center gap-1.5 rounded-xl px-2 text-[13px] font-medium transition-colors sm:px-4 sm:text-sm ${active ? "bg-primary text-primary-foreground shadow-sm" : "text-muted-foreground hover:bg-secondary hover:text-foreground"}`}>
                <Icon className="hidden h-4 w-4 shrink-0 sm:block" />
                <span className="truncate">{label}</span>
              </button>
            );
          })}
        </div>
      </nav>

      <div id="panel-settings" role="tabpanel" aria-labelledby="tab-settings" hidden={tab !== "settings"} className="mt-4">
        <SettingsCard />
        <div className="mt-5"><PhotoStorageCard /></div>
      </div>
      <div id="panel-tests" role="tabpanel" aria-labelledby="tab-tests" hidden={tab !== "tests"} className="mt-4">
        <TestManager tests={tests} />
      </div>
      <div id="panel-stats" role="tabpanel" aria-labelledby="tab-stats" hidden={tab !== "stats"} className="mt-4 grid gap-5">
        <StatsRow records={todays} allRecords={records} settings={settings} />
        <EarningsDisplay />
      </div>
      <div id="panel-history" role="tabpanel" aria-labelledby="tab-history" hidden={tab !== "history"} className="mt-4">
        <SessionsPanel sessions={sessions} records={records} settings={settings} />
      </div>
    </main>
  );
}

// ── Shared pieces ──────────────────────────────────────────────────────────────
function Card({ children, className = "", id }: { children: React.ReactNode; className?: string; id?: string }) {
  return <section id={id} className={`min-w-0 rounded-2xl border bg-card p-4 shadow-soft sm:p-5 ${className}`}>{children}</section>;
}

function CardTitle({ icon: Icon, children, hint, action }: { icon?: typeof MapPin; children: React.ReactNode; hint?: React.ReactNode; action?: React.ReactNode }) {
  return (
    <div className="flex flex-wrap items-start justify-between gap-x-3 gap-y-2">
      <div className="min-w-0">
        <h2 className="flex items-center gap-2 text-[15px] font-semibold">
          {Icon && <Icon className="h-4 w-4 shrink-0 text-[color:var(--color-primary)]" />} {children}
        </h2>
        {hint && <p className="mt-0.5 text-xs text-muted-foreground">{hint}</p>}
      </div>
      {action}
    </div>
  );
}

function Field({ label, hint, children, className = "" }: { label: React.ReactNode; hint?: React.ReactNode; children: React.ReactNode; className?: string }) {
  return (
    <div className={`min-w-0 ${className}`}>
      <Label className="text-sm">{label}</Label>
      <div className="mt-1">{children}</div>
      {hint && <p className="mt-1.5 text-xs text-muted-foreground">{hint}</p>}
    </div>
  );
}

/** Free OpenStreetMap preview of the class pin (loads only in the browser). */
function ClientMap({ lat, lng, radius }: { lat: number; lng: number; radius: number }) {
  const [ready, setReady] = useState(false);
  useEffect(() => setReady(true), []);
  // Typing a coordinate digit by digit would bounce the map: follow it after a pause
  const [center, setCenter] = useState({ lat, lng });
  useEffect(() => {
    const t = setTimeout(() => setCenter((c) => (c.lat === lat && c.lng === lng ? c : { lat, lng })), 500);
    return () => clearTimeout(t);
  }, [lat, lng]);
  if (!ready) return <div className="h-60 w-full bg-secondary/50" />;
  return <LeafletMap center={center} radius={radius} className="h-60 w-full" zoom={17} />;
}

// ── Radius hint ────────────────────────────────────────────────────────────────
function RadiusHint({ meters }: { meters: number }) {
  let description: string;
  let color: string;

  if (meters <= 30) {
    description = `Only students physically inside the same room (≤${meters}m) can sign attendance. Very strict — best for small classrooms.`;
    color = "text-blue-600 dark:text-blue-400";
  } else if (meters <= 75) {
    description = `Students within ${meters}m — roughly the same floor or corridor — can use the form. Good for small lecture rooms.`;
    color = "text-green-600 dark:text-green-400";
  } else if (meters <= 150) {
    description = `Students within ${meters}m of your pinned spot can sign attendance. This covers a standard lecture hall or classroom block.`;
    color = "text-green-600 dark:text-green-400";
  } else if (meters <= 300) {
    description = `${meters}m covers roughly 2–3 building lengths. Students in nearby classrooms or outside the building could still qualify.`;
    color = "text-amber-600 dark:text-amber-400";
  } else if (meters <= 600) {
    description = `${meters}m is a wide zone — about half a typical campus block. Students in other departments may be able to sign in.`;
    color = "text-amber-600 dark:text-amber-400";
  } else {
    description = `${meters}m is a very large area. Students far from your class may be able to sign attendance. Consider reducing the radius.`;
    color = "text-red-600 dark:text-red-400";
  }

  return (
    <p className={`mt-1.5 text-xs leading-snug ${color}`}>
      {description}
    </p>
  );
}

// ── Settings card ───────────────────────────────────────────────────────────────

function SettingsCard() {
  const { settings } = useStore();
  const [draft, setDraft] = useState<AdminSettings>(settings);
  const [pinning, setPinning] = useState(false);
  const [addingField, setAddingField] = useState(false);
  const [newFieldLabel, setNewFieldLabel] = useState("");
  const [newFieldPlaceholder, setNewFieldPlaceholder] = useState("");
  const [newFieldRequired, setNewFieldRequired] = useState(false);
  const [newCourse, setNewCourse] = useState("");
  const [newDepartment, setNewDepartment] = useState("");

  // Unsaved edits must survive a background refresh of the saved settings
  const dirty = useRef(false);
  const [hasChanges, setHasChanges] = useState(false);
  useEffect(() => {
    if (!dirty.current) setDraft(settings);
  }, [settings]);

  function update<K extends keyof AdminSettings>(k: K, v: AdminSettings[K]) {
    dirty.current = true;
    setHasChanges(true);
    setDraft((d) => ({ ...d, [k]: v }));
  }

  /** Save everything in the draft (edits included) and mark it clean. */
  function persist(next: AdminSettings) {
    dirty.current = false;
    setHasChanges(false);
    setDraft(next);
    saveSettings(next);
  }

  async function pinHere() {
    setPinning(true);
    try {
      const pos = await surveyAnchor();
      const acc = Math.round(pos.accuracy ?? 0);
      if (pos.accuracy == null || pos.accuracy > 60) {
        // Too rough to measure students from: keep the old pin
        toast.warning(`Too rough to use (±${acc} m). Move to a door or window and try again, or enter the coordinates by hand. On a laptop? Do this from your phone.`, { duration: 10000 });
        return;
      }
      const next = { ...draft, classLat: pos.lat, classLng: pos.lng };
      persist(next);
      toast.success(`Class location pinned (±${acc} m).`);
    } catch (e) {
      toast.error(friendlyError(e, "Could not read GPS."));
    } finally {
      setPinning(false);
    }
  }

  function save() {
    persist(draft);
    toast.success("Settings saved.");
  }

  function openWindow() {
    const sessionId = `ses-${Date.now()}`;
    if (draft.activeSessionId) {
      closeSession(draft.activeSessionId, new Date().toISOString());
    }
    const session: AttendanceSession = {
      id: sessionId,
      courseCode: draft.courseCode,
      level: draft.level,
      topic: draft.topic,
      openedAt: new Date().toISOString(),
    };
    addSession(session);
    const next: AdminSettings = {
      ...draft,
      windowOpenedAt: new Date().toISOString(),
      sessionOpenCount: (draft.sessionOpenCount || 0) + 1,
      activeSessionId: sessionId,
    };
    persist(next);
    toast.success("Attendance form opened.");
  }

  function closeWindow() {
    if (draft.activeSessionId) {
      closeSession(draft.activeSessionId, new Date().toISOString());
    }
    const next: AdminSettings = { ...draft, windowOpenedAt: null, activeSessionId: null };
    persist(next);
    toast.success("Attendance form locked.");
  }

  const [accountOpen, setAccountOpen] = useState(false);

  function addCourse() {
    const val = newCourse.trim().toUpperCase();
    if (!val) return toast.error("Enter a course code.");
    if ((draft.courses || []).includes(val)) return toast.error("Course already exists.");
    const next = { ...draft, courses: [...(draft.courses || []), val] };
    persist(next);
    setNewCourse("");
  }

  function removeCourse(code: string) {
    const next = { ...draft, courses: (draft.courses || []).filter((c) => c !== code) };
    persist(next);
  }

  function addDepartment() {
    const val = newDepartment.trim();
    if (!val) return toast.error("Enter a department name.");
    if ((draft.departments || []).map((d) => d.toLowerCase()).includes(val.toLowerCase())) return toast.error("Department already exists.");
    const next = { ...draft, departments: [...(draft.departments || []), val] };
    persist(next);
    setNewDepartment("");
  }

  function removeDepartment(dept: string) {
    const next = { ...draft, departments: (draft.departments || []).filter((d) => d !== dept) };
    persist(next);
  }

  function addCustomField() {
    if (!newFieldLabel.trim()) return toast.error("Field label is required.");
    const field: CustomField = {
      id: `field-${Date.now()}`,
      label: newFieldLabel.trim(),
      placeholder: newFieldPlaceholder.trim(),
      required: newFieldRequired,
    };
    dirty.current = true; setHasChanges(true);
    setDraft((d) => ({ ...d, customFields: [...(d.customFields || []), field] }));
    setNewFieldLabel(""); setNewFieldPlaceholder(""); setNewFieldRequired(false); setAddingField(false);
  }

  function removeCustomField(id: string) {
    dirty.current = true; setHasChanges(true);
    setDraft((d) => ({ ...d, customFields: (d.customFields || []).filter((f) => f.id !== id) }));
  }


  const pinned = typeof draft.classLat === "number" && typeof draft.classLng === "number" &&
    Math.abs(draft.classLat) <= 90 && Math.abs(draft.classLng) <= 180;

  function newClassCode(format: AdminSettings["classCodeFormat"]) {
    return format === "numbers"
      ? String(Math.floor(100000 + Math.random() * 900000))
      : `${(draft.courseCode || "CLS").replace(/\s/g, "").toUpperCase()}-${Math.floor(1000 + Math.random() * 9000)}`;
  }

  const chipList = (items: string[], onRemove: (v: string) => void, empty: string) => (
    <div className="flex flex-wrap gap-1.5">
      {items.map((v) => (
        <span key={v} className="inline-flex max-w-full items-center gap-1 rounded-full border bg-secondary/60 px-2.5 py-1 text-xs font-medium">
          <span className="truncate">{v}</span>
          <button type="button" onClick={() => onRemove(v)} aria-label={`Remove ${v}`} className="ml-0.5 shrink-0 text-muted-foreground transition-colors hover:text-destructive">
            <X className="h-3 w-3" />
          </button>
        </span>
      ))}
      {items.length === 0 && <p className="text-xs text-muted-foreground">{empty}</p>}
    </div>
  );

  return (
    <div className="grid items-start gap-5 lg:grid-cols-12">
      {/* ── Left: where the class is ─────────────────────────────────────── */}
      <div className="grid min-w-0 content-start gap-5 lg:col-span-5">
        <Card>
          <CardTitle icon={MapPin} hint="Students must be within the allowed radius of this pin.">Class location</CardTitle>
          <div className="mt-4 overflow-hidden rounded-xl border">
            {pinned ? (
              <>
                <ClientMap lat={draft.classLat as number} lng={draft.classLng as number} radius={draft.radiusMeters ?? 100} />
                <a href={`https://www.google.com/maps/search/?api=1&query=${draft.classLat},${draft.classLng}`} target="_blank" rel="noopener noreferrer"
                  className="block bg-background px-3 py-2 text-xs font-medium text-[color:var(--color-primary)] hover:underline">
                  Open in Google Maps ↗
                </a>
              </>
            ) : (
              <div className="flex h-40 items-center justify-center bg-secondary/40 px-4 text-center text-xs text-muted-foreground">
                No pin yet. Auto-detect in the hall, or paste coordinates below.
              </div>
            )}
          </div>
          <Button data-tour="auto-detect" onClick={pinHere} disabled={pinning} className="mt-3 w-full">
            {pinning ? <><Loader2 className="mr-2 h-4 w-4 animate-spin" /> Checking your location… about 15 seconds</> : <><MapPin className="mr-2 h-4 w-4" /> Auto-detect my location</>}
          </Button>
          <p className="mt-2 text-xs text-muted-foreground">
            Best from a <strong>phone</strong> while standing in the hall. A rough reading is not saved.
          </p>
          <div className="mt-4 grid grid-cols-2 gap-3">
            <Field label="Latitude">
              <Input type="number" step="any" inputMode="decimal" placeholder="e.g. 7.7161" value={draft.classLat ?? ""}
                onChange={(e) => { const v = parseFloat(e.target.value); update("classLat", isNaN(v) ? null : v); }} className="h-9 font-mono text-xs" />
            </Field>
            <Field label="Longitude">
              <Input type="number" step="any" inputMode="decimal" placeholder="e.g. 5.2522" value={draft.classLng ?? ""}
                onChange={(e) => { const v = parseFloat(e.target.value); update("classLng", isNaN(v) ? null : v); }} className="h-9 font-mono text-xs" />
            </Field>
          </div>
          <p className="mt-1.5 text-xs text-muted-foreground">Or paste the coordinates from Google Maps, then Save settings.</p>
        </Card>

        <Card>
          <CardTitle icon={ListChecks}>Distance &amp; network</CardTitle>
          <div className="mt-4 grid gap-4">
            <Field label="Allowed radius (metres)" className="[&_p]:mt-1" >
              <div data-tour="radius">
                <Input type="number" min={100} max={5000} inputMode="numeric" value={draft.radiusMeters || ""}
                  onChange={(e) => update("radiusMeters", Math.max(0, Number(e.target.value) || 0))}
                  onBlur={() => update("radiusMeters", Math.max(100, draft.radiusMeters || 0))} className="h-9" />
                <RadiusHint meters={draft.radiusMeters} />
              </div>
            </Field>
            <Field label={<span className="inline-flex items-center gap-1.5"><Wifi className="h-3.5 w-3.5" /> Campus internet addresses <span className="font-normal text-muted-foreground">(optional)</span></span>}
              hint='Check-ins from other networks are flagged for review, not blocked. Ask your IT unit for the campus Wi-Fi range, or copy the start of the "Network" address shown on flagged check-ins. Leave empty to turn this off.'>
              <Input value={draft.campusIpPrefixes ?? ""} onChange={(e) => update("campusIpPrefixes", e.target.value.replace(/[^0-9a-fA-F.:, ]/g, ""))} placeholder="e.g. 102.89., 41.58.10." className="h-9 font-mono text-xs" />
            </Field>
          </div>
        </Card>
      </div>

      {/* ── Right: what the class is and how the form behaves ───────────── */}
      <div className="grid min-w-0 content-start gap-5 lg:col-span-7">
        <Card>
          <CardTitle icon={GraduationCap}>Class details</CardTitle>
          <div className="mt-4 grid gap-4 sm:grid-cols-2">
            <Field label="Course code">
              <Input value={draft.courseCode ?? ""} onChange={(e) => update("courseCode", e.target.value)} placeholder="CSC 401" className="h-9" />
            </Field>
            <Field label="Level">
              <Input value={draft.level ?? ""} onChange={(e) => update("level", e.target.value)} placeholder="400" list="level-options" inputMode="numeric" className="h-9" />
              <datalist id="level-options">
                {["100", "200", "300", "400", "500", "600"].map((l) => <option key={l} value={l} />)}
              </datalist>
            </Field>
            <Field label="Topic" className="sm:col-span-2">
              <Input value={draft.topic ?? ""} onChange={(e) => update("topic", e.target.value)} placeholder="Distributed Systems" className="h-9" />
            </Field>
            <Field label={<span className="inline-flex items-center gap-1.5"><Clock className="h-3.5 w-3.5" /> Form open for (minutes)</span>} hint="0 means no time limit.">
              <Input type="number" min={0} max={720} inputMode="numeric" value={draft.windowMinutes ?? 15} onChange={(e) => update("windowMinutes", Math.max(0, Number(e.target.value) || 0))} className="h-9" />
            </Field>
            <button type="button" onClick={() => update("levelRestricted", !draft.levelRestricted)} aria-pressed={Boolean(draft.levelRestricted)}
              className={`flex items-start gap-3 rounded-xl border p-3 text-left transition-colors sm:self-end ${draft.levelRestricted ? "border-primary/40 bg-primary/5" : "border-dashed bg-secondary/40"}`}>
              <span className={`mt-0.5 flex h-5 w-9 shrink-0 items-center rounded-full transition-colors ${draft.levelRestricted ? "bg-primary" : "bg-muted-foreground/30"}`}>
                <span className={`mx-0.5 h-4 w-4 rounded-full bg-white shadow transition-transform duration-200 ${draft.levelRestricted ? "translate-x-4" : "translate-x-0"}`} />
              </span>
              <span className="min-w-0">
                <span className="block text-sm font-medium leading-tight">Only {draft.level ? `${draft.level} Level` : "the chosen level"} can sign</span>
                <span className="mt-0.5 block text-xs text-muted-foreground">{draft.levelRestricted ? "Other levels are blocked." : "Off: every level can submit."}</span>
              </span>
            </button>
          </div>
        </Card>

        <div className="grid gap-5 md:grid-cols-2">
          <Card>
            <CardTitle icon={ClipboardList}
              action={!addingField && (
                <button data-tour="custom-fields" type="button" onClick={() => setAddingField(true)} className="inline-flex items-center gap-1 text-xs font-medium text-[color:var(--color-primary)] hover:underline">
                  <Plus className="h-3 w-3" /> Add field
                </button>
              )}>
              Extra sign-in fields
            </CardTitle>
            <div className="mt-3 space-y-1.5">
              {(draft.customFields || []).map((field) => (
                <div key={field.id} className="flex items-center gap-2 rounded-lg border bg-secondary/60 px-3 py-2">
                  <span className="min-w-0 flex-1 truncate text-sm">{field.label}</span>
                  {field.required && <span className="shrink-0 text-xs text-muted-foreground">required</span>}
                  <button type="button" onClick={() => removeCustomField(field.id)} aria-label={`Remove ${field.label}`} className="shrink-0 text-muted-foreground transition-colors hover:text-destructive">
                    <X className="h-3.5 w-3.5" />
                  </button>
                </div>
              ))}
              {(draft.customFields || []).length === 0 && !addingField && (
                <p className="text-xs text-muted-foreground">Questions students must answer when signing in, e.g. Faculty or State of origin.</p>
              )}
            </div>
            {addingField && (
              <div className="mt-3 space-y-2 rounded-xl border bg-secondary/40 p-3">
                <Input value={newFieldLabel} onChange={(e) => setNewFieldLabel(e.target.value)} placeholder="Field label (e.g. Faculty)" className="h-9 text-sm" autoFocus />
                <Input value={newFieldPlaceholder} onChange={(e) => setNewFieldPlaceholder(e.target.value)} placeholder="Hint (e.g. Science)" className="h-9 text-sm" />
                <label className="flex cursor-pointer items-center gap-2 text-sm">
                  <input type="checkbox" checked={newFieldRequired} onChange={(e) => setNewFieldRequired(e.target.checked)} className="rounded" /> Required
                </label>
                <div className="grid grid-cols-2 gap-2">
                  <Button size="sm" onClick={addCustomField}>Add</Button>
                  <Button size="sm" variant="outline" onClick={() => { setAddingField(false); setNewFieldLabel(""); setNewFieldPlaceholder(""); setNewFieldRequired(false); }}>Cancel</Button>
                </div>
              </div>
            )}
          </Card>

          <Card>
            <CardTitle icon={IdCard}
              action={
                <button data-tour="profile-check-toggle" type="button" aria-pressed={Boolean(draft.profileCheckEnabled)}
                  onClick={async () => {
                    const value = !draft.profileCheckEnabled;
                    persist({ ...draft, profileCheckEnabled: value });
                    // Saved by the server too, and checked: students only see the button if this lands
                    const { data: auth } = (await supabase?.auth.getSession()) ?? { data: { session: null } };
                    const token = auth.session?.access_token;
                    const saved = token ? await setLiveSwitch({ data: { accessToken: token, setting: "profileCheckEnabled", value } }).catch(() => null) : null;
                    if (!saved?.ok || saved.profile !== value) toast.error("Couldn't save Check my profile to the database. Sign in again and try once more.");
                  }}
                  className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-semibold ${draft.profileCheckEnabled ? "bg-[#e7f8f1] text-[#0b6b4f] dark:bg-emerald-900/30 dark:text-emerald-300" : "bg-secondary text-muted-foreground"}`}>
                  {draft.profileCheckEnabled ? <><ToggleRight className="h-4 w-4" /> Active</> : <><ToggleLeft className="h-4 w-4" /> Off</>}
                </button>
              }>
              Check my profile
            </CardTitle>
            <p className="mt-2 text-sm text-muted-foreground">
              {draft.profileCheckEnabled
                ? "Students see a \"Check my profile\" button on the home page. They type their matric or UTME number and see their name and department, then add a missing matric number or face."
                : "Off: the \"Check my profile\" button is hidden from the home page. Turn it on to let students check their name and department, and add a missing matric number or face."}
            </p>
          </Card>

          <Card>
            <CardTitle icon={KeyRound}
              action={
                <button data-tour="class-code-toggle" type="button" aria-pressed={Boolean(draft.classCodeEnabled)}
                  onClick={() => {
                    const next = { ...draft, classCodeEnabled: !draft.classCodeEnabled };
                    if (!draft.classCode) next.classCode = newClassCode(draft.classCodeFormat);
                    persist(next);
                  }}
                  className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-semibold ${draft.classCodeEnabled ? "bg-[#e7f8f1] text-[#0b6b4f] dark:bg-emerald-900/30 dark:text-emerald-300" : "bg-secondary text-muted-foreground"}`}>
                  {draft.classCodeEnabled ? <><ToggleRight className="h-4 w-4" /> Active</> : <><ToggleLeft className="h-4 w-4" /> Off</>}
                </button>
              }>
              Class code
            </CardTitle>
            {draft.classCodeEnabled ? (
              <div className="mt-3 space-y-3">
                <div className="grid grid-cols-2 gap-2">
                  {([["numbers", "Numbers", Hash], ["id", "ID format", KeyRound]] as const).map(([k, label, Icon]) => (
                    <button key={k} type="button" onClick={() => persist({ ...draft, classCodeFormat: k, classCode: newClassCode(k) })}
                      className={`inline-flex items-center justify-center gap-1 rounded-lg border px-2 py-1.5 text-xs font-medium transition-colors ${draft.classCodeFormat === k ? "border-[color:var(--color-primary)] bg-[color:var(--color-primary)] text-primary-foreground" : "bg-card text-muted-foreground hover:border-[color:var(--color-primary)]"}`}>
                      <Icon className="h-3 w-3" /> {label}
                    </button>
                  ))}
                </div>
                <div className="flex items-center gap-2">
                  <div className="min-w-0 flex-1 truncate rounded-lg border bg-secondary/60 px-3 py-2 text-center font-mono text-lg font-bold tracking-widest text-[color:var(--color-primary)]">
                    {draft.classCode || "—"}
                  </div>
                  <button type="button" title="Generate new code" aria-label="Generate new code" onClick={() => persist({ ...draft, classCode: newClassCode(draft.classCodeFormat) })}
                    className="rounded-lg border bg-card p-2.5 transition-colors hover:bg-secondary">
                    <RefreshCw className="h-4 w-4 text-muted-foreground" />
                  </button>
                </div>
                <p className="text-xs text-muted-foreground">Students of any level get a unique code tied to their matric number.</p>
              </div>
            ) : (
              <p className="mt-3 text-xs text-muted-foreground">Give each student a personal code to sign in with. Switch on to generate one.</p>
            )}
          </Card>
        </div>

        <div className="grid gap-5 md:grid-cols-2">
          <Card>
            <CardTitle icon={GraduationCap}>My courses</CardTitle>
            <div className="mt-3">{chipList(draft.courses || [], removeCourse, "No courses yet.")}</div>
            <div className="mt-3 flex gap-2">
              <Input value={newCourse} onChange={(e) => setNewCourse(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); addCourse(); } }} placeholder="e.g. PSY104" className="h-9 text-sm" />
              <Button type="button" size="sm" onClick={addCourse} className="h-9 shrink-0" aria-label="Add course"><Plus className="h-3.5 w-3.5" /></Button>
            </div>
          </Card>
          <Card>
            <CardTitle icon={ClipboardList}>My departments</CardTitle>
            <div className="mt-3">{chipList(draft.departments || [], removeDepartment, "No departments yet.")}</div>
            <div className="mt-3 flex gap-2">
              <Input value={newDepartment} onChange={(e) => setNewDepartment(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); addDepartment(); } }} placeholder="e.g. Economics" className="h-9 text-sm" />
              <Button type="button" size="sm" onClick={addDepartment} className="h-9 shrink-0" aria-label="Add department"><Plus className="h-3.5 w-3.5" /></Button>
            </div>
          </Card>
        </div>

        <button data-tour="account-card" type="button" onClick={() => setAccountOpen(true)}
          className="flex w-full items-center gap-3 rounded-2xl border bg-card p-4 text-left shadow-soft transition-colors hover:bg-secondary/40">
          <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary"><KeyRound className="h-4 w-4" /></span>
          <span className="min-w-0 flex-1">
            <span className="block text-sm font-semibold">Your account</span>
            <span className="block truncate text-xs text-muted-foreground">Change sign-in email or password</span>
          </span>
          <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground" />
        </button>
        {accountOpen && <AccountSettings onClose={() => setAccountOpen(false)} />}
      </div>

      {/* ── Action bar: always within reach ─────────────────────────────── */}
      <div className="sticky bottom-3 z-10 sm:mr-[7.5rem] lg:col-span-12">{/* right margin keeps clear of the floating Ask AI button */}
        <div className="flex flex-wrap items-center gap-2 rounded-2xl border bg-card/95 p-2.5 shadow-lg backdrop-blur-sm supports-[backdrop-filter]:bg-card/90">
          <p className="hidden min-w-0 flex-1 truncate pl-2 text-xs text-muted-foreground sm:block">
            {hasChanges ? <span className="font-medium text-amber-700 dark:text-amber-400">Unsaved changes</span> : (draft.sessionOpenCount || 0) > 0 ? `Form opened ${draft.sessionOpenCount} time${draft.sessionOpenCount !== 1 ? "s" : ""} in total` : "All changes saved"}
          </p>
          <div className="grid w-full grid-cols-3 gap-2 sm:w-auto sm:flex">
            <Button data-tour="save-settings" onClick={save} variant={hasChanges ? "default" : "secondary"} className="min-w-0 px-2 text-xs sm:px-4 sm:text-sm">
              <span className="truncate">Save settings</span>
            </Button>
            <Button data-tour="open-form" onClick={openWindow} variant={hasChanges ? "secondary" : "default"} className="min-w-0 px-2 text-xs sm:px-4 sm:text-sm">
              <Unlock className="mr-1.5 hidden h-4 w-4 shrink-0 sm:block" /><span className="truncate">Open form</span>
            </Button>
            <Button data-tour="lock-form" onClick={closeWindow} variant="outline" className="min-w-0 px-2 text-xs sm:px-4 sm:text-sm">
              <Lock className="mr-1.5 hidden h-4 w-4 shrink-0 sm:block" /><span className="truncate">Lock form</span>
            </Button>
          </div>
        </div>
      </div>
    </div>
  );
}

// ── Stats row ──────────────────────────────────────────────────────────────────
function StatsRow({ records, allRecords, settings }: { records: AttendanceRecord[]; allRecords: AttendanceRecord[]; settings: AdminSettings }) {
  const uniqueStudentsToday = new Set(records.map((r) => r.matricNumber)).size;
  const cards = [
    { label: "Sign-ins today", value: records.length, icon: Users },
    { label: "Sessions opened", value: settings.sessionOpenCount || 0, icon: ClipboardList },
    { label: "Unique students today", value: uniqueStudentsToday, icon: GraduationCap },
    { label: "Total fills (all time)", value: allRecords.length, icon: Activity },
  ];

  return (
    <div className="grid grid-cols-2 items-start gap-3 md:grid-cols-4">
      {cards.map((c) => (
        <div key={c.label} className="rounded-2xl border bg-card p-3 shadow-soft sm:p-5">
          <div className="flex items-start justify-between gap-1">
            <p className="text-[11px] sm:text-xs leading-tight text-muted-foreground">{c.label}</p>
            <div className="flex h-7 w-7 sm:h-9 sm:w-9 shrink-0 items-center justify-center rounded-lg bg-gradient-primary text-primary-foreground">
              <c.icon className="h-3 w-3 sm:h-4 sm:w-4" />
            </div>
          </div>
          <p className="mt-2 text-2xl sm:text-3xl font-semibold leading-none">{c.value}</p>
        </div>
      ))}
    </div>
  );
}

// ── Earnings Display ──────────────────────────────────────────────────────────
function EarningsDisplay() {
  type Summary = Extract<Awaited<ReturnType<typeof lecturerPaymentsSummary>>, { ok: true }>;
  const [summary, setSummary] = useState<Summary | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [paying, setPaying] = useState(false);
  const [check, setCheck] = useState<{ lines: string[]; lookup: string | null } | null>(null);
  const [checking, setChecking] = useState(false);
  const [testBank, setTestBank] = useState("100004");
  const [testAcct, setTestAcct] = useState("");

  async function runCheck() {
    const t = await token();
    if (!t) return;
    setChecking(true);
    try {
      const ok = /^\d{10}$/.test(testAcct) && /^\d{3,6}$/.test(testBank);
      const r = await paymentSetupCheck({ data: { accessToken: t, ...(ok ? { bankCode: testBank, accountNumber: testAcct } : {}) } });
      if (r.ok) setCheck({ lines: r.lines, lookup: r.lookup }); else toast.error(r.message);
    } catch { toast.error("Couldn't run the check."); }
    finally { setChecking(false); }
  }

  async function token() {
    const { data } = (await supabase?.auth.getSession()) ?? { data: { session: null } };
    return data.session?.access_token ?? null;
  }

  async function load() {
    const t = await token();
    if (!t) { setError("Sign in with your lecturer account to see earnings."); return; }
    try {
      const r = await lecturerPaymentsSummary({ data: { accessToken: t } });
      if (r.ok) { setSummary(r); setError(null); }
      else setError(r.message === "not_lecturer" ? "This account isn't on the lecturers list." : r.message);
    } catch (e) {
      const msg = friendlyError(e, "");
      setError(/SUPABASE_SERVICE_ROLE_KEY/.test(msg)
        ? "Payments aren't set up yet: add SUPABASE_SERVICE_ROLE_KEY to your hosting's secrets."
        : "Couldn't load earnings. Check your connection and try again.");
    }
  }
  useEffect(() => { load(); }, []);

  async function payNow() {
    const t = await token();
    if (!t) return;
    setPaying(true);
    try {
      const r = await lecturerPayOutstanding({ data: { accessToken: t } });
      if (!r.ok) toast.error(r.message);
      else if (r.paidCount > 0) toast.success(`Sent ₦${r.paidAmount.toLocaleString()} for ${r.paidCount} sale(s) to the bank account saved on each material.`);
      else if (r.failedCount > 0) toast.error("The transfer didn't go through. Check the bank details on your paid materials and your Flutterwave balance.");
      else toast.info("Nothing is owed right now.");
      await load();
    } catch {
      toast.error("Couldn't send the payout. Try again.");
    } finally {
      setPaying(false);
    }
  }

  return (
    <section className="rounded-2xl border bg-card p-4 shadow-soft sm:p-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 data-tour="earnings" className="flex items-center gap-2 text-lg font-semibold">Earnings from materials</h2>
        <div className="flex flex-wrap gap-1">
          <Button variant="ghost" size="sm" onClick={load}>Refresh</Button>
          <Button variant="outline" size="sm" onClick={runCheck} disabled={checking}>{checking ? <Loader2 className="h-4 w-4 animate-spin" /> : "Check payment setup"}</Button>
        </div>
      </div>
      {check && (
        <div className="mt-3 rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900 dark:border-amber-800/40 dark:bg-amber-900/20 dark:text-amber-200">
          <p className="font-semibold">Payment setup</p>
          <ul className="mt-1 list-disc pl-4">{check.lines.map((l) => <li key={l}>{l}</li>)}</ul>
          <div className="mt-2 flex flex-wrap gap-2">
            <Input value={testBank} onChange={(e) => setTestBank(e.target.value)} placeholder="Bank code, e.g. 100004" className="h-9 w-full bg-white text-xs dark:bg-background sm:w-40" aria-label="Bank code" />
            <Input value={testAcct} onChange={(e) => setTestAcct(e.target.value)} placeholder="10-digit account number" className="h-9 w-full bg-white text-xs dark:bg-background sm:w-48" aria-label="Account number" />
            <Button size="sm" variant="outline" className="h-9" onClick={runCheck} disabled={checking}>Test this account</Button>
          </div>
          {check.lookup && <p className="mt-2 break-all font-mono">{check.lookup}</p>}
          <p className="mt-2">Send a screenshot of this box to get help. It shows no secret keys.</p>
        </div>
      )}
      {error ? (
        <p className="mt-3 rounded-xl bg-amber-50 p-3 text-sm text-amber-800 dark:bg-amber-900/20 dark:text-amber-300">{error}</p>
      ) : !summary ? (
        <p className="mt-3 text-sm text-muted-foreground">Loading…</p>
      ) : (
        <>
          <div className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-3">
            <div className="rounded-xl bg-secondary/60 p-3"><p className="text-xs text-muted-foreground">Total earned</p><p className="mt-1 text-xl font-semibold">₦{summary.earned.toLocaleString()}</p></div>
            <div className="rounded-xl bg-secondary/60 p-3"><p className="text-xs text-muted-foreground">Sales</p><p className="mt-1 text-xl font-semibold">{summary.salesCount}</p></div>
            <div className="rounded-xl bg-secondary/60 p-3"><p className="text-xs text-muted-foreground">Still owed to you</p><p className="mt-1 text-xl font-semibold">₦{summary.owed.toLocaleString()}</p></div>
          </div>
          <p className="mt-3 text-xs text-muted-foreground">
            Each sale is paid automatically to the bank account saved on that material. If a transfer fails, it shows here as owed.
          </p>
          {summary.owed > 0 && (
            <Button data-tour="payout" className="mt-3" onClick={payNow} disabled={paying}>
              {paying ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : null} Pay out ₦{summary.owed.toLocaleString()} now
            </Button>
          )}
          {summary.payouts.length > 0 && (
            <div className="mt-5">
              <p className="text-xs font-semibold text-muted-foreground">Recent transfers</p>
              <div className="mt-2 divide-y rounded-xl border">
                {summary.payouts.map((p, i) => (
                  <div key={i} className="flex flex-wrap items-center justify-between gap-x-3 gap-y-0.5 px-3 py-2 text-sm">
                    <span className="text-muted-foreground">{new Date(p.created_at as string).toLocaleString([], { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })} · {p.kind === "platform" ? "Platform fee" : "To lecturer"} {p.account_number ?? ""}</span>
                    <span className={p.status === "sent" ? "font-medium" : "font-medium text-red-600"}>₦{Number(p.amount).toLocaleString()} {p.status === "sent" ? "" : "· failed"}</span>
                    {p.status !== "sent" && p.message ? <span className="w-full text-xs text-red-600">Reason from Flutterwave: {String(p.message).slice(0, 160)}</span> : null}
                  </div>
                ))}
              </div>
            </div>
          )}
        </>
      )}
    </section>
  );
}

function SessionsPanel({ sessions, records, settings }: { sessions: AttendanceSession[]; records: AttendanceRecord[]; settings: AdminSettings }) {
  const sorted = useMemo(() => [...sessions].sort((a, b) => b.openedAt.localeCompare(a.openedAt)), [sessions]);

  async function handleClearSessions() {
    if (sorted.length === 0) return;
    if (!(await askConfirm(`Clear all ${sorted.length} sessions? This cannot be undone.`, { okText: "Clear all" }))) return;
    clearSessions();
    // Also reset the session open count in settings
    const updated = { ...loadSettings(), sessionOpenCount: 0, activeSessionId: null };
    saveSettings(updated);
    toast.success("All sessions cleared.");
  }

  return (
    <div className="rounded-2xl border bg-card shadow-soft">
      <div className="border-b p-4 sm:p-5 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div>
          <h2 className="flex items-center gap-2 text-lg font-semibold">
            <ClipboardList className="h-5 w-5 text-[color:var(--color-primary)]" /> Session history
          </h2>
          <p className="mt-1 text-sm text-muted-foreground">{sorted.length} form open event{sorted.length !== 1 ? "s" : ""}</p>
        </div>
        {sorted.length > 0 && (
          <Button
            variant="outline"
            size="sm"
            onClick={handleClearSessions}
            className="text-destructive hover:text-destructive w-full sm:w-auto"
          >
            <Trash2 className="mr-1.5 h-3.5 w-3.5" /> Clear All
          </Button>
        )}
      </div>
      {sorted.length === 0 ? (
        <p className="px-5 py-8 text-center text-sm text-muted-foreground">No sessions yet. Open the attendance form to start tracking.</p>
      ) : (
        <>
          {/* Mobile card list */}
          <div className="sm:hidden divide-y">
            {sorted.map((s, i) => {
              const count = records.filter((r) => r.sessionId === s.id).length;
              const isOpen = !s.closedAt;
              return (
                <div key={s.id} className="px-4 py-3 space-y-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2 min-w-0">
                      <span className="shrink-0 text-xs text-muted-foreground">#{sorted.length - i}</span>
                      <span className="font-medium text-sm truncate">{s.courseCode || "—"}</span>
                      {s.level && <span className="shrink-0 text-xs text-muted-foreground">· {s.level}</span>}
                    </div>
                    <span className={`shrink-0 inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs font-medium ${isOpen ? "bg-green-100 text-green-700 dark:bg-green-900/30 dark:text-green-400" : "bg-secondary text-muted-foreground"}`}>
                      <span className={`h-1.5 w-1.5 rounded-full ${isOpen ? "bg-green-500" : "bg-gray-400"}`} />
                      {isOpen ? "Open" : "Closed"}
                    </span>
                  </div>
                  {s.topic && <p className="text-xs text-muted-foreground truncate">{s.topic}</p>}
                  <div className="flex items-center justify-between text-xs text-muted-foreground">
                    <span>{new Date(s.openedAt).toLocaleString()}</span>
                    <span className="font-semibold text-foreground">{count} student{count !== 1 ? "s" : ""}</span>
                  </div>
                </div>
              );
            })}
          </div>

          {/* Desktop table */}
          <div className="hidden sm:block overflow-x-auto">
            <table className="w-full text-sm min-w-[540px]">
              <thead className="bg-secondary text-left text-xs uppercase tracking-wider text-muted-foreground">
                <tr>
                  <th className="px-4 py-3">#</th>
                  <th className="px-4 py-3">Course</th>
                  <th className="px-4 py-3">Level</th>
                  <th className="px-4 py-3">Topic</th>
                  <th className="px-4 py-3">Opened</th>
                  <th className="px-4 py-3">Status</th>
                  <th className="px-4 py-3">Students</th>
                </tr>
              </thead>
              <tbody>
                {sorted.map((s, i) => {
                  const count = records.filter((r) => r.sessionId === s.id).length;
                  const isOpen = !s.closedAt;
                  return (
                    <tr key={s.id} className="border-t hover:bg-secondary/40 transition-colors">
                      <td className="px-4 py-3 text-muted-foreground">{sorted.length - i}</td>
                      <td className="px-4 py-3 font-medium">{s.courseCode || "—"}</td>
                      <td className="px-4 py-3">{s.level || "—"}</td>
                      <td className="px-4 py-3 max-w-[140px] truncate">{s.topic || "—"}</td>
                      <td className="px-4 py-3 text-muted-foreground whitespace-nowrap">{new Date(s.openedAt).toLocaleString()}</td>
                      <td className="px-4 py-3">
                        <span className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs font-medium ${isOpen ? "bg-green-100 text-green-700 dark:bg-green-900/30 dark:text-green-400" : "bg-secondary text-muted-foreground"}`}>
                          <span className={`h-1.5 w-1.5 rounded-full ${isOpen ? "bg-green-500" : "bg-gray-400"}`} />
                          {isOpen ? "Open" : "Closed"}
                        </span>
                      </td>
                      <td className="px-4 py-3 font-semibold">{count}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </>
      )}
    </div>
  );
}

// ── Test manager ───────────────────────────────────────────────────────────────
type QuestionDraft = {
  id: string;
  text: string;
  options: [string, string, string, string];
  correctIndex: 0 | 1 | 2 | 3;
  kind?: "objective" | "theory";
  marks?: number;
  modelAnswer?: string;
};

function emptyQuestion(): QuestionDraft {
  return { id: `q-${Date.now()}-${Math.random()}`, text: "", options: ["", "", "", ""], correctIndex: 0 };
}

// AI-detection trap: looks like a normal question but AI tools consistently
// pick option B (confident, sounds authoritative) while the correct answer is C.
// A human reading it carefully picks C easily.
const AI_TRAP_QUESTION: QuestionDraft = {
  id: "ai-trap-1",
  text: "A student submits an assignment and tells the lecturer: 'I wrote every word myself, but I used an AI tool to check my grammar.' Which of the following BEST describes this situation?",
  options: [
    "Academic dishonesty — AI tools must never be used in any part of an assignment",
    "Fully acceptable — using AI for grammar checking is the same as using a spell-checker",
    "It depends on the institution's policy on AI-assisted work",
    "The student should be expelled for using technology",
  ],
  correctIndex: 2,
};

const SUGGESTED_WARNING = "Any student caught cheating, using AI (ChatGPT, Gemini…), copying from a friend or another phone will score zero for this test and be reported to the department.";

function TestManager({ tests }: { tests: TestConfig[] }) {
  // After saving a test: ask what to warn students about before they start
  const [warnFor, setWarnFor] = useState<TestConfig | null>(null);
  const [warnText, setWarnText] = useState(SUGGESTED_WARNING);
  const [creating, setCreating] = useState(false);
  const [inputMode, setInputMode] = useState<"manual" | "pdf">("manual");
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [parsing, setParsing] = useState(false);
  const [includeAiTrap, setIncludeAiTrap] = useState(true);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const [title, setTitle] = useState("");
  const [courseCode, setCourseCode] = useState("");
  const [duration, setDuration] = useState(30);
  const [testType, setTestType] = useState<TestType>("C1");
  const [questions, setQuestions] = useState<QuestionDraft[]>([emptyQuestion()]);

  function resetForm() {
    setTitle(""); setCourseCode(""); setDuration(30); setTestType("C1");
    setQuestions([emptyQuestion()]); setCreating(false); setInputMode("manual");
  }

  function updateQuestion(idx: number, patch: Partial<QuestionDraft>) {
    setQuestions((qs) => qs.map((q, i) => (i === idx ? { ...q, ...patch } : q)));
  }

  function updateOption(qIdx: number, oIdx: number, value: string) {
    setQuestions((qs) => qs.map((q, i) => {
      if (i !== qIdx) return q;
      const opts = [...q.options] as [string, string, string, string];
      opts[oIdx] = value;
      return { ...q, options: opts };
    }));
  }

  function addQuestion() { setQuestions((qs) => [...qs, emptyQuestion()]); }

  function removeQuestion(idx: number) {
    if (questions.length === 1) return toast.error("A test must have at least one question.");
    setQuestions((qs) => qs.filter((_, i) => i !== idx));
  }

  async function handlePdfUpload(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    if (file.type !== "application/pdf") { toast.error("Please select a PDF file."); return; }
    setParsing(true);
    try {
      const result = await parsePdfQuestions(file);
      if (!result.ok) { toast.error(result.error); return; }
      setQuestions(result.questions.map((q) => ({ ...q })));
      setCreating(true);
      setInputMode("pdf");
      toast.success(`${result.questions.length} question${result.questions.length !== 1 ? "s" : ""} imported from PDF.`);
    } finally {
      setParsing(false);
      e.target.value = "";
    }
  }

  async function saveTest() {
    if (!title.trim()) return toast.error("Enter a test title.");
    if (!courseCode.trim()) return toast.error("Enter a course code.");
    for (let i = 0; i < questions.length; i++) {
      const q = questions[i];
      if (!q.text.trim()) return toast.error(`Question ${i + 1} has no text.`);
      if (q.kind !== "theory" && q.options.some((o) => !o.trim())) return toast.error(`Question ${i + 1} has empty options.`);
      if (q.kind === "theory" && !(q.marks && q.marks >= 1)) return toast.error(`Question ${i + 1} needs marks (1 or more).`);
    }
    // Insert AI trap at a random middle position so it doesn't stand out
    let allQuestions = [...questions];
    if (includeAiTrap) {
      const insertAt = Math.max(1, Math.floor(allQuestions.length / 2));
      allQuestions = [...allQuestions.slice(0, insertAt), AI_TRAP_QUESTION, ...allQuestions.slice(insertAt)];
    }
    const config: TestConfig = {
      id: `test-${Date.now()}`,
      title: title.trim(),
      courseCode: courseCode.trim(),
      durationMinutes: duration,
      isActive: false,
      createdAt: new Date().toISOString(),
      questions: allQuestions.map((q) => ({
        id: q.id,
        text: q.text.trim(),
        options: q.options.map((o) => o.trim()) as [string, string, string, string],
        correctIndex: q.correctIndex,
        ...(q.kind === "theory" ? { kind: "theory" as const, marks: q.marks, modelAnswer: q.modelAnswer?.trim() || "" } : {}),
      })),
      testType,
    };
    addTest(config);
    resetForm();
    setWarnText(SUGGESTED_WARNING);
    setWarnFor(config);
  }

  function toggleActive(t: TestConfig) {
    setTestActive(t.id, !t.isActive);
    toast.success(t.isActive ? "Test deactivated." : "Test is now live for students.");
  }
  async function handleDelete(t: TestConfig) {
    if (!(await askConfirm(`Delete "${t.title}"? This cannot be undone.`, { okText: "Delete" }))) return;
    deleteTest(t.id);
    toast.success("Test deleted.");
  }

  function saveWarning(text: string) {
    if (!warnFor) return;
    updateTest({ ...warnFor, warning: text.trim() });
    setWarnFor(null);
    toast.success(text.trim() ? "Test saved with your warning. Toggle it active when ready for students." : "Test saved. Toggle it active when ready for students.");
  }

  return (
    <>
    {warnFor && (
      <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 backdrop-blur-sm" role="dialog" aria-modal="true" aria-labelledby="warn-title">
        <div className="w-full max-w-lg space-y-4 rounded-2xl border bg-card p-6 shadow-soft">
          <div>
            <p className="text-xs font-semibold uppercase tracking-wider text-primary">Test saved · one last step</p>
            <h2 id="warn-title" className="mt-1 text-lg font-semibold">What do you want to warn your students about cheating?</h2>
            <p className="mt-1 text-sm text-muted-foreground">Students see this before they can start <strong>{warnFor.title}</strong>, and must tick "I will not cheat" to continue.</p>
          </div>
          <Textarea id="warn-text" value={warnText} onChange={(e) => setWarnText(e.target.value.slice(0, 600))} className="min-h-28 text-sm" autoFocus />
          <div className="flex flex-wrap gap-2">
            {[
              ["Zero score", SUGGESTED_WARNING],
              ["AI is detected", "This test records split screen, copying and how you type written answers. Answers written by AI will be detected and scored zero."],
              ["Phones only", "Use only your own phone. Answers that match another student's word for word will both be cancelled."],
            ].map(([label, text]) => (
              <button key={label} type="button" onClick={() => setWarnText(text)} className="rounded-full border px-3 py-1 text-xs font-medium hover:bg-secondary">{label}</button>
            ))}
          </div>
          <p className="text-right text-xs text-muted-foreground">{warnText.length}/600</p>
          <div className="flex gap-2">
            <Button className="flex-1" onClick={() => saveWarning(warnText)} disabled={!warnText.trim()}>Save warning</Button>
            <Button variant="outline" onClick={() => saveWarning("")}>Skip</Button>
          </div>
        </div>
      </div>
    )}
    <div id="tests-quizzes" className="rounded-2xl border bg-card shadow-soft scroll-mt-24">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 border-b p-4 sm:p-5">
        <div>
          <h2 className="flex items-center gap-2 text-lg font-semibold">
            <FileQuestion className="h-5 w-5 text-[color:var(--color-primary)]" /> Tests &amp; quizzes
          </h2>
          <p className="mt-1 text-sm text-muted-foreground">Type questions manually or upload a PDF, then activate for students.</p>
        </div>
        <div className="flex items-center gap-2">
          <input ref={fileInputRef} type="file" accept=".pdf,application/pdf" className="sr-only" onChange={handlePdfUpload} />
          <Button data-tour="upload-pdf" size="sm" variant="outline" onClick={() => fileInputRef.current?.click()} disabled={parsing} className="flex-1 sm:flex-none">
            {parsing ? <Loader2 className="mr-2 h-3.5 w-3.5 animate-spin" /> : <Upload className="mr-2 h-3.5 w-3.5" />}
            {parsing ? "Reading…" : "Upload PDF"}
          </Button>
          {!creating && (
            <Button data-tour="new-test" size="sm" onClick={() => { setInputMode("manual"); setCreating(true); }} className="flex-1 sm:flex-none">
              <Plus className="mr-2 h-3.5 w-3.5" /> New test
            </Button>
          )}
        </div>
      </div>

      {creating && (
          <div>
            <div className="border-b p-4 sm:p-5 space-y-4">
              {/* Header + mode tabs */}
              <div className="flex items-center justify-between gap-3">
                <h3 className="font-semibold">New test</h3>
                <div className="flex rounded-lg border overflow-hidden text-xs font-medium">
                  <button type="button" onClick={() => setInputMode("manual")}
                    className={`px-3 py-1.5 transition-colors ${inputMode === "manual" ? "bg-primary text-primary-foreground" : "bg-card text-muted-foreground hover:bg-secondary"}`}>
                    ✏️ Type manually
                  </button>
                  <button type="button" onClick={() => fileInputRef.current?.click()}
                    className={`px-3 py-1.5 transition-colors border-l ${inputMode === "pdf" ? "bg-primary text-primary-foreground" : "bg-card text-muted-foreground hover:bg-secondary"}`}>
                    📄 Upload PDF
                  </button>
                </div>
              </div>
              <details className="rounded-xl border bg-secondary/40 p-3 text-xs text-muted-foreground">
                <summary className="cursor-pointer font-medium text-foreground">How to write the PDF (objective and theory in one file)</summary>
                <pre className="mt-2 whitespace-pre-wrap font-mono text-[11px] leading-5">{`1. Which layer handles routing?
A) Physical
B) Network
C) Session
D) Transport
Answer: B

2. Explain two differences between TCP and UDP. (5 marks)
Guide: TCP is reliable and connection-oriented; UDP is faster and connectionless.`}</pre>
                <p className="mt-2">A question with A–D options and an Answer line becomes objective. A question without options becomes theory: put the marks in brackets, and a Guide line if you want the AI to mark against it (students never see the guide). Section headings like "SECTION B: THEORY" are fine.</p>
              </details>

              {/* Metadata */}
              <div className="grid gap-4 grid-cols-1 sm:grid-cols-3">
                <div className="sm:col-span-2">
                  <Label className="text-sm">Test title</Label>
                  <Input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Midterm Quiz — Chapter 3" className="mt-1 h-9" autoFocus />
                </div>
                <div>
                  <Label className="text-sm">Course code</Label>
                  <Input value={courseCode} onChange={(e) => setCourseCode(e.target.value)} placeholder="CSC 401" className="mt-1 h-9" />
                </div>
              </div>
              <div className="grid gap-3 grid-cols-2">
                <div>
                  <Label className="text-sm">Duration (minutes)</Label>
                  <Input type="number" min={1} max={180} value={duration} onChange={(e) => setDuration(Math.max(1, Number(e.target.value) || 1))} className="mt-1 h-9" />
                </div>
                <div>
                  <Label className="text-sm">Assessment</Label>
                  <Select value={testType} onValueChange={(v) => setTestType(v as TestType)}>
                    <SelectTrigger className="mt-1 h-9"><SelectValue /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="C1">C1</SelectItem>
                      <SelectItem value="C2">C2</SelectItem>
                      <SelectItem value="C3">C3</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
              </div>

              {/* AI-detection trap toggle */}
              <label className="flex cursor-pointer items-start gap-3 rounded-xl border bg-purple-50 dark:bg-purple-900/20 border-purple-200 dark:border-purple-800 p-4">
                <input type="checkbox" checked={includeAiTrap} onChange={(e) => setIncludeAiTrap(e.target.checked)}
                  className="mt-0.5 h-4 w-4 rounded accent-primary shrink-0" />
                <div>
                  <p className="text-sm font-semibold text-purple-800 dark:text-purple-300">Include AI-detection trap question (recommended)</p>
                  <p className="mt-0.5 text-xs text-purple-700 dark:text-purple-400">
                    Inserts one hidden trap question mid-test that looks like a normal question. AI tools almost always pick the wrong answer — honest students get it right easily.
                  </p>
                  {includeAiTrap && (
                    <div className="mt-3 rounded-lg border border-purple-200 dark:border-purple-700 bg-white dark:bg-purple-900/30 px-3 py-2">
                      <p className="text-xs font-medium text-purple-700 dark:text-purple-300 mb-1.5">Preview (students won't know which question is the trap):</p>
                      <p className="text-xs font-semibold">{AI_TRAP_QUESTION.text}</p>
                      <ul className="mt-1.5 space-y-0.5">
                        {AI_TRAP_QUESTION.options.map((opt, oi) => (
                          <li key={oi} className={`text-xs px-1.5 py-0.5 rounded ${oi === AI_TRAP_QUESTION.correctIndex ? "font-semibold text-green-700 dark:text-green-400 bg-green-50 dark:bg-green-900/20" : "text-muted-foreground"}`}>
                            {String.fromCharCode(65 + oi)}. {opt}{oi === AI_TRAP_QUESTION.correctIndex ? " ✓" : ""}
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}
                </div>
              </label>

              {/* Questions list */}
              <div className="space-y-4">
                <div className="flex items-center justify-between">
                  <p className="text-sm font-semibold">{questions.length} Question{questions.length !== 1 ? "s" : ""}</p>
                  {inputMode === "pdf" && <span className="text-xs text-muted-foreground bg-secondary px-2 py-1 rounded-full">Imported from PDF — edit as needed</span>}
                </div>
                {questions.map((q, qi) => (
                  <div key={q.id} className="rounded-xl border bg-secondary p-4 space-y-3">
                    <div className="flex items-start justify-between gap-2">
                      <Label className="text-sm font-semibold">Question {qi + 1}</Label>
                      <button type="button" onClick={() => removeQuestion(qi)} className="text-muted-foreground hover:text-destructive transition-colors">
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                    <div className="inline-flex rounded-full border bg-card p-0.5 text-xs font-medium">
                      {([["objective", "Multiple choice"], ["theory", "Theory (written)"]] as const).map(([k, label]) => (
                        <button key={k} type="button"
                          onClick={() => updateQuestion(qi, k === "theory" ? { kind: "theory", marks: q.marks ?? 5 } : { kind: "objective" })}
                          className={`rounded-full px-3 py-1 transition-colors ${(q.kind ?? "objective") === k ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:text-foreground"}`}>
                          {label}
                        </button>
                      ))}
                    </div>
                    {q.kind === "theory" ? (
                      <Textarea value={q.text} onChange={(e) => updateQuestion(qi, { text: e.target.value })} placeholder="Enter the theory question…" className="text-sm min-h-16" />
                    ) : (
                    <Input value={q.text} onChange={(e) => updateQuestion(qi, { text: e.target.value })} placeholder="Enter question text…" className="text-sm h-9" />
                    )}
                    {q.kind === "theory" ? (
                      <div className="space-y-2">
                        <div className="flex items-center gap-2">
                          <Label className="text-xs">Marks</Label>
                          <Input type="number" min={1} max={100} value={q.marks ?? 5}
                            onChange={(e) => updateQuestion(qi, { marks: parseInt(e.target.value, 10) || 0 })} className="h-9 w-20 text-sm" />
                        </div>
                        <Textarea value={q.modelAnswer ?? ""} onChange={(e) => updateQuestion(qi, { modelAnswer: e.target.value })}
                          placeholder="Marking guide: the points a good answer should cover (students never see this; the AI uses it to suggest a mark)"
                          className="text-sm min-h-20" />
                        <p className="text-xs text-muted-foreground">Students type their answer. Pasting is blocked and how they typed it is recorded. You mark it on the Records page, with an AI suggestion.</p>
                      </div>
                    ) : (<>
                    <div className="grid gap-2 grid-cols-2">
                      {q.options.map((opt, oi) => (
                        <div key={oi} className="flex items-center gap-2">
                          <input type="radio" name={`correct-${q.id}`} checked={q.correctIndex === oi}
                            onChange={() => updateQuestion(qi, { correctIndex: oi as 0 | 1 | 2 | 3 })}
                            className="shrink-0 accent-primary" title="Mark as correct answer" />
                          <Input value={opt} onChange={(e) => updateOption(qi, oi, e.target.value)} placeholder={`Option ${String.fromCharCode(65 + oi)}`} className="text-sm h-9" />
                        </div>
                      ))}
                    </div>
                    <p className="text-xs text-muted-foreground">Click the radio button next to the correct answer.</p>
                    </>)}
                  </div>
                ))}
                <div className="flex flex-wrap gap-2">
                  <Button type="button" variant="outline" size="sm" onClick={addQuestion}>
                    <Plus className="mr-2 h-3.5 w-3.5" /> Add multiple-choice question
                  </Button>
                  <Button data-tour="add-theory" type="button" variant="outline" size="sm"
                    onClick={() => setQuestions((qs) => [...qs, { ...emptyQuestion(), kind: "theory", marks: 5 }])}>
                    <Plus className="mr-2 h-3.5 w-3.5" /> Add theory question
                  </Button>
                </div>
                <p className="text-xs text-muted-foreground">Optional: add a theory question or two if you want to catch students using AI. Their typing is recorded and you can check each answer when marking.</p>
              </div>

              <div className="flex gap-2 pt-2">
                <Button data-tour="save-test" onClick={saveTest} className="flex-1">Save test</Button>
                <Button variant="outline" onClick={resetForm} className="flex-1">Cancel</Button>
              </div>
            </div>
          </div>
      )}

      {tests.length === 0 && !creating ? (
        <p className="px-5 py-8 text-center text-sm text-muted-foreground">No tests yet. Click "New test" to upload questions.</p>
      ) : (
        <div className="divide-y">
          {tests.map((t) => (
            <div key={t.id}>
              <div className="flex items-center gap-3 px-4 py-4 sm:px-5">
                <div className="flex-1 min-w-0">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <p className="min-w-0 break-words text-sm font-medium">{t.title}</p>
                    <span className="shrink-0 rounded-full bg-primary/10 px-2 py-0.5 text-xs font-semibold text-primary">{t.testType || "C1"}</span>
                    {t.isActive && (
                      <span className="shrink-0 inline-flex items-center gap-1 rounded-full bg-green-100 px-2 py-0.5 text-xs font-medium text-green-700 dark:bg-green-900/30 dark:text-green-400">
                        <span className="h-1.5 w-1.5 rounded-full bg-green-500 animate-pulse" /> Live
                      </span>
                    )}
                  </div>
                  <p className="mt-0.5 text-xs text-muted-foreground">
                    {t.courseCode} · {t.questions.length} Q · {t.durationMinutes} min
                    {t.questions.some((q) => q.text.startsWith("[HUMAN VERIFICATION")) && (
                      <span className="ml-1.5 rounded-full bg-amber-100 dark:bg-amber-900/40 px-1.5 py-0.5 text-amber-700 dark:text-amber-300">
                        + AI trap
                      </span>
                    )}
                  </p>
                </div>
                <div className="flex items-center gap-1.5 shrink-0">
                  <Button data-tour="test-toggle" size="sm" variant={t.isActive ? "destructive" : "outline"} onClick={() => toggleActive(t)} className="text-xs px-2 sm:px-3">
                    {t.isActive
                      ? <><ToggleRight className="mr-1 h-3.5 w-3.5 shrink-0" /><span className="hidden min-[420px]:inline">Deactivate</span></>
                      : <><ToggleLeft className="mr-1 h-3.5 w-3.5 shrink-0" /><span className="hidden min-[420px]:inline">Activate</span></>
                    }
                    <span className="min-[420px]:hidden">{t.isActive ? "Off" : "On"}</span>
                  </Button>
                  <button type="button" onClick={() => setExpandedId(expandedId === t.id ? null : t.id)} className="rounded-lg p-1.5 text-muted-foreground hover:bg-secondary transition-colors">
                    {expandedId === t.id ? <ChevronUp className="h-4 w-4" /> : <ChevronDown className="h-4 w-4" />}
                  </button>
                  <button type="button" onClick={() => handleDelete(t)} className="rounded-lg p-1.5 text-muted-foreground hover:text-destructive transition-colors">
                    <Trash2 className="h-4 w-4" />
                  </button>
                </div>
              </div>

              {expandedId === t.id && (
                  <div>
                    <div className="space-y-3 bg-secondary/40 px-4 pb-4 sm:px-5">
                      {t.questions.map((q, qi) => {
                        const isHC = q.text.startsWith("[HUMAN VERIFICATION");
                        return (
                          <div key={q.id} className={`rounded-xl border bg-card p-4 ${isHC ? "border-amber-300 dark:border-amber-700" : ""}`}>
                            <div className="flex items-start gap-2">
                              <p className="flex-1 text-sm font-medium">
                                <span className="mr-2 text-muted-foreground">Q{qi + 1}.</span>{q.text}
                              </p>
                              {isHC && (
                                <span className="shrink-0 rounded-full bg-amber-100 dark:bg-amber-900/40 px-2 py-0.5 text-xs font-medium text-amber-700 dark:text-amber-300">
                                  AI trap
                                </span>
                              )}
                            </div>
                            {q.kind === "theory" ? (
                              <p className="mt-2 text-xs text-muted-foreground">Theory · {q.marks ?? 5} marks{q.modelAnswer ? ` · Guide: ${q.modelAnswer}` : ""}</p>
                            ) : (
                            <ul className="mt-2 space-y-1">
                              {q.options.map((opt, oi) => (
                                <li key={oi} className={`text-xs px-2 py-1 rounded ${oi === q.correctIndex ? "bg-green-100 text-green-700 font-semibold dark:bg-green-900/30 dark:text-green-400" : "text-muted-foreground"}`}>
                                  {String.fromCharCode(65 + oi)}. {opt}{oi === q.correctIndex && " ✓"}
                                </li>
                              ))}
                            </ul>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  </div>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
    </>
  );
}
