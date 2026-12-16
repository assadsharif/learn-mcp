// The queue consumer (step 12, instruction 5). Each test starts an import with
// the real bulk_import_orders tool, takes the messages it sent (the queue
// itself is replaced by a spy), and delivers them to the Worker's queue()
// handler by hand: once, twice, late, or after something went wrong.
import { createExecutionContext, createMessageBatch, getQueueResult } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { Client } from "pg";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { DEAD_LETTER_QUEUE, GAVE_UP, IMPORT_QUEUE } from "../../src/imports-consumer";
import { IMPORT_HEADER_WITH_PRICE, type ImportMessage } from "../../src/imports";
import worker from "../../src/index";
import { inTenantTransaction } from "../../src/tenant";
import { callTool, textOf } from "../mcp";
import { registerTenant } from "../oauth";
import { withDedicatedOwnerDb, withOwnerDb } from "../owner-db";
import { type Companies, setRole, twoCompanies } from "./companies";

const HEADER = IMPORT_HEADER_WITH_PRICE.join(",");
const OIL = "Cooking Oil 1L";
const A_CUSTOMER = "buy@ayeshatraders.example";
const row = (n: string, { date = "2025-01-15", email = A_CUSTOMER, product = OIL, quantity = "2", price = "" } = {}) =>
  `${n},${date},${email},${product},${quantity},${price}`;

let c: Companies;
let sent: ImportMessage[];

beforeAll(async () => {
  c = await twoCompanies("consumer");
});
beforeEach(() => {
  sent = [];
  vi.spyOn(env.ORDER_IMPORTS, "sendBatch").mockImplementation(async (batch) => {
    sent.push(...[...batch].map((m) => m.body as ImportMessage));
    return { metadata: { metrics: { backlogCount: 0, backlogBytes: 0 } } };
  });
});
afterEach(() => vi.restoreAllMocks());

// Starts an import and returns its ID and messages.
async function start(rows: string[], token = c.aAdmin.accessToken): Promise<{ id: string; messages: ImportMessage[] }> {
  const reply = await callTool(token, "bulk_import_orders", { csv: [HEADER, ...rows].join("\n") });
  expect(reply.result?.isError, textOf(reply)).toBeFalsy();
  return { id: (reply.result?.structuredContent as { import_id: string }).import_id, messages: sent.splice(0) };
}

// Delivers message bodies to the Worker, and says which were acknowledged and
// which will be retried.
async function deliver(bodies: unknown[], { queue = IMPORT_QUEUE, attempts = 1 } = {}) {
  const batch = createMessageBatch(
    queue,
    bodies.map((body, i) => ({ id: `m${i}`, timestamp: new Date(), attempts, body })),
  );
  const ctx = createExecutionContext();
  await worker.queue(batch);
  const result = await getQueueResult(batch, ctx);
  return { acked: result.explicitAcks, retried: result.retryMessages, retryAll: result.retryBatch.retry };
}

const asOwner = <T>(orgId: string, fn: (db: Client) => Promise<T>, dedicated = false): Promise<T> =>
  (dedicated ? withDedicatedOwnerDb : withOwnerDb)((db) => inTenantTransaction(db, orgId, () => fn(db)));

async function importOf(id: string, orgId = c.aAdmin.orgId, dedicated = false) {
  return asOwner(
    orgId,
    async (db) => {
      const i = (await db.query<{ status: string; stop_reason: string | null; finished: boolean }>("SELECT status, stop_reason, finished_at IS NOT NULL AS finished FROM order_imports WHERE org_id = $1 AND import_id = $2", [orgId, id])).rows[0];
      const lines = (await db.query<{ row_number: number; outcome: string; reason: string | null }>("SELECT row_number, outcome, reason FROM order_import_rows WHERE org_id = $1 AND import_id = $2 ORDER BY row_number", [orgId, id])).rows;
      return { ...i, lines, failed: Object.fromEntries(lines.filter((l) => l.outcome === "failed").map((l) => [l.row_number, l.reason])) };
    },
    dedicated,
  );
}

// Saved order lines whose order number starts with `prefix`.
const ordersOf = (prefix: string, orgId = c.aAdmin.orgId, dedicated = false) =>
  asOwner(
    orgId,
    async (db) =>
      (
        await db.query<{ order_number: string; quantity: number; price: number; list: number }>(
          `SELECT o.order_number, i.quantity, i.unit_price::float8 AS price, p.list_price::float8 AS list
           FROM orders o JOIN order_items i USING (org_id, order_id) JOIN products p USING (org_id, product_id)
           WHERE o.org_id = $1 AND o.order_number LIKE $2 || '%' ORDER BY o.order_number, p.name`,
          [orgId, prefix],
        )
      ).rows,
    dedicated,
  );
const numbersOf = async (prefix: string) => (await ordersOf(prefix)).map((o) => o.order_number);

describe("saving the orders", () => {
  it("saves every order, records every line and finishes the import", async () => {
    const { id, messages } = await start([row("OK-1", { price: "123.45" }), row("OK-2")]);
    expect(await deliver(messages)).toEqual({ acked: ["m0"], retried: [], retryAll: false });

    const orders = await ordersOf("OK-");
    expect(orders.map((o) => [o.order_number, o.quantity])).toEqual([["OK-1", 2], ["OK-2", 2]]);
    expect(orders[0]!.price).toBe(123.45); // the file's price
    expect(orders[1]!.price).toBe(orders[1]!.list); // no price: the list price
    expect(await importOf(id)).toMatchObject({ status: "done", finished: true, failed: {} });
  });

  it("finishes only when the last message is done, whatever order they arrive in", async () => {
    const { id, messages } = await start(Array.from({ length: 60 }, (_, i) => row(`LAST-${i}`)));
    expect(messages).toHaveLength(2);
    await deliver([messages[1]]);
    expect(await importOf(id)).toMatchObject({ status: "running", finished: false });
    await deliver([messages[0]]);
    expect(await importOf(id)).toMatchObject({ status: "done", finished: true });
    expect(await ordersOf("LAST-")).toHaveLength(60);
  });

  it("fails only the orders with a problem, each with its own reason", async () => {
    const taken = await start([row("MIX-TAKEN")]);
    await deliver(taken.messages);

    const { id, messages } = await start([
      row("MIX-GOOD"),
      row("MIX-DATE", { date: "2025-02-30" }),
      row("MIX-CUST", { email: "nobody@nowhere.test" }),
      row("MIX-PROD"),
      row("MIX-PROD", { product: "Moon Dust" }),
      row("MIX-TAKEN"),
      row("MIX-ALSO-GOOD"),
    ]);
    expect((await deliver(messages)).acked).toEqual(["m0"]); // nothing here is worth a retry
    expect(await importOf(id)).toMatchObject({
      status: "done_with_errors",
      finished: true,
      failed: {
        3: "order_date must be a real date written YYYY-MM-DD.",
        4: "No customer with the email nobody@nowhere.test.",
        5: "Not imported, because line 6 of the same order has a problem.",
        6: 'No product named "Moon Dust".',
        7: "Order number MIX-TAKEN already exists.",
      },
    });
    expect(await numbersOf("MIX-")).toEqual(["MIX-ALSO-GOOD", "MIX-GOOD", "MIX-TAKEN"]);
  });

  it("undoes only the order the database itself refuses", async () => {
    const { id, messages } = await start([row("DBREF-1"), row("DBREF-2"), row("DBREF-3")]);
    // A real SQL error (class 22) in place of the second order's INSERT.
    breakQuery("DBREF-2", (run) => run("SELECT 1/0"));
    expect((await deliver(messages)).acked).toEqual(["m0"]);
    expect(await importOf(id)).toMatchObject({ status: "done_with_errors", failed: { 3: "The database refused this order." } });
    expect(await numbersOf("DBREF-")).toEqual(["DBREF-1", "DBREF-3"]);
  });
});

// Replaces the INSERT of one order with something that fails.
function breakQuery(orderNumber: string, fail: (run: (sql: string) => unknown) => unknown) {
  const real = Client.prototype.query;
  vi.spyOn(Client.prototype, "query").mockImplementation(function (this: Client, ...args: unknown[]) {
    const run = (...a: unknown[]) => (real as (...a: unknown[]) => unknown).apply(this, a);
    const [sql, params] = args;
    return (typeof sql === "string" && sql.includes("INSERT INTO orders ") && (params as unknown[]).includes(orderNumber) ? fail(run) : run(...args)) as never;
  });
}

describe("the same message again", () => {
  it("changes nothing when it was saved but never acknowledged", async () => {
    const { id, messages } = await start([row("TWICE-1"), row("TWICE-2", { quantity: "0" })]);
    await deliver(messages); // saved; now pretend the Worker stopped before msg.ack()
    const before = { orders: await ordersOf("TWICE-"), import: await importOf(id) };
    expect((await deliver(messages, { attempts: 2 })).acked).toEqual(["m0"]);
    expect({ orders: await ordersOf("TWICE-"), import: await importOf(id) }).toEqual(before);
  });

  it("saves each order once when it is delivered twice at the same moment", async () => {
    const { id, messages } = await start([row("SAMETIME-1"), row("SAMETIME-2")]);
    await Promise.all([deliver(messages), deliver(messages)]);
    expect(await numbersOf("SAMETIME-")).toEqual(["SAMETIME-1", "SAMETIME-2"]);
    expect(await importOf(id)).toMatchObject({ status: "done", failed: {} });
  });
});

describe("errors that may pass", () => {
  it("a connection lost halfway saves nothing, retries, and then saves each order once", async () => {
    const { id, messages } = await start([row("LOST-1"), row("LOST-2")]);
    breakQuery("LOST-2", () => Promise.reject(Object.assign(new Error("connection lost"), { code: "08006" })));
    expect(await deliver(messages, { attempts: 2 })).toMatchObject({ acked: [], retried: [{ msgId: "m0" }] });
    expect(await numbersOf("LOST-")).toEqual([]); // LOST-1 went back too
    expect(await importOf(id)).toMatchObject({ status: "queued", lines: [] });

    vi.restoreAllMocks();
    expect((await deliver(messages, { attempts: 3 })).acked).toEqual(["m0"]);
    expect(await numbersOf("LOST-")).toEqual(["LOST-1", "LOST-2"]);
  });

  it("an unreadable member list retries: not knowing is never a yes, and never a refusal", async () => {
    const { id, messages } = await start([row("D1DOWN-1")]);
    vi.spyOn(env.AUTH_DB, "prepare").mockImplementation(() => {
      throw new Error("D1 is down");
    });
    expect(await deliver(messages)).toMatchObject({ acked: [], retried: [{ msgId: "m0" }] });
    vi.restoreAllMocks();
    expect(await numbersOf("D1DOWN-")).toEqual([]);
    expect(await importOf(id)).toMatchObject({ status: "queued", lines: [] });
  });

  it("waits longer before each retry; the dead-letter queue keeps its own delay from the config", async () => {
    const { messages } = await start([row("WAIT-1")]);
    vi.spyOn(Client.prototype, "connect").mockImplementation(() => Promise.reject(new Error("Neon is down")) as never);
    // Hand-made messages: getQueueResult doesn't report the delay.
    const retriedWith = async (queue: string, attempts: number) => {
      const msg = { id: "m0", timestamp: new Date(), body: messages[0], attempts, ack: vi.fn(), retry: vi.fn() };
      await worker.queue({ queue, messages: [msg] } as unknown as MessageBatch);
      expect(msg.ack).not.toHaveBeenCalled();
      return msg.retry.mock.calls;
    };
    expect(await retriedWith(IMPORT_QUEUE, 1)).toEqual([[{ delaySeconds: 30 }]]);
    expect(await retriedWith(IMPORT_QUEUE, 3)).toEqual([[{ delaySeconds: 90 }]]);
    expect(await retriedWith(DEAD_LETTER_QUEUE, 1)).toEqual([[]]);
  });

  it("a company whose database isn't connected retries, and never falls back to the shared one", async () => {
    const { messages } = await start([row("GHOST-1")]);
    await registerTenant(c.aAdmin.orgId, "dedicated", "HYPERDRIVE_TENANT_GHOST");
    try {
      expect(await deliver(messages)).toMatchObject({ acked: [], retried: [{ msgId: "m0" }] });
    } finally {
      await registerTenant(c.aAdmin.orgId);
    }
    expect(await numbersOf("GHOST-")).toEqual([]);
  });

  it("one message's trouble doesn't repeat or stop the others", async () => {
    const first = await start([row("APART-1")]);
    const second = await start([row("APART-2")]);
    breakQuery("APART-1", () => Promise.reject(Object.assign(new Error("connection lost"), { code: "08006" })));
    expect(await deliver([...first.messages, { not: "ours" }, ...second.messages])).toMatchObject({ acked: ["m1", "m2"], retried: [{ msgId: "m0" }] });
    expect(await numbersOf("APART-")).toEqual(["APART-2"]);
  });
});

describe("the person lost the right to import, mid-import", () => {
  const removeAdmin = () => env.AUTH_DB.prepare(`DELETE FROM "member" WHERE "organizationId" = ? AND "userId" = ?`).bind(c.aAdmin.orgId, c.aAdmin.userId).run();
  const memberRow = () => env.AUTH_DB.prepare(`SELECT * FROM "member" WHERE "organizationId" = ? AND "userId" = ?`).bind(c.aAdmin.orgId, c.aAdmin.userId).first<{ id: string; createdAt: string }>();

  it.each([
    ["removed", "REMOVED", /no longer a member/, async () => {
      const was = (await memberRow())!;
      await removeAdmin();
      return () =>
        env.AUTH_DB.prepare(`INSERT INTO "member" ("id", "organizationId", "userId", "role", "createdAt") VALUES (?, ?, ?, 'admin', ?)`).bind(was.id, c.aAdmin.orgId, c.aAdmin.userId, was.createdAt).run();
    }],
    ["demoted", "DEMOTED", /no longer an admin/, async () => {
      await setRole(c.aAdmin.orgId, c.aAdmin.userId, "member");
      return () => setRole(c.aAdmin.orgId, c.aAdmin.userId, "admin");
    }],
  ] as const)("%s: what was saved stays, the rest is refused with a reason", async (_name, tag, why, take) => {
    const { id, messages } = await start(Array.from({ length: 110 }, (_, i) => row(`${tag}-${i}`)));
    expect(messages).toHaveLength(3);
    await deliver([messages[0]]);

    const giveBack = await take();
    try {
      expect((await deliver([messages[1]])).acked).toEqual(["m0"]); // a clear no: no retry
    } finally {
      await giveBack();
    }
    // Getting the role back doesn't restart a stopped import.
    expect((await deliver([messages[2]])).acked).toEqual(["m0"]);

    const now = await importOf(id);
    expect(now).toMatchObject({ status: "refused", finished: true });
    expect(now.stop_reason).toMatch(why);
    expect(now.lines.filter((l) => l.outcome === "imported")).toHaveLength(50);
    expect(Object.values(now.failed)).toHaveLength(60);
    for (const reason of Object.values(now.failed)) expect(reason).toMatch(why);
    expect(await ordersOf(`${tag}-`)).toHaveLength(50);
  });
});

describe("tenant isolation", () => {
  const bRow = (n: string) => row(n, { email: c.b.customerEmail, product: c.b.product });

  it("a dedicated company's orders go to its own database only", async () => {
    const { id, messages } = await start([bRow("ISO-B-1")], c.bAdmin.accessToken);
    await deliver(messages);
    expect(await ordersOf("ISO-B-", c.bAdmin.orgId, true)).toHaveLength(1);
    expect(await ordersOf("ISO-B-", c.bAdmin.orgId)).toEqual([]);
    expect(await importOf(id, c.bAdmin.orgId, true)).toMatchObject({ status: "done" });
  });

  it("an import of another company, or of another person, is not touched", async () => {
    const a = await start([row("ISO-A-1")]);
    const b = await start([bRow("ISO-B2-1")], c.bAdmin.accessToken);
    const mixed: ImportMessage[] = [
      { ...a.messages[0]!, importId: b.id }, // A's envelope, B's import
      { ...b.messages[0]!, importId: a.id }, // B's envelope, A's import
      { ...a.messages[0]!, tenant: { ...a.messages[0]!.tenant, userId: c.aMember.userId } }, // A's import, another person
    ];
    for (const queue of [IMPORT_QUEUE, DEAD_LETTER_QUEUE]) {
      expect(await deliver(mixed, { queue })).toEqual({ acked: ["m0", "m1", "m2"], retried: [], retryAll: false });
    }
    expect(await importOf(a.id)).toMatchObject({ status: "queued", lines: [] });
    expect(await importOf(b.id, c.bAdmin.orgId, true)).toMatchObject({ status: "queued", lines: [] });
    expect(await numbersOf("ISO-A-")).toEqual([]);
    expect(await ordersOf("ISO-B2-", c.bAdmin.orgId, true)).toEqual([]);
  });

  it("another company's customer and product are just unknown names", async () => {
    const { id, messages } = await start([bRow("ISO-X-1"), row("ISO-X-2", { product: c.b.product })]);
    await deliver(messages);
    expect((await importOf(id)).failed).toEqual({ 2: `No customer with the email ${c.b.customerEmail}.`, 3: `No product named "${c.b.product}".` });
  });
});

describe("the dead-letter queue", () => {
  const toDlq = (bodies: unknown[]) => deliver(bodies, { queue: DEAD_LETTER_QUEUE });

  it("marks the lines failed and finishes the import, saving no orders, also when it comes twice", async () => {
    const { id, messages } = await start(Array.from({ length: 55 }, (_, i) => row(`DLQ-${i}`)));
    await deliver([messages[0]]);
    expect((await toDlq([messages[1]])).acked).toEqual(["m0"]);
    const now = await importOf(id);
    expect(now).toMatchObject({ status: "done_with_errors", finished: true });
    expect(Object.values(now.failed)).toEqual(Array(5).fill(GAVE_UP));
    expect(await ordersOf("DLQ-")).toHaveLength(50);

    expect((await toDlq([messages[1]])).acked).toEqual(["m0"]);
    expect(await importOf(id)).toEqual(now);
  });

  it("never turns a saved line into a failed one", async () => {
    const { id, messages } = await start([row("DLQSAVED-1")]);
    await deliver(messages);
    await toDlq(messages);
    expect(await importOf(id)).toMatchObject({ status: "done", failed: {} });
  });

  it("a late copy on the main queue can't save orders that were already given up", async () => {
    const { id, messages } = await start([row("DLQLATE-1")]);
    await toDlq(messages);
    await deliver(messages);
    expect(await numbersOf("DLQLATE-")).toEqual([]);
    expect(await importOf(id)).toMatchObject({ status: "done_with_errors", failed: { 2: GAVE_UP } });
  });
});

describe("a queue this Worker doesn't know", () => {
  it("keeps the messages and writes nothing", async () => {
    const { id, messages } = await start([row("UNKNOWNQ-1")]);
    expect(await deliver(messages, { queue: "some-other-queue" })).toEqual({ acked: [], retried: [], retryAll: true });
    expect(await importOf(id)).toMatchObject({ status: "queued", lines: [] });
  });
});
