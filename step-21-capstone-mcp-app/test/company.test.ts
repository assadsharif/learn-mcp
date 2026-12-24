// The company tools: list_my_companies, the settings cached in KV, inviting and
// removing people, the invitation page's checks, and the company picker.
//
//   alice  manager of her company       dana   manager of another company
//   dave   staff in alice's company     bob    invited, accepts once verified
//   carol  signed in with another email erin   her invitation has expired
import { env } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import { callApproved, callTool, listTools, ok, textOf } from "./mcp";
import { type Connected, connect, connectNewUser, postAs, signIn, signUp, tokenFor } from "./oauth";
import { rowsOf } from "./owner-db";
import { type Person, addPerson, setRole } from "./tenancy/companies";
import { worker } from "./worker";

let alice: Connected;
let dana: Connected;
let dave: Person;

const settingsKey = (orgId: string) => `org:${orgId}:settings`;
const settingsOf = async (token: string) => (await callTool(token, "get_company_settings", {})).result?.structuredContent;

const markVerified = (email: string) => env.AUTH_DB.prepare(`UPDATE "user" SET "emailVerified" = 1 WHERE "email" = ?`).bind(email).run();
const invitationIdOf = (acceptUrl: string) => new URL(acceptUrl).searchParams.get("id")!;

beforeAll(async () => {
  alice = await connectNewUser("alice.company@example.test");
  dana = await connectNewUser("dana.company@example.test");
  dave = await addPerson(alice.orgId, "dave.company@example.test", "staff");
});

describe("list_my_companies", () => {
  it("lists only the caller's own companies and marks the current one", async () => {
    const reply = await callTool(alice.accessToken, "list_my_companies", {});
    expect(reply.result?.isError).toBeFalsy();
    const companies = reply.result?.structuredContent?.companies as { name: string; role: string; current: boolean }[];
    expect(companies).toHaveLength(1);
    expect(companies[0]).toMatchObject({ role: "manager", current: true });
    expect(JSON.stringify(reply)).not.toContain(alice.orgId);
  });

  it("tells a person in two companies to reconnect to switch, and shows which one this token speaks for", async () => {
    const reply = await callTool(dave.accessToken, "list_my_companies", {});
    const companies = reply.result?.structuredContent?.companies as { role: string; current: boolean }[];
    expect(companies.map((c) => `${c.role}:${c.current}`).sort()).toEqual(["manager:false", "staff:true"]);
    expect(textOf(reply)).toContain("disconnect Stockroom Inventory in this app and connect it again");
  });
});

describe("company settings", () => {
  const DEFAULTS = { currency: "PKR", reminderDays: 3 };

  it("start with the defaults, read from Neon, then cached in KV under the company's own key", async () => {
    await env.SETTINGS_CACHE.delete(settingsKey(alice.orgId));
    expect(await settingsOf(alice.accessToken)).toEqual({ settings: { ...DEFAULTS, updatedAt: null }, source: "database" });
    expect(await env.SETTINGS_CACHE.get(settingsKey(alice.orgId), "json")).toMatchObject(DEFAULTS);
    expect((await settingsOf(alice.accessToken))!.source).toBe("cache");
  });

  it("change one at a time, keep the rest, and clear the cache", async () => {
    await settingsOf(alice.accessToken); // fill the cache
    expect(await ok(callApproved(alice, "update_company_settings", { currency: "usd" }))).toMatchObject({ settings: { currency: "USD", reminderDays: 3 }, cacheCleared: true });
    expect(await settingsOf(alice.accessToken)).toMatchObject({ settings: { currency: "USD", reminderDays: 3 }, source: "database" });
    await ok(callApproved(alice, "update_company_settings", { reminder_days: 5 }));
    expect((await settingsOf(dave.accessToken))!.settings).toMatchObject({ currency: "USD", reminderDays: 5 });
  });

  it("belong to one company", async () => {
    expect((await settingsOf(dana.accessToken))!.settings).toMatchObject(DEFAULTS);
    expect(await rowsOf(dana.orgId, "SELECT 1 FROM company_settings WHERE org_id = $1")).toEqual([]);
  });

  it("refuse an empty change or a bad value, and save nothing", async () => {
    for (const args of [{}, { currency: "RUPEES" }, { reminder_days: 0 }, { reminder_days: 31 }]) {
      const reply = await callTool(alice.accessToken, "update_company_settings", args);
      expect(reply.result?.isError ?? reply.error !== undefined, JSON.stringify(args)).toBe(true);
    }
    expect((await settingsOf(alice.accessToken))!.settings).toMatchObject({ currency: "USD", reminderDays: 5 });
  });

  it("ignore a damaged cached copy and read Neon instead", async () => {
    await env.SETTINGS_CACHE.put(settingsKey(alice.orgId), JSON.stringify({ currency: "XX" }));
    expect(await settingsOf(alice.accessToken)).toMatchObject({ settings: { currency: "USD" }, source: "database" });
  });
});

describe("invitations", () => {
  let bob: { cookie: string; userId: string };
  let bobLink: string;

  beforeAll(async () => {
    bob = await signUp("bob.company@example.test");
  });

  it("are for managers only: staff get 403 and nothing is created", async () => {
    const reply = await callTool(dave.accessToken, "invite_member", { email: "someone@example.test" });
    expect(textOf(reply)).toContain("Forbidden (403)");
    const row = await env.AUTH_DB.prepare(`SELECT count(*) AS n FROM "invitation" WHERE "email" = 'someone@example.test'`).first<{ n: number }>();
    expect(Number(row?.n)).toBe(0);
  });

  it("creates one pending invitation for the caller's company and returns its link", async () => {
    const reply = await callTool(alice.accessToken, "invite_member", { email: "Bob.Company@example.test" });
    expect(reply.result?.isError, textOf(reply)).toBeFalsy();
    const invitation = reply.result?.structuredContent?.invitation as { email: string; role: string; acceptUrl: string; alreadyInvited: boolean };
    expect(invitation).toMatchObject({ email: "bob.company@example.test", role: "staff", alreadyInvited: false });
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
    const page = await worker.fetch(bobLink);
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
    expect(member).toEqual({ role: "staff" });
    const again = await callTool(alice.accessToken, "invite_member", { email: "bob.company@example.test" });
    expect(textOf(again)).toContain("already a member");
  });

  it("can't be accepted once expired", async () => {
    const reply = await callTool(alice.accessToken, "invite_member", { email: "erin.company@example.test", role: "manager" });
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
      expect(companies.find((c) => c.current)?.role).toBe("staff");
    });

    it("can't pick a company the user doesn't belong to", async () => {
      const cookie = await signIn("bob.company@example.test");
      const res = await postAs(cookie, "/api/auth/organization/set-active", { organizationId: dana.orgId });
      expect(res.ok).toBe(false);
    });

    it("serves the picker page", async () => {
      const page = await worker.fetch("http://localhost:8787/select-company");
      expect(page.status).toBe(200);
      expect(await page.text()).toContain("Which company should this app work in?");
    });
  });

  describe("remove_member", () => {
    let bobToken: string;
    beforeAll(async () => {
      bobToken = await tokenFor(bob.userId, alice.orgId);
    });

    it("is for managers only: staff get 403 and nobody is removed", async () => {
      const reply = await callApproved(dave, "remove_member", { email: "bob.company@example.test" });
      expect(textOf(reply)).toContain("Forbidden (403)");
      expect((await listTools(bobToken)).status).toBe(200);
    });

    it("refuses to let an admin remove themselves", async () => {
      const reply = await callApproved(alice, "remove_member", { email: "alice.company@example.test" });
      expect(reply.result?.isError).toBe(true);
      expect(textOf(reply)).toContain("can't remove yourself");
    });

    it("removes a member, whose very next call is refused with 403 though their token is still valid", async () => {
      expect((await listTools(bobToken)).status).toBe(200);
      const reply = await callApproved(alice, "remove_member", { email: "bob.company@example.test" });
      expect(reply.result?.structuredContent).toEqual({ removed: true, email: "bob.company@example.test" });
      expect((await listTools(bobToken)).status).toBe(403);
    });

    it("changes nothing when asked again", async () => {
      const reply = await callApproved(alice, "remove_member", { email: "bob.company@example.test" });
      expect(reply.result?.isError).toBeFalsy();
      expect(reply.result?.structuredContent).toEqual({ removed: false, email: "bob.company@example.test" });
    });

    it("only ever removes from the caller's own company", async () => {
      // dave is a member of alice's company AND admin of his own. dana
      // (another company's admin) removing him changes neither.
      const reply = await callApproved(dana, "remove_member", { email: "dave.company@example.test" });
      expect(reply.result?.structuredContent).toEqual({ removed: false, email: "dave.company@example.test" });
      const rows = await env.AUTH_DB.prepare(`SELECT count(*) AS n FROM "member" WHERE "userId" = ?`).bind(dave.userId).first<{ n: number }>();
      expect(Number(rows?.n)).toBe(2);
    });
  });
});
