// The order_imports table (migration 012): recording an import and what became
// of sending it. Every function runs INSIDE a transaction the caller opened
// with the company set (forTenant), and filters by company itself as well.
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
