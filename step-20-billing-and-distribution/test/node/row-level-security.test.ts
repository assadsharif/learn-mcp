// Row-level security (migration 005) and the gaps lesson 19.10 says it
// leaves, checked in the catalog by scripts/role-report.ts (the same check
// `npm run db:check-role` runs on Neon), and shown in behaviour.
//
// Every planted problem lives in a transaction that is rolled back, on a
// database of this file's own, so nothing leaks into other tests.
import type { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { LOOKUP_POLICY, TENANT_EXPR, TENANT_TABLES, connectorProblems, roleReport } from "../../scripts/role-report.ts";
import { setTenant } from "../../src/tenant.ts";
import { appUrl, bypassUrl, ownerUrl } from "../test-db.ts";
import { connect, freshMigratedDb } from "./fresh-db.ts";

const NAME = `step20_rls_${process.pid}_test`;
const DEMO = "demo-stockroom";
let owner: Client;
let app: Client;
let superuser: Client;

beforeAll(async () => {
  await freshMigratedDb(NAME);
  owner = await connect(ownerUrl(NAME));
  app = await connect(appUrl(NAME));
  superuser = await connect(bypassUrl(NAME));
});

afterAll(async () => {
  await owner?.end();
  await app?.end();
  await superuser?.end();
});

// Plant as the owner inside a transaction, run `check` in it, roll back.
async function withPlanted<T>(setup: string[], check: () => Promise<T>): Promise<T> {
  await owner.query("BEGIN");
  try {
    for (const sql of setup) await owner.query(sql);
    return await check();
  } finally {
    await owner.query("ROLLBACK");
  }
}

// The problems the check reports with `setup` planted (read as the owner,
// like npm run db:check-role).
const plantedReport = (setup: string[]) => withPlanted(setup, async () => connectorProblems(await roleReport(owner)));

describe("row-level security in the catalog", () => {
  it("is enabled and FORCED on every company table, with one policy each (plus the one Stripe lookup of 017)", async () => {
    const report = await roleReport(owner);
    expect(report.tables.map((t) => t.table)).toEqual(TENANT_TABLES);
    for (const t of report.tables) {
      expect(t, t.table).toMatchObject({ enabled: true, forced: true });
      const lookup = { name: LOOKUP_POLICY.name, command: "SELECT", roles: ["stockroom_app"], permissive: true, using: LOOKUP_POLICY.using, check: null };
      expect(t.policies, t.table).toEqual([
        ...(t.table === LOOKUP_POLICY.table ? [lookup] : []),
        { name: "tenant_isolation", command: "ALL", roles: ["PUBLIC"], permissive: true, using: TENANT_EXPR, check: TENANT_EXPR },
      ]);
    }
  });

  it("passes the whole check: no SECURITY DEFINER function, unsafe view, materialized view or TRUNCATE right in reach", async () => {
    const report = await roleReport(owner);
    expect(report.definerFunctions).toEqual([]);
    expect(report.unsafeViews).toEqual([]);
    expect(report.materializedViews).toEqual([]);
    expect(report.ownerTruncate).toEqual([]);
    expect(connectorProblems(report)).toEqual([]);
  });

  it.each([
    [
      "a Stripe lookup policy loosened to show every row",
      ["ALTER POLICY stripe_reference_lookup ON stripe_references USING (true)"],
      `public.stripe_references policy stripe_reference_lookup: USING is true, expected ${TENANT_EXPR}`,
    ],
    ["a table that isn't forced", ["ALTER TABLE orders NO FORCE ROW LEVEL SECURITY"], "public.orders: row-level security is not forced (its owner would skip it)"],
    ["a table with row-level security off", ["ALTER TABLE customers DISABLE ROW LEVEL SECURITY"], "public.customers: row-level security is not enabled"],
    [
      "a policy whose WITH CHECK is true",
      ["ALTER POLICY tenant_isolation ON orders WITH CHECK (true)"],
      `public.orders policy tenant_isolation: WITH CHECK is true, expected ${TENANT_EXPR}`,
    ],
    [
      "an extra policy, which is OR-ed with the real one",
      ["CREATE POLICY peek ON products FOR SELECT USING (true)"],
      `public.products policy peek: is FOR SELECT, expected FOR ALL`,
    ],
    [
      "a policy only for the connector role",
      ["ALTER POLICY tenant_isolation ON categories TO stockroom_app"],
      "public.categories policy tenant_isolation: applies TO stockroom_app, expected TO PUBLIC (every role)",
    ],
    [
      "a NEW company table without row-level security",
      ["CREATE TABLE public.invoices (org_id text NOT NULL, total numeric)"],
      "public.invoices: row-level security is not enabled",
    ],
    [
      "a SECURITY DEFINER function stockroom_app can call (EXECUTE goes to PUBLIC by default)",
      ["CREATE FUNCTION public.all_orders() RETURNS bigint LANGUAGE sql SECURITY DEFINER AS 'SELECT count(*) FROM orders'"],
      "stockroom_app can call SECURITY DEFINER function(s): public.all_orders()",
    ],
    [
      "a view that isn't security_invoker",
      ["CREATE VIEW public.order_totals AS SELECT org_id, count(*) AS n FROM orders GROUP BY org_id", "GRANT SELECT ON public.order_totals TO stockroom_app"],
      "stockroom_app can read view(s) that aren't security_invoker: public.order_totals",
    ],
    [
      "a materialized view",
      ["CREATE MATERIALIZED VIEW public.order_snapshot AS SELECT org_id, order_id FROM orders", "GRANT SELECT ON public.order_snapshot TO stockroom_app"],
      "stockroom_app can read materialized view(s): public.order_snapshot",
    ],
    ["the owner taking TRUNCATE back", ["GRANT TRUNCATE ON orders TO CURRENT_USER"], "the owner (stockroom_owner) can TRUNCATE: public.orders"],
  ])("the check fails on %s", async (_name, setup, problem) => {
    expect(await plantedReport(setup)).toContain(problem);
  });

  it("doesn't flag a view that IS security_invoker", async () => {
    const problems = await plantedReport([
      "CREATE VIEW public.safe_totals WITH (security_invoker = true) AS SELECT org_id, count(*) AS n FROM orders GROUP BY org_id",
      "GRANT SELECT ON public.safe_totals TO stockroom_app",
    ]);
    // Only the grant itself is flagged (it's outside migration 004's exact
    // list); the view's way of reading rows is not.
    expect(problems).toEqual(["unexpected privileges: public.safe_totals: SELECT"]);
  });

});

describe("row-level security in action", () => {
  const count = async (db: Client, sql: string) => Number((await db.query(sql)).rows[0].n);

  it("with no company set, stockroom_app and the owner see no rows in any of the ten tables", async () => {
    for (const table of TENANT_TABLES) {
      // stockroom_app can't even read two of the staging tables (004 grants
      // it no SELECT there): "permission denied" counts as seeing nothing.
      expect(await count(app, `SELECT count(*) AS n FROM ${table}`).catch(() => 0), `app ${table}`).toBe(0);
      expect(await count(owner, `SELECT count(*) AS n FROM ${table}`), `owner ${table}`).toBe(0);
    }
    // ...while the rows are there: the superuser (which skips policies) sees them.
    expect(await count(superuser, "SELECT count(*) AS n FROM orders")).toBeGreaterThan(0);
  });

  it("a company set for one transaction is gone after it, so a reused connection sees nothing", async () => {
    await app.query("BEGIN");
    await setTenant(app, DEMO);
    expect(await count(app, "SELECT count(*) AS n FROM orders")).toBeGreaterThan(0);
    await app.query("COMMIT");
    expect(await count(app, "SELECT count(*) AS n FROM orders")).toBe(0);
  });

  it("a security_invoker=false view leaks every company's rows (why the check fails on it)", async () => {
    // Owned by the superuser, as a view made by a role that skips policies.
    await superuser.query("BEGIN");
    try {
      await superuser.query("CREATE VIEW public.leaky AS SELECT DISTINCT org_id FROM orders");
      await superuser.query("GRANT SELECT ON public.leaky TO stockroom_app");
      // stockroom_app can't see this uncommitted view from its own
      // connection, so check what it WOULD see: the view runs as its owner.
      await superuser.query("SET LOCAL ROLE stockroom_app");
      expect(await count(superuser, "SELECT count(*) AS n FROM public.leaky")).toBeGreaterThan(0);
      expect(await count(superuser, "SELECT count(*) AS n FROM orders")).toBe(0);
    } finally {
      await superuser.query("ROLLBACK");
    }
  });

  it("neither role may TRUNCATE (row-level security doesn't apply to it)", async () => {
    for (const db of [owner, app]) {
      await db.query("BEGIN");
      try {
        await expect(db.query("TRUNCATE order_items")).rejects.toThrow(/permission denied/);
      } finally {
        await db.query("ROLLBACK");
      }
    }
  });

  it("the owner can still change the schema it owns (migrations), held only by the policies for data", async () => {
    await withPlanted(["ALTER TABLE orders ADD COLUMN probe int"], async () => {
      const { rows } = await owner.query("SELECT count(*)::int AS n FROM orders");
      expect(rows[0].n).toBe(0);
    });
  });
});
