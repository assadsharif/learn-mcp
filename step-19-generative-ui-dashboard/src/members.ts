// The people in a company, read from Better Auth's tables in D1.
// Always for ONE company, given by the caller's verified identity.

import { z } from "zod";
import { ROLES } from "./auth";

export const MemberSchema = z.object({
  name: z.string(),
  email: z.string(),
  role: z.enum(ROLES),
  joinedAt: z.iso.datetime(),
});
export type Member = z.infer<typeof MemberSchema>;

type Row = { name: string; email: string; role: string; createdAt: string | number };

// One page of members, oldest first. Asks for one extra row to know whether
// there is a next page without counting the whole table.
export async function listMembers(
  db: D1Database,
  orgId: string,
  limit: number,
  offset: number,
): Promise<{ members: Member[]; hasMore: boolean }> {
  const { results } = await db
    .prepare(
      `SELECT u."name", u."email", m."role", m."createdAt"
         FROM "member" m JOIN "user" u ON u."id" = m."userId"
        WHERE m."organizationId" = ?
        ORDER BY m."createdAt", u."email"
        LIMIT ? OFFSET ?`,
    )
    .bind(orgId, limit + 1, offset)
    .all<Row>();
  const members = results.slice(0, limit).flatMap((row) => {
    // Skip a row we can't describe (for example a role this server doesn't
    // use) rather than fail the whole list.
    const parsed = MemberSchema.safeParse({
      name: row.name,
      email: row.email,
      role: row.role,
      joinedAt: new Date(row.createdAt).toISOString(),
    });
    return parsed.success ? [parsed.data] : [];
  });
  return { members, hasMore: results.length > limit };
}
