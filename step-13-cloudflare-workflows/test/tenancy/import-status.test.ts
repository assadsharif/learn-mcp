// get_import_status through the real /mcp endpoint (step 12, instruction 6):
// right numbers at every stage, a small answer however many rows failed, and
// only the caller's OWN imports. Messages are handed to the consumer by hand,
// as in imports-consumer.test.ts.
import { env } from "cloudflare:workers";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Failures, ImportProgress } from "../../src/import-status";
import { IMPORT_HEADER, type ImportMessage } from "../../src/imports";
import { IMPORT_QUEUE, handleQueue } from "../../src/imports-consumer";
import { inTenantTransaction } from "../../src/tenant";
import { callTool, rpc, textOf } from "../mcp";
import { withOwnerDb } from "../owner-db";
import { type Companies, setRole, tracesOfB, twoCompanies } from "./companies";

const row = (n: string, { quantity = "2", product = "Cooking Oil 1L", email = "buy@ayeshatraders.example" } = {}) => `${n},2025-01-15,${email},${product},${quantity}`;

let c: Companies;
let sent: ImportMessage[];

beforeAll(async () => {
  c = await twoCompanies("importstatus");
});
beforeEach(() => {
  sent = [];
  vi.spyOn(env.ORDER_IMPORTS, "sendBatch").mockImplementation(async (batch) => {
    sent.push(...[...batch].map((m) => m.body as ImportMessage));
    return { metadata: { metrics: { backlogCount: 0, backlogBytes: 0 } } };
  });
});
afterEach(() => vi.restoreAllMocks());

async function start(rows: string[], token = c.aAdmin.accessToken, file_name?: string): Promise<{ id: string; messages: ImportMessage[] }> {
  const reply = await callTool(token, "bulk_import_orders", { csv: [IMPORT_HEADER.join(","), ...rows].join("\n"), ...(file_name ? { file_name } : {}) });
  expect(reply.result?.isError, textOf(reply)).toBeFalsy();
  return { id: (reply.result?.structuredContent as { import_id: string }).import_id, messages: sent.splice(0) };
}

async function deliver(...bodies: ImportMessage[]): Promise<void> {
  const messages = bodies.map((body, i) => ({ id: `m${i}`, timestamp: new Date(), attempts: 1, body, ack: vi.fn(), retry: vi.fn() }));
  await handleQueue({ queue: IMPORT_QUEUE, messages } as unknown as MessageBatch);
  for (const m of messages) expect(m.ack).toHaveBeenCalledTimes(1);
}

const ask = (token: string, args: Record<string, unknown> = {}) => callTool(token, "get_import_status", args);
type Out = { import?: ImportProgress; failures?: Failures; recent?: ImportProgress[] };
async function statusOf(id: string, token = c.aAdmin.accessToken) {
  const reply = await ask(token, { import_id: id });
  expect(reply.result?.isError, textOf(reply)).toBeFalsy();
  return { ...(reply.result?.structuredContent as Out), text: textOf(reply), size: JSON.stringify(reply.result).length };
}

describe("how far an import is", () => {
  it("is read-only, and is the tool bulk_import_orders points to", async () => {
    const tools = (await rpc(c.aAdmin.accessToken, "tools/list", {})).result?.tools ?? [];
    expect(tools.find((t) => t.name === "get_import_status")?.annotations).toEqual({ readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false });
    expect(JSON.stringify(tools.find((t) => t.name === "bulk_import_orders"))).toContain("get_import_status");
  });

  it("counts the rows while it waits, halfway, and when every row is done", async () => {
    const { id, messages } = await start(Array.from({ length: 60 }, (_, i) => row(`ST-OK-${i}`)), undefined, "orders-2025.csv");
    const queued = await statusOf(id);
    expect(queued.import).toMatchObject({ import_id: id, file_name: "orders-2025.csv", status: "queued", finished: false, finished_at: null, rows_total: 60, rows_done: 0, rows_failed: 0, rows_pending: 60 });
    expect(queued.text).toMatch(/check again in a little while/);

    await deliver(messages[0]!);
    expect((await statusOf(id)).import).toMatchObject({ status: "running", finished: false, rows_done: 50, rows_pending: 10 });

    await deliver(messages[1]!);
    const done = await statusOf(id);
    expect(done.import).toMatchObject({ status: "done", finished: true, rows_done: 60, rows_failed: 0, rows_pending: 0 });
    expect(done.import!.finished_at).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/);
    expect(done.failures).toBeUndefined();
    expect(done.text).toMatch(/Every row was imported/);
  });

  it("says which rows failed and why, with the rows to fix first", async () => {
    const { id, messages } = await start([row("ST-F-1"), row("ST-F-2"), row("ST-F-2", { product: "Moon Dust" }), row("ST-F-3", { quantity: "0" })]);
    await deliver(...messages);
    const out = await statusOf(id);
    expect(out.import).toMatchObject({ status: "done_with_errors", finished: true, rows_done: 1, rows_failed: 3, rows_pending: 0 });
    expect(out.failures?.first_rows).toEqual([
      { row: 4, order_number: "ST-F-2", reason: 'No product named "Moon Dust".' },
      { row: 5, order_number: "ST-F-3", reason: "quantity must be a whole number from 1 to 10,000." },
      { row: 3, order_number: "ST-F-2", reason: "Not imported, because line 4 of the same order has a problem." },
    ]);
    expect(out.failures).toMatchObject({ more_rows: 0, more_reasons: 0 });
    for (const r of out.failures!.first_rows) expect(out.text).toContain(r.reason);
  });

  it("counts many failures by kind and shows only the first 20", async () => {
    // Each failure names a different customer or product. (1,000 failed rows
    // are in test/node/import-status.test.ts, without the database.)
    const { id, messages } = await start([
      ...Array.from({ length: 25 }, (_, i) => row(`ST-M-C${i}`, { email: `nobody${i}@nowhere.test` })),
      ...Array.from({ length: 15 }, (_, i) => row(`ST-M-P${i}`, { product: `Moon Dust ${i}` })),
    ]);
    await deliver(...messages);
    const out = await statusOf(id);
    expect(out.import).toMatchObject({ status: "done_with_errors", rows_failed: 40 });
    // Counted by kind, not once per name.
    expect(out.failures?.by_reason).toEqual([
      { reason: "No customer with that email.", rows: 25 },
      { reason: "No product named ....", rows: 15 },
    ]);
    expect(out.failures?.first_rows).toHaveLength(20);
    expect(out.failures?.more_rows).toBe(20);
    expect(out.size).toBeLessThan(8_000);
  });

  it("says why a refused import stopped", async () => {
    const { id, messages } = await start([row("ST-R-1")]);
    await setRole(c.aAdmin.orgId, c.aAdmin.userId, "member");
    try {
      await deliver(...messages);
      // Now a member, they may still see what became of their own import.
      const out = await statusOf(id);
      expect(out.import).toMatchObject({ status: "refused", finished: true, rows_done: 0, rows_failed: 1 });
      expect(out.import!.stop_reason).toMatch(/no longer an admin/);
      expect(out.text).toMatch(/It was stopped: .*no longer an admin/);
    } finally {
      await setRole(c.aAdmin.orgId, c.aAdmin.userId, "admin");
    }
  });
});

describe("only the caller's own imports", () => {
  it("a colleague, another company and an ID that exists nowhere all get the same answer", async () => {
    const a = await start([row("ST-OWN-1")]);
    const b = await start([row("ST-B-1", { email: c.b.customerEmail, product: c.b.product })], c.bAdmin.accessToken);
    const nowhere = crypto.randomUUID();
    const answers = [
      await ask(c.aMember.token, { import_id: a.id }), // same company, another person
      await ask(c.bAdmin.accessToken, { import_id: a.id }), // another company
      await ask(c.aAdmin.accessToken, { import_id: b.id }), // the other way round
      await ask(c.aAdmin.accessToken, { import_id: nowhere }),
    ].map((reply) => reply.result);
    expect(answers[3]?.isError).toBe(true);
    for (const answer of answers) expect(answer).toEqual(answers[3]);
    for (const id of [a.id, b.id, nowhere]) expect(JSON.stringify(answers)).not.toContain(id);
  });

  it("without an ID, lists the caller's 5 newest, newest first, and nobody else's", async () => {
    const mine: string[] = [];
    for (let i = 0; i < 6; i++) mine.push((await start([row(`ST-NEW-${i}`)])).id);
    // Fixed times, later than every other import in this file, so the order
    // never depends on the test database's clock.
    const setTimes = (times: string[]) =>
      withOwnerDb((db) =>
        inTenantTransaction(db, c.aAdmin.orgId, async () => {
          for (const [i, id] of mine.entries()) await db.query("UPDATE order_imports SET created_at = $1 WHERE org_id = $2 AND import_id = $3", [times[i], c.aAdmin.orgId, id]);
        }),
      );
    const listed = async () => ((await ask(c.aAdmin.accessToken)).result?.structuredContent as Out).recent?.map((i) => i.import_id);

    await setTimes(mine.map((_, i) => `2099-01-0${i + 1}T00:00:00Z`));
    const reply = await ask(c.aAdmin.accessToken);
    expect((reply.result?.structuredContent as Out).recent?.map((i) => i.import_id)).toEqual(mine.slice(1).reverse());

    // All at the very same moment: still one fixed order.
    await setTimes(mine.map(() => "2099-01-01T00:00:00Z"));
    expect(await listed()).toEqual([...mine].sort().slice(0, 5));
    expect(tracesOfB(reply, c.bAdmin.orgId)).toEqual([]);

    const member = await ask(c.aMember.token);
    expect(member.result?.structuredContent).toEqual({ recent: [] });
    expect(textOf(member)).toMatch(/no imports/i);
  });

  it("a dedicated company reads its status from its own database", async () => {
    const { id, messages } = await start([row("ST-B-2", { email: c.b.customerEmail, product: c.b.product })], c.bAdmin.accessToken);
    await deliver(...messages);
    expect((await statusOf(id, c.bAdmin.accessToken)).import).toMatchObject({ status: "done", rows_done: 1 });
  });

  it("refuses an ID that isn't a UUID", async () => {
    const reply = await ask(c.aAdmin.accessToken, { import_id: "1' OR '1'='1" });
    expect(reply.result?.isError ?? Boolean(reply.error)).toBe(true);
  });
});
