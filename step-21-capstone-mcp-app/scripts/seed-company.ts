// Puts sample stock into one of your companies:
//   npm run db:seed -- <company-id> karachi
//   npm run db:seed -- <company-id> bolan
// The database is the one in .dev.vars.step-21 (the owner's connection string).
//
// The company ID is the "id" of its row in the `organization` table of the D1
// sign-in database, which exists once you have signed in.
import { Client } from "pg";
import { errorCode, safeErrorText } from "../src/log.ts";
import { describeTarget } from "./migrator.ts";
import { SAMPLES, type SampleName, seedCompany } from "./seed.ts";

const [orgId, sample] = process.argv.slice(2);
const url = process.env.DATABASE_URL;
if (!orgId || !sample || !(sample in SAMPLES)) {
  console.error(`Usage: npm run db:seed -- <company-id> <${Object.keys(SAMPLES).join(" | ")}>`);
  process.exit(1);
}
if (!url) {
  console.error("DATABASE_URL is empty in .dev.vars.step-21. Paste the step-21 branch's owner connection string there first.");
  process.exit(1);
}

const db = new Client({ connectionString: url });
// Error CODES only, never the error object: its detail can quote a row.
db.on("error", (err) => console.error("postgres connection error, code", errorCode(err)));
console.log(`Target: ${describeTarget(url)}  company: ${orgId}`);
try {
  await db.connect();
  const added = await seedCompany(db, orgId, sample as SampleName);
  console.log(added ? `Added ${added} products, with suppliers, orders and 8 weeks of stock changes.` : "This company already has products, so nothing was added.");
} catch (err) {
  console.error(safeErrorText(err));
  process.exitCode = 1;
} finally {
  await db.end();
}
