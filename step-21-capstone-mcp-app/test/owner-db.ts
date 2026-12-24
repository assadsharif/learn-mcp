// Test-only: a connection as the OWNER role, for sample data and for checking
// what a tool really saved.
//
// Row-level security is forced on every company table (migrations 002 to 006) and
// the Docker owner has no BYPASSRLS, so the owner sees a company's rows only
// inside a transaction that set that company: use inTenantTransaction (or
// seedCompany, which sets the company itself).
import { env } from "cloudflare:workers";
import { Client } from "pg";
import { errorCode } from "../src/log";
import { inTenantTransaction } from "../src/tenant";

export async function withOwnerDb<T>(fn: (db: Client) => Promise<T>, url: string = env.TEST_OWNER_DB_URL): Promise<T> {
  const db = new Client({ connectionString: url });
  db.on("error", (err) => console.error("owner connection error", errorCode(err)));
  await db.connect();
  try {
    return await fn(db);
  } finally {
    await db.end();
  }
}

// Rows as one company sees them, for "what is really in the database now?".
export const rowsOf = <T extends object = Record<string, unknown>>(orgId: string, sql: string, params: unknown[] = []): Promise<T[]> =>
  withOwnerDb((db) => inTenantTransaction(db, orgId, async () => (await db.query<T>(sql, [orgId, ...params])).rows));
