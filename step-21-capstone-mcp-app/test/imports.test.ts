// The CSV import, from the tool to the queue consumer: good lines are saved,
// bad ones are reported, a repeated message changes nothing, and the person's
// right to import is checked again when the work really happens.
import { createExecutionContext, createMessageBatch, getQueueResult } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { ImportMessageSchema, ROWS_PER_MESSAGE } from "../src/csv-import";
import { GAVE_UP, NOT_ALLOWED, handleQueue } from "../src/imports-consumer";
import { callTool, ok, textOf } from "./mcp";
import { rowsOf } from "./owner-db";
import { type Companies, type Person, addPerson, removePerson, setRole, twoCompanies } from "./tenancy/companies";

// Staging and production queues have different names; both must be handled.
const IMPORT_QUEUE = "learn-mcp-step-21-csv-imports";
const STAGING_QUEUE = "learn-mcp-step-21-staging-csv-imports";
const DEAD_LETTER_QUEUE = "learn-mcp-step-21-csv-imports-dlq";

let c: Companies;
beforeAll(async () => {
  c = await twoCompanies("imports");
});

// Starts an import and returns the messages the tool put on the queue.
async function start(who: Person, kind: string, lines: string[]) {
  const send = vi.mocked(env.CSV_IMPORTS.sendBatch);
  send.mockClear();
  const header = kind === "stock_count" ? "sku,counted" : "supplier,sku,unit_cost";
  const { importId } = await ok(callTool(who.accessToken, "start_csv_import", { kind, csv: [header, ...lines].join("\r\n") }));
  return { importId: importId as string, messages: [...send.mock.calls[0]![0]].map((m) => ImportMessageSchema.parse(m.body)) };
}
// Delivers messages to the consumer, as Cloudflare Queues would.
async function deliver(messages: unknown[], queue = IMPORT_QUEUE) {
  const batch = createMessageBatch(queue, messages.map((body, i) => ({ id: `m${i}`, timestamp: new Date(), attempts: 1, body })));
  await handleQueue(batch);
  return getQueueResult(batch, createExecutionContext());
}
const status = (who: Person, import_id?: string) => ok(callTool(who.accessToken, "get_import_status", import_id ? { import_id } : {}));
const level = async (sku: string) => (await ok(callTool(c.aStaff.accessToken, "get_product", { sku }))).product.onHand;

describe("a stock count", () => {
  it("saves the good lines and reports the bad ones with their line numbers", async () => {
    const { importId, messages } = await start(c.aStaff, "stock_count", ["oil-1l,11", "NOPE,5", "TEA-250G,minus one", "RICE-5KG,22"]);
    expect(await status(c.aStaff, importId)).toMatchObject({ total: 4, done: 0, failed: 0, finished: false });
    expect((await deliver(messages)).explicitAcks).toEqual(["m0"]);
    expect(await status(c.aStaff, importId)).toMatchObject({
      total: 4, done: 2, failed: 2, finished: true,
      failures: [{ line: 3, reason: "There is no product with the code NOPE." }, { line: 4, reason: expect.stringContaining('not "minus one"') }],
    });
    expect([await level("OIL-1L"), await level("RICE-5KG")]).toEqual([11, 22]);
  });

  it("is applied from the staging queue too, and a queue nobody knows keeps its messages", async () => {
    const { messages } = await start(c.aStaff, "stock_count", ["SOAP-BAR,77"]);
    expect((await deliver(messages, "some-other-queue")).retryBatch.retry).toBe(true);
    expect(await level("SOAP-BAR")).not.toBe(77);
    await deliver(messages, STAGING_QUEUE);
    expect(await level("SOAP-BAR")).toBe(77);
  });

  it("the same message delivered twice, even at once, is applied once", async () => {
    const { importId, messages } = await start(c.aStaff, "stock_count", ["SOAP-BAR,500"]);
    await deliver(messages);
    await ok(callTool(c.aStaff.accessToken, "record_stock_change", { sku: "SOAP-BAR", change: "sold", quantity: 10 }));
    // A late copy must not put the count back over the sale.
    await Promise.all([deliver(messages), deliver(messages)]);
    expect(await level("SOAP-BAR")).toBe(490);
    expect(await status(c.aStaff, importId)).toMatchObject({ done: 1, failed: 0 });
  });

  it("a long file is split into messages, and each finishes on its own", async () => {
    const { importId, messages } = await start(c.aStaff, "stock_count", Array.from({ length: ROWS_PER_MESSAGE + 1 }, (_, i) => `X-${i},1`));
    expect(messages).toHaveLength(2);
    await deliver([messages[1]]);
    expect(await status(c.aStaff, importId)).toMatchObject({ failed: 1, finished: false });
    await deliver([messages[0]]);
    expect(await status(c.aStaff, importId)).toMatchObject({ failed: ROWS_PER_MESSAGE + 1, finished: true });
  });
});

describe("a price list", () => {
  it("changes the prices, by a manager", async () => {
    const { messages } = await start(c.aManager, "price_list", ['"Karachi Mills",OIL-1L,530.50', "Nobody Ltd,OIL-1L,5", "Karachi Mills,SUGAR-1KG,0"]);
    await deliver(messages);
    expect((await status(c.aManager)).failures.map((f: any) => f.line)).toEqual([3, 4]);
    const { prices } = await ok(callTool(c.aStaff.accessToken, "get_product", { sku: "OIL-1L" }));
    expect(prices.find((p: any) => p.supplier === "Karachi Mills").unitCost).toBe(530.5);
  });
});

describe("the person's right is checked again when the lines are applied", () => {
  it.each([["demoted", (p: Person) => setRole(p, "staff"), "price_list", "Karachi Mills,FLOUR-10KG,1"], ["removed", removePerson, "stock_count", "FLOUR-10KG,0"]] as const)("%s after starting it: nothing is changed, and the import says why", async (how, loseIt, kind, line) => {
    const p = await addPerson(c.aManager.orgId, `a-${how}.imports@tenancy.test`, "manager");
    const { importId, messages } = await start(p, kind, [line]);
    const before = await ok(callTool(c.aManager.accessToken, "get_product", { sku: "FLOUR-10KG" }));
    await loseIt(p);
    expect((await deliver(messages)).explicitAcks).toEqual(["m0"]);
    expect(await status(c.aManager, importId)).toMatchObject({ done: 0, failed: 1, failures: [{ line: 2, reason: NOT_ALLOWED }] });
    expect(await ok(callTool(c.aManager.accessToken, "get_product", { sku: "FLOUR-10KG" }))).toEqual(before);
  });
});

describe("messages that aren't what they should be", () => {
  it("one relabelled with another company changes nothing there", async () => {
    const { messages } = await start(c.aStaff, "stock_count", ["OIL-1L,0"]);
    const forged = { ...messages[0]!, tenant: { ...messages[0]!.tenant, orgId: c.bManager.orgId, userId: c.bManager.userId } };
    await deliver([forged]);
    expect((await ok(callTool(c.bManager.accessToken, "get_product", { sku: "OIL-1L" }))).product.onHand).toBeGreaterThan(0);
    expect(await rowsOf(c.bManager.orgId, "SELECT 1 FROM csv_import_rows WHERE org_id = $1")).toEqual([]);
  });

  it("a badly shaped one is dropped, and the good one beside it still runs", async () => {
    const { importId, messages } = await start(c.aStaff, "stock_count", ["TEA-250G,33"]);
    expect((await deliver([{ hello: "there" }, messages[0]])).explicitAcks).toEqual(["m0", "m1"]);
    expect(await status(c.aStaff, importId)).toMatchObject({ done: 1 });
  });

  it("when the database is down it is retried; after the last retry its lines are reported as failed", async () => {
    const { importId, messages } = await start(c.aStaff, "stock_count", ["TEA-250G,44"]);
    const prepare = vi.spyOn(env.AUTH_DB, "prepare").mockImplementation(() => {
      throw new Error("D1 is down");
    });
    const tried = await deliver(messages);
    prepare.mockRestore();
    expect(tried.explicitAcks).toEqual([]);
    expect(tried.retryMessages).toHaveLength(1);
    expect(await status(c.aStaff, importId)).toMatchObject({ done: 0, failed: 0 });
    await deliver(messages, DEAD_LETTER_QUEUE);
    expect(await status(c.aStaff, importId)).toMatchObject({ finished: true, failures: [{ line: 2, reason: GAVE_UP }] });
    expect(await level("TEA-250G")).toBe(33);
  });

  it("the queue refusing the messages is told to the person, and the import doesn't look unfinished", async () => {
    vi.mocked(env.CSV_IMPORTS.sendBatch).mockRejectedValueOnce(new Error("Queues is down"));
    const reply = await callTool(c.aStaff.accessToken, "start_csv_import", { kind: "stock_count", csv: "sku,counted\nTEA-250G,1" });
    expect(textOf(reply)).toContain("couldn't be started");
    expect(await status(c.aStaff)).toMatchObject({ finished: true, done: 0, failed: 1 });
  });
});
