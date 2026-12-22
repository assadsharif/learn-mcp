// What a person may do in a company RIGHT NOW, read from D1's membership table
// every time. Two callers: protectMcp (src/identity.ts), on every /mcp request,
// and the queue consumer (src/imports-consumer.ts), just before it writes,
// because the person may have been removed or demoted since the import began.
import { env } from "cloudflare:workers";

// Null means: not a member of this company (any more).
export async function currentRole(userId: string, orgId: string): Promise<string | null> {
  const row = await env.AUTH_DB.prepare(`SELECT "role" FROM "member" WHERE "userId" = ? AND "organizationId" = ?`)
    .bind(userId, orgId)
    .first<{ role: string }>();
  return row?.role ?? null;
}

// Who may import orders. One rule for the tool and the consumer, so they can
// never disagree.
export const canImportOrders = (role: string | null): boolean => role === "admin";
