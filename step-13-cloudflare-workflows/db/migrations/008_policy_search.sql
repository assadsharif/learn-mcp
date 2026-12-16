-- 008: search by meaning with pgvector (step 08, instruction 3; book
-- lessons 19.13 to 19.16).
--
-- What this adds:
--   vector               the pgvector extension: a `vector` column type, the
--                        cosine-distance operator <=> and vector indexes
--   policy_documents     one row per policy document a company has
--                        (discounts, returns, credit-terms, ...)
--   policy_passages      ONE ROW PER NUMBERED RULE of a document, with its
--                        line number (so an answer can cite "Discounts,
--                        line 3") and its embedding
--   products.description           one plain sentence about the product
--   products.description_embedding its embedding (NULL until npm run embed)
--
-- The embedding sits on the SAME ROW as org_id (lesson 19.13). With vectors
-- in a separate table, a vector search picks its nearest candidates from
-- every company first and only then drops the other companies' rows, so it
-- silently returns fewer results. On the same row, Postgres can keep to one
-- company first.
--
-- embedding_model is stored beside every vector. A question and a passage
-- can only be compared if the SAME model embedded both (bge-m3 numbers mean
-- nothing to another model), so search reads only rows whose model matches
-- the one in use, and `npm run embed` re-embeds after a model change.
--
-- vector(1024): @cf/baai/bge-m3 returns 1,024 numbers. The column refuses a
-- vector of any other length, so a model change can't slip in silently.
--
-- Same guard as every company table (migrations 005 to 007): row-level
-- security ENABLED and FORCED, one tenant_isolation policy, and no TRUNCATE.
--
-- No vector index yet. At a dozen passages per company Postgres compares
-- every row exactly, which is faster than an index at this size; the HNSW
-- index comes in instruction 8, with EXPLAIN to show when it is used.

-- On Neon, neondb_owner may create the extension. pgvector isn't a
-- "trusted" extension, so on the Docker test database (where the owner is
-- not a superuser) test/global-setup.ts installs it first and this line
-- does nothing.
CREATE EXTENSION IF NOT EXISTS vector;

CREATE TABLE public.policy_documents (
  org_id       text NOT NULL CHECK (org_id <> ''),
  -- A short slug the model and the citations use, e.g. "discounts".
  document_id  text NOT NULL CHECK (document_id ~ '^[a-z0-9][a-z0-9-]{0,62}$'),
  title        text NOT NULL CHECK (length(title) BETWEEN 1 AND 200),
  -- Goes up by one each time the document is replaced (instruction 6).
  version      integer NOT NULL DEFAULT 1 CHECK (version >= 1),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, document_id)
);

CREATE TABLE public.policy_passages (
  org_id          text NOT NULL CHECK (org_id <> ''),
  document_id     text NOT NULL,
  -- The rule's number in the document: what a citation points at.
  line            integer NOT NULL CHECK (line >= 1),
  content         text NOT NULL CHECK (length(content) BETWEEN 1 AND 1000),
  embedding       vector(1024) NOT NULL,
  -- Which model made `embedding`, e.g. "@cf/baai/bge-m3" or "test-lexicon-v1".
  embedding_model text NOT NULL CHECK (embedding_model <> ''),
  PRIMARY KEY (org_id, document_id, line),
  -- The company is part of the key, as everywhere since step 5, so a passage
  -- can only belong to a document of the SAME company. CASCADE: replacing a
  -- document can't leave its old rules behind.
  FOREIGN KEY (org_id, document_id) REFERENCES public.policy_documents (org_id, document_id) ON DELETE CASCADE
);

-- Products: one sentence each, searchable by meaning ("something to fry
-- with" finds the cooking oil). The embedding stays NULL until npm run embed
-- fills it; find_products skips products without one.
ALTER TABLE public.products
  ADD COLUMN description           text CHECK (length(description) BETWEEN 1 AND 300),
  ADD COLUMN description_embedding vector(1024),
  ADD COLUMN description_model     text CHECK (description_model <> ''),
  -- An embedding always says which model made it.
  ADD CONSTRAINT products_embedding_has_model CHECK ((description_embedding IS NULL) = (description_model IS NULL));

-- The sample descriptions, written for the demo company's ten products. Row-
-- level security holds the owner too (migration 005), so the update sets
-- the company first, the way scripts/seed.ts does. set_config(..., true)
-- lasts until the end of this migration's transaction only. Companies copied
-- from the demo by scripts/seed.ts get the descriptions with their products;
-- companies seeded before this step get them from npm run embed.
SELECT set_config('app.tenant_id', 'demo-stockroom', true);
UPDATE public.products p
SET description = d.description
FROM (VALUES
  ('Atta Flour 10kg',  'Whole-wheat flour for chapati, roti and paratha, in a 10 kg family bag.'),
  ('Basmati Rice 5kg', 'Long-grain aromatic basmati rice for biryani and pulao, in a 5 kg bag.'),
  ('Black Tea 900g',   'Strong black tea leaves for doodh patti and everyday chai, in a 900 g pack.'),
  ('Chickpeas 1kg',    'Dried white chickpeas for chana, hummus and salads, in a 1 kg pack.'),
  ('Cooking Oil 1L',   'Refined vegetable oil for frying and everyday cooking, in a 1 litre bottle.'),
  ('Ghee 1kg',         'Clarified butter fat for tadka, halwa and rich curries, in a 1 kg tin.'),
  ('Red Lentils 1kg',  'Split red lentils (masoor dal) that cook quickly into a soft daal, 1 kg.'),
  ('Saffron 1g',       'Pure saffron threads for colour and aroma in rice dishes and desserts, 1 g.'),
  ('Sella Rice 10kg',  'Parboiled sella rice that keeps its grains separate, for weddings and large pots, 10 kg.'),
  ('Sugar 1kg',        'Refined white sugar for tea, baking and sweets, in a 1 kg pack.')
) AS d(name, description)
WHERE p.org_id = 'demo-stockroom' AND p.name = d.name;

-- Row-level security, exactly as migrations 005 and 007.
DO $$
DECLARE
  t regclass;
BEGIN
  FOREACH t IN ARRAY ARRAY['public.policy_documents', 'public.policy_passages']::regclass[] LOOP
    EXECUTE format('ALTER TABLE %s ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %s FORCE ROW LEVEL SECURITY', t);
    EXECUTE format(
      $p$CREATE POLICY tenant_isolation ON %s AS PERMISSIVE FOR ALL TO PUBLIC
           USING (org_id = current_setting('app.tenant_id', true))
           WITH CHECK (org_id = current_setting('app.tenant_id', true))$p$,
      t);
  END LOOP;
END
$$;

REVOKE ALL ON public.policy_documents, public.policy_passages FROM PUBLIC, stockroom_app;
REVOKE TRUNCATE ON public.policy_documents, public.policy_passages FROM CURRENT_USER;

-- stockroom_app may only READ the policies for now: search_sales_policy is
-- read-only. INSERT and DELETE come with the admin-only add_policy_document
-- tool (instruction 6), not before it exists. The new products columns need
-- no grant: stockroom_app already has SELECT on products (004), and the
-- embeddings are written by npm run embed as the owner, never by the Worker.
GRANT SELECT ON public.policy_documents, public.policy_passages TO stockroom_app;
