import { useSyncExternalStore } from "react";

/** What the lecturer chose in the setup screen: how to be addressed and the AI assistant's name. Kept on this device. */
export interface LecturerProfile {
  title: "" | "Mr" | "Mrs" | "Dr" | "Prof";
  name: string;
  ai: string;
}

const KEY = "att.profile.v1";
const EVENT = "att:profile";
const EMPTY: LecturerProfile = { title: "", name: "", ai: "Nova" };

function read(): LecturerProfile {
  if (typeof window === "undefined") return EMPTY;
  try {
    const p = JSON.parse(localStorage.getItem(KEY) || "null");
    if (p && typeof p === "object") return { ...EMPTY, ...p, ai: String(p.ai || "").trim() || "Nova" };
  } catch {
    /* fall through */
  }
  return EMPTY;
}

let memo: LecturerProfile | null = null;

export function saveLecturerProfile(p: LecturerProfile) {
  const clean = { title: p.title, name: p.name.trim(), ai: p.ai.trim() || "Nova" };
  try {
    localStorage.setItem(KEY, JSON.stringify(clean));
  } catch {
    /* private mode: still used for this visit */
  }
  memo = clean;
  window.dispatchEvent(new Event(EVENT));
}

export function loadLecturerProfile(): LecturerProfile {
  return (memo ??= read());
}

function subscribe(cb: () => void) {
  window.addEventListener(EVENT, cb);
  return () => window.removeEventListener(EVENT, cb);
}

export function useLecturerProfile(): LecturerProfile {
  return useSyncExternalStore(subscribe, loadLecturerProfile, () => EMPTY);
}

/** "Dr Ogunleye": the title and the last part of the name. */
export function shortName(p: LecturerProfile): string {
  const last = p.name.trim().split(/\s+/).slice(-1)[0] || "";
  return [p.title, last].filter(Boolean).join(" ");
}
