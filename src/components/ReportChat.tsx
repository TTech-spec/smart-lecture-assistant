import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Loader2, Paperclip, SendHorizontal, X } from "lucide-react";
import { toast } from "sonner";
import { MAX_IMAGES } from "@/lib/reports-server";
import { chatTime, shrinkPicture } from "@/lib/chat-images";

/** Chat pieces shared by the student's Report a problem page and the lecturer's Reports page. */

export function ChatBubble({ mine, who, text, images, at, receipt }: { mine: boolean; who?: string; text?: string; images?: string[]; at?: string; /** Lecturer side: has the student opened the chat since this message? */ receipt?: "sent" | "seen" }) {
  const pics = (images ?? []).filter(Boolean);
  return (
    <div className={`flex max-w-[85%] flex-col ${mine ? "items-end self-end" : "items-start self-start"}`}>
      {who && <span className="mb-0.5 px-1 text-[11px] font-semibold text-muted-foreground">{who}</span>}
      <div className={`overflow-hidden rounded-2xl shadow-sm ${mine ? "rounded-br-md bg-primary text-primary-foreground" : "rounded-bl-md bg-card"}`}>
        {pics.length > 0 && (
          <div className={`grid gap-0.5 ${pics.length > 1 ? "grid-cols-2" : ""}`}>
            {pics.map((src, i) => (
              <a key={i} href={src} target="_blank" rel="noreferrer" className={pics.length === 3 && i === 0 ? "col-span-2" : ""}>
                <img src={src} alt={`Picture ${i + 1}`} className="max-h-64 w-full bg-black/5 object-cover" />
              </a>
            ))}
          </div>
        )}
        {text && <p className="whitespace-pre-wrap break-words px-3.5 py-2 text-[15px] leading-[1.4]">{text}</p>}
      </div>
      {(at || receipt) && (
        <span className="mt-0.5 px-1 text-[10px] text-muted-foreground">
          {at ? chatTime(at) : ""}
          {receipt && <span data-testid="receipt" className={receipt === "seen" ? "font-semibold text-primary" : ""}>{at ? " · " : ""}{receipt === "seen" ? "Seen" : "Sent"}</span>}
        </span>
      )}
    </div>
  );
}

export function SystemNote({ text, at }: { text: string; at?: string }) {
  return <p className="mx-auto max-w-[85%] text-center text-[11px] text-muted-foreground">{text}{at ? ` · ${chatTime(at)}` : ""}</p>;
}

export type ComposerMode =
  | { kind: "none" }
  | { kind: "text"; placeholder: string; attach?: boolean; minText?: number; upper?: boolean; tel?: boolean; onSend: (text: string, images: string[]) => void | boolean | Promise<void | boolean>; skip?: () => void };

/** Bottom bar: text box, 📎 pictures (with previews), send. Also used on the lecturer's page. */
export function Composer({ mode, keepOpen }: { mode: Extract<ComposerMode, { kind: "text" }>; keepOpen?: boolean }) {
  const [text, setText] = useState("");
  const [images, setImages] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [sending, setSending] = useState(false);
  const file = useRef<HTMLInputElement>(null);
  const box = useRef<HTMLTextAreaElement>(null);

  useEffect(() => { box.current?.focus({ preventScroll: true }); }, []);
  useLayoutEffect(() => {
    const el = box.current; if (!el) return;
    el.style.height = "auto"; el.style.height = `${Math.min(140, el.scrollHeight)}px`;
  }, [text]);

  async function pick(files: FileList | null) {
    if (!files?.length) return;
    const room = MAX_IMAGES - images.length;
    if (room <= 0) { toast.error(`Up to ${MAX_IMAGES} pictures per message.`); return; }
    setBusy(true);
    const out: string[] = [];
    for (const f of Array.from(files).slice(0, room)) {
      try { out.push(await shrinkPicture(f)); } catch { toast.error(`${f.name} couldn't be added. Pick a picture.`); }
    }
    setImages((x) => [...x, ...out]);
    setBusy(false);
    if (file.current) file.current.value = "";
  }

  async function send() {
    const t = text.trim();
    if (!t && !images.length) return;
    if (mode.minText && t.length < mode.minText) { toast.error(`Tell your lecturer a little more (at least ${mode.minText} characters).`); box.current?.focus(); return; }
    setSending(true);
    try {
      // A send that failed keeps what was typed, so it can be sent again
      const sent = await mode.onSend(t, images);
      if (keepOpen && sent !== false) { setText(""); setImages([]); }
    } finally { setSending(false); }
  }

  const canSend = (text.trim().length > 0 || images.length > 0) && !busy && !sending;
  return (
    <div className="border-t bg-background px-3 pb-[max(10px,env(safe-area-inset-bottom))] pt-2">
      {images.length > 0 && (
        <div className="mb-2 flex gap-2 overflow-x-auto">
          {images.map((src, i) => (
            <div key={i} className="relative h-16 w-16 shrink-0 overflow-hidden rounded-xl border">
              <img src={src} alt={`Attachment ${i + 1}`} className="h-full w-full object-cover" />
              <button type="button" onClick={() => setImages((x) => x.filter((_, j) => j !== i))} aria-label="Remove picture"
                className="absolute right-0.5 top-0.5 flex h-6 w-6 items-center justify-center rounded-full bg-black/60 text-white"><X className="h-3.5 w-3.5" /></button>
            </div>
          ))}
        </div>
      )}
      <div className="flex items-end gap-2">
        {mode.attach && (
          <>
            <input ref={file} type="file" accept="image/*" multiple className="hidden" onChange={(e) => pick(e.target.files)} />
            <button type="button" onClick={() => file.current?.click()} disabled={busy || images.length >= MAX_IMAGES} aria-label="Attach pictures"
              className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-muted-foreground hover:bg-secondary disabled:opacity-50">
              {busy ? <Loader2 className="h-5 w-5 animate-spin" /> : <Paperclip className="h-5 w-5" />}
            </button>
          </>
        )}
        <textarea ref={box} value={text} rows={1} maxLength={2000}
          onChange={(e) => setText(mode.upper ? e.target.value.toUpperCase() : e.target.value)}
          onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey && !mode.tel && window.matchMedia("(pointer: fine)").matches) { e.preventDefault(); send(); } }}
          inputMode={mode.tel ? "tel" : undefined} placeholder={mode.placeholder} aria-label={mode.placeholder}
          className="max-h-[140px] min-h-[44px] flex-1 resize-none rounded-3xl border bg-card px-4 py-2.5 text-base outline-none focus:border-primary" />
        {mode.skip && !text.trim() ? (
          <button type="button" onClick={mode.skip} className="h-11 shrink-0 rounded-full border bg-card px-4 text-sm font-semibold">Skip</button>
        ) : (
          <button type="button" onClick={send} disabled={!canSend} aria-label="Send"
            className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-primary text-primary-foreground disabled:opacity-40">
            {sending ? <Loader2 className="h-5 w-5 animate-spin" /> : <SendHorizontal className="h-5 w-5" />}
          </button>
        )}
      </div>
    </div>
  );
}
