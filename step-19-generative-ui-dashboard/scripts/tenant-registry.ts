// Registering a company in the tenants table (migration 006): which tier it
// is on and, for a dedicated company, which Hyperdrive binding reaches its
// own database. Run by the OWNER only (npm run db:set-tier); the Worker's
// role stockroom_app may read its own company's row but never write it.
//
// Written AS the company (inTenantTransaction), like every other company
// write, so row-level security's WITH CHECK holds the owner too.
import type { Client } from "pg";
import { inTenantTransaction } from "../src/tenant.ts";

export type Tier = "shared" | "dedicated";

export interface TenantRow {
  org_id: string;
  tier: Tier;
  db_binding: string | null;
}

// Puts the company on `tier`. A dedicated company needs its binding name
// (HYPERDRIVE_TENANT_...); a shared one must not have one. The table's CHECK
// constraint refuses any other combination, so a mistake here can't store a
// half-valid route.
export async function setTier(db: Client, orgId: string, tier: Tier, binding: string | null = null): Promise<TenantRow> {
  if (!orgId) throw new Error("setTier needs a company ID.");
  return inTenantTransaction(db, orgId, async (tx) => {
    const { rows } = await tx.query<TenantRow>(
      `INSERT INTO tenants (org_id, tier, db_binding) VALUES ($1, $2, $3)
       ON CONFLICT (org_id) DO UPDATE SET tier = EXCLUDED.tier, db_binding = EXCLUDED.db_binding, updated_at = now()
       RETURNING org_id, tier, db_binding`,
      [orgId, tier, binding],
    );
    return rows[0]!;
  });
}
