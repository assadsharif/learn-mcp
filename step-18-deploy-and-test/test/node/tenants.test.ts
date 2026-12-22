// The tenants table (migration 006), the registry script behind
// `npm run db:set-tier`, the all-databases migration runner behind
// `npm run db:migrate:all`, and a check that no tool knows the tier.
import { readFileSync } from "node:fs";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { setTier } from "../../scripts/tenant-registry.ts";
import { migrateEvery } from "../../scripts/tenant-databases.ts";
import { inTenantTransaction } from "../../src/tenant.ts";
import { TEST_ADMIN_URL, TEST_OWNER_ROLE, appUrl, assertSafeTestDb, ownerUrl } from "../test-db.ts";
import { connect, freshMigratedDb } from "./fresh-db.ts";

const NAME = `step18_tenants_${process.pid}_test`;
const ALPHA = "org_tenants_alpha01";
const BRAVO = "org_tenants_bravo01";

let owner: Client;
let app: Client;

beforeAll(async () => {
  await freshMigratedDb(NAME);
  owner = await connect(ownerUrl(NAME));
  app = await connect(appUrl(NAME));
});

afterAll(async () => {
  await owner?.end();
  await app?.end();
});

describe("setTier and the table's rules", () => {
  it("registers a shared company, then moves it to dedicated and back", async () => {
    expect(await setTier(owner, ALPHA, "shared")).toEqual({ org_id: ALPHA, tier: "shared", db_binding: null });
    expect(await setTier(owner, ALPHA, "dedicated", "HYPERDRIVE_TENANT_ENTERPRISE")).toEqual({
      org_id: ALPHA,
      tier: "dedicated",
      db_binding: "HYPERDRIVE_TENANT_ENTERPRISE",
    });
    expect(await setTier(owner, ALPHA, "shared")).toEqual({ org_id: ALPHA, tier: "shared", db_binding: null });
  });

  it.each([
    ["a dedicated company with no binding", "dedicated", null],
    ["a dedicated company pointed at the SHARED binding", "dedicated", "HYPERDRIVE"],
    ["a binding name of the wrong shape", "dedicated", "hyperdrive_tenant_x; DROP TABLE tenants"],
    ["a shared company that names a binding", "shared", "HYPERDRIVE_TENANT_ENTERPRISE"],
  ] as const)("refuses %s", async (_label, tier, binding) => {
    await expect(setTier(owner, BRAVO, tier, binding)).rejects.toThrow(/tenants_binding_matches_tier/);
  });
});

describe("stockroom_app and the tenants table", () => {
  beforeAll(async () => {
    await setTier(owner, ALPHA, "shared");
    await setTier(owner, BRAVO, "dedicated", "HYPERDRIVE_TENANT_ENTERPRISE");
  });

  it("reads only the row of the company its transaction is for", async () => {
    const rows = await inTenantTransaction(app, ALPHA, async () => (await app.query("SELECT org_id, tier FROM tenants")).rows);
    expect(rows).toEqual([{ org_id: ALPHA, tier: "shared" }]);
  });

  it("can't move its own company to another tier or database", async () => {
    await expect(
      inTenantTransaction(app, ALPHA, () => app.query("UPDATE tenants SET tier = 'dedicated', db_binding = 'HYPERDRIVE_TENANT_ENTERPRISE' WHERE org_id = $1", [ALPHA])),
    ).rejects.toThrow(/permission denied/);
  });
});

// These two create and drop real databases. Under a full run on Docker for
// Windows that can take longer than the default 30 s (it timed out twice that
// way in instruction 8, and passed alone in 2.3 s), so this group gets 120 s.
describe("migrateEvery: every tenant database in one run", { timeout: 120_000 }, () => {
  const A = `step18_migall_a_${process.pid}_test`;
  const B = `step18_migall_b_${process.pid}_test`;
  const MISSING = `step18_migall_missing_${process.pid}_test`;

  async function emptyDb(name: string): Promise<void> {
    assertSafeTestDb(ownerUrl(name));
    const admin = await connect(TEST_ADMIN_URL);
    try {
      await admin.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
      await admin.query(`CREATE DATABASE ${name} OWNER ${TEST_OWNER_ROLE}`);
    } finally {
      await admin.end();
    }
  }

  async function appliedCount(name: string): Promise<number | null> {
    const db = await connect(ownerUrl(name));
    try {
      const exists = await db.query("SELECT to_regclass('public.schema_migrations') IS NOT NULL AS ok");
      if (!exists.rows[0].ok) return null;
      return Number((await db.query("SELECT count(*) AS n FROM schema_migrations")).rows[0].n);
    } finally {
      await db.end();
    }
  }

  it("applies the same migrations to every database, and nothing on a second run", async () => {
    await emptyDb(A);
    await emptyDb(B);
    const targets = [
      { label: "shared", url: ownerUrl(A) },
      { label: "enterprise", url: ownerUrl(B) },
    ];
    const lines: string[] = [];
    expect(await migrateEvery(targets, "db/migrations", "migrate", (l) => lines.push(l))).toBe(true);
    const a = await appliedCount(A);
    expect(a).toBeGreaterThanOrEqual(6);
    expect(await appliedCount(B)).toBe(a);
    // The log names each target by host and database, never a password.
    expect(lines.join("\n")).not.toContain("stockroom-owner-test-only");

    const again: string[] = [];
    expect(await migrateEvery(targets, "db/migrations", "migrate", (l) => again.push(l))).toBe(true);
    expect(again.filter((l) => l.startsWith("Done:"))).toEqual([
      `Done: 0 applied, ${a} already applied.`,
      `Done: 0 applied, ${a} already applied.`,
    ]);
  });

  it("stops at the first database that fails, and leaves the rest untouched", async () => {
    await emptyDb(B);
    const lines: string[] = [];
    const ok = await migrateEvery(
      [
        { label: "missing", url: ownerUrl(MISSING) },
        { label: "enterprise", url: ownerUrl(B) },
      ],
      "db/migrations",
      "migrate",
      (l) => lines.push(l),
    );
    expect(ok).toBe(false);
    expect(lines.join("\n")).toContain("FAILED on missing");
    expect(await appliedCount(B)).toBeNull();
  });
});

describe("no tool knows which tier it is using", () => {
  // The tier and the database are chosen in ONE place, the tenant router in
  // src/db.ts. The tool code must not mention either.
  it.each(["src/index.ts", "src/sales.ts", "src/orders.ts", "src/imports-consumer.ts", "src/import-store.ts", "src/import-status.ts", "src/members.ts", "src/company.ts", "src/settings.ts", "src/tasks.ts", "src/report-start.ts", "src/report-store.ts", "src/report-text.ts", "src/sales-report-workflow.ts"])("%s never mentions the tier or a Hyperdrive binding", (file) => {
    const code = readFileSync(file, "utf8");
    expect(code).not.toMatch(/\btier\b|dedicated|HYPERDRIVE|db_binding|lookupRoute/);
  });
});

describe("cloudflare.config.ts: every company database has its own Hyperdrive config", () => {
  // In instruction 4 the shared binding was briefly given the enterprise
  // config's id, which would have sent every shared company to the enterprise
  // database once deployed. The tests use local connection strings, so only
  // reading the config itself can catch that. We read it as text (importing
  // it would also pull in src/index.ts as a "cf-worker" module, which Node
  // can't load).
  it("gives each HYPERDRIVE* binding a different id", () => {
    const config = readFileSync("cloudflare.config.ts", "utf8");
    const bindings = [...config.matchAll(/(HYPERDRIVE[A-Z_]*):\s*bindings\.hyperdrive\(\{\s*id:\s*"([^"]*)"/g)].map((m) => ({ binding: m[1], id: m[2] }));
    // Steps 11 and 12: HYPERDRIVE_TENANT_ENTERPRISE is left out of the deployed config
    // until its Hyperdrive config exists (see cloudflare.config.ts). Put it
    // back in this list when the binding is restored.
    expect(bindings.map((b) => b.binding)).toEqual(["HYPERDRIVE"]);
    // A real Hyperdrive id is 32 hex characters, so a TODO placeholder fails here.
    for (const b of bindings) expect(b.id, b.binding).toMatch(/^[0-9a-f]{32}$/);
    expect(new Set(bindings.map((b) => b.id)).size).toBe(bindings.length);
  });
});
