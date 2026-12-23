import { useSyncExternalStore } from "react";

/** Light or dark for the lecturer dashboard, shared by the menu and any page. */
const KEY = "att.admin.dark";
const EVENT = "att:dark";

function read(): boolean {
  if (typeof window === "undefined") return false;
  try {
    return localStorage.getItem(KEY) === "1";
  } catch {
    return false;
  }
}

export function setAdminDark(dark: boolean) {
  try {
    localStorage.setItem(KEY, dark ? "1" : "0");
  } catch {
    /* private mode: still switch for this visit */
  }
  window.dispatchEvent(new CustomEvent(EVENT, { detail: dark }));
}

let memo: boolean | null = null;
function subscribe(cb: () => void) {
  const on = (e: Event) => {
    memo = Boolean((e as CustomEvent).detail);
    cb();
  };
  window.addEventListener(EVENT, on);
  return () => window.removeEventListener(EVENT, on);
}

export function useAdminDark(): [boolean, () => void] {
  const dark = useSyncExternalStore(subscribe, () => (memo ??= read()), () => false);
  return [dark, () => setAdminDark(!dark)];
}

/** Opens Nova (the AI assistant) and asks a question. */
export function askNova(question: string) {
  window.dispatchEvent(new CustomEvent("att:ask", { detail: question }));
}
