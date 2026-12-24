// The dashboard's panels. The model picks which ones to show, and in what
// order, from what the user asked (show_inventory_dashboard); this file only
// fills them, for one company, inside one transaction.
import type { Client } from "pg";
import { z } from "zod";
import { ProductStockSchema, STOCK_CTE, listStock } from "./inventory";
import { PoSummarySchema, listOrders } from "./purchase-orders";

export const PANELS = ["key_figures", "low_stock", "open_orders", "stock_movement", "top_sellers"] as const;
export type Panel = (typeof PANELS)[number];
export const PANEL_ABOUT: Record<Panel, string> = {
  key_figures: "stock value, products low or out, open and overdue orders",
  low_stock: "the products to reorder first",
  open_orders: "purchase orders waiting for approval or delivery",
  stock_movement: "units in and out per week, last 8 weeks",
  top_sellers: "units sold per product, last 30 days",
};

const KeyFigures = z.object({
  products: z.number().int(),
  low: z.number().int(),
  out: z.number().int(),
  stockValue: z.number(),
  unpriced: z.number().int(),
  waitingApproval: z.number().int(),
  onTheWay: z.number().int(),
  onTheWayValue: z.number(),
  overdue: z.number().int(),
});

export const PanelSchema = z.discriminatedUnion("panel", [
  z.object({ panel: z.literal("key_figures"), figures: KeyFigures }),
  z.object({ panel: z.literal("low_stock"), products: z.array(ProductStockSchema), total: z.number().int() }),
  z.object({ panel: z.literal("open_orders"), orders: z.array(PoSummarySchema), total: z.number().int() }),
  z.object({ panel: z.literal("stock_movement"), weeks: z.array(z.object({ weekOf: z.string(), in: z.number().int(), out: z.number().int() })) }),
  z.object({ panel: z.literal("top_sellers"), products: z.array(z.object({ sku: z.string(), name: z.string(), sold: z.number().int() })) }),
]);
export type PanelData = z.infer<typeof PanelSchema>;

const ROWS = 8;

export async function loadPanel(db: Client, orgId: string, panel: Panel): Promise<PanelData> {
  switch (panel) {
    case "key_figures": {
      // Stock is valued at the lowest price any supplier asks today.
      const s = (
        await db.query<{ products: number; low: number; out: number; value: number; unpriced: number }>(
          `WITH ${STOCK_CTE}
           SELECT count(*)::int AS products, count(*) FILTER (WHERE status = 'low')::int AS low, count(*) FILTER (WHERE status = 'out')::int AS out,
                  COALESCE(sum(on_hand * c.cost), 0)::float8 AS value, count(*) FILTER (WHERE c.cost IS NULL AND on_hand > 0)::int AS unpriced
             FROM stock LEFT JOIN (SELECT product_id, min(unit_cost) AS cost FROM supplier_prices WHERE org_id = $1 GROUP BY product_id) c USING (product_id)`,
          [orgId],
        )
      ).rows[0]!;
      const o = (
        await db.query<{ waiting: number; coming: number; coming_value: number; overdue: number }>(
          `SELECT count(*) FILTER (WHERE status = 'pending_approval')::int AS waiting,
                  count(*) FILTER (WHERE status IN ('approved', 'ordered'))::int AS coming,
                  COALESCE(sum(t.total) FILTER (WHERE status IN ('approved', 'ordered')), 0)::float8 AS coming_value,
                  count(*) FILTER (WHERE status = 'ordered' AND due_on < CURRENT_DATE)::int AS overdue
             FROM purchase_orders po
             JOIN LATERAL (SELECT sum(quantity * unit_cost) AS total FROM purchase_order_lines l WHERE l.org_id = $1 AND l.po_id = po.po_id) t ON true
            WHERE po.org_id = $1`,
          [orgId],
        )
      ).rows[0]!;
      return {
        panel,
        figures: { products: s.products, low: s.low, out: s.out, stockValue: s.value, unpriced: s.unpriced, waitingApproval: o.waiting, onTheWay: o.coming, onTheWayValue: o.coming_value, overdue: o.overdue },
      };
    }
    case "low_stock":
      return { panel, ...(await listStock(db, orgId, { show: "low_or_out", limit: ROWS, offset: 0 })) };
    case "open_orders":
      return { panel, ...(await listOrders(db, orgId, { show: "open", limit: ROWS, offset: 0 })) };
    case "stock_movement": {
      // Opening stock and count corrections aren't goods moving, so they are left out.
      const { rows } = await db.query<{ week_of: string; in_units: number; out_units: number }>(
        `SELECT w::date::text AS week_of, COALESCE(sum(m.quantity) FILTER (WHERE m.quantity > 0), 0)::int AS in_units,
                COALESCE(-sum(m.quantity) FILTER (WHERE m.quantity < 0), 0)::int AS out_units
           FROM generate_series(date_trunc('week', now()) - interval '7 weeks', date_trunc('week', now()), interval '1 week') w
           LEFT JOIN stock_movements m ON m.org_id = $1 AND m.reason NOT IN ('opening', 'counted') AND m.at >= w AND m.at < w + interval '1 week'
          GROUP BY w ORDER BY w`,
        [orgId],
      );
      return { panel, weeks: rows.map((r) => ({ weekOf: r.week_of, in: r.in_units, out: r.out_units })) };
    }
    case "top_sellers": {
      const { rows } = await db.query<{ sku: string; name: string; sold: number }>(
        `SELECT p.sku, p.name, (-sum(m.quantity))::int AS sold
           FROM stock_movements m JOIN products p ON (p.org_id, p.product_id) = (m.org_id, m.product_id)
          WHERE m.org_id = $1 AND m.reason = 'sold' AND m.at >= now() - interval '30 days'
          GROUP BY p.sku, p.name ORDER BY sold DESC, p.name LIMIT ${ROWS}`,
        [orgId],
      );
      return { panel, products: rows };
    }
  }
}
