/**
 * Spoken tips on the Register page, using the phone's own voice (free, no
 * download). The student can stop it at any time, and turn it off for good
 * on this phone ("att.voice" = "off"). Phones only allow speech after the
 * person has tapped the page at least once.
 */
import { useSyncExternalStore } from "react";

const KEY = "att.voice";
type State = { on: boolean; speaking: string | null };
let state: State = { on: true, speaking: null };
let loaded = false;
let turn = 0;
const subs = new Set<() => void>();
const emit = () => { state = { ...state }; subs.forEach((f) => f()); };

export const canSpeak = () => typeof window !== "undefined" && "speechSynthesis" in window && typeof SpeechSynthesisUtterance !== "undefined";

function load() {
  if (loaded || typeof window === "undefined") return;
  loaded = true;
  try { state = { ...state, on: localStorage.getItem(KEY) !== "off" }; } catch { /* private mode: keep it on */ }
}

/** Was this tip already spoken once on this phone? (for "play once" tips) */
export function spokenBefore(id: string): boolean {
  try { return localStorage.getItem(`${KEY}.${id}`) === "1"; } catch { return false; }
}
function markSpoken(id: string) { try { localStorage.setItem(`${KEY}.${id}`, "1"); } catch { /* ignore */ } }

function englishVoice(): SpeechSynthesisVoice | null {
  const all = window.speechSynthesis.getVoices();
  for (const want of ["en-NG", "en-GB", "en-US", "en"]) {
    const v = all.find((x) => x.lang.replace("_", "-").toLowerCase().startsWith(want.toLowerCase()));
    if (v) return v;
  }
  return null;
}

/**
 * Say `text`. `id` names it so a "Stop" button knows it's playing.
 * Silent when the voice is turned off, unless `force` (the student tapped Play).
 */
export function speak(text: string, id: string, opts: { force?: boolean; once?: boolean } = {}) {
  load();
  if (!canSpeak() || (!state.on && !opts.force)) return;
  try {
    const synth = window.speechSynthesis;
    synth.cancel();
    const u = new SpeechSynthesisUtterance(text);
    const v = englishVoice();
    if (v) { u.voice = v; u.lang = v.lang; } else u.lang = "en-GB";
    u.rate = 0.95;
    const mine = ++turn; // a replaced (cancelled) tip must not clear the new one, even with the same id
    const done = () => { if (turn === mine && state.speaking === id) { state.speaking = null; emit(); } };
    u.onend = done; u.onerror = done;
    u.onstart = () => { if (opts.once) markSpoken(id); };
    state.speaking = id; emit();
    synth.speak(u);
  } catch {
    state.speaking = null; emit();
  }
}

/** The tip playing right now, if any. */
export const speakingId = () => state.speaking;

export function stopVoice() {
  turn++;
  if (canSpeak()) { try { window.speechSynthesis.cancel(); } catch { /* ignore */ } }
  if (state.speaking) { state.speaking = null; emit(); }
}

export function setVoiceOn(on: boolean) {
  load();
  try { localStorage.setItem(KEY, on ? "on" : "off"); } catch { /* ignore */ }
  state.on = on;
  if (!on) stopVoice();
  emit();
}

const subscribe = (f: () => void) => { subs.add(f); return () => { subs.delete(f); }; };
const OFF: State = { on: true, speaking: null };
/** { on, speaking } — re-renders when the voice starts, stops or is switched. */
export function useVoice(): State {
  return useSyncExternalStore(subscribe, () => { load(); return state; }, () => OFF);
}
