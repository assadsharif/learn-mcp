// The order_imports and order_import_rows tables (migration 012): recording an
// import, sending it, and what became of each line. Every function runs INSIDE
// a transaction the caller opened with the company set (forTenant in the tool,
// forEnvelope in the queue consumer), and filters by company itself as well.
//
// No Workers-only imports, so the Node tests use this very code.
import type { Client } from "pg";

export interface NewImport {
  userId: string;
  requestId: string;
  fileName?: string;
  sha256: string;
  rows: number;
  orders: number;
  batches: number;
}

export interface RecordedImport {
  importId: string;
  status: "queued" | "running";
  isNew: boolean;
  // False when the messages still have to be sent: always for a new import,
  // and for an earlier one whose Worker stopped before sending.
  sent: boolean;
}

// Adds the import, or returns the caller's unfinished import of the same file.
export async function recordImport(db: Client, orgId: string, i: NewImport): Promise<RecordedImport> {
  const importId = crypto.randomUUID();
  // The unique index decides, so two identical calls at once still make one
  // import: the second inserts nothing.
  const added = await db.query(
    `INSERT INTO order_imports (org_id, import_id, created_by, request_id, file_name, content_sha256, status, rows_total, orders_total, batches_total)
     VALUES ($1, $2, $3, $4, $5, $6, 'queued', $7, $8, $9)
     ON CONFLICT (org_id, created_by, content_sha256) WHERE status IN ('queued', 'running') DO NOTHING`,
    [orgId, importId, i.userId, i.requestId, i.fileName ?? null, i.sha256, i.rows, i.orders, i.batches],
  );
  if (added.rowCount === 1) return { importId, status: "queued", isNew: true, sent: false };

  const { rows } = await db.query<{ import_id: string; status: "queued" | "running"; sent: boolean }>(
    `SELECT import_id, status, sent_at IS NOT NULL AS sent FROM order_imports
     WHERE org_id = $1 AND created_by = $2 AND content_sha256 = $3 AND status IN ('queued', 'running')`,
    [orgId, i.userId, i.sha256],
  );
  const existing = rows[0];
  // It finished between the two queries. Calling again starts a new import.
  if (!existing) throw new Error("The earlier import of this file finished just now.");
  return { importId: existing.import_id, status: existing.status, isNew: false, sent: existing.sent };
}

// The queue accepted every message.
export async function markSent(db: Client, orgId: string, importId: string): Promise<void> {
  await db.query("UPDATE order_imports SET sent_at = now() WHERE org_id = $1 AND import_id = $2", [orgId, importId]);
}

// The queue refused the messages. Only an import that nobody has sent or
// started may be failed this way.
export async function markSendFailed(db: Client, orgId: string, importId: string, reason: string): Promise<void> {
  await db.query(
    `UPDATE order_imports SET status = 'failed', stop_reason = $3, finished_at = now()
     WHERE org_id = $1 AND import_id = $2 AND status = 'queued' AND sent_at IS NULL`,
    [orgId, importId, reason],
  );
}

// --- Used by the queue consumer (src/imports-consumer.ts) --------------------

export type ImportStatus = "queued" | "running" | "done" | "done_with_errors" | "refused" | "failed";

// The import, if it is this company's and this person's; otherwise null. FOR
// UPDATE locks it until the transaction ends, so two messages of one import
// (or the same message delivered twice at once) take turns.
export async function lockImport(db: Client, orgId: string, importId: string, userId: string): Promise<{ status: ImportStatus; stopReason: string | null } | null> {
  const { rows } = await db.query<{ status: ImportStatus; stop_reason: string | null }>(
    "SELECT status, stop_reason FROM order_imports WHERE org_id = $1 AND import_id = $2 AND created_by = $3 FOR UPDATE",
    [orgId, importId, userId],
  );
  return rows[0] ? { status: rows[0].status, stopReason: rows[0].stop_reason } : null;
}

// The line numbers already handled.
export async function recordedLines(db: Client, orgId: string, importId: string): Promise<Set<number>> {
  const { rows } = await db.query<{ row_number: number }>("SELECT row_number FROM order_import_rows WHERE org_id = $1 AND import_id = $2", [orgId, importId]);
  return new Set(rows.map((r) => r.row_number));
}

export interface LineResult {
  row: number;
  outcome: "imported" | "failed";
  orderNumber: string | null;
  reason: string | null;
}

export async function recordLines(db: Client, orgId: string, importId: string, lines: LineResult[]): Promise<void> {
  await db.query(
    `INSERT INTO order_import_rows (org_id, import_id, row_number, outcome, order_number, reason)
     SELECT $1, $2, l.row, l.outcome, l."orderNumber", l.reason
     FROM jsonb_to_recordset($3::jsonb) AS l(row int, outcome text, "orderNumber" text, reason text)
     ON CONFLICT (org_id, import_id, row_number) DO NOTHING`,
    [orgId, importId, JSON.stringify(lines)],
  );
}

export async function markRunning(db: Client, orgId: string, importId: string): Promise<void> {
  await db.query("UPDATE order_imports SET status = 'running' WHERE org_id = $1 AND import_id = $2 AND status = 'queued'", [orgId, importId]);
}

// The person may no longer import orders. Orders already saved are kept.
export async function stopImport(db: Client, orgId: string, importId: string, reason: string): Promise<void> {
  await db.query(
    `UPDATE order_imports SET status = 'refused', stop_reason = $3, finished_at = now()
     WHERE org_id = $1 AND import_id = $2 AND status IN ('queued', 'running')`,
    [orgId, importId, reason],
  );
}

// Finished once every line has an outcome. Messages arrive in any order, so
// whichever one records the last line finishes the import.
export async function finishIfComplete(db: Client, orgId: string, importId: string): Promise<void> {
  await db.query(
    `UPDATE order_imports AS i
     SET status = CASE WHEN r.failed > 0 THEN 'done_with_errors' ELSE 'done' END, finished_at = now()
     FROM (SELECT count(*) AS handled, count(*) FILTER (WHERE outcome = 'failed') AS failed
           FROM order_import_rows WHERE org_id = $1 AND import_id = $2) AS r
     WHERE i.org_id = $1 AND i.import_id = $2 AND i.status IN ('queued', 'running') AND r.handled >= i.rows_total`,
    [orgId, importId],
  );
}
