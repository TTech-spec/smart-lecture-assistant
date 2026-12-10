import { useEffect, useState } from "react";
import { Play, RotateCcw, Square, Volume2, VolumeX, X } from "lucide-react";
import { canSpeak, setVoiceOn, speak, speakingId, spokenBefore, stopVoice, useVoice } from "@/lib/voice";

/** "Voice on / Voice off" switch, top corner of each Register step. Remembered on this phone. */
export function VoiceToggle({ dark }: { dark?: boolean }) {
  const { on } = useVoice();
  const [ok, setOk] = useState(false);
  useEffect(() => setOk(canSpeak()), []);
  if (!ok) return null;
  return (
    <button type="button" onClick={() => setVoiceOn(!on)} aria-pressed={on} data-testid="voice-toggle"
      className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-[13px] font-semibold ${dark ? "border-white/15 bg-white/5 text-gray-300" : "border-border bg-card text-muted-foreground"}`}>
      {on ? <><Volume2 className="h-4 w-4 text-primary" /> Voice on</> : <><VolumeX className="h-4 w-4" /> Voice off</>}
    </button>
  );
}

function Wave({ live }: { live: boolean }) {
  const h = [10, 18, 26, 14, 22, 28, 12, 20, 25, 9, 17, 24, 13, 20, 11, 24, 16, 8, 21, 26, 12, 18];
  return (
    <div className="my-3 flex h-7 items-center gap-[3px]" aria-hidden>
      {h.map((x, i) => (
        <i key={i} className={`w-1 rounded-full ${live ? "animate-pulse bg-primary" : "bg-white/20"}`} style={{ height: x, animationDelay: `${(i % 6) * 120}ms` }} />
      ))}
    </div>
  );
}

const INTRO = "Welcome to Attendly. Please type your details carefully. Check your matric number or JAMB number digit by digit before you continue. One wrong or missing number means your attendance will not count. Use your real full name, as it is on your school records.";

/**
 * Register, first screen: "Listen before you start". Plays once per phone, on
 * the student's first tap (phones don't allow sound before that).
 */
export function VoiceIntro() {
  const { on, speaking } = useVoice();
  const [shown, setShown] = useState(false);
  const [closed, setClosed] = useState(false);
  const live = speaking === "intro";

  useEffect(() => {
    if (!canSpeak()) return;
    setShown(true);
    if (spokenBefore("intro")) return;
    const go = () => { if (!spokenBefore("intro")) speak(INTRO, "intro", { once: true }); };
    const nav = navigator as Navigator & { userActivation?: { hasBeenActive: boolean } };
    if (nav.userActivation?.hasBeenActive) { go(); return; }
    document.addEventListener("pointerdown", go, { once: true, capture: true });
    return () => document.removeEventListener("pointerdown", go, { capture: true });
  }, []);
  // Leaving the page stops it
  useEffect(() => () => stopVoice(), []);

  if (!shown || closed) return null;
  return (
    <div className="mb-5 rounded-[22px] bg-[#111a2b] p-4 text-white" data-testid="voice-intro">
      <div className="flex items-center gap-3">
        <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-primary"><Volume2 className="h-5 w-5" /></span>
        <div className="min-w-0">
          <p className="text-[15px] font-semibold">Listen before you start</p>
          <p className="text-[12.5px] text-gray-400">{live ? "Playing…" : on ? "Tap Play to listen" : "Voice is off on this phone"}</p>
        </div>
        <button type="button" aria-label="Close" onClick={() => { if (live) stopVoice(); setClosed(true); }} className="ml-auto rounded-full p-1.5 text-gray-400 hover:bg-white/10"><X className="h-5 w-5" /></button>
      </div>
      <Wave live={live} />
      <p className="rounded-2xl bg-[#1c2740] px-3 py-2.5 text-sm leading-6 text-gray-200">
        "Please type your details carefully. <b className="rounded bg-primary/35 px-1 text-white">Check your matric number or JAMB number digit by digit</b> before you continue. One wrong or missing number means your attendance will not count. Use your real full name, as it is on your school records."
      </p>
      <div className="mt-3 flex gap-2">
        {live
          ? <button type="button" onClick={stopVoice} className="flex h-10 flex-1 items-center justify-center gap-1.5 rounded-full bg-white text-sm font-semibold text-[#111a2b]" data-testid="voice-stop"><Square className="h-3.5 w-3.5 fill-current" /> Stop voice</button>
          : <button type="button" onClick={() => speak(INTRO, "intro", { force: true })} className="flex h-10 flex-1 items-center justify-center gap-1.5 rounded-full bg-primary text-sm font-semibold" data-testid="voice-play"><Play className="h-3.5 w-3.5 fill-current" /> Play</button>}
        <button type="button" onClick={() => speak(INTRO, "intro", { force: true })} className="flex h-10 flex-1 items-center justify-center gap-1.5 rounded-full bg-[#25314a] text-sm font-semibold"><RotateCcw className="h-3.5 w-3.5" /> Replay</button>
      </div>
      {on && <button type="button" onClick={() => setVoiceOn(false)} className="mt-2.5 flex w-full items-center justify-center gap-1.5 text-[13px] text-gray-400 underline underline-offset-4"><VolumeX className="h-4 w-4" /> Turn the voice off on this phone</button>}
    </div>
  );
}

/**
 * A spoken tip: the words on screen, read aloud once when it appears (if the
 * voice is on), with Stop while it plays and Play to hear it again.
 */
export function VoiceTip({ id, text, auto = true, className = "" }: { id: string; text: string; auto?: boolean; className?: string }) {
  const { speaking } = useVoice();
  const [ok, setOk] = useState(false);
  const live = speaking === id;
  useEffect(() => setOk(canSpeak()), []);
  useEffect(() => {
    if (auto) speak(text, id);
    return () => { if (speakingId() === id) stopVoice(); };
  }, [id, text, auto]);
  return (
    <div className={`flex items-center gap-3 rounded-2xl bg-[#111a2b] px-3 py-2.5 text-[13.5px] leading-5 text-white ${className}`} data-testid="voice-tip" role="status">
      <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-primary"><Volume2 className="h-4 w-4" /></span>
      <p className="min-w-0 flex-1">"{text}"</p>
      {ok && (live
        ? <button type="button" onClick={stopVoice} className="flex h-9 shrink-0 items-center gap-1 rounded-full bg-white px-3 text-[13px] font-bold text-[#111a2b]" data-testid="voice-tip-stop"><Square className="h-3 w-3 fill-current" /> Stop</button>
        : <button type="button" onClick={() => speak(text, id, { force: true })} aria-label="Play" className="flex h-9 shrink-0 items-center gap-1 rounded-full bg-white/10 px-3 text-[13px] font-bold"><Play className="h-3 w-3 fill-current" /> Play</button>)}
    </div>
  );
}
