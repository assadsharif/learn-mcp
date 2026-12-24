// The eval's scoring and its case file (evals/), checked with
// no API call: a scorer that marks a wrong call as right would make every
// eval run look better than it is, and nobody would notice.
import { describe, expect, it } from "vitest";
import { WIDGETS, readCases } from "../../scripts/evals/cases.ts";
import { PANELS } from "../../src/dashboard.ts";
import { matches, resultsTable, scoreCase, totals } from "../../scripts/evals/score.ts";

const base = { id: "c1", expectedTool: "list_orders", keyArgs: { customer: "ayesha", from: "2026-03" } };

describe("matches", () => {
  it("lets a string say more than the minimum, in any case", () => {
    expect(matches("ayesha", "Ayesha Traders")).toBe(true);
    expect(matches("2026-03", "2026-03-01")).toBe(true);
    expect(matches("ayesha", "Indus Mart")).toBe(false);
  });

  it("needs numbers and booleans to be exactly equal", () => {
    expect(matches(5, 5)).toBe(true);
    expect(matches(5, "5")).toBe(false);
    expect(matches(true, false)).toBe(false);
  });

  it("needs every expected array item, in any order, and every object key", () => {
    const items = [{ product: "Sugar 1kg", quantity: 20 }, { product: "Cooking Oil 1L", quantity: 12 }];
    expect(matches([{ product: "cooking oil", quantity: 12 }], items)).toBe(true);
    expect(matches([{ product: "cooking oil", quantity: 13 }], items)).toBe(false);
    expect(matches({ product: "sugar" }, null)).toBe(false);
  });
});

describe("scoreCase", () => {
  it("passes the right tool with the right arguments, extras allowed", () => {
    const r = scoreCase(base, [{ name: "list_orders", input: { customer: "Ayesha Traders", from: "2026-03-01", limit: 20 } }]);
    expect(r).toMatchObject({ toolMatch: true, argsMatch: true, argProblems: [] });
  });

  it("scores the arguments separately from the tool", () => {
    const r = scoreCase(base, [{ name: "list_orders", input: { customer: "Ayesha" } }]);
    expect(r.toolMatch).toBe(true);
    expect(r.argsMatch).toBe(false);
    expect(r.argProblems).toEqual(['from: wanted "2026-03", got null']);
  });

  it("fails the wrong tool and doesn't score its arguments", () => {
    const r = scoreCase(base, [{ name: "list_recent_events", input: {} }]);
    expect(r).toMatchObject({ chosenTool: "list_recent_events", toolMatch: false, argsMatch: null });
  });

  it("fails when the model calls no tool", () => {
    expect(scoreCase(base, [])).toMatchObject({ chosenTool: null, toolMatch: false, argsMatch: null });
  });

  it("judges only the FIRST call, so a helper call first counts as a miss", () => {
    const r = scoreCase(base, [
      { name: "get_company_settings", input: {} },
      { name: "list_orders", input: { customer: "ayesha", from: "2026-03" } },
    ]);
    expect(r.toolMatch).toBe(false);
  });
});

describe("totals and the table", () => {
  const results = [
    scoreCase(base, [{ name: "list_orders", input: { customer: "ayesha", from: "2026-03" } }]),
    scoreCase(base, [{ name: "list_orders", input: {} }]),
    scoreCase(base, []),
  ];

  it("counts arguments only where the tool was right", () => {
    expect(totals(results)).toEqual({ cases: 3, toolMatches: 2, argsChecked: 2, argsMatches: 1 });
  });

  it("writes one row per case and the totals line", () => {
    const table = resultsTable("Part 1", results);
    expect(table.split("\n").filter((l) => l.startsWith("| c1 "))).toHaveLength(3);
    expect(table).toContain("Tool: 2/3 (67%). Args, where the tool was right: 1/2 (50%).");
  });
});

describe("evals/cases.json", () => {
  const cases = readCases();

  it("has 25 valid cases, from staff and from managers", () => {
    expect(cases).toHaveLength(25);
    expect(new Set(cases.map((c) => c.role))).toEqual(new Set(["manager", "staff"]));
  });

  it("expects every screen at least once, and only panels the server offers", () => {
    expect(new Set(cases.flatMap((c) => c.expectedWidget ?? []))).toEqual(new Set(WIDGETS));
    for (const panel of cases.flatMap((c) => (c.keyArgs.panels ?? []) as string[])) expect(PANELS).toContain(panel);
  });
});
