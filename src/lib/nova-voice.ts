/**
 * Speaks Nova's replies with the Fish Audio voice (src/lib/voice-server.ts).
 * Falls back to the device's own voice when Fish Audio isn't set up or fails.
 */
import { supabase } from "@/lib/supabase";
import { novaSpeech } from "@/lib/voice-server";

let current: HTMLAudioElement | null = null;
// One audio player, unlocked by a tap. Phones (iPhone especially) refuse to play sound that starts
// after a network wait unless the same player was started during a tap first.
let player: HTMLAudioElement | null = null;
const SILENT = "data:audio/wav;base64,UklGRiQAAABXQVZFZm10IBAAAAABAAEAQB8AAIA+AAACABAAZGF0YQAAAAA=";

/** Call inside a tap (orb, send, a suggestion) so Nova's reply can be heard on phones. */
export function unlockNovaAudio() {
  if (typeof window === "undefined") return;
  try {
    if (!player) player = new Audio();
    if (current !== player) {
      player.onplay = player.onended = player.onerror = null;
      player.src = SILENT;
      void player.play().catch(() => {});
    }
  } catch { /* no audio on this device */ }
  try {
    if (window.speechSynthesis && !window.speechSynthesis.speaking) {
      const u = new SpeechSynthesisUtterance(" ");
      u.volume = 0;
      window.speechSynthesis.speak(u);
    }
  } catch { /* no device voice */ }
}

const VOICE_KEY = "att.nova.voice";
/** Whether Nova reads its answers aloud (on unless the lecturer turned it off). */
export function novaVoiceOn() {
  try { return localStorage.getItem(VOICE_KEY) !== "0"; } catch { return true; }
}
export function setNovaVoiceOn(on: boolean) {
  try { localStorage.setItem(VOICE_KEY, on ? "1" : "0"); } catch { /* private mode */ }
  if (!on) stopNova();
}
let fishOff = false; // set once the server says no key is saved, so we stop asking

type Hooks = { onStart?: () => void; onEnd?: () => void };

/** Plain text for speaking: no markdown marks, at most ~1,000 characters. */
function clean(text: string) {
  const t = text.replace(/[*_#`>]/g, "").replace(/\[(.*?)\]\(.*?\)/g, "$1").replace(/\s+/g, " ").trim();
  return t.length > 1000 ? t.slice(0, 1000).replace(/\s\S*$/, "") + "…" : t;
}

/** Tells the Nova screen when the voice starts and stops, so its light ring can follow. */
function tell(on: boolean) {
  if (typeof window !== "undefined") window.dispatchEvent(new CustomEvent("nova:speaking", { detail: on }));
}

export function stopNova() {
  tell(false);
  current?.pause();
  current = null;
  if (typeof window !== "undefined") window.speechSynthesis?.cancel();
}

function deviceVoice(text: string, h: Hooks) {
  if (typeof window === "undefined" || !window.speechSynthesis) { h.onEnd?.(); return; }
  const u = new SpeechSynthesisUtterance(text);
  u.lang = "en-GB";
  u.onstart = () => h.onStart?.();
  u.onend = () => h.onEnd?.();
  u.onerror = () => h.onEnd?.();
  window.speechSynthesis.speak(u);
}

export async function speakNova(text: string, given: Hooks = {}) {
  stopNova();
  const h: Hooks = { onStart: () => { tell(true); given.onStart?.(); }, onEnd: () => { tell(false); given.onEnd?.(); } };
  const t = clean(text);
  if (!t) { h.onEnd?.(); return; }
  if (!fishOff && supabase) {
    const { data } = await supabase.auth.getSession();
    const token = data.session?.access_token;
    if (token) {
      const r = await novaSpeech({ data: { accessToken: token, text: t } }).catch(() => null);
      if (r && !r.ok && r.reason === "not_set") fishOff = true;
      if (r?.ok) {
        const a = player ?? new Audio();
        a.src = `data:audio/mpeg;base64,${r.audio}`;
        current = a;
        a.onplay = () => h.onStart?.();
        a.onended = () => { if (current === a) current = null; h.onEnd?.(); };
        a.onerror = () => { if (current === a) current = null; deviceVoice(t, h); };
        try { await a.play(); return; } catch { current = null; }
      }
    }
  }
  deviceVoice(t, h);
}
