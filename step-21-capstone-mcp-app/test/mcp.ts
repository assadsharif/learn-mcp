// A tiny MCP client for the tests: one JSON-RPC call to /mcp, with the
// 2026-07-28 headers and _meta a real client sends.
import { expect } from "vitest";
import { MCP_URL, call } from "./oauth";
import { worker } from "./worker";

export type Reply = {
  result?: {
    isError?: boolean;
    content?: { type: string; text: string }[];
    structuredContent?: Record<string, unknown>;
    tools?: { name: string; description?: string; inputSchema?: { type?: string }; annotations?: Record<string, unknown>; _meta?: Record<string, unknown> }[];
    [key: string]: unknown;
  };
  error?: { code: number; message: string };
};

// The raw answer, so a refusal's HTTP status shows. `capabilities` is what the
// app says it can do, for example opening an approval page by itself.
export const send = (token: string | undefined, method: string, params: Record<string, unknown> = {}, capabilities: Record<string, unknown> = {}): Promise<Response> =>
  worker.fetch(
    new Request(MCP_URL, {
      method: "POST",
      headers: {
        ...(token ? { authorization: `Bearer ${token}` } : {}),
        // A real HTTP request always has a Host header; the handler checks it.
        host: "localhost:8787",
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        "mcp-protocol-version": "2026-07-28",
        "mcp-method": method,
        ...(typeof params.name === "string" ? { "mcp-name": params.name } : typeof params.uri === "string" ? { "mcp-name": params.uri } : {}),
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method,
        params: { ...params, _meta: { "io.modelcontextprotocol/protocolVersion": "2026-07-28", "io.modelcontextprotocol/clientCapabilities": capabilities } },
      }),
    }),
  );
export const listTools = (token?: string) => send(token, "tools/list");

export async function rpc(token: string, method: string, params: Record<string, unknown> = {}, capabilities: Record<string, unknown> = {}): Promise<Reply> {
  const response = await send(token, method, params, capabilities);
  expect(response.status).toBe(200);
  return (await response.json()) as Reply;
}

export const callTool = (token: string, name: string, args: Record<string, unknown> = {}) => rpc(token, "tools/call", { name, arguments: args });
export const textOf = (reply: Reply) => reply.result?.content?.[0]?.text ?? "";

// The person's own browser pressing Approve on our page.
export const pressApprove = (cookie: string, id: string) =>
  call("/approve", { method: "POST", cookie, headers: { "content-type": "application/x-www-form-urlencoded" }, body: `id=${id}` });

// A gated tool from start to finish: ask, press Approve on the page, ask again.
export async function callApproved(who: { accessToken: string; cookie: string }, name: string, args: Record<string, unknown>): Promise<Reply> {
  const first = await callTool(who.accessToken, name, args);
  const id = first.result?.structuredContent?.confirm_token;
  if (typeof id !== "string") return first;
  expect((await pressApprove(who.cookie, id)).status).toBe(200);
  return callTool(who.accessToken, name, { ...args, confirm_token: id });
}

// The structured result of a call that must succeed.
export async function ok<T = Record<string, any>>(reply: Reply | Promise<Reply>): Promise<T> {
  const r = await reply;
  expect(r.result?.isError, textOf(r) || JSON.stringify(r)).toBeFalsy();
  expect(r.error).toBeUndefined();
  return r.result!.structuredContent as T;
}
