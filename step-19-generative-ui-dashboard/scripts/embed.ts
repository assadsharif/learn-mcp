// npm run embed -- <company-id>=<policy folder> [<company-id>=<folder> ...]
//
// For each company: splits every policy document in the folder into one
// passage per rule, embeds the rules and the company's product descriptions
// with bge-m3 (Workers AI's REST API, scripts/workers-ai.ts), and loads them
// into THAT company's database in one transaction (scripts/policy-loader.ts).
//
// Which database: the company's row in the tenants table, exactly as the
// Worker's tenant router decides. A shared company goes to the shared
// database; a dedicated one to the database of its HYPERDRIVE_TENANT_*
// binding, which package.json maps to an owner env file with --dedicated.
// A company with no row, or with a binding not listed, is refused.
//
// Example (the dev branches, as in package.json's "embed"):
//   npm run embed -- abc123=policies/company-a xyz789=policies/company-b
import { Client } from "pg";
import { errorCode, safeErrorText } from "../src/log.ts";
import { describeTarget } from "./migrator.ts";
import { loadCompany, readPolicyFolder, tenantRoute } from "./policy-loader.ts";
import { targetFromEnvFile } from "./tenant-databases.ts";
import { workersAiFromFile } from "./workers-ai.ts";

const ORG_ID = /^[A-Za-z0-9_-]{8,64}$/;
const BINDING = /^HYPERDRIVE_TENANT_[A-Z0-9_]{1,40}$/;

function usage(message: string): never {
  console.error(message);
  console.error("Usage: npm run embed -- <company-id>=<policy folder> [<company-id>=<policy folder> ...]");
  process.exit(1);
}

// --- Arguments ---------------------------------------------------------------
const args = process.argv.slice(2);
let sharedFile: string | undefined;
const dedicatedFiles = new Map<string, string>();
const companies: { orgId: string; folder: string }[] = [];
for (let i = 0; i < args.length; i++) {
  const a = args[i]!;
  if (a === "--shared") sharedFile = args[++i];
  else if (a === "--dedicated") {
    const [binding, file] = (args[++i] ?? "").split("=");
    if (!binding || !BINDING.test(binding) || !file) usage(`--dedicated needs HYPERDRIVE_TENANT_<NAME>=<env file>, got "${args[i] ?? ""}".`);
    dedicatedFiles.set(binding, file);
  } else {
    const [orgId, folder] = a.split("=");
    if (!orgId || !ORG_ID.test(orgId) || !folder) usage(`"${a}" isn't <company-id>=<policy folder>.`);
    companies.push({ orgId, folder });
  }
}
if (!sharedFile) usage("--shared <env file> is missing (package.json sets it).");
if (companies.length === 0) usage("Name at least one company.");

// --- Run -----------------------------------------------------------------------
const open: Client[] = [];
async function connect(file: string): Promise<{ db: Client; where: string }> {
  const { url } = targetFromEnvFile(file);
  const db = new Client({ connectionString: url });
  // Error CODES only, never the error object: its detail can quote a row.
  db.on("error", (err) => console.error("postgres connection error, code", errorCode(err)));
  await db.connect();
  open.push(db);
  return { db, where: describeTarget(url) };
}

try {
  // Read every document first: a typo in a file stops the run before any
  // database or model is touched.
  const work = companies.map((c) => ({ ...c, documents: readPolicyFolder(c.folder) }));
  const embedder = workersAiFromFile();
  const shared = await connect(sharedFile);
  const dedicated = new Map<string, { db: Client; where: string }>();

  for (const c of work) {
    const route = await tenantRoute(shared.db, c.orgId);
    let target = shared;
    if (route.tier === "dedicated") {
      const file = route.binding ? dedicatedFiles.get(route.binding) : undefined;
      if (!route.binding || !file) {
        throw new Error(`Company ${c.orgId} is dedicated (${route.binding ?? "no binding"}), but no --dedicated env file is given for that binding.`);
      }
      if (!dedicated.has(route.binding)) dedicated.set(route.binding, await connect(file));
      target = dedicated.get(route.binding)!;
    }
    console.log(`\n== ${c.orgId} (${route.tier})  Target: ${target.where}  Policies: ${c.folder}`);
    const result = await loadCompany(target.db, c.orgId, c.documents, embedder);
    console.log(
      `Loaded ${result.documents} documents, ${result.passages} passages, ${result.products} product descriptions` +
        ` (${result.descriptionsAdded} descriptions copied from the demo first), with ${result.model}.`,
    );
  }
} catch (err) {
  console.error(safeErrorText(err));
  process.exitCode = 1;
} finally {
  await Promise.all(open.map((db) => db.end().catch(() => {})));
}
