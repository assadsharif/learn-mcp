import { env } from "cloudflare:workers";
import { Client } from "pg";
import { type HandlerContext, tenantOf } from "./tenant-context";
import { errorCode, logEvent } from "./log";
import { inTenantTransaction } from "./tenant";

// The one way a tool talks to Postgres (Neon when deployed, the Docker test
// database in tests):
//
//   forTenant(ctx, async (db, orgId) => ...)
//
// It takes the company from the VERIFIED token (tenantOf reads the tenant
// protectMcp resolved for this request; never a tool argument), opens a
// transaction, sets app.tenant_id to that company with set_config(..., $1,
// true), runs the tool's queries, and commits. Row-level security (migration
// 005) then shows the queries only that company's rows, even if a query
// forgot its filter. The tool still receives orgId and still filters on it
// (`WHERE org_id = $1`): the policy is the safety net, not the only filter,
// and test/node/query-check.test.ts fails any query that relies on the net.
//
// withConnection is NOT exported, so a tool can't run a query outside
// forTenant: with no company set, it would see nothing anyway.
export async function forTenant<T>(
  ctx: HandlerContext,
  fn: (db: Client, orgId: string) => Promise<T>,
): Promise<T> {
  const { orgId } = tenantOf(ctx);
  return withConnection((db) => inTenantTransaction(db, orgId, (tx) => fn(tx, orgId)));
}

// Why a new Client per call and not a pool kept in a variable: a Worker must
// never keep state in memory between requests (book lesson 17.4), and a
// socket opened in one request can't be reused in another. The pool lives in
// Hyperdrive instead: "connecting" here reaches Hyperdrive, close by, which
// hands the query to a connection it already holds open to Neon. Ending this
// Client only gives that connection back to Hyperdrive's pool. In transaction
// mode Hyperdrive keeps one Neon connection for the whole BEGIN...COMMIT, so
// the company set inside it applies to every query of the tool.
//
// The connection string comes from the HYPERDRIVE binding and logs in as the
// least-privilege role stockroom_app (migration 004), never the owner.
async function withConnection<T>(fn: (db: Client) => Promise<T>): Promise<T> {
  const db = new Client({ connectionString: env.HYPERDRIVE.connectionString });
  // If Neon drops the connection mid-request, pg emits an "error" event. With
  // no listener, that event is an unhandled error that crashes the request;
  // with one, we log its code (never the error itself, which can quote rows
  // or SQL) and the query in progress fails normally instead.
  db.on("error", (err) => logEvent({ event: "db_connection", outcome: "error", code: errorCode(err) }));
  await db.connect();
  try {
    return await fn(db);
  } finally {
    // Always close, even if fn threw, so connections never pile up on Neon.
    await db.end().catch((err) => logEvent({ event: "db_close", outcome: "error", code: errorCode(err) }));
  }
}
