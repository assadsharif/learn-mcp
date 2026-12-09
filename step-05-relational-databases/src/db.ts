import { env } from "cloudflare:workers";
import { Client } from "pg";

// The one way the server talks to Postgres (Neon when deployed, the Docker
// test database in tests). Every query goes through withDb, so every
// connection is opened, watched and closed the same way.
//
// Why a new Client per call and not a pool kept in a variable: a Worker must
// never keep state in memory between requests (book lesson 17.4), and a
// socket opened in one request can't be reused in another. Step 6 puts
// Hyperdrive in front of this, which keeps warm connections to Neon for us,
// so this code barely changes then.
export async function withDb<T>(fn: (db: Client) => Promise<T>): Promise<T> {
  const db = new Client({ connectionString: env.DATABASE_URL });
  // If Neon drops the connection mid-request, pg emits an "error" event. With
  // no listener, that event is an unhandled error that crashes the request;
  // with one, we log it and the query in progress fails normally instead.
  db.on("error", (err) => console.error("postgres connection error", err));
  await db.connect();
  try {
    return await fn(db);
  } finally {
    // Always close, even if fn threw, so connections never pile up on Neon.
    await db.end().catch((err) => console.error("postgres close failed", err));
  }
}
