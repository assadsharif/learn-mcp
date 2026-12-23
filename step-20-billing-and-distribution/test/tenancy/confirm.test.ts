// Step 18, R2: a destructive tool runs only after the signed-in user approves
// the exact call on the approval page. A model's retry without that approval
// is refused, an approval is used once, and it is bound to the company, the
// user, the tool and the arguments (src/confirm.ts).
import { env } from "cloudflare:workers";
import { worker } from "../worker";
import { beforeAll, describe, expect, it } from "vitest";
import { MCP_URL, call, connectNewUser, type Connected } from "../oauth";

type Reply = { result?: { isError?: boolean; structuredContent?: Record<string, unknown> } & Record<string, unknown>; error?: unknown };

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

// The first call: nothing changes, and the reply holds the approval id and link.
async function firstCall(token: string, name: string, args: Record<string, unknown>): Promise<{ id: string; url: string }> {
  const reply = await json(await rpc(token, name, args));
  expect(reply.result?.isError).toBe(true);
  const structured = reply.result?.structuredContent as { confirm_token?: string; approval_url?: string } | undefined;
  expect(typeof structured?.confirm_token).toBe("string");
  expect(structured?.approval_url).toContain("/approve?id=");
  return { id: structured!.confirm_token!, url: structured!.approval_url! };
}

// The user's own browser: a session cookie, GET to see the page, POST to press Approve.
const approveAs = (cookie: string, id: string) =>
  call("/approve", { method: "POST", cookie, headers: { "content-type": "application/x-www-form-urlencoded" }, body: `id=${id}` });

const approvalRow = (id: string) =>
  env.AUTH_DB.prepare("SELECT approved_at, used_at FROM tool_approvals WHERE id = ?").bind(id).first<{ approved_at: number | null; used_at: number | null }>();

describe("a model's retry without the user's approval is refused", () => {
  let alice: Connected;
  beforeAll(async () => {
    alice = await connectNewUser("confirm-no-approval@example.test");
  });

  it("the first call returns a link and runs nothing; a retry with the id is refused", async () => {
    const { id } = await firstCall(alice.accessToken, "clear_draft", {});
    expect(await approvalRow(id)).toMatchObject({ approved_at: null, used_at: null });
    const retry = await json(await rpc(alice.accessToken, "clear_draft", { confirm_token: id }));
    expect(retry.result?.isError).toBe(true);
    expect(retry.result?.structuredContent?.cleared_lines).toBeUndefined();
  });
});

describe("the approval page, signed in as the user", () => {
  let alice: Connected;
  beforeAll(async () => {
    alice = await connectNewUser("confirm-page@example.test");
  });

  it("refuses to show or approve without a session, and approves nothing", async () => {
    const { id } = await firstCall(alice.accessToken, "clear_draft", {});
    const shown = await call(`/approve?id=${id}`);
    expect(shown.status).toBe(401);
    const posted = await call("/approve", { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: `id=${id}` });
    expect(posted.status).toBe(401);
    expect(await approvalRow(id)).toMatchObject({ approved_at: null });
  });

  it("shows the summary, approves on POST, and the retry runs exactly once", async () => {
    const { id } = await firstCall(alice.accessToken, "clear_draft", {});
    const shown = await call(`/approve?id=${id}`, { cookie: alice.cookie });
    expect(shown.status).toBe(200);
    expect(await shown.text()).toContain("Clear every line of your draft order.");

    const approved = await approveAs(alice.cookie, id);
    expect(approved.status).toBe(200);
    expect(await approvalRow(id)).toMatchObject({ approved_at: expect.any(Number), used_at: null });

    const retry = await json(await rpc(alice.accessToken, "clear_draft", { confirm_token: id }));
    expect(retry.result?.isError).not.toBe(true);
    expect(retry.result?.structuredContent).toHaveProperty("cleared_lines");
    expect(await approvalRow(id)).toMatchObject({ used_at: expect.any(Number) });

    const again = await json(await rpc(alice.accessToken, "clear_draft", { confirm_token: id }));
    expect(again.result?.isError).toBe(true);
  });

  it("an approval for one argument set can't run a different one", async () => {
    const { id } = await firstCall(alice.accessToken, "set_monthly_sales_target", { target: 1000 });
    await approveAs(alice.cookie, id);
    const retry = await json(await rpc(alice.accessToken, "set_monthly_sales_target", { target: 9999, confirm_token: id }));
    expect(retry.result?.isError).toBe(true);
    expect(await approvalRow(id)).toMatchObject({ used_at: null });
  });

  it("an approval that has expired is refused, and changes nothing", async () => {
    const { id } = await firstCall(alice.accessToken, "clear_draft", {});
    await approveAs(alice.cookie, id);
    await env.AUTH_DB.prepare("UPDATE tool_approvals SET expires_at = 0 WHERE id = ?").bind(id).run();
    const retry = await json(await rpc(alice.accessToken, "clear_draft", { confirm_token: id }));
    expect(retry.result?.isError).toBe(true);
    expect(await approvalRow(id)).toMatchObject({ used_at: null });
  });
});

describe("another company's user can't use or approve this company's request", () => {
  it("refuses a retry from another company, and the other user can't approve it", async () => {
    const a = await connectNewUser("confirm-company-a@example.test");
    const b = await connectNewUser("confirm-company-b@example.test");
    const { id } = await firstCall(a.accessToken, "clear_draft", {});

    const bSees = await call(`/approve?id=${id}`, { cookie: b.cookie });
    expect(bSees.status).toBe(404);
    await approveAs(b.cookie, id);
    expect(await approvalRow(id)).toMatchObject({ approved_at: null });

    await approveAs(a.cookie, id);
    const bRetry = await json(await rpc(b.accessToken, "clear_draft", { confirm_token: id }));
    expect(bRetry.result?.isError).toBe(true);
    expect(await approvalRow(id)).toMatchObject({ used_at: null });
  });
});
