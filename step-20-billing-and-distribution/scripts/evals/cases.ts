// The tool-choice eval set (step 18, instruction 4): one Zod 4 schema for
// evals/cases.json, so a typo in a case fails loudly before any money is spent
// on a model call.
import { readFileSync } from "node:fs";
import { z } from "zod";

// The widgets the server links to tools (src/widgets.ts, _meta.ui.resourceUri).
export const WIDGETS = [
  "ui://stockroom/orders-table.html",
  "ui://stockroom/sales-chart.html",
  "ui://stockroom/order-form.html",
  "ui://stockroom/task-status.html",
  "ui://stockroom/dashboard.html",
] as const;

// A JSON value an argument can hold. keyArgs lists ONLY the arguments that
// decide whether the call is right, so a model is free to add sensible extras.
type Json = string | number | boolean | null | Json[] | { [key: string]: Json };
const JsonValue: z.ZodType<Json> = z.lazy(() =>
  z.union([z.string(), z.number(), z.boolean(), z.null(), z.array(JsonValue), z.record(z.string(), JsonValue)]),
);

export const EvalCase = z.object({
  id: z.string().regex(/^[a-z0-9-]{3,40}$/, { error: "must be lower-case letters, digits and dashes" }),
  // Who is asking: a sales manager (company admin) or a staff member. Used in
  // the manual pass, where the person connects with the matching account.
  role: z.enum(["admin", "member"]),
  prompt: z.string().min(10).max(600),
  expectedTool: z.string().regex(/^[a-z_]+$/),
  keyArgs: z.record(z.string(), JsonValue),
  expectedWidget: z.enum(WIDGETS).nullable(),
  // True when the expected tool only reads. Only these cases run in part 2,
  // where the MCP connector really executes what the model calls.
  readOnly: z.boolean(),
  // Why this case is in the set, e.g. the near-miss it tests. Not scored.
  note: z.string().max(300).optional(),
});
export type EvalCase = z.infer<typeof EvalCase>;

export const EvalCases = z
  .array(EvalCase)
  .min(1)
  .refine((cases) => new Set(cases.map((c) => c.id)).size === cases.length, { error: "case ids must be unique" });

export function readCases(path = "evals/cases.json"): EvalCase[] {
  return EvalCases.parse(JSON.parse(readFileSync(path, "utf8")));
}
