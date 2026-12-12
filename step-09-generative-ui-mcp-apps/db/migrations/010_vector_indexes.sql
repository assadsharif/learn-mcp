-- 010: HNSW indexes for search by meaning (step 08, instruction 8).
--
-- At today's size (15 rules and 10 products per company) Postgres doesn't
-- use these: finding the company's rows by primary key and sorting them by
-- distance is cheaper (npm run explain:search shows it). They start to matter
-- once one company has thousands of passages: scripts/index-benchmark.ts
-- measures where, on the Docker test database, and NOTES.md records it.
--
-- HNSW (pgvector) is an APPROXIMATE nearest-neighbour graph: much faster on
-- large tables, but it may miss a true neighbour, and it applies our
-- WHERE org_id = ... filter AFTER walking the graph. The searches set
-- hnsw.iterative_scan = strict_order (src/policy-search.ts), so a small
-- company in a big table still gets its three results.
--
-- vector_cosine_ops: our searches order by <=> (cosine distance), and an
-- index only serves the operator its opclass was built for.
--
-- Built without CONCURRENTLY because the migration runner wraps each file in
-- a transaction. Fine at this size; on a big live table you'd build it
-- CONCURRENTLY, outside a transaction, so writes aren't blocked meanwhile.
CREATE INDEX IF NOT EXISTS policy_passages_embedding_hnsw
  ON public.policy_passages USING hnsw (embedding vector_cosine_ops);

CREATE INDEX IF NOT EXISTS products_description_embedding_hnsw
  ON public.products USING hnsw (description_embedding vector_cosine_ops);
