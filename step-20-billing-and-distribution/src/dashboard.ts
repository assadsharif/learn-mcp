// The dashboard's data (step 20): show_dashboard's panels, each filled from
// the caller's own company.
//
// The model chooses WHICH panels to show and for WHAT period. It never sends
// a number, SQL or HTML: every panel is a fixed query written here, and the
// widget only draws what this file returns ("approved parts", book lesson
// 20.10). A panel comes back as one of the widget library's parts:
//   kpis    KpiCard     chart   Chart     table  Table
//   report  Report      error   the panel that failed, so the others still show
//
// Run the database panels inside forTenant. The draft order is not here: it
// lives in the user's own Durable Object, and src/index.ts reads it.
import type { Client } from "pg";
import { z } from "zod";
import { type DateRange, type Resolved, monthStart, monthsBetween, quarterStart, shortMonth, addDays } from "./dashboard-period.ts";
import { readMonthlyTarget } from "./events.ts";
import { readProgress } from "./import-status.ts";
import { ReportViewSchema, readReports, runIdOf } from "./report-store.ts";
import { type Row, listOrders, salesByCity, salesSummary } from "./sales.ts";
import type { Draft } from "./user-state.ts";

export const PANELS = [
  "kpis",
  "sales_trend",
  "top_products",
  "top_customers",
  "sales_by_city",
  "forecast",
  "recent_orders",
  "my_draft",
  "my_imports",
  "reports",
] as const;
export type PanelName = (typeof PANELS)[number];

// One line each, for the model: this text is how it picks between them.
export const PANEL_ABOUT: Record<PanelName, string> = {
  kpis: "revenue, orders and average order, each against the period before; with this_month, also progress to the monthly target",
  sales_trend: "revenue by month, at least 6 months for context",
  top_products: "the 5 products with the most revenue",
  top_customers: "the 5 customers with the most revenue",
  sales_by_city: "revenue by customer city",
  forecast: "estimated revenue from this month to the end of next quarter (ignores period)",
  recent_orders: "the 10 newest orders in the period",
  my_draft: "the user's own unsent draft order",
  my_imports: "the user's own newest order imports and how far they are",
  reports: "the company's newest sales reports and their status",
};

/** Panels about now or what comes next. The period doesn't change them, so a screen of only these isn't headed with one. */
const PERIOD_FREE: readonly PanelName[] = ["forecast", "my_draft", "my_imports", "reports"];
export const usesPeriod = (names: readonly PanelName[]): boolean => names.some((n) => !PERIOD_FREE.includes(n));

export const MAX_PANELS = 4;
const TOP = 5;
const ORDERS_SHOWN = 10;
const TREND_MONTHS = 6;
const MAX_TREND_MONTHS = 24;
const FORECAST_BASE = 3;

// --- What a panel looks like on the wire --------------------------------------

const BarSchema = z.object({ label: z.string(), revenue: z.number(), detail: z.string(), estimate: z.boolean().optional() });

export const PanelSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("kpis"),
    panel: z.enum(PANELS),
    title: z.string(),
    cards: z.array(
      z.object({
        title: z.string(),
        value: z.number(),
        format: z.enum(["rupees", "count", "percent"]),
        // 0.12 is up 12% on the period before; null when there is nothing to compare with.
        change: z.number().nullable(),
        note: z.string().optional(),
      }),
    ),
  }),
  z.object({
    kind: z.literal("chart"),
    panel: z.enum(PANELS),
    title: z.string(),
    note: z.string().optional(),
    layout: z.enum(["time", "ranked"]),
    of: z.string(),
    bars: z.array(BarSchema),
  }),
  z.object({
    kind: z.literal("table"),
    panel: z.enum(PANELS),
    title: z.string(),
    // Shown instead of the table when there are no rows.
    empty: z.string(),
    columns: z.array(z.object({ label: z.string(), format: z.enum(["text", "count", "rupees"]) })),
    rows: z.array(z.array(z.union([z.string(), z.number()]))),
  }),
  z.object({
    kind: z.literal("report"),
    panel: z.enum(PANELS),
    title: z.string(),
    reports: z.array(ReportViewSchema.extend({ run_id: z.string() })),
  }),
  z.object({ kind: z.literal("error"), panel: z.enum(PANELS), title: z.string(), message: z.string() }),
]);
export type Panel = z.infer<typeof PanelSchema>;

export const PANEL_TITLES: Record<PanelName, string> = {
  kpis: "Key figures",
  sales_trend: "Revenue by month",
  top_products: `Top ${TOP} products`,
  top_customers: `Top ${TOP} customers`,
  sales_by_city: "Revenue by city",
  forecast: "Sales forecast",
  recent_orders: "Recent orders",
  my_draft: "My draft order",
  my_imports: "My order imports",
  reports: "Sales reports",
};

export const failedPanel = (panel: PanelName): Panel => ({
  kind: "error",
  panel,
  title: PANEL_TITLES[panel],
  message: "This part couldn't be loaded. Ask again in a moment.",
});

// --- The panels ---------------------------------------------------------------

export interface PanelContext {
  orgId: string;
  userId: string;
  today: string;
  period: Resolved;
  /** Whether the user asked for this_month, the only period the monthly target belongs to. */
  isThisMonth: boolean;
  fiscalYearStartMonth: number;
}

const share = (now: number, before: number): number | null => (before > 0 ? (now - before) / before : null);
const num = (row: Row, key: string): number => Number(row[key] ?? 0);
const text = (row: Row, key: string): string => String(row[key] ?? "");
const plural = (n: number, one: string): string => `${n} ${one}${n === 1 ? "" : "s"}`;

async function kpis(db: Client, c: PanelContext): Promise<Panel> {
  const now = (await salesSummary(db, c.orgId, "month", c.period, 1)).totals;
  const before = (await salesSummary(db, c.orgId, "month", c.period.previous, 1)).totals;
  const average = (t: { orders: number; revenue: number }) => (t.orders > 0 ? t.revenue / t.orders : 0);
  const note = before.orders === 0 ? "No sales in the period before to compare with" : `Against ${c.period.previous.from} to ${c.period.previous.to}`;
  const cards: Extract<Panel, { kind: "kpis" }>["cards"] = [
    { title: "Revenue", value: now.revenue, format: "rupees", change: share(now.revenue, before.revenue), note },
    { title: "Orders", value: now.orders, format: "count", change: share(now.orders, before.orders) },
    { title: "Average order", value: Math.round(average(now) * 100) / 100, format: "rupees", change: share(average(now), average(before)) },
  ];
  if (c.isThisMonth) {
    const target = await readMonthlyTarget(db, c.orgId);
    if (target !== null) {
      cards.push({ title: "Monthly target reached", value: now.revenue / target, format: "percent", change: null, note: `Target Rs ${target}` });
    }
  }
  return { kind: "kpis", panel: "kpis", title: PANEL_TITLES.kpis, cards };
}

// Revenue for each month in the range, with the months that sold nothing as
// zero: a gap would make two far-apart months look like neighbours.
async function monthBars(db: Client, orgId: string, range: DateRange) {
  const { groups } = await salesSummary(db, orgId, "month", range, MAX_TREND_MONTHS + 1);
  return monthsBetween(range.from, range.to).map((month) => {
    const row = groups.find((g) => g.month === month);
    return { label: shortMonth(month), revenue: row ? num(row, "revenue") : 0, detail: plural(row ? num(row, "orders") : 0, "order") };
  });
}

async function salesTrend(db: Client, c: PanelContext): Promise<Panel> {
  // At least 6 months, so one month's bar has something to stand beside, and
  // at most 24, so the chart stays readable.
  const atLeast = monthStart(c.period.to, -(TREND_MONTHS - 1));
  const atMost = monthStart(c.period.to, -(MAX_TREND_MONTHS - 1));
  let from = c.period.from < atLeast ? c.period.from : atLeast;
  const cut = from < atMost;
  if (cut) from = atMost;
  // Months added for comparison say so, one by one: without it, Claude called
  // June the weakest month of July to September.
  const months = monthsBetween(from, c.period.to);
  const first = c.period.from.slice(0, 7);
  const bars = (await monthBars(db, c.orgId, { from, to: c.period.to })).map((b, i) => (months[i]! < first ? { ...b, detail: `${b.detail}, before the chosen period` } : b));
  const range = cut ? `the last ${MAX_TREND_MONTHS} months` : `${from} to ${c.period.to}`;
  const note = months[0]! < first ? `${range}, with earlier months for comparison` : range;
  return { kind: "chart", panel: "sales_trend", title: PANEL_TITLES.sales_trend, note, layout: "time", of: "month", bars: bars.some((b) => b.revenue > 0) ? bars : [] };
}

async function ranked(db: Client, c: PanelContext, panel: "top_products" | "top_customers"): Promise<Panel> {
  const by = panel === "top_products" ? "product" : "customer";
  const { groups, totalGroups } = await salesSummary(db, c.orgId, by, c.period, TOP);
  return {
    kind: "chart",
    panel,
    title: PANEL_TITLES[panel],
    note: totalGroups > groups.length ? `${groups.length} of ${totalGroups}` : undefined,
    layout: "ranked",
    of: by,
    bars: groups.map((g) => ({ label: text(g, by), revenue: num(g, "revenue"), detail: by === "product" ? plural(num(g, "units"), "unit") : text(g, "city") })),
  };
}

async function byCity(db: Client, c: PanelContext): Promise<Panel> {
  const { groups, totalGroups } = await salesByCity(db, c.orgId, c.period, 10);
  return {
    kind: "chart",
    panel: "sales_by_city",
    title: PANEL_TITLES.sales_by_city,
    note: totalGroups > groups.length ? `${groups.length} of ${totalGroups}` : undefined,
    layout: "ranked",
    of: "city",
    bars: groups.map((g) => ({ label: text(g, "city"), revenue: num(g, "revenue"), detail: plural(num(g, "customers"), "customer") })),
  };
}

// The forecast is one plain sum the user can check by hand: every coming
// month is estimated as the average of the last 3 FULL months. This month is
// left out of the average, because a half-finished month would drag it down.
// No trend, no season, and it says so.
async function forecast(db: Client, c: PanelContext): Promise<Panel> {
  const base = { from: monthStart(c.today, -FORECAST_BASE), to: addDays(monthStart(c.today), -1) };
  const actual = await monthBars(db, c.orgId, base);
  const panel = { kind: "chart", panel: "forecast", title: PANEL_TITLES.forecast, layout: "time", of: "month" } as const;
  if (actual.some((m) => m.revenue === 0)) {
    return { ...panel, note: `not enough history: a forecast needs sales in each of the last ${FORECAST_BASE} full months`, bars: [] };
  }
  // Whole rupees: paisas would make a rough estimate look exact.
  const estimate = Math.round(actual.reduce((sum, m) => sum + m.revenue, 0) / actual.length);
  const end = addDays(monthStart(quarterStart(c.today, c.fiscalYearStartMonth), 6), -1);
  const coming = monthsBetween(c.today, end).map((month) => ({ label: shortMonth(month), revenue: estimate, detail: "", estimate: true }));
  return {
    ...panel,
    note: `estimate: the average of the last ${FORECAST_BASE} full months, with no trend or season. Next quarter: about Rs ${(estimate * 3).toLocaleString("en-PK")}`,
    bars: [...actual, ...coming],
  };
}

async function recentOrders(db: Client, c: PanelContext): Promise<Panel> {
  const { orders, nextCursor } = await listOrders(db, c.orgId, { from: c.period.from, to: c.period.to }, ORDERS_SHOWN);
  return {
    kind: "table",
    panel: "recent_orders",
    title: nextCursor ? `The ${ORDERS_SHOWN} newest orders (more match)` : PANEL_TITLES.recent_orders,
    empty: "No orders in this period.",
    columns: [
      { label: "Order", format: "text" },
      { label: "Date", format: "text" },
      { label: "Customer", format: "text" },
      { label: "City", format: "text" },
      { label: "Total", format: "rupees" },
    ],
    rows: orders.map((o) => [text(o, "order_number"), text(o, "order_date"), text(o, "customer"), text(o, "city"), num(o, "total")]),
  };
}

const IMPORT_STATUS: Record<string, string> = {
  queued: "Waiting",
  running: "Importing",
  done: "Done",
  done_with_errors: "Done, some rows failed",
  refused: "Refused",
  failed: "Failed",
};

async function myImports(db: Client, c: PanelContext): Promise<Panel> {
  const imports = await readProgress(db, c.orgId, c.userId, null);
  return {
    kind: "table",
    panel: "my_imports",
    title: PANEL_TITLES.my_imports,
    empty: "You haven't imported any orders.",
    columns: [
      { label: "File", format: "text" },
      { label: "Status", format: "text" },
      { label: "Started", format: "text" },
      { label: "Rows done", format: "count" },
      { label: "Failed", format: "count" },
      { label: "Pending", format: "count" },
    ],
    rows: imports.map((i) => [i.file_name ?? "(no name)", IMPORT_STATUS[i.status] ?? i.status, i.created_at.slice(0, 10), i.rows_done, i.rows_failed, i.rows_pending]),
  };
}

async function reports(db: Client, c: PanelContext): Promise<Panel> {
  const found = await readReports(db, c.orgId, c.userId, null);
  return {
    kind: "report",
    panel: "reports",
    title: PANEL_TITLES.reports,
    reports: found.map(({ summary: _summary, approx_orders: _approx, ...view }) => ({ ...view, run_id: runIdOf(view.report_id) })),
  };
}

export function draftPanel(draft: Draft): Panel {
  return {
    kind: "table",
    panel: "my_draft",
    title: draft.customer_email ? `${PANEL_TITLES.my_draft}, for ${draft.customer_email}` : PANEL_TITLES.my_draft,
    empty: "Your draft order is empty.",
    columns: [
      { label: "Product", format: "text" },
      { label: "Quantity", format: "count" },
    ],
    rows: draft.lines.map((l) => [l.product, l.quantity]),
  };
}

export type DatabasePanel = Exclude<PanelName, "my_draft">;

const LOADERS: Record<DatabasePanel, (db: Client, c: PanelContext) => Promise<Panel>> = {
  kpis,
  sales_trend: salesTrend,
  top_products: (db, c) => ranked(db, c, "top_products"),
  top_customers: (db, c) => ranked(db, c, "top_customers"),
  sales_by_city: byCity,
  forecast,
  recent_orders: recentOrders,
  my_imports: myImports,
  reports,
};

/**
 * Loads the panels one after another in the open tenant transaction. Each
 * runs behind a SAVEPOINT: after a failed query Postgres refuses every later
 * one in the transaction, so without it one bad panel would lose the rest.
 * If going back to the savepoint fails too, the connection is gone, and the
 * whole call fails. `onError` logs; the user sees only "couldn't be loaded".
 */
export async function loadPanels(
  db: Client,
  names: DatabasePanel[],
  c: PanelContext,
  onError: (panel: PanelName, err: unknown) => void,
  loaders: typeof LOADERS = LOADERS,
): Promise<Map<PanelName, Panel>> {
  const loaded = new Map<PanelName, Panel>();
  for (const name of names) {
    await db.query("SAVEPOINT dashboard_panel");
    try {
      loaded.set(name, await loaders[name](db, c));
      await db.query("RELEASE SAVEPOINT dashboard_panel");
    } catch (err) {
      await db.query("ROLLBACK TO SAVEPOINT dashboard_panel");
      onError(name, err);
      loaded.set(name, failedPanel(name));
    }
  }
  return loaded;
}

// --- The same screen in words -------------------------------------------------

const rupees = (n: number): string => `Rs ${Math.round(n * 100) / 100}`;

/** One panel as text, for the model and for apps that show no widgets. */
export function panelText(p: Panel): string {
  switch (p.kind) {
    case "error":
      return `${p.title}: ${p.message}`;
    case "kpis":
      return `${p.title}:\n${p.cards
        .map((k) => {
          const value = k.format === "rupees" ? rupees(k.value) : k.format === "percent" ? `${Math.round(k.value * 100)}%` : String(k.value);
          const change = k.change === null ? "" : ` (${k.change >= 0 ? "+" : ""}${Math.round(k.change * 100)}% on the period before)`;
          return `- ${k.title}: ${value}${change}${k.note ? `. ${k.note}` : ""}`;
        })
        .join("\n")}`;
    case "chart":
      return `${p.title}${p.note ? ` (${p.note})` : ""}:\n${
        p.bars.length === 0 ? "- nothing to show" : p.bars.map((b) => `- ${b.label}: ${rupees(b.revenue)}${b.estimate ? " (estimate)" : ""}${b.detail ? `, ${b.detail}` : ""}`).join("\n")
      }`;
    case "table":
      return `${p.title}:\n${
        p.rows.length === 0
          ? `- ${p.empty}`
          : p.rows.map((r) => `- ${r.map((cell, i) => `${p.columns[i]?.label}: ${p.columns[i]?.format === "rupees" ? rupees(Number(cell)) : cell}`).join(", ")}`).join("\n")
      }`;
    case "report":
      return `${p.title}:\n${p.reports.length === 0 ? "- none yet" : p.reports.map((r) => `- ${r.from_month} to ${r.to_month}: ${r.status}, report_id ${r.report_id}`).join("\n")}`;
  }
}
