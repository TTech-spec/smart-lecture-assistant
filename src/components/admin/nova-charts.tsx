import type { ReactNode } from "react";
import { motion } from "framer-motion";
import {
  Area, AreaChart, Bar, BarChart, Cell, LabelList, Pie, PieChart, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis,
} from "recharts";

/* Apple-style dark dashboard pieces for Nova's answers (Health / Screen Time feel). */

export const C = { green: "#30d158", orange: "#ff9f0a", red: "#ff453a", blue: "#0a84ff", muted: "#a1a1a6", text: "#f4f4f4" };
const AXIS = { fontSize: 11, fill: C.muted };
const GRID = "rgba(255,255,255,0.08)";
const anim = (reduce: boolean) => ({ isAnimationActive: !reduce, animationDuration: 700, animationEasing: "ease-out" as const });

/** Cards fade up 0.4s, 60ms apart; nothing moves when motion is reduced. */
export const fadeUp = (reduce: boolean, i: number) => (reduce
  ? { initial: false as const }
  : { initial: { opacity: 0, y: 14 }, animate: { opacity: 1, y: 0 }, transition: { duration: 0.4, ease: [0.2, 0.8, 0.2, 1] as const, delay: i * 0.06 } });

export function Card({ title, sub, reduce, i, className = "", children }: {
  title?: string; sub?: string; reduce: boolean; i: number; className?: string; children: ReactNode;
}) {
  return (
    <motion.section {...fadeUp(reduce, i)} className={`min-w-0 rounded-[22px] bg-white/[0.06] p-5 ring-1 ring-inset ring-white/[0.08] sm:p-6 ${className}`}>
      {title && <h2 className="font-display text-[15px] font-semibold text-[#f4f4f4]">{title}</h2>}
      {sub && <p className="mt-0.5 text-[13px] text-[#a1a1a6]">{sub}</p>}
      {children}
    </motion.section>
  );
}

export function Tile({ label, value, unit, tone = C.text, caption, spark, sparkTone, reduce, i }: {
  label: string; value: string | number; unit?: string; tone?: string; caption?: ReactNode;
  spark?: number[]; sparkTone?: string; reduce: boolean; i: number;
}) {
  return (
    <motion.section {...fadeUp(reduce, i)} className="flex min-w-0 flex-col rounded-[22px] bg-white/[0.06] p-5 ring-1 ring-inset ring-white/[0.08] sm:p-6">
      <p className="text-[13px] font-medium leading-snug text-[#a1a1a6]">{label}</p>
      <p className="mt-2 font-display text-[44px] font-semibold leading-none tracking-[-0.02em] tabular-nums sm:text-[52px]" style={{ color: tone }}>
        {value}{unit && <span className="ml-0.5 text-[24px] font-medium text-[#a1a1a6] sm:text-[28px]">{unit}</span>}
      </p>
      <div className="mt-auto pt-3">
        {spark && spark.length > 1 && <Sparkline data={spark} tone={sparkTone ?? tone} reduce={reduce} />}
        {caption && <p className="mt-1 text-[12.5px] leading-snug text-[#a1a1a6]">{caption}</p>}
      </div>
    </motion.section>
  );
}

function Sparkline({ data, tone, reduce }: { data: number[]; tone: string; reduce: boolean }) {
  const id = `spark-${tone.slice(1)}`;
  return (
    <div className="h-8" aria-hidden>
      <ResponsiveContainer width="100%" height="100%">
        <AreaChart data={data.map((v, k) => ({ k, v }))} margin={{ top: 2, right: 0, bottom: 2, left: 0 }}>
          <defs>
            <linearGradient id={id} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor={tone} stopOpacity={0.35} />
              <stop offset="100%" stopColor={tone} stopOpacity={0} />
            </linearGradient>
          </defs>
          <YAxis hide domain={["dataMin", "dataMax"]} />
          <Area type="monotone" dataKey="v" stroke={tone} strokeWidth={1.5} fill={`url(#${id})`} dot={false} {...anim(reduce)} />
        </AreaChart>
      </ResponsiveContainer>
    </div>
  );
}

type TipProps = { active?: boolean; payload?: { payload: { full: string } & Record<string, unknown> }[]; fmt: (p: Record<string, unknown>) => string };
function Tip({ active, payload, fmt }: TipProps) {
  if (!active || !payload?.length) return null;
  const p = payload[0].payload;
  return (
    <div className="rounded-full bg-[#1c1c1e]/95 px-3 py-1.5 text-[12.5px] shadow-lg ring-1 ring-white/10 backdrop-blur">
      <span className="text-[#a1a1a6]">{p.full}</span> <span className="font-semibold tabular-nums text-[#f4f4f4]">{fmt(p)}</span>
    </div>
  );
}

export type ClassPoint = { id: string; short: string; full: string; present: number; absent: number; worst: boolean };

/** Present % per class: a smooth green line with a fading fill and the 75% line. */
export function TrendChart({ data, reduce }: { data: ClassPoint[]; reduce: boolean }) {
  return (
    <div className="mt-4 h-[220px] sm:h-[240px]" role="img"
      aria-label={data.map((d) => `${d.full}: ${d.present}% present`).join(", ")}>
      <ResponsiveContainer width="100%" height="100%">
        <AreaChart data={data} margin={{ top: 8, right: 8, bottom: 0, left: -18 }}>
          <defs>
            <linearGradient id="nova-trend" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor={C.green} stopOpacity={0.32} />
              <stop offset="100%" stopColor={C.green} stopOpacity={0} />
            </linearGradient>
          </defs>
          {[25, 50, 100].map((y) => <ReferenceLine key={y} y={y} stroke={GRID} />)}
          <XAxis dataKey="short" tick={AXIS} tickLine={false} axisLine={false} interval="preserveStartEnd" minTickGap={12} dy={6} />
          <YAxis domain={[0, 100]} ticks={[0, 25, 50, 75, 100]} tick={AXIS} tickLine={false} axisLine={false} tickFormatter={(v) => `${v}%`} />
          <ReferenceLine y={75} stroke={C.orange} strokeOpacity={0.7} strokeDasharray="4 4"
            label={{ value: "75% line", position: "insideTopRight", fill: C.orange, fontSize: 11 }} />
          <Tooltip cursor={{ stroke: "rgba(255,255,255,0.2)", strokeWidth: 1 }} content={<Tip fmt={(p) => `${p.present}%`} />} />
          <Area type="monotone" dataKey="present" stroke={C.green} strokeWidth={2} fill="url(#nova-trend)"
            dot={false} activeDot={{ r: 4, fill: C.green, stroke: "#06140f", strokeWidth: 2 }} {...anim(reduce)} />
        </AreaChart>
      </ResponsiveContainer>
    </div>
  );
}

/** Students away at each class, the worst one in orange. */
export function AbsentBars({ data, reduce }: { data: ClassPoint[]; reduce: boolean }) {
  return (
    <div className="mt-4 h-[220px] sm:h-[240px]" role="img"
      aria-label={data.map((d) => `${d.full}: ${d.absent} absent`).join(", ")}>
      <ResponsiveContainer width="100%" height="100%">
        <BarChart data={data} margin={{ top: 20, right: 4, bottom: 0, left: 4 }} barCategoryGap="22%">
          <XAxis dataKey="short" tick={AXIS} tickLine={false} axisLine={{ stroke: GRID }} interval="preserveStartEnd" minTickGap={8} dy={6} />
          <YAxis hide allowDecimals={false} domain={[0, (max: number) => Math.max(1, max)]} />
          <Tooltip cursor={{ fill: "rgba(255,255,255,0.05)" }} content={<Tip fmt={(p) => `${p.absent} away`} />} />
          <Bar dataKey="absent" radius={[6, 6, 0, 0]} maxBarSize={44} minPointSize={3} {...anim(reduce)}>
            {data.map((d) => <Cell key={d.id} fill={d.worst ? C.orange : C.green} fillOpacity={d.worst ? 1 : 0.55} />)}
            <LabelList dataKey="absent" position="top" fill={C.text} fontSize={11} fontWeight={600} />
          </Bar>
        </BarChart>
      </ResponsiveContainer>
    </div>
  );
}

export type Band = { name: string; value: number; color: string };

/** Students by attendance band, the total in the middle and the legend beside it. */
export function MixDonut({ bands, reduce }: { bands: Band[]; reduce: boolean }) {
  const total = bands.reduce((a, b) => a + b.value, 0);
  const shown = bands.filter((b) => b.value > 0);
  return (
    <div className="mt-4 flex flex-col items-center gap-4 sm:flex-row lg:flex-col xl:flex-row">
      <div className="relative h-[148px] w-[148px] shrink-0" role="img"
        aria-label={bands.map((b) => `${b.name}: ${b.value}`).join(", ")}>
        <ResponsiveContainer width="100%" height="100%">
          <PieChart>
            <Pie data={shown.length ? shown : [{ name: "none", value: 1, color: "rgba(255,255,255,0.1)" }]} dataKey="value"
              innerRadius="72%" outerRadius="100%" paddingAngle={shown.length > 1 ? 2 : 0} cornerRadius={4}
              startAngle={90} endAngle={-270} stroke="none" {...anim(reduce)}>
              {(shown.length ? shown : [{ name: "none", color: "rgba(255,255,255,0.1)" }]).map((b) => <Cell key={b.name} fill={b.color} />)}
            </Pie>
          </PieChart>
        </ResponsiveContainer>
        <div className="pointer-events-none absolute inset-0 grid place-items-center text-center">
          <div>
            <p className="font-display text-[34px] font-semibold leading-none tabular-nums text-[#f4f4f4]">{total}</p>
            <p className="mt-1 text-[12px] text-[#a1a1a6]">student{total === 1 ? "" : "s"}</p>
          </div>
        </div>
      </div>
      <ul className="w-full min-w-0 flex-1">
        {bands.map((b, k) => (
          <li key={b.name} className={`flex items-center gap-2.5 py-2.5 text-[15px] ${k < bands.length - 1 ? "border-b border-white/[0.08]" : ""}`}>
            <span className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ background: b.color }} />
            <span className="min-w-0 flex-1 whitespace-nowrap text-[#f4f4f4]">{b.name}</span>
            <span className="font-semibold tabular-nums text-[#f4f4f4]">{b.value}</span>
            <span className="w-9 text-right text-[13px] tabular-nums text-[#a1a1a6]">{total ? Math.round((b.value / total) * 100) : 0}%</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** A thin inline attendance bar, coloured by band. */
export function PctBar({ pct, reduce, delay = 0 }: { pct: number; reduce: boolean; delay?: number }) {
  const tone = bandColor(pct);
  return (
    <div className="h-1.5 w-full overflow-hidden rounded-full bg-white/[0.1]">
      <motion.div className="h-full rounded-full" style={{ background: tone, ...(reduce ? { width: `${pct}%` } : {}) }}
        initial={reduce ? false : { width: 0 }} animate={{ width: `${pct}%` }}
        transition={{ duration: 0.7, ease: [0.2, 0.8, 0.2, 1], delay }} />
    </div>
  );
}

export const bandColor = (pct: number) => (pct >= 75 ? C.green : pct >= 50 ? C.orange : C.red);

export function bandsOf(pcts: number[]): Band[] {
  return [
    { name: "75–100%", value: pcts.filter((p) => p >= 75).length, color: C.green },
    { name: "50–74%", value: pcts.filter((p) => p >= 50 && p < 75).length, color: C.orange },
    { name: "Under 50%", value: pcts.filter((p) => p < 50).length, color: C.red },
  ];
}
