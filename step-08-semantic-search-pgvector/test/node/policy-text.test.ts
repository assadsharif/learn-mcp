// Splitting policy documents into one passage per numbered rule
// (src/policy-text.ts), and the sample policies in policies/ parsing cleanly.
import { describe, expect, it } from "vitest";
import { readPolicyFolder } from "../../scripts/policy-loader.ts";
import { MAX_RULE_LENGTH, PolicyFormatError, parsePolicyDocument } from "../../src/policy-text.ts";

describe("parsePolicyDocument", () => {
  it("makes one passage per rule, numbered by the rule", () => {
    const doc = parsePolicyDocument("discounts", "# Discounts\n\n1. Up to 5% without approval.\n2. Above 5% needs a manager.\n");
    expect(doc).toEqual({
      documentId: "discounts",
      title: "Discounts",
      passages: [
        { line: 1, content: "Up to 5% without approval." },
        { line: 2, content: "Above 5% needs a manager." },
      ],
    });
  });

  it("joins an indented line onto the rule above it", () => {
    const doc = parsePolicyDocument("returns", "# Returns\n1. Unopened goods within 14 days\n   for a full refund.\n2. Opened goods only if faulty.");
    expect(doc.passages[0]).toEqual({ line: 1, content: "Unopened goods within 14 days for a full refund." });
    expect(doc.passages).toHaveLength(2);
  });

  it("ignores a byte-order mark and Windows line endings", () => {
    const doc = parsePolicyDocument("returns", "﻿# Returns\r\n1. Rule one.\r\n2. Rule two.\r\n");
    expect(doc.title).toBe("Returns");
    expect(doc.passages.map((p) => p.content)).toEqual(["Rule one.", "Rule two."]);
  });

  it.each([
    ["a bad document id", "Credit Terms", "# T\n1. Rule."],
    ["no title", "discounts", "1. Rule."],
    ["two titles", "discounts", "# A\n# B\n1. Rule."],
    ["a title after the rules", "discounts", "1. Rule.\n# Title"],
    ["no rules", "discounts", "# Discounts\n"],
    ["a skipped number", "discounts", "# D\n1. One.\n3. Three."],
    ["rules out of order", "discounts", "# D\n2. Two.\n1. One."],
    ["text outside a rule", "discounts", "# D\nSome intro text.\n1. One."],
    ["a rule that is too long", "discounts", `# D\n1. ${"x".repeat(MAX_RULE_LENGTH + 1)}`],
  ])("refuses %s with a clear message", (_name, id, text) => {
    expect(() => parsePolicyDocument(id, text)).toThrow(PolicyFormatError);
  });
});

describe("the sample policies", () => {
  it.each(["policies/company-a", "policies/company-b"])("%s: three documents of five rules each", (folder) => {
    const docs = readPolicyFolder(folder);
    expect(docs.map((d) => d.documentId)).toEqual(["credit-terms", "discounts", "returns"]);
    for (const d of docs) expect(d.passages.map((p) => p.line)).toEqual([1, 2, 3, 4, 5]);
  });

  it("gives company B a lower discount limit than company A", () => {
    const limit = (folder: string) => readPolicyFolder(folder).find((d) => d.documentId === "discounts")!.passages[2]!.content;
    expect(limit("policies/company-a")).toMatch(/more than 15%/);
    expect(limit("policies/company-b")).toMatch(/more than 10%/);
  });
});
