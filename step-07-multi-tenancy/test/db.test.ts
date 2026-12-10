import { describe, expect, it } from "vitest";
import type { AuthInfo } from "@modelcontextprotocol/server";
import { forTenant } from "../src/db";

// Runs inside the Workers runtime, so this proves the real Worker code can
// reach Postgres (here, the Docker test database) through pg, and that
// forTenant sets the company the way row-level security needs.

// A tool handler's context, as protectMcp builds it for a verified token.
function ctxFor(orgId: string): { http: { authInfo: AuthInfo } } {
  return {
    http: {
      authInfo: {
        token: "t",
        clientId: "c",
        scopes: [],
        extra: {
          tenant: { userId: "user-test-1", orgId, role: "member", tier: "shared", requestId: "6f1c2a7e-3b4d-4e5f-8a9b-0c1d2e3f4a5b" },
        },
      },
    },
  };
}
const ctx = ctxFor("org_dbtest_0001");

describe("forTenant", () => {
  it("connects, runs a query and returns its result", async () => {
    const row = await forTenant(ctx, async (db) => (await db.query<{ answer: number }>("SELECT 1 + 1 AS answer")).rows[0]);
    expect(row?.answer).toBe(2);
  });

  it("talks to the PostgreSQL 18 test database, never Neon", async () => {
    const info = await forTenant(
      ctx,
      async (db) =>
        (await db.query<{ db: string; v: string }>("SELECT current_database() AS db, current_setting('server_version_num') AS v")).rows[0],
    );
    expect(info?.db).toBe("step07_test");
    expect(Number(info?.v)).toBeGreaterThanOrEqual(180000);
  });

  it("connects through the HYPERDRIVE binding as the least-privilege role, never the owner", async () => {
    const who = await forTenant(ctx, async (db) => (await db.query<{ me: string }>("SELECT current_user AS me")).rows[0]);
    expect(who?.me).toBe("stockroom_app");
  });

  it("sets the company from the verified identity, inside one transaction, and hands it to the tool", async () => {
    const seen = await forTenant(ctx, async (db, orgId) => {
      const q = async () =>
        (await db.query<{ tenant: string; tx: string }>("SELECT current_setting('app.tenant_id', true) AS tenant, txid_current()::text AS tx")).rows[0]!;
      const first = await q();
      const second = await q();
      // The same transaction ID twice means both queries ran in ONE transaction.
      return { tenant: second.tenant, sameTransaction: first.tx === second.tx, orgId };
    });
    expect(seen).toEqual({ tenant: "org_dbtest_0001", sameTransaction: true, orgId: "org_dbtest_0001" });
  });

  it("refuses to run without a verified tenant", async () => {
    await expect(forTenant({}, async () => 1)).rejects.toThrow(/No verified tenant/);
  });

  it("still closes the connection and rolls back when the work inside fails", async () => {
    await expect(forTenant(ctx, (db) => db.query("SELECT * FROM no_such_table"))).rejects.toThrow(/no_such_table/);
    // A fresh call still works, so the failed one didn't leave anything broken.
    const row = await forTenant(ctx, async (db) => (await db.query<{ ok: number }>("SELECT 1 AS ok")).rows[0]);
    expect(row?.ok).toBe(1);
  });
});
