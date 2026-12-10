// Test-only: a connection as the OWNER role, for seeding and for reading the
// 1NF staging lines the expected answers come from. The Worker code can't do
// either, on purpose: it connects as stockroom_app, which may only read the
// business tables and insert orders.
//
// Row-level security is forced on every company table (migration 005) and
// the Docker owner has no BYPASSRLS, so the owner sees a company's rows only
// inside a transaction that set that company: use inTenantTransaction (or
// seedCompany, which sets the company itself).
import { env } from "cloudflare:workers";
import { Client } from "pg";
import { errorCode } from "../src/log";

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

// The same, on the DEDICATED test database (step 07): what an enterprise
// company's own Neon database is in production.
export const withDedicatedOwnerDb = <T>(fn: (db: Client) => Promise<T>): Promise<T> => withOwnerDb(fn, env.TEST_DEDICATED_OWNER_DB_URL);
