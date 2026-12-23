// The tenant module: WHO is calling, for WHICH company, with what rights,
// on which tier. Resolved ONCE per /mcp request by protectMcp
// (src/identity.ts) and read by every tool, resource and prompt handler with
// tenantOf(ctx). Nothing here takes a company or user from tool input.
//
//   orgId      the company, from the verified token's org_id claim: chosen
//              when the user connected, fixed for the token's whole life
//   userId     the person, from the token's subject (sub)
//   role       read from D1's member table on EVERY request, so a removal
//              or a demotion takes effect on the very next call
//   tier       "shared" (shared tables + RLS) or "dedicated" (the company's
//              own Neon database). Tools never branch on it: only the
//              tenant router (instruction 4) does
//   requestId  a fresh random ID per request, so a log line, a queue
//              message or a Workflow run can be traced back to the call
//              that started it
//
// Membership decides WHICH company's data a call may touch; the role decides
// WHAT the call may do there.
//
// No Workers-only imports here, so Node scripts and Node tests can use the
// helpers too (later steps' queue and Workflow handlers build names with them).
import type { AuthInfo } from "@modelcontextprotocol/server";
import { z } from "zod";

// Better Auth's organization plugin offers owner, admin and member; this
// server uses only admin and member. (src/auth.ts re-exports these.)
export const ROLES = ["admin", "member"] as const;
export type Role = (typeof ROLES)[number];

export const TIERS = ["shared", "dedicated"] as const;
export type Tier = (typeof TIERS)[number];

// IDs end up inside names like org:<orgId>:settings, so a ":" in one would let
// two different companies or parts build the same name. Better Auth's IDs
// never contain one; we refuse rather than assume.
const NamePart = z.string().min(1).max(200).regex(/^[^:\s]+$/, "must not contain ':' or spaces");

export const TenantContextSchema = z.object({
  orgId: NamePart,
  userId: NamePart,
  role: z.enum(ROLES),
  tier: z.enum(TIERS),
  requestId: z.uuid(),
});
export type TenantContext = z.infer<typeof TenantContextSchema>;

// What a handler's context looks like to us: the SDK passes the request's
// authInfo, and protectMcp put the tenant in its `extra`.
export type HandlerContext = { http?: { authInfo?: AuthInfo } };

// The tenant for this request, from a tool, resource or prompt handler's
// context. Throws if it's missing, which would mean /mcp was reached without
// protectMcp: a bug, never something to work around with a default.
export function tenantOf(ctx: HandlerContext): TenantContext {
  const parsed = TenantContextSchema.safeParse(ctx.http?.authInfo?.extra?.tenant);
  if (!parsed.success) throw new Error("No verified tenant on this request.");
  return parsed.data;
}

// A Workers KV key that starts with the company: org:<orgId>:<part>:<part>...
// Build EVERY KV key with this, so two companies can never share an entry
// (book lesson 18.12). Parts may not be empty or contain ":", so no part can
// be chosen to make one company's key look like another's.
export function tenantKey(ctx: Pick<TenantContext, "orgId">, ...parts: string[]): string {
  if (parts.length === 0) throw new Error("tenantKey needs at least one part after the company, e.g. tenantKey(ctx, \"settings\").");
  const org = NamePart.parse(ctx.orgId);
  for (const part of parts) {
    if (!NamePart.safeParse(part).success) throw new Error(`tenantKey part ${JSON.stringify(part)} must be non-empty, with no ':' or spaces.`);
  }
  return ["org", org, ...parts].join(":");
}

// The name of a person's Durable Object in a company: org:<orgId>:user:<userId>.
// Always from the verified tenant, never from tool input (used from step 11).
export function tenantObjectName(ctx: Pick<TenantContext, "orgId" | "userId">): string {
  return `org:${NamePart.parse(ctx.orgId)}:user:${NamePart.parse(ctx.userId)}`;
}

// The same name taken apart again (step 14: the task store is handed the name
// and nothing else). Only ever use it on a name tenantObjectName built.
export function parseTenantObjectName(name: string): Pick<TenantContext, "orgId" | "userId"> | undefined {
  const [org, orgId, user, userId, ...rest] = name.split(":");
  if (org !== "org" || user !== "user" || rest.length > 0) return undefined;
  const parsed = z.object({ orgId: NamePart, userId: NamePart }).safeParse({ orgId, userId });
  return parsed.success ? parsed.data : undefined;
}

// What every queue message, Workflow run, task and event carries from step 11
// on, so the handler knows whose work it is. The handler must RE-CHECK the
// user's current membership and role before acting: rights can change after
// the work was started.
export const TenantEnvelopeSchema = z.object({
  orgId: NamePart,
  userId: NamePart,
  requestId: z.uuid(),
});
export type TenantEnvelope = z.infer<typeof TenantEnvelopeSchema>;

// The envelope for work started by this request. Only these three fields:
// never the role or tier, which must be looked up again when the work runs.
export function envelopeOf(ctx: Pick<TenantContext, "orgId" | "userId" | "requestId">): TenantEnvelope {
  return TenantEnvelopeSchema.parse({ orgId: ctx.orgId, userId: ctx.userId, requestId: ctx.requestId });
}
