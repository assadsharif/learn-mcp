// npm run explain:search -- <company-id> [--force-index]
//
// EXPLAIN ANALYZE of the exact SQL search_sales_policy runs
// (POLICY_SEARCH_SQL), on the step-09-dev branch, AS stockroom_app with the
// company set, like the Worker. The question vector is one of the company's
// own stored rules, so no Workers AI call is needed. Read-only: a READ ONLY
// transaction, rolled back.
//
// --force-index sets enable_seqscan = off for this transaction only, to show
// the index CAN serve the query even when the planner rightly prefers not to.
import { Client } from "pg";
import { BGE_M3 } from "../src/embedding.ts";
import { errorCode, safeErrorText } from "../src/log.ts";
import { POLICY_RESULTS, POLICY_SEARCH_SQL } from "../src/policy-search.ts";
import { setTenant } from "../src/tenant.ts";
import { targetFromEnvFile } from "./tenant-databases.ts";

// Connects as the owner (.dev.vars.step-09-dev, never printed), then becomes
// stockroom_app for this transaction with SET LOCAL ROLE, so row-level
// security applies exactly as in the Worker. If the owner may not switch,
// it says so and explains as the owner (which skips row-level security).

const orgId = process.argv[2];
const forceIndex = process.argv.includes("--force-index");
if (!orgId || !/^[A-Za-z0-9_-]{8,64}$/.test(orgId)) {
  console.error("Usage: npm run explain:search -- <company id on step-09-dev> [--force-index]");
  process.exit(1);
}

const db = new Client({ connectionString: targetFromEnvFile(".dev.vars.step-09-dev").url });
db.on("error", (err) => console.error("postgres connection error, code", errorCode(err)));
try {
  await db.connect();
  await db.query("BEGIN READ ONLY");
  try {
    let role = "stockroom_app";
    try {
      await db.query("SAVEPOINT r");
      await db.query("SET LOCAL ROLE stockroom_app");
    } catch {
      await db.query("ROLLBACK TO SAVEPOINT r");
      role = "the owner (could not SET ROLE stockroom_app; row-level security skipped)";
    }
    console.log(`Running as ${role}`);
    await setTenant(db, orgId);
    const { rows: count } = await db.query("SELECT count(*)::int AS n FROM policy_passages WHERE org_id = $1", [orgId]);
    const { rows } = await db.query<{ v: string }>(
      "SELECT embedding::text AS v FROM policy_passages WHERE embedding_model = $1 ORDER BY document_id, line LIMIT 1",
      [BGE_M3],
    );
    if (!rows[0]) throw new Error("This company has no bge-m3 passages on step-09-dev.");
    if (forceIndex) await db.query("SET LOCAL enable_seqscan = off");
    const plan = await db.query<{ "QUERY PLAN": string }>(`EXPLAIN (ANALYZE, BUFFERS, COSTS) ${POLICY_SEARCH_SQL}`, [
      orgId,
      rows[0].v,
      BGE_M3,
      POLICY_RESULTS,
    ]);
    console.log(`Passages this company can see: ${count[0].n}${forceIndex ? "   (enable_seqscan = off)" : ""}\n`);
    // The question vector is 1,024 numbers: shorten it so the plan is readable.
    for (const r of plan.rows) console.log(r["QUERY PLAN"].replace(/'\[[^\]]{40,}\]'::vector/g, "'[1,024 numbers]'::vector"));
  } finally {
    await db.query("ROLLBACK");
  }
} catch (err) {
  console.error(safeErrorText(err));
  process.exitCode = 1;
} finally {
  await db.end().catch(() => {});
}
