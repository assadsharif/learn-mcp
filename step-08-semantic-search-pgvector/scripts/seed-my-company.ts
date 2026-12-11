// Copies the demo sales into your company:
//   npm run db:seed:mine -- <company-id>      Neon step-08-dev branch (.dev.vars.step-08-dev)
//   npm run db:seed:step-08 -- <company-id>   Neon step-08 branch (.dev.vars.step-08),
//                                             the one the deployed Worker reads
// The connection string comes only from the env file named in package.json.
//
// Your company ID: after you sign in to this step's server once, it is the
// "id" of your row in the `organization` table of learn-mcp-step-08-auth.
import { Client } from "pg";
import { errorCode, safeErrorText } from "../src/log.ts";
import { describeTarget } from "./migrator.ts";
import { seedCompany } from "./seed.ts";

const orgId = process.argv[2];
const url = process.env.DATABASE_URL;

if (!orgId) {
  console.error("Give your company ID: npm run db:seed:mine -- <company-id>");
  process.exit(1);
}
if (!url) {
  console.error("DATABASE_URL is empty in the env file this script reads. Paste the Neon branch's connection string there first.");
  process.exit(1);
}

const db = new Client({ connectionString: url });
// Error CODES only, never the error object: its detail can quote a row.
db.on("error", (err) => console.error("postgres connection error, code", errorCode(err)));
console.log(`Target: ${describeTarget(url)}  company: ${orgId}`);
try {
  await db.connect();
  const added = await seedCompany(db, orgId);
  console.log("Added (0 means it was already there):", added);
} catch (err) {
  console.error(safeErrorText(err));
  process.exitCode = 1;
} finally {
  await db.end();
}
