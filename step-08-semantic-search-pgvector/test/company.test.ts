// The company tools (step 07, instruction 5): list_my_companies, settings
// cached in KV, invite_member and remove_member, the invitation page's
// checks, and the company picker at connect time.
//
// The people:
//   alice  admin of her company (shared tier)
//   dana   admin of her company (dedicated tier: her own test database)
//   dave   a MEMBER of alice's company (his own personal company aside)
//   bob    invited to alice's company by email, accepts once verified
//   carol  signed in with another email: can't take bob's invitation
//   erin   invited, but the invitation has expired
import { env, exports } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import { inTenantTransaction } from "../src/tenant";
import { callTool, rpc, textOf } from "./mcp";
import {
  MCP_URL,
  connect,
  connectNewUser,
  postAs,
  registerTenant,
  signIn,
  signUp,
  tokenFor,
  type Connected,
} from "./oauth";
import { withDedicatedOwnerDb, withOwnerDb } from "./owner-db";

let alice: Connected;
let dana: Connected;
let dave: { userId: string; token: string };

const settingsKey = (orgId: string) => `org:${orgId}:settings`;
const settingsOf = async (token: string) => (await callTool(token, "get_company_settings", {})).result?.structuredContent;

// /mcp as a raw Response, so a refusal's HTTP status shows.
function rawList(token: string): Promise<Response> {
  return exports.default.fetch(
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

async function addMember(orgId: string, userId: string, role: "admin" | "member"): Promise<void> {
  await env.AUTH_DB.prepare(`INSERT INTO "member" ("id", "organizationId", "userId", "role", "createdAt") VALUES (?, ?, ?, ?, ?)`)
    .bind(crypto.randomUUID(), orgId, userId, role, new Date().toISOString())
    .run();
}

const markVerified = (email: string) => env.AUTH_DB.prepare(`UPDATE "user" SET "emailVerified" = 1 WHERE "email" = ?`).bind(email).run();
const invitationIdOf = (acceptUrl: string) => new URL(acceptUrl).searchParams.get("id")!;

beforeAll(async () => {
  alice = await connectNewUser("alice.company@example.test");
  dana = await connectNewUser("dana.company@example.test", MCP_URL, { registerCompany: false });
  await registerTenant(dana.orgId, "dedicated", "HYPERDRIVE_TENANT_ENTERPRISE");
  const daveSignup = await connectNewUser("dave.company@example.test");
  await addMember(alice.orgId, daveSignup.userId, "member");
  dave = { userId: daveSignup.userId, token: await tokenFor(daveSignup.userId, alice.orgId) };
});

describe("annotations", () => {
  it("mark what each company tool may do", async () => {
    const tools = (await rpc(alice.accessToken, "tools/list", {})).result?.tools ?? [];
    const hints = (name: string) => tools.find((t) => t.name === name)?.annotations;
    const readOnly = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };
    expect(hints("list_my_companies")).toEqual(readOnly);
    expect(hints("get_company_settings")).toEqual(readOnly);
    expect(hints("update_company_settings")).toEqual({ readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false });
    expect(hints("invite_member")).toEqual({ readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false });
    expect(hints("remove_member")).toEqual({ readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false });
  });
});

describe("list_my_companies", () => {
  it("lists only the caller's own companies and marks the current one", async () => {
    const reply = await callTool(alice.accessToken, "list_my_companies", {});
    expect(reply.result?.isError).toBeFalsy();
    const companies = reply.result?.structuredContent?.companies as { name: string; role: string; current: boolean }[];
    expect(companies).toHaveLength(1);
    expect(companies[0]).toMatchObject({ role: "admin", current: true });
    expect(JSON.stringify(reply)).not.toContain(alice.orgId);
  });

  it("tells a person in two companies to reconnect to switch, and shows which one this token speaks for", async () => {
    const reply = await callTool(dave.token, "list_my_companies", {});
    const companies = reply.result?.structuredContent?.companies as { role: string; current: boolean }[];
    expect(companies.map((c) => `${c.role}:${c.current}`).sort()).toEqual(["admin:false", "member:true"]);
    expect(textOf(reply)).toContain("disconnect Stockroom in this app and connect it again");
  });
});

describe("company settings", () => {
  it("starts with the defaults, read from Neon, then cached in KV under org:<orgId>:settings", async () => {
    await env.SETTINGS_CACHE.delete(settingsKey(alice.orgId));
    const first = await settingsOf(alice.accessToken);
    expect(first).toEqual({ settings: { currency: "USD", fiscalYearStartMonth: 1, salesThreshold: 1000, updatedAt: null }, source: "database" });
    expect(await env.SETTINGS_CACHE.get(settingsKey(alice.orgId), "json")).toEqual(first!.settings);
    expect((await settingsOf(alice.accessToken))!.source).toBe("cache");
  });

  it("lets an admin change some fields, keeps the rest, and clears the cache", async () => {
    await settingsOf(alice.accessToken); // fill the cache
    const reply = await callTool(alice.accessToken, "update_company_settings", { currency: "pkr", fiscal_year_start_month: 7 });
    expect(reply.result?.isError, textOf(reply)).toBeFalsy();
    expect(reply.result?.structuredContent).toMatchObject({
      settings: { currency: "PKR", fiscalYearStartMonth: 7, salesThreshold: 1000 },
      cacheCleared: true,
    });
    expect(await env.SETTINGS_CACHE.get(settingsKey(alice.orgId))).toBeNull();
    const after = await settingsOf(alice.accessToken);
    expect(after).toMatchObject({ settings: { currency: "PKR", fiscalYearStartMonth: 7, salesThreshold: 1000 }, source: "database" });

    await callTool(alice.accessToken, "update_company_settings", { sales_threshold: 25000.5 });
    expect((await settingsOf(alice.accessToken))!.settings).toMatchObject({ currency: "PKR", fiscalYearStartMonth: 7, salesThreshold: 25000.5 });
  });

  it("refuses an empty change or a bad value, and saves nothing", async () => {
    for (const args of [{}, { currency: "RUPEES" }, { fiscal_year_start_month: 13 }, { sales_threshold: -1 }]) {
      const reply = await callTool(alice.accessToken, "update_company_settings", args);
      expect(reply.result?.isError ?? reply.error !== undefined, JSON.stringify(args)).toBe(true);
    }
    expect((await settingsOf(alice.accessToken))!.settings).toMatchObject({ currency: "PKR", fiscalYearStartMonth: 7 });
  });

  it("lets a member read the settings but refuses a change with 403, changing nothing", async () => {
    expect((await settingsOf(dave.token))!.settings).toMatchObject({ currency: "PKR" });
    const reply = await callTool(dave.token, "update_company_settings", { currency: "EUR" });
    expect(reply.result?.isError).toBe(true);
    expect(textOf(reply)).toContain("Forbidden (403)");
    expect((await settingsOf(alice.accessToken))!.settings).toMatchObject({ currency: "PKR" });
  });

  it("follows a demotion on the very next call", async () => {
    const setRole = (role: string) =>
      env.AUTH_DB.prepare(`UPDATE "member" SET "role" = ? WHERE "userId" = ? AND "organizationId" = ?`).bind(role, dave.userId, alice.orgId).run();
    await setRole("admin");
    expect((await callTool(dave.token, "update_company_settings", { sales_threshold: 3000 })).result?.isError).toBeFalsy();
    await setRole("member");
    const refused = await callTool(dave.token, "update_company_settings", { sales_threshold: 4000 });
    expect(textOf(refused)).toContain("Forbidden (403)");
    expect((await settingsOf(alice.accessToken))!.settings).toMatchObject({ salesThreshold: 3000 });
  });

  it("keeps a dedicated company's settings in its own database, apart from a shared company's", async () => {
    const reply = await callTool(dana.accessToken, "update_company_settings", { currency: "AED" });
    expect(reply.result?.isError, textOf(reply)).toBeFalsy();
    expect((await settingsOf(dana.accessToken))!.settings).toMatchObject({ currency: "AED" });
    expect((await settingsOf(alice.accessToken))!.settings).toMatchObject({ currency: "PKR" });

    const rowsIn = (withDb: typeof withOwnerDb, org: string) =>
      withDb((db) =>
        inTenantTransaction(db, org, async () => (await db.query("SELECT currency FROM company_settings WHERE org_id = $1", [org])).rows),
      );
    expect(await rowsIn(withDedicatedOwnerDb, dana.orgId)).toEqual([{ currency: "AED" }]);
    expect(await rowsIn(withOwnerDb, dana.orgId)).toEqual([]);
    expect(await rowsIn(withOwnerDb, alice.orgId)).toEqual([{ currency: "PKR" }]);
    // Two companies, two keys: neither cache entry can answer for the other.
    expect(settingsKey(alice.orgId)).not.toBe(settingsKey(dana.orgId));
  });

  it("ignores a damaged cached copy and reads Neon instead", async () => {
    await env.SETTINGS_CACHE.put(settingsKey(alice.orgId), JSON.stringify({ currency: "XX" }));
    expect(await settingsOf(alice.accessToken)).toMatchObject({ settings: { currency: "PKR" }, source: "database" });
  });
});

describe("invitations", () => {
  let bob: { cookie: string; userId: string };
  let bobLink: string;

  beforeAll(async () => {
    bob = await signUp("bob.company@example.test");
  });

  it("are admin-only: a member gets 403 and nothing is created", async () => {
    const reply = await callTool(dave.token, "invite_member", { email: "someone@example.test" });
    expect(textOf(reply)).toContain("Forbidden (403)");
    const row = await env.AUTH_DB.prepare(`SELECT count(*) AS n FROM "invitation" WHERE "email" = 'someone@example.test'`).first<{ n: number }>();
    expect(Number(row?.n)).toBe(0);
  });

  it("creates one pending invitation for the caller's company and returns its link", async () => {
    const reply = await callTool(alice.accessToken, "invite_member", { email: "Bob.Company@example.test" });
    expect(reply.result?.isError, textOf(reply)).toBeFalsy();
    const invitation = reply.result?.structuredContent?.invitation as { email: string; role: string; acceptUrl: string; alreadyInvited: boolean };
    expect(invitation).toMatchObject({ email: "bob.company@example.test", role: "member", alreadyInvited: false });
    expect(invitation.acceptUrl).toMatch(/^http:\/\/localhost:8787\/accept-invitation\?id=/);
    bobLink = invitation.acceptUrl;
    const row = await env.AUTH_DB.prepare(`SELECT "organizationId", "status", "inviterId" FROM "invitation" WHERE "id" = ?`)
      .bind(invitationIdOf(bobLink))
      .first();
    expect(row).toEqual({ organizationId: alice.orgId, status: "pending", inviterId: alice.userId });
  });

  it("returns the same invitation when asked again", async () => {
    const again = await callTool(alice.accessToken, "invite_member", { email: "bob.company@example.test" });
    expect(again.result?.structuredContent?.invitation).toMatchObject({ acceptUrl: bobLink, alreadyInvited: true });
  });

  it("serves the accept page", async () => {
    const page = await exports.default.fetch(bobLink);
    expect(page.status).toBe(200);
    expect(await page.text()).toContain("Accept invitation");
  });

  it("can't be taken by someone signed in with another email", async () => {
    const carol = await signUp("carol.company@example.test");
    await markVerified("carol.company@example.test");
    const res = await postAs(carol.cookie, "/api/auth/organization/accept-invitation", { invitationId: invitationIdOf(bobLink) });
    expect(res.status).toBe(403);
    expect(((await res.json()) as { code: string }).code).toBe("YOU_ARE_NOT_THE_RECIPIENT_OF_THE_INVITATION");
  });

  it("can't be accepted while the invited email is unverified (the server sends no email)", async () => {
    const res = await postAs(bob.cookie, "/api/auth/organization/accept-invitation", { invitationId: invitationIdOf(bobLink) });
    expect(res.status).toBe(403);
    expect(((await res.json()) as { code: string }).code).toBe("EMAIL_VERIFICATION_REQUIRED_BEFORE_ACCEPTING_OR_REJECTING_INVITATION");
  });

  it("is accepted by the invited, verified email, which joins the company as the invited role", async () => {
    await markVerified("bob.company@example.test");
    const res = await postAs(bob.cookie, "/api/auth/organization/accept-invitation", { invitationId: invitationIdOf(bobLink) });
    expect(res.status, await res.clone().text()).toBe(200);
    const member = await env.AUTH_DB.prepare(`SELECT "role" FROM "member" WHERE "organizationId" = ? AND "userId" = ?`)
      .bind(alice.orgId, bob.userId)
      .first();
    expect(member).toEqual({ role: "member" });
    const again = await callTool(alice.accessToken, "invite_member", { email: "bob.company@example.test" });
    expect(textOf(again)).toContain("already a member");
  });

  it("can't be accepted once expired", async () => {
    const reply = await callTool(alice.accessToken, "invite_member", { email: "erin.company@example.test", role: "admin" });
    const id = invitationIdOf((reply.result?.structuredContent?.invitation as { acceptUrl: string }).acceptUrl);
    await env.AUTH_DB.prepare(`UPDATE "invitation" SET "expiresAt" = ? WHERE "id" = ?`).bind(new Date(Date.now() - 60_000).toISOString(), id).run();
    const erin = await signUp("erin.company@example.test");
    await markVerified("erin.company@example.test");
    const res = await postAs(erin.cookie, "/api/auth/organization/accept-invitation", { invitationId: id });
    expect(res.status).toBe(400);
    expect(((await res.json()) as { code: string }).code).toBe("INVITATION_NOT_FOUND");
  });

  describe("connecting after joining a second company", () => {
    it("stops at the company picker, and the token speaks for the company picked", async () => {
      // bob now belongs to his own company and alice's.
      const cookie = await signIn("bob.company@example.test");
      const connected = await connect(cookie, bob.userId, { pickCompany: alice.orgId });
      expect(connected.orgId).toBe(alice.orgId);
      const companies = (await callTool(connected.accessToken, "list_my_companies", {})).result?.structuredContent?.companies as {
        role: string;
        current: boolean;
      }[];
      expect(companies.find((c) => c.current)?.role).toBe("member");
    });

    it("can't pick a company the user doesn't belong to", async () => {
      const cookie = await signIn("bob.company@example.test");
      const res = await postAs(cookie, "/api/auth/organization/set-active", { organizationId: dana.orgId });
      expect(res.ok).toBe(false);
    });

    it("serves the picker page", async () => {
      const page = await exports.default.fetch("http://localhost:8787/select-company");
      expect(page.status).toBe(200);
      expect(await page.text()).toContain("Which company should this app work in?");
    });
  });

  describe("remove_member", () => {
    let bobToken: string;
    beforeAll(async () => {
      bobToken = await tokenFor(bob.userId, alice.orgId);
    });

    it("is admin-only: a member gets 403 and nobody is removed", async () => {
      const reply = await callTool(dave.token, "remove_member", { email: "bob.company@example.test" });
      expect(textOf(reply)).toContain("Forbidden (403)");
      expect((await rawList(bobToken)).status).toBe(200);
    });

    it("refuses to let an admin remove themselves", async () => {
      const reply = await callTool(alice.accessToken, "remove_member", { email: "alice.company@example.test" });
      expect(reply.result?.isError).toBe(true);
      expect(textOf(reply)).toContain("can't remove yourself");
    });

    it("removes a member, whose very next call is refused with 403 though their token is still valid", async () => {
      expect((await rawList(bobToken)).status).toBe(200);
      const reply = await callTool(alice.accessToken, "remove_member", { email: "bob.company@example.test" });
      expect(reply.result?.structuredContent).toEqual({ removed: true, email: "bob.company@example.test" });
      expect((await rawList(bobToken)).status).toBe(403);
    });

    it("changes nothing when asked again", async () => {
      const reply = await callTool(alice.accessToken, "remove_member", { email: "bob.company@example.test" });
      expect(reply.result?.isError).toBeFalsy();
      expect(reply.result?.structuredContent).toEqual({ removed: false, email: "bob.company@example.test" });
    });

    it("only ever removes from the caller's own company", async () => {
      // dave is a member of alice's company AND admin of his own. dana
      // (another company's admin) removing him changes neither.
      const reply = await callTool(dana.accessToken, "remove_member", { email: "dave.company@example.test" });
      expect(reply.result?.structuredContent).toEqual({ removed: false, email: "dave.company@example.test" });
      const rows = await env.AUTH_DB.prepare(`SELECT count(*) AS n FROM "member" WHERE "userId" = ?`).bind(dave.userId).first<{ n: number }>();
      expect(Number(rows?.n)).toBe(2);
    });
  });
});
