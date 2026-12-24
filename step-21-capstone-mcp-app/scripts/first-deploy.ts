// npm run deploy:first -- staging      (or: production)
//
// The FIRST deploy of an environment. It makes the Worker's two secrets, new
// random values that nobody needs to see, and uploads them with the deploy.
// Later deploys use `npm run deploy:staging` or `npm run deploy` and keep them.
// It refuses when the server already answers: a new BETTER_AUTH_SECRET would
// lock out the sign-in keys that are stored in its database.
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const target = process.argv[2];
if (target !== "staging" && target !== "production") {
  console.error("Usage: npm run deploy:first -- <staging | production>");
  process.exit(1);
}
const url = `https://learn-mcp-step-21${target === "staging" ? "-staging" : ""}.asad-misrani-sharif.workers.dev`;
const answer = await fetch(`${url}/.well-known/oauth-protected-resource/mcp`);
if (answer.ok) {
  console.error(`${url} is already running. Use npm run ${target === "staging" ? "deploy:staging" : "deploy"} instead. Nothing was changed.`);
  process.exit(1);
}

const secret = () => randomBytes(32).toString("base64");
const folder = mkdtempSync(join(tmpdir(), "stockroom-")); // outside the repo
let status = 1;
try {
  const file = join(folder, "secrets.json");
  writeFileSync(file, JSON.stringify({ BETTER_AUTH_SECRET: secret(), REQUEST_STATE_KEY: secret() }), { mode: 0o600 });
  // cf is started through Node itself, so it works the same in every shell.
  const cf = fileURLToPath(new URL("../node_modules/cf/", import.meta.url).href);
  const bin = cf + (JSON.parse(readFileSync(`${cf}package.json`, "utf8")) as { bin: { cf: string } }).bin.cf;
  const mode = target === "staging" ? ["--mode", "staging"] : [];
  status = spawnSync(process.execPath, [bin, "deploy", ...mode, "--secrets-file", file], { stdio: "inherit" }).status ?? 1;
} finally {
  rmSync(folder, { recursive: true, force: true });
}
if (status === 0) console.log(`\nThe ${target} server: ${url}/mcp`);
process.exit(status);
