import { env, exports } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import { MCP_URL, ORIGIN, connectNewUser, type Connected } from "./oauth";

// One harmless MCP request (tools/list) with an optional bearer token.
function listTools(token?: string): Promise<Response> {
  return exports.default.fetch(
    new Request(MCP_URL, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        "mcp-protocol-version": "2026-07-28",
        "mcp-method": "tools/list",
        // A real HTTP request always has a Host header; the MCP handler checks
        // it on localhost (DNS-rebinding protection). A test Request doesn't.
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

describe("discovery", () => {
  it("publishes protected-resource metadata pointing at our auth server", async () => {
    const res = await exports.default.fetch(`${ORIGIN}/.well-known/oauth-protected-resource/mcp`);
    expect(res.status).toBe(200);
    const meta = (await res.json()) as { resource: string; authorization_servers: string[] };
    expect(meta.resource).toBe(MCP_URL);
    expect(meta.authorization_servers).toEqual([`${ORIGIN}/api/auth`]);
  });

  it("advertises Client ID Metadata Documents", async () => {
    const res = await exports.default.fetch(`${ORIGIN}/.well-known/oauth-authorization-server/api/auth`);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ client_id_metadata_document_supported: true });
  });
});

describe("/mcp requires a valid token", () => {
  let alice: Connected;
  beforeAll(async () => {
    alice = await connectNewUser("alice@example.test");
  });

  it("answers 401 with a pointer to the sign-in discovery when there is no token", async () => {
    const res = await listTools();
    expect(res.status).toBe(401);
    const challenge = res.headers.get("www-authenticate") ?? "";
    expect(challenge).toMatch(/^Bearer /);
    expect(challenge).toContain(`resource_metadata="${ORIGIN}/.well-known/oauth-protected-resource/mcp"`);
  });

  it("refuses a token that isn't a real signed token", async () => {
    const res = await listTools("not-a-real-token");
    expect(res.status).toBe(401);
  });

  it("refuses a validly signed token issued for a different server", async () => {
    // Signed with this server's own key, so only the audience is wrong.
    const { getAuth } = await import("../src/auth");
    const { token } = await getAuth().api.signJWT({
      body: {
        payload: {
          sub: alice.userId,
          aud: "https://some-other-server.example/mcp",
          azp: "test",
          org_id: "anything",
          scope: "openid",
        },
      },
    });
    const res = await listTools(token);
    expect(res.status).toBe(401);
  });

  it("accepts a token from the real OAuth flow", async () => {
    const res = await listTools(alice.accessToken);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { result?: { tools: { name: string }[] } };
    expect(body.result?.tools.map((t) => t.name)).toContain("list_company_members");
  });

  it("puts the user's company in the token, never trusting anything else", async () => {
    const payload = JSON.parse(atob(alice.accessToken.split(".")[1]!.replace(/-/g, "+").replace(/_/g, "/")));
    const member = await env.AUTH_DB.prepare(`SELECT "organizationId", "role" FROM "member" WHERE "userId" = ?`)
      .bind(alice.userId)
      .first<{ organizationId: string; role: string }>();
    expect(payload.org_id).toBe(member?.organizationId);
    expect(member?.role).toBe("admin");
    // The role is deliberately NOT in the token: it's looked up per request.
    expect(payload.role).toBeUndefined();
  });

  it("refuses the very next call after the user is removed from the company, though the token is still valid", async () => {
    const bob = await connectNewUser("bob@example.test");
    expect((await listTools(bob.accessToken)).status).toBe(200);

    await env.AUTH_DB.prepare(`DELETE FROM "member" WHERE "userId" = ?`).bind(bob.userId).run();

    const res = await listTools(bob.accessToken);
    expect(res.status).toBe(403);
    expect(await res.text()).toContain("no longer a member");
  });

  it("uses the role from the database, not one fixed at sign-in", async () => {
    const carol = await connectNewUser("carol@example.test");
    // An unknown role (for example one Better Auth adds that we don't use)
    // is refused rather than guessed at.
    await env.AUTH_DB.prepare(`UPDATE "member" SET "role" = 'owner' WHERE "userId" = ?`).bind(carol.userId).run();
    expect((await listTools(carol.accessToken)).status).toBe(403);

    await env.AUTH_DB.prepare(`UPDATE "member" SET "role" = 'member' WHERE "userId" = ?`).bind(carol.userId).run();
    expect((await listTools(carol.accessToken)).status).toBe(200);
  });
});
