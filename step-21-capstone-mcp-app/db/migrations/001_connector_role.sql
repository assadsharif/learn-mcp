-- 001: the connector role, stockroom_app: the only role the Worker logs in as
-- (through Hyperdrive). The owner role (neondb_owner on Neon) runs migrations
-- and seeds; the Worker never uses it.
--
-- Made with CREATE ROLE, not in the Neon console: a console role joins
-- neon_superuser, which carries BYPASSRLS, and BYPASSRLS skips every
-- row-level security policy below.
--
-- No password here: this file is committed. Roles belong to the whole Neon
-- branch, so this file also accepts a stockroom_app that is already there, as
-- long as it has no privileged attribute.
--
-- Each later migration grants exactly what its tools need, table by table.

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

GRANT USAGE ON SCHEMA public TO stockroom_app;
