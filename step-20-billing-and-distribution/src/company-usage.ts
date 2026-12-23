// CompanyUsage (step 20): one Durable Object per company, named org:<orgId>:usage.
// It counts the company's tool calls per billing month. The plan itself lives in
// Neon (company_plans, migration 017) and is passed in with each call.
// One object handles its calls one at a time, so two calls that arrive together
// can't both take the last slot (the same reason UserState counts writes).
//
// Why not Neon or KV: a count that is read and then written can race, and KV
// can be a minute stale. Business rows stay in Neon; this is a counter.
import { DurableObject, exports } from "cloudflare:workers";
import { PLANS, type PlanId } from "./plans";
import { tenantKey } from "./tenant-context";

export type CallSlot =
  | { ok: true; plan: PlanId; used: number; limit: number }
  | { ok: false; plan: PlanId; used: number; limit: number };

export class CompanyUsage extends DurableObject<Env> {
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    // The table exists before any call is let in, as in UserState.
    ctx.blockConcurrencyWhile(async () => {
      ctx.storage.sql.exec(`
        CREATE TABLE IF NOT EXISTS monthly_calls (
          period TEXT PRIMARY KEY,
          calls  INTEGER NOT NULL CHECK (calls >= 0)
        )`);
      // Extra calls taken for one big job, by the job's ID, so the same job is
      // never charged twice and its calls can be given back.
      ctx.storage.sql.exec(`
        CREATE TABLE IF NOT EXISTS charges (
          charge_key TEXT PRIMARY KEY,
          period     TEXT NOT NULL,
          calls      INTEGER NOT NULL CHECK (calls > 0)
        )`);
    });
  }

  // What the plan and this month's use are, without taking a call: get_my_plan reads it.
  snapshot(period: string, plan: PlanId): { plan: PlanId; used: number; limit: number } {
    const row = this.ctx.storage.sql.exec<{ calls: number }>(`SELECT calls FROM monthly_calls WHERE period = ?`, period).toArray()[0];
    return { plan, used: row?.calls ?? 0, limit: PLANS[plan].monthlyCalls };
  }

  // Takes one call from this month's allowance, or refuses it. Refused calls
  // are not counted. An upgrade raises the limit on the same count: the calls
  // already made this month still count.
  takeCall(period: string, plan: PlanId): CallSlot {
    const limit = PLANS[plan].monthlyCalls;
    const row = this.ctx.storage.sql.exec<{ calls: number }>(`SELECT calls FROM monthly_calls WHERE period = ?`, period).toArray()[0];
    const used = row?.calls ?? 0;
    if (used >= limit) return { ok: false, plan, used, limit };
    this.ctx.storage.sql.exec(
      `INSERT INTO monthly_calls (period, calls) VALUES (?, 1)
       ON CONFLICT(period) DO UPDATE SET calls = calls + 1`,
      period,
    );
    return { ok: true, plan, used: used + 1, limit };
  }

  // Takes several calls for one job, all or none. The same key again is
  // already paid for, so it is allowed and takes nothing.
  takeCalls(period: string, plan: PlanId, calls: number, key: string): CallSlot {
    const { used, limit } = this.snapshot(period, plan);
    if (this.ctx.storage.sql.exec(`SELECT 1 FROM charges WHERE charge_key = ?`, key).toArray().length > 0) return { ok: true, plan, used, limit };
    if (used + calls > limit) return { ok: false, plan, used, limit };
    this.ctx.storage.sql.exec(`INSERT INTO charges (charge_key, period, calls) VALUES (?, ?, ?)`, key, period, calls);
    this.ctx.storage.sql.exec(
      `INSERT INTO monthly_calls (period, calls) VALUES (?, ?)
       ON CONFLICT(period) DO UPDATE SET calls = calls + excluded.calls`,
      period,
      calls,
    );
    return { ok: true, plan, used: used + calls, limit };
  }

  // Undoes takeCalls for a job that never started, or that the server failed to finish. Safe to repeat.
  giveBack(key: string): void {
    const row = this.ctx.storage.sql.exec<{ period: string; calls: number }>(`DELETE FROM charges WHERE charge_key = ? RETURNING period, calls`, key).toArray()[0];
    if (row) this.ctx.storage.sql.exec(`UPDATE monthly_calls SET calls = calls - ? WHERE period = ?`, row.calls, row.period);
  }
}

// The object for one company, named from the company ID alone (the tenant
// helper builds the name, never tool input).
export function companyUsageFor(orgId: string): DurableObjectStub<CompanyUsage> {
  const ns = exports.CompanyUsage as unknown as DurableObjectNamespace<CompanyUsage> | undefined;
  if (!ns) throw new Error("CompanyUsage is not exported: check `exports` in cloudflare.config.ts.");
  return ns.getByName(tenantKey({ orgId }, "usage"));
}

