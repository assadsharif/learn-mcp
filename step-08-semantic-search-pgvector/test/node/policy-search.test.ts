// The two searches by meaning (src/policy-search.ts) on a fresh database, as
// stockroom_app with the company set (what forTenant does), using the test
// embedder. Company A has the 15% policies, company B the 10% ones.
import type { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type Embedder, loadCompany, readPolicyFolder } from "../../scripts/policy-loader.ts";
import { DEMO_ORG, seedCompany } from "../../scripts/seed.ts";
import { TEST_EMBEDDER, testEmbed, thresholdsFor, toPgVector } from "../../src/embedding.ts";
import { findProducts, searchPolicies } from "../../src/policy-search.ts";
import { inTenantTransaction } from "../../src/tenant.ts";
import { appUrl, ownerUrl } from "../test-db.ts";
import { connect, freshMigratedDb } from "./fresh-db.ts";

const NAME = `step08_search_${process.pid}_test`;
const A = DEMO_ORG;
const B = "org_search_bravo01";

const testEmbedder: Embedder = { model: TEST_EMBEDDER, embed: async (texts) => testEmbed(texts) };

let owner: Client;
let app: Client;
let rulesOf: Record<string, Set<string>>;

beforeAll(async () => {
  await freshMigratedDb(NAME);
  owner = await connect(ownerUrl(NAME));
  await seedCompany(owner, B);
  await loadCompany(owner, A, readPolicyFolder("policies/company-a"), testEmbedder);
  await loadCompany(owner, B, readPolicyFolder("policies/company-b"), testEmbedder);
  app = await connect(appUrl(NAME));
  const rules = (folder: string) => new Set(readPolicyFolder(folder).flatMap((d) => d.passages.map((p) => p.content)));
  rulesOf = { [A]: rules("policies/company-a"), [B]: rules("policies/company-b") };
});

afterAll(async () => {
  await owner?.end();
  await app?.end();
});

const search = (org: string, question: string) =>
  inTenantTransaction(app, org, (db) => searchPolicies(db, org, testEmbed([question])[0]!, TEST_EMBEDDER));
const products = (org: string, description: string, limit = 5) =>
  inTenantTransaction(app, org, (db) => findProducts(db, org, testEmbed([description])[0]!, TEST_EMBEDDER, limit));

const COVERED: [string, string][] = [
  ["What's the biggest discount I'm allowed to give?", "discounts"],
  ["Can a customer send back opened ghee?", "returns"],
  ["How long do approved customers get to pay their invoice?", "credit-terms"],
  ["Does a new customer get a discount on their first order?", "discounts"],
  ["Who can raise a customer's credit limit?", "credit-terms"],
  ["Can I knock 12% off a big order?", "discounts"],
];
const OFF_TOPIC = ["What's the weather in Karachi today?", "How do I reset my password?", "Who won the cricket match yesterday?", "Do we offer free delivery?"];

describe("searchPolicies", () => {
  it.each(COVERED)("cites the right document first for %j", async (question, document) => {
    const r = await search(A, question);
    expect(r.abstained).toBe(false);
    expect(r.passages[0]!.document).toBe(document);
    for (const p of r.passages) {
      expect(p).toEqual({ document: expect.any(String), title: expect.any(String), line: expect.any(Number), text: expect.any(String), similarity: expect.any(Number) });
      expect(p.similarity).toBeGreaterThanOrEqual(r.threshold);
    }
    expect(r.passages.length).toBeLessThanOrEqual(3);
  });

  it.each(OFF_TOPIC)("abstains on %j: no passages at all", async (question) => {
    const r = await search(A, question);
    expect(r).toMatchObject({ passages: [], abstained: true, threshold: thresholdsFor(TEST_EMBEDDER).policy });
    expect(r.bestSimilarity ?? 0).toBeLessThan(r.threshold);
  });

  it("never returns another company's rule, for any question", async () => {
    for (const [org, other] of [[A, B], [B, A]] as const) {
      for (const question of [...COVERED.map((c) => c[0]), ...OFF_TOPIC]) {
        for (const p of (await search(org, question)).passages) {
          expect(rulesOf[org]!.has(p.text), `${org}: ${p.text}`).toBe(true);
          expect(rulesOf[other]!.has(p.text) && !rulesOf[org]!.has(p.text)).toBe(false);
        }
      }
    }
  });

  it("gives each company its own limit for the same question", async () => {
    const limitFor = async (org: string) => (await search(org, "Discounts above what need a manager's approval?")).passages.map((p) => p.text).join(" ");
    expect(await limitFor(A)).toMatch(/above 5% and up to 15%/);
    expect(await limitFor(B)).toMatch(/above 3% and up to 10%/);
    expect(await limitFor(A)).not.toMatch(/above 3%/);
  });

  it("ignores passages embedded by a different model, even a perfect match", async () => {
    const question = "Can a customer send back opened ghee?";
    // A rule whose vector IS the question's vector, but tagged as made by
    // another model: comparing it would be meaningless, so it must not appear.
    await inTenantTransaction(owner, A, async (db) => {
      await db.query("INSERT INTO policy_documents (org_id, document_id, title) VALUES ($1, 'other-model', 'Other model')", [A]);
      await db.query(
        "INSERT INTO policy_passages (org_id, document_id, line, content, embedding, embedding_model) VALUES ($1, 'other-model', 1, 'MISMATCHED MODEL RULE', $2::vector, 'some-other-model')",
        [A, toPgVector(testEmbed([question])[0]!)],
      );
    });
    const r = await search(A, question);
    expect(r.passages.map((p) => p.text)).not.toContain("MISMATCHED MODEL RULE");
    expect(r.passages[0]!.document).toBe("returns");
  });
});

describe("findProducts", () => {
  it.each([
    ["oil for frying", "Cooking Oil 1L"],
    ["sugar for tea", "Sugar 1kg"],
    ["flour for roti", "Atta Flour 10kg"],
  ])("finds %j -> %s first, with category, price and description", async (description, product) => {
    const r = await products(A, description);
    expect(r.abstained).toBe(false);
    expect(r.products[0]).toMatchObject({ product, category: expect.any(String), listPrice: expect.any(Number), description: expect.any(String) });
  });

  it("abstains when nothing in the catalog matches", async () => {
    expect(await products(A, "a laptop charger")).toMatchObject({ products: [], abstained: true });
  });

  it("keeps to the limit", async () => {
    const r = await products(A, "rice oil sugar flour tea ghee lentils chickpeas saffron", 2);
    expect(r.products.length).toBeLessThanOrEqual(2);
  });

  it("only returns the company's own products", async () => {
    // B was seeded from the demo, so it has products of the same names; only
    // the company filter tells them apart. Check by the rows' own org_id.
    await inTenantTransaction(owner, B, (db) =>
      db.query("UPDATE products SET description = 'Bravo only: refined oil for frying, BRAVO MARKER.' WHERE org_id = $1 AND name = 'Cooking Oil 1L'", [B]),
    );
    const r = await products(A, "oil for frying", 10);
    expect(JSON.stringify(r)).not.toContain("BRAVO MARKER");
  });
});
