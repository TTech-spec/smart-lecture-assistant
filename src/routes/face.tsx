import { createFileRoute, Link } from "@tanstack/react-router";
import { useCallback, useEffect, useMemo, useState } from "react";
import { ArrowLeft, CheckCircle2, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { FaceScan, type FaceScanResult } from "@/components/FaceScan";
import { ProfilePhotoFlow, usePhotoRequired } from "@/components/ProfilePhoto";
import { clearFaceMisses, FACE_HELP_AFTER, FaceHelpAsk, noteFaceMiss } from "@/components/FaceHelpAsk";
import { enrollServerFace } from "@/lib/face-server";
import { addMyFace, fetchStudentProfile, getDeviceId, type StudentProfile } from "@/lib/attendance-store";
import { preloadFaceModels } from "@/lib/face";
import { confirmMyFace, getMyFaceStatus } from "@/lib/profile-server";

export const Route = createFileRoute("/face")({
  validateSearch: (s: Record<string, unknown>) => ({ id: typeof s.id === "string" ? s.id : "" }),
  head: () => ({ meta: [{ title: "Add your face — Attendly" }] }),
  component: AddFacePage,
});

const REDO_ERROR: Record<string, string> = {
  not_found: "We can't find that number on your lecturer's list.",
  no_face: "There's no face on file to compare with. Go back and try again.",
  no_match: "Your face didn't match the picture on file. Scan again in good light, facing the camera, with nothing covering your face.",
  not_configured: "We couldn't check your face just now. Try again later.",
  error: "We couldn't check your face. Try again.",
};

/**
 * For students the lecturer already uploaded: no registration form, just
 * their number and a face scan, saved onto their existing record.
 */
function AddFacePage() {
  const { id: initial } = Route.useSearch();
  const deviceId = useMemo(() => getDeviceId(), []);
  const [id, setId] = useState(initial);
  const [student, setStudent] = useState<StudentProfile | null>(null);
  const [step, setStep] = useState<"number" | "scan" | "saving" | "photo" | "done">("number");
  const photoRequired = usePhotoRequired();
  const [photoAdded, setPhotoAdded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [finding, setFinding] = useState(false);
  // Start loading the face reader as soon as the page opens, while they type their number
  useEffect(() => { preloadFaceModels({ strong: true }); }, []);
  // There's a face on file that isn't confirmed yet: the live scan is compared with it
  const [redo, setRedo] = useState(false);
  const [misses, setMisses] = useState(0);
  const [lastScan, setLastScan] = useState<FaceScanResult | null>(null); // the latest failed scan: what the lecturer is sent

  async function find(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    if (id.trim().length < 5) return setError("Enter your matric number or UTME reg number.");
    setFinding(true);
    const p = await fetchStudentProfile(id).catch(() => null);
    setFinding(false);
    if (!p) return setError("We can't find that number on your lecturer's list. Check it, or register instead.");
    let again = false;
    if (p.hasFace) {
      const st = await getMyFaceStatus({ data: { id: p.matricNumber } }).catch(() => null);
      again = !!st?.ok && st.face === "confirm";
      if (!again) return setError("Your face is already on file, so you're all set. Just check in.");
    }
    setRedo(again);
    preloadFaceModels({ strong: true });
    setStudent(p);
  }

  const onFace = useCallback(async (r: FaceScanResult) => {
    if (!student) return;
    setStep("saving");
    try {
      if (redo) {
        const res = await confirmMyFace({ data: { id: student.matricNumber, device: deviceId, descriptor: r.descriptor, photo: r.photo, serverPhoto: r.serverPhoto } });
        if (!res.ok) {
          const n = res.reason === "no_match" ? noteFaceMiss(student.matricNumber) : misses;
          setMisses(n);
          if (res.reason === "no_match") setLastScan(r);
          throw new Error(REDO_ERROR[res.reason] + (res.reason === "no_match" && n >= FACE_HELP_AFTER ? " You can ask your lecturer to check it below." : ""));
        }
        clearFaceMisses(student.matricNumber);
      } else {
        await addMyFace(student.matricNumber, deviceId, r.descriptor, r.photo, r.serverPhoto);
      }
      // Face server's reading of the same scan, in the background
      if (r.serverPhoto) void enrollServerFace({ data: { id: student.matricNumber, device: deviceId, image: r.serverPhoto } }).catch(() => null);
      // Then the profile picture (photo + its own live scan)
      setStep("photo");
    } catch (e) {
      setError(e instanceof Error ? e.message : "We couldn't save your face. Try again.");
      setStep("number");
    }
  }, [student, deviceId, redo, misses]);

  return (
    <div className="min-h-[100svh] bg-background">
      <main className="mx-auto flex min-h-[100svh] w-full max-w-md flex-col px-5 pb-8 pt-5">
        <Link to="/" className="inline-flex w-fit items-center gap-1.5 text-sm text-muted-foreground"><ArrowLeft className="h-4 w-4" /> Home</Link>

        {step === "photo" && student ? (
          <div className="mt-6 flex flex-grow flex-col">
            <p className="mb-3 inline-flex w-fit items-center gap-1.5 rounded-full bg-primary/10 px-3 py-1 text-xs font-semibold text-primary"><CheckCircle2 className="h-3.5 w-3.5" /> Face {redo ? "confirmed" : "added"}. One more step</p>
            <ProfilePhotoFlow id={student.matricNumber} deviceId={deviceId} required={photoRequired}
              onFinished={(o) => { setPhotoAdded(o.kind === "added"); setStep("done"); }} />
          </div>
        ) : step === "done" ? (
          <div className="mt-16 flex flex-col items-center text-center">
            <span className="flex h-20 w-20 items-center justify-center rounded-full bg-primary text-primary-foreground"><CheckCircle2 className="h-10 w-10" /></span>
            <h1 className="mt-5 text-[28px] font-bold leading-8">{redo ? "Face confirmed" : "Face added"}{student ? `, ${student.fullName.split(" ")[0]}` : ""}</h1>
            <p className="mt-2 text-base text-muted-foreground">Your check-ins will now be matched to your face.{photoAdded ? " Your profile picture is saved." : ""}</p>
            {!photoAdded && student && (
              <Link to="/profile-photo" search={{ id: student.matricNumber }} className="mt-4 w-full rounded-2xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm font-medium text-amber-900 dark:border-amber-900 dark:bg-amber-950/30 dark:text-amber-100">
                Add your profile picture →
              </Link>
            )}
            <Button asChild className="mt-8 h-[52px] w-full rounded-full text-base"><Link to="/">Done</Link></Button>
          </div>
        ) : student && step !== "number" ? (
          <div className="mt-6">
            <h1 className="text-[26px] font-bold leading-8">Scan your face</h1>
            <p className="mt-1 text-sm text-muted-foreground">Hold still, then turn your head a little.</p>
            <div className="mt-4">
              {step === "saving" ? <div className="flex items-center justify-center gap-2 py-16 text-sm text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" /> Saving…</div> : <FaceScan onDone={onFace} />}
            </div>
          </div>
        ) : student ? (
          <div className="mt-8">
            <h1 className="text-[26px] font-bold leading-8">Is this you?</h1>
            <div className="mt-4 rounded-2xl border border-primary/30 bg-primary/5 p-4">
              <p className="text-lg font-semibold">{student.fullName}</p>
              <p className="text-sm text-muted-foreground">{student.department || "—"}{student.level ? ` · ${student.level} Level` : ""}</p>
              <p className="mt-1 font-mono text-xs text-muted-foreground">{student.matricNumber}</p>
            </div>
            <p className="mt-4 text-sm text-muted-foreground">{redo
              ? "We need to confirm it's really you. Scan your face and we'll compare it with the picture on file."
              : "Your details are already on your lecturer's list. You only need to add your face, on the phone you'll check in with."}</p>
            {error && <p className="mt-3 text-sm font-medium text-red-700 dark:text-red-400">{error}</p>}
            {misses >= FACE_HELP_AFTER && lastScan && <FaceHelpAsk id={student.matricNumber} deviceId={deviceId} scan={lastScan} className="mt-4" />}
            <Button className="mt-6 h-[52px] w-full rounded-full text-base" onClick={() => { setError(null); setStep("scan"); }}>{misses > 0 ? "Scan again" : "Yes, scan my face"}</Button>
            <Button variant="ghost" className="mt-2 h-12 w-full rounded-full" onClick={() => { setStudent(null); setError(null); }}>That's not me</Button>
          </div>
        ) : (
          <form onSubmit={find} className="mt-8">
            <h1 className="text-[26px] font-bold leading-8">Add your face</h1>
            <p className="mt-1 text-sm text-muted-foreground">Already on your lecturer's list? No need to register. Just add your face.</p>
            <label htmlFor="face-id" className="mt-6 block text-sm font-medium">Matric number or UTME reg number</label>
            <Input id="face-id" value={id} onChange={(e) => { setId(e.target.value); setError(null); }} autoCapitalize="characters" className="mt-1 h-12 text-base" />
            {error && <p className="mt-3 text-sm font-medium text-red-700 dark:text-red-400">{error}</p>}
            <Button type="submit" className="mt-6 h-[52px] w-full rounded-full text-base" disabled={finding}>{finding ? <Loader2 className="h-4 w-4 animate-spin" /> : "Continue"}</Button>
            <p className="mt-6 text-center text-sm text-muted-foreground">Not on the list? <Link to="/register" className="font-medium text-primary">Register instead</Link></p>
          </form>
        )}
      </main>
    </div>
  );
}
