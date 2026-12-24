// What a person may do in a company RIGHT NOW, read from D1's membership table
// every time. Three callers: protectMcp (src/identity.ts), on every /mcp
// request, and the queue consumer and the Workflow, just before they write,
// because the person may have been removed or demoted since the work began.
import { env } from "cloudflare:workers";
import type { ImportKind } from "./csv-import";

// Null means: not a member of this company (any more).
export async function currentRole(userId: string, orgId: string): Promise<string | null> {
  const row = await env.AUTH_DB.prepare(`SELECT "role" FROM "member" WHERE "userId" = ? AND "organizationId" = ?`)
    .bind(userId, orgId)
    .first<{ role: string }>();
  return row?.role ?? null;
}

// One rule for the tool and for the background work behind it, so they can
// never disagree. Counting stock is stockroom work; prices are the manager's.
export const canImport = (role: string | null, kind: ImportKind): boolean => role === "manager" || (role === "staff" && kind === "stock_count");
export const canApprove = (role: string | null): boolean => role === "manager";
