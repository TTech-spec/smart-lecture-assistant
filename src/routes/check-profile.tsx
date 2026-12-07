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
  return (
    <main className="flex min-h-[100svh] flex-col bg-background px-5 py-6">
      <Link to="/" className="inline-flex items-center gap-1.5 text-sm font-medium text-muted-foreground"><ArrowLeft className="h-4 w-4" /> Home</Link>
      <h1 className="mt-6 font-display text-[28px] font-bold leading-8 tracking-tight">Check my profile</h1>
      <p className="mt-2 text-sm text-muted-foreground">See if you're on your lecturer's list, and finish what's missing.</p>
      <ProfileCheck onClose={() => navigate({ to: "/" })} />
    </main>
  );
}
