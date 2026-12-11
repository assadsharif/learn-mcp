import { describe, expect, it, vi } from "vitest";
import type { AuthInfo } from "@modelcontextprotocol/server";
import { forTenant } from "../src/db";

// Runs inside the Workers runtime, so this proves the real Worker code can
// reach Postgres (here, the Docker test database) through pg, and that
// forTenant sets the company the way row-level security needs.

// A tool handler's context, as protectMcp builds it for a verified token.
// The route is what the tenant router (lookupRoute) found for the company.
const SHARED = { tier: "shared", binding: "HYPERDRIVE" } as const;
const DEDICATED = { tier: "dedicated", binding: "HYPERDRIVE_TENANT_ENTERPRISE" } as const;
function ctxFor(orgId: string, route: { tier: "shared" | "dedicated"; binding: string } = SHARED): { http: { authInfo: AuthInfo } } {
  return {
    http: {
      authInfo: {
        token: "t",
        clientId: "c",
        scopes: [],
        extra: {
          tenant: { userId: "user-test-1", orgId, role: "member", tier: route.tier, requestId: "6f1c2a7e-3b4d-4e5f-8a9b-0c1d2e3f4a5b" },
          route,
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
    expect(info?.db).toBe("step08_test");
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

  it("reaches the dedicated database when the route says so, still as stockroom_app", async () => {
    const info = await forTenant(
      ctxFor("org_dbtest_0002", DEDICATED),
      async (db) => (await db.query<{ db: string; me: string }>("SELECT current_database() AS db, current_user AS me")).rows[0],
    );
    expect(info).toEqual({ db: "step08_dedicated_test", me: "stockroom_app" });
  });

  it("logs which database each company was sent to: tier and binding name, never a connection string", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    try {
      await forTenant(ctxFor("org_dbtest_0005", DEDICATED), async () => 1);
      await forTenant(ctxFor("org_dbtest_0006", SHARED), async () => 1);
      const routes = log.mock.calls.map((c) => JSON.parse(String(c[0]))).filter((l) => l.event === "db_route");
      expect(routes.map(({ orgId, tier, binding }) => ({ orgId, tier, binding }))).toEqual([
        { orgId: "org_dbtest_0005", tier: "dedicated", binding: "HYPERDRIVE_TENANT_ENTERPRISE" },
        { orgId: "org_dbtest_0006", tier: "shared", binding: "HYPERDRIVE" },
      ]);
      expect(log.mock.calls.join("\n")).not.toMatch(/postgres(ql)?:\/\//);
    } finally {
      log.mockRestore();
    }
  });

  it("refuses a route whose tier disagrees with the tenant's", async () => {
    const ctx = ctxFor("org_dbtest_0003", SHARED);
    (ctx.http.authInfo.extra as { route: unknown }).route = DEDICATED;
    await expect(forTenant(ctx, async () => 1)).rejects.toThrow(/disagree/);
  });

  it("refuses a request with no route, rather than guessing the shared database", async () => {
    const ctx = ctxFor("org_dbtest_0004");
    delete (ctx.http.authInfo.extra as { route?: unknown }).route;
    await expect(forTenant(ctx, async () => 1)).rejects.toThrow(/No database route/);
  });
});
