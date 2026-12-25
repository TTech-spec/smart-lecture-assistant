import { Link, useLocation, useNavigate } from "@tanstack/react-router";
import { useEffect, useMemo, useRef, useState } from "react";
import gsap from "gsap";
import { Download, KeyRound, Moon, Settings2, Sun, X } from "lucide-react";
import {
  Antenna, BookFill, ChatFill, DocText, FaceScan, FlagFill, House, Link2, PeopleFill, Seal, SignOut, Sliders,
} from "@/components/icons/apple-icons";
import { countReports } from "@/lib/reports-server";
import { countFaceHelp } from "@/lib/face-help-server";
import { supabase } from "@/lib/supabase";
import { useLecturerProfile } from "@/lib/lecturer-profile";
import { activeFlags, isLinkValid, type AttendanceLink, type AttendanceRecord } from "@/lib/attendance-store";

type Item = { to: string; label: string; Icon: typeof House | typeof NovaOrb; exact?: boolean; count?: number; live?: boolean; main?: boolean };

/** Records the server flagged that the lecturer hasn't decided on yet. */
export function needsReview(r: AttendanceRecord): boolean {
  const flags = activeFlags(r.customFields, r.linkId);
  const decided = r.customFields?.reviewed;
  if (decided) return false;
  if (/borrowed_phone|srv_face_no|srv_face_other|same_face_maybe|face_is_other_student|face_mismatch|no_face_check|matric_changed|gps_too_still|gps_round|same_spot|on_pin|off_campus_net|loc_far/.test(flags)) return true;
  // Unverified: never went through the server checks (and not added by the lecturer)
  return isUnverified(r);
}

/** A check-in the server never checked, that the lecturer didn't add by hand */
export function isUnverified(r: AttendanceRecord): boolean {
  const cf = r.customFields ?? {};
  return !cf.serverChecked && !cf.flags && !cf.reviewed && !cf.addedByLecturer && !String(r.id ?? "").startsWith("manual-");
}

/** Live link, To review, Face help and Reports counts for the menu badges. */
function useMenu(links: AttendanceLink[], records: AttendanceRecord[]): Item[] {
  const live = useMemo(
    () => links.some((l) => (l.linkType ?? "attendance") === "attendance" && isLinkValid(l)),
    [links],
  );
  const reviewCount = useMemo(() => records.filter(needsReview).length, [records]);

  // New student reports: checked now and every 2 minutes; the Reports page updates it straight away
  const [newReports, setNewReports] = useState(0);
  useEffect(() => {
    let alive = true;
    const check = async () => {
      const { data } = (await supabase?.auth.getSession()) ?? { data: { session: null } };
      const t = data.session?.access_token;
      if (!t || document.visibilityState !== "visible") return;
      const r = await countReports({ data: { accessToken: t } }).catch(() => null);
      if (alive && r?.ok) setNewReports(r.unread);
    };
    check();
    const timer = setInterval(check, 120_000);
    const fromPage = (e: Event) => setNewReports(Number((e as CustomEvent).detail) || 0);
    window.addEventListener("att:reports", fromPage);
    return () => { alive = false; clearInterval(timer); window.removeEventListener("att:reports", fromPage); };
  }, []);

  // Students waiting for a face check: same rhythm as reports
  const [faceWaiting, setFaceWaiting] = useState(0);
  useEffect(() => {
    let alive = true;
    const check = async () => {
      const { data } = (await supabase?.auth.getSession()) ?? { data: { session: null } };
      const t = data.session?.access_token;
      if (!t || document.visibilityState !== "visible") return;
      const r = await countFaceHelp({ data: { accessToken: t } }).catch(() => null);
      if (alive && r?.ok) setFaceWaiting(r.waiting);
    };
    check();
    const timer = setInterval(check, 120_000);
    const fromPage = (e: Event) => setFaceWaiting(Number((e as CustomEvent).detail) || 0);
    window.addEventListener("att:facehelp", fromPage);
    return () => { alive = false; clearInterval(timer); window.removeEventListener("att:facehelp", fromPage); };
  }, []);

  const ai = useLecturerProfile().ai;
  return [
    { to: "/admin", label: "Summary", Icon: House, exact: true, main: true },
    { to: "/admin/nova", label: ai, Icon: NovaOrb },
    { to: "/admin/live", label: "Live session", Icon: Antenna, live, main: true },
    { to: "/admin/review", label: "To review", Icon: FlagFill, count: reviewCount, main: true },
    { to: "/admin/records", label: "Records", Icon: DocText },
    { to: "/admin/students", label: "Students", Icon: PeopleFill, main: true },
    { to: "/admin/face-help", label: "Face help", Icon: FaceScan, count: faceWaiting },
    { to: "/admin/links", label: "Links", Icon: Link2 },
    { to: "/admin/reports", label: "Reports", Icon: ChatFill, count: newReports },
    { to: "/admin/materials", label: "Materials", Icon: BookFill },
    { to: "/admin/manage", label: "Tests & settings", Icon: Sliders },
  ];
}

const isOn = (path: string, it: Item) => it.exact ? path.replace(/\/$/, "") === it.to : path === it.to || path.startsWith(it.to + "/");

type Actions = {
  onLogout: () => void;
  onAccount?: () => void;
  onSetup: () => void;
  onInstall: () => void;
  showInstall: boolean;
  dark: boolean;
  onToggleDark: () => void;
};

/**
 * The lecturer's menu: a deep-green panel with names on computers (the page
 * you're on is a light tab that flows into the page), and a floating green
 * bar on phones (Home, Live, To review, Students, and More for the rest).
 */
export function AdminSidebar({ links, records, ...a }: Actions & { links: AttendanceLink[]; records: AttendanceRecord[] }) {
  const items = useMenu(links, records);
  const path = useLocation().pathname;
  const [email, setEmail] = useState<string | null>(null);
  useEffect(() => {
    supabase?.auth.getUser().then(({ data }) => setEmail(data.user?.email ?? null));
  }, []);
  const initials = (email ?? "L").slice(0, 2).toUpperCase();
  return (
    <>
      <Panel items={items} path={path} initials={initials} email={email} {...a} />
      <BottomBar items={items} path={path} {...a} />
    </>
  );
}

function Count({ it, onTab }: { it: Item; onTab?: boolean }) {
  if (it.count && it.count > 0) {
    return <span data-testid={it.to === "/admin/face-help" ? "fh-badge" : undefined}
      className={`ml-auto mr-1 grid h-5 min-w-[22px] place-items-center rounded-full px-1.5 text-[12px] font-semibold tabular-nums ${onTab ? "bg-secondary text-foreground" : "bg-white/15 text-white"}`}>
      {it.count > 99 ? "99+" : it.count}</span>;
  }
  if (it.live) return <span aria-label="Live now" className="ml-auto mr-2.5 h-2 w-2 rounded-full bg-[#4ade80] shadow-[0_0_0_4px_rgba(74,222,128,.2)]" />;
  return null;
}

function Panel({ items, path, initials, email, ...a }: Actions & { items: Item[]; path: string; initials: string; email: string | null }) {
  const [menu, setMenu] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!menu) return;
    const close = (e: MouseEvent) => { if (!box.current?.contains(e.target as Node)) setMenu(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") setMenu(false); };
    document.addEventListener("mousedown", close);
    document.addEventListener("keydown", esc);
    return () => { document.removeEventListener("mousedown", close); document.removeEventListener("keydown", esc); };
  }, [menu]);
  const row = "relative flex h-11 shrink-0 items-center gap-3 rounded-l-[22px] px-4 text-[14.5px] font-medium transition-colors [@media(max-height:760px)]:h-10";
  return (
    <aside aria-label="Menu" className="side-panel fixed bottom-4 left-4 top-4 z-40 hidden w-[216px] flex-col rounded-[28px] bg-[var(--panel)] pb-4 pl-3.5 pt-6 text-white lg:flex">
      <Link to="/admin" aria-label="Attendly home" className="mb-7 ml-2.5 grid h-11 w-11 shrink-0 place-items-center rounded-[14px] bg-white/10 [@media(max-height:760px)]:mb-4">
        <Seal className="h-6 w-6" />
      </Link>
      <nav className="flex min-h-0 flex-col gap-0.5 overflow-y-auto overflow-x-visible" aria-label="Pages">
        {items.map((it) => {
          const on = isOn(path, it);
          return (
            <Link key={it.to} to={it.to} aria-current={on ? "page" : undefined}
              className={`${row} ${on ? "side-tab bg-background font-semibold text-foreground" : "text-white/70 hover:text-white"}`}>
              <it.Icon className={`h-[18px] w-[18px] shrink-0 ${on ? "text-[var(--panel-ink)]" : ""}`} />
              <span className="truncate">{it.label}</span>
              <Count it={it} onTab={on} />
            </Link>
          );
        })}
      </nav>
      <div ref={box} className="relative mt-auto pr-3.5 pt-3">
        <button type="button" onClick={() => setMenu((m) => !m)} aria-label="Your account" aria-expanded={menu}
          className="flex w-full items-center gap-2.5 rounded-[18px] px-2 py-2 text-left hover:bg-white/10">
          <span className="grid h-9 w-9 shrink-0 place-items-center rounded-full bg-white/15 text-[12.5px] font-semibold">{initials}</span>
          <span className="min-w-0">
            <b className="block text-[13.5px] font-semibold">Account</b>
            <small className="block truncate text-[12px] text-white/55">{email ?? "Signed in"}</small>
          </span>
        </button>
        {menu && (
          <div role="menu" className="absolute bottom-0 left-[calc(100%+12px)] z-50 w-64 rounded-[22px] bg-card p-2 text-foreground shadow-[0_18px_50px_-12px_rgba(0,0,0,.35)] ring-1 ring-black/5">
            <p className="truncate px-3 pb-2 pt-1.5 text-[13px] text-muted-foreground">{email ?? "Signed in"}</p>
            <MenuItem Icon={a.dark ? Sun : Moon} label={a.dark ? "Light mode" : "Dark mode"} onClick={a.onToggleDark} />
            <MenuItem Icon={KeyRound} label="Email & password" onClick={() => { setMenu(false); a.onAccount?.(); }} />
            <MenuItem Icon={Settings2} label="Setup wizard" onClick={() => { setMenu(false); a.onSetup(); }} />
            {a.showInstall && <MenuItem Icon={Download} label="Install app" onClick={() => { setMenu(false); a.onInstall(); }} />}
          </div>
        )}
        <button type="button" onClick={a.onLogout} className="mt-1 flex h-10 w-full items-center gap-3 rounded-[14px] px-2.5 text-[14.5px] font-medium text-white/70 hover:text-white">
          <SignOut className="h-[18px] w-[18px]" /> Sign out
        </button>
      </div>
    </aside>
  );
}

function MenuItem({ Icon, label, onClick }: { Icon: typeof House; label: string; onClick: () => void }) {
  return (
    <button type="button" role="menuitem" onClick={onClick}
      className="flex w-full items-center gap-3 rounded-[14px] px-3 py-2.5 text-left text-[14.5px] hover:bg-secondary">
      <Icon className="h-[18px] w-[18px] text-muted-foreground" /> {label}
    </button>
  );
}

/**
 * Phones: a floating glass bar (Summary, Live, Review, Students, More) with a green highlight that
 * glides to the page you're on, and Nova's orb on its own beside it. More opens a glass panel.
 * Animated with GSAP; everything is still when the phone asks for reduced motion.
 */
function BottomBar({ items, path, ...a }: Actions & { items: Item[]; path: string }) {
  const [more, setMore] = useState(false);
  const navigate = useNavigate();
  const ai = useLecturerProfile().ai;
  const main = items.filter((i) => i.main);
  const rest = items.filter((i) => !i.main && i.to !== "/admin/nova");
  const restCount = rest.reduce((n, i) => n + (i.count ?? 0), 0);
  const restOn = rest.some((i) => isOn(path, i));
  const active = more ? main.length : main.findIndex((it) => isOn(path, it)) >= 0 ? main.findIndex((it) => isOn(path, it)) : restOn ? main.length : -1;

  const bar = useRef<HTMLDivElement>(null);
  const pill = useRef<HTMLSpanElement>(null);
  const orb = useRef<HTMLButtonElement>(null);
  const sheet = useRef<HTMLDivElement>(null);
  const scrim = useRef<HTMLButtonElement>(null);
  const tabs = useRef<(HTMLElement | null)[]>([]);
  const still = () => typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  // The bar rises in once; Nova's orb breathes softly
  useEffect(() => {
    if (still()) return;
    const ctx = gsap.context(() => {
      gsap.from(bar.current, { y: 90, opacity: 0, duration: 0.8, ease: "back.out(1.5)" });
      gsap.from(orb.current, { scale: 0.4, rotate: -90, duration: 0.9, delay: 0.15, ease: "back.out(1.8)" });
      gsap.to(orb.current, { boxShadow: "0 10px 34px rgba(52,199,89,.75)", duration: 1.8, ease: "sine.inOut", yoyo: true, repeat: -1 });
    });
    return () => ctx.revert();
  }, []);

  // The highlight glides to the active tab, and that tab's icon gives a small bounce
  useEffect(() => {
    const el = pill.current;
    if (!el) return;
    const show = active >= 0;
    if (still()) { gsap.set(el, { xPercent: Math.max(active, 0) * 100, opacity: show ? 1 : 0 }); return; }
    gsap.to(el, { xPercent: Math.max(active, 0) * 100, opacity: show ? 1 : 0, duration: 0.55, ease: "back.out(1.3)" });
    const icon = show ? tabs.current[active]?.querySelector("svg, img") : null;
    if (icon) gsap.fromTo(icon, { scale: 0.7, y: 3 }, { scale: 1, y: 0, duration: 0.5, ease: "back.out(3)" });
  }, [active]);

  // More panel: springs up with its tiles following one after another
  useEffect(() => {
    if (!more || !sheet.current) return;
    if (still()) return;
    const ctx = gsap.context(() => {
      gsap.fromTo(scrim.current, { opacity: 0 }, { opacity: 1, duration: 0.25 });
      gsap.fromTo(sheet.current, { y: 40, scale: 0.94, opacity: 0, transformOrigin: "80% 100%" }, { y: 0, scale: 1, opacity: 1, duration: 0.5, ease: "back.out(1.4)" });
      gsap.fromTo(".more-tile", { y: 16, opacity: 0 }, { y: 0, opacity: 1, duration: 0.35, stagger: 0.03, delay: 0.08, ease: "power2.out" });
    }, sheet);
    return () => ctx.revert();
  }, [more]);

  const close = (then?: () => void) => {
    if (!more) { then?.(); return; }
    if (still() || !sheet.current) { setMore(false); then?.(); return; }
    gsap.to(scrim.current, { opacity: 0, duration: 0.2 });
    gsap.to(sheet.current, { y: 30, scale: 0.95, opacity: 0, duration: 0.22, ease: "power2.in", onComplete: () => { setMore(false); then?.(); } });
  };
  useEffect(() => { setMore(false); }, [path]);

  const tapOrb = () => {
    const go = () => navigate({ to: "/admin/nova" });
    if (still() || !orb.current) { close(go); return; }
    gsap.timeline({ onComplete: () => close(go) }).to(orb.current, { scale: 0.86, duration: 0.1 }).to(orb.current, { scale: 1, duration: 0.35, ease: "back.out(3)" });
  };

  const short = (l: string) => (l === "Live session" ? "Live" : l === "To review" ? "Review" : l);
  const dot = (n: number) => <span className="absolute left-[calc(50%+4px)] top-1 grid h-[17px] min-w-[17px] place-items-center rounded-full bg-[#ff3b30] px-1 text-[10.5px] font-semibold text-white">{n > 99 ? "99+" : n}</span>;
  const tab = "relative z-[1] flex min-w-0 flex-1 flex-col items-center justify-center gap-[1px] text-[10.5px] font-semibold whitespace-nowrap transition-colors duration-300";
  const on = "text-[#248a3d] dark:text-[#4ade80]";
  const off = "text-[#1c1c1e] dark:text-white/75";
  const glass = "bg-white/[0.82] dark:bg-white/[0.06] dark:bg-[linear-gradient(180deg,rgba(255,255,255,.12),rgba(255,255,255,0)_60%)] backdrop-blur-[30px] backdrop-saturate-[1.9] shadow-[0_10px_30px_rgba(0,0,0,.16),inset_0_0_0_.5px_rgba(255,255,255,.9)] ring-[.5px] ring-black/[0.06] dark:shadow-[0_12px_34px_rgba(0,0,0,.55),inset_0_1px_0_rgba(255,255,255,.28),inset_0_0_0_.5px_rgba(255,255,255,.2)] dark:ring-white/[0.14]";

  return (
    <div className="lg:hidden">
      {more && (
        <>
          <button ref={scrim} type="button" aria-label="Close menu" onClick={() => close()} className="fixed inset-0 z-40 bg-black/20 dark:bg-black/30" />
          <div ref={sheet} role="menu" aria-label="More pages"
            className={`fixed inset-x-3 bottom-[calc(88px+env(safe-area-inset-bottom))] z-50 rounded-[30px] p-3 pt-3.5 text-foreground ${glass}`}>
            <p className="mx-1.5 mb-2.5 text-[13px] font-semibold uppercase tracking-[0.05em] text-[#6e6e73] dark:text-white/55">More</p>
            <div className="grid grid-cols-3 gap-2">
              {rest.map((it) => {
                const here = isOn(path, it);
                return (
                  <Link key={it.to} to={it.to} role="menuitem" onClick={() => setMore(false)}
                    className={`more-tile relative flex flex-col items-center gap-1.5 rounded-[20px] px-1.5 pb-3 pt-3.5 text-center text-[12.5px] font-semibold ${here ? "bg-[#34c759]/20 text-[#1d6b31] dark:text-[#4ade80]" : "bg-white/55 dark:bg-white/[0.09] dark:shadow-[inset_0_0_0_.5px_rgba(255,255,255,.12)]"}`}>
                    <it.Icon className="h-5 w-5 text-[#248a3d] dark:text-[#4ade80]" />{it.label}
                    {it.count ? <span className="absolute right-3 top-2 grid h-[18px] min-w-[18px] place-items-center rounded-full bg-[#ff3b30] px-1 text-[11px] font-semibold text-white">{it.count > 99 ? "99+" : it.count}</span> : null}
                  </Link>
                );
              })}
              <SheetBtn Icon={a.dark ? Sun : Moon} label={a.dark ? "Light mode" : "Dark mode"} onClick={a.onToggleDark} />
              <SheetBtn Icon={KeyRound} label="Account" onClick={() => close(a.onAccount)} />
              <SheetBtn Icon={Settings2} label="Setup wizard" onClick={() => close(a.onSetup)} />
              {a.showInstall && <SheetBtn Icon={Download} label="Install app" onClick={() => close(a.onInstall)} />}
              <SheetBtn Icon={SignOut} label="Sign out" onClick={() => close(a.onLogout)} />
            </div>
          </div>
        </>
      )}
      <div ref={bar} className="fixed inset-x-3 bottom-[calc(10px+env(safe-area-inset-bottom))] z-50 flex items-center gap-2.5">
        <nav aria-label="Pages" className={`relative flex h-16 flex-1 rounded-[32px] p-[5px] ${glass}`}>
          <span ref={pill} aria-hidden className="absolute bottom-[5px] left-[5px] top-[5px] w-[calc((100%-10px)/5)] rounded-[27px] bg-[#34c759]/[0.17] dark:bg-[#4ade80]/[0.16]" style={{ opacity: 0 }} />
          {main.map((it, i) => {
            const here = active === i;
            return (
              <Link key={it.to} to={it.to} ref={(el) => { tabs.current[i] = el; }} aria-current={isOn(path, it) ? "page" : undefined}
                onClick={() => { if (more) setMore(false); }} className={`${tab} ${here ? on : off}`}>
                <it.Icon className="h-[23px] w-[23px]" />{short(it.label)}
                {it.count ? dot(it.count) : null}
                {it.live && !here ? <span aria-label="Live now" className="absolute left-[calc(50%+8px)] top-2 h-2 w-2 rounded-full bg-[#34c759] shadow-[0_0_0_3px_rgba(52,199,89,.25)]" /> : null}
              </Link>
            );
          })}
          <button type="button" ref={(el) => { tabs.current[main.length] = el; }} onClick={() => (more ? close() : setMore(true))} aria-expanded={more} aria-haspopup="menu"
            className={`${tab} ${active === main.length ? on : off}`}>
            {more ? <X className="h-[23px] w-[23px]" /> : <MoreDots className="h-[23px] w-[23px]" />}More
            {!more && restCount > 0 ? dot(restCount) : null}
          </button>
        </nav>
        <button ref={orb} type="button" onClick={tapOrb} aria-label={`Ask ${ai}`}
          className="h-16 w-16 flex-none rounded-full bg-[#06140f] p-0 shadow-[0_8px_24px_rgba(52,199,89,.5)] ring-[.5px] ring-white/40">
          <img src="/nova-orb-green.webp" alt="" className="h-full w-full rounded-full" />
        </button>
      </div>
    </div>
  );
}

function MoreDots({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" className={className} aria-hidden="true">
      <circle cx="5.5" cy="12" r="1.9" fill="currentColor" /><circle cx="12" cy="12" r="1.9" fill="currentColor" /><circle cx="18.5" cy="12" r="1.9" fill="currentColor" />
    </svg>
  );
}

/** Nova's orb, sized like an icon (on phones Nova opens from the More menu). */
function NovaOrb({ className }: { className?: string }) {
  return <img src="/nova-orb-green.webp" alt="" className={`${className ?? ""} rounded-full`} />;
}

function SheetBtn({ Icon, label, onClick }: { Icon: (p: { className?: string }) => React.ReactNode; label: string; onClick: () => void }) {
  return (
    <button type="button" role="menuitem" onClick={onClick}
      className="more-tile flex flex-col items-center gap-1.5 rounded-[20px] bg-white/55 px-1.5 pb-3 pt-3.5 text-center text-[12.5px] font-semibold dark:bg-white/[0.09] dark:shadow-[inset_0_0_0_.5px_rgba(255,255,255,.12)]">
      <Icon className="h-5 w-5 text-[#248a3d] dark:text-[#4ade80]" />{label}
    </button>
  );
}
