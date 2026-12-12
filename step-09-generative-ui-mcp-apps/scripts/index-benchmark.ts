// npm run bench:index   (Docker test database only: npm run db:test:up first)
//
// When does the HNSW index (migration 010) start to matter? For one company
// with 1,000, 10,000 and 50,000 passages (and another company with as many
// beside it), this measures the exact search_sales_policy SQL as
// stockroom_app with the company set:
//   exact   the index switched off: every company row is compared (correct)
//   hnsw    the index on: the planner's own choice
// and reports the plan, the time, and recall (how many of the exact top
// three HNSW also returned). Then storage per 1,000 passages, and the filter
// pitfall: a SMALL company in a big table.
//
// Vectors are synthetic (random, 1,024 numbers); queries are stored vectors
// plus a little noise, so each has true near neighbours. Never Neon:
// assertSafeTestDb refuses anything but the local container.
import { Client } from "pg";
import { BGE_M3 } from "../src/embedding.ts";
import { POLICY_RESULTS, POLICY_SEARCH_SQL } from "../src/policy-search.ts";
import { setTenant } from "../src/tenant.ts";
import { connect, freshMigratedDb } from "../test/node/fresh-db.ts";
import globalSetup from "../test/global-setup.ts";
import { appUrl, ownerUrl } from "../test/test-db.ts";

const NAME = "step09_bench_test";
const A = "org_bench_alpha001";
const B = "org_bench_bravo001";
const SMALL = "org_bench_small001";
const SIZES = [1_000, 10_000, 50_000];
const QUERIES = 10;
const RULE = "Sales reps may offer a discount on bulk orders when the customer pays within the agreed credit terms and a manager approves it.";

// Add `count` synthetic passages for a company (as the owner, company set).
async function addPassages(owner: Client, org: string, from: number, count: number): Promise<void> {
  await owner.query("BEGIN");
  await setTenant(owner, org);
  await owner.query(
    `INSERT INTO policy_documents (org_id, document_id, title) VALUES ($1, 'bench', 'Bench') ON CONFLICT DO NOTHING`,
    [org],
  );
  await owner.query(
    `INSERT INTO policy_passages (org_id, document_id, line, content, embedding, embedding_model)
     SELECT $1, 'bench', g, $4 || ' #' || g,
            (SELECT array_agg(random() - 0.5) FROM generate_series(1, 1024) WHERE g IS NOT NULL)::vector, $5
     FROM generate_series($2::int, $3::int) g`,
    // "WHERE g IS NOT NULL" ties the subquery to each row, so each row gets new numbers.
    [org, from, from + count - 1, RULE, BGE_M3],
  );
  await owner.query("COMMIT");
}

interface Run {
  ms: number;
  lines: number[];
  plan: string;
}

// One search as stockroom_app, company set, in a rolled-back transaction.
async function search(app: Client, org: string, vector: string, settings: string[]): Promise<Run> {
  await app.query("BEGIN READ ONLY");
  try {
    await setTenant(app, org);
    for (const s of settings) await app.query(s);
    const explain = await app.query<{ "QUERY PLAN": string }>(`EXPLAIN (ANALYZE, FORMAT TEXT) ${POLICY_SEARCH_SQL}`, [org, vector, BGE_M3, POLICY_RESULTS]);
    const text = explain.rows.map((r) => r["QUERY PLAN"]);
    const rows = await app.query<{ line: number }>(POLICY_SEARCH_SQL, [org, vector, BGE_M3, POLICY_RESULTS]);
    const ms = Number(/Execution Time: ([\d.]+)/.exec(text.join("\n"))?.[1] ?? NaN);
    const scan = text.find((l) => /Index Scan using .*hnsw|Seq Scan on policy_passages|Bitmap Heap Scan on policy_passages|Index Scan using policy_passages_pkey/.test(l)) ?? "?";
    const plan = /hnsw/.test(scan) ? "HNSW index" : /Seq Scan/.test(scan) ? "seq scan + sort" : "primary key + sort";
    return { ms, lines: rows.rows.map((r) => r.line), plan };
  } finally {
    await app.query("ROLLBACK");
  }
}

// Query vectors: stored vectors of this company plus a little noise.
async function queries(owner: Client, org: string): Promise<string[]> {
  await owner.query("BEGIN");
  await setTenant(owner, org);
  const { rows } = await owner.query<{ v: string }>(
    `SELECT (SELECT array_agg(e + (random() - 0.5) * 0.05) FROM unnest(embedding::real[]) e)::vector::text AS v
     FROM policy_passages WHERE org_id = $1 ORDER BY random() LIMIT $2`,
    [org, QUERIES],
  );
  await owner.query("COMMIT");
  return rows.map((r) => r.v);
}

const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)]!;
const mb = (bytes: number) => (bytes / 1024 / 1024).toFixed(2);

await globalSetup(); // roles and the shared test database, as a test run makes them
await freshMigratedDb(NAME);
const owner = await connect(ownerUrl(NAME));
const app = await connect(appUrl(NAME));
try {
  let have = 0;
  for (const size of SIZES) {
    // Load without the index (much faster), then build it and time the build.
    await owner.query("DROP INDEX IF EXISTS policy_passages_embedding_hnsw");
    await addPassages(owner, A, have + 1, size - have);
    await addPassages(owner, B, have + 1, size - have);
    have = size;
    // The graph must fit in maintenance_work_mem while it is built, or the
    // build slows right down (64 MB default: about 200 s at 20,000 rows).
    // Parallel workers need shared memory Docker's default /dev/shm lacks.
    await owner.query("SET maintenance_work_mem = '1GB'");
    await owner.query("SET max_parallel_maintenance_workers = 0");
    const t0 = performance.now();
    await owner.query("CREATE INDEX policy_passages_embedding_hnsw ON policy_passages USING hnsw (embedding vector_cosine_ops)");
    const buildS = ((performance.now() - t0) / 1000).toFixed(1);
    await owner.query("ANALYZE policy_passages");

    const qs = await queries(owner, A);
    const exact: Run[] = [];
    const hnsw: Run[] = [];
    for (const q of qs) {
      exact.push(await search(app, A, q, ["SET LOCAL enable_indexscan = off"]));
      hnsw.push(await search(app, A, q, []));
    }
    const recall = hnsw.reduce((n, h, i) => n + h.lines.filter((l) => exact[i]!.lines.includes(l)).length, 0) / (QUERIES * POLICY_RESULTS);
    console.log(
      `\n${size.toLocaleString("en-US")} passages per company (${(2 * size).toLocaleString("en-US")} in the table), index built in ${buildS}s` +
        `\n  exact (no index): ${exact[0]!.plan}, median ${median(exact.map((r) => r.ms)).toFixed(1)} ms` +
        `\n  planner's choice: ${hnsw[0]!.plan} (${new Set(hnsw.map((h) => h.plan)).size > 1 ? "varied" : "every query"}), median ${median(hnsw.map((r) => r.ms)).toFixed(1)} ms, recall of the exact top three ${(recall * 100).toFixed(0)}%`,
    );
  }

  const { rows: size } = await owner.query<{ table: string; index: string }>(
    `SELECT pg_table_size('policy_passages')::text AS table, pg_relation_size('policy_passages_embedding_hnsw')::text AS index`,
  );
  const n = 2 * have;
  console.log(
    `\nStorage at ${n.toLocaleString("en-US")} passages: table (with TOAST) ${mb(Number(size[0]!.table))} MB, HNSW index ${mb(Number(size[0]!.index))} MB` +
      ` -> per 1,000 passages: table ${mb((Number(size[0]!.table) / n) * 1000)} MB, index ${mb((Number(size[0]!.index) / n) * 1000)} MB`,
  );

  // The filter pitfall: a company with 15 rules in a table of 100,000.
  await addPassages(owner, SMALL, 1, 15);
  await owner.query("ANALYZE policy_passages");
  const [q] = await queries(owner, SMALL);
  // enable_sort off is what really forces HNSW: otherwise the primary key still serves the company filter.
  const forced = ["SET LOCAL enable_sort = off", "SET LOCAL enable_seqscan = off", "SET LOCAL enable_bitmapscan = off"];
  const natural = await search(app, SMALL, q!, []);
  const off = await search(app, SMALL, q!, [...forced, "SET LOCAL hnsw.iterative_scan = off"]);
  const relaxed = await search(app, SMALL, q!, [...forced, "SET LOCAL hnsw.iterative_scan = strict_order"]);
  console.log(
    `\nSmall company (15 rules) in a table of ${(n + 15).toLocaleString("en-US")}:` +
      `\n  planner's choice: ${natural.plan}, ${natural.lines.length} results, ${natural.ms.toFixed(1)} ms` +
      `\n  HNSW forced, iterative scan off: ${off.lines.length} results` +
      `\n  HNSW forced, iterative scan strict_order (what the searches use): ${relaxed.lines.length} results`,
  );
} finally {
  await owner.end();
  await app.end();
}
