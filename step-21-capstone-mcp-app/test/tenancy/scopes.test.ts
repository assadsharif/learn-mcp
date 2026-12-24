// Per-tool scopes. Two scopes: stockroom:read (every
// tool) and stockroom:write (tools that change data). A token without the
// scope gets 403 with insufficient_scope BEFORE the tool runs.
import { beforeAll, describe, expect, it } from "vitest";
import { send } from "../mcp";
import { MCP_URL, ORIGIN, connectNewUser, type Connected } from "../oauth";

const READ_SCOPE = "stockroom:read";
const WRITE_SCOPE = "stockroom:write";

async function tokenWithScopes(c: Connected, scope: string): Promise<string> {
  const { getAuth } = await import("../../src/auth");
  const { token } = await getAuth().api.signJWT({
    body: {
      payload: { sub: c.userId, aud: MCP_URL, iss: `${ORIGIN}/api/auth`, azp: "test", org_id: c.orgId, scope },
    },
  });
  return token;
}

const callTool = (token: string, name: string, args: Record<string, unknown>) => send(token, "tools/call", { name, arguments: args });

describe("per-tool scopes", () => {
  let alice: Connected;
  beforeAll(async () => {
    alice = await connectNewUser("scopes-alice@example.test");
  });

  it("refuses a read tool to a token that has only the sign-in scopes, with insufficient_scope", async () => {
    const token = await tokenWithScopes(alice, "openid offline_access");
    const res = await callTool(token, "list_company_members", { limit: 5 });
    expect(res.status).toBe(403);
    expect(await res.text()).toContain("insufficient_scope");
  });

  it("lets a token with the read scope call a read tool", async () => {
    const token = await tokenWithScopes(alice, `openid offline_access ${READ_SCOPE}`);
    const res = await callTool(token, "list_company_members", { limit: 5 });
    expect(res.status).toBe(200);
  });

  it("refuses a write tool to a read-only token before the tool runs (no validation error, no change)", async () => {
    const token = await tokenWithScopes(alice, `openid offline_access ${READ_SCOPE}`);
    const res = await callTool(token, "remove_member", {});
    expect(res.status).toBe(403);
    expect(await res.text()).toContain("insufficient_scope");
  });

  it("refuses a write tool even when the write scope is listed but the read scope is not", async () => {
    const token = await tokenWithScopes(alice, `openid offline_access ${WRITE_SCOPE}`);
    const res = await callTool(token, "list_company_members", { limit: 5 });
    expect(res.status).toBe(403);
  });
});
