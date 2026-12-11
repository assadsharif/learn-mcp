// Loading a company's policies and product descriptions into Postgres with
// their embeddings: the work behind `npm run embed` (scripts/embed.ts). Kept
// apart from the command so the tests can run it against the Docker test
// databases with the test embedder.
//
// Two rules hold every write here:
//   - Embed FIRST, write SECOND. Calling a model can take seconds; doing it
//     inside an open transaction would hold its locks all that time.
//   - Every write runs in inTenantTransaction (src/tenant.ts), set to the
//     company, so row-level security's WITH CHECK holds this script too. On
//     the Docker test database the owner has no BYPASSRLS, so the tests prove
//     it; on Neon the owner skips RLS, so the company filter in every query
//     is what keeps the companies apart.
import { readdirSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";
import type { Client } from "pg";
import { checkVectors, toPgVector } from "../src/embedding.ts";
import { type PolicyDocument, parsePolicyDocument } from "../src/policy-text.ts";
import { inTenantTransaction } from "../src/tenant.ts";
import { DEMO_ORG } from "./seed.ts";

// Any embedder: the real one (scripts/workers-ai.ts) or the test one. It
// names its model up front, so we know which stored vectors are stale before
// embedding anything.
export interface Embedder {
  model: string;
  embed(texts: readonly string[]): Promise<number[][]>;
}

// Every *.md file in the folder except README.md, each one document whose id
// is the file name ("credit-terms.md" -> "credit-terms").
export function readPolicyFolder(folder: string): PolicyDocument[] {
  const files = readdirSync(folder)
    .filter((f) => f.endsWith(".md") && f.toLowerCase() !== "readme.md")
    .sort();
  if (files.length === 0) throw new Error(`No policy documents (*.md) in ${folder}.`);
  return files.map((f) => parsePolicyDocument(basename(f, ".md"), readFileSync(join(folder, f), "utf8")));
}

export interface LoadResult {
  documents: number;
  passages: number;
  products: number; // product descriptions embedded in this run
  descriptionsAdded: number; // descriptions copied from the demo company first
  model: string;
}

export async function loadCompany(
  db: Client,
  orgId: string,
  documents: readonly PolicyDocument[],
  embedder: Embedder,
): Promise<LoadResult> {
  // 0. A company seeded BEFORE migration 008 has its products but no
  //    descriptions (the migration wrote them for the demo company only).
  //    Copy the demo's sentence for each product of the same name.
  const descriptionsAdded = await copyDemoDescriptions(db, orgId);

  // 1. Products whose description has no embedding yet, or one from a
  //    different model (after a model change, everything is re-embedded).
  const model = embedder.model;
  const products = await inTenantTransaction(db, orgId, async (tx) => {
    const { rows } = await tx.query<{ product_id: number; description: string }>(
      `SELECT product_id, description FROM products
       WHERE org_id = $1 AND description IS NOT NULL
         AND (description_embedding IS NULL OR description_model <> $2)
       ORDER BY product_id`,
      [orgId, model],
    );
    return rows;
  });

  // 2. Embed every rule and every product description, in one batch list.
  const passages = documents.flatMap((d) => d.passages.map((p) => ({ documentId: d.documentId, ...p })));
  const texts = [...passages.map((p) => p.content), ...products.map((p) => p.description)];
  // checkVectors again here, whatever the embedder did: one vector per text,
  // 1,024 numbers each, or nothing is written.
  const vectors = checkVectors(await embedder.embed(texts), texts.length);

  // 3. Write it all for this company in ONE transaction: a failure anywhere
  //    leaves the company's previous policies exactly as they were.
  await inTenantTransaction(db, orgId, async (tx) => {
    for (const doc of documents) {
      await tx.query(
        `INSERT INTO policy_documents (org_id, document_id, title) VALUES ($1, $2, $3)
         ON CONFLICT (org_id, document_id)
         DO UPDATE SET title = EXCLUDED.title, version = policy_documents.version + 1, updated_at = now()`,
        [orgId, doc.documentId, doc.title],
      );
      // Replace, never merge: a rule removed from the file must disappear.
      await tx.query("DELETE FROM policy_passages WHERE org_id = $1 AND document_id = $2", [orgId, doc.documentId]);
    }
    for (const [i, p] of passages.entries()) {
      await tx.query(
        `INSERT INTO policy_passages (org_id, document_id, line, content, embedding, embedding_model)
         VALUES ($1, $2, $3, $4, $5::vector, $6)`,
        [orgId, p.documentId, p.line, p.content, toPgVector(vectors[i]!), model],
      );
    }
    for (const [i, p] of products.entries()) {
      await tx.query(
        `UPDATE products SET description_embedding = $3::vector, description_model = $4
         WHERE org_id = $1 AND product_id = $2`,
        [orgId, p.product_id, toPgVector(vectors[passages.length + i]!), model],
      );
    }
  });

  return { documents: documents.length, passages: passages.length, products: products.length, descriptionsAdded, model };
}

// Reads the demo company's descriptions in a transaction set to the DEMO
// company, then writes them in a transaction set to THIS company: each
// transaction sees one company only, so row-level security holds both.
// Only fills empty descriptions; never overwrites one a company has.
export async function copyDemoDescriptions(db: Client, orgId: string): Promise<number> {
  if (orgId === DEMO_ORG) return 0;
  const demo = await inTenantTransaction(db, DEMO_ORG, async (tx) =>
    (await tx.query<{ name: string; description: string }>(
      "SELECT name, description FROM products WHERE org_id = $1 AND description IS NOT NULL ORDER BY name",
      [DEMO_ORG],
    )).rows,
  );
  if (demo.length === 0) return 0;
  return inTenantTransaction(db, orgId, async (tx) => {
    const { rowCount } = await tx.query(
      `UPDATE products p SET description = d.description
       FROM unnest($2::text[], $3::text[]) AS d(name, description)
       WHERE p.org_id = $1 AND p.name = d.name AND p.description IS NULL`,
      [orgId, demo.map((d) => d.name), demo.map((d) => d.description)],
    );
    return rowCount ?? 0;
  });
}

// Which database a company's data lives in, read from the tenants table in
// the SHARED database, the same row the Worker's tenant router reads. Fails
// closed: a company with no row isn't loaded anywhere.
export async function tenantRoute(
  shared: Client,
  orgId: string,
): Promise<{ tier: "shared" | "dedicated"; binding: string | null }> {
  const row = await inTenantTransaction(shared, orgId, async (tx) => {
    const { rows } = await tx.query<{ tier: "shared" | "dedicated"; db_binding: string | null }>(
      "SELECT tier, db_binding FROM tenants WHERE org_id = $1",
      [orgId],
    );
    return rows[0];
  });
  if (!row) {
    throw new Error(`Company ${orgId} has no row in the tenants table. Sign in to the step's server once, or run npm run db:set-tier.`);
  }
  return { tier: row.tier, binding: row.db_binding };
}
