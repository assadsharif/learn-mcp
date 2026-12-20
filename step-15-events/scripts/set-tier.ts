// Registers a company in the tenants table, or moves it to another tier:
//   npm run db:set-tier -- <company-id> shared
//   npm run db:set-tier -- <company-id> dedicated HYPERDRIVE_TENANT_ENTERPRISE
// db:set-tier writes to step-15 (.dev.vars.step-15-dev); db:set-tier:step-15
// to the same step-15 branch (.dev.vars.step-15; there is no step-15-dev). The tenants table
// lives in the SHARED database, so these are the only two targets.
//
// Moving a company to "dedicated" changes only where the server looks for
// its data. It doesn't copy any rows: put the company's data in its own
// database first, or its tools will show it an empty company.
import { Client } from "pg";
import { errorCode, safeErrorText } from "../src/log.ts";
import { describeTarget } from "./migrator.ts";
import { setTier, type Tier } from "./tenant-registry.ts";

const [orgId, tier, binding] = process.argv.slice(2);
const url = process.env.DATABASE_URL;

if (!orgId || (tier !== "shared" && tier !== "dedicated") || (tier === "dedicated" && !binding) || (tier === "shared" && binding)) {
  console.error(
    "Usage:\n  npm run db:set-tier -- <company-id> shared\n  npm run db:set-tier -- <company-id> dedicated HYPERDRIVE_TENANT_<NAME>",
  );
  process.exit(1);
}
if (!url) {
  console.error("DATABASE_URL is empty in the env file this script reads. Paste the shared branch's OWNER connection string there first.");
  process.exit(1);
}

const db = new Client({ connectionString: url });
// Error CODES only, never the error object: its detail can quote a row.
db.on("error", (err) => console.error("postgres connection error, code", errorCode(err)));
console.log(`Target: ${describeTarget(url)}  company: ${orgId}`);
try {
  await db.connect();
  const row = await setTier(db, orgId, tier as Tier, binding ?? null);
  console.log(`Done: ${row.org_id} is ${row.tier}${row.db_binding ? `, through ${row.db_binding}` : ""}.`);
} catch (err) {
  console.error(safeErrorText(err));
  process.exitCode = 1;
} finally {
  await db.end();
}
