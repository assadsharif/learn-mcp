// The retrieval eval's logic (step 08, instruction 7), shared by the real
// run (npm run eval:retrieval, bge-m3 on the dev branches) and the CI test
// (test/node/retrieval-eval.test.ts, the test embedder on Docker).
//
// Two numbers, as the book's question set measures them:
//   found in top three   covered questions whose expected rule is among the
//                        passages the search RETURNS (after the threshold)
//   correct abstentions  off-topic questions where the search abstained
// A covered question that abstains counts as a miss, so raising the
// threshold can't buy abstentions for free.
import { readFileSync } from "node:fs";
import { z } from "zod";
import type { PolicySearchResult } from "../src/policy-search.ts";

const Expect = z.union([z.literal("abstain"), z.object({ document: z.string(), line: z.number().int().min(1) })]);
const EvalSet = z.object({
  about: z.string().optional(),
  questions: z
    .array(z.object({ id: z.string(), company: z.string(), question: z.string().min(3), expect: Expect }))
    .min(1),
});
export type EvalQuestion = z.infer<typeof EvalSet>["questions"][number];

export function readEvalSet(file: string = "evals/retrieval.json"): EvalQuestion[] {
  return EvalSet.parse(JSON.parse(readFileSync(file, "utf8"))).questions;
}

// One question's raw result: the top three WITHOUT a threshold, so every
// candidate threshold can be tried on the same search.
export interface RawResult {
  q: EvalQuestion;
  top: { document: string; line: number; similarity: number }[];
}

export interface Scores {
  threshold: number;
  covered: number;
  foundInTop3: number;
  offTopic: number;
  correctAbstentions: number;
  wrongAbstentions: number; // covered questions that abstained
  firstPlace: number; // covered questions whose expected rule came FIRST
}

export function score(results: readonly RawResult[], threshold: number): Scores {
  const s: Scores = { threshold, covered: 0, foundInTop3: 0, offTopic: 0, correctAbstentions: 0, wrongAbstentions: 0, firstPlace: 0 };
  for (const { q, top } of results) {
    const kept = top.filter((t) => t.similarity >= threshold);
    if (q.expect === "abstain") {
      s.offTopic++;
      if (kept.length === 0) s.correctAbstentions++;
      continue;
    }
    const want = q.expect;
    s.covered++;
    if (kept.length === 0) s.wrongAbstentions++;
    if (kept.some((t) => t.document === want.document && t.line === want.line)) s.foundInTop3++;
    if (kept[0]?.document === want.document && kept[0]?.line === want.line) s.firstPlace++;
  }
  return s;
}

export function toRaw(q: EvalQuestion, r: PolicySearchResult): RawResult {
  return { q, top: r.passages.map((p) => ({ document: p.document, line: p.line, similarity: p.similarity })) };
}

export function formatScores(s: Scores): string {
  return (
    `threshold ${s.threshold.toFixed(2)}: found in top three ${s.foundInTop3}/${s.covered}, ` +
    `correct abstentions ${s.correctAbstentions}/${s.offTopic}, wrong abstentions ${s.wrongAbstentions}, first place ${s.firstPlace}/${s.covered}`
  );
}

export function formatQuestion({ q, top }: RawResult, threshold: number): string {
  const want = q.expect === "abstain" ? "abstain" : `${q.expect.document} ${q.expect.line}`;
  const got = top.map((t) => `${t.document} ${t.line} ${t.similarity.toFixed(3)}${t.similarity < threshold ? " (cut)" : ""}`).join(" | ");
  return `${q.id.padEnd(3)} want ${want.padEnd(15)} got ${got || "-"}   ${q.question}`;
}
