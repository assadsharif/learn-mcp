// Writing a company's policy documents: the ONE write path, used by the
// admin-only add_policy_document tool (in the Worker, as stockroom_app) and
// by npm run embed (scripts/policy-loader.ts, as the owner).
//
// Every function here runs INSIDE a transaction the caller opened with the
// company set (forTenant in the Worker, inTenantTransaction in the scripts),
// and filters by company itself (org_id = $1). Replacing a document is one
// transaction: the old rules and the new ones are never both visible, and a
// failure anywhere leaves the previous version exactly as it was.
//
// No Workers-only imports, so the Node scripts and tests use this very code.
import type { Client } from "pg";
import { toPgVector } from "./embedding.ts";
import type { PolicyDocument } from "./policy-text.ts";

export interface StoredDocument {
  title: string;
  version: number;
  rules: string[]; // in line order
  model: string | null; // the model the stored rules were embedded with
}

// The document as it is stored now, or null if the company has none by that id.
export async function readPolicyDocument(db: Client, orgId: string, documentId: string): Promise<StoredDocument | null> {
  const doc = await db.query<{ title: string; version: number }>(
    "SELECT title, version FROM policy_documents WHERE org_id = $1 AND document_id = $2",
    [orgId, documentId],
  );
  if (doc.rows.length === 0) return null;
  const rules = await db.query<{ content: string; embedding_model: string }>(
    "SELECT content, embedding_model FROM policy_passages WHERE org_id = $1 AND document_id = $2 ORDER BY line",
    [orgId, documentId],
  );
  return {
    title: doc.rows[0]!.title,
    version: doc.rows[0]!.version,
    rules: rules.rows.map((r) => r.content),
    model: rules.rows[0]?.embedding_model ?? null,
  };
}

// True when storing `doc` with `model` would change nothing: same title, the
// same rules in the same order, embedded by the same model. Lets the tool skip
// the model call and keep the version, so sending the same document twice has
// no extra effect (why add_policy_document is marked idempotent).
export function isUnchanged(stored: StoredDocument | null, doc: PolicyDocument, model: string): boolean {
  return (
    stored !== null &&
    stored.title === doc.title &&
    stored.model === model &&
    stored.rules.length === doc.passages.length &&
    stored.rules.every((r, i) => r === doc.passages[i]!.content)
  );
}

export interface ReplaceResult {
  version: number;
  rules: number;
  replaced: boolean; // false for a brand-new document
}

// Upsert the document (version + 1 if it existed), delete ALL its old rules,
// insert the new ones. `vectors[i]` is the embedding of `doc.passages[i]`.
export async function replacePolicyDocument(
  db: Client,
  orgId: string,
  doc: PolicyDocument,
  vectors: readonly number[][],
  model: string,
): Promise<ReplaceResult> {
  if (vectors.length !== doc.passages.length) throw new Error("One vector is needed for every rule.");
  const { rows } = await db.query<{ version: number }>(
    `INSERT INTO policy_documents (org_id, document_id, title) VALUES ($1, $2, $3)
     ON CONFLICT (org_id, document_id)
     DO UPDATE SET title = EXCLUDED.title, version = policy_documents.version + 1, updated_at = now()
     RETURNING version`,
    [orgId, doc.documentId, doc.title],
  );
  // Replace, never merge: a rule removed from the document must disappear.
  await db.query("DELETE FROM policy_passages WHERE org_id = $1 AND document_id = $2", [orgId, doc.documentId]);
  for (const [i, p] of doc.passages.entries()) {
    await db.query(
      `INSERT INTO policy_passages (org_id, document_id, line, content, embedding, embedding_model)
       VALUES ($1, $2, $3, $4, $5::vector, $6)`,
      [orgId, doc.documentId, p.line, p.content, toPgVector(vectors[i]!), model],
    );
  }
  const version = rows[0]!.version;
  return { version, rules: doc.passages.length, replaced: version > 1 };
}
