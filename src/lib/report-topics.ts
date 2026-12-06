import { AlertCircle, ClipboardCheck, Gauge, HelpCircle, KeyRound, MapPin, ScanFace, UserPlus } from "lucide-react";
import type { ReportTopic } from "./reports-server";

/** What a student's report is about: shown to the student and on the lecturer's Reports page. */
export const TOPICS: { id: ReportTopic; label: string; icon: typeof MapPin; hint: string }[] = [
  { id: "checkin", label: "Can't sign attendance", icon: ClipboardCheck, hint: "Which class was it, and what did the screen say when it failed?" },
  { id: "face", label: "Face scan", icon: ScanFace, hint: "What did the face scan say? e.g. \"Looking for face\", \"This face is already registered\", \"didn't match\"." },
  { id: "location", label: "Location / GPS", icon: MapPin, hint: "Where were you, and what did the app say about your location?" },
  { id: "register", label: "Registration", icon: UserPlus, hint: "Which step did it stop at, and what message did you see?" },
  { id: "record", label: "My record is wrong", icon: AlertCircle, hint: "Which class and date? What does your record show, and what should it show?" },
  { id: "code", label: "Class code", icon: KeyRound, hint: "What happened when you typed the class code?" },
  { id: "app", label: "Slow or not loading", icon: Gauge, hint: "Which page is slow or won't open? Does it happen on Wi-Fi and on data?" },
  { id: "other", label: "Something else", icon: HelpCircle, hint: "Tell us what happened and what you expected instead." },
];


export const topicLabel = (id: string) => TOPICS.find((t) => t.id === id)?.label ?? "Something else";
