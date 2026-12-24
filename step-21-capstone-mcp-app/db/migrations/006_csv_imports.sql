-- 006: bulk imports (Queues): a stock count or a supplier price list from CSV.
--
--   csv_imports      one row per file: who sent it, what it is, how many lines
--   csv_import_rows  one row per line once it was handled: done, or failed with
--                    a reason a person can act on
--
-- How far an import is comes from counting csv_import_rows, so there is no
-- status column that could disagree with them. The key (company, import, line)
-- is also what makes a repeated queue message harmless: a line's result and
-- its stock movement are saved in one transaction, and a line that already has
-- a result is skipped.

CREATE TABLE public.csv_imports (
  org_id     text NOT NULL CHECK (org_id <> ''),
  import_id  uuid NOT NULL,
  kind       text NOT NULL CHECK (kind IN ('stock_count', 'price_list')),
  total_rows integer NOT NULL CHECK (total_rows BETWEEN 1 AND 2000),
  started_by text NOT NULL CHECK (started_by <> ''),
  started_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, import_id)
);
CREATE INDEX csv_imports_org_started ON public.csv_imports (org_id, started_at DESC);

CREATE TABLE public.csv_import_rows (
  org_id    text NOT NULL,
  import_id uuid NOT NULL,
  line      integer NOT NULL CHECK (line >= 2),
  -- NULL: done. Otherwise why the line failed.
  failure   text CHECK (failure <> '' AND length(failure) <= 300),
  PRIMARY KEY (org_id, import_id, line),
  FOREIGN KEY (org_id, import_id) REFERENCES public.csv_imports (org_id, import_id)
);

DO $$
DECLARE
  t regclass;
BEGIN
  FOREACH t IN ARRAY ARRAY['public.csv_imports', 'public.csv_import_rows']::regclass[] LOOP
    EXECUTE format('ALTER TABLE %s ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %s FORCE ROW LEVEL SECURITY', t);
    EXECUTE format(
      $p$CREATE POLICY tenant_isolation ON %s AS PERMISSIVE FOR ALL TO PUBLIC
           USING (org_id = current_setting('app.tenant_id', true))
           WITH CHECK (org_id = current_setting('app.tenant_id', true))$p$,
      t);
    EXECUTE format('REVOKE ALL ON %s FROM PUBLIC, stockroom_app', t);
    EXECUTE format('REVOKE TRUNCATE ON %s FROM CURRENT_USER', t);
  END LOOP;
END
$$;

GRANT SELECT, INSERT ON public.csv_imports, public.csv_import_rows TO stockroom_app;
