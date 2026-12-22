-- 012: bulk order imports (step 12).
--
--   order_imports      one row per import: who started it, how big it is and
--                      how it is going. bulk_import_orders adds it, then puts
--                      the rows on the queue.
--   order_import_rows  one row per CSV line once it has been handled: imported,
--                      or failed with a reason. The queue consumer writes it
--                      (instruction 5). Its key (company, import, line number)
--                      is what makes a repeated message harmless: a queue
--                      delivers AT LEAST once, and a line already recorded here
--                      is never handled twice.
--
-- The CSV itself is not stored. Only its SHA-256 fingerprint is, to notice the
-- same file being sent again while its import is still going.
--
-- Same guard as every company table (migrations 005 to 011): row-level
-- security, forced, with the one tenant_isolation policy, and the company in
-- every key.
--
-- stockroom_app gets only what the import needs:
--   order_imports      SELECT, INSERT, UPDATE (its status changes)
--   order_import_rows  SELECT, INSERT (a recorded line is never changed)
-- The admins-only rule is checked by the tool itself, because Postgres
-- doesn't know which person is behind stockroom_app.

CREATE TABLE public.order_imports (
  org_id         text NOT NULL CHECK (org_id <> ''),
  import_id      uuid NOT NULL,
  -- The Better Auth user ID from the verified token, and the request that
  -- started the import (the same requestId its queue messages carry).
  created_by     text NOT NULL CHECK (created_by <> ''),
  request_id     uuid NOT NULL,
  file_name      text CHECK (length(file_name) BETWEEN 1 AND 200),
  content_sha256 text NOT NULL CHECK (content_sha256 ~ '^[0-9a-f]{64}$'),
  --   queued            recorded; its messages are on the queue or about to be
  --   running           the consumer has started on it
  --   done              every row imported
  --   done_with_errors  finished, and some rows failed
  --   refused           stopped: the person may no longer import orders
  --   failed            it could not be put on the queue
  status         text NOT NULL CHECK (status IN ('queued', 'running', 'done', 'done_with_errors', 'refused', 'failed')),
  rows_total     integer NOT NULL CHECK (rows_total > 0),
  orders_total   integer NOT NULL CHECK (orders_total > 0),
  batches_total  integer NOT NULL CHECK (batches_total > 0),
  -- Why it was refused or failed, in words the user can read.
  stop_reason    text,
  created_at     timestamptz NOT NULL DEFAULT now(),
  -- When its messages were accepted by the queue. Still NULL means the Worker
  -- stopped between recording the import and sending it, so a repeat of the
  -- same call must send the messages instead of saying "already queued".
  sent_at        timestamptz,
  finished_at    timestamptz,
  PRIMARY KEY (org_id, import_id)
);

-- One unfinished import per person and file. A unique index, not a look-up
-- first: two identical calls at the same moment would both find nothing.
-- Once an import has finished, the same file may be imported again.
CREATE UNIQUE INDEX order_imports_unfinished_idx
  ON public.order_imports (org_id, created_by, content_sha256)
  WHERE status IN ('queued', 'running');

CREATE TABLE public.order_import_rows (
  org_id       text NOT NULL CHECK (org_id <> ''),
  import_id    uuid NOT NULL,
  -- The line in the CSV file; the header is line 1.
  row_number   integer NOT NULL CHECK (row_number >= 2),
  outcome      text NOT NULL CHECK (outcome IN ('imported', 'failed')),
  order_number text,
  reason       text,
  processed_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, import_id, row_number),
  -- A failed line must say why; the user can only fix what they can see.
  CONSTRAINT order_import_rows_failed_has_reason CHECK (outcome = 'imported' OR reason IS NOT NULL),
  -- The company is in the key, so a line can't belong to another company's import.
  FOREIGN KEY (org_id, import_id) REFERENCES public.order_imports (org_id, import_id)
);

ALTER TABLE public.order_imports ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.order_imports FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON public.order_imports AS PERMISSIVE FOR ALL TO PUBLIC
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

ALTER TABLE public.order_import_rows ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.order_import_rows FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON public.order_import_rows AS PERMISSIVE FOR ALL TO PUBLIC
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

REVOKE ALL ON public.order_imports, public.order_import_rows FROM PUBLIC, stockroom_app;
REVOKE TRUNCATE ON public.order_imports, public.order_import_rows FROM CURRENT_USER;
GRANT SELECT, INSERT, UPDATE ON public.order_imports TO stockroom_app;
GRANT SELECT, INSERT ON public.order_import_rows TO stockroom_app;
