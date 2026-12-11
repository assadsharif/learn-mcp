// Migration 008: the pgvector tables and the product descriptions, checked
// on a fresh database as the owner (held by row-level security, like
// neondb_owner minus BYPASSRLS). Who may see which rows is the data matrix's
// job (data-matrix.test.ts); this file checks the shape the search relies on.
import type { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { DEMO_ORG, seedCompany } from "../../scripts/seed.ts";
import { inTenantTransaction } from "../../src/tenant.ts";
import { ownerUrl } from "../test-db.ts";
import { connect, freshMigratedDb } from "./fresh-db.ts";

const NAME = `step08_policy_${process.pid}_test`;
const ALPHA = "org_policy_alpha01";
const BRAVO = "org_policy_bravo01";

// A vector of the right length, every number the same: these tests are about
// the columns, not about meaning.
const VEC_1024 = "array_fill(0.1::real, ARRAY[1024])::vector";

let owner: Client;

beforeAll(async () => {
  await freshMigratedDb(NAME);
  owner = await connect(ownerUrl(NAME));
  await seedCompany(owner, ALPHA);
  await inTenantTransaction(owner, BRAVO, (db) =>
    db.query("INSERT INTO policy_documents (org_id, document_id, title) VALUES ($1, 'discounts', 'Discounts')", [BRAVO]),
  );
});

afterAll(async () => {
  await owner?.end();
});

const asCompany = <T>(org: string, fn: (db: Client) => Promise<T>) => inTenantTransaction(owner, org, fn);

describe("migration 008", () => {
  it("enables pgvector", async () => {
    const { rows } = await owner.query("SELECT extname FROM pg_extension WHERE extname = 'vector'");
    expect(rows).toEqual([{ extname: "vector" }]);
  });

  it("gives every demo product a one-sentence description, and no embedding yet", async () => {
    const rows = await asCompany(DEMO_ORG, async (db) =>
      (await db.query("SELECT name, description, description_embedding FROM products WHERE org_id = $1", [DEMO_ORG])).rows,
    );
    expect(rows).toHaveLength(10);
    for (const r of rows) {
      expect(r.description, r.name).toMatch(/^[A-Z].{20,}\.$/);
      expect(r.description_embedding).toBeNull();
    }
  });

  it("copies the descriptions to a company seeded from the demo", async () => {
    const missing = await asCompany(ALPHA, async (db) =>
      Number((await db.query("SELECT count(*) AS n FROM products WHERE org_id = $1 AND description IS NULL", [ALPHA])).rows[0].n),
    );
    expect(missing).toBe(0);
  });

  it("stores a 1,024-number passage with its document, line and model", async () => {
    const stored = await asCompany(ALPHA, async (db) => {
      await db.query("INSERT INTO policy_documents (org_id, document_id, title) VALUES ($1, 'returns', 'Returns')", [ALPHA]);
      await db.query(
        `INSERT INTO policy_passages (org_id, document_id, line, content, embedding, embedding_model)
         VALUES ($1, 'returns', 1, 'Unopened items may be returned within 14 days.', ${VEC_1024}, 'test-lexicon-v1')`,
        [ALPHA],
      );
      return (await db.query("SELECT document_id, line, vector_dims(embedding) AS dims FROM policy_passages WHERE org_id = $1", [ALPHA])).rows;
    });
    expect(stored).toEqual([{ document_id: "returns", line: 1, dims: 1024 }]);
  });

  it("refuses a vector of any other length (a model change can't slip in)", async () => {
    await expect(
      asCompany(ALPHA, (db) =>
        db.query(
          `INSERT INTO policy_passages (org_id, document_id, line, content, embedding, embedding_model)
           VALUES ($1, 'returns', 2, 'Too short.', '[0.1,0.2,0.3]', 'test-lexicon-v1')`,
          [ALPHA],
        ),
      ),
    ).rejects.toThrow(/expected 1024 dimensions, not 3/);
  });

  it("refuses a passage for another company's document (the company is in the key)", async () => {
    // BRAVO has a "discounts" document; ALPHA doesn't. Foreign keys are
    // checked without row-level security, so only the company in the key
    // stops ALPHA's rule from hanging off BRAVO's document.
    await expect(
      asCompany(ALPHA, (db) =>
        db.query(
          `INSERT INTO policy_passages (org_id, document_id, line, content, embedding, embedding_model)
           VALUES ($1, 'discounts', 1, 'A rule.', ${VEC_1024}, 'test-lexicon-v1')`,
          [ALPHA],
        ),
      ),
    ).rejects.toThrow(/violates foreign key constraint "policy_passages_org_id_document_id_fkey"/);
  });

  it("refuses a product embedding that doesn't say which model made it", async () => {
    await expect(
      asCompany(ALPHA, (db) => db.query(`UPDATE products SET description_embedding = ${VEC_1024} WHERE org_id = $1`, [ALPHA])),
    ).rejects.toThrow(/products_embedding_has_model/);
  });

  it("deletes a document's rules with the document", async () => {
    const left = await asCompany(ALPHA, async (db) => {
      await db.query("DELETE FROM policy_documents WHERE org_id = $1 AND document_id = 'returns'", [ALPHA]);
      return Number((await db.query("SELECT count(*) AS n FROM policy_passages WHERE org_id = $1", [ALPHA])).rows[0].n);
    });
    expect(left).toBe(0);
  });
});
