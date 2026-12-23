// The dashboard's panels (src/dashboard.ts) on a real Postgres, as the
// connector role, for a fixed "today". The figures are checked against the
// owner's own sums over the raw tables, written separately here.
import type { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { seedCompany } from "../../scripts/seed.ts";
import { type Resolved, customRange, resolvePeriod } from "../../src/dashboard-period.ts";
import { type DatabasePanel, type Panel, type PanelName, draftPanel, loadPanels, panelText } from "../../src/dashboard.ts";
import { inTenantTransaction } from "../../src/tenant.ts";
import { appUrl, ownerUrl } from "../test-db.ts";
import { connect, freshMigratedDb } from "./fresh-db.ts";

const NAME = `step20_dashboard_${process.pid}_test`;
const ALPHA = "org_dashboard_alpha1";
const EMPTY = "org_dashboard_empty1";
// The demo sales run from December 2025 to 23 November 2026.
const TODAY = "2026-12-22";
const EVIL = "<script>alert(1)</script>";

let app: Client;
let owner: Client;

beforeAll(async () => {
  await freshMigratedDb(NAME);
  owner = await connect(ownerUrl(NAME));
  await seedCompany(owner, ALPHA);
  app = await connect(appUrl(NAME));
});
afterAll(async () => {
  await app?.end();
  await owner?.end();
});

const context = (orgId: string, period: Resolved, isThisMonth = false) => ({ orgId, userId: "dash-user", today: TODAY, period, isThisMonth, fiscalYearStartMonth: 1 });
async function load(org: string, names: DatabasePanel[], period: Resolved, isThisMonth = false): Promise<Panel[]> {
  const loaded = await inTenantTransaction(app, org, (db) =>
    loadPanels(db, names, context(org, period, isThisMonth), (panel, err) => {
      throw new Error(`${panel} failed: ${String(err)}`);
    }),
  );
  return names.map((n) => loaded.get(n)!);
}
type Of<K extends Panel["kind"]> = Extract<Panel, { kind: K }>;

const sums = (from: string, to: string) =>
  inTenantTransaction(owner, ALPHA, async (db) =>
    (
      await db.query<{ revenue: number; orders: number }>(
        `SELECT coalesce(sum(i.quantity * i.unit_price), 0)::float8 AS revenue, count(DISTINCT o.order_id)::int AS orders
         FROM order_items i JOIN orders o USING (org_id, order_id) WHERE org_id = $1 AND order_date BETWEEN $2 AND $3`,
        [ALPHA, from, to],
      )
    ).rows[0]!,
  );

const quarter = resolvePeriod("last_quarter", TODAY, 1);

describe("key figures", () => {
  it("match the raw tables for last quarter, and the quarter before it", async () => {
    const [panel] = (await load(ALPHA, ["kpis"], quarter)) as [Of<"kpis">];
    const now = await sums("2026-07-01", "2026-09-30");
    const before = await sums("2026-04-01", "2026-06-30");
    expect(now.revenue).toBeGreaterThan(0);
    expect(panel.cards[0]).toMatchObject({ title: "Revenue", value: now.revenue });
    expect(panel.cards[0]?.change).toBeCloseTo((now.revenue - before.revenue) / before.revenue, 10);
    expect(panel.cards[1]).toMatchObject({ title: "Orders", value: now.orders });
    expect(panel.cards[2]?.value).toBe(Math.round((now.revenue / now.orders) * 100) / 100);
  });

  it("show the monthly target for this month only, and only when one is set", async () => {
    const month = resolvePeriod("this_month", TODAY, 1);
    const titles = async (p: Resolved, isThisMonth: boolean) => ((await load(ALPHA, ["kpis"], p, isThisMonth))[0] as Of<"kpis">).cards.map((c) => c.title);
    expect(await titles(month, true)).not.toContain("Monthly target reached");
    await inTenantTransaction(owner, ALPHA, (db) =>
      db.query(`INSERT INTO company_settings (org_id, currency, fiscal_year_start_month, sales_threshold, updated_by, monthly_sales_target) VALUES ($1, 'PKR', 1, 1000, 'test', 50000)`, [ALPHA]),
    );
    expect(await titles(month, true)).toContain("Monthly target reached");
    expect(await titles(quarter, false)).not.toContain("Monthly target reached");
  });
});

describe("charts", () => {
  it("the trend shows at least six months, with months that sold nothing as zero", async () => {
    const [panel] = (await load(ALPHA, ["sales_trend"], resolvePeriod("this_month", TODAY, 1))) as [Of<"chart">];
    expect(panel.bars.map((b) => b.label)).toEqual(["Jul 2026", "Aug 2026", "Sep 2026", "Oct 2026", "Nov 2026", "Dec 2026"]);
    expect(panel.bars.at(-1)?.revenue).toBe(0);
  });

  it("the trend marks the months before the chosen period, and only those", async () => {
    const [panel] = (await load(ALPHA, ["sales_trend"], quarter)) as [Of<"chart">];
    expect(panel.bars.filter((b) => b.detail.includes("before the chosen period")).map((b) => b.label)).toEqual(["Apr 2026", "May 2026", "Jun 2026"]);
    expect(panel.note).toContain("earlier months for comparison");
    const [whole] = (await load(ALPHA, ["sales_trend"], resolvePeriod("this_year", TODAY, 1))) as [Of<"chart">];
    expect(JSON.stringify(whole)).not.toMatch(/before the chosen period|earlier months/);
  });

  it("the trend never shows more than 24 months", async () => {
    const [panel] = (await load(ALPHA, ["sales_trend"], customRange("2000-01-01", "2026-11-30"))) as [Of<"chart">];
    expect(panel.bars).toHaveLength(24);
    const all = await sums("2000-01-01", "2026-11-30");
    expect(panel.bars.reduce((n, b) => n + b.revenue, 0)).toBeCloseTo(all.revenue, 2);
  });

  it("sales by city add up to the period's revenue", async () => {
    const [panel] = (await load(ALPHA, ["sales_by_city"], quarter)) as [Of<"chart">];
    expect(panel.bars.reduce((n, b) => n + b.revenue, 0)).toBeCloseTo((await sums(quarter.from, quarter.to)).revenue, 2);
  });
});

describe("the forecast", () => {
  it("is the average of the last three full months, to the end of next quarter, each month marked as an estimate", async () => {
    const [panel] = (await load(ALPHA, ["forecast"], quarter)) as [Of<"chart">];
    const average = Math.round((await sums("2026-09-01", "2026-11-30")).revenue / 3);
    expect(panel.bars.map((b) => [b.label, b.estimate === true])).toEqual([
      ["Sep 2026", false],
      ["Oct 2026", false],
      ["Nov 2026", false],
      ["Dec 2026", true],
      ["Jan 2027", true],
      ["Feb 2027", true],
      ["Mar 2027", true],
    ]);
    for (const b of panel.bars.filter((b) => b.estimate)) expect(b.revenue).toBe(average);
    expect(panelText(panel)).toContain("(estimate)");
  });

  it("refuses to guess without enough history", async () => {
    const [panel] = (await load(EMPTY, ["forecast"], quarter)) as [Of<"chart">];
    expect(panel.bars).toEqual([]);
    expect(panel.note).toContain("not enough history");
  });
});

it("a company with no sales gets empty panels, not errors or invented figures", async () => {
  const panels = await load(EMPTY, ["kpis", "sales_trend", "top_products", "top_customers", "sales_by_city", "recent_orders", "my_imports", "reports"], quarter);
  expect(panels.map((p) => p.kind)).toEqual(["kpis", "chart", "chart", "chart", "chart", "table", "table", "report"]);
  expect((panels[0] as Of<"kpis">).cards.map((c) => [c.value, c.change])).toEqual([[0, null], [0, null], [0, null]]);
});

it("passes a top product named <script> on as plain text", async () => {
  await inTenantTransaction(owner, ALPHA, async (db) => {
    await db.query("UPDATE products SET name = $2 WHERE org_id = $1 AND name = 'Sella Rice 10kg'", [ALPHA, EVIL]);
  });
  const [panel] = (await load(ALPHA, ["top_products"], customRange("2025-01-01", "2026-12-31"))) as [Of<"chart">];
  expect(panel.bars.map((b) => b.label)).toContain(EVIL);
});

it("one panel's failed query leaves the others standing", async () => {
  const failed: PanelName[] = [];
  const loaded = await inTenantTransaction(app, ALPHA, (db) =>
    loadPanels(db, ["top_products", "kpis"], context(ALPHA, quarter), (panel) => failed.push(panel), {
      kpis: async (d: Client) => {
        const r = await d.query<{ n: number }>("SELECT count(*)::int AS n FROM orders WHERE org_id = $1", [ALPHA]);
        return { kind: "kpis", panel: "kpis", title: "k", cards: [{ title: "n", value: r.rows[0]!.n, format: "count", change: null }] };
      },
      top_products: async (d: Client) => {
        await d.query("SELECT * FROM no_such_table");
        throw new Error("unreachable");
      },
    } as never),
  );
  expect(failed).toEqual(["top_products"]);
  expect(loaded.get("top_products")?.kind).toBe("error");
  expect((loaded.get("kpis") as Of<"kpis">).cards[0]?.value).toBeGreaterThan(0);
  // The reason stays in our log; the user's panel says nothing about it.
  expect(JSON.stringify(loaded.get("top_products"))).not.toContain("no_such_table");
});

it("shows an empty draft and a full one", () => {
  const draft = { lines: [{ product: "Sugar 1kg", quantity: 3 }], customer_email: "buy@example.test", updated_at: null, submitting_order_number: null };
  expect(draftPanel(draft)).toMatchObject({ title: "My draft order, for buy@example.test", rows: [["Sugar 1kg", 3]] });
  expect(panelText(draftPanel({ ...draft, lines: [], customer_email: null }))).toContain("Your draft order is empty.");
});
