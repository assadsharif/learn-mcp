// npm run embed's loader (scripts/policy-loader.ts), on a fresh Docker
// database as the owner WITHOUT BYPASSRLS, with the test embedder. Proves
// each company's policies land under that company only, a reload replaces
// rather than merges, a bad vector writes nothing, and unregistered
// companies are refused.
import type { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type Embedder, loadCompany, readPolicyFolder, tenantRoute } from "../../scripts/policy-loader.ts";
import { DEMO_ORG, seedCompany } from "../../scripts/seed.ts";
import { setTier } from "../../scripts/tenant-registry.ts";
import { DIMENSIONS, TEST_EMBEDDER, testEmbed } from "../../src/embedding.ts";
import { parsePolicyDocument } from "../../src/policy-text.ts";
import { inTenantTransaction } from "../../src/tenant.ts";
import { appUrl, ownerUrl } from "../test-db.ts";
import { connect, freshMigratedDb } from "./fresh-db.ts";

const NAME = `step08_embed_${process.pid}_test`;
const BRAVO = "org_embed_bravo01";

const testEmbedder: Embedder = { model: TEST_EMBEDDER, embed: async (texts) => testEmbed(texts) };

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

// What stockroom_app (the Worker's role) sees with the company set.
const passagesSeenBy = async (org: string) =>
  inTenantTransaction(app, org, async (db) =>
    (await db.query<{ org_id: string; document_id: string; line: number; content: string }>(
      "SELECT org_id, document_id, line, content FROM policy_passages ORDER BY document_id, line",
    )).rows,
  );

describe("loadCompany", () => {
  it("loads three documents, fifteen rules and the demo products' descriptions", async () => {
    const result = await loadCompany(owner, DEMO_ORG, readPolicyFolder("policies/company-a"), testEmbedder);
    expect(result).toEqual({ documents: 3, passages: 15, products: 10, descriptionsAdded: 0, model: TEST_EMBEDDER });

    const embedded = await inTenantTransaction(owner, DEMO_ORG, async (db) =>
      (await db.query(
        "SELECT count(*)::int AS n, min(vector_dims(description_embedding)) AS dims FROM products WHERE org_id = $1 AND description_model = $2",
        [DEMO_ORG, TEST_EMBEDDER],
      )).rows[0],
    );
    expect(embedded).toEqual({ n: 10, dims: DIMENSIONS });
  });

  it("keeps each company's rules to that company", async () => {
    await loadCompany(owner, BRAVO, readPolicyFolder("policies/company-b"), testEmbedder);
    const a = await passagesSeenBy(DEMO_ORG);
    const b = await passagesSeenBy(BRAVO);
    expect(a.every((p) => p.org_id === DEMO_ORG)).toBe(true);
    expect(b.every((p) => p.org_id === BRAVO)).toBe(true);
    expect(a.find((p) => p.document_id === "discounts" && p.line === 3)!.content).toMatch(/15%/);
    expect(b.find((p) => p.document_id === "discounts" && p.line === 3)!.content).toMatch(/10%/);
  });

  it("doesn't re-embed products that already have this model's embedding", async () => {
    const again = await loadCompany(owner, DEMO_ORG, readPolicyFolder("policies/company-a"), testEmbedder);
    expect(again.products).toBe(0);
  });

  it("replaces a document on reload: removed rules disappear, the version goes up", async () => {
    const shorter = parsePolicyDocument("discounts", "# Discounts\n1. Only one rule now.\n");
    await loadCompany(owner, BRAVO, [shorter], testEmbedder);
    const rules = (await passagesSeenBy(BRAVO)).filter((p) => p.document_id === "discounts");
    expect(rules).toEqual([{ org_id: BRAVO, document_id: "discounts", line: 1, content: "Only one rule now." }]);
    const version = await inTenantTransaction(owner, BRAVO, async (db) =>
      (await db.query("SELECT version FROM policy_documents WHERE org_id = $1 AND document_id = 'discounts'", [BRAVO])).rows[0].version,
    );
    expect(version).toBe(2);
  });

  it("copies the demo's descriptions to a company seeded before migration 008, then embeds them", async () => {
    const OLD = "org_embed_older01";
    await seedCompany(owner, OLD);
    // As if seeded before 008: products, but no descriptions.
    await inTenantTransaction(owner, OLD, (db) => db.query("UPDATE products SET description = NULL WHERE org_id = $1", [OLD]));
    const result = await loadCompany(owner, OLD, readPolicyFolder("policies/company-a"), testEmbedder);
    expect(result.descriptionsAdded).toBe(10);
    expect(result.products).toBe(10);
    // A second run changes nothing: never overwrites, never re-embeds.
    const again = await loadCompany(owner, OLD, readPolicyFolder("policies/company-a"), testEmbedder);
    expect([again.descriptionsAdded, again.products]).toEqual([0, 0]);
  });

  it("writes nothing when the embedder returns a bad vector", async () => {
    const before = await passagesSeenBy(BRAVO);
    const broken: Embedder = { model: TEST_EMBEDDER, embed: async (texts) => texts.map(() => new Array(768).fill(0.1)) };
    await expect(loadCompany(owner, BRAVO, readPolicyFolder("policies/company-b"), broken)).rejects.toThrow(/768 numbers/);
    expect(await passagesSeenBy(BRAVO)).toEqual(before);
  });
});

describe("tenantRoute", () => {
  it("reads the company's tier from the tenants table", async () => {
    await setTier(owner, BRAVO, "dedicated", "HYPERDRIVE_TENANT_ENTERPRISE");
    await expect(tenantRoute(owner, BRAVO)).resolves.toEqual({ tier: "dedicated", binding: "HYPERDRIVE_TENANT_ENTERPRISE" });
  });

  it("refuses a company with no tenants row, so nothing is loaded anywhere", async () => {
    await expect(tenantRoute(owner, "org_not_registered")).rejects.toThrow(/no row in the tenants table/);
  });
});
