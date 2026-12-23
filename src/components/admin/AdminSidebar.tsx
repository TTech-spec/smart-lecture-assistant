import { Link, useLocation } from "@tanstack/react-router";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  BookOpen, Check, ClipboardList, Download, Flag, Home, KeyRound, Link2, LogOut, MessageSquareText, Moon,
  MoreHorizontal, Radio, ScanFace, Settings2, SlidersHorizontal, Sun, Users, X } from "lucide-react";
import { countReports } from "@/lib/reports-server";
import { countFaceHelp } from "@/lib/face-help-server";
import { supabase } from "@/lib/supabase";
import { activeFlags, isLinkValid, type AttendanceLink, type AttendanceRecord } from "@/lib/attendance-store";

type Item = { to: string; label: string; Icon: typeof Home; exact?: boolean; count?: number; live?: boolean; main?: boolean };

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

  return [
    { to: "/admin", label: "Home", Icon: Home, exact: true, main: true },
    { to: "/admin/live", label: "Live session", Icon: Radio, live, main: true },
    { to: "/admin/review", label: "To review", Icon: Flag, count: reviewCount, main: true },
    { to: "/admin/records", label: "Records", Icon: ClipboardList },
    { to: "/admin/students", label: "Students", Icon: Users, main: true },
    { to: "/admin/face-help", label: "Face help", Icon: ScanFace, count: faceWaiting },
    { to: "/admin/links", label: "Links", Icon: Link2 },
    { to: "/admin/reports", label: "Reports", Icon: MessageSquareText, count: newReports },
    { to: "/admin/materials", label: "Materials", Icon: BookOpen },
    { to: "/admin/manage", label: "Tests & settings", Icon: SlidersHorizontal },
  ];
}

const isOn = (path: string, it: Item) => it.exact ? path.replace(/\/$/, "") === it.to : path === it.to || path.startsWith(it.to + "/");

function Badge({ it, ring }: { it: Item; ring: string }) {
  if (it.count && it.count > 0) {
    return <span data-testid={it.to === "/admin/face-help" ? "fh-badge" : undefined}
      className={`absolute right-1 top-1 grid h-[17px] min-w-[17px] place-items-center rounded-full bg-[#e5484d] px-1 text-[10.5px] font-semibold leading-none text-white shadow-[0_0_0_2px_var(--ring-c)]`}
      style={{ ["--ring-c" as string]: ring }}>{it.count > 99 ? "99+" : it.count}</span>;
  }
  if (it.live) return <span aria-label="Live now" className="absolute right-2 top-2 h-2.5 w-2.5 rounded-full bg-[#34d399] shadow-[0_0_0_2px_var(--ring-c),0_0_10px_#34d399]" style={{ ["--ring-c" as string]: ring }} />;
  return null;
}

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
 * The lecturer's menu: a floating dark rail of icons on computers and a floating
 * bottom bar on phones (Home, Live, To review, Students, and More for the rest).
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
      <Rail items={items} path={path} initials={initials} email={email} {...a} />
      <BottomBar items={items} path={path} {...a} />
    </>
  );
}

const RAIL = "#15161c";

function Rail({ items, path, initials, email, ...a }: Actions & { items: Item[]; path: string; initials: string; email: string | null }) {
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
  const tip = "pointer-events-none absolute left-[58px] top-1/2 z-50 -translate-y-1/2 whitespace-nowrap rounded-[9px] bg-[#15161c] px-2.5 py-1 text-[13px] font-medium text-white opacity-0 shadow-lg transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100 dark:bg-[#2a2c38]";
  return (
    <aside aria-label="Menu" className="fixed bottom-[18px] left-[18px] top-[18px] z-40 hidden w-[72px] flex-col items-center gap-1 rounded-[28px] py-3.5 bg-[#15161c] shadow-[0_18px_40px_-24px_rgba(0,0,0,.6)] lg:flex dark:bg-[#1d1e27]">
      <Link to="/admin" aria-label="Attendly home" className="mb-3 grid h-11 w-11 shrink-0 place-items-center rounded-full bg-[#ffffff] text-[#15161c]">
        <Check className="h-5 w-5" strokeWidth={2.8} />
      </Link>
      <nav className="flex flex-col items-center gap-1" aria-label="Pages">
        {items.map((it) => {
          const on = isOn(path, it);
          return (
            <Link key={it.to} to={it.to} aria-label={it.label} aria-current={on ? "page" : undefined}
              className={`group relative grid h-[46px] w-12 place-items-center rounded-2xl transition-colors [@media(max-height:780px)]:h-10 ${on ? "bg-[#12b886] text-white shadow-[0_8px_20px_-6px_#12b886] dark:bg-[#34d399] dark:text-[#06201a]" : "text-[#9a9cab] hover:text-white"}`}>
              <it.Icon className="h-[19px] w-[19px]" strokeWidth={1.9} />
              <Badge it={it} ring={RAIL} />
              <span className={tip}>{it.label}</span>
            </Link>
          );
        })}
      </nav>
      <div className="mt-auto flex flex-col items-center gap-1">
        <button type="button" onClick={a.onToggleDark} aria-label={a.dark ? "Switch to light mode" : "Switch to dark mode"}
          className="group relative grid h-[46px] w-12 place-items-center rounded-2xl text-[#9a9cab] transition-colors hover:text-white [@media(max-height:780px)]:h-10">
          {a.dark ? <Sun className="h-[19px] w-[19px]" /> : <Moon className="h-[19px] w-[19px]" />}
          <span className={tip}>{a.dark ? "Light mode" : "Dark mode"}</span>
        </button>
        <div ref={box} className="relative">
          <button type="button" onClick={() => setMenu((m) => !m)} aria-label="Your account" aria-expanded={menu} title={email ?? undefined}
            className="mt-1 grid h-10 w-10 place-items-center rounded-full bg-[#12b886]/20 text-xs font-semibold text-[#4fd8a8] ring-1 ring-white/10 hover:ring-[#4fd8a8]/60">
            {initials}
          </button>
          {menu && (
            <div role="menu" className="absolute bottom-0 left-[60px] z-50 w-64 rounded-[22px] bg-card p-2 text-foreground shadow-[0_18px_50px_-12px_rgba(0,0,0,.35)] ring-1 ring-black/5">
              <p className="truncate px-3 pb-2 pt-1.5 text-[13px] text-muted-foreground">{email ?? "Signed in"}</p>
              <MenuItem Icon={KeyRound} label="Email & password" onClick={() => { setMenu(false); a.onAccount?.(); }} />
              <MenuItem Icon={Settings2} label="Setup wizard" onClick={() => { setMenu(false); a.onSetup(); }} />
              {a.showInstall && <MenuItem Icon={Download} label="Install app" onClick={() => { setMenu(false); a.onInstall(); }} />}
              <MenuItem Icon={LogOut} label="Sign out" onClick={() => { setMenu(false); a.onLogout(); }} />
            </div>
          )}
        </div>
      </div>
    </aside>
  );
}

function MenuItem({ Icon, label, onClick }: { Icon: typeof Home; label: string; onClick: () => void }) {
  return (
    <button type="button" role="menuitem" onClick={onClick}
      className="flex w-full items-center gap-3 rounded-[14px] px-3 py-2.5 text-left text-[14.5px] hover:bg-secondary">
      <Icon className="h-[18px] w-[18px] text-muted-foreground" /> {label}
    </button>
  );
}

function BottomBar({ items, path, ...a }: Actions & { items: Item[]; path: string }) {
  const [more, setMore] = useState(false);
  useEffect(() => { setMore(false); }, [path]);
  const rest = items.filter((i) => !i.main);
  const restCount = rest.reduce((n, i) => n + (i.count ?? 0), 0);
  const restOn = rest.some((i) => isOn(path, i));
  const btn = "relative grid h-12 w-[52px] place-items-center rounded-[18px] transition-colors";
  return (
    <div className="lg:hidden">
      {more && (
        <>
          <button type="button" aria-label="Close menu" onClick={() => setMore(false)} className="fixed inset-0 z-40 bg-black/35" />
          <div role="menu" aria-label="More pages" className="fixed inset-x-3 bottom-[calc(84px+env(safe-area-inset-bottom))] z-50 grid grid-cols-3 gap-1.5 rounded-[26px] bg-card p-2.5 text-foreground shadow-[0_18px_50px_-12px_rgba(0,0,0,.45)] animate-in fade-in slide-in-from-bottom-3 duration-200">
            {rest.map((it) => {
              const on = isOn(path, it);
              return (
                <Link key={it.to} to={it.to} role="menuitem" onClick={() => setMore(false)}
                  className={`relative flex flex-col items-center gap-1.5 rounded-[18px] px-1.5 pb-3 pt-3.5 text-center text-[12.5px] ${on ? "bg-primary text-primary-foreground" : "bg-secondary"}`}>
                  <it.Icon className="h-5 w-5" strokeWidth={1.9} />{it.label}
                  {it.count ? <span className="absolute right-3 top-2 grid h-[17px] min-w-[17px] place-items-center rounded-full bg-[#e5484d] px-1 text-[10.5px] font-semibold text-white">{it.count}</span> : null}
                </Link>
              );
            })}
            <SheetBtn Icon={a.dark ? Sun : Moon} label={a.dark ? "Light mode" : "Dark mode"} onClick={a.onToggleDark} />
            <SheetBtn Icon={KeyRound} label="Account" onClick={() => { setMore(false); a.onAccount?.(); }} />
            <SheetBtn Icon={Settings2} label="Setup wizard" onClick={() => { setMore(false); a.onSetup(); }} />
            {a.showInstall && <SheetBtn Icon={Download} label="Install app" onClick={() => { setMore(false); a.onInstall(); }} />}
            <SheetBtn Icon={LogOut} label="Sign out" onClick={() => { setMore(false); a.onLogout(); }} />
          </div>
        </>
      )}
      <nav aria-label="Pages" className="fixed bottom-[calc(10px+env(safe-area-inset-bottom))] left-1/2 z-50 flex h-16 -translate-x-1/2 items-center gap-0.5 rounded-[24px] bg-[#15161c] px-2 shadow-[0_14px_34px_-12px_rgba(0,0,0,.5)] dark:bg-[#1d1e27]">
        {items.filter((i) => i.main).map((it) => {
          const on = isOn(path, it);
          return (
            <Link key={it.to} to={it.to} aria-label={it.label} aria-current={on ? "page" : undefined}
              className={`${btn} ${on ? "bg-[#12b886] text-white dark:bg-[#34d399] dark:text-[#06201a]" : "text-[#9a9cab]"}`}>
              <it.Icon className="h-5 w-5" strokeWidth={1.9} />
              <Badge it={it} ring={on ? "#12b886" : RAIL} />
            </Link>
          );
        })}
        <button type="button" onClick={() => setMore((m) => !m)} aria-label="More pages" aria-expanded={more}
          className={`${btn} ${restOn || more ? "bg-[#12b886] text-white dark:bg-[#34d399] dark:text-[#06201a]" : "text-[#9a9cab]"}`}>
          {more ? <X className="h-5 w-5" /> : <MoreHorizontal className="h-5 w-5" strokeWidth={2.4} />}
          {!more && restCount > 0 && <span className="absolute right-1 top-1 grid h-[17px] min-w-[17px] place-items-center rounded-full bg-[#e5484d] px-1 text-[10.5px] font-semibold text-white shadow-[0_0_0_2px_#15161c]">{restCount > 99 ? "99+" : restCount}</span>}
        </button>
      </nav>
    </div>
  );
}

function SheetBtn({ Icon, label, onClick }: { Icon: typeof Home; label: string; onClick: () => void }) {
  return (
    <button type="button" role="menuitem" onClick={onClick}
      className="flex flex-col items-center gap-1.5 rounded-[18px] bg-secondary px-1.5 pb-3 pt-3.5 text-center text-[12.5px]">
      <Icon className="h-5 w-5" strokeWidth={1.9} />{label}
    </button>
  );
}
