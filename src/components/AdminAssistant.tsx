import { useLocation, useNavigate } from "@tanstack/react-router";
import { useEffect } from "react";
import { useLecturerProfile } from "@/lib/lecturer-profile";

/**
 * Floating Nova orb on admin pages. No chat drawer: tapping it (or any "ask" from a page)
 * opens the full-screen Nova page, passing the question along when there is one.
 */
export function AdminAssistant() {
  // Summary shows Nova's notes in a card, and the Nova page is Nova itself: no floating orb there
  const here = useLocation().pathname.replace(/\/$/, "");
  const hidden = here === "/admin" || here === "/admin/nova";
  const navigate = useNavigate();
  const aiName = useLecturerProfile().ai;

  // A question sent from a page (Home's Nova bar and its suggestions)
  useEffect(() => {
    const on = (e: Event) => {
      const q = String((e as CustomEvent).detail ?? "").trim().slice(0, 200);
      navigate({ to: "/admin/nova", search: q ? { q } : {} });
    };
    window.addEventListener("att:ask", on);
    return () => window.removeEventListener("att:ask", on);
  }, [navigate]);

  if (hidden) return null;
  return (
    <button type="button" onClick={() => navigate({ to: "/admin/nova", search: {} })} aria-label={`Open ${aiName}, the AI assistant`}
      title={`Ask ${aiName}`}
      className="fixed bottom-6 right-6 z-40 hidden h-14 w-14 overflow-hidden rounded-full shadow-[0_0_24px_rgba(110,231,120,.45),0_10px_24px_rgba(0,0,0,.25)] transition-transform hover:scale-[1.06] active:scale-95 lg:block"
      style={{ marginBottom: "env(safe-area-inset-bottom, 0px)" }}>
      <img src="/nova-orb-green.webp" alt="" width={56} height={56} className="nova-orb h-full w-full" />
    </button>
  );
}
