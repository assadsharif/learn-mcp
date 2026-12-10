// Gets a real access token for /mcp by walking the same OAuth flow Claude
// and ChatGPT use: sign up, register a client, authorize with PKCE, approve
// on the consent page, swap the code for a token. Nothing is faked, so a
// broken step in the real flow breaks the tests.
//
// The test client registers with Dynamic Client Registration (our fallback)
// because CIMD would need to fetch a public HTTPS metadata document.

import { exports } from "cloudflare:workers";
import { setTier } from "../scripts/tenant-registry.ts";
import { withOwnerDb } from "./owner-db";

export const ORIGIN = "http://localhost:8787";
export const MCP_URL = `${ORIGIN}/mcp`;
// An HTTPS callback, like Claude's (https://claude.ai/api/mcp/auth_callback).
// Web clients must use HTTPS redirects; the test never follows it, it only
// reads the authorization code out of it.
const REDIRECT_URI = "https://test-client.example/callback";

async function call(path: string, init: RequestInit & { cookie?: string } = {}): Promise<Response> {
  const headers = new Headers(init.headers);
  // Better Auth refuses cross-site POSTs; a browser on our own page sends this Origin.
  headers.set("origin", ORIGIN);
  if (init.cookie) headers.set("cookie", init.cookie);
  return exports.default.fetch(new Request(`${ORIGIN}${path}`, { ...init, headers, redirect: "manual" }));
}

// "name=value" pairs from every Set-Cookie header, ready for a Cookie header.
function cookiesFrom(response: Response): string {
  return response.headers
    .getSetCookie()
    .map((c) => c.split(";")[0])
    .join("; ");
}

async function fail(step: string, response: Response): Promise<never> {
  throw new Error(`${step} failed: HTTP ${response.status} ${await response.text()}`);
}

const b64url = (bytes: ArrayBuffer | Uint8Array) =>
  btoa(String.fromCharCode(...new Uint8Array(bytes)))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");

export type Connected = { accessToken: string; userId: string; orgId: string; cookie: string };

// Reads a JWT's claims WITHOUT checking it: fine in tests, never in the server.
export function claimsOf(token: string): Record<string, unknown> {
  const part = token.split(".")[1]!.replace(/-/g, "+").replace(/_/g, "/");
  return JSON.parse(atob(part)) as Record<string, unknown>;
}

// An access token for a user acting in a given company, signed by this
// server's own key with the same claims the OAuth flow puts in. Used to act
// as a second member of a company, which the sign-up flow can't produce
// because every sign-up gets its own personal company.
export async function tokenFor(userId: string, orgId: string): Promise<string> {
  const { getAuth } = await import("../src/auth");
  const { token } = await getAuth().api.signJWT({
    body: {
      payload: {
        sub: userId,
        org_id: orgId,
        aud: MCP_URL,
        iss: `${ORIGIN}/api/auth`,
        azp: "test-client",
        scope: "openid",
      },
    },
  });
  return token;
}

// Registers a company in the shared test database's tenants table
// (migration 006), as `npm run db:set-tier` does on Neon. Without a row, /mcp
// refuses the company (no silent default).
export async function registerTenant(orgId: string, tier: "shared" | "dedicated" = "shared", binding: string | null = null): Promise<void> {
  await withOwnerDb((db) => setTier(db, orgId, tier, binding));
}

// Signs up a new user (which also creates their personal company) and
// connects a client for them. Returns the access token for /mcp. Their
// company is registered as a shared-tier tenant unless `registerCompany` is
// false.
export async function connectNewUser(email: string, resource = MCP_URL, { registerCompany = true } = {}): Promise<Connected> {
  const password = "correct-horse-battery-staple";

  const signUp = await call("/api/auth/sign-up/email", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ name: email.split("@")[0], email, password }),
  });
  if (!signUp.ok) await fail("sign-up", signUp);
  const cookie = cookiesFrom(signUp);
  const userId = ((await signUp.json()) as { user: { id: string } }).user.id;

  const register = await call("/api/auth/oauth2/register", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      client_name: "Test MCP client",
      redirect_uris: [REDIRECT_URI],
      token_endpoint_auth_method: "none",
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
    }),
  });
  if (!register.ok) await fail("client registration", register);
  const clientId = ((await register.json()) as { client_id: string }).client_id;

  // PKCE: the client proves at the token step that it started this flow.
  const verifier = b64url(crypto.getRandomValues(new Uint8Array(32)));
  const challenge = b64url(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier)));

  const authorizeQuery = new URLSearchParams({
    response_type: "code",
    client_id: clientId,
    redirect_uri: REDIRECT_URI,
    scope: "openid offline_access",
    state: "test-state",
    code_challenge: challenge,
    code_challenge_method: "S256",
    resource,
  });
  const authorize = await call(`/api/auth/oauth2/authorize?${authorizeQuery}`, { cookie });
  const toConsent = authorize.headers.get("location");
  if (!toConsent?.includes("/consent")) await fail("authorize (expected a redirect to /consent)", authorize);
  const oauthQuery = new URL(toConsent!, ORIGIN).search.slice(1);

  const consent = await call("/api/auth/oauth2/consent", {
    method: "POST",
    cookie,
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ accept: true, oauth_query: oauthQuery }),
  });
  const backToClient =
    consent.headers.get("location") ?? (consent.ok ? ((await consent.json()) as { url?: string }).url : undefined);
  if (!backToClient) await fail("consent", consent);
  const code = new URL(backToClient!).searchParams.get("code");
  if (!code) throw new Error(`consent returned no code: ${backToClient}`);

  const tokenResponse = await call("/api/auth/oauth2/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "authorization_code",
      code,
      redirect_uri: REDIRECT_URI,
      client_id: clientId,
      code_verifier: verifier,
      resource,
    }),
  });
  if (!tokenResponse.ok) await fail("token exchange", tokenResponse);
  const { access_token } = (await tokenResponse.json()) as { access_token: string };
  const orgId = String(claimsOf(access_token).org_id);
  if (registerCompany) await registerTenant(orgId);
  return { accessToken: access_token, userId, orgId, cookie };
}
