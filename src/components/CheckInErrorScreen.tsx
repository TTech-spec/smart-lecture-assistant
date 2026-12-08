import { useEffect, useState } from "react";
import { Link } from "@tanstack/react-router";
import { studentError } from "@/lib/friendly-error";
import { Clock, KeyRound, LocateOff, MapPinOff, RefreshCw, ShieldAlert, UserX } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { CheckInError } from "@/lib/attendance-store";
import { formatDistance } from "@/lib/geo";
import { HelpHere, type HelpTopic } from "@/components/StudentHelp";

const HELP_FOR: Partial<Record<CheckInError["code"], HelpTopic>> = {
  out_of_range: "location", weak_gps: "location", no_gps: "location", no_location: "location",
  wrong_code: "code", duplicate_device: "phone", same_face: "face", not_found: "registered",
};

type Props = {
  error: CheckInError;
  courseCode: string;
  onRetry: () => void;
  /** Shown for location problems and a paused phone: the lecturer scans the student's phone instead */
  onAskHelp?: () => void;
};

/** How long the server pauses a phone after several failed tries */
const LOCK_SECONDS = 5 * 60;

/** Seconds left on the pause, counted from when this screen opened (0 for every other error). */
function useLockCountdown(active: boolean): number {
  const [left, setLeft] = useState(active ? LOCK_SECONDS : 0);
  useEffect(() => {
    if (!active) { setLeft(0); return; }
    // Counted from the clock, so it stays right when the phone sleeps or the tab is in the background
    const endsAt = Date.now() + LOCK_SECONDS * 1000;
    const update = () => setLeft(Math.max(0, Math.ceil((endsAt - Date.now()) / 1000)));
    update();
    const t = setInterval(update, 1000);
    return () => clearInterval(t);
  }, [active]);
  return left;
}

/** Full-screen explanation when the server refuses a check-in, with what to do next. */
export function CheckInErrorScreen({ error, courseCode, onRetry, onAskHelp }: Props) {
  const gpsProblem = error.code === "weak_gps" || error.code === "out_of_range" || error.code === "no_gps";
  const locked = error.code === "locked";
  const canAskHelp = (gpsProblem || locked) && Boolean(onAskHelp);
  const secondsLeft = useLockCountdown(locked);
  const waiting = locked && secondsLeft > 0;
  const v = describe(error, courseCode);
  const tone = v.tone;
  const ring = tone === "red" ? "bg-red-100 text-red-700 dark:bg-red-900/30 dark:text-red-300"
    : tone === "amber" ? "bg-amber-100 text-amber-800 dark:bg-amber-900/30 dark:text-amber-300"
    : "bg-secondary text-muted-foreground";

  return (
    <div className="min-h-screen bg-gradient-hero">
      <div className="mx-auto flex min-h-screen max-w-md flex-col px-6 py-10">
        <div className="flex items-center gap-3">
          <div className={`flex h-12 w-12 shrink-0 items-center justify-center rounded-full ${ring}`}>{v.icon}</div>
          <h1 className="text-2xl font-semibold leading-tight">{v.title}</h1>
        </div>
        <p className="mt-4 text-sm leading-relaxed text-muted-foreground">{v.body}</p>

        {v.facts && (
          <div className="mt-5 grid grid-cols-2 gap-3">
            {v.facts.map((f) => (
              <div key={f.label} className="rounded-xl bg-secondary/60 px-3 py-2.5">
                <p className="text-[11px] text-muted-foreground">{f.label}</p>
                <p className={`mt-0.5 text-lg font-semibold ${f.tone === "red" ? "text-red-700 dark:text-red-300" : f.tone === "green" ? "text-primary" : ""}`}>{f.value}</p>
              </div>
            ))}
          </div>
        )}

        {v.steps && (
          <div className="mt-5 rounded-xl bg-secondary/60 p-4 text-sm leading-relaxed text-muted-foreground">
            <p className="font-semibold text-foreground">{v.stepsTitle}</p>
            <ol className="mt-1 list-decimal space-y-0.5 pl-4">
              {v.steps.map((s) => <li key={s}>{s}</li>)}
            </ol>
          </div>
        )}

        {v.note && <p className="mt-4 text-xs text-amber-700 dark:text-amber-400">{v.note}</p>}

        <div className="flex-grow" />

        {canAskHelp && (
          <div className="mb-3 rounded-2xl bg-primary/10 p-4">
            <p className="text-sm font-semibold">{locked ? "In the hall and can't wait?" : "In the hall but your location won't work?"}</p>
            <p className="mt-1 text-[13px] leading-5 text-muted-foreground">Your lecturer can scan a code on your phone to confirm you're here.</p>
            <Button className="mt-3 h-11 w-full rounded-full text-base" onClick={onAskHelp}>Ask your lecturer to scan me</Button>
          </div>
        )}
        {v.retry && (
          <Button variant={canAskHelp ? "outline" : "default"} className="h-12 w-full text-base tabular-nums" onClick={onRetry} disabled={waiting}>
            {waiting
              ? <><Clock className="mr-2 h-4 w-4" /> Try again in {Math.floor(secondsLeft / 60)}:{String(secondsLeft % 60).padStart(2, "0")}</>
              : <><RefreshCw className="mr-2 h-4 w-4" /> {v.retry}</>}
          </Button>
        )}
        <HelpHere topic={HELP_FOR[error.code]} className="mt-2" />
        <Button asChild variant="ghost" className="mt-2 w-full">
          <Link to="/">Back to home</Link>
        </Button>
      </div>
    </div>
  );
}

type Fact = { label: string; value: string; tone?: "red" | "green" };
type View = {
  tone: "red" | "amber" | "grey";
  icon: React.ReactNode;
  title: string;
  body: string;
  facts?: Fact[];
  stepsTitle?: string;
  steps?: string[];
  note?: string;
  retry?: string;
};

function describe(e: CheckInError, course: string): View {
  switch (e.code) {
    case "out_of_range":
      return {
        tone: "red",
        icon: <MapPinOff className="h-6 w-6" />,
        title: "We couldn't confirm you're at the venue",
        body: "Your phone's location shows you far from this class. If you're in the hall, ask your lecturer to scan you. Their class pin may also need re-checking.",
        stepsTitle: "In class already? Try this:",
        steps: [
          "Turn on Location and set it to high accuracy (Android: Google Location Accuracy; iPhone: Precise Location).",
          "Turn on WiFi, even without connecting — it helps indoors.",
          "Move near a window or the door and wait 10 seconds.",
        ],
        retry: "Try again",
      };
    case "weak_gps":
      return {
        tone: "amber",
        icon: <LocateOff className="h-6 w-6" />,
        title: "Your location signal is too weak",
        body: e.meters
          ? `Your phone could only place you to within about ${formatDistance(e.meters)}.`
          : "Your phone couldn't work out where you are clearly enough.",
        stepsTitle: "To get a better signal:",
        steps: [
          "Android: Settings → Location → Google Location Accuracy → On.",
          "iPhone: Settings → Privacy → Location Services → Safari → Precise Location → On.",
          "Turn on WiFi and move near a window or the door.",
          "Wait about 10 seconds, then try again.",
        ],
        retry: "Try again",
      };
    case "no_gps":
      return {
        tone: "amber",
        icon: <LocateOff className="h-6 w-6" />,
        title: "Turn on location to check in",
        body: "Check-in needs your location and camera. They're used only for this check-in.",
        stepsTitle: "How to allow it:",
        steps: [
          "Android (Chrome): tap the lock icon next to the address → Permissions → Location → Allow.",
          "iPhone (Safari): Settings → Safari → Location → Allow, and Precise Location → On.",
          "Make sure the phone's Location switch is on.",
        ],
        retry: "I've turned it on — try again",
      };
    case "wrong_code":
      return {
        tone: "amber",
        icon: <KeyRound className="h-6 w-6" />,
        title: "That room code isn't right",
        body: "The code changes every 30 seconds. Look at the projector and enter the one showing now.",
        stepsTitle: "Tip",
        steps: ["Letters are never O or I, so 0 and 1 are always numbers."],
        note: "After 5 wrong attempts, this phone is locked for 5 minutes and your lecturer is notified.",
        retry: "Enter the current code",
      };
    case "closed":
      return {
        tone: "grey",
        icon: <Clock className="h-6 w-6" />,
        title: "Check-in has closed",
        body: `Attendance for ${course} is no longer open. Late check-ins can't be accepted. Stay for the lecture — your lecturer may open a surprise check later.`,
      };
    case "locked":
      return {
        tone: "red",
        icon: <ShieldAlert className="h-6 w-6" />,
        title: "Too many attempts",
        body: "This phone is paused for 5 minutes after several failed tries.",
        retry: "Try again",
      };
    case "duplicate_device":
      return {
        tone: "amber",
        icon: <UserX className="h-6 w-6" />,
        title: "This phone already checked in",
        body: `This phone has already been used to mark attendance for ${course} today. Only one student per phone per course per day.`,
        note: "If this is a mistake, speak to your lecturer.",
      };
    case "same_face":
      return {
        tone: "red",
        icon: <UserX className="h-6 w-6" />,
        title: "This face already checked in",
        body: `The face in this selfie has already marked attendance for ${course} under a different name. Each student signs for themselves only.`,
        note: "If this is a mistake (for example twins), speak to your lecturer.",
      };
    case "blocked":
      return {
        tone: "red",
        icon: <UserX className="h-6 w-6" />,
        title: "You can't sign this class",
        body: `Your lecturer has blocked your matric number for this ${course} session.`,
        note: "If you think this is a mistake, speak to your lecturer after class.",
      };
    case "duplicate_matric":
      return {
        tone: "amber",
        icon: <UserX className="h-6 w-6" />,
        title: "Already marked today",
        body: `This matric number has already been marked present for ${course} today.`,
      };
    case "no_location":
      return {
        tone: "grey",
        icon: <MapPinOff className="h-6 w-6" />,
        title: "Check-in isn't ready yet",
        body: "Your lecturer hasn't verified the class location for this check-in, so it can't accept anyone yet. Let your lecturer know — they need to start a new check-in from the lecture hall.",
      };
    case "not_found":
      return {
        tone: "grey",
        icon: <Clock className="h-6 w-6" />,
        title: "Link not found",
        body: "This attendance link doesn't exist. Ask your lecturer for the correct link.",
      };
    case "not_configured":
      return {
        tone: "grey",
        icon: <ShieldAlert className="h-6 w-6" />,
        title: "Check-in isn't switched on yet",
        body: "Check-in isn't switched on yet. Please let your lecturer know.",
      };
    default:
      return {
        tone: "red",
        icon: <ShieldAlert className="h-6 w-6" />,
        title: "Something went wrong",
        body: studentError(e, "We couldn't save your attendance. Check your internet and try again."),
        retry: "Try again",
      };
  }
}
