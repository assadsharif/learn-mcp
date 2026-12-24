// The life of a purchase order, and the Workflow that follows it
// (src/po-workflow.ts): placing an approved order, checking the approver again
// at that moment, reminders for a late delivery, and giving up on one that
// nobody approved.
import { introspectWorkflowInstance } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { APPROVAL_DAYS, APPROVER_LEFT, MAX_REMINDERS, lookAt, wakeRun } from "../src/po-workflow";
import { inTenantTransaction } from "../src/tenant";
import { callApproved, callTool, ok, textOf } from "./mcp";
import { rowsOf, withOwnerDb } from "./owner-db";
import { type Companies, addPerson, removePerson, setRole, twoCompanies } from "./tenancy/companies";

let c: Companies;
beforeAll(async () => {
  c = await twoCompanies("orders");
});

const DAY = 24 * 60 * 60 * 1000;
const inDays = (n: number) => new Date(Date.now() + n * DAY);
const newOrder = async (items = [{ sku: "SUGAR-1KG", quantity: 10 }]) => (await ok(callTool(c.aStaff.accessToken, "create_purchase_order", { supplier: "Karachi Mills", items }))).order.orderNumber as string;
const read = async (n: string) => (await ok(callTool(c.aStaff.accessToken, "get_purchase_order", { order_number: n }))).order;
const eventsOf = async (n: string) => (await read(n)).history.map((h: any) => h.event);
const level = async (sku: string) => (await ok(callTool(c.aStaff.accessToken, "get_product", { sku }))).product.onHand;
const params = (orderNumber: string, orgId = c.aManager.orgId) => ({ tenant: { orgId, userId: c.aStaff.userId, requestId: crypto.randomUUID() }, orderNumber });
const runIdOf = async (n: string) => (await rowsOf<{ run_id: string }>(c.aManager.orgId, "SELECT run_id FROM purchase_orders WHERE org_id = $1 AND po_number = $2", [n]))[0]!.run_id;
const look = async (n: string, now = new Date()) => lookAt(params(n), await runIdOf(n), now);
const approve = (n: string, who: { accessToken: string; cookie: string } = c.aManager) => callApproved(who, "approve_purchase_order", { order_number: n });

describe("creating an order", () => {
  it("takes the prices from the price list, numbers it, and starts its run with the company's envelope", async () => {
    const n = await newOrder([{ sku: "SUGAR-1KG", quantity: 10 }, { sku: "OIL-1L", quantity: 2 }]);
    expect(await read(n)).toMatchObject({ status: "pending_approval", total: 10 * 145 + 2 * 520, lines: 2 });
    expect(env.PO_WORKFLOW.create).toHaveBeenCalledWith({ id: await runIdOf(n), params: { tenant: { orgId: c.aManager.orgId, userId: c.aStaff.userId, requestId: expect.any(String) }, orderNumber: n } });
  });

  it("a price in the arguments is ignored", async () => {
    const { order } = await ok(callTool(c.aStaff.accessToken, "create_purchase_order", { supplier: "Karachi Mills", items: [{ sku: "SUGAR-1KG", quantity: 1, unit_cost: 0.01 }] }));
    expect(order.total).toBe(145);
  });

  it("the same request twice, even at the same moment, makes one order", async () => {
    const send = () => ok(callTool(c.aStaff.accessToken, "create_purchase_order", { supplier: "Karachi Mills", items: [{ sku: "OIL-1L", quantity: 1 }], request_key: "order-twice" }));
    const [a, b] = await Promise.all([send(), send()]);
    expect(a.order.orderNumber).toBe(b.order.orderNumber);
  });

  it("many at once each get their own number", async () => {
    const numbers = await Promise.all(Array.from({ length: 5 }, () => newOrder()));
    expect(new Set(numbers).size).toBe(5);
  });

  it("names the products this supplier doesn't sell, and creates nothing", async () => {
    const before = (await rowsOf(c.aManager.orgId, "SELECT 1 FROM purchase_orders WHERE org_id = $1")).length;
    const reply = await callTool(c.aStaff.accessToken, "create_purchase_order", { supplier: "Karachi Mills", items: [{ sku: "OIL-1L", quantity: 1 }, { sku: "TEA-250G", quantity: 1 }] });
    expect(textOf(reply)).toContain("Karachi Mills has no price for: TEA-250G");
    expect((await rowsOf(c.aManager.orgId, "SELECT 1 FROM purchase_orders WHERE org_id = $1")).length).toBe(before);
  });

  it("is saved even when its run can't be started, and the next change starts it", async () => {
    vi.mocked(env.PO_WORKFLOW.create).mockRejectedValueOnce(new Error("Workflows is down"));
    const n = await newOrder();
    await ok(approve(n));
    expect(env.PO_WORKFLOW.create).toHaveBeenLastCalledWith(expect.objectContaining({ id: await runIdOf(n) }));
  });
});

describe("from approval to delivery", () => {
  it("approved, placed with a due date, delivered: the stock goes up once", async () => {
    const n = await newOrder([{ sku: "SUGAR-1KG", quantity: 20 }]);
    expect(textOf(await approve(n))).toContain("the app sends no email");
    expect(await look(n)).toMatchObject({ status: "ordered" });
    const placed = await read(n);
    expect(placed.dueOn).toBe(new Date(Date.now() + 3 * DAY).toISOString().slice(0, 10)); // Karachi Mills: 3 days
    const before = await level("SUGAR-1KG");
    await ok(callTool(c.aStaff.accessToken, "receive_delivery", { order_number: n }));
    expect(await level("SUGAR-1KG")).toBe(before + 20);
    expect(textOf(await callTool(c.aStaff.accessToken, "receive_delivery", { order_number: n }))).toContain("can't be received: it is delivered");
    expect(await level("SUGAR-1KG")).toBe(before + 20);
    expect(await look(n)).toEqual({ status: "delivered", sleep: null });
    expect(await eventsOf(n)).toEqual(["created", "approved", "ordered", "delivered"]);
  });

  it("a short delivery adds what really came", async () => {
    const n = await newOrder([{ sku: "SUGAR-1KG", quantity: 20 }, { sku: "OIL-1L", quantity: 5 }]);
    await approve(n);
    await look(n);
    const before = [await level("SUGAR-1KG"), await level("OIL-1L")] as const;
    expect(textOf(await callTool(c.aStaff.accessToken, "receive_delivery", { order_number: n, received: [{ sku: "RICE-5KG", quantity: 1 }] }))).toContain(`Not on ${n}: RICE-5KG`);
    const { items } = await ok(callTool(c.aStaff.accessToken, "receive_delivery", { order_number: n, received: [{ sku: "SUGAR-1KG", quantity: 12 }] }));
    expect(items).toContainEqual({ sku: "SUGAR-1KG", ordered: 20, received: 12 });
    expect([await level("SUGAR-1KG"), await level("OIL-1L")]).toEqual([before[0] + 12, before[1] + 5]);
  });

  it("an order can't be received before it is placed, or changed once it is over", async () => {
    const n = await newOrder();
    expect(textOf(await callTool(c.aStaff.accessToken, "receive_delivery", { order_number: n }))).toContain("waiting for a manager's approval");
    await ok(callApproved(c.aManager, "reject_purchase_order", { order_number: n, reason: "too much sugar" }));
    expect((await read(n)).history.at(-1)).toMatchObject({ event: "rejected", reason: "too much sugar", byApp: false });
    expect(textOf(await approve(n))).toContain("can't be approved: it is rejected");
    expect((await callApproved(c.aManager, "cancel_purchase_order", { order_number: n, reason: "again" })).result?.isError).toBe(true);
    expect(await look(n)).toEqual({ status: "rejected", sleep: null });
  });

  it("nobody is sent to the approval page for an order that can't be rejected or cancelled", async () => {
    for (const tool of ["reject_purchase_order", "cancel_purchase_order"]) {
      const said = textOf(await callTool(c.aManager.accessToken, tool, { order_number: "PO-9999", reason: "not real" }));
      expect(said).toContain("There is no order PO-9999");
      expect(said).not.toContain("/approve?id=");
    }
    const n = await newOrder();
    await ok(callApproved(c.aManager, "reject_purchase_order", { order_number: n, reason: "not needed" }));
    const again = textOf(await callTool(c.aManager.accessToken, "reject_purchase_order", { order_number: n, reason: "not needed" }));
    expect(again).toContain("can't be rejected: it is rejected");
  });

  it("two managers approving at the same moment: it is approved once", async () => {
    const other = await addPerson(c.aManager.orgId, "a-second.orders@tenancy.test", "manager");
    const n = await newOrder();
    await Promise.all([approve(n), approve(n, other)]);
    expect((await eventsOf(n)).filter((e: string) => e === "approved")).toHaveLength(1);
  });
});

describe("the approver's right is checked again at the moment the order is placed", () => {
  it.each([["demoted", (p: Parameters<typeof removePerson>[0]) => setRole(p, "staff")], ["removed", removePerson]] as const)("an approver who was %s since: not placed, back to waiting", async (how, loseIt) => {
    const p = await addPerson(c.aManager.orgId, `a-${how}.orders@tenancy.test`, "manager");
    const n = await newOrder();
    await ok(approve(n, p));
    await loseIt(p);
    expect((await look(n)).status).toBe("pending_approval");
    const o = await read(n);
    expect(o).toMatchObject({ status: "pending_approval", dueOn: null });
    expect(o.history.at(-1)).toMatchObject({ event: "approval_void", reason: APPROVER_LEFT, byApp: true });
    // Another manager can approve it, and then it is placed.
    await ok(approve(n));
    expect((await look(n)).status).toBe("ordered");
  });

  it("an app problem while checking the role places nothing", async () => {
    const n = await newOrder();
    await ok(approve(n));
    const prepare = vi.spyOn(env.AUTH_DB, "prepare").mockImplementation(() => {
      throw new Error("D1 is down");
    });
    await expect(look(n)).rejects.toThrow();
    prepare.mockRestore();
    expect((await read(n)).status).toBe("approved");
  });
});

describe("time passing", () => {
  it("nobody approves: it waits a day at a time, then expires", async () => {
    const n = await newOrder();
    expect(await look(n, inDays(APPROVAL_DAYS - 1))).toEqual({ status: "pending_approval", sleep: 86_400 });
    expect(await look(n, inDays(APPROVAL_DAYS + 1))).toEqual({ status: "expired", sleep: null });
    expect(await look(n, inDays(APPROVAL_DAYS + 2))).toEqual({ status: "expired", sleep: null });
    expect((await eventsOf(n)).filter((e: string) => e === "expired")).toHaveLength(1);
  });

  it(`a late delivery is reminded every reminder_days, ${MAX_REMINDERS} times at most, and stays open`, async () => {
    const n = await newOrder();
    await ok(approve(n));
    await look(n); // placed; due in 3 days, and the default interval is 3
    const reminders = async () => (await eventsOf(n)).filter((e: string) => e === "reminder").length;
    const asleep = await look(n, inDays(4));
    expect(asleep.status).toBe("ordered");
    expect(asleep.sleep).toBeGreaterThan(0);
    expect(await reminders()).toBe(0);
    for (const [day, sent] of [[7, 1], [7.1, 1], [10, 2], [13, 3], [30, 3]] as const) {
      await look(n, inDays(day));
      expect(await reminders(), `day ${day}`).toBe(sent);
    }
    expect((await look(n, inDays(40))).sleep).toBeNull();
    expect((await read(n)).status).toBe("ordered");
  });
});

describe("a run only ever touches its own order", () => {
  it("another company's envelope, or another run's ID, finds nothing", async () => {
    const n = await newOrder();
    await ok(approve(n));
    // PO-0001 exists in both companies.
    expect(await lookAt(params("PO-0001", c.bManager.orgId), await runIdOf("PO-0001"))).toEqual({ status: "missing", sleep: null });
    expect(await lookAt(params(n), crypto.randomUUID())).toEqual({ status: "missing", sleep: null });
    expect((await read(n)).status).toBe("approved");
  });
});

describe("a real run in the Workflows engine", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    vi.spyOn(env.CSV_IMPORTS, "sendBatch").mockResolvedValue(undefined as never);
  });

  it("sleeps until the manager approves, places the order, and ends when it is delivered", async () => {
    // Made by hand, so the run can be watched from its first step.
    vi.spyOn(env.PO_WORKFLOW, "create").mockResolvedValueOnce({} as never);
    const n = await newOrder();
    const id = await runIdOf(n);
    await using run = await introspectWorkflowInstance(env.PO_WORKFLOW, id);
    expect(await wakeRun(params(n), id)).toBe(true);
    expect(await run.waitForStepResult({ name: "look-1" })).toMatchObject({ status: "pending_approval" });
    await ok(approve(n));
    expect(await run.waitForStepResult({ name: "look-2" })).toMatchObject({ status: "ordered" });
    expect(await run.waitForStepResult({ name: "look-3" })).toMatchObject({ status: "ordered" });
    await ok(callTool(c.aStaff.accessToken, "receive_delivery", { order_number: n }));
    await run.waitForStatus("complete");
    expect(await run.getOutput()).toEqual({ status: "delivered" });
  });

  it("a step that fails is tried again, and the order is still placed once", async () => {
    vi.spyOn(env.PO_WORKFLOW, "create").mockResolvedValueOnce({} as never);
    const n = await newOrder();
    vi.spyOn(env.PO_WORKFLOW, "get").mockRejectedValueOnce(new Error("no such run"));
    vi.spyOn(env.PO_WORKFLOW, "create").mockResolvedValueOnce({} as never);
    await ok(approve(n));
    const id = await runIdOf(n);
    await using run = await introspectWorkflowInstance(env.PO_WORKFLOW, id);
    await run.modify(async (m) => {
      await m.disableRetryDelays();
      await m.mockStepError({ name: "look-1" }, new Error("Neon didn't answer"), 2);
    });
    await env.PO_WORKFLOW.create({ id, params: params(n) });
    expect(await run.waitForStepResult({ name: "look-1" })).toMatchObject({ status: "ordered" });
    expect(await eventsOf(n)).toEqual(["created", "approved", "ordered"]);
    await ok(callApproved(c.aManager, "cancel_purchase_order", { order_number: n, reason: "test is over" }));
    await run.waitForStatus("complete");
  });
});

describe("open_reorder_form", () => {
  it("suggests each low product once, from its cheapest supplier, and not when enough is on the way", async () => {
    const t = c.aManager.accessToken;
    const suggested = async () => {
      const { suppliers } = await ok(callTool(t, "open_reorder_form"));
      return suppliers.flatMap((s: any) => s.items.filter((i: any) => i.suggested > 0 && i.sku === "OIL-1L").map((i: any) => [s.name, i.suggested]));
    };
    await withOwnerDb((db) => inTenantTransaction(db, c.aManager.orgId, () => db.query("UPDATE purchase_orders SET status = 'cancelled' WHERE org_id = $1 AND status <> 'delivered'", [c.aManager.orgId])));
    await ok(callTool(t, "record_stock_change", { sku: "OIL-1L", change: "counted", quantity: 60 })); // exactly at the reorder point
    expect(await suggested()).toEqual([["Clifton Wholesale", 240]]); // 495, against 520 at Karachi Mills
    const { order } = await ok(callTool(t, "create_purchase_order", { supplier: "Clifton Wholesale", items: [{ sku: "OIL-1L", quantity: 240 }] }));
    expect(await suggested()).toEqual([["Clifton Wholesale", 240]]); // only asked for: nothing is coming yet
    await ok(approve(order.orderNumber));
    expect(await suggested()).toEqual([]);
  });
});
