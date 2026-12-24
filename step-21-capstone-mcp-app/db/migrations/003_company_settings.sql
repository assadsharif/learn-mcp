-- 003: each company's settings: the currency its amounts are in, and how many
-- days after a delivery is due (and between reminders) the app reminds people.
--
-- One row per company, made the first time a manager saves a setting. Until
-- then the defaults in src/settings.ts apply. Workers KV only caches a copy
-- for a few minutes (key org:<orgId>:settings).

CREATE TABLE public.company_settings (
  org_id        text PRIMARY KEY CHECK (org_id <> ''),
  currency      text NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  reminder_days smallint NOT NULL CHECK (reminder_days BETWEEN 1 AND 30),
  -- Who saved last: the Better Auth user ID from the verified token.
  updated_by    text NOT NULL CHECK (updated_by <> ''),
  updated_at    timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.company_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.company_settings FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON public.company_settings AS PERMISSIVE FOR ALL TO PUBLIC
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

REVOKE ALL ON public.company_settings FROM PUBLIC, stockroom_app;
REVOKE TRUNCATE ON public.company_settings FROM CURRENT_USER;
GRANT SELECT, INSERT, UPDATE ON public.company_settings TO stockroom_app;
