import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useMemo, useState } from "react";
import { ArrowLeft, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ProfilePhotoFlow, usePhotoRequired } from "@/components/ProfilePhoto";
import { fetchStudentProfile, getDeviceId, getRegisteredMatric, type StudentProfile } from "@/lib/attendance-store";
import { preloadFaceModels } from "@/lib/face";
import { myProfilePhoto } from "@/lib/profile-photo-server";

export const Route = createFileRoute("/profile-photo")({
  validateSearch: (s: Record<string, unknown>) => ({ id: typeof s.id === "string" ? s.id : "" }),
  head: () => ({ meta: [{ title: "Profile picture — Attendly" }] }),
  component: ProfilePhotoPage,
});

const FIND_ERROR = {
  not_found: "We can't find that number. Check it, or register first.",
  error: "We couldn't check just now. Check your internet and try again.",
};

/** Students already registered add (or change) their profile picture here. */
function ProfilePhotoPage() {
  const { id: fromLink } = Route.useSearch();
  const deviceId = useMemo(() => getDeviceId(), []);
  const required = usePhotoRequired();
  const [id, setId] = useState(fromLink || getRegisteredMatric() || "");
  const [student, setStudent] = useState<StudentProfile | null>(null);
  const [current, setCurrent] = useState<string | null>(null);
  /** The lecturer asked for a new picture */
  const [reverify, setReverify] = useState(false);
  const [step, setStep] = useState<"number" | "current" | "flow">("number");
  const navigate = useNavigate();
  const [error, setError] = useState<string | null>(null);
  const [finding, setFinding] = useState(false);

  async function find(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    const n = id.trim().toUpperCase();
    if (n.length < 5) return setError("Enter your matric number or UTME reg number.");
    setFinding(true);
    try {
      const [mine, p] = await Promise.all([
        myProfilePhoto({ data: { id: n, device: deviceId } }),
        fetchStudentProfile(n).catch(() => null),
      ]);
      if (!mine.ok) return setError(FIND_ERROR[mine.reason]);
      setStudent(p);
      preloadFaceModels({ strong: true });
      if (mine.needsFace) { window.location.href = `/face?id=${encodeURIComponent(n)}`; return; } // no face on file yet: that page adds the face, then the photo
      setReverify(mine.reverify);
      if (mine.has) { setCurrent(mine.url); setStep("current"); }
      else setStep("flow");
    } catch {
      setError(FIND_ERROR.error);
    } finally {
      setFinding(false);
    }
  }

  const first = student?.fullName.split(" ")[0];
  return (
    <div className="min-h-[100svh] bg-background">
      <main className="mx-auto flex min-h-[100svh] w-full max-w-md flex-col px-5 pb-8 pt-5">
        <Link to="/" className="inline-flex w-fit items-center gap-1.5 text-sm text-muted-foreground"><ArrowLeft className="h-4 w-4" /> Home</Link>
        <div className="mt-6 flex flex-grow flex-col">
          {step === "number" && (
            <form onSubmit={find} className="flex flex-grow flex-col">
              <h1 className="font-display text-[28px] font-bold leading-8 tracking-tight">Your profile picture</h1>
              <p className="mt-2 text-base leading-6 text-muted-foreground">Take a photo of yourself. A quick live face scan then proves it's you.</p>
              <label htmlFor="pp-id" className="mt-6 block text-sm font-medium">Matric number or UTME reg number</label>
              <Input id="pp-id" value={id} onChange={(e) => { setId(e.target.value.toUpperCase()); setError(null); }} autoCapitalize="characters" autoComplete="off" className="mt-1 h-12 rounded-xl font-mono text-base" />
              {error && <p role="alert" className="mt-3 text-sm font-medium text-red-700 dark:text-red-400">{error}</p>}
              <div className="flex-grow" />
              <Button type="submit" className="mt-8 h-[52px] w-full rounded-full bg-foreground text-base font-semibold text-background hover:bg-foreground/85" disabled={finding}>
                {finding ? <Loader2 className="h-4 w-4 animate-spin" /> : "Continue"}
              </Button>
            </form>
          )}

          {step === "current" && (
            <div className="flex flex-grow flex-col">
              <h1 className="font-display text-[28px] font-bold leading-8 tracking-tight">{reverify ? "Re-verify your profile picture" : `${first ? `${first}, you` : "You"} already have a profile picture`}</h1>
              {!current && <div className="mx-auto mt-8 flex h-40 w-40 items-center justify-center rounded-full bg-secondary text-center text-sm text-muted-foreground">Picture saved</div>}
              {current && <img src={current} alt="Your profile picture" className="mx-auto mt-8 h-40 w-40 rounded-full object-cover ring-4 ring-primary/30" />}
              <p className={`mt-6 text-center text-sm ${reverify ? "font-medium text-amber-800 dark:text-amber-300" : "text-muted-foreground"}`}>{reverify ? "This picture isn't clear enough. Add a new one: only you, face straight, looking at the camera, in good light." : "You can change it. The new photo goes through the same live-scan check."}</p>
              <div className="flex-grow" />
              <Button className="mt-8 h-[52px] w-full rounded-full bg-foreground text-base font-semibold text-background hover:bg-foreground/85" onClick={() => setStep("flow")}>{reverify ? "Take a new photo" : "Change my photo"}</Button>
              {!reverify && <Button asChild variant="ghost" className="mt-2 h-12 w-full rounded-full text-base"><Link to="/">Keep this one</Link></Button>}
            </div>
          )}

          {step === "flow" && (
            <ProfilePhotoFlow id={student?.matricNumber || id.trim().toUpperCase()} deviceId={deviceId} required={required} doneText="Done" reverify={reverify}
              onFinished={() => navigate({ to: "/" })} />
          )}

        </div>
      </main>
    </div>
  );
}
