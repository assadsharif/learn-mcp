// A query with its WHERE clause removed (step 07, instruction 7): row-level
// security, not the query text, must still keep company B's rows from A.
// Every query runs as stockroom_app, the role the Worker uses, through the
// same forTenant the tools use, on every company table.
import { env } from "cloudflare:workers";
import type { AuthInfo } from "@modelcontextprotocol/server";
import { Client } from "pg";
import { beforeAll, describe, expect, it } from "vitest";
import { TENANT_TABLES } from "../../scripts/role-report.ts";
import { forTenant } from "../../src/db";
import { type Companies, twoCompanies } from "./companies";

let c: Companies;

beforeAll(async () => {
  c = await twoCompanies("rls");
});

const SHARED = { tier: "shared", binding: "HYPERDRIVE" } as const;
const DEDICATED = { tier: "dedicated", binding: "HYPERDRIVE_TENANT_ENTERPRISE" } as const;

// A tool's context for this company and database route, as protectMcp builds it.
function ctxFor(orgId: string, route: typeof SHARED | typeof DEDICATED): { http: { authInfo: AuthInfo } } {
  return {
    http: {
      authInfo: {
        token: "t",
        clientId: "c",
        scopes: [],
        extra: {
          tenant: { userId: "user-rls", orgId, role: "member", tier: route.tier, requestId: "6f1c2a7e-3b4d-4e5f-8a9b-0c1d2e3f4a5b" },
          route,
        },
      },
    },
  };
}

// "SELECT org_id FROM <table>": no WHERE, no company in the SQL at all.
// (stockroom_app can read every company table except the three below: it
// gets a permission error there, which is just as safe.)
async function orgIdsIn(orgId: string, route: typeof SHARED | typeof DEDICATED, table: string): Promise<string[] | "no access"> {
  try {
    return await forTenant(ctxFor(orgId, route), async (db) => (await db.query<{ org_id: string }>(`SELECT org_id FROM ${table}`)).rows.map((r) => r.org_id));
  } catch (err) {
    if (String((err as Error).message).includes("permission denied")) return "no access";
    throw err;
  }
}

describe("with no WHERE clause, row-level security still decides", () => {
  it.each(TENANT_TABLES)("%s, as A in the shared database: A's rows only, never B's decoys", async (table) => {
    const seen = await orgIdsIn(c.aAdmin.orgId, SHARED, table);
    if (seen === "no access") return;
    expect([...new Set(seen)].filter((o) => o !== c.aAdmin.orgId)).toEqual([]);
  });

  it("A's own rows do come back (so the empty answers above mean something)", async () => {
    for (const table of ["public.customers", "public.orders", "public.order_items", "public.products"]) {
      const seen = await orgIdsIn(c.aAdmin.orgId, SHARED, table);
      expect(Array.isArray(seen) && seen.length > 0, table).toBe(true);
    }
  });

  it.each(TENANT_TABLES)("%s, as A pointed at B's own database: nothing at all", async (table) => {
    const seen = await orgIdsIn(c.aAdmin.orgId, DEDICATED, table);
    if (seen === "no access") return;
    expect(seen).toEqual([]);
  });

  it.each(TENANT_TABLES)("%s, as B in its own database: B's rows only", async (table) => {
    const seen = await orgIdsIn(c.bAdmin.orgId, DEDICATED, table);
    if (seen === "no access") return;
    expect([...new Set(seen)].filter((o) => o !== c.bAdmin.orgId)).toEqual([]);
  });

  it("with NO company set at all, stockroom_app sees no rows in any table", async () => {
    // The enterprise binding exists only in the test run for now (see
    // cloudflare.config.ts), so the generated Env type doesn't list it.
    const enterprise = (env as unknown as { HYPERDRIVE_TENANT_ENTERPRISE: Hyperdrive }).HYPERDRIVE_TENANT_ENTERPRISE;
    for (const binding of [env.HYPERDRIVE, enterprise]) {
      const db = new Client({ connectionString: binding.connectionString });
      // In the Workers runtime, ending a pg Client closes the socket while pg
      // is still reading from it, and pg reports that as an "error" event.
      // src/db.ts logs it (the db_connection lines you may see on Windows);
      // here we ignore it. Real query errors still throw from db.query().
      db.on("error", () => {});
      await db.connect();
      try {
        for (const table of TENANT_TABLES) {
          try {
            const { rows } = await db.query(`SELECT org_id FROM ${table}`);
            expect(rows, table).toEqual([]);
          } catch (err) {
            expect(String((err as Error).message), table).toContain("permission denied");
          }
        }
      } finally {
        await db.end();
      }
    }
  });
});

describe("writes aimed at B, from inside A's transaction", () => {
  it("can't insert a row labelled as B's", async () => {
    await expect(
      forTenant(ctxFor(c.aAdmin.orgId, SHARED), (db) =>
        db.query("INSERT INTO orders (org_id, order_number, order_date, customer_id) VALUES ($1, 'RLS-SNEAK-1', '2025-01-01', 1)", [c.bAdmin.orgId]),
      ),
    ).rejects.toThrow(/row-level security/);
  });

  it("an UPDATE with no WHERE clause changes only A's settings, never B's decoy row", async () => {
    const changed = await forTenant(ctxFor(c.aAdmin.orgId, SHARED), async (db) => {
      await db.query(
        "INSERT INTO company_settings (org_id, currency, fiscal_year_start_month, sales_threshold, updated_by) VALUES ($1, 'PKR', 1, 1, 'rls') ON CONFLICT (org_id) DO NOTHING",
        [c.aAdmin.orgId],
      );
      return (await db.query<{ org_id: string }>("UPDATE company_settings SET sales_threshold = 1 RETURNING org_id")).rows.map((r) => r.org_id);
    });
    expect(changed).toEqual([c.aAdmin.orgId]);
  });
});
