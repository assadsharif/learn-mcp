import { env } from "cloudflare:workers";
import { Client } from "pg";
import { z } from "zod";
import { type HandlerContext, TIERS, type TenantEnvelope, type Tier, tenantOf } from "./tenant-context";
import { errorCode, logEvent } from "./log";
import { DEFAULT_PLAN, PLAN_IDS, type PlanId } from "./plans";
import { companyOfStripeReference, inTenantTransaction } from "./tenant";
import { span } from "./trace";

// The one way a tool talks to Postgres (Neon when deployed, the Docker test
// databases in tests):
//
//   forTenant(ctx, async (db, orgId) => ...)
//
// It takes the company from the VERIFIED token (tenantOf reads the tenant
// protectMcp resolved for this request; never a tool argument), connects to
// THAT company's database (the tenant router, below), opens a transaction,
// sets app.tenant_id to that company with set_config(..., $1, true), runs the
// tool's queries, and commits. Row-level security (migration 005) then shows
// the queries only that company's rows, even if a query forgot its filter.
// The tool still receives orgId and still filters on it (`WHERE org_id =
// $1`): the policy is the safety net, not the only filter, and
// test/node/query-check.test.ts fails any query that relies on the net.
//
// Tools never see the tier or the database: the same tool code runs for a
// shared company and a dedicated one.
//
// withConnection is NOT exported, so a tool can't run a query outside
// forTenant: with no company set, it would see nothing anyway.
export async function forTenant<T>(
  ctx: HandlerContext,
  fn: (db: Client, orgId: string) => Promise<T>,
): Promise<T> {
  const { orgId, tier } = tenantOf(ctx);
  const route = routeOf(ctx);
  // The tier in the tenant context and the route were resolved together by
  // protectMcp; if they ever disagree, something is wrong: refuse.
  if (route.tier !== tier) throw new RoutingError("The tenant's tier and database route disagree.");
  // One line per tool call saying which database this company was sent to,
  // so the deployed server can be checked in Workers Logs (instruction 8).
  const { requestId } = tenantOf(ctx);
  logEvent({ event: "db_route", orgId, requestId, tier: route.tier, binding: route.binding, outcome: "ok" });
  // Step 18: one trace span per tenant transaction (tier and binding name only).
  return span("db tenant transaction", { "db.system": "postgresql", "stockroom.tier": route.tier, "stockroom.binding": route.binding, "stockroom.request_id": requestId }, () =>
    withConnection(route.binding, (db) => inTenantTransaction(db, orgId, (tx) => fn(tx, orgId))),
  );
}

// The same, for work that runs with no request behind it (step 12: the queue
// consumer). The company comes from the tenant envelope, which this server put
// on the message itself, and its database is looked up again now, because it
// may have changed since. A company that can't be routed is refused here too,
// never sent to the shared database.
//
// This says WHOSE data to open, not that the person may still change it: the
// caller re-checks that before it writes. The company's plan as it is NOW is the
// third argument (step 20), so work can stop when the plan was cancelled.
export async function forEnvelope<T>(envelope: TenantEnvelope, fn: (db: Client, orgId: string, plan: PlanId) => Promise<T>): Promise<T> {
  const { orgId } = envelope;
  const work = (db: Client, found: Extract<RouteLookup, { ok: true }>) => {
    logEvent({ event: "db_route", orgId, requestId: envelope.requestId, tier: found.route.tier, binding: found.route.binding, outcome: "ok" });
    return span("db tenant transaction", { "db.system": "postgresql", "stockroom.tier": found.route.tier, "stockroom.binding": found.route.binding, "stockroom.request_id": envelope.requestId }, () =>
      inTenantTransaction(db, orgId, (tx) => fn(tx, orgId, found.plan)),
    );
  };
  // A shared company's work uses the connection that looked it up. Opening a
  // second one doubled the count, and the Free plan allows a Workflow run 50:
  // a 24-month report is about 28 steps, so it ran out before its totals.
  const first = await withConnection(SHARED_BINDING, async (db) => {
    const found = await lookupRouteOn(db, orgId);
    if (!found.ok) throw new RoutingError(`The company can't be routed: ${found.reason}.`);
    return found.route.binding === SHARED_BINDING ? { done: true as const, value: await work(db, found) } : { done: false as const, found };
  });
  return first.done ? first.value : withConnection(first.found.route.binding, (db) => work(db, first.found));
}

// --- Billing records (step 20, migration 017) ------------------------------
//
// They live in the SHARED database for every company, dedicated ones too, like
// the tenants table: they are Stockroom's records about its customers. The
// company is either the verified one (starting an upgrade) or the one the
// lookup below found (the webhook). Row-level security applies as always.
export async function forBilling<T>(orgId: string, fn: (db: Client, orgId: string) => Promise<T>): Promise<T> {
  return withConnection(SHARED_BINDING, (db) => inTenantTransaction(db, orgId, (tx) => fn(tx, orgId)));
}

// Which company a Stripe Checkout session or subscription ID belongs to, or
// null if we never recorded it. Only for the webhook (src/billing.ts).
export async function findStripeCompany(reference: string): Promise<string | null> {
  return withConnection(SHARED_BINDING, (db) => companyOfStripeReference(db, reference));
}

// --- The tenant router -----------------------------------------------------
//
// The ONE place that turns a company into a database connection.
//   shared     -> HYPERDRIVE, the shared database (row-level security)
//   dedicated  -> the company's own HYPERDRIVE_TENANT_* binding, its own Neon
//                 database (which runs the same migrations, RLS included)
// It fails CLOSED: a company with no tenants row, or one whose binding this
// Worker doesn't have, is refused. Nothing ever falls back to the shared
// database.

export const SHARED_BINDING = "HYPERDRIVE";
const DEDICATED_BINDING = /^HYPERDRIVE_TENANT_[A-Z0-9_]{1,40}$/;

// Thrown when a company can't be routed. Its message is ours, safe to log.
export class RoutingError extends Error {}

const RouteSchema = z.object({
  tier: z.enum(TIERS),
  binding: z.union([z.literal(SHARED_BINDING), z.string().regex(DEDICATED_BINDING)]),
});
export type Route = z.infer<typeof RouteSchema>;

// The route protectMcp attached to this request, next to the tenant. Not
// part of TenantContext on purpose: tools read the tenant, never the route.
function routeOf(ctx: HandlerContext): Route {
  const parsed = RouteSchema.safeParse(ctx.http?.authInfo?.extra?.route);
  if (!parsed.success) throw new RoutingError("No database route on this request.");
  return parsed.data;
}

export type RouteLookup =
  | { ok: true; route: Route; plan: PlanId }
  | { ok: false; reason: "not_registered" | "binding_missing" };

// Reads the company's row in the tenants table (migration 006, in the SHARED
// database), inside a transaction set to that company, so row-level security
// lets stockroom_app see that one row and no other. The company's plan (step
// 20) comes back in the same query, so checking it costs no extra trip. No
// row in company_plans means the company never bought a plan: Free.
export async function lookupRoute(orgId: string): Promise<RouteLookup> {
  return withConnection(SHARED_BINDING, (db) => lookupRouteOn(db, orgId));
}

async function lookupRouteOn(db: Client, orgId: string): Promise<RouteLookup> {
  const row = await inTenantTransaction(db, orgId, async (tx) => {
    const { rows } = await tx.query<{ tier: Tier; db_binding: string | null; plan: string | null }>(
      "SELECT t.tier, t.db_binding, p.plan FROM tenants t LEFT JOIN company_plans p ON p.org_id = t.org_id WHERE t.org_id = $1",
      [orgId],
    );
    return rows[0];
  });
  if (!row) return { ok: false, reason: "not_registered" };
  const route = RouteSchema.safeParse({ tier: row.tier, binding: row.tier === "shared" ? SHARED_BINDING : row.db_binding });
  if (!route.success || !hasHyperdrive(route.data.binding)) return { ok: false, reason: "binding_missing" };
  return { ok: true, route: route.data, plan: z.enum(PLAN_IDS).parse(row.plan ?? DEFAULT_PLAN) };
}

// The binding's object from the Worker's env. Env is typed from
// cloudflare.config.ts, but a dedicated binding is picked by NAME at run time, so we
// read env as a plain record and check the shape ourselves.
function hyperdriveConnectionString(binding: string): string | null {
  const value = (env as unknown as Record<string, unknown>)[binding];
  if (typeof value !== "object" || value === null) return null;
  const connectionString = (value as { connectionString?: unknown }).connectionString;
  return typeof connectionString === "string" ? connectionString : null;
}

function hasHyperdrive(binding: string): boolean {
  return hyperdriveConnectionString(binding) !== null;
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
// Every Hyperdrive config logs in as the least-privilege role stockroom_app
// (migration 004), never the owner.
async function withConnection<T>(binding: string, fn: (db: Client) => Promise<T>): Promise<T> {
  const connectionString = hyperdriveConnectionString(binding);
  if (!connectionString) throw new RoutingError(`This Worker has no Hyperdrive binding named ${binding}.`);
  const db = new Client({ connectionString });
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
