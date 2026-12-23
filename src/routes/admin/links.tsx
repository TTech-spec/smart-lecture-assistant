import { askConfirm } from "@/components/ConfirmHost";
import { createFileRoute, Link } from "@tanstack/react-router";
import { friendlyError } from "@/lib/friendly-error";
import { useEffect, useMemo, useState } from "react";
import {
  Link2, Plus, X, Copy, ChevronDown, ChevronUp, Check, ClipboardCheck, LocateFixed, Lock, MoreHorizontal,
  CheckCircle2, Users, RefreshCw, QrCode, Trash2, Eraser, KeyRound, FileQuestion,
  MapPin, Loader2, MonitorPlay,
} from "lucide-react";
import { surveyAnchor, distanceMeters, type Coords, type SurveyProgress } from "@/lib/geo";
import { QrCode as QrImage } from "@/components/QrCode";
import { LeafletMap } from "@/components/LeafletMap";
import { toast } from "sonner";
import { motion, AnimatePresence } from "framer-motion";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from "@/components/ui/select";
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  addLink, disableLink, deleteLink, countLinkRecords, deleteLinkRecords, countLoadTestRecords, deleteLoadTestRecords, generateToken, isLinkValid,
  fetchLinksFromSupabase, saveLinks, loadTests, addTestLink, loadTestLinks, deleteTestLink,
  type AttendanceLink, type TestConfig, type TestLink, loadSettings, saveSettings, type Venue,
  ANYWHERE_RADIUS, ANYWHERE_CENTRE, isAnywhereLink,
} from "@/lib/attendance-store";
import { useStore } from "@/hooks/use-store";

export const Route = createFileRoute("/admin/links")({
  head: () => ({ meta: [{ title: "Attendance links — Attendly" }] }),
  component: LinksPage,
});

// ── Helpers ───────────────────────────────────────────────────────────────────

function buildAttendUrl(token: string): string {
  return `${window.location.origin}/attend/${token}`;
}

function buildTestUrl(token: string): string {
  return `${window.location.origin}/test/${token}`;
}

function linkStatus(link: AttendanceLink): "active" | "disabled" | "expired" {
  if (!link.isActive) return "disabled";
  if (new Date(link.expiresAt) <= new Date()) return "expired";
  return "active";
}

function testLinkStatus(link: TestLink): "active" | "disabled" | "expired" {
  if (!link.isActive) return "disabled";
  if (new Date(link.expiresAt) <= new Date()) return "expired";
  return "active";
}

function isTestLinkValid(link: TestLink, now = new Date()): boolean {
  return link.isActive && new Date(link.expiresAt) > now;
}

function StatusBadge({ link }: { link: { isActive: boolean; expiresAt: string } }) {
  const status = linkStatus(link as AttendanceLink);
  if (status === "active") {
    return (
      <span className="inline-flex h-[26px] shrink-0 items-center gap-1.5 rounded-full bg-[#e8f8ec] px-2.5 text-[13px] font-semibold text-[#1a7f37] dark:bg-[#34c759]/15 dark:text-[#4ade80]">
        <span className="h-[7px] w-[7px] rounded-full bg-[#34c759]" />Live
      </span>
    );
  }
  return (
    <span className="inline-flex h-[26px] shrink-0 items-center rounded-full bg-secondary px-2.5 text-[13px] font-semibold text-muted-foreground">
      {status === "disabled" ? "Closed" : "Expired"}
    </span>
  );
}

// Shared Apple-style pieces
const PILL = "inline-flex h-10 shrink-0 items-center justify-center gap-1.5 rounded-full bg-secondary text-sm font-semibold text-foreground transition-colors hover:bg-[#e5e5ea] dark:hover:bg-[#3a3a3c] disabled:opacity-50 sm:h-9";
const PRIMARY = "inline-flex h-10 shrink-0 items-center justify-center gap-2 rounded-full bg-[#1c1c1e] px-[17px] text-[15px] font-semibold text-white transition-opacity hover:opacity-85 disabled:opacity-50 dark:bg-white dark:text-[#1c1c1e]";
const GROUP = "rounded-[14px] bg-secondary/70 p-4 space-y-3";
function segBtn(selected: boolean): string {
  return `flex min-h-10 flex-1 items-center justify-center gap-1.5 rounded-[9px] px-3 text-sm font-semibold transition-all ${
    selected ? "bg-card text-foreground shadow-[0_1px_3px_rgba(0,0,0,0.12)] dark:bg-[#636366]" : "text-muted-foreground hover:text-foreground"
  }`;
}
const MENU = "w-[260px] overflow-hidden rounded-[16px] border-0 bg-card p-0 shadow-[0_12px_32px_rgba(0,0,0,0.14)]";
const MENU_ITEM = "flex min-h-11 cursor-pointer items-center gap-3 rounded-none border-b border-border px-4 py-3 text-[15px] last:border-b-0 focus:bg-secondary";
const SEG = "flex gap-0.5 rounded-[11px] bg-[#e3e3e8] p-0.5 dark:bg-[#1c1c1e]";

// ── QR Code modal ─────────────────────────────────────────────────────────────
function QrModal({ url, title, onClose }: { url: string; title: string; onClose: () => void }) {
  return (
    <motion.div
      initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-sm"
      onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}
    >
      <motion.div
        initial={{ opacity: 0, scale: 0.93, y: 12 }} animate={{ opacity: 1, scale: 1, y: 0 }}
        exit={{ opacity: 0, scale: 0.93, y: 12 }} transition={{ duration: 0.22, ease: "circOut" }}
        className="relative w-full max-w-sm rounded-[20px] bg-card p-6 text-center shadow-[0_12px_32px_rgba(0,0,0,0.18)]"
      >
        <button onClick={onClose} aria-label="Close" className="absolute right-3 top-3 flex h-10 w-10 items-center justify-center rounded-full bg-secondary text-muted-foreground transition-colors hover:text-foreground">
          <X className="h-4 w-4" />
        </button>
        <div className="mx-auto flex h-11 w-11 items-center justify-center rounded-[12px] bg-[var(--panel)] text-white">
          <QrCode className="h-5 w-5" />
        </div>
        <h2 className="mt-3 text-[20px] font-bold tracking-tight">{title}</h2>
        <p className="mt-1 text-xs text-muted-foreground break-all">{url}</p>
        <div className="mt-4 flex justify-center rounded-[14px] bg-white p-3">
          <QrImage value={url} size={200} alt={`QR code for ${title}`} className="rounded" />
        </div>
        <p className="mt-3 text-xs text-muted-foreground">
          Students can scan this QR code to open the link directly.
        </p>
        <button type="button" className={`${PILL} mt-4 w-full`} onClick={onClose}>Close</button>
      </motion.div>
    </motion.div>
  );
}

// ── Generate link form ────────────────────────────────────────────────────────
const EXPIRY_OPTIONS = [
  { label: "10 minutes", minutes: 10 },
  { label: "15 minutes", minutes: 15 },
  { label: "20 minutes", minutes: 20 },
  { label: "30 minutes", minutes: 30 },
  { label: "1 hour",     minutes: 60 },
  { label: "2 hours",    minutes: 120 },
  { label: "24 hours",   minutes: 1440 },
];

// A measured location is only used when it is at least this exact
const ANCHOR_MAX_ACCURACY_M = 60;
// Rougher than that but still usable: the link is made, and students whose GPS
// doesn't agree are asked for the projector code. Beyond this the pin must be placed by hand.
const ANCHOR_USABLE_ACCURACY_M = 500;
// A measured or hand-placed location must be this fresh when the link is made
const ANCHOR_MAX_AGE_MS = 10 * 60_000;

function tooRoughMessage(acc: number): string {
  return `Too rough to use (±${acc} m). Drag the pin onto your hall, or move to a door or window and try again. On a laptop? Verify from your phone.`;
}

function GenerateLinkForm({
  courses,
  onCreated,
}: {
  courses: string[];
  onCreated: (link: AttendanceLink) => void;
}) {
  const [title, setTitle] = useState("");
  const [courseCode, setCourseCode] = useState("");
  const [showSuggestions, setShowSuggestions] = useState(false);
  const [expiryMinutes, setExpiryMinutes] = useState(15);
  const [creating, setCreating] = useState(false);
  const [linkType, setLinkType] = useState<"attendance" | "test" | null>(null); // null = not answered yet
  const [assignClassCode, setAssignClassCode] = useState<boolean | null>(null); // null = not answered yet
  const [checkHall, setCheckHall] = useState(true); // off: students can mark from anywhere (live photo only)
  const [requireRoomCode, setRequireRoomCode] = useState(false); // projector code: off unless the lecturer wants it
  const [selectedTestId, setSelectedTestId] = useState<string | null>(null); // for test links
  // Lecturer-verified location (attendance links)
  const [anchor, setAnchor] = useState<Coords | null>(null);
  const [anchorRadius, setAnchorRadius] = useState(150);
  // When the anchor was measured or placed (ms). Not used for saved venues.
  const [anchorTakenAt, setAnchorTakenAt] = useState<number | null>(null);
  // A reading too rough to use: only centres the map so the pin can be placed by hand
  const [roughFix, setRoughFix] = useState<Coords | null>(null);
  // Saved lecture halls; picking one replaces indoor GPS
  const [venues, setVenues] = useState<Venue[]>(() => loadSettings().venues ?? []);
  const [venueId, setVenueId] = useState<string>("");
  const [venueName, setVenueName] = useState("");
  const [pinMoved, setPinMoved] = useState(false);

  function pickVenue(id: string) {
    setVenueId(id);
    const v = venues.find((x) => x.id === id);
    if (v) {
      setAnchor({ lat: v.lat, lng: v.lng, accuracy: Math.max(40, v.accuracy ?? 40), source: "gps" });
      setAnchorTakenAt(null);
      setRoughFix(null);
      setPinMoved(false);
    }
  }

  function saveVenue() {
    if (!anchor || !venueName.trim()) return toast.error("Give the venue a name first.");
    const v: Venue = { id: `ven-${Date.now()}`, name: venueName.trim(), lat: anchor.lat, lng: anchor.lng, accuracy: Math.max(40, Math.round(anchor.accuracy ?? 40)) };
    const next = [...venues.filter((x) => x.name.toLowerCase() !== v.name.toLowerCase()), v];
    saveSettings({ ...loadSettings(), venues: next });
    setVenues(next);
    setVenueId(v.id);
    setVenueName("");
    toast.success(`Saved "${v.name}". Pick it next time instead of using GPS.`);
  }

  function deleteVenue(id: string) {
    const next = venues.filter((x) => x.id !== id);
    saveSettings({ ...loadSettings(), venues: next });
    setVenues(next);
    if (venueId === id) setVenueId("");
  }
  const [locating, setLocating] = useState(false);
  const [locProgress, setLocProgress] = useState<SurveyProgress | null>(null);

  async function verifyLocation() {
    setLocating(true);
    setLocProgress(null);
    try {
      const pos = await surveyAnchor({ minMs: 12_000, maxMs: 25_000 }, setLocProgress);
      const acc = Math.round(pos.accuracy ?? 0);
      if (pos.accuracy != null && pos.accuracy <= ANCHOR_MAX_ACCURACY_M) {
        setAnchor({ lat: pos.lat, lng: pos.lng, accuracy: pos.accuracy, source: "gps" });
        setAnchorTakenAt(pos.takenAt);
        setRoughFix(null);
        setVenueId("");
        setPinMoved(false);
        toast.success(`Location found (±${acc} m).`);
      } else if (pos.accuracy != null && pos.accuracy <= ANCHOR_USABLE_ACCURACY_M) {
        // Rough but usable: never stop the lecturer from making the link
        setAnchor({ lat: pos.lat, lng: pos.lng, accuracy: pos.accuracy, source: "gps" });
        setAnchorTakenAt(pos.takenAt);
        setRoughFix(null);
        setVenueId("");
        setPinMoved(false);
        toast.warning(`Location found, but it's rough (±${acc} m). You can create the link. Keep the Projector screen open: students whose GPS doesn't match will be asked for the code on it.`, { duration: 10000 });
      } else {
        // Far too rough to measure students from: show it on the map only
        if (!anchor) setRoughFix({ lat: pos.lat, lng: pos.lng, accuracy: pos.accuracy, source: "gps" });
        toast.warning(tooRoughMessage(acc), { duration: 10000 });
      }
    } catch (err) {
      toast.error(friendlyError(err, "Could not read your location."));
    } finally {
      setLocating(false);
    }
  }

  function movePin(p: { lat: number; lng: number }) {
    // A tiny nudge of a pin that is already set is not a new position. From a
    // rough reading any move counts: it is the lecturer saying where the hall is.
    if (anchor && distanceMeters(anchor, p) < 10) return;
    setAnchor({ ...p, accuracy: 40, source: "gps" });
    setAnchorTakenAt(Date.now());
    setRoughFix(null);
    setVenueId("");
    setPinMoved(true);
  }
  const mapCentre = anchor ?? roughFix;
  // What still has to be done before the link can be made (shown under the button)
  const missing = !title.trim() ? "enter a title."
    : !courseCode.trim() ? "enter a course code."
    : linkType === null ? "choose Attendance or Test."
    : linkType === "test" ? (!selectedTestId ? "choose a test." : null)
    : assignClassCode === null ? "answer the class code question (Yes or No)."
    : checkHall && !anchor ? (roughFix ? "drag the pin onto your hall on the map, or tap “The pin is already on my hall”." : "tap “Verify my location” and wait for it to finish (about 12 seconds).")
    : null;
  const tests = loadTests();

  // Suggestions: courses that match what's been typed
  const suggestions = courses.filter(
    (c) => c.toLowerCase().includes(courseCode.toLowerCase()) && c !== courseCode.toUpperCase()
  );

  async function handleCreate(e: React.FormEvent) {
    e.preventDefault();
    if (!title.trim()) return toast.error("Enter a title for this link.");
    if (!courseCode.trim()) return toast.error("Enter a course code.");
    if (linkType === null) return toast.error("Please select whether this link is for attendance or test.");
    if (linkType === "attendance" && assignClassCode === null) return toast.error("Please answer the class code question above.");
    if (linkType === "test" && !selectedTestId) return toast.error("Please select a test for this link.");
    if (linkType === "attendance" && checkHall && !anchor)
      return toast.error("Verify your location first — stand in the lecture hall and tap “Verify my location”.");
    if (linkType === "attendance" && checkHall && !venueId && anchorTakenAt != null && Date.now() - anchorTakenAt > ANCHOR_MAX_AGE_MS)
      return toast.error("Check your location again; it was taken a while ago");
    setCreating(true);
    try {
      const now = new Date();
      const expiresAt = new Date(now.getTime() + expiryMinutes * 60_000).toISOString();

      if (linkType === "test") {
        // Create a test link
        const testLink: TestLink = {
          id: `tlnk-${Date.now()}`,
          testId: selectedTestId!,
          courseCode: courseCode.trim().toUpperCase(),
          title: title.trim(),
          token: generateToken(),
          isActive: true,
          createdAt: now.toISOString(),
          expiresAt,
        };
        await addTestLink(testLink);
        toast.success(`Test link "${testLink.title}" created and saved to database.`);
        // Copy the test link URL
        const url = buildTestUrl(testLink.token);
        navigator.clipboard.writeText(url).then(
          () => toast.success("Test link created and copied to clipboard."),
          () => toast.success("Test link created. Copy it from the list below."),
        );
      } else {
        // Create an attendance link
        const link: AttendanceLink = {
          id: `lnk-${Date.now()}`,
          courseCode: courseCode.trim().toUpperCase(),
          title: title.trim(),
          token: generateToken(),
          isActive: true,
          createdBy: "admin",
          createdAt: now.toISOString(),
          expiresAt,
          assignClassCode: linkType === "attendance" ? (assignClassCode ?? false) : false,
          requireRoomCode: linkType === "attendance" ? requireRoomCode : false,
          linkType: linkType,
          ...(linkType === "attendance" && !checkHall
            ? {
                anchorLat: ANYWHERE_CENTRE.lat,
                anchorLng: ANYWHERE_CENTRE.lng,
                anchorAccuracy: 0,
                anchorRadius: ANYWHERE_RADIUS,
                anchorAt: new Date().toISOString(),
              }
            : anchor
            ? {
                anchorLat: anchor.lat,
                anchorLng: anchor.lng,
                anchorAccuracy: anchor.accuracy,
                anchorRadius,
                anchorAt: new Date(!venueId && anchorTakenAt != null ? anchorTakenAt : Date.now()).toISOString(),
              }
            : {}),
        };
        await addLink(link);
        toast.success(`Link "${link.title}" created and saved to database.`);
        onCreated(link);
      }
      
      setTitle("");
      setCourseCode("");
      setLinkType(null);
      setAssignClassCode(null);
      setRequireRoomCode(false);
      setSelectedTestId(null);
      setAnchor(null);
      setAnchorTakenAt(null);
      setRoughFix(null);
      setVenueId("");
      setPinMoved(false);
    } catch (err) {
      const raw = err instanceof Error ? err.message.toLowerCase() : "";
      const msg = friendlyError(err, "We couldn't create the check-in link. Please try again.");
      if (/gen_random_bytes|hmac|pgcrypto/.test(raw)) {
        toast.error("The link couldn't get its class-code secret. Run fix-link-creation.sql in the Supabase SQL Editor once, then try again.", { duration: 10000 });
      } else if (/relation "?attendance_links"? does not exist/.test(raw)) {
        toast.error(
          "Database table missing. Run attendance-links-migration.sql in your Supabase SQL Editor first, then try again.",
          { duration: 8000 }
        );
      } else {
        toast.error(msg);
      }
    } finally {
      setCreating(false);
    }
  }

  return (
    <form onSubmit={handleCreate} className="space-y-3">
      {/* ── Link type ── */}
      <div className={GROUP}>
        <div className="flex items-start gap-3">
          <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-[10px] bg-card"><Link2 className="h-[18px] w-[18px] text-foreground" /></span>
          <div>
            <p className="text-[15px] font-semibold">What type of link is this?</p>
            <p className="text-[13px] text-muted-foreground">Select whether this link is for attendance or for a test.</p>
          </div>
        </div>
        <div className={SEG}>
          <button data-tour="link-type-attendance"
            type="button"
            onClick={() => { setLinkType("attendance"); setAssignClassCode(null); setSelectedTestId(null); }}
            className={segBtn(linkType === "attendance")}
          >
            <ClipboardCheck className="h-4 w-4" /> Attendance
          </button>
          <button
            type="button"
            onClick={() => { setLinkType("test"); setAssignClassCode(false); setSelectedTestId(null); }}
            className={segBtn(linkType === "test")}
          >
            <FileQuestion className="h-4 w-4" /> Test
          </button>
        </div>
      </div>

      {/* ── Class code prompt (only for attendance links) ── */}
      {linkType === "attendance" && (
        <div className={GROUP}>
          <div className="flex items-start gap-3">
            <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-[10px] bg-card"><KeyRound className="h-[18px] w-[18px] text-foreground" /></span>
            <div>
              <p className="text-[15px] font-semibold">Do you want students to receive a unique class code when they submit attendance?</p>
              <p className="text-[13px] text-muted-foreground">If yes, each student will see their personal class code immediately after marking attendance. The code is tied to their name and matric number.</p>
            </div>
          </div>
          <div className={SEG}>
            <button data-tour="class-code-yes"
              type="button"
              onClick={() => setAssignClassCode(true)}
              className={segBtn(assignClassCode === true)}
            >
              Yes, assign class codes
            </button>
            <button
              type="button"
              onClick={() => setAssignClassCode(false)}
              className={segBtn(assignClassCode === false)}
            >
              No, skip class codes
            </button>
          </div>
          {assignClassCode === true && (
            <p className="text-[13px] font-medium text-[#248a3d] dark:text-[#4ade80]">
              Students will see their unique class code on the success screen after submitting.
            </p>
          )}
          {assignClassCode === false && (
            <p className="text-[13px] text-muted-foreground">
              Students will see a standard success screen with no class code.
            </p>
          )}
        </div>
      )}

      {/* ── Projector code (optional) ── */}
      {linkType === "attendance" && (
        <label data-tour="projector-code" className={`${GROUP} flex cursor-pointer items-start gap-3 space-y-0`}>
          <input id="require-room-code" type="checkbox" checked={requireRoomCode} onChange={(e) => setRequireRoomCode(e.target.checked)} className="mt-0.5 h-5 w-5 shrink-0 accent-[#34c759]" />
          <span>
            <span className="block text-[15px] font-semibold">Ask for the projector code</span>
            <span className="block text-[13px] text-muted-foreground">Off: students just enter their matric number, take a selfie and submit. Live GPS and the face match prove they're in class. On: they must also type the code shown on your projector.</span>
            <span className="mt-1 block text-[13px] text-muted-foreground">Either way, keep the Projector screen open. Students whose GPS is off indoors are asked for the code on it.</span>
          </span>
        </label>
      )}

      {/* ── Check that students are in the hall? ── */}
      {linkType === "attendance" && (
        <div data-tour="check-hall" className={GROUP}>
          <div className="flex items-start gap-3">
            <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-[10px] bg-card"><MapPin className="h-[18px] w-[18px] text-foreground" /></span>
            <div>
              <p className="text-[15px] font-semibold">Check that students are in the hall?</p>
              <p className="text-[13px] text-muted-foreground">Students turn on their location either way, so their live photo shows where they were.</p>
            </div>
          </div>
          <div className={SEG}>
            <button type="button" data-testid="hall-yes" onClick={() => setCheckHall(true)} className={segBtn(checkHall)}>
              Yes, in the hall
            </button>
            <button type="button" data-testid="hall-no" onClick={() => setCheckHall(false)} className={segBtn(!checkHall)}>
              No, from anywhere
            </button>
          </div>
          {!checkHall && (
            <p className="text-[13px] text-muted-foreground">
              Students can mark attendance from anywhere with their live photo. The face check works as usual. You don't need to verify your location for this link.
            </p>
          )}
        </div>
      )}

      {/* ── Lecturer location (attendance links) ── */}
      {linkType === "attendance" && checkHall && (
        <div className={GROUP}>
          <div className="flex items-start gap-3">
            <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-[10px] bg-card"><LocateFixed className="h-[18px] w-[18px] text-foreground" /></span>
            <div>
              <p className="text-[15px] font-semibold">Verify your location</p>
              <p className="text-[13px] text-muted-foreground">
                Stand inside the lecture hall. Students must be near this spot to check in.
              </p>
            </div>
          </div>
          {venues.length > 0 && (
            <div>
              <Label className="text-[13px] font-semibold text-muted-foreground">Use a saved venue</Label>
              <div className="mt-1 flex gap-2">
                <Select value={venueId} onValueChange={pickVenue}>
                  <SelectTrigger className="h-10 flex-1 rounded-[12px] border-0 bg-card"><SelectValue placeholder="Choose a lecture hall" /></SelectTrigger>
                  <SelectContent>
                    {venues.map((v) => <SelectItem key={v.id} value={v.id}>{v.name}</SelectItem>)}
                  </SelectContent>
                </Select>
                {venueId && (
                  <button type="button" aria-label="Delete this venue" onClick={() => deleteVenue(venueId)} className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-card text-[#d70015] dark:text-[#ff6961]">
                    <Trash2 className="h-4 w-4" />
                  </button>
                )}
              </div>
              <p className="mt-2 text-center text-[13px] text-muted-foreground">— or —</p>
            </div>
          )}
          <button data-tour="verify-location" type="button" className={anchor ? `${PILL} w-full bg-card px-4` : `${PRIMARY} w-full`} onClick={verifyLocation} disabled={locating}>
            {locating ? (
              <><Loader2 className="h-4 w-4 animate-spin" />
                {locProgress ? `Checking your location… ${locProgress.n} reading${locProgress.n === 1 ? "" : "s"}, ±${Math.round(locProgress.accuracy)} m` : "Checking your location…"}</>
            ) : anchor ? (
              <><CheckCircle2 className="h-4 w-4 text-[#248a3d] dark:text-[#4ade80]" /> {venueId ? "Using saved venue · use my GPS instead" : pinMoved ? "Pin placed by hand · Check again" : `Location found (±${Math.round(anchor.accuracy ?? 0)} m) · Check again`}</>
            ) : (
              <><MapPin className="h-4 w-4" /> Verify my location</>
            )}
          </button>
          {mapCentre && (
            <div className="space-y-2">
              <LeafletMap
                center={{ lat: mapCentre.lat, lng: mapCentre.lng }}
                radius={anchorRadius}
                draggable
                onMove={movePin}
                className="h-56 w-full overflow-hidden rounded-[12px]"
              />
              {anchor ? (
                <p className="text-[13px] text-muted-foreground">
                  {pinMoved
                    ? "Pin placed by hand — students are measured from here."
                    : "Is the pin on your lecture hall? If not, drag it onto the exact building."}
                  {!pinMoved && !venueId && (anchor.accuracy ?? 0) > ANCHOR_MAX_ACCURACY_M && (
                    <span className="mt-1 block text-[#b25000] dark:text-[#ffb340]">
                      This reading is rough (±{Math.round(anchor.accuracy ?? 0)} m). You can still create the link. Keep the Projector screen open during check-in.
                    </span>
                  )}
                </p>
              ) : (
                <>
                  <p className="rounded-[12px] bg-[#fff4e5] px-3 py-2 text-[13px] text-[#8a4b00] dark:bg-[#ff9500]/15 dark:text-[#ffb340]">
                    {tooRoughMessage(Math.round(mapCentre.accuracy ?? 0))}
                  </p>
                  <button type="button" className={`${PILL} w-full bg-card px-4`} onClick={() => movePin({ lat: mapCentre.lat, lng: mapCentre.lng })}>
                    <MapPin className="h-4 w-4" /> The pin is already on my hall
                  </button>
                </>
              )}
              {anchor && !venueId && (
                <div className="flex gap-2">
                  <Input
                    value={venueName}
                    onChange={(e) => setVenueName(e.target.value)}
                    placeholder="Save as e.g. EKSU Faculty of Science LT1"
                    className="h-10 min-w-0 flex-1 rounded-[12px] border-0 bg-card text-sm"
                    aria-label="Venue name"
                  />
                  <button type="button" className={`${PILL} bg-card px-4`} onClick={saveVenue}>Save venue</button>
                </div>
              )}
            </div>
          )}
          <div>
            <Label className="text-[13px] font-semibold text-muted-foreground">Students must be within</Label>
            <Select value={String(anchorRadius)} onValueChange={(v) => setAnchorRadius(Number(v))}>
              <SelectTrigger className="mt-1 h-10 rounded-[12px] border-0 bg-card"><SelectValue /></SelectTrigger>
              <SelectContent>
                {[100, 150, 200, 300].map((m) => (
                  <SelectItem key={m} value={String(m)}>{m} m of me{m === 150 ? " (recommended)" : ""}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        </div>
      )}

      {/* ── Test selection (only for test links) ── */}
      {linkType === "test" && (
        <div className={GROUP}>
          <div className="flex items-start gap-3">
            <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-[10px] bg-card"><FileQuestion className="h-[18px] w-[18px] text-foreground" /></span>
            <div>
              <p className="text-[15px] font-semibold">Select a test for this link</p>
              <p className="text-[13px] text-muted-foreground">Choose which test students will take when they use this link.</p>
            </div>
          </div>
          {tests.length === 0 ? (
            <div className="space-y-2">
              <p className="text-[13px] text-muted-foreground">
                No tests available yet. Upload your test questions in the dashboard first.
              </p>
              <Link to="/admin/manage" hash="tests-quizzes" className={`${PRIMARY} w-full`}>Click here to upload questions</Link>
            </div>
          ) : (
            <div className="overflow-hidden rounded-[12px] bg-card">
              {tests.map((test) => (
                <button
                  key={test.id}
                  type="button"
                  onClick={() => setSelectedTestId(test.id)}
                  className="flex min-h-12 w-full items-center gap-3 border-b border-border px-4 py-2.5 text-left transition-colors last:border-b-0 hover:bg-secondary/60"
                >
                  <span className="min-w-0 flex-1">
                    <span className="block text-[15px] font-medium">{test.title}</span>
                    <span className="block text-[13px] text-muted-foreground">
                      {test.courseCode} • {test.durationMinutes} min • {test.testType}
                    </span>
                  </span>
                  {selectedTestId === test.id && <Check className="h-5 w-5 shrink-0 text-[#248a3d] dark:text-[#4ade80]" />}
                </button>
              ))}
            </div>
          )}
        </div>
      )}

      {/* ── Name, course and expiry ── */}
      <div className={GROUP}>
        <div>
          <Label className="text-[13px] font-semibold text-muted-foreground">Link title</Label>
          <Input
            className="mt-1 h-10 rounded-[12px] border-0 bg-card"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder="e.g. Morning Link, Late Entry, Group B"
            autoFocus
          />
          <p className="mt-1 text-[13px] text-muted-foreground">
            Helps you identify which link each student used.
          </p>
        </div>

        <div className="grid gap-3 sm:grid-cols-2">
          <div>
            <Label className="text-[13px] font-semibold text-muted-foreground">Course code</Label>
            {/* Free-type combobox — works for any number of courses */}
            <div className="relative mt-1">
              <Input
                className="h-10 rounded-[12px] border-0 bg-card"
                value={courseCode}
                onChange={(e) => {
                  setCourseCode(e.target.value.toUpperCase());
                  setShowSuggestions(true);
                }}
                onFocus={() => setShowSuggestions(true)}
                onBlur={() => setTimeout(() => setShowSuggestions(false), 150)}
                placeholder="e.g. PSY101, CSC401…"
                autoComplete="off"
              />
              {/* Suggestions dropdown */}
              {showSuggestions && suggestions.length > 0 && (
                <div className="absolute z-20 mt-1 w-full overflow-hidden rounded-[14px] bg-card shadow-[0_12px_32px_rgba(0,0,0,0.14)]">
                  {suggestions.map((c) => (
                    <button
                      key={c}
                      type="button"
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => { setCourseCode(c); setShowSuggestions(false); }}
                      className="flex min-h-10 w-full items-center border-b border-border px-4 py-2 text-left text-[15px] transition-colors last:border-b-0 hover:bg-secondary"
                    >
                      {c}
                    </button>
                  ))}
                </div>
              )}
            </div>
            <p className="mt-1 text-[13px] text-muted-foreground">
              Type any course — saved courses appear as suggestions.
            </p>
          </div>
          <div data-tour="expires-in">
            <Label className="text-[13px] font-semibold text-muted-foreground">Expires in</Label>
            <Select value={String(expiryMinutes)} onValueChange={(v) => setExpiryMinutes(Number(v))}>
              <SelectTrigger className="mt-1 h-10 rounded-[12px] border-0 bg-card"><SelectValue /></SelectTrigger>
              <SelectContent>
                {EXPIRY_OPTIONS.map((o) => (
                  <SelectItem key={o.minutes} value={String(o.minutes)}>{o.label}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        </div>
      </div>

      {/* Never a silent grey button: tapping it says what is missing */}
      <button data-tour="generate-link" type="submit" className={`${PRIMARY} h-11 w-full`} disabled={creating}>
        {creating ? <Loader2 className="h-4 w-4 animate-spin" /> : <Plus className="h-4 w-4" />} Generate link
      </button>
      {missing && <p className="text-center text-[13px] text-[#b25000] dark:text-[#ffb340]">Before you can generate: {missing}</p>}
    </form>
  );
}

// ── Per-link student detail ───────────────────────────────────────────────────
function LinkStudentList({
  link,
  records,
}: {
  link: AttendanceLink;
  records: Array<{ fullName: string; matricNumber: string; department: string; level: string; submittedAt: string; linkId?: string }>;
}) {
  const linkRecords = useMemo(
    () => records.filter((r) => r.linkId === link.id).sort((a, b) => b.submittedAt.localeCompare(a.submittedAt)),
    [records, link.id]
  );

  if (linkRecords.length === 0) {
    return (
      <p className="px-4 py-6 text-center text-sm text-muted-foreground">
        No students have marked attendance through this link yet.
      </p>
    );
  }

  return (
    <div className="overflow-x-auto">
      <table className="w-full text-sm">
        <thead className="text-left text-xs font-semibold uppercase tracking-[0.4px] text-muted-foreground">
          <tr>
            <th className="px-4 py-2">Name</th>
            <th className="px-4 py-2">Matric</th>
            <th className="hidden px-4 py-2 sm:table-cell">Dept</th>
            <th className="hidden px-4 py-2 sm:table-cell">Level</th>
            <th className="px-4 py-2">Time</th>
          </tr>
        </thead>
        <tbody>
          {linkRecords.map((r) => (
            <tr key={r.matricNumber} className="border-t border-border transition-colors hover:bg-secondary/60">
              <td className="px-3 py-2 font-medium sm:whitespace-nowrap sm:px-4">{r.fullName}</td>
              <td className="whitespace-nowrap px-3 py-2 font-mono text-xs sm:px-4">{r.matricNumber}</td>
              <td className="hidden whitespace-nowrap px-4 py-2 sm:table-cell">{r.department}</td>
              <td className="hidden sm:table-cell px-4 py-2 whitespace-nowrap">{r.level ? `${r.level} Lvl` : "—"}</td>
              <td className="whitespace-nowrap px-4 py-2 text-xs text-muted-foreground">
                <span className="sm:hidden">{new Date(r.submittedAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}</span>
                <span className="hidden sm:inline">{new Date(r.submittedAt).toLocaleString()}</span>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

// ── Link row ──────────────────────────────────────────────────────────────────
function LinkRow({
  link,
  records,
  onDisable,
  onDelete,
  onClear,
  onShowQr,
}: {
  link: AttendanceLink;
  records: Array<{ fullName: string; matricNumber: string; department: string; level: string; submittedAt: string; linkId?: string }>;
  onDisable: (id: string) => void;
  onDelete: (id: string) => void;
  onClear: (id: string) => void;
  onShowQr: (link: AttendanceLink) => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const status = linkStatus(link);
  const isActive = status === "active";
  const url = buildAttendUrl(link.token);
  const count = records.filter((r) => r.linkId === link.id).length;

  function copyUrl() {
    navigator.clipboard.writeText(url).then(
      () => toast.success("Link copied to clipboard."),
      () => toast.error("Could not copy — please copy manually."),
    );
  }

  return (
    <div className="border-b border-border last:border-b-0">
      <div className="flex flex-wrap items-center gap-x-3.5 gap-y-3 px-4 py-3.5 sm:px-[18px]">
        <button
          type="button"
          onClick={() => setExpanded((e) => !e)}
          aria-expanded={expanded}
          title={expanded ? "Hide students" : "Show students"}
          className="flex min-w-0 flex-[1_1_260px] items-center gap-3.5 text-left"
        >
          <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-[12px] bg-secondary">
            <Link2 className="h-5 w-5 text-[#3a3a3c] dark:text-[#d1d1d6]" />
          </span>
          <span className="flex min-w-0 flex-1 flex-col gap-0.5">
            <span className="text-base font-semibold leading-snug">
              {link.courseCode} · {link.title}
              {link.assignClassCode && (
                <span className="ml-2 inline-flex translate-y-[-1px] items-center gap-1 rounded-full bg-secondary px-2 py-0.5 align-middle text-[11px] font-semibold text-muted-foreground">
                  <KeyRound className="h-2.5 w-2.5" /> Class code
                </span>
              )}
            </span>
            <span className="text-sm text-muted-foreground">
              Created {new Date(link.createdAt).toLocaleString([], { dateStyle: "medium", timeStyle: "short" })} · Expires {new Date(link.expiresAt).toLocaleString([], { dateStyle: "medium", timeStyle: "short" })}
            </span>
            <span className="inline-flex items-center gap-1 text-sm text-muted-foreground">
              <Users className="h-3.5 w-3.5" /> {count} student{count !== 1 ? "s" : ""} checked in
              {expanded ? <ChevronUp className="h-4 w-4" /> : <ChevronDown className="h-4 w-4" />}
            </span>
          </span>
        </button>

        <div className="flex w-full items-center gap-2 sm:w-auto">
          <StatusBadge link={link} />
          <span className="flex-1 sm:hidden" />
          <button type="button" onClick={copyUrl} title={url} className={`${PILL} px-3.5`}>
            <Copy className="h-[15px] w-[15px]" /> Copy link
          </button>
          <button type="button" aria-label="Show QR code" onClick={() => onShowQr(link)} className={`${PILL} w-10 sm:w-9`}>
            <QrCode className="h-4 w-4" />
          </button>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button type="button" aria-label="More actions" className={`${PILL} w-10 sm:w-9`}>
                <MoreHorizontal className="h-4 w-4" />
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className={MENU}>
              {isActive && (
                <DropdownMenuItem asChild className={MENU_ITEM}>
                  <Link to="/admin/projector" search={{ link: link.id }}>
                    <MonitorPlay className="h-[17px] w-[17px]" /> Open projector
                  </Link>
                </DropdownMenuItem>
              )}
              {isActive && (
                <DropdownMenuItem className={MENU_ITEM} onSelect={() => onDisable(link.id)}>
                  <Lock className="h-[17px] w-[17px]" /> Close early
                </DropdownMenuItem>
              )}
              <DropdownMenuItem data-testid="clear-checkins" className={MENU_ITEM} onSelect={() => onClear(link.id)}>
                <Eraser className="h-[17px] w-[17px]" /> Clear check-ins
              </DropdownMenuItem>
              <DropdownMenuItem className={`${MENU_ITEM} text-[#d70015] focus:text-[#d70015] dark:text-[#ff6961] dark:focus:text-[#ff6961]`} onSelect={() => onDelete(link.id)}>
                <Trash2 className="h-[17px] w-[17px]" /> Delete link
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </div>

      <AnimatePresence>
        {expanded && (
          <motion.div
            initial={{ opacity: 0, height: 0 }}
            animate={{ opacity: 1, height: "auto" }}
            exit={{ opacity: 0, height: 0 }}
            transition={{ duration: 0.25 }}
            className="overflow-hidden border-t border-border bg-secondary/40"
          >
            <div className="px-2 py-1">
              <p className="px-2 pt-3 pb-1 text-xs font-semibold uppercase tracking-[0.4px] text-muted-foreground">
                Students who used "{link.title}"
              </p>
              <LinkStudentList link={link} records={records} />
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}

// ── Test Link row ──────────────────────────────────────────────────────────────
function TestLinkRow({
  link,
  onDisable,
  onDelete,
  onShowQr,
}: {
  link: TestLink;
  onDisable: (id: string) => void;
  onDelete: (id: string) => void;
  onShowQr: () => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const status = testLinkStatus(link);
  const isActive = status === "active";
  const url = buildTestUrl(link.token);

  function copyUrl() {
    navigator.clipboard.writeText(url).then(
      () => toast.success("Test link copied to clipboard."),
      () => toast.error("Could not copy — please copy manually."),
    );
  }

  return (
    <div className="border-b border-border last:border-b-0">
      <div className="flex flex-wrap items-center gap-x-3.5 gap-y-3 px-4 py-3.5 sm:px-[18px]">
        <div className="flex min-w-0 flex-[1_1_260px] items-center gap-3.5">
          <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-[12px] bg-secondary">
            <FileQuestion className="h-5 w-5 text-[#3a3a3c] dark:text-[#d1d1d6]" />
          </span>
          <div className="flex min-w-0 flex-1 flex-col gap-0.5">
            <span className="text-base font-semibold leading-snug">{link.courseCode} · {link.title}</span>
            <span className="text-sm text-muted-foreground">
              Test · Created {new Date(link.createdAt).toLocaleString([], { dateStyle: "medium", timeStyle: "short" })} · Expires {new Date(link.expiresAt).toLocaleString([], { dateStyle: "medium", timeStyle: "short" })}
            </span>
          </div>
        </div>
        <div className="flex w-full items-center gap-2 sm:w-auto">
          <StatusBadge link={link} />
          <span className="flex-1 sm:hidden" />
          <button type="button" onClick={copyUrl} title={url} className={`${PILL} px-3.5`}>
            <Copy className="h-[15px] w-[15px]" /> Copy link
          </button>
          <button type="button" aria-label="Show QR code" onClick={onShowQr} className={`${PILL} w-10 sm:w-9`}>
            <QrCode className="h-4 w-4" />
          </button>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button type="button" aria-label="More actions" className={`${PILL} w-10 sm:w-9`}>
                <MoreHorizontal className="h-4 w-4" />
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className={MENU}>
              {isActive && (
                <DropdownMenuItem className={MENU_ITEM} onSelect={() => onDisable(link.id)}>
                  <Lock className="h-[17px] w-[17px]" /> Close early
                </DropdownMenuItem>
              )}
              <DropdownMenuItem className={`${MENU_ITEM} text-[#d70015] focus:text-[#d70015] dark:text-[#ff6961] dark:focus:text-[#ff6961]`} onSelect={() => onDelete(link.id)}>
                <Trash2 className="h-[17px] w-[17px]" /> Delete link
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </div>
    </div>
  );
}

// ── Main page ─────────────────────────────────────────────────────────────────
function LinksPage() {
  const { links, records, settings, testLinks } = useStore();
  const [showForm, setShowForm] = useState(false);
  const [qrLink, setQrLink] = useState<{ url: string; title: string; isTest: boolean } | null>(null);

  function handleShowQr(link: AttendanceLink) {
    const isTest = link.linkType === "test";
    const url = isTest ? buildTestUrl(link.token) : buildAttendUrl(link.token);
    setQrLink({ url, title: link.title, isTest });
  }
  const [filterCourse, setFilterCourse] = useState("all");
  const [refreshing, setRefreshing] = useState(false);

  const sorted = useMemo(() => {
    const filtered = filterCourse === "all"
      ? links
      : links.filter((l) => l.courseCode === filterCourse);
    return [...filtered].sort((a, b) => {
      const aActive = linkStatus(a) === "active" ? 0 : 1;
      const bActive = linkStatus(b) === "active" ? 0 : 1;
      if (aActive !== bActive) return aActive - bActive;
      return b.createdAt.localeCompare(a.createdAt);
    });
  }, [links, filterCourse]);

  const sortedTestLinks = useMemo(() => {
    const filtered = filterCourse === "all"
      ? testLinks
      : testLinks.filter((l) => l.courseCode === filterCourse);
    return [...filtered].sort((a, b) => {
      const aActive = testLinkStatus(a) === "active" ? 0 : 1;
      const bActive = testLinkStatus(b) === "active" ? 0 : 1;
      if (aActive !== bActive) return aActive - bActive;
      return b.createdAt.localeCompare(a.createdAt);
    });
  }, [testLinks, filterCourse]);

  const courses = useMemo(
    () => Array.from(new Set([...(settings.courses || []), ...links.map((l) => l.courseCode), ...testLinks.map((l) => l.courseCode)])).sort(),
    [settings.courses, links, testLinks],
  );

  const activeCount = links.filter((l) => isLinkValid(l)).length + testLinks.filter((l) => isTestLinkValid(l)).length;

  async function handleRefresh() {
    setRefreshing(true);
    try {
      const fresh = await fetchLinksFromSupabase();
      saveLinks(fresh);
      toast.success("Links refreshed from database.");
    } catch {
      toast.error("Could not refresh links.");
    } finally {
      setRefreshing(false);
    }
  }

  async function handleDisable(id: string) {
    if (!(await askConfirm("Disable this link? Students will no longer be able to use it. Attendance records are kept.", { okText: "Disable" }))) return;
    disableLink(id);
    toast.success("Link disabled.");
  }

  async function handleDisableTestLink(id: string) {
    if (!(await askConfirm("Disable this test link? Students will no longer be able to use it. Test records are kept.", { okText: "Disable" }))) return;
    deleteTestLink(id);
    toast.success("Test link disabled.");
  }

  async function handleDelete(id: string) {
    const link = links.find((l) => l.id === id);
    const usedCount = records.filter((r) => r.linkId === id).length;
    const warn = usedCount > 0
      ? `This link has ${usedCount} student record${usedCount !== 1 ? "s" : ""} attached. The attendance records will remain, but they will no longer reference this link title. `
      : "";
    if (!(await askConfirm(`${warn}Delete this link permanently? This cannot be undone.`, { okText: "Delete" }))) return;
    deleteLink(id);
    toast.success(`Link "${link?.title ?? ""}" deleted.`);
  }

  // Left-over made-up check-ins from a load test (their link may already be deleted)
  const [testLeft, setTestLeft] = useState(0);
  useEffect(() => { void countLoadTestRecords().then((n) => setTestLeft(n ?? 0)); }, []);
  async function handleClearLoadTest() {
    const n = await countLoadTestRecords();
    if (!n) { setTestLeft(0); toast.info("No test check-ins left."); return; }
    if (!(await askConfirm(`Delete the ${n.toLocaleString()} made-up check-ins from the load test (named LOAD TEST, matric LOADTEST/...)? Real students are not touched. This cannot be undone.`, { okText: `Delete ${n.toLocaleString()}` }))) return;
    if (!(await deleteLoadTestRecords())) { toast.error("Could not delete them. Nothing was removed. Try again."); return; }
    const left = (await countLoadTestRecords()) ?? 0; setTestLeft(left);
    if (left) toast.error(`${left.toLocaleString()} are still there. Try again.`); else toast.success(`Deleted ${n.toLocaleString()} test check-ins.`);
  }

  async function handleClear(id: string) {
    const link = links.find((l) => l.id === id);
    const n = await countLinkRecords(id);
    if (n === null) { toast.error("Could not reach the database. Check your internet and try again."); return; }
    if (n === 0) { toast.info("This link has no check-ins to delete."); return; }
    const name = `${link?.courseCode ?? ""} ${link?.title ?? ""}`.trim();
    if (!(await askConfirm(`Delete all ${n.toLocaleString()} check-in${n !== 1 ? "s" : ""} made through this link (${name})? The link itself stays. This cannot be undone.`, { okText: `Delete ${n.toLocaleString()}` }))) return;
    const r = await deleteLinkRecords(id);
    if (!r.ok) { toast.error("Could not delete the check-ins. Nothing was removed. Try again."); return; }
    const left = await countLinkRecords(id);
    if (left) toast.error(`${left.toLocaleString()} check-ins are still there. Try again.`);
    else toast.success(`Deleted ${n.toLocaleString()} check-in${n !== 1 ? "s" : ""}.`);
  }

  function handleCreated(link: AttendanceLink) {
    setShowForm(false);
    const url = link.linkType === "test" ? buildTestUrl(link.token) : buildAttendUrl(link.token);
    navigator.clipboard.writeText(url).then(
      () => toast.success("Link created and copied to clipboard."),
      () => toast.success("Link created. Copy it from the list below."),
    );
  }

  const openLinks = sorted.filter((l) => linkStatus(l) === "active");
  const closedLinks = sorted.filter((l) => linkStatus(l) !== "active");
  const linkRow = (link: AttendanceLink) => (
    <LinkRow
      key={link.id}
      link={link}
      records={records}
      onDisable={handleDisable}
      onDelete={handleDelete}
      onClear={handleClear}
      onShowQr={handleShowQr}
    />
  );
  const sectionTitle = "mb-2.5 text-[22px] font-bold tracking-[-0.3px]";
  const listCard = "overflow-hidden rounded-[20px] bg-card";

  return (
    <main className="mx-auto flex max-w-[1140px] flex-col gap-5 px-4 pb-24 pt-6 sm:px-6 sm:pt-8">
      {/* Header */}
      <motion.div
        initial={{ opacity: 0, y: -8 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.35 }}
        className="flex flex-wrap items-end justify-between gap-3.5"
      >
        <div className="min-w-0">
          <p className="text-[13px] font-semibold uppercase tracking-[0.4px] text-muted-foreground">
            {links.length} attendance link{links.length !== 1 ? "s" : ""}
            {testLinks.length > 0 && ` · ${testLinks.length} test link${testLinks.length !== 1 ? "s" : ""}`}
            {` · ${activeCount} live`}
            {courses.length > 0 && ` · ${courses.length} course${courses.length !== 1 ? "s" : ""}`}
          </p>
          <h1 className="mt-1 text-[34px] font-bold leading-tight tracking-[-0.6px]">Links</h1>
          <p className="mt-1 max-w-xl text-[15px] text-muted-foreground">
            Generate shareable links students use to mark attendance. Each link has a title, expiry, and usage log.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <button type="button" onClick={handleRefresh} disabled={refreshing} className={`${PILL} h-10 px-4 sm:h-10`}>
            <RefreshCw className={`h-4 w-4 ${refreshing ? "animate-spin" : ""}`} />
            Refresh
          </button>
          <button type="button" data-tour="new-link" onClick={() => setShowForm((s) => !s)} className={PRIMARY}>
            {showForm
              ? <><X className="h-4 w-4" /> Cancel</>
              : <><Plus className="h-4 w-4" /> New link</>}
          </button>
        </div>
      </motion.div>

      {/* Generate form */}
      <AnimatePresence>
        {showForm && (
          <motion.div
            initial={{ opacity: 0, height: 0 }} animate={{ opacity: 1, height: "auto" }}
            exit={{ opacity: 0, height: 0 }} transition={{ duration: 0.3 }}
            className="overflow-hidden"
          >
            <section className="rounded-[20px] bg-card p-4 sm:p-5">
              <h2 className="mb-4 text-[22px] font-bold tracking-[-0.3px]">New link</h2>
              <GenerateLinkForm courses={courses} onCreated={handleCreated} />
            </section>
          </motion.div>
        )}
      </AnimatePresence>

      {testLeft > 0 && (
        <div data-testid="loadtest-left" className="flex flex-wrap items-center justify-between gap-3 rounded-[20px] bg-card p-4 sm:px-[18px]">
          <div className="flex min-w-0 flex-[1_1_260px] items-center gap-3.5">
            <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-[12px] bg-[#ffebe9] dark:bg-[#ff3b30]/15">
              <Eraser className="h-5 w-5 text-[#d70015] dark:text-[#ff6961]" />
            </span>
            <p className="text-[15px]"><b>{testLeft.toLocaleString()} test check-ins</b> are left from the load test (named LOAD TEST). They are not real students.</p>
          </div>
          <button type="button" onClick={handleClearLoadTest} className={`${PILL} px-4 text-[#d70015] dark:text-[#ff6961]`}>
            <Eraser className="h-4 w-4" /> Delete test check-ins
          </button>
        </div>
      )}

      {/* Filter */}
      {(links.length > 0 || testLinks.length > 0) && (
        <motion.div
          initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: 0.15, duration: 0.35 }}
          className="flex flex-wrap items-center gap-3"
        >
          <Label className="shrink-0 text-[15px] font-semibold">Filter by course</Label>
          <Select value={filterCourse} onValueChange={setFilterCourse}>
            <SelectTrigger className="h-10 w-44 rounded-full border-0 bg-card px-4"><SelectValue placeholder="All courses" /></SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All courses</SelectItem>
              {courses.map((c) => <SelectItem key={c} value={c}>{c}</SelectItem>)}
            </SelectContent>
          </Select>
          {filterCourse !== "all" && (
            <button type="button" onClick={() => setFilterCourse("all")} className="h-10 px-2 text-[15px] font-medium text-muted-foreground transition-colors hover:text-foreground">
              Clear
            </button>
          )}
        </motion.div>
      )}

      {/* Links list */}
      <motion.div
        initial={{ opacity: 0, y: 16 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: 0.2, duration: 0.4 }}
        className="flex flex-col gap-5"
      >
        {sorted.length === 0 && sortedTestLinks.length === 0 ? (
          <div className={`${listCard} flex flex-col items-center gap-3 px-4 py-16 text-center`}>
            <span className="flex h-14 w-14 items-center justify-center rounded-[16px] bg-secondary">
              <Link2 className="h-7 w-7 text-muted-foreground" />
            </span>
            <p className="text-[17px] font-semibold">No links yet</p>
            <p className="max-w-xs text-[15px] text-muted-foreground">
              Tap "New link" to generate a shareable URL. Students open it to mark attendance or take tests.
            </p>
            <button type="button" className={`${PRIMARY} mt-1`} onClick={() => setShowForm(true)}>
              <Plus className="h-4 w-4" /> Generate first link
            </button>
          </div>
        ) : (
          <>
            {openLinks.length > 0 && (
              <section>
                <h2 className={sectionTitle}>Open now</h2>
                <div className={listCard}>{openLinks.map(linkRow)}</div>
              </section>
            )}
            {closedLinks.length > 0 && (
              <section>
                <h2 className={sectionTitle}>{openLinks.length > 0 ? "Earlier" : "Attendance links"}</h2>
                <div className={listCard}>{closedLinks.map(linkRow)}</div>
              </section>
            )}
            {sortedTestLinks.length > 0 && (
              <section>
                <h2 className={sectionTitle}>Test links</h2>
                <div className={listCard}>
                  {sortedTestLinks.map((link) => (
                    <TestLinkRow
                      key={link.id}
                      link={link}
                      onDisable={handleDisableTestLink}
                      onDelete={handleDisableTestLink}
                      onShowQr={() => setQrLink({ url: buildTestUrl(link.token), title: link.title, isTest: true })}
                    />
                  ))}
                </div>
              </section>
            )}
          </>
        )}
      </motion.div>

      {/* QR modal */}
      <AnimatePresence>
        {qrLink && (
          <QrModal
            url={qrLink.url}
            title={qrLink.title}
            onClose={() => setQrLink(null)}
          />
        )}
      </AnimatePresence>
    </main>
  );
}
