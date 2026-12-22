// The command behind `npm run db:migrate:all` (production: step-19 and every
// dedicated database) and `db:migrate:all:dev` (in step 15, the same branches: there is no step-19-dev), and the
// read-only `db:status:all` / `db:status:all:dev`.
//   node scripts/migrate-all.ts [--status] <env file> <env file> ...
// The env files are listed in package.json, shared database first.
import { migrateEvery, targetFromEnvFile } from "./tenant-databases.ts";

const args = process.argv.slice(2);
const mode = args.includes("--status") ? "status" : "migrate";
const files = args.filter((a) => a !== "--status");

if (files.length === 0) {
  console.error("Name at least one env file, e.g. node scripts/migrate-all.ts .dev.vars.step-19-dev");
  process.exit(1);
}

try {
  const targets = files.map(targetFromEnvFile);
  const ok = await migrateEvery(targets, "db/migrations", mode, (line) => console.log(line));
  if (!ok) process.exitCode = 1;
} catch (err) {
  console.error(err instanceof Error ? err.message : "failed");
  process.exitCode = 1;
}
