// npm run eval:retrieval -- a=<company-id> b=<company-id>
//
// Runs the twelve questions in evals/retrieval.json with the REAL model
// (bge-m3 through Workers AI's REST API, like npm run embed) against each
// company's own database, through the same searchPolicies the tool uses.
// Read-only: every query runs in a transaction that is rolled back.
//
// Prints each question's top three, the two numbers at the current
// threshold, and a sweep of thresholds so the threshold is tuned from data.
// "a" and "b" are the companies in the question set; each maps to a real
// company id, routed to its database exactly like npm run embed.
import { Client } from "pg";
import { thresholdsFor } from "../src/embedding.ts";
import { errorCode, safeErrorText } from "../src/log.ts";
import { searchPolicies } from "../src/policy-search.ts";
import { setTenant } from "../src/tenant.ts";
import { tenantRoute } from "./policy-loader.ts";
import { type RawResult, formatQuestion, formatScores, readEvalSet, score, toRaw } from "./retrieval-eval.ts";
import { targetFromEnvFile } from "./tenant-databases.ts";
import { workersAiFromFile } from "./workers-ai.ts";

const ORG_ID = /^[A-Za-z0-9_-]{8,64}$/;
const args = process.argv.slice(2);
let sharedFile: string | undefined;
const dedicatedFiles = new Map<string, string>();
const companies = new Map<string, string>(); // "a" -> real company id
for (let i = 0; i < args.length; i++) {
  const a = args[i]!;
  if (a === "--shared") sharedFile = args[++i];
  else if (a === "--dedicated") {
    const [binding, file] = (args[++i] ?? "").split("=");
    if (binding && file) dedicatedFiles.set(binding, file);
  } else {
    const [key, orgId] = a.split("=");
    if (!key || !orgId || !ORG_ID.test(orgId)) {
      console.error(`"${a}" isn't <company in the question set>=<company id>, e.g. a=abc12345`);
      process.exit(1);
    }
    companies.set(key, orgId);
  }
}

const open: Client[] = [];
async function connect(file: string): Promise<Client> {
  const db = new Client({ connectionString: targetFromEnvFile(file).url });
  db.on("error", (err) => console.error("postgres connection error, code", errorCode(err)));
  await db.connect();
  open.push(db);
  return db;
}

try {
  if (!sharedFile) throw new Error("--shared <env file> is missing (package.json sets it).");
  const questions = readEvalSet();
  const missing = [...new Set(questions.map((q) => q.company))].filter((k) => !companies.has(k));
  if (missing.length) throw new Error(`Give a company id for: ${missing.map((k) => `${k}=<id>`).join(" ")}`);

  const ai = workersAiFromFile();
  const vectors = await ai.embed(questions.map((q) => q.question));
  const shared = await connect(sharedFile);
  const dbFor = new Map<string, Client>();
  for (const [key, orgId] of companies) {
    const route = await tenantRoute(shared, orgId);
    const file = route.tier === "dedicated" && route.binding ? dedicatedFiles.get(route.binding) : undefined;
    if (route.tier === "dedicated" && !file) throw new Error(`No --dedicated env file for ${route.binding}.`);
    dbFor.set(key, file ? await connect(file) : shared);
  }

  const results: RawResult[] = [];
  for (const [i, q] of questions.entries()) {
    const db = dbFor.get(q.company)!;
    const orgId = companies.get(q.company)!;
    await db.query("BEGIN READ ONLY");
    try {
      await setTenant(db, orgId);
      // Threshold 0: the raw top three, so every threshold can be tried below.
      results.push(toRaw(q, await searchPolicies(db, orgId, vectors[i]!, ai.model, 0)));
    } finally {
      await db.query("ROLLBACK");
    }
  }

  const current = thresholdsFor(ai.model).policy;
  console.log(`Model ${ai.model}, current policy threshold ${current}\n`);
  for (const r of results) console.log(formatQuestion(r, current));
  console.log(`\nNOW    ${formatScores(score(results, current))}`);
  console.log("\nSweep:");
  for (let t = 0.5; t <= 0.7001; t += 0.02) console.log(`       ${formatScores(score(results, Math.round(t * 100) / 100))}`);
} catch (err) {
  console.error(safeErrorText(err));
  process.exitCode = 1;
} finally {
  await Promise.all(open.map((db) => db.end().catch(() => {})));
}
