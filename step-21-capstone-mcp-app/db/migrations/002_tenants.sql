-- 002: the tenants table, the one place that says which isolation tier each
-- company is on .
--
--   shared     the company's rows live in the shared tables, guarded by
--              row-level security. db_binding is NULL: the Worker uses the
--              shared Hyperdrive binding, HYPERDRIVE.
--   dedicated  the company has its own Neon database. db_binding names the
--              Worker's Hyperdrive binding for it, e.g.
--              HYPERDRIVE_TENANT_ENTERPRISE. Only the tenant router reads it.
--
-- There is NO default: a company with no row here is refused, never sent to
-- the shared database by guesswork (book lesson 19.11, "no shared default that
-- silently applies to everyone"). The owner registers each company with
-- `npm run db:set-tier`.
--
-- Stockroom Inventory puts every company on the shared tier today; the
-- dedicated tier is an extra this product left out (NOTES.md). A company
-- marked dedicated is refused until its database is connected.
--
-- The table lives in the SHARED database, because the router must read it
-- before it knows which database a company uses. This migration runs on
-- every tenant database like all the others; on a dedicated database the
-- table simply stays empty.
--
-- Same guard as every company table : row-level security,
-- forced, with the one tenant_isolation policy, so stockroom_app reads only
-- the row of the company its transaction is for. It may only READ it: the
-- connector can never move its own company to another tier or database.

CREATE TABLE public.tenants (
  org_id     text PRIMARY KEY CHECK (org_id <> ''),
  tier       text NOT NULL CHECK (tier IN ('shared', 'dedicated')),
  db_binding text,
  updated_at timestamptz NOT NULL DEFAULT now(),
  -- A shared company names no binding; a dedicated one must name a
  -- HYPERDRIVE_TENANT_* binding, so a row can never point a company at the
  -- shared binding while claiming to be dedicated, or the other way round.
  -- "db_binding IS NOT NULL" is needed: NULL ~ '...' is NULL, not false, and
  -- a CHECK that comes out NULL PASSES, so without it a dedicated company
  -- with no binding at all would be accepted.
  CONSTRAINT tenants_binding_matches_tier CHECK (
    (tier = 'shared' AND db_binding IS NULL)
    OR (tier = 'dedicated' AND db_binding IS NOT NULL AND db_binding ~ '^HYPERDRIVE_TENANT_[A-Z0-9_]{1,40}$')
  )
);

ALTER TABLE public.tenants ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.tenants FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON public.tenants AS PERMISSIVE FOR ALL TO PUBLIC
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

REVOKE ALL ON public.tenants FROM PUBLIC, stockroom_app;
REVOKE TRUNCATE ON public.tenants FROM CURRENT_USER;
GRANT SELECT ON public.tenants TO stockroom_app;
