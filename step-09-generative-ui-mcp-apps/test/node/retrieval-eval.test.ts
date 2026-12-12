// The retrieval question set in CI (step 08, instruction 7): the same twelve
// questions as npm run eval:retrieval, with the deterministic test embedder
// on a fresh Docker database, so it needs no Cloudflare account or secret.
//
// It fails if "found in top three" or "correct abstentions" drops below
// evals/baseline.json. The test embedder isn't bge-m3, so its numbers are
// not the real ones: what CI guards is that a change to the search, the
// policies, the threshold or the question set doesn't make retrieval WORSE.
// To raise the baseline after a real improvement, edit evals/baseline.json
// in the same commit and say why.
import { readFileSync } from "node:fs";
import type { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type Embedder, loadCompany, readPolicyFolder } from "../../scripts/policy-loader.ts";
import { type RawResult, formatQuestion, formatScores, readEvalSet, score, toRaw } from "../../scripts/retrieval-eval.ts";
import { DEMO_ORG, seedCompany } from "../../scripts/seed.ts";
import { TEST_EMBEDDER, testEmbed, thresholdsFor } from "../../src/embedding.ts";
import { searchPolicies } from "../../src/policy-search.ts";
import { inTenantTransaction } from "../../src/tenant.ts";
import { appUrl, ownerUrl } from "../test-db.ts";
import { connect, freshMigratedDb } from "./fresh-db.ts";

const NAME = `step09_eval_${process.pid}_test`;
const ORGS: Record<string, string> = { a: DEMO_ORG, b: "org_eval_bravo0001" };
const testEmbedder: Embedder = { model: TEST_EMBEDDER, embed: async (texts) => testEmbed(texts) };
const baseline = JSON.parse(readFileSync("evals/baseline.json", "utf8")) as { foundInTop3: number; correctAbstentions: number };

let owner: Client;
let app: Client;
const results: RawResult[] = [];

beforeAll(async () => {
  await freshMigratedDb(NAME);
  owner = await connect(ownerUrl(NAME));
  await seedCompany(owner, ORGS.b!);
  await loadCompany(owner, ORGS.a!, readPolicyFolder("policies/company-a"), testEmbedder);
  await loadCompany(owner, ORGS.b!, readPolicyFolder("policies/company-b"), testEmbedder);
  app = await connect(appUrl(NAME));
  for (const q of readEvalSet()) {
    const org = ORGS[q.company]!;
    // As stockroom_app with the company set, like the tool; threshold 0 keeps
    // the raw top three so score() applies the threshold itself.
    const r = await inTenantTransaction(app, org, (db) => searchPolicies(db, org, testEmbed([q.question])[0]!, TEST_EMBEDDER, 0));
    results.push(toRaw(q, r));
  }
});

afterAll(async () => {
  await owner?.end();
  await app?.end();
});

describe("retrieval question set (test embedder)", () => {
  it("has twelve questions: five covered and one off-topic per company", () => {
    const set = readEvalSet();
    expect(set).toHaveLength(12);
    for (const company of ["a", "b"]) {
      const mine = set.filter((q) => q.company === company);
      expect(mine.filter((q) => q.expect !== "abstain")).toHaveLength(5);
      expect(mine.filter((q) => q.expect === "abstain")).toHaveLength(1);
    }
  });

  it("every expected rule exists in that company's policies", () => {
    const folders: Record<string, string> = { a: "policies/company-a", b: "policies/company-b" };
    for (const q of readEvalSet()) {
      if (q.expect === "abstain") continue;
      const want = q.expect;
      const doc = readPolicyFolder(folders[q.company]!).find((d) => d.documentId === want.document);
      expect(doc?.passages.some((p) => p.line === want.line), `${q.id}: ${want.document} line ${want.line}`).toBe(true);
    }
  });

  it("doesn't drop below the baseline in evals/baseline.json", () => {
    const threshold = thresholdsFor(TEST_EMBEDDER).policy;
    const s = score(results, threshold);
    // Printed so a failing CI run shows which question moved.
    console.log([formatScores(s), ...results.map((r) => formatQuestion(r, threshold))].join("\n"));
    expect(s.foundInTop3).toBeGreaterThanOrEqual(baseline.foundInTop3);
    expect(s.correctAbstentions).toBeGreaterThanOrEqual(baseline.correctAbstentions);
  });
});
