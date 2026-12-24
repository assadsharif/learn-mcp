// A consequential tool runs only after the signed-in person approved that exact
// call on our page. The approval is tied to the company, the person, the tool
// and the arguments, works once, and lasts five minutes (src/confirm.ts).
import { env } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import { callTool, ok, pressApprove, rpc, textOf } from "../mcp";
import { call } from "../oauth";
import { rowsOf } from "../owner-db";
import { type Companies, type Person, addPerson, setRole, twoCompanies } from "./companies";

let c: Companies;
beforeAll(async () => {
  c = await twoCompanies("confirm");
});

const CHANGE = { sku: "OIL-1L", reorder_point: 77 };
async function ask(who: Person, tool: string, args: Record<string, unknown>): Promise<string> {
  const reply = await callTool(who.accessToken, tool, args);
  expect(reply.result?.isError).toBe(true);
  expect(reply.result?.structuredContent?.approval_url).toContain("/approve?id=");
  return String(reply.result!.structuredContent!.confirm_token);
}
const refused = async (who: Person, tool: string, args: Record<string, unknown>) => {
  const reply = await callTool(who.accessToken, tool, args);
  expect(textOf(reply)).toContain("Nothing was changed: the user has not approved this exact request");
};
const pointOf = async (orgId: string) => (await rowsOf<{ p: number }>(orgId, "SELECT reorder_point AS p FROM products WHERE org_id = $1 AND sku = 'OIL-1L'"))[0]!.p;

describe.each<[string, Record<string, unknown>, Record<string, unknown>]>([
  ["update_company_settings", { currency: "PKR" }, { currency: "USD" }],
  ["remove_member", { email: "sara@example.com" }, { email: "ali@example.com" }],
  ["update_product", CHANGE, { ...CHANGE, reorder_point: 1 }],
  ["set_supplier_price", { supplier: "Karachi Mills", sku: "OIL-1L", unit_cost: 500 }, { supplier: "Karachi Mills", sku: "OIL-1L", unit_cost: 5000 }],
  ["approve_purchase_order", { order_number: "PO-0003" }, { order_number: "PO-0004" }],
  ["reject_purchase_order", { order_number: "PO-0003", reason: "too much" }, { order_number: "PO-0003", reason: "other" }],
  ["cancel_purchase_order", { order_number: "PO-0002", reason: "too late" }, { order_number: "PO-0003", reason: "too late" }],
])("%s", (tool, args, other) => {
  it("does nothing without the approval, and an approval can't be used for other arguments", async () => {
    // A second waiting order, so approving "another one" is a real attempt.
    if (tool === "approve_purchase_order") await ok(callTool(c.aStaff.accessToken, "create_purchase_order", { supplier: "Karachi Mills", items: [{ sku: "SUGAR-1KG", quantity: 1 }], request_key: "confirm-second" }));
    const id = await ask(c.aManager, tool, args);
    await refused(c.aManager, tool, { ...args, confirm_token: id }); // the model claims it was approved
    await pressApprove(c.aManager.cookie, id);
    await refused(c.aManager, tool, { ...other, confirm_token: id });
  });
});

describe("the page and the approval", () => {
  it("shows what will happen, runs it once, and never twice", async () => {
    const id = await ask(c.aManager, "update_product", CHANGE);
    const page = await call(`/approve?id=${id}`, { cookie: c.aManager.cookie });
    expect(page.status).toBe(200);
    expect(await page.text()).toContain("Change product OIL-1L: reorder point to 77.");
    expect(await pointOf(c.aManager.orgId)).toBe(60);
    await pressApprove(c.aManager.cookie, id);
    await ok(callTool(c.aManager.accessToken, "update_product", { ...CHANGE, confirm_token: id }));
    expect(await pointOf(c.aManager.orgId)).toBe(77);
    await refused(c.aManager, "update_product", { ...CHANGE, confirm_token: id });
  });

  it("needs the person's own session: nobody else can see or approve it", async () => {
    const id = await ask(c.aManager, "update_product", CHANGE);
    expect((await call(`/approve?id=${id}`)).status).toBe(401);
    for (const other of [c.aStaff, c.bManager]) {
      expect((await call(`/approve?id=${id}`, { cookie: other.cookie })).status).toBe(404);
      await pressApprove(other.cookie, id);
    }
    await refused(c.aManager, "update_product", { ...CHANGE, confirm_token: id });
  });

  it("can't be used by another company's manager, even once approved", async () => {
    const id = await ask(c.aManager, "update_product", CHANGE);
    await pressApprove(c.aManager.cookie, id);
    await refused(c.bManager, "update_product", { ...CHANGE, confirm_token: id });
    expect(await pointOf(c.bManager.orgId)).toBe(20);
  });

  it("expires", async () => {
    const id = await ask(c.aManager, "update_product", CHANGE);
    await pressApprove(c.aManager.cookie, id);
    await env.AUTH_DB.prepare("UPDATE tool_approvals SET expires_at = 0 WHERE id = ?").bind(id).run();
    await refused(c.aManager, "update_product", { ...CHANGE, confirm_token: id });
  });

  it("is worth nothing once the person is no longer a manager", async () => {
    const p = await addPerson(c.aManager.orgId, "a-demoted.confirm@tenancy.test", "manager");
    const id = await ask(p, "update_product", CHANGE);
    await pressApprove(p.cookie, id);
    await setRole(p, "staff");
    expect(textOf(await callTool(p.accessToken, "update_product", { ...CHANGE, confirm_token: id }))).toContain("Forbidden (403)");
  });
});

describe("an app that can open the page itself (URL elicitation)", () => {
  const CAN_OPEN = { elicitation: { url: {} } };
  const args = { sku: "SOAP-BAR", reorder_point: 5 };
  const start = async (who: Person) => {
    const first = await rpc(who.accessToken, "tools/call", { name: "update_product", arguments: args }, CAN_OPEN);
    const result = first.result as unknown as { resultType: string; requestState: string; inputRequests: { approve: { params: { url: string } } } };
    expect(result.resultType).toBe("input_required");
    return { state: result.requestState, id: new URL(result.inputRequests.approve.params.url).searchParams.get("id")! };
  };
  const resume = (who: Person, requestState: string, changed: Record<string, unknown> = args) =>
    rpc(who.accessToken, "tools/call", { name: "update_product", arguments: changed, requestState, inputResponses: { approve: { action: "accept" } } }, CAN_OPEN);

  it("pressing Accept in the app is not enough: only the page counts", async () => {
    const { state, id } = await start(c.aManager);
    expect((await resume(c.aManager, state)).result?.isError).toBe(true);
    await pressApprove(c.aManager.cookie, id);
    await ok(resume(c.aManager, state));
  });

  it("refuses a state that was changed, or used by someone else or for something else", async () => {
    const { state, id } = await start(c.aManager);
    await pressApprove(c.aManager.cookie, id);
    const bad = async (r: Promise<{ result?: { isError?: boolean }; error?: unknown }>) => {
      const reply = await r;
      expect(reply.error !== undefined || reply.result?.isError === true).toBe(true);
    };
    await bad(resume(c.aManager, `${state.slice(0, -3)}abc`));
    await bad(resume(c.bManager, state));
    await bad(resume(c.aManager, state, { ...args, reorder_point: 6 }));
    await ok(resume(c.aManager, state));
  });
});
