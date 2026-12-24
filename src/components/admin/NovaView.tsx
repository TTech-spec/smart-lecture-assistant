import { useState } from "react";
import { motion, useReducedMotion } from "framer-motion";
import { Download } from "lucide-react";
import { Bar, BarChart, CartesianGrid, Cell, Line, LineChart, Pie, PieChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { FIELD_LABELS, type NovaView as View, type ViewResult, type ViewRow } from "@/lib/nova-view";

const GREEN = "#30d158", ORANGE = "#ff9f0a", RED = "#ff453a", BLUE = "#0a84ff";
const PIE = [GREEN, BLUE, ORANGE, RED, "#bf5af2", "#64d2ff", "#8e8e93"];
const SHOWN = 100;
const AXIS = { fontSize: 11, fill: "#a1a1a6" };
const TIP = {
  contentStyle: { background: "#1c1c1e", border: "none", borderRadius: 12, color: "#f5f5f7", fontSize: 13, boxShadow: "0 8px 24px rgba(0,0,0,.4)" },
  itemStyle: { color: "#f5f5f7" }, labelStyle: { color: "#a1a1a6" }, cursor: { fill: "rgba(255,255,255,0.06)" },
};

const isDay = (s: string) => /^\d{4}-\d{2}-\d{2}/.test(s);
const shortDate = (s: string) => new Date(s).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "2-digit" });
const label = (f: string) => FIELD_LABELS[f] ?? f;

/** How one value reads on screen and in the spreadsheet. */
export function showValue(field: string, v: ViewRow[string]): string {
  if (v === null || v === undefined || v === "") return "—";
  if (typeof v === "boolean") return v ? "Yes" : "No";
  if (field === "source") return v === "imported" ? "Added by you" : v === "registered" ? "Signed up" : String(v);
  if (field === "status" && v === "reset_requested") return "Asked for a reset";
  if (typeof v === "string" && isDay(v) && /At$|^expiresAt$/.test(field)) return shortDate(v);
  if (typeof v === "number") return v.toLocaleString("en-GB");
  return String(v);
}

function saveCsv(view: View, columns: string[], rows: ViewRow[]) {
  const cell = (v: string) => (/[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
  const lines = [columns.map(label), ...rows.map((r) => columns.map((c) => showValue(c, r[c])))];
  const blob = new Blob(["\uFEFF" + lines.map((l) => l.map(cell).join(",")).join("\r\n")], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url; a.download = `${view.title.replace(/[^\w -]+/g, "").trim().replace(/\s+/g, "-") || "nova"}.csv`;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

/** An answer screen Nova planned, drawn on the dark Nova page in a calm, Apple-like style. */
export function NovaView({ view, result, caption }: { view: View; result: ViewResult; caption?: string }) {
  const reduce = useReducedMotion();
  const [all, setAll] = useState(false);
  const count = result.kind === "rows" ? result.total : result.kind === "groups" ? result.groups.length : null;
  const empty = result.kind === "rows" ? result.rows.length === 0 : result.kind === "groups" ? result.groups.length === 0 : false;
  const fade = reduce ? { initial: false as const } : { initial: { opacity: 0, y: 14 }, animate: { opacity: 1, y: 0 }, transition: { duration: 0.45, ease: [0.2, 0.8, 0.2, 1] as const } };
  const tabular = result.kind === "rows" && (view.display === "table" || view.display === "list");

  return (
    <motion.section {...fade} className="min-w-0 rounded-[22px] bg-white/[0.06] p-5 md:p-6" aria-label={view.title}>
      {caption && <p className="mb-3 text-[15px] leading-relaxed text-[#f5f5f7]/90">{caption}</p>}
      <header className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 className="text-[17px] font-semibold tracking-[-0.01em] text-[#f5f5f7]">{view.title}</h2>
          {view.subtitle && <p className="mt-0.5 text-[13px] text-[#a1a1a6]">{view.subtitle}</p>}
        </div>
        {count !== null && <span className="shrink-0 rounded-full bg-white/[0.1] px-2.5 py-1 text-[12px] font-semibold tabular-nums text-[#f5f5f7]">{count.toLocaleString("en-GB")}</span>}
      </header>

      <div className="mt-4">
        {empty ? (
          <p className="py-8 text-center text-[15px] text-[#a1a1a6]">Nothing matches that yet.</p>
        ) : result.kind === "number" ? (
          <p className="font-display py-4 text-[56px] font-semibold leading-none tracking-[-0.02em] tabular-nums text-[#f5f5f7]">{result.value.toLocaleString("en-GB")}</p>
        ) : result.kind === "groups" ? (
          view.display === "table" || view.display === "list"
            ? <RowsTable columns={["label", "value"]} heads={[label(result.groupBy), view.metric && view.metric !== "count" ? `${view.metric === "avg" ? "Average" : "Total"}${view.metricField ? ` ${label(view.metricField).toLowerCase()}` : ""}` : "Count"]}
                rows={result.groups.map((g) => ({ label: isDay(g.label) ? shortDate(g.label) : showValue(result.groupBy, g.label), value: g.value }))} limit={all ? Infinity : SHOWN} />
            : <GroupChart display={view.display} groups={result.groups.map((g) => ({ ...g, label: isDay(g.label) ? g.label : showValue(result.groupBy, g.label) }))} />
        ) : view.display === "list" ? (
          <ul className="divide-y divide-white/[0.08]">
            {result.rows.slice(0, all ? undefined : SHOWN).map((r, i) => {
              const [first, ...rest] = result.columns;
              return (
                <li key={i} className="py-2.5">
                  <p className="truncate text-[15px] text-[#f5f5f7]">{showValue(first, r[first])}</p>
                  {rest.length > 0 && <p className="truncate text-[13px] text-[#a1a1a6]">{rest.map((c) => showValue(c, r[c])).join(" · ")}</p>}
                </li>
              );
            })}
          </ul>
        ) : (
          <RowsTable columns={result.columns} heads={result.columns.map(label)} rows={result.rows} limit={all ? Infinity : SHOWN} />
        )}
      </div>

      {(tabular || result.notes.length > 0 || (result.kind === "rows" && result.rows.length > SHOWN && !all)) && (
        <footer className="mt-4 flex flex-wrap items-center gap-2">
          {result.kind === "rows" && result.rows.length > SHOWN && !all && (
            <button type="button" onClick={() => setAll(true)} className="h-9 rounded-full bg-white/[0.1] px-4 text-[14px] font-semibold text-[#f5f5f7]">Show all {result.rows.length.toLocaleString("en-GB")}</button>
          )}
          {tabular && result.kind === "rows" && result.rows.length > 0 && (
            <button type="button" onClick={() => saveCsv(view, result.columns, result.rows)} className="inline-flex h-9 items-center gap-1.5 rounded-full bg-[#30d158] px-4 text-[14px] font-semibold text-[#06140f]">
              <Download className="h-4 w-4" /> Save for Excel
            </button>
          )}
          {result.notes.length > 0 && <p className="w-full text-[12px] text-[#a1a1a6]">{result.notes.join(" ")}</p>}
        </footer>
      )}
    </motion.section>
  );
}

function RowsTable({ columns, heads, rows, limit }: { columns: string[]; heads: string[]; rows: ViewRow[]; limit: number }) {
  return (
    <div className="-mx-5 max-h-[60vh] overflow-auto px-5 md:-mx-6 md:px-6">
      <table className="w-full min-w-max border-collapse text-left">
        <thead>
          <tr>
            {heads.map((h, i) => (
              <th key={i} scope="col" className="sticky top-0 whitespace-nowrap border-b border-white/[0.08] bg-[#13201b] py-2 pr-5 text-[12px] font-medium text-[#a1a1a6]">{h}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.slice(0, limit).map((r, i) => (
            <tr key={i} className="border-b border-white/[0.08] last:border-0">
              {columns.map((c) => <td key={c} className="whitespace-nowrap py-2.5 pr-5 text-[15px] tabular-nums text-[#f5f5f7]">{showValue(c, r[c])}</td>)}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function GroupChart({ display, groups }: { display: View["display"]; groups: { label: string; value: number }[] }) {
  const data = groups.map((g) => ({ name: isDay(g.label) ? shortDate(g.label) : g.label, value: g.value }));
  if (display === "pie") {
    const top = data.length > 6 ? [...data.slice(0, 6), { name: "Other", value: data.slice(6).reduce((a, d) => a + d.value, 0) }] : data;
    return (
      <div className="flex flex-col items-center gap-4 md:flex-row">
        <div className="h-[220px] w-full max-w-[260px]">
          <ResponsiveContainer>
            <PieChart>
              <Pie data={top} dataKey="value" nameKey="name" innerRadius="58%" outerRadius="92%" paddingAngle={2} stroke="none">
                {top.map((_, i) => <Cell key={i} fill={PIE[i % PIE.length]} />)}
              </Pie>
              <Tooltip {...TIP} />
            </PieChart>
          </ResponsiveContainer>
        </div>
        <ul className="w-full max-w-[320px] space-y-1.5">
          {top.map((d, i) => (
            <li key={d.name} className="flex items-center gap-2 text-[14px] text-[#f5f5f7]">
              <span className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ background: PIE[i % PIE.length] }} />
              <span className="min-w-0 flex-1 truncate">{d.name}</span>
              <span className="tabular-nums text-[#a1a1a6]">{d.value.toLocaleString("en-GB")}</span>
            </li>
          ))}
        </ul>
      </div>
    );
  }
  return (
    <div className="h-[260px] w-full">
      <ResponsiveContainer>
        {display === "line" ? (
          <LineChart data={data} margin={{ top: 8, right: 8, bottom: 0, left: -18 }}>
            <CartesianGrid vertical={false} stroke="rgba(255,255,255,0.08)" />
            <XAxis dataKey="name" tick={AXIS} axisLine={false} tickLine={false} minTickGap={16} />
            <YAxis tick={AXIS} axisLine={false} tickLine={false} allowDecimals={false} />
            <Tooltip {...TIP} cursor={{ stroke: "rgba(255,255,255,0.2)" }} />
            <Line type="monotone" dataKey="value" name="Value" stroke={GREEN} strokeWidth={2.5} dot={data.length <= 31 ? { r: 3, fill: GREEN, stroke: "none" } : false} />
          </LineChart>
        ) : (
          <BarChart data={data} barCategoryGap="22%" margin={{ top: 8, right: 8, bottom: 0, left: -18 }}>
            <CartesianGrid vertical={false} stroke="rgba(255,255,255,0.08)" />
            <XAxis dataKey="name" tick={AXIS} axisLine={false} tickLine={false} interval="preserveStartEnd" minTickGap={8} />
            <YAxis tick={AXIS} axisLine={false} tickLine={false} allowDecimals={false} />
            <Tooltip {...TIP} />
            <Bar dataKey="value" name="Value" fill={GREEN} radius={[8, 8, 0, 0]} maxBarSize={72} />
          </BarChart>
        )}
      </ResponsiveContainer>
    </div>
  );
}
