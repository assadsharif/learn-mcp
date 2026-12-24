// Purchase orders: the SQL and the rules for moving an order along.
//
//   pending_approval -> approved -> ordered -> delivered
//          |               |            \-> cancelled
//          |               \-> pending_approval  (the approver lost the right)
//          \-> rejected, cancelled, expired
//
// The row in Neon is the truth. People change it through tools; the Workflow
// (src/po-workflow.ts) does the steps that wait. Every change is a guarded
// UPDATE ("only if the status is still X") plus a line of history, in one
// transaction, so a repeated call or Workflow step changes nothing twice.
import type { Client } from "pg";
import { z } from "zod";
import { MAX_QUANTITY, STOCK_CTE, lockProduct } from "./inventory";

export const PO_STATUSES = ["pending_approval", "approved", "ordered", "delivered", "rejected", "cancelled", "expired"] as const;
export type PoStatus = (typeof PO_STATUSES)[number];
export const PO_NUMBER_PATTERN = /^PO-\d{4,}$/;
export const MAX_PO_LINES = 50;

export const PoSummarySchema = z.object({
  orderNumber: z.string(),
  supplier: z.string(),
  status: z.enum(PO_STATUSES),
  createdOn: z.string(),
  dueOn: z.string().nullable(),
  overdue: z.boolean(),
  lines: z.number().int(),
  total: z.number(),
});
export type PoSummary = z.infer<typeof PoSummarySchema>;

export const PoDetailSchema = PoSummarySchema.extend({
  supplierEmail: z.string(),
  paymentTerms: z.string(),
  note: z.string(),
  items: z.array(z.object({ sku: z.string(), name: z.string(), unit: z.string(), quantity: z.number().int(), unitCost: z.number(), lineTotal: z.number() })),
  history: z.array(z.object({ event: z.string(), at: z.iso.datetime(), byApp: z.boolean(), reason: z.string() })),
});
export type PoDetail = z.infer<typeof PoDetailSchema>;

// `lines` keeps the count; `items` has the lines themselves.
const SUMMARY_SQL = `
  SELECT po.po_id, po.po_number, po.status, po.created_at::date::text AS created_on, po.due_on::text AS due_on,
         (po.status = 'ordered' AND po.due_on < CURRENT_DATE) AS overdue, po.note, po.run_id, po.created_by,
         s.name AS supplier, s.email AS supplier_email, s.payment_terms,
         t.lines, t.total
    FROM purchase_orders po
    JOIN suppliers s ON (s.org_id, s.supplier_id) = (po.org_id, po.supplier_id)
    JOIN LATERAL (SELECT count(*)::int AS lines, COALESCE(sum(l.quantity * l.unit_cost), 0)::float8 AS total
                    FROM purchase_order_lines l WHERE l.org_id = $1 AND l.po_id = po.po_id) t ON true
   WHERE po.org_id = $1`;

type SummaryRow = {
  po_id: string; po_number: string; status: PoStatus; created_on: string; due_on: string | null; overdue: boolean; note: string; run_id: string; created_by: string;
  supplier: string; supplier_email: string; payment_terms: string; lines: number; total: number;
};
const toSummary = (r: SummaryRow): PoSummary => ({
  orderNumber: r.po_number, supplier: r.supplier, status: r.status, createdOn: r.created_on, dueOn: r.due_on, overdue: r.overdue, lines: r.lines, total: r.total,
});

export const PO_SHOW = ["open", "all", ...PO_STATUSES, "overdue"] as const;

export async function listOrders(
  db: Client,
  orgId: string,
  q: { show: (typeof PO_SHOW)[number]; supplier?: string; limit: number; offset: number },
): Promise<{ orders: PoSummary[]; total: number }> {
  const { rows } = await db.query<SummaryRow & { matching: number }>(
    `SELECT *, count(*) OVER ()::int AS matching FROM (${SUMMARY_SQL}) x
      WHERE ($2 = 'all' OR status = $2 OR ($2 = 'overdue' AND overdue)
             OR ($2 = 'open' AND status IN ('pending_approval', 'approved', 'ordered')))
        AND ($3::text IS NULL OR lower(supplier) = lower($3))
      ORDER BY po_id DESC LIMIT $4 OFFSET $5`,
    [orgId, q.show, q.supplier ?? null, q.limit, q.offset],
  );
  return { orders: rows.map(toSummary), total: rows[0]?.matching ?? 0 };
}

export async function readOrder(db: Client, orgId: string, poNumber: string): Promise<PoDetail | null> {
  const row = (await db.query<SummaryRow>(`${SUMMARY_SQL} AND po.po_number = $2`, [orgId, poNumber])).rows[0];
  if (!row) return null;
  const items = await db.query<{ sku: string; name: string; unit: string; quantity: number; unit_cost: number; line_total: number }>(
    `SELECT p.sku, p.name, p.unit, l.quantity, l.unit_cost::float8 AS unit_cost, (l.quantity * l.unit_cost)::float8 AS line_total
       FROM purchase_order_lines l JOIN products p ON (p.org_id, p.product_id) = (l.org_id, l.product_id)
      WHERE l.org_id = $1 AND l.po_id = $2 ORDER BY p.name, p.sku`,
    [orgId, row.po_id],
  );
  const history = await db.query<{ event: string; at: Date; user_id: string | null; reason: string }>(
    "SELECT event, at, user_id, reason FROM purchase_order_events WHERE org_id = $1 AND po_id = $2 ORDER BY event_no",
    [orgId, row.po_id],
  );
  return {
    ...toSummary(row),
    supplierEmail: row.supplier_email,
    paymentTerms: row.payment_terms,
    note: row.note,
    items: items.rows.map((i) => ({ sku: i.sku, name: i.name, unit: i.unit, quantity: i.quantity, unitCost: i.unit_cost, lineTotal: i.line_total })),
    history: history.rows.map((h) => ({ event: h.event, at: h.at.toISOString(), byApp: h.user_id === null, reason: h.reason })),
  };
}

// --- Making an order -------------------------------------------------------------

export type OrderItem = { sku: string; quantity: number };
export type CreateResult =
  | { ok: true; orderNumber: string; runId: string; repeated: boolean }
  | { ok: false; reason: "no_supplier" }
  | { ok: false; reason: "no_price"; skus: string[] };

// The price comes from the supplier's price list here, never from the caller.
export async function createOrder(
  db: Client,
  orgId: string,
  userId: string,
  o: { supplier: string; items: OrderItem[]; note?: string; requestKey?: string },
): Promise<CreateResult> {
  // One new order at a time per company, so numbers never clash and the same
  // request arriving twice at once can't make two orders.
  await db.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [`po-number:${orgId}`]);
  if (o.requestKey) {
    const earlier = (await db.query<{ po_number: string; run_id: string }>("SELECT po_number, run_id FROM purchase_orders WHERE org_id = $1 AND request_key = $2", [orgId, o.requestKey])).rows[0];
    if (earlier) return { ok: true, orderNumber: earlier.po_number, runId: earlier.run_id, repeated: true };
  }
  const supplier = (await db.query<{ supplier_id: string }>("SELECT supplier_id FROM suppliers WHERE org_id = $1 AND lower(name) = lower($2)", [orgId, o.supplier])).rows[0];
  if (!supplier) return { ok: false, reason: "no_supplier" };

  const prices = await db.query<{ sku: string; product_id: string; unit_cost: string }>(
    `SELECT p.sku, p.product_id, sp.unit_cost
       FROM products p JOIN supplier_prices sp ON (sp.org_id, sp.product_id) = (p.org_id, p.product_id)
      WHERE p.org_id = $1 AND sp.supplier_id = $2 AND p.sku = ANY($3)`,
    [orgId, supplier.supplier_id, o.items.map((i) => i.sku)],
  );
  const priced = new Map(prices.rows.map((r) => [r.sku, r]));
  const missing = o.items.filter((i) => !priced.has(i.sku)).map((i) => i.sku);
  if (missing.length) return { ok: false, reason: "no_price", skus: missing };

  const next = (await db.query<{ n: number }>("SELECT COALESCE(max(substring(po_number FROM 4)::int), 0) + 1 AS n FROM purchase_orders WHERE org_id = $1", [orgId])).rows[0]!.n;
  const poNumber = `PO-${String(next).padStart(4, "0")}`;
  const { po_id, run_id } = (
    await db.query<{ po_id: string; run_id: string }>(
      `INSERT INTO purchase_orders (org_id, po_number, supplier_id, note, created_by, run_id, request_key)
       VALUES ($1, $2, $3, $4, $5, gen_random_uuid(), $6) RETURNING po_id, run_id`,
      [orgId, poNumber, supplier.supplier_id, o.note ?? "", userId, o.requestKey ?? null],
    )
  ).rows[0]!;
  await db.query(
    `INSERT INTO purchase_order_lines (org_id, po_id, product_id, quantity, unit_cost)
     SELECT $1, $2, x.product_id, x.quantity, x.unit_cost
       FROM unnest($3::bigint[], $4::int[], $5::numeric[]) AS x(product_id, quantity, unit_cost)`,
    [orgId, po_id, o.items.map((i) => priced.get(i.sku)!.product_id), o.items.map((i) => i.quantity), o.items.map((i) => priced.get(i.sku)!.unit_cost)],
  );
  await addEvent(db, orgId, po_id, "created", userId);
  return { ok: true, orderNumber: poNumber, runId: run_id, repeated: false };
}

async function addEvent(db: Client, orgId: string, poId: string, event: string, userId: string | null, reason = ""): Promise<void> {
  await db.query(
    `INSERT INTO purchase_order_events (org_id, po_id, event_no, event, user_id, reason)
     SELECT $1, $2, COALESCE(max(event_no), 0) + 1, $3, $4, $5 FROM purchase_order_events WHERE org_id = $1 AND po_id = $2`,
    [orgId, poId, event, userId, reason],
  );
}

// --- Moving an order along ----------------------------------------------------------

export type LockedOrder = { poId: string; status: PoStatus; runId: string; createdBy: string; createdAt: Date; dueOn: string | null; supplierId: string };

// Holds the order for this transaction, so two people can't decide it at once.
// (An advisory lock: SELECT ... FOR UPDATE would need rights the connector
// role doesn't have.)
export async function lockOrder(db: Client, orgId: string, poNumber: string): Promise<LockedOrder | null> {
  await db.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [`po:${orgId}:${poNumber}`]);
  const r = (
    await db.query<{ po_id: string; status: PoStatus; run_id: string; created_by: string; created_at: Date; due_on: string | null; supplier_id: string }>(
      "SELECT po_id, status, run_id, created_by, created_at, due_on::text AS due_on, supplier_id FROM purchase_orders WHERE org_id = $1 AND po_number = $2",
      [orgId, poNumber],
    )
  ).rows[0];
  return r ? { poId: r.po_id, status: r.status, runId: r.run_id, createdBy: r.created_by, createdAt: r.created_at, dueOn: r.due_on, supplierId: r.supplier_id } : null;
}

// The only place a status changes. False when the order had already moved on.
async function move(db: Client, orgId: string, o: LockedOrder, from: PoStatus[], to: PoStatus, event: string, userId: string | null, reason = ""): Promise<boolean> {
  const r = await db.query("UPDATE purchase_orders SET status = $3 WHERE org_id = $1 AND po_id = $2 AND status = ANY($4)", [orgId, o.poId, to, from]);
  if (r.rowCount !== 1) return false;
  await addEvent(db, orgId, o.poId, event, userId, reason);
  return true;
}

export const approve = (db: Client, orgId: string, o: LockedOrder, userId: string) => move(db, orgId, o, ["pending_approval"], "approved", "approved", userId);
export const reject = (db: Client, orgId: string, o: LockedOrder, userId: string, reason: string) => move(db, orgId, o, ["pending_approval"], "rejected", "rejected", userId, reason);
export const cancel = (db: Client, orgId: string, o: LockedOrder, userId: string, reason: string) =>
  move(db, orgId, o, ["pending_approval", "approved", "ordered"], "cancelled", "cancelled", userId, reason);

// The Workflow's moves: nobody pressed a button, so no user.
export const expire = (db: Client, orgId: string, o: LockedOrder, reason: string) => move(db, orgId, o, ["pending_approval"], "expired", "expired", null, reason);
export const voidApproval = (db: Client, orgId: string, o: LockedOrder, reason: string) => move(db, orgId, o, ["approved"], "pending_approval", "approval_void", null, reason);

export async function approverOf(db: Client, orgId: string, o: LockedOrder): Promise<string | null> {
  const { rows } = await db.query<{ user_id: string | null }>(
    "SELECT user_id FROM purchase_order_events WHERE org_id = $1 AND po_id = $2 AND event = 'approved' ORDER BY event_no DESC LIMIT 1",
    [orgId, o.poId],
  );
  return rows[0]?.user_id ?? null;
}

// Places an approved order: it is due after the supplier's lead time.
export async function place(db: Client, orgId: string, o: LockedOrder): Promise<boolean> {
  await db.query(
    `UPDATE purchase_orders po SET due_on = CURRENT_DATE + s.lead_time_days
       FROM suppliers s WHERE (s.org_id, s.supplier_id) = (po.org_id, po.supplier_id) AND po.org_id = $1 AND po.po_id = $2 AND po.status = 'approved'`,
    [orgId, o.poId],
  );
  return move(db, orgId, o, ["approved"], "ordered", "ordered", null);
}

export async function remindersSent(db: Client, orgId: string, o: LockedOrder): Promise<number> {
  const { rows } = await db.query<{ n: number }>("SELECT count(*)::int AS n FROM purchase_order_events WHERE org_id = $1 AND po_id = $2 AND event = 'reminder'", [orgId, o.poId]);
  return rows[0]!.n;
}
export const remind = (db: Client, orgId: string, o: LockedOrder, reason: string) => addEvent(db, orgId, o.poId, "reminder", null, reason);

// Everything arrived, or `received` says what did (a product left out of it
// arrived as ordered; 0 means none came). Stock goes up in the same transaction
// that closes the order.
export type DeliveryResult = { ok: true; items: { sku: string; ordered: number; received: number }[] } | { ok: false; reason: "status" } | { ok: false; reason: "not_on_order"; skus: string[] };
export async function deliver(db: Client, orgId: string, o: LockedOrder, userId: string, received: OrderItem[]): Promise<DeliveryResult> {
  if (o.status !== "ordered") return { ok: false, reason: "status" };
  const { rows } = await db.query<{ product_id: string; sku: string; quantity: number }>(
    `SELECT l.product_id, p.sku, l.quantity FROM purchase_order_lines l JOIN products p ON (p.org_id, p.product_id) = (l.org_id, l.product_id)
      WHERE l.org_id = $1 AND l.po_id = $2 ORDER BY l.product_id`,
    [orgId, o.poId],
  );
  const wrong = received.filter((r) => !rows.some((l) => l.sku === r.sku)).map((r) => r.sku);
  if (wrong.length) return { ok: false, reason: "not_on_order", skus: wrong };
  const items = rows.map((l) => ({ productId: l.product_id, sku: l.sku, ordered: l.quantity, received: received.find((r) => r.sku === l.sku)?.quantity ?? l.quantity }));
  const short = items.filter((i) => i.received !== i.ordered).map((i) => `${i.sku} ${i.received} of ${i.ordered}`).join(", ");
  if (!(await move(db, orgId, o, ["ordered"], "delivered", "delivered", userId, short.slice(0, 300)))) return { ok: false, reason: "status" };
  for (const i of items) {
    if (i.received === 0) continue;
    await lockProduct(db, orgId, i.productId);
    await db.query("INSERT INTO stock_movements (org_id, product_id, quantity, reason, po_id, user_id) VALUES ($1, $2, $3, 'delivered', $4, $5)", [orgId, i.productId, i.received, o.poId, userId]);
  }
  return { ok: true, items: items.map(({ sku, ordered, received }) => ({ sku, ordered, received })) };
}

// --- The reorder form's choices --------------------------------------------------------

export const ReorderChoicesSchema = z.object({
  suppliers: z.array(
    z.object({
      name: z.string(),
      leadTimeDays: z.number().int(),
      items: z.array(
        z.object({ sku: z.string(), name: z.string(), unit: z.string(), unitCost: z.number(), onHand: z.number().int(), onOrder: z.number().int(), reorderPoint: z.number().int(), suggested: z.number().int() }),
      ),
    }),
  ),
  truncated: z.boolean(),
});
export type ReorderChoices = z.infer<typeof ReorderChoicesSchema>;
export const MAX_REORDER_ROWS = 300;

// Every supplier with what it sells. A quantity is suggested only for a product
// that needs it (at or below its reorder point, counting what is on the way),
// and only on its cheapest supplier, so nobody orders the same thing twice.
export async function reorderChoices(db: Client, orgId: string, supplier?: string): Promise<ReorderChoices> {
  const { rows } = await db.query<{ supplier: string; lead_time_days: number; sku: string; name: string; unit: string; unit_cost: number; on_hand: number; on_order: number; reorder_point: number; suggested: number }>(
    `WITH ${STOCK_CTE}
     SELECT * FROM (
       SELECT s.name AS supplier, s.lead_time_days, k.sku, k.name, k.unit, sp.unit_cost::float8 AS unit_cost, k.on_hand, k.on_order, k.reorder_point,
              CASE WHEN k.on_hand + k.on_order <= k.reorder_point
                        AND row_number() OVER (PARTITION BY k.product_id ORDER BY sp.unit_cost, s.lead_time_days, s.supplier_id) = 1
                   THEN LEAST(k.reorder_quantity, $4::int) ELSE 0 END AS suggested
         FROM supplier_prices sp
         JOIN suppliers s ON (s.org_id, s.supplier_id) = (sp.org_id, sp.supplier_id)
         JOIN stock k ON k.product_id = sp.product_id
        WHERE sp.org_id = $1) x
      WHERE $2::text IS NULL OR lower(supplier) = lower($2)
      ORDER BY (suggested > 0) DESC, supplier, name LIMIT $3`,
    [orgId, supplier ?? null, MAX_REORDER_ROWS + 1, MAX_QUANTITY],
  );
  const suppliers = new Map<string, ReorderChoices["suppliers"][number]>();
  for (const r of rows.slice(0, MAX_REORDER_ROWS)) {
    const s = suppliers.get(r.supplier) ?? { name: r.supplier, leadTimeDays: r.lead_time_days, items: [] };
    s.items.push({ sku: r.sku, name: r.name, unit: r.unit, unitCost: r.unit_cost, onHand: r.on_hand, onOrder: r.on_order, reorderPoint: r.reorder_point, suggested: r.suggested });
    suppliers.set(r.supplier, s);
  }
  return { suppliers: [...suppliers.values()], truncated: rows.length > MAX_REORDER_ROWS };
}
