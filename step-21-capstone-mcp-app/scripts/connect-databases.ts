// npm run db:connect
//
// Connects both environments to Neon, once. YOU run it, in your own terminal,
// because it asks for a password. It:
//   1. asks for ONE connection string: the owner's, of the step-21 branch,
//      database inventory, direct (no pooling). What you paste isn't shown;
//   2. writes .dev.vars.step-21 and .dev.vars.step-21-staging (git-ignored).
//      The staging branch was copied from step-21, so the owner is the same;
//   3. gives stockroom_app a new random password on each branch, a different
//      one for staging and production;
//   4. creates one Hyperdrive config for each, with query caching off;
//   5. writes .env, so `npm run dev` uses staging's database, never production's.
//
// It prints names and hosts, never a password. It refuses to start if one
// of those files exists, so it can't undo a setup that works.
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { Client } from "pg";
import { safeErrorText } from "../src/log.ts";

const DATABASE = "inventory";
const PRODUCTION = { label: "production", host: "ep-blue-smoke-bnzdm7kc.c-10.us-east-2.aws.neon.tech", file: ".dev.vars.step-21", hyperdrive: "learn-mcp-step-21-prod" };
const STAGING = { label: "staging", host: "ep-shy-sound-bnvdag8i.c-10.us-east-2.aws.neon.tech", file: ".dev.vars.step-21-staging", hyperdrive: "learn-mcp-step-21-staging" };
const LOCAL_FILE = ".env";

function stop(message: string): never {
  console.error(`\n${message}`);
  process.exit(1);
}

// Reads one line without showing it.
function askHidden(question: string): Promise<string> {
  const { stdin, stdout } = process;
  if (!stdin.isTTY) stop("Run this yourself in a terminal: it needs to ask you something.");
  stdout.write(question);
  stdin.setRawMode(true).resume().setEncoding("utf8");
  return new Promise((resolve) => {
    let typed = "";
    stdin.on("data", function onData(chunk: string) {
      if (chunk.includes("\u0003")) stop("Stopped. Nothing was changed."); // Ctrl+C
      typed += chunk;
      if (!/[\r\n]/.test(chunk)) return;
      stdin.off("data", onData).setRawMode(false).pause();
      stdout.write("\n");
      // Some terminals wrap a paste in ESC[200~ ... ESC[201~.
      resolve(typed.replace(/\u001b\[20[01]~/g, "").replace(/[\r\n].*$/s, "").trim());
    });
  });
}

function connectionString(host: string, user: string, password: string): string {
  const url = new URL(`postgresql://${host}/${DATABASE}?sslmode=verify-full`);
  url.username = user;
  url.password = password;
  return url.toString();
}

const taken = [PRODUCTION.file, STAGING.file, LOCAL_FILE].filter((f) => existsSync(f));
if (taken.length) stop(`Already there: ${taken.join(", ")}. Nothing was changed.`);

const pasted = await askHidden("Paste the OWNER connection string of branch step-21 (it won't be shown), then press Enter: ");
let owner: URL;
try {
  owner = new URL(pasted.replace(/^psql\s+/, "").replace(/^'|'$/g, ""));
} catch {
  stop("That isn't a connection string. It starts with postgresql://. Nothing was changed.");
}
if (owner.hostname.includes("-pooler")) stop("That is the pooled string. Turn Connection pooling off in Neon and copy it again. Nothing was changed.");
if (owner.hostname !== PRODUCTION.host) stop(`That string is for ${owner.hostname}, not for branch step-21 (${PRODUCTION.host}). Nothing was changed.`);
if (owner.username !== "neondb_owner") stop("Choose the role neondb_owner in Neon and copy it again. Nothing was changed.");

const ownerUrl = (host: string) => connectionString(host, owner.username, decodeURIComponent(owner.password));

// Both logins are tried before anything is changed.
for (const env of [PRODUCTION, STAGING]) {
  const db = new Client({ connectionString: ownerUrl(env.host) });
  try {
    await db.connect();
    await db.query("SELECT 1");
    console.log(`Signed in to ${env.label}.`);
  } catch (err) {
    stop(`Can't sign in to ${env.label} (${env.host}): ${safeErrorText(err)}. Nothing was changed.`);
  } finally {
    await db.end().catch(() => {});
  }
}

// cf is started through Node itself, so no shell can misread the JSON's quotes.
const cf = fileURLToPath(new URL("../node_modules/cf/", import.meta.url).href);
const cfBin = cf + (JSON.parse(readFileSync(`${cf}package.json`, "utf8")) as { bin: { cf: string } }).bin.cf;

for (const env of [STAGING, PRODUCTION]) {
  writeFileSync(env.file, `DATABASE_URL=${ownerUrl(env.host)}\n`, { mode: 0o600 });

  const password = randomBytes(24).toString("hex"); // hex only, so it is safe inside the SQL text
  const db = new Client({ connectionString: ownerUrl(env.host) });
  try {
    await db.connect();
    await db.query(`ALTER ROLE stockroom_app PASSWORD '${password}'`);
  } catch (err) {
    stop(`Couldn't set stockroom_app's password on ${env.label}: ${safeErrorText(err)}`);
  } finally {
    await db.end().catch(() => {});
  }
  if (env === STAGING) {
    writeFileSync(LOCAL_FILE, `CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE=${connectionString(env.host, "stockroom_app", password)}\n`, { mode: 0o600 });
  }

  const body = JSON.stringify({
    name: env.hyperdrive,
    origin: { scheme: "postgres", host: env.host, port: 5432, database: DATABASE, user: "stockroom_app", password },
    caching: { disabled: true },
  });
  const run = spawnSync(process.execPath, [cfBin, "hyperdrive", "create", "--body", body], { encoding: "utf8" });
  const output = `${run.stdout}\n${run.stderr}`.replaceAll(password, "(hidden)");
  if (run.status !== 0) stop(`Cloudflare refused the ${env.label} Hyperdrive config:\n${output}\nTell Claude; the passwords and files above are already set.`);
  console.log(`Created the ${env.label} Hyperdrive config, ${env.hyperdrive}.`);
}
console.log("\nDone. Tell Claude it is finished; there is nothing to copy.");
