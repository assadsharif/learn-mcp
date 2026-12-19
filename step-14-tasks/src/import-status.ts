// What get_import_status answers (step 12, instruction 6): how far one of the
// caller's OWN imports is, and why rows failed.
//
// Every query names the company AND the person who started the import, so a
// colleague's import, another company's and one that never existed all look
// the same: not found. Run these inside forTenant.
//
// No Workers-only imports, so the Node tests use this very code.
import type { Client } from "pg";
import { z } from "zod";
import type { ImportStatus } from "./import-store.ts";

export const RECENT_IMPORTS = 5;
// What keeps the answer small: an import can have 1,000 failed rows.
export const MAX_REASONS = 10;
export const MAX_FAILED_ROWS = 20;

const STATUSES = ["queued", "running", "done", "done_with_errors", "refused", "failed"] as const satisfies readonly ImportStatus[];

export const ImportProgressSchema = z.object({
  import_id: z.string(),
  file_name: z.string().nullable(),
  status: z.enum(STATUSES),
  finished: z.boolean(),
  rows_total: z.number().int(),
  rows_done: z.number().int().describe("Rows whose order is saved."),
  rows_failed: z.number().int(),
  rows_pending: z.number().int().describe("Rows with no result yet."),
  stop_reason: z.string().nullable(),
  created_at: z.string(),
  finished_at: z.string().nullable(),
});
export type ImportProgress = z.infer<typeof ImportProgressSchema>;

export const FailuresSchema = z.object({
  by_reason: z.array(z.object({ reason: z.string(), rows: z.number().int() })),
  more_reasons: z.number().int(),
  // `row` is the line in the CSV file; the header is line 1.
  first_rows: z.array(z.object({ row: z.number().int(), order_number: z.string().nullable(), reason: z.string() })),
  more_rows: z.number().int(),
});
export type Failures = z.infer<typeof FailuresSchema>;

export interface FailedRow {
  row: number;
  order_number: string | null;
  reason: string;
}

// The caller's imports, newest first; or just the one with this ID. Two with
// the very same time are put in import_id order: that order means nothing, but
// it is the same on every call.
export async function readProgress(db: Client, orgId: string, userId: string, importId: string | null): Promise<(ImportProgress & { sent: boolean })[]> {
  const { rows } = await db.query<ImportProgress & { sent: boolean }>(
    `SELECT i.import_id, i.file_name, i.status, i.finished_at IS NOT NULL AS finished, i.rows_total,
            r.done AS rows_done, r.failed AS rows_failed, i.rows_total - r.done - r.failed AS rows_pending,
            i.stop_reason, i.sent_at IS NOT NULL AS sent,
            to_char(i.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS created_at,
            to_char(i.finished_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS finished_at
     FROM order_imports i
     CROSS JOIN LATERAL (
       SELECT count(*) FILTER (WHERE outcome = 'imported')::int AS done, count(*) FILTER (WHERE outcome = 'failed')::int AS failed
       FROM order_import_rows WHERE org_id = $1 AND import_id = i.import_id
     ) r
     WHERE i.org_id = $1 AND i.created_by = $2 AND ($3::uuid IS NULL OR i.import_id = $3)
     ORDER BY i.created_at DESC, i.import_id
     LIMIT ${RECENT_IMPORTS}`,
    [orgId, userId, importId],
  );
  return rows;
}

// Only for an import readProgress has just found for this person.
export async function readFailedRows(db: Client, orgId: string, importId: string): Promise<FailedRow[]> {
  const { rows } = await db.query<FailedRow>(
    `SELECT row_number AS row, order_number, reason FROM order_import_rows
     WHERE org_id = $1 AND import_id = $2 AND outcome = 'failed' ORDER BY row_number`,
    [orgId, importId],
  );
  return rows;
}

// A row that failed only because another line of its order did.
const isFollower = (reason: string) => reason.startsWith("Not imported, because line ");

// "Order number SO-1 already exists." and "Order number SO-2 already exists."
// are one kind of problem, so the value inside is left out before counting.
// The rows themselves keep their full reason.
export function kindOfReason(reason: string): string {
  if (isFollower(reason)) return "Not imported, because another line of the same order has a problem.";
  return reason
    .replace(/"(?:[^"\\]|\\.)*"/g, "...")
    .replace(/ the email \S+$/, " that email.")
    .replace(/^Order number \S+/, "Order number ...")
    .replace(/^order_date \d\S+/, "order_date")
    .replace(/line \d+ of the same order/, "the first line of the same order");
}

export function summarizeFailures(rows: FailedRow[]): Failures {
  const kinds = new Map<string, number>();
  for (const r of rows) kinds.set(kindOfReason(r.reason), (kinds.get(kindOfReason(r.reason)) ?? 0) + 1);
  // Rows with a problem of their own first: those are the ones to fix. (sort
  // keeps the line order within each half.)
  const toShow = [...rows].sort((a, b) => Number(isFollower(a.reason)) - Number(isFollower(b.reason)));
  return {
    by_reason: [...kinds].sort((a, b) => b[1] - a[1]).slice(0, MAX_REASONS).map(([reason, n]) => ({ reason, rows: n })),
    more_reasons: Math.max(0, kinds.size - MAX_REASONS),
    first_rows: toShow.slice(0, MAX_FAILED_ROWS),
    more_rows: Math.max(0, rows.length - MAX_FAILED_ROWS),
  };
}

// One line about an import, for the text half of the answer.
export function progressText(p: ImportProgress): string {
  const name = p.file_name ? ` (${p.file_name})` : "";
  return `Import ${p.import_id}${name}: ${p.status}, ${p.finished ? "finished" : "not finished"}. ${p.rows_done} of ${p.rows_total} row(s) done, ${p.rows_failed} failed, ${p.rows_pending} pending.`;
}

// What the model should tell the user, or do, next.
export function nextStep(p: ImportProgress, sent: boolean): string {
  if (p.status === "refused" || p.status === "failed") return `It was stopped: ${p.stop_reason ?? "no reason was recorded."} Orders already saved are kept.`;
  if (!p.finished) {
    return sent
      ? "It is still being imported: check again in a little while, not straight away."
      : "Its rows may not have reached the queue. If nothing changes within a minute, send the same file again with bulk_import_orders; that is safe.";
  }
  return p.rows_failed > 0
    ? "The saved orders are fine. To import the failed ones, the user can correct them and send a new CSV with every line of just those orders."
    : "Every row was imported.";
}
