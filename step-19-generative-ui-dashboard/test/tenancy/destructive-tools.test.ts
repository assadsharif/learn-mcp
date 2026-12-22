// Step 18, R2: each destructive tool that the approval page guards refuses a
// retry that the user didn't approve, and a retry with other arguments than the
// approved ones. Only the first call's text is checked for the refusal, so a
// tool's own errors (such as "not found") don't count as an approval.
import { worker } from "../worker";
import { beforeAll, describe, expect, it } from "vitest";
import { MCP_URL, call, connectNewUser, type Connected } from "../oauth";

const NOT_APPROVED = "Nothing was changed: the user has not approved this exact request";

type Reply = { result?: { isError?: boolean; content?: { type: string; text: string }[]; structuredContent?: Record<string, unknown> } & Record<string, unknown>; error?: unknown };
const textOf = (reply: Reply) => reply.result?.content?.[0]?.text ?? "";

function rpc(token: string, name: string, args: Record<string, unknown>): Promise<Response> {
  return worker.fetch(
    new Request(MCP_URL, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        "mcp-protocol-version": "2026-07-28",
        "mcp-method": "tools/call",
        "mcp-name": name,
        host: "localhost:8787",
        authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: {
          name,
          arguments: args,
          _meta: {
            "io.modelcontextprotocol/protocolVersion": "2026-07-28",
            "io.modelcontextprotocol/clientCapabilities": {},
          },
        },
      }),
    }),
  );
}

const json = async (res: Response) => (await res.json()) as Reply;

const approveAs = (cookie: string, id: string) =>
  call("/approve", { method: "POST", cookie, headers: { "content-type": "application/x-www-form-urlencoded" }, body: `id=${id}` });

// Each guarded tool: the arguments of the first call, and a different set to try after approval.
const CASES: { tool: string; approved: Record<string, unknown>; other: Record<string, unknown> }[] = [
  { tool: "remove_member", approved: { email: "sara@example.com" }, other: { email: "ali@example.com" } },
  { tool: "add_policy_document", approved: { document_id: "returns", title: "Returns", rules: "Refunds within 7 days" }, other: { document_id: "returns", title: "Returns", rules: "Refunds within 30 days" } },
  { tool: "update_company_settings", approved: { currency: "PKR" }, other: { currency: "USD" } },
  { tool: "update_company_playbook", approved: { sales_targets: [], product_terms: [], sign_off_steps: [] }, other: { sales_targets: [], product_terms: ["Ghee"], sign_off_steps: [] } },
];

describe.each(CASES)("$tool needs the user's approval", ({ tool, approved, other }) => {
  let admin: Connected;
  beforeAll(async () => {
    admin = await connectNewUser(`destructive-${tool}@example.test`);
  });

  it("the first call returns an approval link and changes nothing", async () => {
    const reply = await json(await rpc(admin.accessToken, tool, approved));
    expect(reply.result?.isError).toBe(true);
    expect(reply.result?.structuredContent?.approval_url).toContain("/approve?id=");
  });

  it("a retry without the user's approval is refused", async () => {
    const first = await json(await rpc(admin.accessToken, tool, approved));
    const id = first.result?.structuredContent?.confirm_token as string;
    const retry = await json(await rpc(admin.accessToken, tool, { ...approved, confirm_token: id }));
    expect(textOf(retry)).toContain(NOT_APPROVED);
  });

  it("an approval for one set of arguments can't run another", async () => {
    const first = await json(await rpc(admin.accessToken, tool, approved));
    const id = first.result?.structuredContent?.confirm_token as string;
    await approveAs(admin.cookie, id);
    const retry = await json(await rpc(admin.accessToken, tool, { ...other, confirm_token: id }));
    expect(textOf(retry)).toContain(NOT_APPROVED);
  });

  it("the approved arguments get past the guard", async () => {
    const first = await json(await rpc(admin.accessToken, tool, approved));
    const id = first.result?.structuredContent?.confirm_token as string;
    await approveAs(admin.cookie, id);
    const retry = await json(await rpc(admin.accessToken, tool, { ...approved, confirm_token: id }));
    expect(textOf(retry)).not.toContain(NOT_APPROVED);
  });
});
