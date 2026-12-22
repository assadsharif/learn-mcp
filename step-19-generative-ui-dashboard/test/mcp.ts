// A tiny MCP client for the tests: one JSON-RPC call to /mcp, as a signed-in
// user, with the 2026-07-28 headers and _meta a real client sends.
import { env } from "cloudflare:workers";
import { worker } from "./worker";
import { expect } from "vitest";
import { MCP_URL } from "./oauth";

export type Reply = {
  result?: {
    isError?: boolean;
    content?: { type: string; text: string }[];
    structuredContent?: Record<string, unknown>;
    tools?: { name: string; annotations?: Record<string, unknown> }[];
  };
  error?: { code: number; message: string };
};

// `capabilities` is what the app says it can do, for example Tasks (step 14).
export async function rpc(token: string, method: string, params: Record<string, unknown>, name?: string, capabilities: Record<string, unknown> = {}): Promise<Reply> {
  const response = await worker.fetch(
    new Request(MCP_URL, {
      method: "POST",
      headers: {
        authorization: `Bearer ${token}`,
        host: "localhost:8787",
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        "mcp-protocol-version": "2026-07-28",
        "mcp-method": method,
        ...(name ? { "mcp-name": name } : {}),
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method,
        params: {
          ...params,
          _meta: {
            "io.modelcontextprotocol/protocolVersion": "2026-07-28",
            "io.modelcontextprotocol/clientCapabilities": capabilities,
          },
        },
      }),
    }),
  );
  expect(response.status).toBe(200);
  return (await response.json()) as Reply;
}

// The destructive tools (step 18, src/confirm.ts) answer a first call with an
// approval id and link, and run only after the user approves on the page. These
// helpers are for tests that aren't about the approval, so they stand in for
// the user's Approve press (the page itself is tested in
// test/tenancy/confirm.test.ts) and then send the same call again with the id.
const DESTRUCTIVE = new Set(["remove_member", "update_company_settings", "add_policy_document", "set_monthly_sales_target", "clear_draft", "update_company_playbook"]);

export const callTool = async (token: string, name: string, args: Record<string, unknown>) => {
  const first = await rpc(token, "tools/call", { name, arguments: args }, name);
  const confirm = (first.result as { structuredContent?: { confirm_token?: unknown } } | undefined)?.structuredContent?.confirm_token;
  if (!DESTRUCTIVE.has(name) || typeof confirm !== "string") return first;
  await env.AUTH_DB.prepare("UPDATE tool_approvals SET approved_at = ? WHERE id = ?").bind(Date.now(), confirm).run();
  return rpc(token, "tools/call", { name, arguments: { ...args, confirm_token: confirm } }, name);
};

export const textOf = (reply: Reply) => reply.result?.content?.[0]?.text ?? "";
