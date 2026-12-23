// The tool surface, pinned (step 18, instruction 3). A tool's name,
// annotations, description and schema are what the model reads, so a change
// to any of them changes behaviour as surely as a code change. This file
// catches SURFACE DRIFT: a renamed or removed tool, a flipped hint, an empty
// or overlong description. It does not check that the model picks the right
// tool for a request; that is what evals/ measures.
//
// When a change here is on purpose, update the table in the same change, so
// the diff shows the reviewer exactly what the model will now see.
import { beforeAll, describe, expect, it } from "vitest";
import { rpc } from "../mcp";
import { type Companies, twoCompanies } from "./companies";

type ListedTool = {
  name: string;
  description?: string;
  inputSchema?: { type?: string };
  annotations?: { readOnlyHint?: boolean; destructiveHint?: boolean };
};

// Every tool, with the two hints a client acts on: readOnlyHint (may it run
// without asking?) and destructiveHint (does it overwrite or delete?). Taken
// from the server as it is today; a tool missing here, or one here the
// server no longer lists, fails the first test.
const HINTS: Record<string, { readOnly: boolean; destructive: boolean }> = {
  add_policy_document: { readOnly: false, destructive: true },
  add_to_draft: { readOnly: false, destructive: false },
  answer_business_question: { readOnly: true, destructive: false },
  approve_report: { readOnly: false, destructive: false },
  bulk_import_orders: { readOnly: false, destructive: false },
  clear_draft: { readOnly: false, destructive: true },
  compare_designs: { readOnly: true, destructive: false },
  create_order: { readOnly: false, destructive: false },
  describe_schema: { readOnly: true, destructive: false },
  find_products: { readOnly: true, destructive: false },
  generate_sales_report: { readOnly: false, destructive: false },
  get_company_playbook: { readOnly: true, destructive: false },
  get_company_settings: { readOnly: true, destructive: false },
  get_import_status: { readOnly: true, destructive: false },
  get_report_status: { readOnly: true, destructive: false },
  get_sales_summary: { readOnly: true, destructive: false },
  invite_member: { readOnly: false, destructive: false },
  list_company_members: { readOnly: true, destructive: false },
  get_my_plan: { readOnly: true, destructive: false },
  list_my_companies: { readOnly: true, destructive: false },
  list_orders: { readOnly: true, destructive: false },
  list_recent_events: { readOnly: true, destructive: false },
  open_order_form: { readOnly: true, destructive: false },
  remove_member: { readOnly: false, destructive: true },
  search_sales_policy: { readOnly: true, destructive: false },
  set_monthly_sales_target: { readOnly: false, destructive: true },
  // Step 20.
  show_dashboard: { readOnly: true, destructive: false },
  start_sales_report: { readOnly: false, destructive: false },
  start_upgrade: { readOnly: false, destructive: false },
  submit_draft: { readOnly: false, destructive: false },
  // Each list given replaces the old one, so earlier items are gone (Asad's
  // decision in step 18; it was false before).
  update_company_playbook: { readOnly: false, destructive: true },
  update_company_settings: { readOnly: false, destructive: true },
  view_draft: { readOnly: true, destructive: false },
};

// A description is a prompt the model pays for on every request, so it has
// a budget. 1,024 characters is enough to say what the tool does, when to
// use it and what it returns.
const MAX_DESCRIPTION = 1024;

let c: Companies;
let tools: ListedTool[];

beforeAll(async () => {
  c = await twoCompanies("surface");
  // A plain member, not the admin: the surface must be the same for
  // everyone, because the tool list is what the model plans with.
  const reply = await rpc(c.aMember.token, "tools/list", {});
  tools = (reply.result?.tools ?? []) as ListedTool[];
});

describe("the tool surface", () => {
  it("lists exactly the 33 expected tools", () => {
    expect(tools.map((t) => t.name).sort()).toEqual(Object.keys(HINTS).sort());
    expect(tools).toHaveLength(33);
  });

  it("is the same for an admin as for a member", async () => {
    const reply = await rpc(c.aAdmin.accessToken, "tools/list", {});
    expect(reply.result?.tools?.map((t) => t.name).sort()).toEqual(tools.map((t) => t.name).sort());
  });

  it.each(Object.keys(HINTS).sort())("%s keeps its readOnlyHint and destructiveHint", (name) => {
    const tool = tools.find((t) => t.name === name);
    // Compared as a pair, so the failure shows both hints at once.
    expect({ readOnly: tool?.annotations?.readOnlyHint, destructive: tool?.annotations?.destructiveHint }).toEqual(HINTS[name]);
  });

  it("a read-only tool is never also marked destructive", () => {
    // A contradiction a client can't act on sensibly: run it freely, or ask first?
    expect(tools.filter((t) => t.annotations?.readOnlyHint && t.annotations?.destructiveHint).map((t) => t.name)).toEqual([]);
  });

  it(`every description is there and at most ${MAX_DESCRIPTION} characters`, () => {
    const problems = tools
      .filter((t) => !t.description?.trim() || t.description.length > MAX_DESCRIPTION)
      .map((t) => `${t.name} (${t.description?.length ?? 0} chars)`);
    expect(problems).toEqual([]);
  });

  it('every input schema is a JSON Schema of type "object"', () => {
    // MCP requires an object schema; a bare Zod shape or a missing schema
    // would show up here first.
    expect(tools.filter((t) => t.inputSchema?.type !== "object").map((t) => t.name)).toEqual([]);
  });
});
