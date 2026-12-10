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
//   tier       which isolation tier the company is on (tierOf below)
//   requestId  a fresh random ID for this request

import { env } from "cloudflare:workers";
import { requireMcpAuth } from "@better-auth/mcp";
import type { AuthInfo } from "@modelcontextprotocol/server";
import { z } from "zod";
import { MCP_RESOURCE, getAuth } from "./auth";
import { ROLES, type TenantContext, TenantContextSchema, type Tier } from "./tenant-context";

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

// The company's isolation tier. Every company is on the shared tier until
// instruction 4 adds the tenants table and the tenant router; this function
// is where that lookup will go, so nothing else changes when it does.
async function tierOf(_orgId: string): Promise<Tier> {
  return "shared";
}

// A JSON-RPC error the client can show. 403, not 401: the token is fine,
// but this person may no longer act for this company, so signing in again
// with the same account wouldn't help.
function forbidden(message: string): Response {
  return Response.json({ jsonrpc: "2.0", id: null, error: { code: -32001, message } }, { status: 403 });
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
        const parsedTenant = TenantContextSchema.safeParse({
          orgId,
          userId,
          role: parsedRole.data,
          tier: await tierOf(orgId),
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
          extra: { tenant },
        });
      },
      { resource: MCP_RESOURCE },
    )(request);
}
