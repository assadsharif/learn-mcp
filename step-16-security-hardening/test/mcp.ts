// A tiny MCP client for the tests: one JSON-RPC call to /mcp, as a signed-in
// user, with the 2026-07-28 headers and _meta a real client sends.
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

export const callTool = (token: string, name: string, args: Record<string, unknown>) =>
  rpc(token, "tools/call", { name, arguments: args }, name);

export const textOf = (reply: Reply) => reply.result?.content?.[0]?.text ?? "";
