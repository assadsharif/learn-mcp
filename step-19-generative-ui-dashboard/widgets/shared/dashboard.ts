// Reads a show_dashboard result, checked by hand like the other widgets'
// data (see orders.ts for why). One panel in a shape this widget doesn't
// know becomes an error panel, so the others still show. Pure functions,
// tested in test/node/widget-dashboard.test.ts.
import type { Bar } from "./chart.ts";
import { formatCount, formatRupees } from "./format.ts";
import { type Report, readToolResult } from "./task-status.ts";

export type Panel =
  | { kind: "kpis"; title: string; cards: { title: string; value: string; change: number | null; note?: string }[] }
  | { kind: "chart"; title: string; note?: string; layout: "time" | "ranked"; of: string; bars: Bar[] }
  | { kind: "table"; title: string; empty: string; columns: { label: string; numeric: boolean }[]; rows: string[][] }
  | { kind: "report"; title: string; reports: Report[] }
  | { kind: "error"; title: string; message: string };

export interface Dashboard {
  label: string;
  from: string;
  to: string;
  panels: Panel[];
}

type Fields = Record<string, unknown>;
const isFields = (v: unknown): v is Fields => typeof v === "object" && v !== null && !Array.isArray(v);
const isString = (v: unknown): v is string => typeof v === "string";
const isNumber = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

// Each item through `read`; null if any isn't as expected.
function readAll<T>(list: unknown, read: (item: Fields) => T | null): T[] | null {
  if (!Array.isArray(list)) return null;
  const items = list.map((item) => (isFields(item) ? read(item) : null));
  return items.some((i) => i === null) ? null : (items as T[]);
}

function show(value: unknown, format: unknown): string | null {
  if (format === "text") return isString(value) ? value : null;
  if (!isNumber(value)) return null;
  if (format === "rupees") return formatRupees(value);
  if (format === "count") return formatCount(value);
  if (format === "percent") return `${Math.round(value * 100)}%`;
  return null;
}

function readPanel(v: Fields): Panel | null {
  if (!isString(v.title)) return null;
  const { title } = v;
  const note = isString(v.note) ? v.note : undefined;
  if (v.kind === "error") return isString(v.message) ? { kind: "error", title, message: v.message } : null;
  if (v.kind === "kpis") {
    const cards = readAll(v.cards, (k) => {
      const value = show(k.value, k.format);
      if (!isString(k.title) || value === null || !(k.change === null || isNumber(k.change))) return null;
      return { title: k.title, value, change: k.change, note: isString(k.note) ? k.note : undefined };
    });
    return cards && { kind: "kpis", title, cards };
  }
  if (v.kind === "chart") {
    const bars = readAll(v.bars, (b) =>
      isString(b.label) && isNumber(b.revenue) && isString(b.detail) ? { label: b.label, revenue: b.revenue, detail: b.detail, estimate: b.estimate === true } : null,
    );
    if (!bars || !isString(v.of) || (v.layout !== "time" && v.layout !== "ranked")) return null;
    return { kind: "chart", title, note, layout: v.layout, of: v.of, bars };
  }
  if (v.kind === "table") {
    const formats = readAll(v.columns, (c) => (isString(c.label) && isString(c.format) ? { label: c.label, format: c.format } : null));
    if (!formats || !isString(v.empty) || !Array.isArray(v.rows)) return null;
    const rows = v.rows.map((row) => (Array.isArray(row) && row.length === formats.length ? row.map((cell, i) => show(cell, formats[i]?.format)) : [null]));
    if (rows.some((row) => row.some((cell) => cell === null))) return null;
    return { kind: "table", title, empty: v.empty, columns: formats.map((f) => ({ label: f.label, numeric: f.format !== "text" })), rows: rows as string[][] };
  }
  if (v.kind === "report") {
    // The same list get_report_status returns, so the same reader checks it.
    const shown = readToolResult({ recent: v.reports });
    return shown.kind === "list" ? { kind: "report", title, reports: shown.reports } : null;
  }
  return null;
}

/** A show_dashboard structuredContent, or null if it isn't one. */
export function parseDashboard(value: unknown): Dashboard | null {
  if (!isFields(value) || !isFields(value.period) || !Array.isArray(value.panels) || value.panels.length === 0) return null;
  const { label, from, to } = value.period;
  if (!isString(label) || !isString(from) || !isString(to)) return null;
  const panels = value.panels.map(
    (p): Panel => (isFields(p) ? readPanel(p) : null) ?? { kind: "error", title: "Unknown panel", message: "This part arrived in a shape this screen doesn't recognise." },
  );
  return { label, from, to, panels };
}
