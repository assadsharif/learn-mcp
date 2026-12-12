// Search by meaning across companies, through the real /mcp endpoint
// (step 08, instruction 5). Company A (shared tier) has its own policies in
// the shared database. Company B (dedicated tier) has "Bravo" policies in its
// OWN database, plus decoy copies of them in the shared database right beside
// A's, under B's id: the hardest place for A's search to stay inside A.
// Every B text carries the word "Bravo", so any leak is easy to spot.
import { beforeAll, describe, expect, it } from "vitest";
import type { Client } from "pg";
import { type Embedder, loadCompany } from "../../scripts/policy-loader.ts";
import { TEST_EMBEDDER, testEmbed } from "../../src/embedding";
import { parsePolicyDocument } from "../../src/policy-text";
import { inTenantTransaction } from "../../src/tenant";
import { callTool, rpc, textOf } from "../mcp";
import { withDedicatedOwnerDb, withOwnerDb } from "../owner-db";
import { type Companies, tracesOfB, twoCompanies } from "./companies";

const testEmbedder: Embedder = { model: TEST_EMBEDDER, embed: async (texts) => testEmbed(texts) };

const A_POLICIES = [
  parsePolicyDocument(
    "discounts",
    "# Discounts\n1. A sales rep may give up to 5% off any order without asking anyone.\n2. Discounts above 5% and up to 15% need a manager's approval before the order is confirmed.\n3. No order may be discounted by more than 15%.\n",
  ),
  parsePolicyDocument("returns", "# Returns\n1. Customers may return unopened goods within 14 days of delivery for a full refund.\n"),
];
// Worded to sit as close to A's questions as possible, so only the company
// filter keeps them out of A's answers.
const B_POLICIES = [
  parsePolicyDocument(
    "discounts",
    "# Bravo discounts\n1. A Bravo sales rep may give up to 3% off any order without asking anyone.\n2. Bravo discounts above 3% and up to 10% need a manager's approval before the order is confirmed.\n",
  ),
  parsePolicyDocument("returns", "# Bravo returns\n1. Bravo customers may return unopened goods within 7 days of delivery for a full refund.\n"),
];

async function withBravoProduct(db: Client, orgId: string): Promise<void> {
  await inTenantTransaction(db, orgId, (tx) =>
    tx.query("UPDATE products SET description = 'Bravo refined vegetable oil for frying and cooking.' WHERE org_id = $1", [orgId]),
  );
}

let c: Companies;

beforeAll(async () => {
  c = await twoCompanies("policy");
  await withOwnerDb(async (db) => {
    await loadCompany(db, c.aAdmin.orgId, A_POLICIES, testEmbedder);
    await withBravoProduct(db, c.bAdmin.orgId); // decoys beside A
    await loadCompany(db, c.bAdmin.orgId, B_POLICIES, testEmbedder);
  });
  await withDedicatedOwnerDb(async (db) => {
    await withBravoProduct(db, c.bAdmin.orgId);
    await loadCompany(db, c.bAdmin.orgId, B_POLICIES, testEmbedder);
  });
});

const QUESTIONS = [
  "Can I give a customer 12% off without asking?",
  "Do discounts above 5% need a manager's approval?",
  "Can customers return unopened goods for a refund?",
];

describe("search_sales_policy across companies", () => {
  it.each(QUESTIONS)("A's search for %j shows only A's rules, cited by title and line", async (question) => {
    const reply = await callTool(c.aAdmin.accessToken, "search_sales_policy", { question });
    expect(reply.result?.isError).toBeFalsy();
    const out = reply.result!.structuredContent as { passages: { title: string; line: number }[]; abstained: boolean };
    expect(out.abstained).toBe(false);
    expect(out.passages.length).toBeGreaterThan(0);
    expect(tracesOfB(reply, c.bAdmin.orgId, { question })).toEqual([]);
    expect(textOf(reply)).toMatch(/\((Discounts|Returns), line \d\)/);
  });

  it.each(QUESTIONS)("B's search for %j is answered from B's own database", async (question) => {
    const reply = await callTool(c.bAdmin.accessToken, "search_sales_policy", { question });
    const out = reply.result!.structuredContent as { passages: { title: string; text: string }[] };
    expect(out.passages.length).toBeGreaterThan(0);
    for (const p of out.passages) expect(`${p.title} ${p.text}`).toMatch(/Bravo/);
  });

  it("gives each company its own discount limit for the same question", async () => {
    const question = "Do discounts above 5% need a manager's approval?";
    const textFor = async (token: string) => JSON.stringify((await callTool(token, "search_sales_policy", { question })).result?.structuredContent);
    expect(await textFor(c.aAdmin.accessToken)).toMatch(/up to 15%/);
    expect(await textFor(c.bAdmin.accessToken)).toMatch(/up to 10%/);
  });

  it("abstains, and tells the model not to guess, when the policies don't cover it", async () => {
    const reply = await callTool(c.aAdmin.accessToken, "search_sales_policy", { question: "What's the weather in Karachi today?" });
    expect(reply.result?.structuredContent).toMatchObject({ passages: [], abstained: true });
    expect(textOf(reply)).toMatch(/don't cover/);
    expect(textOf(reply)).toMatch(/Don't answer from general knowledge/);
  });

  it("refuses a question that is too short or too long, with a message the model can act on", async () => {
    for (const question of ["hi", "x".repeat(501)]) {
      const reply = await callTool(c.aAdmin.accessToken, "search_sales_policy", { question });
      expect(reply.result?.isError).toBe(true);
    }
  });
});

describe("find_products across companies", () => {
  it("A's search finds A's product, never B's look-alike", async () => {
    const args = { description: "oil for frying", limit: 10 };
    const reply = await callTool(c.aAdmin.accessToken, "find_products", args);
    const out = reply.result!.structuredContent as { products: { product: string }[] };
    expect(out.products[0]?.product).toBe("Cooking Oil 1L");
    expect(tracesOfB(reply, c.bAdmin.orgId, args)).toEqual([]);
  });

  it("B's search finds B's product, in B's own database", async () => {
    const reply = await callTool(c.bAdmin.accessToken, "find_products", { description: "oil for frying" });
    const out = reply.result!.structuredContent as { products: { product: string }[] };
    expect(out.products.map((p) => p.product)).toEqual(["Bravo Widget"]);
  });
});

describe("the search tools' annotations", () => {
  it("are read-only and don't reach outside Stockroom", async () => {
    const reply = await rpc(c.aAdmin.accessToken, "tools/list", {});
    for (const name of ["search_sales_policy", "find_products"]) {
      const tool = reply.result?.tools?.find((t) => t.name === name);
      expect(tool?.annotations, name).toMatchObject({ readOnlyHint: true, destructiveHint: false, openWorldHint: false });
    }
  });
});
