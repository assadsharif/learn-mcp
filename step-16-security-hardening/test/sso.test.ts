// Per-company single sign-on (step 07, instruction 6), with a fake identity
// provider (test/fake-idp.ts) that signs real ID tokens.
//
// The people:
//   alice   admin of Acme (her company), who links Acme's IdP
//   mo      a MEMBER of Acme: may not link an IdP
//   zed     admin of another company: may not link an IdP to Acme
//   sam     Acme staff, signs in ONLY through the IdP (no password account)
//   pat     Acme staff who also belongs to another company
//   olga    has a password account here with the same email as her IdP one
import { env } from "cloudflare:workers";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { IDP_CLIENT_ID, IDP_CLIENT_SECRET, IDP_ORIGIN, startFakeIdp, type FakeIdp } from "./fake-idp";
import { callTool } from "./mcp";
import { MCP_URL, ORIGIN, call, claimsOf, connect, connectNewUser, cookiesFrom, postAs, registerTenant, signUp, type Connected } from "./oauth";

const DOMAIN = "acme-sso.example";
const PROVIDER = "acme-idp";

let idp: FakeIdp;
let alice: Connected;

async function addMember(orgId: string, userId: string, role: "admin" | "member"): Promise<void> {
  await env.AUTH_DB.prepare(`INSERT INTO "member" ("id", "organizationId", "userId", "role", "createdAt") VALUES (?, ?, ?, ?, ?)`)
    .bind(crypto.randomUUID(), orgId, userId, role, new Date().toISOString())
    .run();
}

const userIdOf = async (email: string) =>
  (await env.AUTH_DB.prepare(`SELECT "id" FROM "user" WHERE "email" = ?`).bind(email).first<{ id: string }>())?.id;

const membershipsOf = async (userId: string) =>
  (
    await env.AUTH_DB.prepare(`SELECT "organizationId", "role" FROM "member" WHERE "userId" = ? ORDER BY "createdAt"`)
      .bind(userId)
      .all<{ organizationId: string; role: string }>()
  ).results;

function register(cookie: string, overrides: Record<string, unknown> = {}): Promise<Response> {
  return postAs(cookie, "/api/auth/sso/register", {
    providerId: PROVIDER,
    issuer: IDP_ORIGIN,
    domain: DOMAIN,
    organizationId: alice.orgId,
    oidcConfig: { clientId: IDP_CLIENT_ID, clientSecret: IDP_CLIENT_SECRET },
    ...overrides,
  });
}

// One SSO sign-in, as a browser makes it: ask to sign in with a work email,
// "log in" at the IdP (the fake skips its login page), come back to our
// callback with the code. `oauthQuery` is the signed query of a connection
// in progress (from /sign-in?...), when there is one.
async function ssoSignIn(person: { sub: string; email: string; name: string }, oauthQuery?: string) {
  const start = await postAs("", "/api/auth/sign-in/sso", {
    email: person.email,
    callbackURL: "/sso-result",
    errorCallbackURL: "/sso-result",
    ...(oauthQuery ? { oauth_query: oauthQuery } : {}),
  });
  if (!start.ok) throw new Error(`sign-in/sso failed: ${start.status} ${await start.text()}`);
  const toIdp = new URL(((await start.json()) as { url: string }).url);
  expect(toIdp.origin).toBe(IDP_ORIGIN);
  const state = toIdp.searchParams.get("state")!;
  const code = idp.willLogIn(person);
  // The IdP sends the browser back here: a top-level navigation, as a
  // browser marks it, so a connection in progress carries on with a redirect.
  const back = await call(`/api/auth/sso/callback/${PROVIDER}?${new URLSearchParams({ code, state })}`, {
    cookie: cookiesFrom(start),
    headers: { "sec-fetch-mode": "navigate", accept: "text/html" },
  });
  return { response: back, location: back.headers.get("location") ?? "", cookie: cookiesFrom(back) };
}

beforeAll(async () => {
  idp = await startFakeIdp();
  alice = await connectNewUser("alice.sso@example.test");
});

afterAll(() => idp.stop());

describe("linking a company's identity provider", () => {
  it("refuses a member: only an admin can link one", async () => {
    const mo = await signUp("mo.sso@example.test");
    await addMember(alice.orgId, mo.userId, "member");
    const response = await register(mo.cookie);
    expect(response.status).toBe(403);
  });

  it("refuses an admin of ANOTHER company", async () => {
    const zed = await signUp("zed.sso@example.test");
    const response = await register(zed.cookie);
    expect(response.status).toBe(400);
    expect(await response.text()).toMatch(/not a member/i);
  });

  it("refuses a provider with no company", async () => {
    const response = await register(alice.cookie, { organizationId: undefined });
    expect(response.status).toBe(400);
    expect(await response.text()).toMatch(/company/i);
  });

  it("refuses an IdP whose origin isn't on the vetted list", async () => {
    const response = await register(alice.cookie, { providerId: "rogue-idp", issuer: "https://idp.rogue.example" });
    expect(response.status).toBe(400);
    expect(await response.text()).toMatch(/trusted/i);
  });

  it("refuses SAML: this server supports OIDC only", async () => {
    const response = await register(alice.cookie, { providerId: "saml-idp", samlConfig: { entryPoint: `${IDP_ORIGIN}/saml` } });
    expect(response.status).toBe(400);
    expect(await response.text()).toMatch(/OIDC/);
  });

  it("lets Acme's admin link it, and gives the callback URL for the IdP", async () => {
    const response = await register(alice.cookie);
    expect(response.status).toBe(200);
    const body = (await response.json()) as { redirectURI: string };
    expect(body.redirectURI).toBe(`${ORIGIN}/api/auth/sso/callback/${PROVIDER}`);
    const row = await env.AUTH_DB.prepare(`SELECT "organizationId" FROM "ssoProvider" WHERE "providerId" = ?`).bind(PROVIDER).first();
    expect(row).toEqual({ organizationId: alice.orgId });
  });
});

describe("signing in through the IdP", () => {
  const sam = { sub: "idp-user-sam", email: `sam@${DOMAIN}`, name: "Sam" };

  it("puts a new person in the IdP's company as a MEMBER, with no personal company", async () => {
    const { location, cookie } = await ssoSignIn(sam);
    expect(location).toBe("/sso-result");
    expect(cookie).toMatch(/session_token/);
    const samId = await userIdOf(sam.email);
    expect(await membershipsOf(samId!)).toEqual([{ organizationId: alice.orgId, role: "member" }]);
  });

  it("doesn't add a second membership on the next sign-in", async () => {
    await ssoSignIn(sam);
    expect(await membershipsOf((await userIdOf(sam.email))!)).toHaveLength(1);
  });

  // Better Auth's own origin check (not ours) refuses these over HTTP; this
  // proves it still does with the SSO plugin on.
  it("refuses a sign-in that would return to another site", async () => {
    for (const field of ["callbackURL", "errorCallbackURL", "newUserCallbackURL"]) {
      const body = { email: sam.email, callbackURL: "/sso-result", [field]: "https://evil.example/steal" };
      const response = await postAs("", "/api/auth/sign-in/sso", body);
      expect(response.status, field).toBeGreaterThanOrEqual(400);
      expect(await response.text()).not.toContain(IDP_ORIGIN);
    }
  });

  it("never takes over an existing password account with the same email", async () => {
    const olgaEmail = `olga@${DOMAIN}`;
    const olga = await signUp(olgaEmail);
    const { location } = await ssoSignIn({ sub: "idp-user-olga", email: olgaEmail, name: "Olga" });
    expect(location).toMatch(/^\/sso-result\?error=account(\+|%20|_)not(\+|%20|_)linked$/);
    // Still only her own personal company: nothing was linked or joined.
    const memberships = await membershipsOf(olga.userId);
    expect(memberships.map((m) => m.organizationId)).not.toContain(alice.orgId);
  });
});

describe("connecting an app through SSO", () => {
  const sam = { sub: "idp-user-sam", email: `sam@${DOMAIN}`, name: "Sam" };

  // Starts a connection with no session, as Claude does: /authorize sends
  // the person to /sign-in with a signed query, which the SSO sign-in carries.
  async function signInQuery(): Promise<{ clientId: string; query: string }> {
    const register = await call("/api/auth/oauth2/register", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        client_name: "Test MCP client",
        redirect_uris: ["https://test-client.example/callback"],
        token_endpoint_auth_method: "none",
        grant_types: ["authorization_code", "refresh_token"],
        response_types: ["code"],
      }),
    });
    const clientId = ((await register.json()) as { client_id: string }).client_id;
    const authorize = await call(
      `/api/auth/oauth2/authorize?${new URLSearchParams({
        response_type: "code",
        client_id: clientId,
        redirect_uri: "https://test-client.example/callback",
        scope: "openid offline_access",
        state: "s",
        code_challenge: "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM",
        code_challenge_method: "S256",
        resource: MCP_URL,
      })}`,
    );
    const location = authorize.headers.get("location") ?? "";
    expect(location).toMatch(/\/sign-in\?/);
    return { clientId, query: new URL(location, ORIGIN).search.slice(1) };
  }

  it("goes from the IdP straight on to consent, for the IdP's company", async () => {
    await registerTenant(alice.orgId).catch(() => undefined);
    const { query } = await signInQuery();
    const { location } = await ssoSignIn(sam, query);
    expect(location).toMatch(/\/consent\?/);
  });

  it("gives a token that speaks for the IdP's company, and a removed member loses access on the next call", async () => {
    const start = await ssoSignIn(sam);
    const samId = (await userIdOf(sam.email))!;
    const connected = await connect(start.cookie, samId);
    expect(claimsOf(connected.accessToken).org_id).toBe(alice.orgId);
    const before = await callTool(connected.accessToken, "list_my_companies", {});
    expect(before.result?.isError).not.toBe(true);

    // Acme's admin removes Sam.
    const removed = await callTool(alice.accessToken, "remove_member", { email: sam.email });
    expect(removed.result?.isError).not.toBe(true);
    const after = await call("/mcp", {
      method: "POST",
      headers: {
        authorization: `Bearer ${connected.accessToken}`,
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        "mcp-protocol-version": "2026-07-28",
        "mcp-method": "tools/list",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }),
    });
    expect(after.status).toBe(403);
  });

  // The IdP is the source of truth for who works at Acme: removing someone
  // here doesn't stop the IdP vouching for them. TENANCY.md says so.
  it("lets a removed SSO member back in on their next IdP sign-in (remove them in the IdP)", async () => {
    await ssoSignIn(sam);
    expect(await membershipsOf((await userIdOf(sam.email))!)).toEqual([{ organizationId: alice.orgId, role: "member" }]);
  });

  it("asks someone in two companies which one, even after an SSO sign-in", async () => {
    const pat = { sub: "idp-user-pat", email: `pat@${DOMAIN}`, name: "Pat" };
    await ssoSignIn(pat);
    const patId = (await userIdOf(pat.email))!;
    const other = await connectNewUser("other.sso@example.test");
    await addMember(other.orgId, patId, "member");

    const { cookie } = await ssoSignIn(pat);
    // The SSO company is where the session starts, but with two companies
    // the picker still asks; here Pat picks the OTHER company.
    const connected = await connect(cookie, patId, { pickCompany: other.orgId });
    expect(claimsOf(connected.accessToken).org_id).toBe(other.orgId);
  });
});

describe("the SSO pages", () => {
  it.each(["/sso-setup", "/sso-result", "/sign-in"])("serves %s, and it can't be framed", async (path) => {
    const response = await call(path);
    expect(response.status).toBe(200);
    expect(response.headers.get("x-frame-options")).toBe("DENY");
    const html = await response.text();
    if (path === "/sign-in") expect(html).toContain("/api/auth/sign-in/sso");
    if (path === "/sso-setup") expect(html).toContain("/api/auth/sso/register");
  });
});
