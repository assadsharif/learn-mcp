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

// Names the one Stripe ID the CURRENT transaction holds. Like setTenant, it is
// local to the transaction.
export async function setStripeReference(db: Client, reference: string): Promise<void> {
  if (!reference) throw new Error("setStripeReference needs a Stripe ID.");
  await db.query("SELECT set_config('app.stripe_reference', $1, true)", [reference]);
}

// The one lookup that runs with NO company set (step 20): a Stripe webhook
// comes with no signed-in user, so the company has to be found first, from the
// Checkout session or subscription ID we recorded ourselves. The policy
// stripe_reference_lookup (migration 017) shows only the row whose reference
// equals this transaction-local setting, and only the company is returned.
// Everything after this runs in inTenantTransaction for that company.
export async function companyOfStripeReference(db: Client, reference: string): Promise<string | null> {
  if (!reference) return null;
  await db.query("BEGIN");
  try {
    await setStripeReference(db, reference);
    const { rows } = await db.query<{ org_id: string }>("SELECT org_id FROM stripe_references WHERE reference = $1", [reference]);
    await db.query("COMMIT");
    return rows[0]?.org_id ?? null;
  } catch (err) {
    await db.query("ROLLBACK").catch(() => {});
    throw err;
  }
}
