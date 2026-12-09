-- 004: the connector role, stockroom_app: the only role the Worker logs in as
-- (through Hyperdrive). The owner role (neondb_owner on Neon) keeps running
-- migrations and seeds; the Worker never uses it.
--
-- Why a SQL migration and not the Neon console: a role made in the console
-- or the API joins neon_superuser, which carries BYPASSRLS, and BYPASSRLS
-- skips every row-level security policy step 6 adds later. A role made with
-- CREATE ROLE gets nothing it isn't given here.
--
-- No password here: this file is committed. Set the password by hand on each
-- Neon branch (Neon console: Roles, stockroom_app, Reset password). Neon
-- passwords are per branch, so step-06 and step-06-dev each get their own.
--
-- What it may do, and nothing more:
--   SELECT  the five business tables, and staging.flat_sales (compare_designs)
--   INSERT  orders and order_items only (create_order, instruction 5)
-- No UPDATE, DELETE, TRUNCATE, REFERENCES or TRIGGER, no CREATE in any
-- schema, no membership in any role, and none of the role attributes that
-- skip checks (SUPERUSER, BYPASSRLS, CREATEROLE, CREATEDB, REPLICATION).

DO $$
DECLARE
  r pg_roles%ROWTYPE;
  groups text;
BEGIN
  SELECT * INTO r FROM pg_roles WHERE rolname = 'stockroom_app';
  IF NOT FOUND THEN
    CREATE ROLE stockroom_app WITH LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE
      NOINHERIT NOREPLICATION NOBYPASSRLS;
  ELSE
    -- Roles belong to the whole Postgres server, not one database, so the
    -- role may already exist (another branch database, or an earlier test
    -- run). Use it only if it is still exactly what we would create;
    -- otherwise stop the migration and change nothing.
    IF r.rolsuper OR r.rolbypassrls OR r.rolcreaterole OR r.rolcreatedb OR r.rolreplication OR r.rolinherit THEN
      RAISE EXCEPTION 'stockroom_app already exists with a privileged attribute (superuser, bypassrls, createrole, createdb, replication or inherit). Fix or drop it by hand, then run the migration again.';
    END IF;
    IF NOT r.rolcanlogin THEN
      RAISE EXCEPTION 'stockroom_app already exists but cannot log in (NOLOGIN), so the Worker could not use it. Fix or drop it by hand, then run the migration again.';
    END IF;
  END IF;

  -- It must be a member of no role. NOINHERIT only stops it using a group's
  -- privileges automatically; a membership would still let it SET ROLE to
  -- that group and act as it. A new role has no memberships, so this only
  -- fires for a role that already existed.
  SELECT string_agg(g.rolname, ', ' ORDER BY g.rolname) INTO groups
  FROM pg_auth_members m JOIN pg_roles g ON g.oid = m.roleid
  WHERE m.member = (SELECT oid FROM pg_roles WHERE rolname = 'stockroom_app');
  IF groups IS NOT NULL THEN
    RAISE EXCEPTION 'stockroom_app is a member of: %. It must belong to no role (it could SET ROLE to them). Revoke those memberships by hand, then run the migration again.', groups;
  END IF;
END
$$;

-- Ask for exactly what the tools need. Revoking first makes the result the
-- same whatever an earlier grant (or a default privilege) left behind.
REVOKE ALL ON ALL TABLES IN SCHEMA public, staging FROM stockroom_app;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA public, staging FROM stockroom_app;
REVOKE ALL ON SCHEMA public, staging FROM stockroom_app;

GRANT USAGE ON SCHEMA public, staging TO stockroom_app;
GRANT SELECT ON customers, categories, products, orders, order_items TO stockroom_app;
GRANT SELECT ON staging.flat_sales TO stockroom_app;
GRANT INSERT ON orders, order_items TO stockroom_app;
