// Prints what stockroom_app can do on a Neon branch, the owner's attributes
// (including BYPASSRLS), and row-level security on every company table
// (migration 005). Read-only: it changes nothing.
//   npm run db:check-role            Neon step-20 branch (.dev.vars.step-20-dev)
//   npm run db:check-role:step-20    Neon step-20 branch (.dev.vars.step-20)
// It connects with the OWNER string in DATABASE_URL, because only the owner
// can see every grant; the connector string is never needed here.
import { Client } from "pg";
import { errorCode, safeErrorText } from "../src/log.ts";
import { describeTarget } from "./migrator.ts";
import { connectorProblems, roleReport } from "./role-report.ts";

const url = process.env.DATABASE_URL;
if (!url) {
  console.error("DATABASE_URL is empty in the env file this script reads. Paste the branch's OWNER connection string there first.");
  process.exit(1);
}

const db = new Client({ connectionString: url });
// Error CODES only, never the error object: its detail can quote a row.
db.on("error", (err) => console.error("postgres connection error, code", errorCode(err)));
console.log(`Target: ${describeTarget(url)}`);
try {
  await db.connect();
  const report = await roleReport(db);
  console.log("\nConnector role:", report.connector);
  console.log("Member of:", report.memberOf.length ? report.memberOf : "(none)");
  console.log("Table privileges:\n  " + (report.tablePrivileges.join("\n  ") || "(none)"));
  console.log("Column privileges:\n  " + (report.columnPrivileges.join("\n  ") || "(none)"));
  console.log("Can CREATE in:", report.createInSchemas.length ? report.createInSchemas : "(none)");
  console.log("Owns:", report.ownsObjects.length ? report.ownsObjects : "(nothing)");
  console.log("Database rights:", report.databasePrivileges.length ? report.databasePrivileges : "(none)");
  console.log("\nRow-level security (tables with an org_id column):");
  for (const t of report.tables) {
    const policies = t.policies.map((p) => `${p.name} FOR ${p.command} TO ${p.roles.join(",")}`).join("; ") || "no policy";
    console.log(`  ${t.table}: ${t.enabled ? "enabled" : "NOT enabled"}, ${t.forced ? "forced" : "NOT forced"}, ${policies}`);
  }
  console.log("SECURITY DEFINER functions it can call:", report.definerFunctions.length ? report.definerFunctions : "(none)");
  console.log("Views it can read that aren't security_invoker:", report.unsafeViews.length ? report.unsafeViews : "(none)");
  console.log("Materialized views it can read:", report.materializedViews.length ? report.materializedViews : "(none)");
  console.log("Company tables the owner can TRUNCATE:", report.ownerTruncate.length ? report.ownerTruncate : "(none)");
  console.log("\nOwner role (runs migrations):", report.owner);
  if (report.owner.bypassrls || report.owner.superuser) {
    console.log("NOTE: the owner skips row-level security (BYPASSRLS or superuser), so FORCE ROW LEVEL SECURITY can't hold it. Its scripts must still set the company, and the Worker must never use it.");
  }
  const problems = connectorProblems(report);
  if (problems.length) {
    console.error("\nFAIL:\n  " + problems.join("\n  "));
    process.exitCode = 1;
  } else {
    console.log("\nPASS: stockroom_app has exactly the privileges migrations 004, 006, 007, 008, 009, 011, 012, 013 and 015 to 017 grant (010 and 014 grant nothing; 015's UPDATE is on event_outbox.published_at only), and no bypass. Row-level security is forced with the tenant policy on every company table (plus the one narrow Stripe lookup policy of 017), and no SECURITY DEFINER function, unsafe view, materialized view or TRUNCATE right is in reach.");
  }
} catch (err) {
  console.error(safeErrorText(err));
  process.exitCode = 1;
} finally {
  await db.end();
}
