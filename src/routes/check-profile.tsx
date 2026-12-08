import { useEffect, useState } from "react";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { ArrowLeft } from "lucide-react";
import { ProfileCheck } from "@/components/ProfileCheck";

/**
 * A direct link to "Check my profile", for sharing with students
 * (the same sheet the home page button opens).
 */
export const Route = createFileRoute("/check-profile")({
  head: () => ({ meta: [{ title: "Check my profile — Attendly" }] }),
  component: CheckProfilePage,
});

function CheckProfilePage() {
  const navigate = useNavigate();
  // The sheet draws itself onto the page body, which only exists in the browser
  const [ready, setReady] = useState(false);
  // A reminder notice opens this page with the student's number, so their profile shows straight away
  const [startId, setStartId] = useState<string | undefined>();
  useEffect(() => {
    const id = (new URLSearchParams(window.location.search).get("id") ?? "").trim().slice(0, 40);
    if (id.length >= 5) setStartId(id);
    setReady(true);
  }, []);
  return (
    <main className="flex min-h-[100svh] flex-col bg-background px-5 py-6">
      <Link to="/" className="inline-flex items-center gap-1.5 text-sm font-medium text-muted-foreground"><ArrowLeft className="h-4 w-4" /> Home</Link>
      <h1 className="mt-6 font-display text-[28px] font-bold leading-8 tracking-tight">Check my profile</h1>
      <p className="mt-2 text-sm text-muted-foreground">See if you're on your lecturer's list, and finish what's missing.</p>
      {ready && <ProfileCheck startId={startId} onClose={() => navigate({ to: "/" })} />}
    </main>
  );
}
