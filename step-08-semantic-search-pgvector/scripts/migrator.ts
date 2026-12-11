// The migration runner: applies the numbered SQL files in db/migrations/ to a
// Postgres database, once each and in order. It runs in Node (from your
// computer or CI), never inside the Worker, because changing the schema is a
// deliberate act by a person, not something a request should ever do.
//
// The rules it enforces (book lesson 19.6):
//   1. Files are named NNN_name.sql and run in name order.
//   2. schema_migrations records every file that ran, with a checksum of its
//      contents, so a file never runs twice.
//   3. Each file runs in ONE transaction together with its schema_migrations
//      row: either the whole file and its record land, or neither does.
//   4. A file that already ran must never be edited. If its checksum changed,
//      the runner stops: make the change in a NEW numbered file instead.
//   5. An advisory lock stops two runs at the same moment from both applying
//      the same file.
import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import type { Client } from "pg";
import { safeErrorText } from "../src/log.ts";

const FILE_NAME = /^\d{3}_[a-z0-9_]+\.sql$/;

// Any fixed number works; every run of this runner uses the same one, so
// they queue behind each other instead of racing.
const LOCK_KEY = 5_050_505;

export interface MigrationFile {
  name: string;
  sql: string;
  checksum: string;
}

export interface MigrateResult {
  applied: string[];
  skipped: string[];
}

export class MigrationError extends Error {}

// Checksum of the file's text. Line endings are normalised first, so Git
// turning LF into CRLF on Windows doesn't look like an edit.
export function checksumOf(sql: string): string {
  return createHash("sha256").update(sql.replace(/\r\n/g, "\n")).digest("hex");
}

export async function readMigrations(dir: string): Promise<MigrationFile[]> {
  const names = (await readdir(dir)).filter((n) => n.endsWith(".sql")).sort();
  const files: MigrationFile[] = [];
  for (const name of names) {
    if (!FILE_NAME.test(name)) {
      throw new MigrationError(`${name}: migration files must be named like 001_create_customers.sql (three digits, underscore, lowercase name).`);
    }
    const sql = await readFile(join(dir, name), "utf8");
    // The runner owns the transaction. A file with its own BEGIN/COMMIT would
    // end it early, and a failure after that COMMIT could no longer roll back.
    // Dollar-quoted bodies (DO $$ ... $$, functions) are skipped first: the
    // BEGIN inside a PL/pgSQL block starts a code block, not a transaction.
    const outsideBodies = sql.replace(/\$([A-Za-z_]*)\$[\s\S]*?\$\1\$/g, "");
    if (/^\s*(BEGIN|COMMIT|ROLLBACK)\b/im.test(outsideBodies)) {
      throw new MigrationError(`${name}: remove BEGIN/COMMIT/ROLLBACK; the runner already wraps each file in one transaction.`);
    }
    files.push({ name, sql, checksum: checksumOf(sql) });
  }
  const numbers = files.map((f) => f.name.slice(0, 3));
  const duplicate = numbers.find((n, i) => numbers.indexOf(n) !== i);
  if (duplicate) throw new MigrationError(`Two migration files share the number ${duplicate}; give each file its own number.`);
  return files;
}

const CREATE_LEDGER = `
  CREATE TABLE IF NOT EXISTS schema_migrations (
    name       text PRIMARY KEY,
    checksum   text NOT NULL,
    applied_at timestamptz NOT NULL DEFAULT now()
  )`;

// Even "CREATE TABLE IF NOT EXISTS" is not safe when two runs start at the
// same moment: both see no table and both try to create it. So the ledger is
// created under the same lock as the migrations.
async function ensureLedger(db: Client): Promise<void> {
  await db.query("BEGIN");
  try {
    await db.query("SELECT pg_advisory_xact_lock($1)", [LOCK_KEY]);
    await db.query(CREATE_LEDGER);
    await db.query("COMMIT");
  } catch (err) {
    await db.query("ROLLBACK").catch(() => {});
    throw err;
  }
}

async function appliedChecksums(db: Client): Promise<Map<string, string>> {
  const { rows } = await db.query<{ name: string; checksum: string }>("SELECT name, checksum FROM schema_migrations");
  return new Map(rows.map((r) => [r.name, r.checksum]));
}

function refuseEdited(file: MigrationFile, recorded: string | undefined): void {
  if (recorded !== undefined && recorded !== file.checksum) {
    throw new MigrationError(
      `${file.name} has changed since it was applied. Never edit an applied migration: undo your edit and put the change in a new numbered file.`,
    );
  }
}

export async function migrate(db: Client, dir: string, log: (line: string) => void = () => {}): Promise<MigrateResult> {
  const files = await readMigrations(dir);
  await ensureLedger(db);

  // Check every applied file BEFORE running anything, so an edited old file
  // stops the run without half-applying the newer ones.
  const before = await appliedChecksums(db);
  for (const file of files) refuseEdited(file, before.get(file.name));

  const result: MigrateResult = { applied: [], skipped: [] };
  for (const file of files) {
    if (before.has(file.name)) {
      result.skipped.push(file.name);
      continue;
    }
    await db.query("BEGIN");
    try {
      // A transaction-scoped lock: released by COMMIT or ROLLBACK, and safe
      // through Neon's pooled connection strings, unlike a session lock.
      await db.query("SELECT pg_advisory_xact_lock($1)", [LOCK_KEY]);
      // Another run may have applied this file while we waited for the lock.
      const now = await db.query<{ checksum: string }>("SELECT checksum FROM schema_migrations WHERE name = $1", [file.name]);
      if (now.rows[0]) {
        refuseEdited(file, now.rows[0].checksum);
        await db.query("COMMIT");
        result.skipped.push(file.name);
        continue;
      }
      await db.query(file.sql);
      await db.query("INSERT INTO schema_migrations (name, checksum) VALUES ($1, $2)", [file.name, file.checksum]);
      await db.query("COMMIT");
      result.applied.push(file.name);
      log(`applied ${file.name}`);
    } catch (err) {
      await db.query("ROLLBACK").catch(() => {});
      if (err instanceof MigrationError) throw err;
      // The code only: a Postgres message or detail can quote rows or SQL,
      // and this text is printed. Look the code up to see what failed.
      throw new MigrationError(`${file.name} failed and was rolled back, so nothing in it was applied: ${safeErrorText(err)}`);
    }
  }
  return result;
}

export interface StatusLine {
  name: string;
  state: "applied" | "pending" | "edited after it was applied";
}

export async function status(db: Client, dir: string): Promise<StatusLine[]> {
  const files = await readMigrations(dir);
  await ensureLedger(db);
  const applied = await appliedChecksums(db);
  return files.map((f) => {
    const recorded = applied.get(f.name);
    const state = recorded === undefined ? "pending" : recorded === f.checksum ? "applied" : "edited after it was applied";
    return { name: f.name, state };
  });
}

// Where a connection string points, without its password, so a person can
// see which database a command is about to change.
export function describeTarget(url: string): string {
  const u = new URL(url);
  return `${u.hostname}${u.port ? `:${u.port}` : ""}${u.pathname}`;
}
