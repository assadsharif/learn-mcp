// Search by meaning: the two fixed queries behind search_sales_policy and
// find_products (step 08, instruction 5; book lessons 19.13 to 19.16).
//
// Like every query in src/sales.ts, these are FIXED SQL run inside forTenant
// (src/db.ts): one transaction, with the company set from the verified token.
// The model sends only its question; the question becomes a vector, and the
// vector is a query PARAMETER. Nothing the model writes reaches the SQL text,
// and no argument can name a company.
//
// Each query:
//   - filters by company itself (WHERE org_id = $1), so it stays right even
//     with row-level security off (test/node/query-check.test.ts proves it);
//   - compares only vectors made by the SAME model as the question
//     (embedding_model = $3): bge-m3 numbers mean nothing to another model;
//   - orders by cosine distance (<=>, 0 = same direction) and returns
//     similarity = 1 - distance (1 = same meaning), which is what the
//     threshold and the model read.
//
// No Workers-only imports, so the Node tests run the very same queries.
import type { Client } from "pg";
// ".ts" so plain Node (the scripts) can load this file too, not only the bundler.
import { thresholdsFor, toPgVector } from "./embedding.ts";

export const POLICY_RESULTS = 3;
export const MAX_PRODUCT_RESULTS = 10;

export interface PolicyPassageHit {
  document: string; // the document id a citation names, e.g. "discounts"
  title: string; // its human title, e.g. "Discounts"
  line: number; // the rule's number in that document
  text: string; // the rule itself
  similarity: number; // 0 to 1, three decimals
}

export interface PolicySearchResult {
  passages: PolicyPassageHit[];
  abstained: boolean;
  // The best score found, kept or not. Lets the question set (instruction 7)
  // see how far a question was from the threshold. Says nothing about which
  // passage it was, so an abstained answer still cites nothing.
  bestSimilarity: number | null;
  threshold: number;
}

const round3 = (n: number) => Math.round(n * 1000) / 1000;

// The three nearest rules for this company, then keep only those at or above
// the threshold. If none is left, the search ABSTAINS: it returns nothing,
// rather than the closest rule, because "closest" is not "covered".
// `threshold` defaults to the model's own; the retrieval eval passes 0 to see
// the raw top three, then tries each candidate threshold on them. The tool
// never passes one.
// When Postgres uses the HNSW index (migration 010), it walks the graph and
// applies our WHERE org_id = ... filter AFTER. Without iterative scans, a
// company that is a small part of a big table can get fewer than three
// results (measured: 1 instead of 3, see NOTES.md). strict_order keeps
// walking until enough rows pass the filter, in exact distance order.
// SET LOCAL: only for the caller's transaction (forTenant opens one).
async function useIterativeScan(db: Client): Promise<void> {
  await db.query("SET LOCAL hnsw.iterative_scan = strict_order");
}

// The search query on its own, so scripts/explain-search.ts can EXPLAIN the
// exact SQL the tool runs. $1 company, $2 question vector, $3 model, $4 limit.
export const POLICY_SEARCH_SQL = `SELECT p.document_id AS document, d.title, p.line, p.content AS text,
            (1 - (p.embedding <=> $2::vector))::float8 AS similarity
     FROM policy_passages p
     JOIN policy_documents d ON (d.org_id, d.document_id) = (p.org_id, p.document_id)
     WHERE p.org_id = $1 AND p.embedding_model = $3
     ORDER BY p.embedding <=> $2::vector, p.document_id, p.line
     LIMIT $4`;

export async function searchPolicies(
  db: Client,
  orgId: string,
  question: number[],
  model: string,
  threshold: number = thresholdsFor(model).policy,
): Promise<PolicySearchResult> {
  await useIterativeScan(db);
  const { rows } = await db.query<{ document: string; title: string; line: number; text: string; similarity: number }>(
    POLICY_SEARCH_SQL,
    [orgId, toPgVector(question), model, POLICY_RESULTS],
  );
  const hits = rows.map((r) => ({ ...r, similarity: round3(r.similarity) }));
  const passages = hits.filter((h) => h.similarity >= threshold);
  return {
    passages,
    abstained: passages.length === 0,
    bestSimilarity: hits.length > 0 ? hits[0]!.similarity : null,
    threshold,
  };
}

export interface ProductHit {
  product: string;
  category: string;
  listPrice: number; // rupees
  description: string;
  similarity: number;
}

export interface ProductSearchResult {
  products: ProductHit[];
  abstained: boolean;
  bestSimilarity: number | null;
  threshold: number;
}

// The company's products nearest in meaning to `description`. Products with
// no embedding yet (npm run embed not run) are skipped, never guessed.
export async function findProducts(
  db: Client,
  orgId: string,
  description: number[],
  model: string,
  limit: number,
  threshold: number = thresholdsFor(model).product, // the evals pass 0 to see the raw order
): Promise<ProductSearchResult> {
  await useIterativeScan(db);
  const { rows } = await db.query<ProductHit>(
    `SELECT p.name AS product, c.name AS category, p.list_price::float8 AS "listPrice", p.description,
            (1 - (p.description_embedding <=> $2::vector))::float8 AS similarity
     FROM products p
     JOIN categories c ON (c.org_id, c.category_id) = (p.org_id, p.category_id)
     WHERE p.org_id = $1 AND p.description_model = $3
     ORDER BY p.description_embedding <=> $2::vector, p.name
     LIMIT $4`,
    [orgId, toPgVector(description), model, Math.min(Math.max(1, limit), MAX_PRODUCT_RESULTS)],
  );
  const hits = rows.map((r) => ({ ...r, similarity: round3(r.similarity) }));
  const products = hits.filter((h) => h.similarity >= threshold);
  return { products, abstained: products.length === 0, bestSimilarity: hits[0]?.similarity ?? null, threshold };
}
