// bulk_import_orders through the real /mcp endpoint (step 12, instruction 4):
// admins only, nothing recorded for a bad file, one import per file, and
// every queue message carrying the caller's own tenant envelope.
//
// The queue's sendBatch is replaced by a spy, so these tests see exactly what
// the tool sends and nothing is consumed.
import { env } from "cloudflare:workers";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { IMPORT_HEADER, ImportMessageSchema, type ImportMessage } from "../../src/imports";
import { inTenantTransaction } from "../../src/tenant";
import { callTool, rpc, textOf } from "../mcp";
import { withDedicatedOwnerDb, withOwnerDb } from "../owner-db";
import { type Companies, setRole, tracesOfB, twoCompanies } from "./companies";

const HEADER = IMPORT_HEADER.join(",");
const row = (n: string | number, product = "Cooking Oil 1L") => `IMP-${n},2025-01-15,buy@ayeshatraders.example,${product},2`;
// Each test imports its own file, so no test meets another's unfinished import.
const fileFor = (tag: string, rows = 3) => [HEADER, ...Array.from({ length: rows }, (_, i) => row(`${tag}-${i}`))].join("\n");

let c: Companies;
let sendBatch: ReturnType<typeof spyOnQueue>;

const spyOnQueue = () =>
  vi.spyOn(env.ORDER_IMPORTS, "sendBatch").mockImplementation(async () => ({ metadata: { metrics: { backlogCount: 0, backlogBytes: 0 } } }));

beforeAll(async () => {
  c = await twoCompanies("bulkimport");
});
beforeEach(() => {
  sendBatch = spyOnQueue();
});
afterEach(() => vi.restoreAllMocks());

const importCsv = (token: string, csv: string, more: Record<string, unknown> = {}) => callTool(token, "bulk_import_orders", { csv, ...more });
type Out = { import_id: string; status: string; rows_queued: number; orders: number; batches: number; already_queued: boolean };
const outOf = (reply: Awaited<ReturnType<typeof importCsv>>) => reply.result?.structuredContent as Out;

// The message bodies of every sendBatch call so far, checked with the schema
// the consumer will use.
const sentMessages = (): ImportMessage[] => sendBatch.mock.calls.flatMap(([batch]) => [...batch].map((m) => ImportMessageSchema.parse(m.body)));

type ImportRecord = { import_id: string; created_by: string; request_id: string; file_name: string | null; status: string; stop_reason: string | null; rows_total: number; sent: boolean };
const importsOf = (orgId: string, dedicated = false): Promise<ImportRecord[]> =>
  (dedicated ? withDedicatedOwnerDb : withOwnerDb)((db) =>
    inTenantTransaction(db, orgId, async (tx) =>
      (
        await tx.query<ImportRecord>(
          `SELECT import_id, created_by, request_id, file_name, status, stop_reason, rows_total, sent_at IS NOT NULL AS sent
           FROM order_imports WHERE org_id = $1 ORDER BY created_at`,
          [orgId],
        )
      ).rows,
    ),
  );
const find = async (importId: string, orgId = c.aAdmin.orgId) => (await importsOf(orgId)).find((i) => i.import_id === importId);

describe("bulk_import_orders", () => {
  it("is annotated as a write that only adds, is safe to repeat and stays inside Stockroom", async () => {
    const reply = await rpc(c.aAdmin.accessToken, "tools/list", {});
    const tool = reply.result?.tools?.find((t) => t.name === "bulk_import_orders");
    expect(tool?.annotations).toEqual({ readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false });
  });

  it("records the import for the caller, queues every row and answers with the import ID", async () => {
    const reply = await importCsv(c.aAdmin.accessToken, fileFor("ok", 120), { file_name: "orders-2025.csv" });
    expect(reply.result?.isError, textOf(reply)).toBeFalsy();
    const out = outOf(reply);
    expect(out).toMatchObject({ status: "queued", rows_queued: 120, orders: 120, batches: 3, already_queued: false });
    expect(textOf(reply)).toContain(out.import_id);

    const stored = await find(out.import_id);
    expect(stored).toMatchObject({ created_by: c.aAdmin.userId, file_name: "orders-2025.csv", status: "queued", rows_total: 120, sent: true });

    expect(sendBatch).toHaveBeenCalledTimes(1);
    const messages = sentMessages();
    expect(messages.map((m) => [m.batchNo, m.rows.length])).toEqual([[1, 50], [2, 50], [3, 20]]);
    for (const m of messages) {
      expect(m.importId).toBe(out.import_id);
      // Exactly the envelope: no role, which must be looked up again later.
      expect(m.tenant).toEqual({ orgId: c.aAdmin.orgId, userId: c.aAdmin.userId, requestId: stored!.request_id });
    }
    expect(messages.flatMap((m) => m.rows.map((r) => r.row))).toEqual(Array.from({ length: 120 }, (_, i) => i + 2));
  });

  it("takes the optional unit_price column and sends each line's own price", async () => {
    const reply = await importCsv(c.aAdmin.accessToken, [`${HEADER},unit_price`, `${row("priced-1")},560.50`, `${row("priced-2")},`].join("\n"));
    expect(reply.result?.isError, textOf(reply)).toBeFalsy();
    expect(sentMessages().flatMap((m) => m.rows.map((r) => r.unit_price))).toEqual(["560.50", undefined]);
  });

  it("refuses a member with a 403, records nothing and sends nothing", async () => {
    const before = await importsOf(c.aAdmin.orgId);
    const reply = await importCsv(c.aMember.token, fileFor("member"));
    expect(reply.result?.isError).toBe(true);
    expect(textOf(reply)).toMatch(/Forbidden \(403\).*Nothing was changed/);
    expect(await importsOf(c.aAdmin.orgId)).toEqual(before);
    expect(sendBatch).not.toHaveBeenCalled();
  });

  it("refuses an admin who was demoted, on their very next call", async () => {
    await setRole(c.aAdmin.orgId, c.aAdmin.userId, "member");
    try {
      expect(textOf(await importCsv(c.aAdmin.accessToken, fileFor("demoted")))).toMatch(/Forbidden \(403\)/);
    } finally {
      await setRole(c.aAdmin.orgId, c.aAdmin.userId, "admin");
    }
    expect(sendBatch).not.toHaveBeenCalled();
  });

  it.each([
    ["a wrong header", `number,date\n${row(1)}`, /must be exactly one of these headers: order_number,order_date.*,unit_price\./],
    ["an empty file", "", /starting with the header line/],
    ["no rows", HEADER, /no rows/],
    ["more than 100,000 bytes", `${HEADER}\n${"x".repeat(100_000)}`, /too large/],
    ["more than 1,000 rows", fileFor("many", 1001), /1,001 rows/],
    ["a row with too few fields", `${HEADER}\n${row(1)}\nIMP-2,2025-01-15`, /Line 3 has 2 field/],
    ["an order with 21 lines", [HEADER, ...Array.from({ length: 21 }, (_, i) => row("BIG", `P${i}`))].join("\n"), /"IMP-BIG" has 21 lines/],
  ])("gives a clear error for %s, records nothing and sends nothing", async (_name, csv, message) => {
    const before = await importsOf(c.aAdmin.orgId);
    const reply = await importCsv(c.aAdmin.accessToken, csv);
    expect(reply.result?.isError).toBe(true);
    expect(textOf(reply)).toMatch(message);
    expect(await importsOf(c.aAdmin.orgId)).toEqual(before);
    expect(sendBatch).not.toHaveBeenCalled();
  });
});

describe("the same file again", () => {
  it("returns the same import and sends nothing more", async () => {
    const csv = fileFor("twice");
    const first = outOf(await importCsv(c.aAdmin.accessToken, csv));
    const reply = await importCsv(c.aAdmin.accessToken, csv);
    expect(outOf(reply)).toEqual({ ...first, already_queued: true });
    expect(textOf(reply)).toContain("already being imported");
    expect(sendBatch).toHaveBeenCalledTimes(1);
  });

  it("makes one import even when both calls arrive at the same moment", async () => {
    const csv = fileFor("together");
    const replies = await Promise.all([importCsv(c.aAdmin.accessToken, csv), importCsv(c.aAdmin.accessToken, csv)]);
    const outs = replies.map(outOf);
    expect(outs[0]!.import_id).toBe(outs[1]!.import_id);
    expect(outs.map((o) => o.already_queued).sort()).toEqual([false, true]);
  });

  it("sends the messages when the first call stopped after recording the import", async () => {
    const csv = fileFor("halfway");
    const first = outOf(await importCsv(c.aAdmin.accessToken, csv));
    // As if the Worker had died before the queue answered.
    await withOwnerDb((db) =>
      inTenantTransaction(db, c.aAdmin.orgId, (tx) =>
        tx.query("UPDATE order_imports SET sent_at = NULL WHERE org_id = $1 AND import_id = $2", [c.aAdmin.orgId, first.import_id]),
      ),
    );
    sendBatch.mockClear();
    const again = outOf(await importCsv(c.aAdmin.accessToken, csv));
    expect(again).toMatchObject({ import_id: first.import_id, already_queued: true });
    expect(sentMessages().map((m) => m.importId)).toEqual([first.import_id]);
    expect(await find(first.import_id)).toMatchObject({ sent: true });
  });

  it("starts a new import once the earlier one has finished", async () => {
    const csv = fileFor("finished");
    const first = outOf(await importCsv(c.aAdmin.accessToken, csv));
    await withOwnerDb((db) =>
      inTenantTransaction(db, c.aAdmin.orgId, (tx) =>
        tx.query("UPDATE order_imports SET status = 'done', finished_at = now() WHERE org_id = $1 AND import_id = $2", [c.aAdmin.orgId, first.import_id]),
      ),
    );
    const second = outOf(await importCsv(c.aAdmin.accessToken, csv));
    expect(second.already_queued).toBe(false);
    expect(second.import_id).not.toBe(first.import_id);
  });
});

describe("when the queue refuses the messages", () => {
  it("marks the import failed, says nothing was imported, and a retry starts again", async () => {
    const csv = fileFor("queuedown");
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    sendBatch.mockRejectedValueOnce(new Error("queue is down: IMP-queuedown-0"));
    const reply = await importCsv(c.aAdmin.accessToken, csv);
    expect(reply.result?.isError).toBe(true);
    expect(textOf(reply)).toMatch(/nothing was imported.*try the same call again/);
    expect(textOf(reply)).not.toContain("queue is down");

    // Find the failed import by its status, not by position: the list is sorted
    // by creation time only, so a newer import made moments earlier can come last.
    const failed = (await importsOf(c.aAdmin.orgId)).filter((i) => i.status === "failed").at(-1)!;
    expect(failed).toMatchObject({ status: "failed", sent: false, stop_reason: "The import couldn't be put on the queue. Nothing was imported." });
    // The log has the import's ID and size, and nothing from the file or the error.
    const lines = logged.mock.calls.map((call) => String(call[0]));
    expect(lines.some((l) => l.includes('"outcome":"queue_error"') && l.includes(failed.import_id))).toBe(true);
    expect(lines.join("\n")).not.toContain("IMP-queuedown");

    const retry = outOf(await importCsv(c.aAdmin.accessToken, csv));
    expect(retry.already_queued).toBe(false);
    expect(retry.import_id).not.toBe(failed.import_id);
  });
});

describe("between companies", () => {
  it("B's IDs in A's arguments change nothing: the import and its messages are A's", async () => {
    const bBefore = [await importsOf(c.bAdmin.orgId), await importsOf(c.bAdmin.orgId, true)];
    const spoof = { org_id: c.bAdmin.orgId, orgId: c.bAdmin.orgId, tenant_id: c.bAdmin.orgId, user_id: c.bAdmin.userId };
    const reply = await importCsv(c.aAdmin.accessToken, fileFor("spoof"), spoof);
    expect(reply.result?.isError, textOf(reply)).toBeFalsy();
    expect(tracesOfB(reply, c.bAdmin.orgId, spoof)).toEqual([]);
    expect(await find(outOf(reply).import_id)).toMatchObject({ created_by: c.aAdmin.userId });
    expect(sentMessages().every((m) => m.tenant.orgId === c.aAdmin.orgId && m.tenant.userId === c.aAdmin.userId)).toBe(true);
    expect([await importsOf(c.bAdmin.orgId), await importsOf(c.bAdmin.orgId, true)]).toEqual(bBefore);
  });

  it("the same file in A and in B is two imports, each in its company's own database", async () => {
    const csv = fileFor("both");
    const a = outOf(await importCsv(c.aAdmin.accessToken, csv));
    const b = outOf(await importCsv(c.bAdmin.accessToken, csv));
    expect(b.already_queued).toBe(false);
    expect(b.import_id).not.toBe(a.import_id);

    const ids = (list: ImportRecord[]) => list.map((i) => i.import_id);
    // B is on the dedicated tier: its import is in its own database, and
    // neither company can see the other's.
    expect(ids(await importsOf(c.bAdmin.orgId, true))).toContain(b.import_id);
    expect(ids(await importsOf(c.bAdmin.orgId))).not.toContain(b.import_id);
    expect(ids(await importsOf(c.aAdmin.orgId))).toContain(a.import_id);
    expect(ids(await importsOf(c.aAdmin.orgId))).not.toContain(b.import_id);
    const seenByB = await withOwnerDb((db) => inTenantTransaction(db, c.bAdmin.orgId, async (tx) => (await tx.query("SELECT import_id FROM order_imports WHERE import_id = $1", [a.import_id])).rows));
    expect(seenByB).toEqual([]);
  });
});
