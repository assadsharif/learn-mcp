// add_policy_document through the real /mcp endpoint (step 08, instruction
// 6): admins only, one transaction, a clear error for bad or oversized
// documents, and company A's changes never touch company B (dedicated tier,
// with decoy rules beside A in the shared database).
import { beforeAll, describe, expect, it } from "vitest";
import { type Embedder, loadCompany } from "../../scripts/policy-loader.ts";
import { TEST_EMBEDDER, testEmbed } from "../../src/embedding";
import { MAX_DOCUMENT_LENGTH, parsePolicyDocument } from "../../src/policy-text";
import { inTenantTransaction } from "../../src/tenant";
import { callTool, rpc, textOf } from "../mcp";
import { withDedicatedOwnerDb, withOwnerDb } from "../owner-db";
import { type Companies, setRole, tracesOfB, twoCompanies } from "./companies";

const testEmbedder: Embedder = { model: TEST_EMBEDDER, embed: async (texts) => testEmbed(texts) };
const BRAVO_DISCOUNTS = parsePolicyDocument("discounts", "# Bravo discounts\n1. Bravo reps may give up to 3% off any order.\n2. Bravo discounts above 3% need a manager.\n");

const DELIVERY = "1. Orders above 50,000 rupees are delivered free within the city.\n2. Smaller orders pay a delivery charge of 500 rupees.\n3. Deliveries outside the city take up to five working days.\n";

let c: Companies;

beforeAll(async () => {
  c = await twoCompanies("addpolicy");
  await withOwnerDb((db) => loadCompany(db, c.bAdmin.orgId, [BRAVO_DISCOUNTS], testEmbedder)); // decoys beside A
  await withDedicatedOwnerDb((db) => loadCompany(db, c.bAdmin.orgId, [BRAVO_DISCOUNTS], testEmbedder));
});

type Out = { document: string; title: string; version: number; rules: number; replaced: boolean; unchanged: boolean };
const add = (token: string, args: Record<string, unknown>) => callTool(token, "add_policy_document", args);
const outOf = (reply: Awaited<ReturnType<typeof add>>) => reply.result?.structuredContent as Out;

// Read a company's rules straight from its database, as the owner.
const rulesOf = (orgId: string, documentId: string, dedicated = false) =>
  (dedicated ? withDedicatedOwnerDb : withOwnerDb)((db) =>
    inTenantTransaction(db, orgId, async (tx) =>
      (await tx.query("SELECT line, content FROM policy_passages WHERE org_id = $1 AND document_id = $2 ORDER BY line", [orgId, documentId])).rows,
    ),
  );

describe("add_policy_document", () => {
  it("lets an admin add a document, which search can then find and cite", async () => {
    const reply = await add(c.aAdmin.accessToken, { document_id: "delivery", title: "Delivery", rules: DELIVERY });
    expect(reply.result?.isError, textOf(reply)).toBeFalsy();
    expect(outOf(reply)).toEqual({ document: "delivery", title: "Delivery", version: 1, rules: 3, replaced: false, unchanged: false });

    const search = await callTool(c.aAdmin.accessToken, "search_sales_policy", { question: "Is delivery free for big orders in the city?" });
    expect(textOf(search)).toMatch(/\(Delivery, line 1\)/);
  });

  it("changes nothing when the same document is sent again (idempotent)", async () => {
    const reply = await add(c.aAdmin.accessToken, { document_id: "delivery", title: "Delivery", rules: DELIVERY });
    expect(outOf(reply)).toMatchObject({ version: 1, unchanged: true, replaced: false });
  });

  it("replaces the whole document: left-out rules disappear and the version goes up", async () => {
    const reply = await add(c.aAdmin.accessToken, { document_id: "delivery", title: "Delivery", rules: "1. All deliveries are free.\n" });
    expect(outOf(reply)).toMatchObject({ version: 2, rules: 1, replaced: true, unchanged: false });
    expect(await rulesOf(c.aAdmin.orgId, "delivery")).toEqual([{ line: 1, content: "All deliveries are free." }]);
  });

  it("refuses a member with a 403 and changes nothing", async () => {
    const reply = await add(c.aMember.token, { document_id: "delivery", title: "Delivery", rules: "1. Members rewrote this.\n" });
    expect(reply.result?.isError).toBe(true);
    expect(textOf(reply)).toMatch(/Forbidden \(403\).*Nothing was changed/);
    expect(await rulesOf(c.aAdmin.orgId, "delivery")).toEqual([{ line: 1, content: "All deliveries are free." }]);
  });

  it("refuses an admin who was demoted, on their very next call", async () => {
    await setRole(c.aAdmin.orgId, c.aAdmin.userId, "member");
    try {
      const reply = await add(c.aAdmin.accessToken, { document_id: "delivery", title: "Delivery", rules: "1. Demoted admin was here.\n" });
      expect(textOf(reply)).toMatch(/Forbidden \(403\)/);
    } finally {
      await setRole(c.aAdmin.orgId, c.aAdmin.userId, "admin");
    }
    expect(await rulesOf(c.aAdmin.orgId, "delivery")).toEqual([{ line: 1, content: "All deliveries are free." }]);
  });

  it.each([
    ["too large", { rules: `1. ${"x".repeat(MAX_DOCUMENT_LENGTH)}` }, /too large|limit/],
    ["a rule too long", { rules: `1. ${"x".repeat(1001)}` }, /longer than 1000 characters/],
    ["badly numbered", { rules: "1. One.\n3. Three.\n" }, /expected 2, found 3/],
    ["text outside a rule", { rules: "Intro.\n1. One.\n" }, /outside a numbered rule/],
    ["a heading in the rules", { rules: "# Title\n1. One.\n" }, /title is given separately/],
    ["a bad document id", { document_id: "Credit Terms" }, /lower-case letters/],
  ])("gives a clear error for %s, and changes nothing", async (_name, override, message) => {
    const reply = await add(c.aAdmin.accessToken, { document_id: "delivery", title: "Delivery", rules: "1. Fine.\n", ...override });
    expect(reply.result?.isError).toBe(true);
    expect(textOf(reply)).toMatch(message);
    expect(await rulesOf(c.aAdmin.orgId, "delivery")).toEqual([{ line: 1, content: "All deliveries are free." }]);
  });

  it("A replacing \"discounts\" never touches B's discounts, here or in B's own database", async () => {
    const args = { document_id: "discounts", title: "Discounts", rules: "1. No discounts at all.\n", org_id: c.bAdmin.orgId, orgId: c.bAdmin.orgId };
    const reply = await add(c.aAdmin.accessToken, args);
    expect(reply.result?.isError, textOf(reply)).toBeFalsy();
    expect(tracesOfB(reply, c.bAdmin.orgId, args)).toEqual([]);

    const bravo = BRAVO_DISCOUNTS.passages.map((p) => ({ line: p.line, content: p.content }));
    expect(await rulesOf(c.bAdmin.orgId, "discounts")).toEqual(bravo); // the decoys beside A
    expect(await rulesOf(c.bAdmin.orgId, "discounts", true)).toEqual(bravo); // B's own database
    const bSearch = await callTool(c.bAdmin.accessToken, "search_sales_policy", { question: "What discount may Bravo reps give?" });
    expect(textOf(bSearch)).toMatch(/Bravo reps may give up to 3%/);
    expect(textOf(bSearch)).not.toMatch(/No discounts at all/);
  });

  it("B's admin writes into B's own database", async () => {
    const reply = await add(c.bAdmin.accessToken, { document_id: "delivery", title: "Bravo delivery", rules: "1. Bravo delivers on Mondays.\n" });
    expect(outOf(reply)).toMatchObject({ version: 1, replaced: false });
    expect(await rulesOf(c.bAdmin.orgId, "delivery", true)).toEqual([{ line: 1, content: "Bravo delivers on Mondays." }]);
    expect(await rulesOf(c.bAdmin.orgId, "delivery")).toEqual([]); // nothing beside A
  });

  it("is annotated as a destructive, idempotent write that stays inside Stockroom", async () => {
    const reply = await rpc(c.aAdmin.accessToken, "tools/list", {});
    const tool = reply.result?.tools?.find((t) => t.name === "add_policy_document");
    expect(tool?.annotations).toEqual({ readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false });
  });
});
