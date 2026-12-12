-- 005: row-level security on every table that holds company rows (book
-- lessons 19.8 and 19.9), and the gaps from lesson 19.10 that row-level
-- security alone leaves open.
--
-- The eight tables: the five business tables, and the three staging tables
-- from step 5 (they hold company rows too, so they get the same rule).
--
-- For each one:
--   ENABLE ROW LEVEL SECURITY  turns the policies on for ordinary roles.
--   FORCE ROW LEVEL SECURITY   applies them to the table's OWNER as well. An
--                              owner is otherwise exempt, and the owner runs
--                              the seed and migration scripts. (A role with
--                              BYPASSRLS or SUPERUSER still skips them: on
--                              Neon that is neondb_owner. See NOTES.md.)
--   POLICY tenant_isolation    FOR ALL commands, TO PUBLIC (every role, not
--                              only stockroom_app):
--     USING      which existing rows a query can see, update or delete
--     WITH CHECK which rows an INSERT or UPDATE may write
--   Both say: org_id = current_setting('app.tenant_id', true).
--
-- current_setting(..., true) returns NULL (or '' later in the same session)
-- when no company is set, and org_id is never NULL or '' (CHECK constraints
-- in 003), so a query with no company set sees NOTHING and can write
-- nothing. The company is set per transaction by src/tenant.ts only.
--
-- WITH CHECK is written out even though PostgreSQL would reuse USING if it
-- were missing: the role check (scripts/role-report.ts) requires both to be
-- exactly this expression, so a policy like WITH CHECK (true), which lets a
-- company write rows for another company, can't slip in.
--
-- Data migrations from now on: the owner is held by these policies too
-- (unless it has BYPASSRLS), so a later migration that reads or writes
-- company rows must set the company for each company it touches, the way
-- scripts/seed.ts does. Migrations 001 to 003 ran before this file existed.

DO $$
DECLARE
  t regclass;
BEGIN
  -- One loop, so all eight tables get exactly the same rule.
  FOREACH t IN ARRAY ARRAY[
    'public.customers', 'public.categories', 'public.products', 'public.orders', 'public.order_items',
    'staging.flat_sales', 'staging.sales_lines_1nf', 'staging.cleanup_decisions'
  ]::regclass[] LOOP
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

-- TRUNCATE empties a table without looking at a single row, so row-level
-- security never applies to it (lesson 19.10). Neither the connector role nor
-- the owner (the "loader" that runs scripts) may use it. stockroom_app never
-- had it (004); the owner gets every right on its own tables by default, so
-- it gives this one up here. An owner could grant it back to itself, which is
-- why the role check (npm run db:check-role) fails if it reappears.
REVOKE TRUNCATE ON
  public.customers, public.categories, public.products, public.orders, public.order_items,
  staging.flat_sales, staging.sales_lines_1nf, staging.cleanup_decisions
FROM PUBLIC, stockroom_app, CURRENT_USER;

-- Nothing else is needed here for the other two gaps: there are no
-- SECURITY DEFINER functions, views or materialized views in these schemas.
-- The role check fails if one ever appears that stockroom_app can reach:
--   SECURITY DEFINER function  runs with its OWNER's rights, so it skips the
--                              policies for whoever calls it
--   view without security_invoker  reads its tables as the view's owner
--   materialized view          a stored copy; row-level security doesn't
--                              apply to it at all
