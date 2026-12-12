// npm run eval:product-codes -- <company-id>
//
// The experiment behind "add hybrid search only if it helps" (step 08,
// instruction 7): for each question in evals/product-codes.json, compare
//   meaning  find_products today: bge-m3 on the product description
//   words    Postgres full-text search on name + description, any word
//   hybrid   both lists fused by reciprocal rank (each product scores
//            1/(60 + its rank) in each list; the scores are added)
// and score the top three of each for:
//   right first  the first result is of the asked size
//   wrong size   a product of ANOTHER size ranks above the first right one
//                (a size mix-up the model could pass on as an answer)
//   all right    every product of the asked size is in the top three
//   wrong shown  products of another size in the top three that the tool
//                would actually SHOW (meaning: at or above its threshold)
// Read-only, on the shared dev branch, in a rolled-back transaction.
import { readFileSync } from "node:fs";
import { Client } from "pg";
import { z } from "zod";
import { errorCode, safeErrorText } from "../src/log.ts";
import { findProducts } from "../src/policy-search.ts";
import { setTenant } from "../src/tenant.ts";
import { targetFromEnvFile } from "./tenant-databases.ts";
import { workersAiFromFile } from "./workers-ai.ts";

const TOP = 3;
const RRF_K = 60; // the usual constant for reciprocal rank fusion

const Questions = z.object({
  questions: z.array(z.object({ id: z.string(), question: z.string(), right: z.array(z.string()).min(1) })),
});

// Search by words: any of the question's words (after English stemming and
// stop words), ranked by how well they match. "900g" stays one word.
export async function searchByWords(db: Client, orgId: string, question: string, limit: number): Promise<string[]> {
  const { rows } = await db.query<{ name: string }>(
    `WITH q AS (SELECT replace(plainto_tsquery('english', $2)::text, '&', '|') AS t)
     SELECT p.name,
            ts_rank(to_tsvector('english', p.name || ' ' || coalesce(p.description, '')), to_tsquery('english', q.t)) AS rank
     FROM products p, q
     WHERE p.org_id = $1 AND q.t <> ''
       AND to_tsvector('english', p.name || ' ' || coalesce(p.description, '')) @@ to_tsquery('english', q.t)
     ORDER BY rank DESC, p.name
     LIMIT $3`,
    [orgId, question, limit],
  );
  return rows.map((r) => r.name);
}

export function fuse(lists: string[][]): string[] {
  const scores = new Map<string, number>();
  for (const list of lists) list.forEach((name, i) => scores.set(name, (scores.get(name) ?? 0) + 1 / (RRF_K + i + 1)));
  return [...scores.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([name]) => name);
}

export function judge(top: string[], right: string[]) {
  const firstRight = top.findIndex((n) => right.includes(n));
  return {
    wrongShown: top.filter((n) => !right.includes(n)).length,
    rightFirst: firstRight === 0,
    wrongSize: firstRight === -1 ? top.length > 0 : firstRight > 0,
    allRight: right.every((r) => top.includes(r)),
  };
}

const orgId = process.argv[2];
if (!orgId || !/^[A-Za-z0-9_-]{8,64}$/.test(orgId)) {
  console.error("Usage: npm run eval:product-codes -- <company id on the shared dev branch>");
  process.exit(1);
}

const db = new Client({ connectionString: targetFromEnvFile(".dev.vars.step-09-dev").url });
db.on("error", (err) => console.error("postgres connection error, code", errorCode(err)));
try {
  const { questions } = Questions.parse(JSON.parse(readFileSync("evals/product-codes.json", "utf8")));
  const ai = workersAiFromFile();
  const vectors = await ai.embed(questions.map((q) => q.question));
  await db.connect();
  const totals: Record<string, { rightFirst: number; wrongSize: number; allRight: number; wrongShown: number }> = {};
  await db.query("BEGIN READ ONLY");
  try {
    await setTenant(db, orgId);
    for (const [i, q] of questions.entries()) {
      const raw = (await findProducts(db, orgId, vectors[i]!, ai.model, 10, 0)).products;
      const meaning = raw.map((p) => p.product);
      const shown = (await findProducts(db, orgId, vectors[i]!, ai.model, TOP)).products; // what find_products returns
      console.log(`\n${q.id} meaning scores: ${raw.slice(0, TOP).map((p) => `${p.product} ${p.similarity}`).join(" | ")}`);
      const words = await searchByWords(db, orgId, q.question, 10);
      const methods: Record<string, string[]> = {
        meaning: shown.map((p) => p.product), // after the threshold, as the tool shows it
        words: words.slice(0, TOP),
        hybrid: fuse([meaning, words]).slice(0, TOP),
      };
      console.log(`\n${q.id} ${q.question}   (right: ${q.right.join(", ")})`);
      for (const [method, top] of Object.entries(methods)) {
        const j = judge(top, q.right);
        const t = (totals[method] ??= { rightFirst: 0, wrongSize: 0, allRight: 0, wrongShown: 0 });
        t.wrongShown += j.wrongShown;
        t.rightFirst += Number(j.rightFirst);
        t.wrongSize += Number(j.wrongSize);
        t.allRight += Number(j.allRight);
        const flags = [j.rightFirst ? "right first" : "WRONG first", j.wrongSize ? "wrong size above" : "", j.allRight ? "all right" : "", j.wrongShown ? `${j.wrongShown} wrong size shown` : ""].filter(Boolean);
        console.log(`  ${method.padEnd(8)} ${top.join(" | ") || "-"}   [${flags.join(", ")}]`);
      }
    }
  } finally {
    await db.query("ROLLBACK");
  }
  const n = questions.length;
  console.log("\nTotals:");
  for (const [method, t] of Object.entries(totals)) {
    console.log(`  ${method.padEnd(8)} right first ${t.rightFirst}/${n}, wrong size above a right one ${t.wrongSize}/${n}, all right in top three ${t.allRight}/${n}, wrong sizes shown ${t.wrongShown}`);
  }
} catch (err) {
  console.error(safeErrorText(err));
  process.exitCode = 1;
} finally {
  await db.end().catch(() => {});
}
