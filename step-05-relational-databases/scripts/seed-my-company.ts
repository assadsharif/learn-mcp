// Copies the demo sales into your company:
//   npm run db:seed:mine -- <company-id>      Neon DEV branch (.dev.vars)
//   npm run db:seed:step-05 -- <company-id>   Neon step-05 branch (.dev.vars.step-05),
//                                             the one the deployed Worker reads
// The connection string comes only from the env file named in package.json.
//
// Your company ID: after you sign in to this step's server once, it is the
// "id" of your row in the `organization` table of learn-mcp-step-05-auth.
import { Client } from "pg";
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
db.on("error", (err) => console.error("postgres connection error", err));
console.log(`Target: ${describeTarget(url)}  company: ${orgId}`);
try {
  await db.connect();
  const added = await seedCompany(db, orgId);
  console.log("Added (0 means it was already there):", added);
} catch (err) {
  console.error(err instanceof Error ? err.message : err);
  process.exitCode = 1;
} finally {
  await db.end();
}
