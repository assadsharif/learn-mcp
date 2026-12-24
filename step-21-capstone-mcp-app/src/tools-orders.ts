// The purchase-order tools. Staff ask for an order and record what arrives; a
// manager approves, rejects or cancels. Each tool changes the order in Neon
// first, then wakes the order's Workflow run (src/po-workflow.ts), which places
// an approved order and reminds people of a late one.
import { registerAppTool } from "@modelcontextprotocol/ext-apps/server";
import type { McpServer } from "@modelcontextprotocol/server";
import type { Db } from "./db";
import { z } from "zod";
import { ConfirmTokenSchema, confirmFirst } from "./confirm";
import { MAX_QUANTITY } from "./inventory";
import { logEvent } from "./log";
import { wakeRun } from "./po-workflow";
import {
  type LockedOrder,
  MAX_PO_LINES,
  PO_NUMBER_PATTERN,
  PO_SHOW,
  type PoDetail,
  PoDetailSchema,
  type PoStatus,
  type PoSummary,
  PoSummarySchema,
  ReorderChoicesSchema,
  approve,
  cancel,
  createOrder,
  deliver,
  listOrders,
  lockOrder,
  readOrder,
  reject,
  reorderChoices,
} from "./purchase-orders";
import { readSettings } from "./settings";
import { type HandlerContext, envelopeOf, tenantOf } from "./tenant-context";
import { ADDS_ONCE, CONSEQUENTIAL, Limit, Offset, READ_ONLY, RequestKey, Sku, answer, managerOnly, money, nextOffset, quoted, toolError, withCompany } from "./tool-kit";
import { WIDGETS } from "./widgets";

export const STATUS_TEXT: Record<PoStatus, string> = {
  pending_approval: "waiting for a manager's approval",
  approved: "approved, being placed",
  ordered: "placed, waiting for delivery",
  delivered: "delivered",
  rejected: "rejected",
  cancelled: "cancelled",
  expired: "expired, nobody approved it in time",
};
const orderLine = (o: PoSummary, currency: string) =>
  `- ${o.orderNumber}, ${o.supplier}: ${money(o.total, currency)}, ${o.lines} product(s), ${STATUS_TEXT[o.status]}${o.dueOn && o.status === "ordered" ? `, due ${o.dueOn}${o.overdue ? " (OVERDUE)" : ""}` : ""}`;

function orderText(o: PoDetail, currency: string): string {
  const items = o.items.map((i) => `- ${i.quantity} ${i.unit} ${i.name} (${i.sku}) at ${money(i.unitCost, currency)} = ${money(i.lineTotal, currency)}`);
  const history = o.history.map((h) => `- ${h.at.slice(0, 10)} ${h.event.replace("_", " ")}${h.reason ? `: ${quoted(h.reason)}` : ""}`);
  return [orderLine(o, currency), ...items, `Total ${money(o.total, currency)}. Send it to ${o.supplierEmail}; the app sends no email itself.`, ...(o.note ? [`Note, in the requester's words: ${quoted(o.note)}`] : []), "History:", ...history].join("\n");
}

const OrderNumber = z.string().trim().toUpperCase().regex(PO_NUMBER_PATTERN, { error: "must look like PO-0012" }).describe("The order's number, for example PO-0012. Find it with list_purchase_orders.");
const Items = z
  .array(z.object({ sku: Sku, quantity: z.number().int().min(1).max(MAX_QUANTITY).describe("How many units to order.") }))
  .min(1)
  .max(MAX_PO_LINES)
  .refine((items) => new Set(items.map((i) => i.sku)).size === items.length, { error: "Each product may appear once; add the quantities together." })
  .describe(`What to order, 1 to ${MAX_PO_LINES} products, each once.`);
const OrderOutput = z.object({ order: PoDetailSchema, currency: z.string() });
const Reason = (what: string) => z.string().trim().min(3).max(300).describe(what);

// The order as it is after a change, for the reply and the order card.
async function orderReply(db: Db, orgId: string, orderNumber: string, lead: string) {
  const order = (await readOrder(db, orgId, orderNumber))!;
  const { currency } = await readSettings(db, orgId);
  return answer(`${lead}\n${orderText(order, currency)}`, { order, currency });
}
const notFound = (n: string) => toolError(`There is no order ${n}. Nothing was changed. See list_purchase_orders.`);
const wrongStatus = (n: string, o: Pick<LockedOrder, "status">, action: string) => toolError(`${n} can't be ${action}: it is ${STATUS_TEXT[o.status]}. Nothing was changed.`);

// Before asking a person to approve something on a page, make sure it can
// happen at all: otherwise they approve it and only then hear there is no such
// order. Returns the refusal, or undefined when it's worth asking. The change
// itself checks again, under a lock.
async function cannotBe(action: "rejected" | "cancelled", tool: string, ctx: HandlerContext, orderNumber: string, from: readonly PoStatus[]) {
  const reply = await withCompany(tool, ctx, async (db, orgId) => {
    const order = await readOrder(db, orgId, orderNumber);
    if (!order) return notFound(orderNumber);
    return from.includes(order.status) ? answer("", {}) : wrongStatus(orderNumber, order, action);
  });
  return reply.isError ? reply : undefined;
}

export function registerOrderTools(server: McpServer): void {
  registerAppTool(
    server,
    "open_reorder_form",
    {
      title: "Open the reorder form",
      _meta: { ui: { resourceUri: WIDGETS.reorderForm.uri } },
      description:
        "Open the reorder form, with every supplier's products and suggested quantities already filled in for what is low. Use it when the user wants to order or restock but hasn't said what or how many: \"what should I reorder?\", \"let's restock\". Call it on its own: it already knows the levels, what is on the way and the cheapest supplier. Not for \"order 100 sugar from Karachi Mills\": the form suggests only what is low, so call create_purchase_order instead. It only opens the form and changes nothing; the user reviews it and sends it. Don't use it just to look at levels (show_stock).",
      inputSchema: z.object({ supplier: z.string().trim().min(1).max(120).optional().describe("Only this supplier, by its exact name.") }),
      outputSchema: ReorderChoicesSchema.extend({ currency: z.string() }),
      annotations: READ_ONLY,
    },
    async ({ supplier }, ctx) =>
      withCompany("open_reorder_form", ctx, async (db, orgId) => {
        const choices = await reorderChoices(db, orgId, supplier);
        const { currency } = await readSettings(db, orgId);
        const lines = choices.suppliers.flatMap((s) => {
          const wanted = s.items.filter((i) => i.suggested > 0);
          return wanted.length ? [`${s.name} (${s.leadTimeDays} day(s) to deliver):`, ...wanted.map((i) => `- ${i.suggested} ${i.unit} ${i.name} (${i.sku}) at ${money(i.unitCost, currency)}; ${i.onHand} left, ${i.onOrder} on the way`)] : [];
        });
        const text = choices.suppliers.length === 0
          ? "No supplier with that name has a price list yet, so there is nothing to order from. See list_suppliers."
          : lines.length ? `Suggested, from the cheapest supplier of each product:\n${lines.join("\n")}\nNothing is ordered yet. If no form is shown, ask the user what to order and use create_purchase_order.` : "Nothing needs reordering now: every product with a supplier is above its reorder point, counting what is on the way.";
        return answer(text, { ...choices, currency });
      }),
  );

  server.registerTool(
    "create_purchase_order",
    {
      title: "Ask for a purchase order",
      description:
        "Create a purchase order for ONE supplier, as a request that waits for a manager's approval. Call it straight away when the user says what to order, how many and from whom: \"order 100 sugar from Karachi Mills\". No form and no extra question first: it buys nothing by itself, because a manager must approve it. Anyone in the company may do this. Prices come from the supplier's price list on the server, never from the chat. If the user hasn't said what or how many, use open_reorder_form. Tell the user the order number.",
      inputSchema: z.object({
        supplier: z.string().trim().min(1).max(120).describe("The supplier's name, exactly as list_suppliers shows it."),
        items: Items,
        note: z.string().trim().max(500).optional().describe("Optional, in the user's words, for the manager."),
        request_key: RequestKey,
      }),
      outputSchema: OrderOutput,
      annotations: ADDS_ONCE,
    },
    async ({ supplier, items, note, request_key }, ctx) => {
      let runId = "";
      const reply = await withCompany("create_purchase_order", ctx, async (db, orgId, userId) => {
        const r = await createOrder(db, orgId, userId, { supplier, items, note, requestKey: request_key });
        if (!r.ok) {
          return r.reason === "no_supplier"
            ? toolError(`There is no supplier named ${supplier}. Nothing was created. See list_suppliers.`)
            : toolError(`${supplier} has no price for: ${r.skus.join(", ")}. Nothing was created. Check the codes with show_stock, or who sells them with get_product.`);
        }
        runId = r.runId;
        return orderReply(db, orgId, r.orderNumber, r.repeated ? "That order was already created; here it is." : "Created. A manager must approve it before it is placed.");
      });
      if (!reply.isError) await wake(ctx, (reply.structuredContent as { order: PoDetail }).order.orderNumber, runId);
      return reply;
    },
  );

  server.registerTool(
    "list_purchase_orders",
    {
      title: "List purchase orders",
      description:
        "List the company's purchase orders, newest first: supplier, total, status and due date. Use it for \"what are we waiting for?\", \"which orders need my approval?\" (show: pending_approval) or \"what is late?\" (show: overdue). To see one order in full, use get_purchase_order.",
      inputSchema: z.object({
        show: z.enum(PO_SHOW).default("open").describe("open (default: waiting for approval or delivery), overdue, all, or one status."),
        supplier: z.string().trim().min(1).max(120).optional().describe("Only this supplier, by its exact name."),
        limit: Limit(50, 25),
        offset: Offset,
      }),
      outputSchema: z.object({ orders: z.array(PoSummarySchema), total: z.number().int(), currency: z.string(), nextOffset: z.number().int().optional() }),
      annotations: READ_ONLY,
    },
    async ({ show, supplier, limit, offset }, ctx) =>
      withCompany("list_purchase_orders", ctx, async (db, orgId) => {
        const { orders, total } = await listOrders(db, orgId, { show, supplier, limit, offset });
        const { currency } = await readSettings(db, orgId);
        return answer(orders.length ? `${orders.length} of ${total} order(s):\n${orders.map((o) => orderLine(o, currency)).join("\n")}` : "No orders match.", { orders, total, currency, ...nextOffset(offset, orders.length, total) });
      }),
  );

  registerAppTool(
    server,
    "get_purchase_order",
    {
      title: "Show a purchase order",
      _meta: { ui: { resourceUri: WIDGETS.orderCard.uri } },
      description:
        "Show one purchase order in full, as an order card: products, prices, total, supplier contact, status and history. Use it when the user asks about a particular order, or before a manager decides on one. Don't use it to find or compare orders (list_purchase_orders).",
      inputSchema: z.object({ order_number: OrderNumber }),
      outputSchema: OrderOutput.extend({ youMay: z.array(z.enum(["approve", "receive"])) }),
      annotations: READ_ONLY,
    },
    async ({ order_number }, ctx) =>
      withCompany("get_purchase_order", ctx, async (db, orgId) => {
        const order = await readOrder(db, orgId, order_number);
        if (!order) return notFound(order_number);
        const { currency } = await readSettings(db, orgId);
        // Which buttons the card shows. The tools check again: a button is not a permission.
        const youMay = order.status === "pending_approval" && tenantOf(ctx).role === "manager" ? ["approve"] : order.status === "ordered" ? ["receive"] : [];
        return answer(orderText(order, currency), { order, currency, youMay });
      }),
  );

  server.registerTool(
    "approve_purchase_order",
    {
      title: "Approve a purchase order",
      description:
        "Approve a waiting purchase order, which commits the company to buy it. Only managers may do this, and the user must approve it on a page first. A moment later the app marks it placed and works out the due date. The app sends no email: tell the user to send the order to the supplier themselves. Show the order first with get_purchase_order. Only call it when the user said to approve this order.",
      inputSchema: z.object({ order_number: OrderNumber, confirm_token: ConfirmTokenSchema }),
      outputSchema: OrderOutput,
      annotations: CONSEQUENTIAL,
    },
    async ({ order_number, confirm_token }, ctx) => {
      if (tenantOf(ctx).role !== "manager") return managerOnly("approve orders");
      // The page must say what the money is for, so read the order first.
      let seen: PoDetail | null = null;
      let currency = "";
      const problem = await withCompany("approve_purchase_order", ctx, async (db, orgId) => {
        seen = await readOrder(db, orgId, order_number);
        currency = (await readSettings(db, orgId)).currency;
        return answer("", {});
      });
      if (problem.isError) return problem;
      const order = seen as PoDetail | null;
      if (!order) return notFound(order_number);
      if (order.status !== "pending_approval") return toolError(`${order_number} can't be approved: it is ${STATUS_TEXT[order.status]}. Nothing was changed.`);
      const gate = await confirmFirst(ctx, {
        tool: "approve_purchase_order",
        // The total is part of what is approved: a different order can't use this approval.
        args: { order_number, total: order.total },
        summary: `Approve ${order_number}: buy ${order.items.map((i) => `${i.quantity} ${i.unit} ${i.name}`).join(", ").slice(0, 600)} from ${order.supplier} for ${money(order.total, currency)}.`,
        confirmToken: confirm_token,
      });
      if (!gate.ok) return gate.reply;
      return change(ctx, "approve_purchase_order", order_number, async (db, orgId, o, userId) => {
        if (!(await approve(db, orgId, o, userId))) return wrongStatus(order_number, o, "approved");
        logEvent({ event: "po_approved", orgId, userId, poNumber: order_number, selfApproved: o.createdBy === userId, outcome: "ok" });
        return orderReply(db, orgId, order_number, `Approved. Now send the order to the supplier: the app sends no email.`);
      });
    },
  );

  server.registerTool(
    "reject_purchase_order",
    {
      title: "Reject a purchase order",
      description: "Reject a purchase order that is waiting for approval, with a reason its requester will see. Only managers may do this, and it can't be undone (a new order can be made), so the user must approve it on a page first.",
      inputSchema: z.object({ order_number: OrderNumber, reason: Reason("Why, in the manager's words."), confirm_token: ConfirmTokenSchema }),
      outputSchema: OrderOutput,
      annotations: CONSEQUENTIAL,
    },
    async ({ order_number, reason, confirm_token }, ctx) => {
      if (tenantOf(ctx).role !== "manager") return managerOnly("reject orders");
      const problem = await cannotBe("rejected", "reject_purchase_order", ctx, order_number, ["pending_approval"]);
      if (problem) return problem;
      const gate = await confirmFirst(ctx, { tool: "reject_purchase_order", args: { order_number, reason }, summary: `Reject ${order_number}. Reason: ${reason}`, confirmToken: confirm_token });
      if (!gate.ok) return gate.reply;
      return change(ctx, "reject_purchase_order", order_number, async (db, orgId, o, userId) =>
        (await reject(db, orgId, o, userId, reason)) ? orderReply(db, orgId, order_number, "Rejected.") : wrongStatus(order_number, o, "rejected"),
      );
    },
  );

  server.registerTool(
    "cancel_purchase_order",
    {
      title: "Cancel a purchase order",
      description:
        "Cancel a purchase order that hasn't been delivered, for example because the supplier can't deliver. Only managers may do this, and it can't be undone, so the user must approve it on a page first. It changes only this app: if the supplier already has the order, the user must tell them.",
      inputSchema: z.object({ order_number: OrderNumber, reason: Reason("Why, in the manager's words."), confirm_token: ConfirmTokenSchema }),
      outputSchema: OrderOutput,
      annotations: CONSEQUENTIAL,
    },
    async ({ order_number, reason, confirm_token }, ctx) => {
      if (tenantOf(ctx).role !== "manager") return managerOnly("cancel orders");
      const problem = await cannotBe("cancelled", "cancel_purchase_order", ctx, order_number, ["pending_approval", "approved", "ordered"]);
      if (problem) return problem;
      const gate = await confirmFirst(ctx, { tool: "cancel_purchase_order", args: { order_number, reason }, summary: `Cancel ${order_number}. Reason: ${reason}`, confirmToken: confirm_token });
      if (!gate.ok) return gate.reply;
      return change(ctx, "cancel_purchase_order", order_number, async (db, orgId, o, userId) =>
        (await cancel(db, orgId, o, userId, reason)) ? orderReply(db, orgId, order_number, "Cancelled. If the supplier already has the order, tell them.") : wrongStatus(order_number, o, "cancelled"),
      );
    },
  );

  server.registerTool(
    "receive_delivery",
    {
      title: "Record a delivery",
      description:
        "Record that a placed purchase order arrived: its products go into stock and the order is closed. Anyone in the company may do this. If something was missing or extra, list only those products in received, with what really came (0 for nothing); everything else counts as delivered in full. An order is received once: make a new order for what was missing. Only call it when the user says the goods arrived.",
      inputSchema: z.object({
        order_number: OrderNumber,
        received: z
          .array(z.object({ sku: Sku, quantity: z.number().int().min(0).max(MAX_QUANTITY) }))
          .max(MAX_PO_LINES)
          .refine((items) => new Set(items.map((i) => i.sku)).size === items.length, { error: "Each product may appear once." })
          .default([])
          .describe("Only the products whose quantity differs from the order. Leave out if everything came."),
      }),
      outputSchema: OrderOutput.extend({ items: z.array(z.object({ sku: z.string(), ordered: z.number().int(), received: z.number().int() })) }),
      annotations: ADDS_ONCE,
    },
    async ({ order_number, received }, ctx) =>
      change(ctx, "receive_delivery", order_number, async (db, orgId, o, userId) => {
        const r = await deliver(db, orgId, o, userId, received);
        if (!r.ok) return r.reason === "status" ? wrongStatus(order_number, o, "received") : toolError(`Not on ${order_number}: ${r.skus.join(", ")}. Nothing was recorded.`);
        const reply = await orderReply(db, orgId, order_number, `Received. In stock now: ${r.items.map((i) => `${i.sku} +${i.received}${i.received === i.ordered ? "" : ` (ordered ${i.ordered})`}`).join(", ")}.`);
        return { ...reply, structuredContent: { ...(reply.structuredContent as object), items: r.items } };
      }),
  );
}

// One change to one order: lock it, let `fn` decide, and once that is saved wake
// the order's run.
async function change(ctx: HandlerContext, tool: string, orderNumber: string, fn: (db: Db, orgId: string, o: LockedOrder, userId: string) => Promise<ReturnType<typeof toolError>>) {
  let runId = "";
  const reply = await withCompany(tool, ctx, async (db, orgId, userId) => {
    const o = await lockOrder(db, orgId, orderNumber);
    if (!o) return notFound(orderNumber);
    runId = o.runId;
    return fn(db, orgId, o, userId);
  });
  if (!reply.isError) await wake(ctx, orderNumber, runId);
  return reply;
}

// The change is already saved, so a run that can't be reached doesn't undo it:
// it is in the log, and the run looks again by itself within a day.
const wake = (ctx: HandlerContext, orderNumber: string, runId: string) => wakeRun({ tenant: envelopeOf(tenantOf(ctx)), orderNumber }, runId);
