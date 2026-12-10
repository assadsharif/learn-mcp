// Better Auth: the sign-in system AND the OAuth server that Claude and
// ChatGPT talk to when someone adds this connector.
//
// Created once per copy of the Worker (see getAuth below). That's safe: it
// holds configuration and a database binding, never data from one request. Every user, session,
// client and token lives in D1 (env.AUTH_DB), which every copy of the Worker
// shares.

import { env } from "cloudflare:workers";
import { betterAuth } from "better-auth";
import { jwt, organization } from "better-auth/plugins";
import { mcp } from "@better-auth/mcp";
import { cimd } from "@better-auth/cimd";
import { fetchClientMetadataResource } from "./cimd-fetch";
import { hashPassword, verifyPassword } from "./password";

// The URL this server is reached at, e.g. http://localhost:8787 locally or
// https://learn-mcp-step-07.<you>.workers.dev when deployed.
const ORIGIN = env.BETTER_AUTH_URL.replace(/\/$/, "");

// The MCP endpoint's canonical URL. Every access token is issued FOR this
// URL (its audience), and /mcp refuses tokens issued for anything else.
export const MCP_RESOURCE = `${ORIGIN}/mcp`;

// The company a user acts for. Better Auth's organization plugin offers
// owner, admin and member; this server uses only admin and member.
// Defined in the tenant module, which has no Workers-only imports.
export { ROLES, type Role } from "./tenant-context";

// The user's first company, or null. Used to pick the company a new session
// (and so a new connection) acts for. Read straight from D1 because it runs
// inside Better Auth's own hooks.
async function firstCompanyOf(userId: string): Promise<string | null> {
  const row = await env.AUTH_DB.prepare(
    `SELECT "organizationId" FROM "member" WHERE "userId" = ? ORDER BY "createdAt" LIMIT 1`,
  )
    .bind(userId)
    .first<{ organizationId: string }>();
  return row?.organizationId ?? null;
}

// Creates the user's personal company, with them as its admin, and returns
// its ID. The slug is unique per user, so if two first sign-ins race, the
// second insert fails and we use the company the first one made.
async function createPersonalCompany(userId: string): Promise<string | null> {
  const user = await env.AUTH_DB.prepare(`SELECT "name", "email" FROM "user" WHERE "id" = ?`)
    .bind(userId)
    .first<{ name: string; email: string }>();
  if (!user) return null;
  try {
    const org = await getAuth().api.createOrganization({
      body: {
        name: `${user.name || user.email}'s company`,
        slug: `personal-${userId.toLowerCase()}`,
        userId,
      },
    });
    return org?.id ?? (await firstCompanyOf(userId));
  } catch (err) {
    const existing = await firstCompanyOf(userId);
    if (existing) return existing;
    throw err;
  }
}

async function isMember(userId: string, orgId: string): Promise<boolean> {
  const row = await env.AUTH_DB.prepare(`SELECT 1 AS ok FROM "member" WHERE "userId" = ? AND "organizationId" = ?`)
    .bind(userId, orgId)
    .first();
  return row !== null;
}

// Built on the first request, then reused by every later request this copy of
// the Worker serves. Not built while the module loads: Better Auth writes
// to D1 when it starts, and Workers forbid database calls at load time
// (it would log "Disallowed operation called within global scope").
let instance: ReturnType<typeof createAuth> | undefined;
export function getAuth() {
  instance ??= createAuth();
  return instance;
}

const createAuth = () => betterAuth({
  // The public origin. Better Auth's own routes live under basePath, so its
  // OAuth issuer is `${ORIGIN}/api/auth`.
  baseURL: ORIGIN,
  basePath: "/api/auth",
  // Signs session cookies and OAuth state. A long random secret, kept in
  // .dev.vars locally and in a Wrangler secret when deployed, never in git.
  secret: env.BETTER_AUTH_SECRET,
  // D1 directly: Better Auth has a built-in D1 dialect.
  database: env.AUTH_DB,

  // Your sign-in method. No email service yet, so no verification email;
  // sign-up is open to anyone with the URL, and each new user only ever sees
  // their own empty company.
  emailAndPassword: {
    enabled: true,
    minPasswordLength: 10,
    password: { hash: hashPassword, verify: verifyPassword },
  },

  databaseHooks: {
    session: {
      create: {
        // A new session acts for the user's first company. The OAuth flow
        // below copies it into the token as the connection's company.
        //
        // On a user's first sign-in (sign-up signs them in) they have no
        // company yet, so we create a personal one with them as its admin.
        // This is done here, not in a "user created" hook, because Better
        // Auth creates the sign-up session BEFORE that hook runs, which would
        // leave the first session with no company.
        before: async (session) => {
          const orgId = (await firstCompanyOf(session.userId)) ?? (await createPersonalCompany(session.userId));
          return { data: { ...session, activeOrganizationId: orgId } };
        },
      },
    },
  },

  plugins: [
    // Companies (tenants) and roles. The creator of a company is its admin.
    organization({ creatorRole: "admin" }),

    // Signs access tokens as JWTs and publishes the public keys (JWKS), so
    // /mcp can check a token's signature, issuer, audience and expiry.
    jwt(),

    // The OAuth 2.1 server for MCP clients. It serves the discovery metadata
    // (/.well-known/oauth-authorization-server and
    // /.well-known/oauth-protected-resource) and issues tokens bound to
    // MCP_RESOURCE.
    mcp({
      resource: MCP_RESOURCE,
      // Where a person is sent to sign in, and to approve the connection.
      loginPage: "/sign-in",
      consentPage: "/consent",
      // Dynamic Client Registration: the older way, kept only as the fallback
      // the spec still allows, for a client that doesn't do CIMD. Open
      // registration is safe-ish because a registered client still can't do
      // anything until a signed-in person approves it on the consent page.
      allowDynamicClientRegistration: true,
      allowUnauthenticatedClientRegistration: true,
      // After sign-in, choose the company the connection acts for.
      postLogin: {
        page: "/no-company",
        // Only redirect when there's no company to pick; with a personal
        // company created at sign-up, this should never happen.
        shouldRedirect: ({ session }) => !session.activeOrganizationId,
        // The company becomes the grant's reference ID (and the token's
        // org_id claim below). We fail rather than issue a token with none.
        consentReferenceId: ({ session }) => {
          const orgId = session.activeOrganizationId;
          if (typeof orgId !== "string" || !orgId) throw new Error("No company selected for this connection.");
          return orgId;
        },
      },
      // The company goes into the token, so /mcp knows which company the
      // connection was made for. Membership is re-checked whenever a token is
      // issued or refreshed; the ROLE is not put in the token on purpose,
      // because /mcp looks it up fresh on every request.
      customAccessTokenClaims: async ({ user, referenceId }) => {
        if (!user || !referenceId) return {};
        if (!(await isMember(user.id, referenceId))) {
          throw new Error("This user is no longer a member of the company this connection was made for.");
        }
        return { org_id: referenceId };
      },
    }),

    // Client ID Metadata Documents: the client's ID is a URL to its own
    // description, fetched by us. Preferred by the 2026-07-28 spec, and
    // what ChatGPT and Claude use.
    cimd({
      fetchClientMetadataResource,
      metadataProfile: "mcp-2026-07-28",
    }),
  ],
});

export type Auth = ReturnType<typeof getAuth>;
