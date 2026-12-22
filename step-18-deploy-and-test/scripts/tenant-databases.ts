// Every tenant database, migrated in one run (step 07). The shared database
// and each dedicated (enterprise) database run the SAME numbered files in
// db/migrations, so no tool ever depends on which tier a company is on, and
// no database can quietly fall behind the others (practice question 6).
//
// Each target is one git-ignored env file holding that database's OWNER
// connection string as DATABASE_URL. The files are read here and their
// values are never printed: only each target's host and database name.
import { readFileSync } from "node:fs";
import { parseEnv } from "node:util";
import { Client } from "pg";
import { errorCode, safeErrorText } from "../src/log.ts";
import { describeTarget, migrate, status } from "./migrator.ts";

export interface Target {
  label: string; // where the string came from, e.g. the env file's name
  url: string;
}

export function targetFromEnvFile(file: string): Target {
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch {
    throw new Error(`Can't read ${file}. Create it with one line, DATABASE_URL=<that database's OWNER connection string>.`);
  }
  const url = parseEnv(text).DATABASE_URL;
  if (!url) throw new Error(`${file} has no DATABASE_URL line.`);
  return { label: file, url };
}

// Migrates (or, with mode "status", only reports on) each target in order.
// Stops at the first database that fails, so you fix it before the others
// move further ahead. Returns false if any failed.
export async function migrateEvery(
  targets: Target[],
  dir: string,
  mode: "migrate" | "status",
  log: (line: string) => void,
): Promise<boolean> {
  for (const target of targets) {
    log(`\n== ${target.label}  Target: ${describeTarget(target.url)}`);
    const db = new Client({ connectionString: target.url });
    db.on("error", (err) => log(`postgres connection error, code ${errorCode(err)}`));
    try {
      await db.connect();
      if (mode === "status") {
        for (const line of await status(db, dir)) log(`${line.state.padEnd(10)} ${line.name}`);
      } else {
        const { applied, skipped } = await migrate(db, dir, log);
        log(`Done: ${applied.length} applied, ${skipped.length} already applied.`);
      }
    } catch (err) {
      log(`FAILED on ${target.label}: ${safeErrorText(err)}`);
      log("Stopped: the databases after this one were not touched.");
      return false;
    } finally {
      await db.end().catch(() => {});
    }
  }
  return true;
}
