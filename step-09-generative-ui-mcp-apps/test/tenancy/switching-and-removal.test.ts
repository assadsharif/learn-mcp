// Switching to a company the user doesn't belong to, and access after
// removal or demotion (step 07, instruction 7).
import { env } from "cloudflare:workers";
import { worker } from "../worker";
import { beforeAll, describe, expect, it } from "vitest";
import { callTool, textOf } from "../mcp";
import { MCP_URL, claimsOf, connect, postAs, tokenFor } from "../oauth";
import { type Companies, setRole, twoCompanies } from "./companies";

let c: Companies;

beforeAll(async () => {
  c = await twoCompanies("switch");
});

// /mcp as a raw Response, so a refusal's HTTP status shows.
function rawCall(token: string): Promise<Response> {
  return worker.fetch(
    new Request(MCP_URL, {
      method: "POST",
      headers: {
        authorization: `Bearer ${token}`,
        host: "localhost:8787",
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        "mcp-protocol-version": "2026-07-28",
        "mcp-method": "tools/list",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/list",
        params: { _meta: { "io.modelcontextprotocol/protocolVersion": "2026-07-28", "io.modelcontextprotocol/clientCapabilities": {} } },
      }),
    }),
  );
}

describe("switching to a company A's user doesn't belong to", () => {
  it("set-active to B is refused, and connecting afterwards still speaks for A", async () => {
    const tried = await postAs(c.aMember.cookie, "/api/auth/organization/set-active", { organizationId: c.bAdmin.orgId });
    expect(tried.ok).toBe(false);
    // The member is in two companies (their own and A), so the picker asks;
    // picking B is refused by the same check, so they pick A.
    const connected = await connect(c.aMember.cookie, c.aMember.userId, { pickCompany: c.aAdmin.orgId });
    expect(claimsOf(connected.accessToken).org_id).toBe(c.aAdmin.orgId);
  });

  it("a correctly signed token naming B, held by A's user, is refused with 403", async () => {
    const forged = await tokenFor(c.aMember.userId, c.bAdmin.orgId);
    expect((await rawCall(forged)).status).toBe(403);
  });

  it("list_my_companies never shows B, and no tool switches company", async () => {
    const reply = await callTool(c.aMember.token, "list_my_companies", {});
    expect(JSON.stringify(reply)).not.toContain(c.bAdmin.orgId);
    expect(textOf(reply)).toMatch(/connect/i);
  });
});

describe("access after removal and demotion", () => {
  it("a removed member is refused on their very next call, though their token hasn't expired", async () => {
    expect((await rawCall(c.aMember.token)).status).toBe(200);
    const removed = await callTool(c.aAdmin.accessToken, "remove_member", { email: c.aMember.email });
    expect(removed.result?.structuredContent).toMatchObject({ removed: true });
    expect((await rawCall(c.aMember.token)).status).toBe(403);
  });

  it("a demoted admin loses the admin tools on their very next call", async () => {
    // B's admin is demoted (by B, directly in the auth database).
    expect((await callTool(c.bAdmin.accessToken, "list_company_members", {})).result?.isError).toBeFalsy();
    await setRole(c.bAdmin.orgId, c.bAdmin.userId, "member");
    try {
      const reply = await callTool(c.bAdmin.accessToken, "update_company_settings", { currency: "USD" });
      expect(reply.result?.isError).toBe(true);
      expect(textOf(reply)).toContain("403");
    } finally {
      await setRole(c.bAdmin.orgId, c.bAdmin.userId, "admin");
    }
  });

  it("the removed member's token still can't be pointed at B either", async () => {
    const forged = await tokenFor(c.aMember.userId, c.bAdmin.orgId);
    expect((await rawCall(forged)).status).toBe(403);
    // And they really are gone from A.
    const row = await env.AUTH_DB.prepare(`SELECT 1 FROM "member" WHERE "organizationId" = ? AND "userId" = ?`)
      .bind(c.aAdmin.orgId, c.aMember.userId)
      .first();
    expect(row).toBeNull();
  });
});
