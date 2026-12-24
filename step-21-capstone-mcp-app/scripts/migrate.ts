// The command behind `npm run db:migrate` and `db:status`. It reads
// DATABASE_URL from .dev.vars.step-21 (git-ignored), so the connection string
// never appears in a command, a log or a chat.
import { Client } from "pg";
import { errorCode, safeErrorText } from "../src/log.ts";
import { describeTarget, migrate, MigrationError, status } from "./migrator.ts";

const DIR = "db/migrations";
const url = process.env.DATABASE_URL;

if (!url) {
  console.error("DATABASE_URL is empty. Paste your Neon connection string into the env file this script reads (see package.json), then run it again.");
  process.exit(1);
}

const db = new Client({ connectionString: url });
// Error CODES only, never the error object: its detail can quote a row.
db.on("error", (err) => console.error("postgres connection error, code", errorCode(err)));

console.log(`Target: ${describeTarget(url)}`);
try {
  await db.connect();
  if (process.argv.includes("--status")) {
    for (const line of await status(db, DIR)) console.log(`${line.state.padEnd(10)} ${line.name}`);
  } else {
    const { applied, skipped } = await migrate(db, DIR, (line) => console.log(line));
    console.log(`Done: ${applied.length} applied, ${skipped.length} already applied.`);
  }
} catch (err) {
  console.error(err instanceof MigrationError ? err.message : safeErrorText(err));
  process.exitCode = 1;
} finally {
  await db.end();
}
