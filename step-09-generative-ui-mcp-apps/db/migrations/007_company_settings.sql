-- 007: each company's settings (step 07, instruction 5): the currency its
-- amounts are shown in, the month its fiscal year starts, and a sales
-- threshold (an order amount, in that currency, the company wants to notice).
--
-- One row per company, created the first time an admin saves a setting. A
-- company with no row uses the defaults in src/settings.ts (USD, January,
-- 1000), so nothing has to be backfilled for existing companies.
--
-- Neon is the source of truth. Workers KV only caches a copy for a few
-- minutes (key org:<orgId>:settings), and update_company_settings deletes
-- that copy after every save.
--
-- Same guard as every company table (migrations 005 and 006): row-level
-- security, forced, with the one tenant_isolation policy.
--
-- stockroom_app may SELECT, INSERT and UPDATE this table, and nothing else:
--   INSERT + UPDATE  update_company_settings saves with one upsert
--                    (INSERT ... ON CONFLICT DO UPDATE), which needs both
--   no DELETE        settings are changed, never removed
-- This is the first UPDATE right the connector has on any table. The
-- policy's WITH CHECK still stops an update from moving a row to another
-- company, and the admin-only rule is checked by the tool itself, because
-- Postgres doesn't know which person is behind stockroom_app.

CREATE TABLE public.company_settings (
  org_id                  text PRIMARY KEY CHECK (org_id <> ''),
  -- An ISO 4217 code, e.g. USD or PKR.
  currency                text NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  fiscal_year_start_month smallint NOT NULL CHECK (fiscal_year_start_month BETWEEN 1 AND 12),
  sales_threshold         numeric(14, 2) NOT NULL CHECK (sales_threshold >= 0),
  -- Who saved last, and when: the Better Auth user ID from the verified token.
  updated_by              text NOT NULL CHECK (updated_by <> ''),
  updated_at              timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.company_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.company_settings FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON public.company_settings AS PERMISSIVE FOR ALL TO PUBLIC
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

REVOKE ALL ON public.company_settings FROM PUBLIC, stockroom_app;
REVOKE TRUNCATE ON public.company_settings FROM CURRENT_USER;
GRANT SELECT, INSERT, UPDATE ON public.company_settings TO stockroom_app;
