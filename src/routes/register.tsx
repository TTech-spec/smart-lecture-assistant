import { confirmMyFace, fileMyJamb } from "@/lib/profile-server";
import { createFileRoute, Link } from "@tanstack/react-router";
import { studentError } from "@/lib/friendly-error";
import { useCallback, useEffect, useMemo, useState } from "react";
import { AlertTriangle, ArrowLeft, ArrowRight, Check, CheckCircle2, Loader2, MapPin, ShieldCheck, Volume2 } from "lucide-react";
import { toast } from "sonner";
import { motion, AnimatePresence } from "framer-motion";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { FaceScan, type FaceScanResult } from "@/components/FaceScan";
import { PhotoPicker, ProfilePhotoFlow, usePhotoRequired, type PhotoOutcome } from "@/components/ProfilePhoto";
import { enrollServerFace } from "@/lib/face-server";
import { matchProfilePhoto } from "@/lib/profile-photo-server";
import { REJECT, type PhotoReject } from "@/lib/profile-photo";
import { preloadFaceModels } from "@/lib/face";
import { APP_VERSION } from "@/lib/version";
import { ProfileCheck } from "@/components/ProfileCheck";
import { HelpHere } from "@/components/StudentHelp";
import { VoiceIntro, VoiceTip, VoiceToggle } from "@/components/Voice";
import { speak } from "@/lib/voice";
import {
  addMyFace, getDeviceId, fetchSettingsFromSupabase, getRegisteredMatric, loadSettings, lookupProfileLive, registerStudent, RegisterError, type Gender,
  looksLikeUtme,
} from "@/lib/attendance-store";

export const Route = createFileRoute("/register")({
  head: () => ({
    meta: [
      { title: "Register — Attendly" },
      { name: "description", content: "Create your student profile once; afterwards check-in takes seconds." },
    ],
  }),
  component: RegisterPage,
});

type Form = { fullName: string; matricNumber: string; department: string; level: string; phone: string; gender: Gender | "" };
const empty: Form = { fullName: "", matricNumber: "", department: "", level: "", phone: "", gender: "" };

function RegisterPage() {
  // 1 = form screens, 2 = face scan, "photo" = checking the profile picture, 3 = done
  const [step, setStep] = useState<1 | 2 | "photo" | 3>(1);
  // Step 1 is split into short screens: name → matric → course → contact → check your details → profile picture
  const [screen, setScreen] = useState<1 | 2 | 3 | 4 | 5 | 6>(1);
  const [numTouched, setNumTouched] = useState(false); // show the JAMB length check once they leave the box or tap Continue
  const [numOverride, setNumOverride] = useState(false); // "My number really is like this"
  const [reviewed, setReviewed] = useState(false); // ticked "I checked my number digit by digit"
  const [photoProblem, setPhotoProblem] = useState<string | null>(null);
  const [faceLine, setFaceLine] = useState(FACE_LINES.hold);
  const photoRequired = usePhotoRequired();
  const [photo, setPhoto] = useState<string | null>(null);
  const [scan, setScan] = useState<FaceScanResult | null>(null);
  const [registeredId, setRegisteredId] = useState("");
  const [photoDone, setPhotoDone] = useState<PhotoOutcome | null>(null);
  /** The photo didn't pass against the live scan: not registered until it does */
  const [photoFail, setPhotoFail] = useState<PhotoReject | null>(null);
  const [checkingMatric, setCheckingMatric] = useState(false);
  const [form, setForm] = useState<Form>(empty);
  const [saving, setSaving] = useState(false);
  const [savedName, setSavedName] = useState("");
  const [failure, setFailure] = useState<RegisterError | null>(null);
  const settings = useMemo(() => loadSettings(), []);
  const deviceId = useMemo(() => getDeviceId(), []);
  // Read from the phone after the first draw, so the server's page and the phone's page start the same
  const [already, setAlready] = useState<string | null>(null);
  useEffect(() => { setAlready(getRegisteredMatric()); }, []);
  const departments = settings.departments || [];

  // Registration can be switched off by the lecturer (Students page). Read live,
  // so a phone that opened the page earlier still sees the change.
  const [closed, setClosed] = useState(false);
  useEffect(() => {
    let alive = true;
    if (settings.registrationEnabled === false) setClosed(true); // last known setting on this phone
    const read = () => fetchSettingsFromSupabase().then((r) => { if (alive && r) setClosed(r.registrationEnabled === false); }, () => {});
    read();
    const again = () => { if (document.visibilityState === "visible") read(); };
    document.addEventListener("visibilitychange", again);
    return () => { alive = false; document.removeEventListener("visibilitychange", again); };
  }, []);

  // Download and warm up the face scanner while the student types their details
  useEffect(() => { if (!closed) preloadFaceModels({ strong: true }); }, [closed]);

  const update = <K extends keyof Form>(k: K, v: Form[K]) => setForm((f) => ({ ...f, [k]: v }));

  const [onFile, setOnFile] = useState<string | null>(null); // number that is already registered: show its profile

  async function next(e: React.FormEvent) {
    e.preventDefault();
    if (screen === 1) {
      if (form.fullName.trim().split(/\s+/).length < 2) return toast.error("Enter your first and last name.");
      return setScreen(2);
    }
    if (screen === 2) {
      const m = form.matricNumber.trim();
      if (m.length < 5) return toast.error("Enter your full matric number, e.g. CSC/2021/001, or your JAMB reg number if you don't have a matric number yet.");
      setNumTouched(true);
      if (jambProblem(m) && !numOverride) return; // the red box and the voice say what's wrong
      setCheckingMatric(true);
      let existing;
      try { existing = await lookupProfileLive(m); }
      catch {
        // Don't guess: a failed check isn't "not on the list"
        setCheckingMatric(false);
        return toast.error("We couldn't check your number just now. Check your internet and try again.");
      }
      setCheckingMatric(false);
      // Already on file: open their profile right here instead of sending them away to find it
      if (existing) return setOnFile(m);
      return setScreen(3);
    }
    if (screen === 3) {
      if (form.department.trim().length < 2) return toast.error("Type your department.");
      if (!form.level) return toast.error("Choose your level.");
      return setScreen(4);
    }
    if (!/^\+?\d[\d\s-]{9,}$/.test(form.phone.trim())) return toast.error("Enter a valid phone number, e.g. 08012345678.");
    if (screen === 4) {
      if (!form.gender) return toast.error("Choose your gender.");
      setReviewed(false);
      return setScreen(5);
    }
    if (!reviewed) return toast.error("Tick the box to confirm you checked your number digit by digit.");
    setScreen(6);
  }

  function back() {
    if (screen > 1) setScreen((s) => (s - 1) as 1 | 2 | 3 | 4 | 5 | 6);
  }

  /** Registered: check the profile picture with this same scan, or finish if they skipped it. */
  function afterRegister(id: string, r: FaceScanResult) {
    setRegisteredId(id);
    setScan(r);
    if (photo) setStep("photo");
    else { setPhotoDone({ kind: "skipped" }); setStep(3); }
  }

  const onFace = useCallback(async (r: FaceScanResult) => {
    setSaving(true);
    try {
      // The photo must match this live scan before anything is saved. Only when
      // the checker itself can't be reached does registration go on without it.
      if (photo && r.serverPhoto) {
        const pre = await matchProfilePhoto({ data: { device: deviceId, photo, live: r.serverPhoto } }).catch(() => null);
        if (pre && !pre.ok && (REJECT[pre.reason].next !== "wait" || pre.reason === "too_many")) { setPhotoFail(pre.reason); return; }
      }
      await registerStudent({
        fullName: form.fullName.trim(),
        matricNumber: form.matricNumber.trim().toUpperCase(),
        department: form.department.trim(),
        level: form.level,
        phone: form.phone.trim(),
        gender: form.gender as Gender,
        deviceId,
        descriptor: r.descriptor,
        photo: r.photo,
        serverPhoto: r.serverPhoto,
      });
      // Registered with a JAMB number: file it as their JAMB number, never as a matric number
      if (looksLikeUtme(form.matricNumber)) await fileMyJamb({ data: { id: form.matricNumber.trim().toUpperCase(), device: deviceId } }).catch(() => null);
      // A fresh registration is a live scan already: mark it confirmed
      void confirmMyFace({ data: { id: form.matricNumber.trim().toUpperCase(), device: deviceId, descriptor: r.descriptor, photo: r.photo, serverPhoto: r.serverPhoto } })
        .catch(() => null)
        .then(() => enrollOnServer(form.matricNumber.trim().toUpperCase(), r));
      setSavedName(form.fullName.trim().split(" ")[0]);
      afterRegister(form.matricNumber.trim().toUpperCase(), r);
    } catch (err) {
      // On the lecturer's list but no face yet: save this scan as their face instead
      if (err instanceof RegisterError && err.code === "matric_taken") {
        const m = form.matricNumber.trim().toUpperCase();
        const onList = await lookupProfileLive(m).catch(() => null);
        if (onList && !onList.hasFace) {
          try {
            const done = await addMyFace(m, deviceId, r.descriptor, r.photo, r.serverPhoto);
            enrollOnServer(m, r);
            setSavedName((done.fullName || onList.fullName).split(" ")[0]);
            afterRegister(m, r);
            return;
          } catch { /* fall through to the explanation below */ }
        }
      }
      if (err instanceof RegisterError) setFailure(err);
      else toast.error(studentError(err, "We couldn't save your registration. Check your internet and try again."));
      setStep(1);
      setScreen(1);
    } finally {
      setSaving(false);
    }
  }, [form, deviceId, photo]);

  /** Also save the face server's reading of this scan (in the background; never blocks). */
  function enrollOnServer(id: string, r: FaceScanResult) {
    if (r.serverPhoto) void enrollServerFace({ data: { id, device: deviceId, image: r.serverPhoto } }).catch(() => null);
  }

  if (closed && step !== 3 && step !== "photo") {
    return (
      <Shell screen={1} noSteps>
        <h1 className="font-display text-[28px] font-bold leading-8 tracking-tight">Registration is closed</h1>
        <p className="mt-3 text-base leading-6 text-muted-foreground">Your lecturer has closed registration for now. If you need to register, ask your lecturer to open it.</p>
        <p className="mt-3 text-base leading-6 text-muted-foreground">Already registered? You can still sign your attendance as usual.</p>
        <div className="flex-grow" />
        <Button asChild className="h-[52px] w-full rounded-full bg-foreground text-base font-semibold text-background hover:bg-foreground/85"><Link to="/attendance">Sign my attendance</Link></Button>
        <Button asChild variant="ghost" className="mt-2 h-12 w-full rounded-full text-base"><Link to="/">Back to home</Link></Button>
      </Shell>
    );
  }

  if (failure) {
    const v = describeFailure(failure);
    return (
      <Shell screen={screen}>
        <h1 className="font-display text-[28px] font-bold leading-8 tracking-tight">{v.title}</h1>
        <p className="mt-3 text-base leading-6 text-muted-foreground">{v.body}</p>
        <div className="flex-grow" />
        <Button className="h-[52px] w-full rounded-full bg-foreground text-base font-semibold text-background hover:bg-foreground/85" onClick={() => setFailure(null)}>{v.action}</Button>
        <HelpHere topic={failure.code === "device_taken" ? "phone" : failure.code === "face_exists" ? "face" : "registered"} className="mt-2" />
        <Button asChild variant="ghost" className="mt-2 h-12 w-full rounded-full text-base"><Link to="/">Back to home</Link></Button>
        <Link to="/report" search={{ topic: failure.code === "face_exists" || failure.code === "on_list" ? "face" : "register", code: failure.ref ?? failure.code, from: "Register" }}
          className="mt-1 text-center text-sm font-medium text-primary underline-offset-4 hover:underline">Think this is wrong? Report it</Link>
      </Shell>
    );
  }

  if (step === "photo" && photo && scan) {
    return (
      <Shell screen={7}>
        <ProfilePhotoFlow id={registeredId} deviceId={deviceId} required={photoRequired} start={{ photo, scan }}
          onFinished={(o) => { setPhotoDone(o); setStep(3); }} />
      </Shell>
    );
  }

  if (step === 3) {
    const photoUrl = photoDone?.kind === "added" ? (photoDone.url ?? photo) : null;
    return (
      <Shell screen={8}>
        <div className="mt-6 flex flex-col items-center text-center">
          {photoUrl ? (
            <div className="relative">
              <img src={photoUrl} alt="Your profile picture" className="h-24 w-24 rounded-full object-cover ring-4 ring-primary/30" />
              <span className="absolute -bottom-1 -right-1 flex h-9 w-9 items-center justify-center rounded-full bg-primary text-primary-foreground ring-4 ring-background"><CheckCircle2 className="h-5 w-5" /></span>
            </div>
          ) : (
            <div className="flex h-20 w-20 items-center justify-center rounded-full bg-primary text-primary-foreground">
              <CheckCircle2 className="h-10 w-10" />
            </div>
          )}
          <h1 className="mt-5 font-display text-[28px] font-bold leading-8 tracking-tight">You're registered{savedName ? `, ${savedName}` : ""}</h1>
          <p className="mt-2 text-base leading-6 text-muted-foreground">
            Your face is linked to <strong className="text-foreground">{form.matricNumber.trim().toUpperCase()}</strong> on this phone.
            From now on, check-in takes about 20 seconds.
          </p>
        </div>
        {!photoUrl && (
          <Link to="/profile-photo" search={{ id: registeredId || form.matricNumber.trim().toUpperCase() }}
            className="mt-5 flex items-center justify-between gap-3 rounded-2xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900 dark:border-amber-900 dark:bg-amber-950/30 dark:text-amber-100">
            <span><strong>Add your profile picture</strong>{photoDone?.kind === "later" ? ". The checker was busy, so do it later today." : " when you're ready."}</span>
            <span className="shrink-0 font-semibold">Add now</span>
          </Link>
        )}
        <div className="mt-6 space-y-3 rounded-2xl bg-accent/60 p-5 text-[15px] leading-6 text-muted-foreground">
          <p className="text-[11px] font-bold uppercase tracking-[0.1em] text-foreground">How check-in works from now</p>
          <p><span className="mr-2 font-bold text-primary">1</span>Open the link your lecturer shares or scan the QR on the projector.</p>
          <p><span className="mr-2 font-bold text-primary">2</span>Type your matric number and the class code on the projector.</p>
          <p><span className="mr-2 font-bold text-primary">3</span>Take a quick selfie — it's matched to today's face scan.</p>
        </div>
        <Link to="/app" className="mt-4 flex items-center justify-between rounded-2xl bg-primary/10 px-4 py-3 text-sm font-medium text-foreground hover:bg-primary/15"><span>Add Attendly to your home screen and turn on notifications</span><span className="text-primary">Get the app</span></Link>
        <p className="mt-4 text-center text-xs text-muted-foreground">Changed phones? Register again and your lecturer will approve the reset.</p>
        <div className="flex-grow" />
        <Button asChild className="h-[52px] w-full rounded-full bg-foreground text-base font-semibold text-background hover:bg-foreground/85"><Link to="/">Done</Link></Button>
      </Shell>
    );
  }

  if (step === 2 && photoFail) {
    const why = REJECT[photoFail];
    const newPhoto = () => { setPhoto(null); setPhotoFail(null); setStep(1); setScreen(6); };
    const primary = "h-[52px] w-full rounded-full bg-foreground text-base font-semibold text-background hover:bg-foreground/85";
    return (
      <Shell screen={7}>
        <h1 className="font-display text-[28px] font-bold leading-8 tracking-tight">Photo not accepted</h1>
        <p className="mb-4 mt-2 text-base leading-6 text-muted-foreground">You're not registered yet. You need a good photo that matches your face to continue.</p>
        <div className="flex gap-3 rounded-2xl border border-amber-200 bg-amber-50 p-4 text-[15px] leading-6 text-amber-900 dark:border-amber-900 dark:bg-amber-950/30 dark:text-amber-100" role="alert">
          <p>{why.text}</p>
        </div>
        <VoiceTip id={`photo-fail-${photoFail}`} text={why.text} className="mt-3" />
        {photo && why.next === "photo" && <img src={photo} alt="The photo that wasn't accepted" className="mx-auto mt-5 h-28 w-28 rounded-2xl object-cover opacity-70" />}
        <div className="flex-grow" />
        <div className="mt-8 flex flex-col gap-2">
          {why.next === "photo"
            ? <Button className={primary} onClick={newPhoto}>Take another photo</Button>
            : <Button className={primary} onClick={() => setPhotoFail(null)}>{why.next === "wait" ? "Try again" : "Scan my face again"}</Button>}
          {why.next !== "photo" && <Button variant="ghost" className="h-12 w-full rounded-full text-base" onClick={newPhoto}>Take a different photo</Button>}
        </div>
      </Shell>
    );
  }

  if (step === 2) {
    return (
      <Shell screen={7} dark>
        <h1 className="font-display text-[28px] font-bold leading-8 tracking-tight text-white">Position your face in the oval</h1>
        {!saving && <VoiceTip id={`face-${faceLine}`} text={faceLine} className="mt-4 bg-[#1c2740]" />}
        <div className="mt-4">
          {saving ? (
            <div className="flex items-center justify-center gap-2 py-16 text-sm text-gray-300">
              <Loader2 className="h-4 w-4 animate-spin" /> Saving your profile…
            </div>
          ) : (
            <FaceScan onDone={onFace} onStep={(s) => setFaceLine(FACE_LINES[s] ?? FACE_LINES.hold)} />
          )}
        </div>
        <div className="flex-grow" />
        <Button variant="ghost" className="h-12 w-full rounded-full text-base text-gray-300 hover:bg-white/10 hover:text-white" onClick={() => { setStep(1); setScreen(6); }}>Back</Button>
      </Shell>
    );
  }

  if (screen === 6) {
    return (
      <Shell screen={6}>
        <div className="flex flex-grow flex-col">
          <h1 className="font-display text-[28px] font-bold leading-8 tracking-tight">Add your profile picture</h1>
          <p className="mb-4 mt-2 text-base leading-6 text-muted-foreground">
            {photoRequired ? "Needed to finish registering. " : ""}Your lecturer will see it next to your check-ins.
          </p>
          <VoiceTip id={photoProblem ? `photo-problem-${photoProblem}` : "photo-tip"} text={photoProblem ?? PHOTO_TIP} className="mb-4" />
          <PhotoPicker photo={photo} onPicked={(p) => { setPhoto(p); if (p) setPhotoProblem(null); }} confirmText="Continue to face scan"
            onProblem={setPhotoProblem}
            onConfirm={() => { setFaceLine(FACE_LINES.hold); setStep(2); }}
            onSkip={photoRequired ? undefined : () => { setPhoto(null); setFaceLine(FACE_LINES.hold); setStep(2); }} />
          <Button type="button" variant="ghost" onClick={back} className="mt-2 h-12 w-full rounded-full text-base">Back</Button>
        </div>
      </Shell>
    );
  }

  const titles: Record<number, [string, string]> = {
    1: ["What's your name?", "Use the name on your school ID card."],
    2: ["Your matric number", "You'll use this to sign every class."],
    3: ["Your department and level", "So your lecturer sees the right class list."],
    4: ["How can we reach you?", "Your phone number stays private to your lecturer."],
    5: ["Is everything correct?", "You can't change your number yourself after this."],
  };
  const [title, sub] = titles[screen];
  const numIssue = screen === 2 && numTouched && !numOverride ? jambProblem(form.matricNumber) : null;
  const primary = "h-[52px] w-full rounded-full bg-foreground text-base font-semibold text-background hover:bg-foreground/85";

  return (
    <Shell screen={screen}>
      {onFile && <ProfileCheck startId={onFile} fromRegister onClose={() => setOnFile(null)} />}
      {screen === 1 && already && (
        <p className="mb-4 rounded-2xl bg-amber-50 p-4 text-[13px] leading-[18px] text-amber-800 dark:bg-amber-900/20 dark:text-amber-300">
          This phone is already registered to <strong>{already}</strong>. Each phone can hold one student.
        </p>
      )}
      {screen === 1 && <VoiceIntro />}
      <form onSubmit={next} className="flex flex-grow flex-col">
        <AnimatePresence mode="wait" initial={false}>
          <motion.div key={screen} initial={{ opacity: 0, x: 24 }} animate={{ opacity: 1, x: 0 }} exit={{ opacity: 0, x: -24 }} transition={{ duration: 0.22 }}
            className="flex flex-col gap-4">
            <div>
              <h1 className="font-display text-[28px] font-bold leading-8 tracking-tight">{title}</h1>
              <p className="mt-2 text-base leading-6 text-muted-foreground">{sub}</p>
            </div>

            {screen === 1 && (
              <Field label="Full name">
                <Input id="reg-name" autoFocus value={form.fullName} onChange={(e) => update("fullName", e.target.value)} placeholder="e.g. Adaeze Okafor" autoComplete="name" className="h-12 rounded-xl text-base" />
              </Field>
            )}

            {screen === 2 && (
              <Field label="Matric number (or JAMB reg number if you don't have one yet)">
                <button type="button" onClick={() => speak(HOW_TO_TYPE, "how-to-type", { force: true })} data-testid="hear-how"
                  className="mb-2 inline-flex items-center gap-1.5 rounded-full bg-primary/10 px-3 py-1.5 text-[13.5px] font-semibold text-primary"><Volume2 className="h-4 w-4" /> Hear how to type it</button>
                <Input id="reg-matric" autoFocus value={form.matricNumber} onChange={(e) => { update("matricNumber", e.target.value.toUpperCase()); setNumOverride(false); }}
                  onBlur={() => setNumTouched(true)} aria-invalid={!!numIssue}
                  placeholder="CSC/2021/001" autoCapitalize="characters" autoComplete="off" className={`h-12 rounded-xl font-mono text-base tracking-wide ${numIssue ? "border-destructive ring-2 ring-destructive/15" : ""}`} />
              </Field>
            )}
            {screen === 2 && <NumberGroups value={form.matricNumber} bad={!!numIssue} />}
            {screen === 2 && numIssue && (<>
              <div className="flex gap-2.5 rounded-2xl bg-red-50 p-3 text-sm leading-5 text-red-800 dark:bg-red-950/30 dark:text-red-200" role="alert" data-testid="jamb-problem">
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" /><p>{numIssue}</p>
              </div>
              <VoiceTip id={`jamb-${numIssue}`} text={JAMB_SAY} />
              <button type="button" onClick={() => setNumOverride(true)} className="text-center text-[13px] text-muted-foreground underline underline-offset-4">My number really is like this</button>
            </>)}

            {screen === 3 && (<>
              <Field label="Department">
                <Input id="reg-dept" autoFocus list="reg-dept-list" value={form.department}
                  onChange={(e) => update("department", e.target.value)}
                  placeholder="Type your department, e.g. Computer Science" autoComplete="off" className="h-12 rounded-xl text-base" />
                {departments.length > 0 && (
                  <datalist id="reg-dept-list">{departments.map((d) => <option key={d} value={d} />)}</datalist>
                )}
                {departments.length > 0 && (
                  <div className="mt-2 flex flex-wrap gap-1.5">
                    {departments
                      .filter((d) => !form.department.trim() || d.toLowerCase().includes(form.department.trim().toLowerCase()))
                      .slice(0, 6)
                      .map((d) => (
                        <button key={d} type="button" onClick={() => update("department", d)}
                          className={`rounded-full border px-3 py-1.5 text-[13px] transition-colors ${form.department === d ? "border-primary bg-primary/10 text-primary" : "hover:bg-secondary"}`}>
                          {d}
                        </button>
                      ))}
                  </div>
                )}
              </Field>
              <Field label="Level">
                <div className="grid grid-cols-3 gap-2">
                  {["100", "200", "300", "400", "500", "600"].map((l) => (
                    <button key={l} type="button" onClick={() => update("level", l)} aria-pressed={form.level === l}
                      className={`h-12 rounded-xl border text-base font-medium transition-colors ${form.level === l ? "border-2 border-primary bg-primary/10 text-primary" : "border-border bg-card hover:bg-secondary"}`}>
                      {l}
                    </button>
                  ))}
                </div>
              </Field>
            </>)}

            {screen === 4 && (<>
              <Field label="Phone number">
                <Input id="reg-phone" autoFocus type="tel" inputMode="tel" value={form.phone} onChange={(e) => update("phone", e.target.value)} placeholder="08012345678" autoComplete="tel" className="h-12 rounded-xl text-base" />
              </Field>
              <Field label="Gender">
                <div className="grid grid-cols-3 gap-2">
                  {(["male", "female", "other"] as Gender[]).map((g) => (
                    <button key={g} type="button" onClick={() => update("gender", g)} aria-pressed={form.gender === g}
                      className={`h-12 rounded-xl border text-base font-medium capitalize transition-colors ${form.gender === g ? "border-2 border-primary bg-primary/10 text-primary" : "border-border bg-card hover:bg-secondary"}`}>
                      {g}
                    </button>
                  ))}
                </div>
              </Field>
              <p className="flex gap-2 text-[13px] leading-[18px] text-muted-foreground">
                <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-primary" />Next you'll add a profile picture and scan your face. The scan is stored as numbers, not a photo, and only used to confirm it's you at check-in.
              </p>
            </>)}

            {screen === 5 && (<>
              <VoiceTip id="review" text="Look at your number again. Is every digit correct?" />
              <div className="overflow-hidden rounded-[20px] border bg-card" data-testid="review">
                <ReviewRow label="Full name" value={form.fullName.trim()} onEdit={() => setScreen(1)} />
                <ReviewRow label={looksLikeUtme(form.matricNumber) ? "JAMB reg number" : "Matric number"} big onEdit={() => setScreen(2)}
                  value={grouped(form.matricNumber)} note={/^\d{12}[A-Z]{2}$/.test(tidyNum(form.matricNumber)) ? "12 digits + 2 letters" : undefined} />
                <ReviewRow label="Department · Level" value={`${form.department.trim()} · ${form.level} L`} onEdit={() => setScreen(3)} />
                <ReviewRow label="Phone" value={form.phone.trim()} onEdit={() => setScreen(4)} />
              </div>
              <label className="flex cursor-pointer items-start gap-3 text-sm leading-5">
                <input type="checkbox" checked={reviewed} onChange={(e) => setReviewed(e.target.checked)} className="mt-0.5 h-5 w-5 shrink-0 accent-primary" data-testid="review-tick" />
                <span>I checked my number <strong>digit by digit</strong> against my JAMB slip or school ID.</span>
              </label>
            </>)}
          </motion.div>
        </AnimatePresence>

        <div className="flex-grow" />
        <div className="mt-8 flex flex-col gap-2">
          <Button type="submit" disabled={checkingMatric} className={primary}>
            {checkingMatric ? <><Loader2 className="mr-2 h-4 w-4 animate-spin" /> Checking…</> : screen === 5 ? <>Yes, everything is correct <ArrowRight className="ml-1 h-4 w-4" /></> : <>Continue <ArrowRight className="ml-1 h-4 w-4" /></>}
          </Button>
          {screen > 1 && (
            <Button type="button" variant={screen === 5 ? "outline" : "ghost"} onClick={screen === 5 ? () => setScreen(2) : back} className="h-12 w-full rounded-full text-base">{screen === 5 ? "Go back and fix it" : "Back"}</Button>
          )}
        </div>
        {screen === 1 && (
          <p className="mt-4 text-center text-[13px] leading-[18px] text-muted-foreground">
            Already registered? Open the attendance link your lecturer shared to check in.
          </p>
        )}
      </form>
    </Shell>
  );
}

// What the voice says on the Register page
const HOW_TO_TYPE = "Type your matric number exactly as it is on your school ID, with the slashes. If you don't have a matric number yet, type your JAMB reg number. It has twelve digits and two letters at the end. Check it digit by digit.";
const JAMB_SAY = "A JAMB number has twelve digits and two letters. Check yours again.";
const PHOTO_TIP = "Hold the phone at eye level. Look straight at the camera, keep your head upright, and don't smile or pose. Then tap Take photo.";
const FACE_LINES: Record<string, string> = {
  hold: "Hold the phone at eye level. Keep your face inside the oval and hold still.",
  mouth: "Now open your mouth, then close it.",
  turn: "Good. Now turn your head slowly to one side, then look back at the camera.",
  done: "Done. Saving your face now.",
};

const tidyNum = (v: string) => v.toUpperCase().replace(/\s+/g, "");

/**
 * A JAMB number typed with letters at the end must be 12 digits and 2 letters.
 * Anything else (matric numbers with slashes, all-digit matric numbers) is left alone.
 */
function jambProblem(v: string): string | null {
  const m = tidyNum(v).match(/^(\d{6,})([A-Z]{1,4})$/);
  if (!m) return null;
  const d = m[1].length, l = m[2].length;
  if (d === 12 && l === 2) return null;
  if (d < 12) return `A digit looks missing. A JAMB number has 12 digits and 2 letters. Yours has ${d} digits. Check your JAMB slip.`;
  if (d > 12) return `There's an extra digit. A JAMB number has 12 digits and 2 letters. Yours has ${d} digits. Check your JAMB slip.`;
  return `A JAMB number ends with 2 letters. Yours has ${l}. Check your JAMB slip.`;
}

/** "202611112222AB" → "2026 1111 2222 AB"; other numbers are shown as typed. */
function grouped(v: string): string {
  const m = tidyNum(v).match(/^(\d+)([A-Z]*)$/);
  if (!m) return tidyNum(v);
  return [...(m[1].match(/.{1,4}/g) ?? []), m[2]].filter(Boolean).join(" ");
}

/** Under the number box: the JAMB number in groups of four, so a missing digit is easy to see. */
function NumberGroups({ value, bad }: { value: string; bad: boolean }) {
  const m = tidyNum(value).match(/^(\d{4,})([A-Z]*)$/);
  if (!m) return null;
  const groups = m[1].match(/.{1,4}/g) ?? [];
  const short = bad && m[1].length < 12;
  return (
    <div className="rounded-2xl border bg-card p-3.5" data-testid="number-groups">
      <p className="text-[11px] font-bold uppercase tracking-[0.08em] text-muted-foreground">Check it digit by digit</p>
      <div className="mt-2 flex flex-wrap gap-2 font-mono text-[22px] font-semibold">
        {groups.map((g, i) => {
          const last = i === groups.length - 1;
          const miss = short && last;
          return <span key={i} className={`rounded-lg px-2 py-0.5 ${miss ? "bg-red-100 text-red-700 dark:bg-red-900/40 dark:text-red-300" : "bg-secondary"}`}>{miss ? g.padEnd(4, "_") : g}</span>;
        })}
        {m[2] && <span className="rounded-lg bg-secondary px-2 py-0.5">{m[2]}</span>}
      </div>
      <p className={`mt-2 text-[13px] ${bad ? "font-semibold text-red-700 dark:text-red-300" : "text-muted-foreground"}`}>{m[1].length} digits{m[2] ? ` + ${m[2].length} letter${m[2].length === 1 ? "" : "s"}` : ""}</p>
    </div>
  );
}

function ReviewRow({ label, value, onEdit, big, note }: { label: string; value: string; onEdit: () => void; big?: boolean; note?: string }) {
  return (
    <div className={`flex items-center justify-between gap-3 border-t px-4 py-3 first:border-t-0 ${big ? "bg-primary/5" : ""}`}>
      <div className="min-w-0">
        <p className="text-[13px] text-muted-foreground">{label}</p>
        <p className={`break-words font-semibold ${big ? "font-mono text-[20px] tracking-wide" : "text-[15px]"}`}>{value || "—"}</p>
        {note && <p className="mt-0.5 flex items-center gap-1 text-[12.5px] font-semibold text-primary"><Check className="h-3.5 w-3.5" /> {note}</p>}
      </div>
      <button type="button" onClick={onEdit} className="shrink-0 text-[13px] font-semibold text-primary">Edit</button>
    </div>
  );
}

function Shell({ screen, dark, noSteps, children }: { screen: number; dark?: boolean; noSteps?: boolean; children: React.ReactNode }) {
  const labels = ["Your name", "Matric number", "Department & level", "Contact", "Check your details", "Profile picture", "Face scan", "Done"];
  const step = screen <= 5 ? 1 : screen <= 7 ? 2 : 3;
  const steps = [
    { t: "Your details", d: "Name, matric number, department and level." },
    { t: "Photo & face scan", d: "Your profile picture, proven by a short live scan." },
    { t: "Check in anywhere in class", d: "Matric number, class code and a quick selfie." },
  ];
  return (
    <div className={`min-h-[100svh] ${dark ? "bg-[#121a2b] text-white" : "bg-background"}`}>
      <div className="mx-auto grid min-h-[100svh] max-w-6xl lg:grid-cols-[1fr_1.05fr] lg:gap-12 lg:p-6">
        <aside className="sticky top-6 hidden h-[calc(100svh-48px)] flex-col justify-between rounded-[32px] bg-primary p-10 text-primary-foreground lg:flex">
          <Link to="/" className="flex items-center gap-2.5 font-display text-xl font-bold">
            <span className="flex h-9 w-9 items-center justify-center rounded-full bg-background text-primary"><MapPin className="h-4 w-4" /></span>
            Attendly
          </Link>
          <div>
            <p className="text-[11px] font-bold uppercase tracking-[0.1em] opacity-80">EKSU · One-time registration</p>
            <h2 className="mt-3 font-display text-5xl font-bold leading-[1.02] tracking-tight">Register once.<br />Sign in every class.</h2>
            <ol className="mt-8 space-y-4">
              {steps.map((s, i) => (
                <li key={s.t} className={`flex gap-4 ${i + 1 > step ? "opacity-60" : ""}`}>
                  <span className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-full font-display text-sm font-bold ${i + 1 <= step ? "bg-foreground text-background" : "border border-current"}`}>{i + 1}</span>
                  <div><p className="text-base font-semibold">{s.t}</p><p className="text-sm opacity-80">{s.d}</p></div>
                </li>
              ))}
            </ol>
          </div>
          <p className="text-xs opacity-70">Version {APP_VERSION}</p>
        </aside>
        <div className="mx-auto flex w-full max-w-md flex-col px-6 py-8 lg:py-10">
          <div className="flex items-center justify-between gap-3">
            <Link to="/" className={`inline-flex items-center gap-2 text-sm ${dark ? "text-gray-400 hover:text-white" : "text-muted-foreground hover:text-foreground"}`}>
              <ArrowLeft className="h-4 w-4" /> Home
            </Link>
            {!noSteps && screen < 8 && <VoiceToggle dark={dark} />}
          </div>
          {!noSteps && <>
          <p className={`mt-6 flex items-center gap-2 text-[11px] font-bold uppercase tracking-[0.1em] ${dark ? "text-gray-400" : "text-muted-foreground"}`}>
            <span className="h-2 w-2 rounded-full bg-primary" /> Step {screen} of 8 · {labels[screen - 1]}
          </p>
          <div className="mt-3 grid grid-cols-8 gap-1.5">
            {[1, 2, 3, 4, 5, 6, 7, 8].map((i) => (
              <div key={i} className={`h-[5px] rounded-full transition-colors duration-300 ${i <= screen ? "bg-primary" : dark ? "bg-[#283349]" : "bg-border"}`} />
            ))}
          </div>
          </>}
          <div className="mt-6 flex flex-grow flex-col">{children}</div>
          <p className={`mt-6 text-center text-[11px] lg:hidden ${dark ? "text-gray-500" : "text-muted-foreground/70"}`}>Version {APP_VERSION}</p>
        </div>
      </div>
    </div>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div>
      <Label className="text-sm font-medium">{label}</Label>
      <div className="mt-2">{children}</div>
    </div>
  );
}

function describeFailure(e: RegisterError) {
  switch (e.code) {
    case "matric_taken":
      return {
        title: "This number is already registered",
        body: "If you are already on your lecturer's list, or your matric / UTME details are already there, you don't need to register again. Simply go to the home page and tap Check my profile to update your profile. If this number isn't yours, tell your lecturer.",
        action: "Go back",
      };
    case "device_taken":
      return {
        title: "This phone is already registered",
        body: "Each phone can hold only one student. If this phone belongs to you and the registration isn't yours, ask your lecturer to reset it.",
        action: "Go back",
      };
    case "on_list":
      return {
        title: "You're already on your lecturer's list",
        body: `Your face matches ${e.message || "a student"} on the list${e.hint ? ` (${e.hint})` : ""}. If you are already on your lecturer's list, or your matric / UTME details are already there, you don't need to register again. Simply go to the home page and tap Check my profile to update your profile.`,
        action: "Go back",
      };
    case "face_exists":
      return {
        title: "This face is already registered",
        body: `Your face matches a student who has already scanned their face${e.hint ? ` (${e.hint})` : ""}. One face can be linked to one matric number only. If this is a mistake, tell your lecturer${e.ref ? ` and quote code ${e.ref}` : ""}.`,
        action: "Go back",
      };
    case "closed":
      return {
        title: "Registration is closed",
        body: "Your lecturer closed registration while you were filling in the form. Ask your lecturer to open it, then register again.",
        action: "Go back",
      };
    case "not_configured":
      return { title: "Registration isn't set up yet", body: "Registration isn't switched on yet. Please let your lecturer know.", action: "Back" };
    default:
      return { title: "Something went wrong", body: studentError(e, "We couldn't finish your registration. Check your internet and try again."), action: "Try again" };
  }
}
