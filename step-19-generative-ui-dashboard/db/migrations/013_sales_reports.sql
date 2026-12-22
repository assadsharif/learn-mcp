-- 013: year-end sales reports (step 13), built by the generate_sales_report
-- Workflow (src/sales-report-workflow.ts).
--
--   sales_reports       one row per report: who started it, for which year,
--                       how far the Workflow got, and the short summary.
--                       Neon is the record of every report: Cloudflare keeps
--                       a finished Workflow instance for only 3 days on the
--                       free plan, so get_report_status reads this table.
--   sales_report_lines  the report's figures: one row per month, per product
--                       per month and per customer per month (period 1 to
--                       12), and the whole year's product and customer totals
--                       (period 0). Its key is what makes a repeated step
--                       harmless: a step that runs twice writes the same key
--                       twice, and the second write (ON CONFLICT DO UPDATE)
--                       puts back the same numbers.
--
-- Same guard as every company table (migrations 005 to 012): row-level
-- security, forced, with the one tenant_isolation policy, and the company in
-- every key.
--
-- stockroom_app gets only what the Workflow and the tools need:
--   sales_reports       SELECT, INSERT, UPDATE (its status changes)
--   sales_report_lines  SELECT, INSERT, UPDATE (the upsert above)
-- No DELETE on either. Who may start or approve a report is checked by the
-- tools and the Workflow, because Postgres doesn't know which person is
-- behind stockroom_app.

CREATE TABLE public.sales_reports (
  org_id        text NOT NULL CHECK (org_id <> ''),
  -- Also the Workflow instance's ID, as rpt-<report_id>. Random, so one
  -- company can't guess another's.
  report_id     uuid NOT NULL,
  -- A calendar year (January to December).
  year          integer NOT NULL CHECK (year BETWEEN 2000 AND 2100),
  -- The Better Auth user ID from the verified token, and the request that
  -- started the report (the same requestId the Workflow's envelope carries).
  created_by    text NOT NULL CHECK (created_by <> ''),
  request_id    uuid NOT NULL,
  --   queued            recorded; its Workflow is starting
  --   running           the Workflow is adding up the year
  --   waiting_approval  the figures are saved; waiting for an admin
  --   published         approved and published
  --   refused           stopped: a person lost the right to start or approve it
  --   expired           nobody approved it in time
  --   failed            the Workflow gave up after its retries
  status        text NOT NULL CHECK (status IN ('queued', 'running', 'waiting_approval', 'published', 'refused', 'expired', 'failed')),
  -- The last step the Workflow started, for get_report_status.
  current_step  text CHECK (length(current_step) BETWEEN 1 AND 64),
  -- Why it was refused, expired or failed, in words the user can read.
  reason        text CHECK (length(reason) BETWEEN 1 AND 500),
  -- Totals and the top five products and customers. Small on purpose: the
  -- full figures are in sales_report_lines.
  summary       jsonb,
  approved_by   text,
  approved_at   timestamptz,
  published_at  timestamptz,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, report_id),
  -- A stopped report must say why; the user can only act on what they can see.
  CONSTRAINT sales_reports_stopped_has_reason CHECK (status NOT IN ('refused', 'expired', 'failed') OR reason IS NOT NULL),
  CONSTRAINT sales_reports_published_was_approved CHECK (status <> 'published' OR (approved_by IS NOT NULL AND published_at IS NOT NULL))
);

-- One unfinished report per company and year. A unique index, not a look-up
-- first: two start calls at the same moment would both find nothing. Once a
-- report has finished, the same year may be reported again.
CREATE UNIQUE INDEX sales_reports_unfinished_idx
  ON public.sales_reports (org_id, year)
  WHERE status IN ('queued', 'running', 'waiting_approval');

CREATE TABLE public.sales_report_lines (
  org_id     text NOT NULL CHECK (org_id <> ''),
  report_id  uuid NOT NULL,
  section    text NOT NULL CHECK (section IN ('month', 'product', 'customer')),
  -- 1 to 12: that month. 0: the whole year (products and customers only).
  period     smallint NOT NULL CHECK (period BETWEEN 0 AND 12),
  -- 'total' for a month row, else the product_id or customer_id as text.
  item_key   text NOT NULL CHECK (length(item_key) BETWEEN 1 AND 50),
  -- The product or customer name when the report was made, or the month.
  label      text NOT NULL CHECK (length(label) BETWEEN 1 AND 200),
  revenue    numeric(14, 2) NOT NULL CHECK (revenue >= 0),
  orders     integer NOT NULL CHECK (orders >= 0),
  units      integer NOT NULL CHECK (units >= 0),
  PRIMARY KEY (org_id, report_id, section, period, item_key),
  CONSTRAINT sales_report_lines_month_has_period CHECK (section <> 'month' OR period BETWEEN 1 AND 12),
  -- The company is in the key, so a line can't belong to another company's report.
  FOREIGN KEY (org_id, report_id) REFERENCES public.sales_reports (org_id, report_id)
);

ALTER TABLE public.sales_reports ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.sales_reports FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON public.sales_reports AS PERMISSIVE FOR ALL TO PUBLIC
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

ALTER TABLE public.sales_report_lines ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.sales_report_lines FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON public.sales_report_lines AS PERMISSIVE FOR ALL TO PUBLIC
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

REVOKE ALL ON public.sales_reports, public.sales_report_lines FROM PUBLIC, stockroom_app;
REVOKE TRUNCATE ON public.sales_reports, public.sales_report_lines FROM CURRENT_USER;
GRANT SELECT, INSERT, UPDATE ON public.sales_reports TO stockroom_app;
GRANT SELECT, INSERT, UPDATE ON public.sales_report_lines TO stockroom_app;
