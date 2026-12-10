// Who is calling, and for which company: the tenant context (see
// src/tenant-context.ts) is resolved ONCE per /mcp request, here and nowhere
// else.
//
//   userId     from the verified token's subject (sub)
//   orgId      from the verified token's org_id: the company chosen when the
//              user connected the app. Never from a tool argument.
//   role       looked up in D1's membership table on EVERY request, so
//              removing someone or demoting them takes effect on their very
//              next call, even though their token is still valid.
//   tier       which isolation tier the company is on, read from the
//              tenants table (migration 006) by the tenant router
//              (lookupRoute in src/db.ts). A company with no row there, or
//              whose database this Worker can't reach, is refused: never
//              sent to the shared database by default.
//   requestId  a fresh random ID for this request

import { env } from "cloudflare:workers";
import { requireMcpAuth } from "@better-auth/mcp";
import type { AuthInfo } from "@modelcontextprotocol/server";
import { z } from "zod";
import { MCP_RESOURCE, getAuth } from "./auth";
import { lookupRoute } from "./db";
import { errorCode, logEvent } from "./log";
import { ROLES, type TenantContext, TenantContextSchema } from "./tenant-context";

// The verified access token's claims we rely on. Better Auth has already
// checked the signature, issuer, audience (MCP_RESOURCE) and expiry.
const ClaimsSchema = z.object({
  sub: z.string().min(1),
  org_id: z.string().min(1),
  azp: z.string().min(1),
  scope: z.string().optional(),
  exp: z.number().optional(),
});

async function currentRole(userId: string, orgId: string): Promise<string | null> {
  const row = await env.AUTH_DB.prepare(`SELECT "role" FROM "member" WHERE "userId" = ? AND "organizationId" = ?`)
    .bind(userId, orgId)
    .first<{ role: string }>();
  return row?.role ?? null;
}


// A JSON-RPC error the client can show. 403, not 401: the token is fine,
// but this person may no longer act for this company, so signing in again
// with the same account wouldn't help.
function forbidden(message: string): Response {
  return Response.json({ jsonrpc: "2.0", id: null, error: { code: -32001, message } }, { status: 403 });
}

// The server can't serve this company right now (its database didn't
// answer, or isn't connected). 503: trying again later may work.
function unavailable(message: string): Response {
  return Response.json({ jsonrpc: "2.0", id: null, error: { code: -32002, message } }, { status: 503 });
}

// What the MCP handler runs once the request is known to be allowed.
export type IdentifiedHandler = (request: Request, authInfo: AuthInfo) => Promise<Response>;

// Wraps the MCP handler. Without a valid token: 401 with a WWW-Authenticate
// header pointing at /.well-known/oauth-protected-resource/mcp, which is how
// Claude and ChatGPT find out where to sign the user in.
export function protectMcp(next: IdentifiedHandler): (request: Request) => Promise<Response> {
  return (request) =>
    requireMcpAuth(
      getAuth(),
      async (req, rawClaims) => {
        const claims = ClaimsSchema.safeParse(rawClaims);
        if (!claims.success) {
          // A validly signed token without a company: not one we issued for /mcp.
          return forbidden("This access token isn't for a Stockroom company. Disconnect the app and connect it again.");
        }
        const { sub: userId, org_id: orgId } = claims.data;
        const role = await currentRole(userId, orgId);
        const parsedRole = z.enum(ROLES).safeParse(role);
        if (!parsedRole.success) {
          return forbidden(
            "You are no longer a member of the company this app was connected for. Ask your company's admin, or disconnect the app and connect it again.",
          );
        }
        let lookup;
        try {
          lookup = await lookupRoute(orgId);
        } catch (err) {
          logEvent({ event: "tenant_lookup", orgId, outcome: "error", code: errorCode(err) });
          return unavailable("Stockroom's database didn't answer. Nothing was changed. Wait a moment and try again.");
        }
        if (!lookup.ok) {
          logEvent({ event: "tenant_lookup", orgId, outcome: lookup.reason });
          return lookup.reason === "not_registered"
            ? forbidden("This company isn't set up on Stockroom yet. Ask Stockroom support to set it up, then try again.")
            : unavailable("This company's database isn't connected to this server. Nothing was changed. Ask Stockroom support.");
        }
        const parsedTenant = TenantContextSchema.safeParse({
          orgId,
          userId,
          role: parsedRole.data,
          tier: lookup.route.tier,
          requestId: crypto.randomUUID(),
        });
        if (!parsedTenant.success) {
          // IDs we didn't issue (e.g. with a ':' that could spoof a key name).
          return forbidden("This access token isn't for a Stockroom company. Disconnect the app and connect it again.");
        }
        const tenant: TenantContext = parsedTenant.data;
        const token = req.headers.get("authorization")?.replace(/^Bearer\s+/i, "") ?? "";
        return next(req, {
          token,
          clientId: claims.data.azp,
          scopes: claims.data.scope?.split(" ").filter(Boolean) ?? [],
          ...(claims.data.exp ? { expiresAt: claims.data.exp } : {}),
          resource: new URL(MCP_RESOURCE),
          // The SDK hands authInfo to every tool, resource and prompt
          // handler; the tenant rides in `extra`, read with tenantOf(ctx).
          // The route rides beside it, read only by forTenant (src/db.ts).
          extra: { tenant, route: lookup.route },
        });
      },
      { resource: MCP_RESOURCE },
    )(request);
}
