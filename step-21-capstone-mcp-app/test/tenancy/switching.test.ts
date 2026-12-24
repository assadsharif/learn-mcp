// A person can't move into a company they don't belong to, by any road.
// (Losing a role or a place in a company: roles.test.ts.)
import { beforeAll, describe, expect, it } from "vitest";
import { callTool, listTools, textOf } from "../mcp";
import { claimsOf, connect, postAs, tokenFor } from "../oauth";
import { type Companies, twoCompanies } from "./companies";

let c: Companies;
beforeAll(async () => {
  c = await twoCompanies("switch");
});

describe("switching to a company the person doesn't belong to", () => {
  it("choosing B is refused, and connecting afterwards still speaks for A", async () => {
    expect((await postAs(c.aStaff.cookie, "/api/auth/organization/set-active", { organizationId: c.bManager.orgId })).ok).toBe(false);
    // They are in two companies (their own and A), so the picker asks.
    const connected = await connect(c.aStaff.cookie, c.aStaff.userId, { pickCompany: c.aManager.orgId });
    expect(claimsOf(connected.accessToken).org_id).toBe(c.aManager.orgId);
  });

  it("a correctly signed token that names B is refused with 403", async () => {
    expect((await listTools(await tokenFor(c.aStaff.userId, c.bManager.orgId))).status).toBe(403);
  });

  it("list_my_companies never shows B, and says how to switch", async () => {
    const reply = await callTool(c.aStaff.accessToken, "list_my_companies");
    expect(JSON.stringify(reply)).not.toContain(c.bManager.orgId);
    expect(textOf(reply)).toContain("disconnect Stockroom Inventory in this app and connect it again");
  });
});
