-- 017: billing records (step 20): which plan each company is on, which Stripe
-- IDs belong to which company, and which Stripe events were already applied.
--
-- These three tables are read and written ONLY in the SHARED database, like
-- public.tenants (006): they are Stockroom's records about its customers, not
-- a customer's own data, and the webhook must find the company before it can
-- know which database that company uses. On a dedicated database they exist
-- (every migration runs everywhere) and stay empty.
--
--   company_plans      one row per company that ever bought a plan. No row
--                      means Free. changed_at is when STRIPE made the change
--                      (seconds), so a late, older event can't undo a newer
--                      one. stripe_subscription_id is the subscription paying
--                      for the plan, so cancelling an old subscription can't
--                      take away a newer one.
--   stripe_references  each Checkout session and subscription ID we know, and
--                      the company it belongs to. We write the session row when
--                      WE create the session, for the signed-in company.
--   stripe_events      each Stripe event applied, once. The row is written in
--                      the same transaction as the plan change, so either both
--                      happen or neither does.
--
-- THE ONE NARROW LOOKUP. A webhook has no signed-in user, so no company is
-- set and tenant_isolation hides every row. stripe_references therefore has
-- one more policy, stripe_reference_lookup: SELECT only, for stockroom_app
-- only, and only the single row whose reference equals the transaction-local
-- setting app.stripe_reference. Knowing an ID shows that ID's row and nothing
-- else; there is no way to list the others. Only src/tenant.ts sets it.
-- (A SECURITY DEFINER function was the other option. It would skip row-level
-- security with its owner's rights, which scripts/role-report.ts forbids.)
--
-- stockroom_app gets no UPDATE or DELETE on references or events: a session
-- can never be moved to another company, and an event can't be un-applied.

CREATE TABLE public.company_plans (
  org_id                 text PRIMARY KEY CHECK (org_id <> ''),
  plan                   text NOT NULL CHECK (plan IN ('free', 'pro', 'team')),
  stripe_subscription_id text CHECK (stripe_subscription_id <> ''),
  changed_at             bigint NOT NULL CHECK (changed_at > 0),
  updated_at             timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE public.stripe_references (
  org_id     text NOT NULL CHECK (org_id <> ''),
  reference  text NOT NULL CHECK (reference <> ''),
  kind       text NOT NULL CHECK (kind IN ('checkout_session', 'subscription')),
  plan       text NOT NULL CHECK (plan IN ('pro', 'team')),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, reference),
  -- One Stripe ID belongs to one company, across all companies.
  CONSTRAINT stripe_references_one_company UNIQUE (reference)
);

CREATE TABLE public.stripe_events (
  org_id     text NOT NULL CHECK (org_id <> ''),
  event_id   text NOT NULL CHECK (event_id <> ''),
  type       text NOT NULL,
  handled_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, event_id)
);

ALTER TABLE public.company_plans ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.company_plans FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON public.company_plans AS PERMISSIVE FOR ALL TO PUBLIC
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

ALTER TABLE public.stripe_references ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.stripe_references FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON public.stripe_references AS PERMISSIVE FOR ALL TO PUBLIC
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));
CREATE POLICY stripe_reference_lookup ON public.stripe_references AS PERMISSIVE FOR SELECT TO stockroom_app
  USING (reference = current_setting('app.stripe_reference', true));

ALTER TABLE public.stripe_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.stripe_events FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON public.stripe_events AS PERMISSIVE FOR ALL TO PUBLIC
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

REVOKE ALL ON public.company_plans, public.stripe_references, public.stripe_events FROM PUBLIC, stockroom_app;
REVOKE TRUNCATE ON public.company_plans, public.stripe_references, public.stripe_events FROM CURRENT_USER;
GRANT SELECT, INSERT, UPDATE ON public.company_plans TO stockroom_app;
GRANT SELECT, INSERT ON public.stripe_references TO stockroom_app;
GRANT SELECT, INSERT ON public.stripe_events TO stockroom_app;
