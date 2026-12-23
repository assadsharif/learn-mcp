// The billing records in Neon (step 20, migration 017): a company's plan, the
// Stripe IDs that belong to it, and the Stripe events already applied. Every
// function takes the transaction forBilling (src/db.ts) opened for ONE company,
// and still filters on that company itself.
import type { Client } from "pg";
import type { PlanId } from "./plans";

type Bought = Exclude<PlanId, "free">;

// Written when WE create a Checkout session, for the signed-in company.
export async function rememberCheckout(db: Client, orgId: string, sessionId: string, plan: Bought): Promise<void> {
  await db.query("INSERT INTO stripe_references (org_id, reference, kind, plan) VALUES ($1, $2, 'checkout_session', $3)", [orgId, sessionId, plan]);
}

// "applied": the plan changed. "duplicate": this event was applied before.
// "stale": a newer change is already in place, or it isn't about the
// subscription that pays for the current plan.
export type Applied = "applied" | "duplicate" | "stale";

// Records the event ID, or says it is already there. Two copies arriving at
// once are safe: the second INSERT waits for the first transaction to end.
async function firstTime(db: Client, orgId: string, eventId: string, type: string): Promise<boolean> {
  const { rowCount } = await db.query("INSERT INTO stripe_events (org_id, event_id, type) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING", [orgId, eventId, type]);
  return rowCount === 1;
}

export interface PlanEvent {
  id: string;
  type: string;
  // When Stripe made the change, in seconds.
  created: number;
}

// A Checkout session was paid: put the company on the plan we recorded for
// that session, and remember the subscription so a later cancellation finds it.
export async function applyCheckout(db: Client, orgId: string, event: PlanEvent, sessionId: string, subscriptionId: string): Promise<{ result: Applied; plan: Bought }> {
  const { rows } = await db.query<{ plan: Bought }>(
    "SELECT plan FROM stripe_references WHERE org_id = $1 AND reference = $2 AND kind = 'checkout_session'",
    [orgId, sessionId],
  );
  const plan = rows[0]?.plan;
  if (!plan) throw new Error("No Checkout session with that ID for this company.");
  if (!(await firstTime(db, orgId, event.id, event.type))) return { result: "duplicate", plan };
  await db.query(
    "INSERT INTO stripe_references (org_id, reference, kind, plan) VALUES ($1, $2, 'subscription', $3) ON CONFLICT (org_id, reference) DO NOTHING",
    [orgId, subscriptionId, plan],
  );
  // The date check is inside the UPDATE, so two events at once can't both
  // read the old date and then overwrite each other.
  const { rowCount } = await db.query(
    `INSERT INTO company_plans (org_id, plan, stripe_subscription_id, changed_at) VALUES ($1, $2, $3, $4)
     ON CONFLICT (org_id) DO UPDATE SET plan = EXCLUDED.plan, stripe_subscription_id = EXCLUDED.stripe_subscription_id,
       changed_at = EXCLUDED.changed_at, updated_at = now()
     WHERE company_plans.changed_at <= EXCLUDED.changed_at`,
    [orgId, plan, subscriptionId, event.created],
  );
  return { result: rowCount === 1 ? "applied" : "stale", plan };
}

// A subscription ended: back to Free, but only if it is the subscription that
// pays for the current plan and nothing newer has happened.
export async function applyCancellation(db: Client, orgId: string, event: PlanEvent, subscriptionId: string): Promise<Applied> {
  if (!(await firstTime(db, orgId, event.id, event.type))) return "duplicate";
  const { rowCount } = await db.query(
    `UPDATE company_plans SET plan = 'free', stripe_subscription_id = NULL, changed_at = $3, updated_at = now()
     WHERE org_id = $1 AND stripe_subscription_id = $2 AND changed_at <= $3`,
    [orgId, subscriptionId, event.created],
  );
  return rowCount === 1 ? "applied" : "stale";
}
