// Step 16, instruction 3: tokens. The tests for a token for another server,
// a removed member and guessed company IDs already live in test/auth.test.ts
// and test/tenancy/. This file adds the three token cases they don't cover:
// an expired token, a token signed with a key this server never issued, and a
// token that is valid but carries a company ID we never issued.
import { env } from "cloudflare:workers";
import { worker } from "../worker";
import { beforeAll, describe, expect, it } from "vitest";
import { MCP_URL, ORIGIN, connectNewUser, type Connected } from "../oauth";

function listTools(token?: string): Promise<Response> {
  return worker.fetch(
    new Request(MCP_URL, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        "mcp-protocol-version": "2026-07-28",
        "mcp-method": "tools/list",
        host: "localhost:8787",
        ...(token ? { authorization: `Bearer ${token}` } : {}),
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/list",
        params: {
          _meta: {
            "io.modelcontextprotocol/protocolVersion": "2026-07-28",
            "io.modelcontextprotocol/clientCapabilities": {},
          },
        },
      }),
    }),
  );
}

// Forge a JWT-shaped token with a key this server never issued. The signature
// can't verify, so it must be refused before any claim is read.
async function forgedToken(payload: Record<string, unknown>): Promise<string> {
  // An HMAC key is a single CryptoKey (generateKey's type also allows a key pair).
  const key = (await crypto.subtle.generateKey({ name: "HMAC", hash: "SHA-256" }, true, ["sign"])) as CryptoKey;
  const b64 = (bytes: ArrayBuffer | Uint8Array) =>
    btoa(String.fromCharCode(...new Uint8Array(bytes as ArrayBuffer)))
      .replace(/\+/g, "-")
      .replace(/\//g, "_")
      .replace(/=+$/, "");
  const header = b64(new TextEncoder().encode(JSON.stringify({ alg: "HS256", typ: "JWT" })));
  const body = b64(new TextEncoder().encode(JSON.stringify(payload)));
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`${header}.${body}`));
  return `${header}.${body}.${b64(sig)}`;
}

describe("tokens: refused when they are expired, forged or not ours", () => {
  let alice: Connected;
  beforeAll(async () => {
    alice = await connectNewUser("tokens-alice@example.test");
  });

  it("refuses an expired token, even one the server really signed", async () => {
    const { getAuth } = await import("../../src/auth");
    const past = Math.floor(Date.now() / 1000) - 3600;
    const { token } = await getAuth().api.signJWT({
      body: { payload: { sub: alice.userId, aud: MCP_URL, iss: `${ORIGIN}/api/auth`, azp: "test", org_id: "x", exp: past } },
    });
    const res = await listTools(token);
    expect(res.status).toBe(401);
  });

  it("accepts the same kind of token with a future expiry (the control for the test above)", async () => {
    const { getAuth } = await import("../../src/auth");
    const future = Math.floor(Date.now() / 1000) + 600;
    const { token } = await getAuth().api.signJWT({
      body: { payload: { sub: alice.userId, aud: MCP_URL, iss: `${ORIGIN}/api/auth`, azp: "test", org_id: alice.orgId, exp: future } },
    });
    expect((await listTools(token)).status).toBe(200);
  });

  it("refuses a token signed with a key this server never issued", async () => {
    const token = await forgedToken({
      sub: alice.userId,
      aud: MCP_URL, iss: `${ORIGIN}/api/auth`,
      azp: "test",
      org_id: alice.orgId,
      exp: Math.floor(Date.now() / 1000) + 600,
    });
    const res = await listTools(token);
    expect(res.status).toBe(401);
  });

  it("refuses a company ID in a valid token that was never registered on this server", async () => {
    // Signed by this server, so the signature passes. The company isn't in our
    // tenants table, so the request is refused with 403, never sent to a database.
    const { getAuth } = await import("../../src/auth");
    const { token } = await getAuth().api.signJWT({
      body: {
        payload: { sub: alice.userId, aud: MCP_URL, iss: `${ORIGIN}/api/auth`, azp: "test", org_id: "org_never_registered" },
      },
    });
    const res = await listTools(token);
    expect([401, 403]).toContain(res.status);
    expect(res.status).not.toBe(200);
  });

  it("still accepts alice's real token, so the refusals above are not caused by a broken setup", async () => {
    expect((await listTools(alice.accessToken)).status).toBe(200);
  });
});
