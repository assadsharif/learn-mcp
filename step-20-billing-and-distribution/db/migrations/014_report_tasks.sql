-- 014: sales reports as MCP tasks (step 14).
--
-- Step 13's report covered one calendar year. generate_sales_report (a task)
-- covers any run of 1 to 24 whole months, can be cancelled, and asks the
-- person who started it to confirm when it covers more than 12 months. So:
--
--   sales_reports       gains from_month and to_month (each the 1st of a
--                       month), approx_orders (the size shown in the
--                       question) and two statuses:
--                         awaiting_size_confirmation  waiting for the starter
--                                                     to say yes or no
--                         cancelled                   stopped by a person, or
--                                                     because nobody answered
--                                                     or the starter left
--                       year stays for calendar-year reports and is NULL for
--                       any other range.
--   sales_report_lines  period now counts months from the report's first
--                       month, 1 to 24. For a calendar year that is still
--                       1 = January to 12 = December, so step 13's lines
--                       keep their meaning.
--
-- No new table and no new right: the same forced tenant_isolation policy
-- covers the new columns, and stockroom_app still has SELECT, INSERT and
-- UPDATE, and no DELETE (migration 013).

ALTER TABLE public.sales_reports
  ADD COLUMN from_month    date,
  ADD COLUMN to_month      date,
  ADD COLUMN approx_orders integer CHECK (approx_orders >= 0);

-- Fill the range in for step 13's reports, for every company at once. FORCE
-- holds the table's owner to one company at a time, so it is lifted for this
-- one statement and put straight back. Nobody can see the gap: the ALTERs
-- above lock the table until this migration's transaction commits, and
-- stockroom_app isn't the owner, so the policy applies to it throughout.
ALTER TABLE public.sales_reports NO FORCE ROW LEVEL SECURITY;
UPDATE public.sales_reports SET from_month = make_date(year, 1, 1), to_month = make_date(year, 12, 1);
ALTER TABLE public.sales_reports FORCE ROW LEVEL SECURITY;

ALTER TABLE public.sales_reports
  ALTER COLUMN from_month SET NOT NULL,
  ALTER COLUMN to_month SET NOT NULL,
  ALTER COLUMN year DROP NOT NULL,
  -- Whole months, in order, at most 24 of them.
  ADD CONSTRAINT sales_reports_range CHECK (
    extract(day FROM from_month) = 1 AND extract(day FROM to_month) = 1
    AND from_month >= DATE '2000-01-01'
    AND from_month <= to_month
    AND to_month < from_month + interval '24 months'
  ),
  -- year is only ever a label for January to December of that year.
  ADD CONSTRAINT sales_reports_year_is_range CHECK (
    year IS NULL OR (from_month = make_date(year, 1, 1) AND to_month = make_date(year, 12, 1))
  ),
  DROP CONSTRAINT sales_reports_status_check,
  ADD CONSTRAINT sales_reports_status_check CHECK (
    status IN ('queued', 'awaiting_size_confirmation', 'running', 'waiting_approval',
               'published', 'refused', 'expired', 'failed', 'cancelled')
  ),
  DROP CONSTRAINT sales_reports_stopped_has_reason,
  ADD CONSTRAINT sales_reports_stopped_has_reason CHECK (
    status NOT IN ('refused', 'expired', 'failed', 'cancelled') OR reason IS NOT NULL
  );

-- One unfinished report per company and RANGE (it was per year).
DROP INDEX public.sales_reports_unfinished_idx;
CREATE UNIQUE INDEX sales_reports_unfinished_idx
  ON public.sales_reports (org_id, from_month, to_month)
  WHERE status IN ('queued', 'awaiting_size_confirmation', 'running', 'waiting_approval');

ALTER TABLE public.sales_report_lines
  DROP CONSTRAINT sales_report_lines_period_check,
  ADD CONSTRAINT sales_report_lines_period_check CHECK (period BETWEEN 0 AND 24),
  DROP CONSTRAINT sales_report_lines_month_has_period,
  ADD CONSTRAINT sales_report_lines_month_has_period CHECK (section <> 'month' OR period BETWEEN 1 AND 24);
