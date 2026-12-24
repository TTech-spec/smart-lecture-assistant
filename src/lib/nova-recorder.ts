/**
 * Records the lecturer until they stop talking (or tap again), then returns a 16 kHz mono WAV as base64.
 * Used when the browser's own voice typing won't run (iPhone with Dictation off, some Android browsers).
 */
export type Recording = { stop: () => void; done: Promise<string | null> };

export function canRecord(): boolean {
  return typeof window !== "undefined" && !!navigator.mediaDevices?.getUserMedia && typeof MediaRecorder !== "undefined";
}

export async function startRecording(onSpeech?: () => void): Promise<Recording> {
  const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
  const rec = new MediaRecorder(stream);
  const chunks: Blob[] = [];
  rec.ondataavailable = (e) => { if (e.data.size) chunks.push(e.data); };

  // Stop on its own after ~1.4 s of quiet once speech was heard, or after 15 s
  const AC = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
  const ctx = new AC();
  const src = ctx.createMediaStreamSource(stream);
  const an = ctx.createAnalyser();
  an.fftSize = 1024;
  src.connect(an);
  const buf = new Float32Array(an.fftSize);
  let heard = false, quietSince = 0, raf = 0;
  const started = performance.now();
  const stop = () => { if (rec.state !== "inactive") rec.stop(); };
  const tick = () => {
    an.getFloatTimeDomainData(buf);
    let sum = 0; for (const v of buf) sum += v * v;
    const loud = Math.sqrt(sum / buf.length) > 0.02;
    const now = performance.now();
    if (loud) { if (!heard) onSpeech?.(); heard = true; quietSince = 0; }
    else if (heard && !quietSince) quietSince = now;
    if ((heard && quietSince && now - quietSince > 1400) || now - started > 15000 || (!heard && now - started > 7000)) { stop(); return; }
    raf = requestAnimationFrame(tick);
  };
  raf = requestAnimationFrame(tick);

  const done = new Promise<string | null>((resolve) => {
    rec.onstop = async () => {
      cancelAnimationFrame(raf);
      stream.getTracks().forEach((t) => t.stop());
      try {
        if (!heard || !chunks.length) { resolve(null); return; }
        const blob = new Blob(chunks, { type: rec.mimeType || "audio/mp4" });
        const audio = await ctx.decodeAudioData(await blob.arrayBuffer());
        resolve(toWavBase64(audio));
      } catch { resolve(null); }
      finally { void ctx.close().catch(() => {}); }
    };
  });
  rec.start();
  return { stop, done };
}

function toWavBase64(audio: AudioBuffer): string {
  const rate = 16000;
  const ch = audio.getChannelData(0);
  const ratio = audio.sampleRate / rate;
  const n = Math.floor(ch.length / ratio);
  const out = new DataView(new ArrayBuffer(44 + n * 2));
  const w = (o: number, s: string) => { for (let i = 0; i < s.length; i++) out.setUint8(o + i, s.charCodeAt(i)); };
  w(0, "RIFF"); out.setUint32(4, 36 + n * 2, true); w(8, "WAVE"); w(12, "fmt ");
  out.setUint32(16, 16, true); out.setUint16(20, 1, true); out.setUint16(22, 1, true);
  out.setUint32(24, rate, true); out.setUint32(28, rate * 2, true); out.setUint16(32, 2, true); out.setUint16(34, 16, true);
  w(36, "data"); out.setUint32(40, n * 2, true);
  for (let i = 0; i < n; i++) {
    const s = Math.max(-1, Math.min(1, ch[Math.floor(i * ratio)] ?? 0));
    out.setInt16(44 + i * 2, s < 0 ? s * 0x8000 : s * 0x7fff, true);
  }
  const bytes = new Uint8Array(out.buffer);
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}
