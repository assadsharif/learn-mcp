// Splitting a policy document into passages: ONE PASSAGE PER NUMBERED RULE.
//
// Why rules, not fixed-size chunks (book lesson 19.14): a chunk of 2,000
// characters can hold three rules, so a search "matches" all three at once
// and the model blends them. One rule per passage means a match IS a rule,
// and its number is the line an answer cites ("Discounts, line 3").
//
// The format, in Markdown a manager can write by hand:
//
//   # Discounts
//
//   1. A sales rep may give up to 5% off any order without approval.
//   2. Discounts above 5% and up to 15% need a manager's approval.
//      A rule may continue on an indented line like this one.
//
// No Workers-only imports here: npm run embed (Node) and the
// add_policy_document tool (instruction 6, in the Worker) use the same code.

export interface PolicyPassage {
  line: number; // the rule's number: what a citation points at
  content: string;
}

export interface PolicyDocument {
  documentId: string; // e.g. "discounts", from the file name
  title: string; // from the "# " heading
  passages: PolicyPassage[];
}

// Limits that match the database's CHECK constraints (migration 008), so a
// bad document is refused here with a clear message, not by Postgres.
export const MAX_RULE_LENGTH = 1000;
export const MAX_TITLE_LENGTH = 200;
export const MAX_RULES = 100;
const DOCUMENT_ID = /^[a-z0-9][a-z0-9-]{0,62}$/;

// Thrown for a document that can't be split. The message says what to fix.
export class PolicyFormatError extends Error {}

export function parsePolicyDocument(documentId: string, text: string): PolicyDocument {
  if (!DOCUMENT_ID.test(documentId)) {
    throw new PolicyFormatError(
      `"${documentId}" isn't a valid document id: use lower-case letters, digits and dashes (e.g. "credit-terms").`,
    );
  }

  let title: string | undefined;
  const passages: PolicyPassage[] = [];
  // A byte-order mark (Windows editors add one) and Windows line endings
  // would otherwise hide the "# " heading and leave \r in every rule.
  const lines = text.replace(/^﻿/, "").replace(/\r\n?/g, "\n").split("\n");

  lines.forEach((raw, i) => {
    const where = `line ${i + 1} of ${documentId}`;
    const line = raw.trimEnd();
    if (line.trim() === "") return;

    const heading = /^#\s+(.+)$/.exec(line);
    if (heading) {
      if (title !== undefined) throw new PolicyFormatError(`Only one "# Title" heading is allowed (${where}).`);
      if (passages.length > 0) throw new PolicyFormatError(`The "# Title" heading must come before the rules (${where}).`);
      title = heading[1]!.trim();
      return;
    }

    const rule = /^(\d+)\.\s+(.+)$/.exec(line);
    if (rule) {
      const number = Number(rule[1]);
      const expected = passages.length + 1;
      if (number !== expected) {
        throw new PolicyFormatError(`Rules must be numbered 1, 2, 3... in order: expected ${expected}, found ${number} (${where}).`);
      }
      passages.push({ line: number, content: rule[2]!.trim() });
      return;
    }

    // An indented line continues the rule above it.
    if (/^\s+\S/.test(line) && passages.length > 0) {
      const last = passages[passages.length - 1]!;
      last.content = `${last.content} ${line.trim()}`;
      return;
    }

    throw new PolicyFormatError(`Text outside a numbered rule (${where}). Start each rule with "1. ", "2. " and so on.`);
  });

  if (title === undefined || title === "") throw new PolicyFormatError(`${documentId} needs a "# Title" heading.`);
  if (title.length > MAX_TITLE_LENGTH) throw new PolicyFormatError(`The title is longer than ${MAX_TITLE_LENGTH} characters.`);
  if (passages.length === 0) throw new PolicyFormatError(`${documentId} has no numbered rules.`);
  if (passages.length > MAX_RULES) throw new PolicyFormatError(`${documentId} has more than ${MAX_RULES} rules.`);
  for (const p of passages) {
    if (p.content.length > MAX_RULE_LENGTH) {
      throw new PolicyFormatError(`Rule ${p.line} of ${documentId} is longer than ${MAX_RULE_LENGTH} characters: split it into two rules.`);
    }
  }
  return { documentId, title, passages };
}
