// The ONE place that tells Postgres which company a transaction is for.
//
// Row-level security (migration 005) shows a row only when its org_id equals
// current_setting('app.tenant_id', true). This file is the only code that
// sets that value, so there is exactly one thing to review:
//
//   - set_config(..., true): the third argument makes the setting LOCAL to
//     the transaction. At COMMIT or ROLLBACK it disappears, so a pooled
//     connection (Hyperdrive hands the same Neon connection to the next
//     request) can never carry one company's setting into another's
//     queries (book lesson 19.9).
//   - $1: the company is a query parameter, never pasted into the SQL text.
//
// No Workers-only imports here, so the Node scripts (seed) and the Node tests
// use the very same code the Worker uses. Tools reach it through forTenant in
// src/db.ts, which takes the company from the verified token.
import type { Client } from "pg";

// Switch the CURRENT transaction to `orgId`. Only valid inside BEGIN/COMMIT:
// outside a transaction a LOCAL setting would vanish at once.
export async function setTenant(db: Client, orgId: string): Promise<void> {
  if (!orgId) throw new Error("setTenant needs a company ID.");
  await db.query("SELECT set_config('app.tenant_id', $1, true)", [orgId]);
}

// BEGIN, set the company, run fn, COMMIT. Any error rolls the whole thing
// back (and with it the setting), then is re-thrown for the caller to handle.
export async function inTenantTransaction<T>(db: Client, orgId: string, fn: (db: Client) => Promise<T>): Promise<T> {
  await db.query("BEGIN");
  try {
    await setTenant(db, orgId);
    const result = await fn(db);
    await db.query("COMMIT");
    return result;
  } catch (err) {
    await db.query("ROLLBACK").catch(() => {});
    throw err;
  }
}
