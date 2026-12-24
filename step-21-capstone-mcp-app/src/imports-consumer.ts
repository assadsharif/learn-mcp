// The queue consumer: applies the CSV lines start_csv_import put on the queue.
//
// WHICH ERRORS RETRY? One rule: would trying again later help?
//   Yes -> the code THROWS and the message is retried (then moved to the
//          dead-letter queue): Neon or D1 doesn't answer.
//   No  -> the answer is RECORDED and the message is acknowledged: an unknown
//          product, a bad number, a person who was removed or demoted.
//
// WHY A REPEATED MESSAGE IS HARMLESS. A queue delivers at least once. Each
// message is one transaction that applies its lines AND saves one result per
// line under the key (company, import, line). Either both are there or
// neither is, and a line that already has a result is skipped.
import type { Client } from "pg";
import { type ImportKind, type ImportMessage, ImportMessageSchema, type ImportRow } from "./csv-import";
import { forEnvelope } from "./db";
import { MAX_QUANTITY, SKU_PATTERN, changeStock, setPrice } from "./inventory";
import { errorCode, logEvent } from "./log";
import { canImport, currentRole } from "./member-role";

// How the names in cloudflare.config.ts end. What comes before is the Worker's
// own name, which differs between staging and production.
const IMPORT_QUEUE = /-csv-imports$/;
const DEAD_LETTER_QUEUE = /-csv-imports-dlq$/;

const RETRY_SECONDS = 30;
export const GAVE_UP = "The server couldn't save this line after several tries. Import it again.";
export const NOT_ALLOWED = "Not imported: the person who started this import may no longer do so.";

export async function handleQueue(batch: MessageBatch): Promise<void> {
  const handle = IMPORT_QUEUE.test(batch.queue) ? applyLines : DEAD_LETTER_QUEUE.test(batch.queue) ? giveUp : null;
  if (!handle) {
    // A wrong name in the config. Keep the messages: we don't know whose they are.
    logEvent({ event: "queue_unknown", outcome: "error" });
    batch.retryAll();
    return;
  }
  // Each message is acknowledged or retried by itself, so one that fails never
  // makes the others run again.
  for (const msg of batch.messages) {
    const parsed = ImportMessageSchema.safeParse(msg.body);
    if (!parsed.success) {
      logEvent({ event: "import_message", outcome: "bad_shape" });
      msg.ack();
      continue;
    }
    const { tenant, importId, rows } = parsed.data;
    const line = { event: handle === giveUp ? "import_gave_up" : "import_message", orgId: tenant.orgId, userId: tenant.userId, requestId: tenant.requestId, importId, count: rows.length };
    try {
      logEvent({ ...line, outcome: await handle(parsed.data) });
      msg.ack();
    } catch (err) {
      logEvent({ ...line, outcome: "retry", code: errorCode(err) });
      // The dead-letter queue uses its own long delay, from cloudflare.config.ts.
      if (handle === giveUp) msg.retry();
      else msg.retry({ delaySeconds: RETRY_SECONDS * msg.attempts });
    }
  }
}

async function applyLines({ tenant, importId, kind, rows }: ImportMessage): Promise<string> {
  return forEnvelope(tenant, async (db, orgId) => {
    const todo = await linesToDo(db, orgId, tenant.userId, importId, kind, rows);
    if (todo === null) return "mismatch";
    if (todo.length === 0) return "ok";
    // Asked now, right before writing, not when the import began.
    if (!canImport(await currentRole(tenant.userId, orgId), kind)) {
      await record(db, orgId, importId, todo.map((r) => ({ line: r.line, failure: NOT_ALLOWED })));
      return "refused";
    }
    const results: LineResult[] = [];
    for (const row of todo) results.push({ line: row.line, failure: await applyLine(db, orgId, tenant.userId, kind, row) });
    await record(db, orgId, importId, results);
    return "ok";
  });
}

// Null when the line was applied, otherwise why not. Every check that can fail
// comes before the write, so a refused line leaves nothing behind.
async function applyLine(db: Client, orgId: string, userId: string, kind: ImportKind, { fields }: ImportRow): Promise<string | null> {
  const quoted = (text: string) => JSON.stringify(text);
  if (kind === "stock_count") {
    const sku = fields[0]!.toUpperCase();
    const counted = fields[1]!;
    if (!SKU_PATTERN.test(sku)) return `${quoted(sku)} isn't a product code.`;
    if (!/^\d{1,6}$/.test(counted) || Number(counted) > MAX_QUANTITY) return `The count must be a whole number from 0 to ${MAX_QUANTITY}, not ${quoted(counted)}.`;
    const r = await changeStock(db, orgId, userId, { sku, change: "counted", quantity: Number(counted), note: "CSV stock count" });
    return r.ok ? null : `There is no product with the code ${sku}.`;
  }
  const [supplier, rawSku, cost] = fields as [string, string, string];
  const sku = rawSku.toUpperCase();
  if (!/^\d{1,8}(\.\d{1,2})?$/.test(cost) || Number(cost) <= 0) return `The price must be a number above 0 with at most 2 decimals, not ${quoted(cost)}.`;
  const r = await setPrice(db, orgId, supplier, sku, Number(cost));
  return r === "ok" ? null : r === "no_supplier" ? `There is no supplier named ${quoted(supplier)}.` : `There is no product with the code ${quoted(sku)}.`;
}

// The dead-letter queue: retries ran out, so the lines are recorded as failed
// and the import can finish. Nothing is tried again. The person's role isn't
// checked: this writes only the outcome of work that is over.
async function giveUp({ tenant, importId, kind, rows }: ImportMessage): Promise<string> {
  return forEnvelope(tenant, async (db, orgId) => {
    const todo = await linesToDo(db, orgId, tenant.userId, importId, kind, rows);
    if (todo === null) return "mismatch";
    await record(db, orgId, importId, todo.map((r) => ({ line: r.line, failure: GAVE_UP })));
    return "lines_failed";
  });
}

// The message's lines that have no result yet. Null when the import isn't this
// company's and this person's: then nothing is written at all.
async function linesToDo(db: Client, orgId: string, userId: string, importId: string, kind: ImportKind, rows: ImportRow[]): Promise<ImportRow[] | null> {
  // The same message handled twice at once waits here.
  await db.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [`import:${orgId}:${importId}`]);
  const found = await db.query("SELECT 1 FROM csv_imports WHERE org_id = $1 AND import_id = $2 AND started_by = $3 AND kind = $4", [orgId, importId, userId, kind]);
  if (found.rowCount !== 1) return null;
  const done = await db.query<{ line: number }>("SELECT line FROM csv_import_rows WHERE org_id = $1 AND import_id = $2 AND line = ANY($3)", [orgId, importId, rows.map((r) => r.line)]);
  const seen = new Set(done.rows.map((r) => r.line));
  return rows.filter((r) => !seen.has(r.line));
}

type LineResult = { line: number; failure: string | null };
async function record(db: Client, orgId: string, importId: string, results: LineResult[]): Promise<void> {
  await db.query("INSERT INTO csv_import_rows (org_id, import_id, line, failure) SELECT $1, $2, x.line, x.failure FROM unnest($3::int[], $4::text[]) AS x(line, failure)", [
    orgId, importId, results.map((r) => r.line), results.map((r) => r.failure?.slice(0, 300) ?? null),
  ]);
}

// --- For the tools ------------------------------------------------------------------

export async function startImport(db: Client, orgId: string, userId: string, i: { importId: string; kind: ImportKind; rows: number }): Promise<void> {
  await db.query("INSERT INTO csv_imports (org_id, import_id, kind, total_rows, started_by) VALUES ($1, $2, $3, $4, $5)", [orgId, i.importId, i.kind, i.rows, userId]);
}

// The queue refused the messages: say so on every line, so the import doesn't
// look as if it were still running.
export async function markNotQueued(db: Client, orgId: string, importId: string, rows: ImportRow[]): Promise<void> {
  await record(db, orgId, importId, rows.map((r) => ({ line: r.line, failure: GAVE_UP })));
}

export type ImportProgress = { importId: string; kind: ImportKind; startedAt: string; total: number; done: number; failed: number; finished: boolean; failures: { line: number; reason: string }[] };
export const MAX_FAILURES_SHOWN = 20;

// One import, or with no ID the company's newest one.
export async function readImportProgress(db: Client, orgId: string, importId?: string): Promise<ImportProgress | null> {
  const r = (
    await db.query<{ import_id: string; kind: ImportKind; started_at: Date; total_rows: number; done: number; failed: number }>(
      `SELECT i.import_id, i.kind, i.started_at, i.total_rows,
              (SELECT count(*)::int FROM csv_import_rows r WHERE r.org_id = $1 AND r.import_id = i.import_id AND r.failure IS NULL) AS done,
              (SELECT count(*)::int FROM csv_import_rows r WHERE r.org_id = $1 AND r.import_id = i.import_id AND r.failure IS NOT NULL) AS failed
         FROM csv_imports i WHERE i.org_id = $1 AND ($2::uuid IS NULL OR i.import_id = $2) ORDER BY i.started_at DESC LIMIT 1`,
      [orgId, importId ?? null],
    )
  ).rows[0];
  if (!r) return null;
  const failures = await db.query<{ line: number; failure: string }>(
    "SELECT line, failure FROM csv_import_rows WHERE org_id = $1 AND import_id = $2 AND failure IS NOT NULL ORDER BY line LIMIT $3",
    [orgId, r.import_id, MAX_FAILURES_SHOWN],
  );
  return {
    importId: r.import_id, kind: r.kind, startedAt: r.started_at.toISOString(), total: r.total_rows, done: r.done, failed: r.failed,
    finished: r.done + r.failed >= r.total_rows, failures: failures.rows.map((f) => ({ line: f.line, reason: f.failure })),
  };
}
