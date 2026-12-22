// Scoring for the tool-choice eval, kept pure (no API, no file system) so
// test/node/tool-evals.test.ts can check it without spending anything.
//
// The tool and the arguments are scored SEPARATELY: picking the right tool
// with a wrong date is a different failure from picking the wrong tool, and
// each points to a different fix (the description vs. the argument's
// .describe()).
import type { EvalCase } from "./cases.ts";

export type ToolCall = { name: string; input: Record<string, unknown> };

export type CaseResult = {
  id: string;
  expectedTool: string;
  // The tool the model called first, or null if it called none.
  chosenTool: string | null;
  toolMatch: boolean;
  // null when the tool was wrong: its arguments say nothing about this case.
  argsMatch: boolean | null;
  // keyArgs that were missing or wrong, for the results table.
  argProblems: string[];
};

// Does `actual` satisfy `expected`? Strings match case-insensitively when the
// expected text is contained in the actual one ("2026-03" matches
// "2026-03-01", "ayesha" matches "Ayesha Traders"), because a model may
// fairly say more than the minimum. Numbers and booleans must be equal. An
// expected array needs each item matched by some actual item; an object, each
// of its keys.
export function matches(expected: unknown, actual: unknown): boolean {
  if (expected === null) return actual === null;
  if (typeof expected === "string") return typeof actual === "string" && actual.toLowerCase().includes(expected.toLowerCase());
  if (typeof expected === "number" || typeof expected === "boolean") return actual === expected;
  if (Array.isArray(expected)) return Array.isArray(actual) && expected.every((e) => actual.some((a) => matches(e, a)));
  if (typeof expected === "object") {
    if (typeof actual !== "object" || actual === null || Array.isArray(actual)) return false;
    return Object.entries(expected).every(([k, v]) => matches(v, (actual as Record<string, unknown>)[k]));
  }
  return false;
}

export function scoreCase(c: Pick<EvalCase, "id" | "expectedTool" | "keyArgs">, calls: ToolCall[]): CaseResult {
  // The first call is the model's choice. A model that calls a helper first
  // (get_company_settings before a total) is marked wrong on purpose: the
  // description should make the right tool the obvious first step.
  const first = calls[0] ?? null;
  const toolMatch = first?.name === c.expectedTool;
  if (!first || !toolMatch) {
    return { id: c.id, expectedTool: c.expectedTool, chosenTool: first?.name ?? null, toolMatch: false, argsMatch: null, argProblems: [] };
  }
  const argProblems = Object.entries(c.keyArgs)
    .filter(([key, value]) => !matches(value, first.input[key]))
    .map(([key, value]) => `${key}: wanted ${JSON.stringify(value)}, got ${JSON.stringify(first.input[key] ?? null)}`);
  return { id: c.id, expectedTool: c.expectedTool, chosenTool: first.name, toolMatch: true, argsMatch: argProblems.length === 0, argProblems };
}

export type Totals = { cases: number; toolMatches: number; argsChecked: number; argsMatches: number };

export function totals(results: CaseResult[]): Totals {
  return {
    cases: results.length,
    toolMatches: results.filter((r) => r.toolMatch).length,
    // Arguments are only scored where the tool was right.
    argsChecked: results.filter((r) => r.argsMatch !== null).length,
    argsMatches: results.filter((r) => r.argsMatch === true).length,
  };
}

const pct = (n: number, d: number) => (d === 0 ? "n/a" : `${Math.round((n / d) * 100)}%`);
const cell = (s: string) => s.replace(/\|/g, "\\|").replace(/\n/g, " ");

// One Markdown table per part, then the totals.
export function resultsTable(title: string, results: CaseResult[]): string {
  const t = totals(results);
  const rows = results.map(
    (r) =>
      `| ${r.id} | ${r.expectedTool} | ${r.chosenTool ?? "(none)"} | ${r.toolMatch ? "pass" : "FAIL"} | ${
        r.argsMatch === null ? "-" : r.argsMatch ? "pass" : "FAIL"
      } | ${cell(r.argProblems.join("; "))} |`,
  );
  return [
    `## ${title}`,
    "",
    "| Case | Expected tool | Chosen tool | Tool | Args | Problems |",
    "| --- | --- | --- | --- | --- | --- |",
    ...rows,
    "",
    `Tool: ${t.toolMatches}/${t.cases} (${pct(t.toolMatches, t.cases)}). Args, where the tool was right: ${t.argsMatches}/${t.argsChecked} (${pct(t.argsMatches, t.argsChecked)}).`,
    "",
  ].join("\n");
}
