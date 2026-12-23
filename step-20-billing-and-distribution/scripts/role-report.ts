// What the connector role stockroom_app can actually do, read from Postgres's
// own catalog. Used two ways, so the proof is the same everywhere:
//   - test/node/connector-role.test.ts asserts it on the Docker test database
//   - scripts/check-role.ts prints it for a Neon branch (npm run db:check-role)
// It also reports the OWNER role's attributes, because forced row-level
// security can't stop an owner that has BYPASSRLS, and (migration 005) the
// row-level security on every company table plus the gaps lesson 19.10 says
// it leaves: SECURITY DEFINER functions, views that aren't security_invoker,
// materialized views, and TRUNCATE.
import type { Client } from "pg";

export const CONNECTOR = "stockroom_app";

// Every table that holds company rows: row-level security must be ENABLED and
// FORCED on each, with only the tenant_isolation policy (migrations 005 to 008, 011 to 013, 015 to 017).
// One table has one policy more: LOOKUP_POLICY below.
export const TENANT_TABLES = [
  "public.audit_events",
  "public.categories",
  "public.company_plans",
  "public.company_playbook",
  "public.company_settings",
  "public.customers",
  "public.event_outbox",
  "public.order_import_rows",
  "public.order_imports",
  "public.order_items",
  "public.orders",
  "public.policy_documents",
  "public.policy_passages",
  "public.products",
  "public.sales_report_lines",
  "public.sales_reports",
  "public.stripe_events",
  "public.stripe_references",
  "public.tenants",
  "public.threshold_notices",
  "staging.cleanup_decisions",
  "staging.flat_sales",
  "staging.sales_lines_1nf",
];

// The policy expression, as PostgreSQL prints it back (pg_get_expr).
export const TENANT_EXPR = "(org_id = current_setting('app.tenant_id'::text, true))";

// The one deliberate exception (017): the Stripe webhook has no company yet, so
// it may read the single stripe_references row whose ID it already holds.
// Exactly this policy, on this table, and nothing looser.
export const LOOKUP_POLICY = {
  table: "public.stripe_references",
  name: "stripe_reference_lookup",
  command: "SELECT",
  roles: CONNECTOR,
  using: "(reference = current_setting('app.stripe_reference'::text, true))",
};

export interface TableSecurity {
  table: string;
  enabled: boolean;
  forced: boolean;
  policies: { name: string; command: string; roles: string[]; permissive: boolean; using: string | null; check: string | null }[];
}

// Exactly what migrations 004, 006, 007, 008, 009, 011, 012, 013 and 015 to 017 grant. Anything else is a finding.
// (015 also grants UPDATE on the one column event_outbox.published_at. A
// column grant is not a table privilege, so it is checked in
// EXPECTED_COLUMN_PRIVILEGES below.)
export const EXPECTED_TABLE_PRIVILEGES = [
  "public.audit_events: INSERT",
  "public.audit_events: SELECT",
  "public.categories: SELECT",
  // 017: billing. The webhook upserts the plan; Stripe IDs and handled
  // events are written once and never changed or deleted.
  "public.company_plans: INSERT",
  "public.company_plans: SELECT",
  "public.company_plans: UPDATE",
  // 011: update_company_playbook saves with one upsert, like the settings.
  "public.company_playbook: INSERT",
  "public.company_playbook: SELECT",
  "public.company_playbook: UPDATE",
  "public.company_settings: INSERT",
  "public.company_settings: SELECT",
  "public.company_settings: UPDATE",
  "public.customers: SELECT",
  // 015: events. An event is written once and never changed or deleted.
  "public.event_outbox: INSERT",
  "public.event_outbox: SELECT",
  // 012: bulk imports. A recorded row is never changed: no UPDATE on rows.
  "public.order_import_rows: INSERT",
  "public.order_import_rows: SELECT",
  "public.order_imports: INSERT",
  "public.order_imports: SELECT",
  "public.order_imports: UPDATE",
  "public.order_items: INSERT",
  "public.order_items: SELECT",
  "public.orders: INSERT",
  "public.orders: SELECT",
  // 009: add_policy_document replaces a document and its rules.
  "public.policy_documents: INSERT",
  "public.policy_documents: SELECT",
  "public.policy_documents: UPDATE",
  "public.policy_passages: DELETE",
  "public.policy_passages: INSERT",
  "public.policy_passages: SELECT",
  "public.products: SELECT",
  // 013: sales reports. Lines are upserted, so a repeated Workflow step
  // rewrites the same figures. No DELETE on either table.
  "public.sales_report_lines: INSERT",
  "public.sales_report_lines: SELECT",
  "public.sales_report_lines: UPDATE",
  "public.sales_reports: INSERT",
  "public.sales_reports: SELECT",
  "public.sales_reports: UPDATE",
  "public.stripe_events: INSERT",
  "public.stripe_events: SELECT",
  "public.stripe_references: INSERT",
  "public.stripe_references: SELECT",
  "public.tenants: SELECT",
  "public.threshold_notices: INSERT",
  "public.threshold_notices: SELECT",
  "staging.flat_sales: SELECT",
];

// Column grants on tables where the role has no table-wide right of that
// kind (015: the queue consumer may only mark an event published; it can't
// change what the event says).
export const EXPECTED_COLUMN_PRIVILEGES = ["public.event_outbox.published_at: UPDATE"];

export interface RoleAttributes {
  role: string;
  superuser: boolean;
  bypassrls: boolean;
  createrole: boolean;
  createdb: boolean;
  replication: boolean;
  inherit: boolean;
  login: boolean;
}

export interface RoleReport {
  connector: RoleAttributes | null;
  owner: RoleAttributes;
  // Roles stockroom_app is a member of (and so could act as). Must be empty.
  memberOf: string[];
  // Every table privilege it holds in any user schema, as "schema.table: PRIV".
  tablePrivileges: string[];
  // Column-only rights (INSERT, UPDATE, REFERENCES on a column, with no
  // table-wide right of that kind), as "schema.table.column: PRIV".
  columnPrivileges: string[];
  // Schemas where it could CREATE objects. Must be empty.
  createInSchemas: string[];
  // Objects it owns (an owner can change or drop them). Must be empty.
  ownsObjects: string[];
  // Its effective rights on the current database: CONNECT, CREATE (make new
  // schemas) and TEMPORARY (make temp tables). CREATE must be absent.
  databasePrivileges: string[];
  // Row-level security on every table that has an org_id column.
  tables: TableSecurity[];
  // SECURITY DEFINER functions stockroom_app may EXECUTE. Must be empty.
  definerFunctions: string[];
  // Views stockroom_app may read that are NOT security_invoker. Must be empty.
  unsafeViews: string[];
  // Materialized views stockroom_app may read. Must be empty.
  materializedViews: string[];
  // Company tables the OWNER (current_user) may TRUNCATE. Must be empty.
  ownerTruncate: string[];
}

const ATTRS = `rolname AS role, rolsuper AS superuser, rolbypassrls AS bypassrls, rolcreaterole AS createrole,
               rolcreatedb AS createdb, rolreplication AS replication, rolinherit AS inherit, rolcanlogin AS login`;

// `db` must be connected as the owner (the role that runs migrations).
export async function roleReport(db: Client): Promise<RoleReport> {
  const connector = (await db.query<RoleAttributes>(`SELECT ${ATTRS} FROM pg_roles WHERE rolname = $1`, [CONNECTOR])).rows[0] ?? null;
  const owner = (await db.query<RoleAttributes>(`SELECT ${ATTRS} FROM pg_roles WHERE rolname = current_user`)).rows[0]!;

  const memberOf = (
    await db.query<{ name: string }>(
      `SELECT g.rolname::text AS name FROM pg_auth_members m
       JOIN pg_roles g ON g.oid = m.roleid JOIN pg_roles u ON u.oid = m.member
       WHERE u.rolname = $1 ORDER BY 1`,
      [CONNECTOR],
    )
  ).rows.map((r) => r.name);

  // EFFECTIVE privileges, not just grants made to stockroom_app by name.
  // has_table_privilege (and has_schema_privilege and has_database_privilege
  // below) answer "could this role do it right now?". That counts grants made
  // directly, grants made to PUBLIC (which every role gets), and grants
  // reachable through any role it inherits from. So a SELECT granted to
  // PUBLIC on some table shows up here as a finding; the test plants exactly
  // that to prove it.
  const tablePrivileges = connector
    ? (
        await db.query<{ line: string }>(
          `SELECT n.nspname || '.' || c.relname || ': ' || p.priv AS line
           FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
           CROSS JOIN unnest(ARRAY['SELECT','INSERT','UPDATE','DELETE','TRUNCATE','REFERENCES','TRIGGER']) AS p(priv)
           WHERE c.relkind IN ('r', 'p', 'v', 'm', 'f')
             AND n.nspname NOT IN ('pg_catalog', 'information_schema') AND n.nspname NOT LIKE 'pg_%'
             AND has_table_privilege($1, c.oid, p.priv)
           ORDER BY 1`,
          [CONNECTOR],
        )
      ).rows.map((r) => r.line)
    : [];

  const columnPrivileges = connector
    ? (
        await db.query<{ line: string }>(
          `SELECT n.nspname || '.' || c.relname || '.' || a.attname || ': ' || p.priv AS line
           FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
           JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
           CROSS JOIN unnest(ARRAY['SELECT','INSERT','UPDATE','REFERENCES']) AS p(priv)
           WHERE c.relkind IN ('r', 'p', 'v', 'm', 'f')
             AND n.nspname NOT IN ('pg_catalog', 'information_schema') AND n.nspname NOT LIKE 'pg_%'
             AND NOT has_table_privilege($1, c.oid, p.priv)
             AND has_column_privilege($1, c.oid, a.attnum, p.priv)
           ORDER BY 1`,
          [CONNECTOR],
        )
      ).rows.map((r) => r.line)
    : [];

  const createInSchemas = connector
    ? (
        await db.query<{ name: string }>(
          `SELECT nspname::text AS name FROM pg_namespace
           WHERE nspname NOT IN ('pg_catalog', 'information_schema') AND nspname NOT LIKE 'pg_%'
             AND has_schema_privilege($1, oid, 'CREATE') ORDER BY 1`,
          [CONNECTOR],
        )
      ).rows.map((r) => r.name)
    : [];

  const ownsObjects = connector
    ? (
        await db.query<{ name: string }>(
          `SELECT n.nspname || '.' || c.relname AS name FROM pg_class c
           JOIN pg_namespace n ON n.oid = c.relnamespace JOIN pg_roles r ON r.oid = c.relowner
           WHERE r.rolname = $1
           UNION ALL
           SELECT nspname::text FROM pg_namespace n JOIN pg_roles r ON r.oid = n.nspowner WHERE r.rolname = $1
           ORDER BY 1`,
          [CONNECTOR],
        )
      ).rows.map((r) => r.name)
    : [];

  const databasePrivileges = connector
    ? (
        await db.query<{ priv: string }>(
          `SELECT p.priv FROM unnest(ARRAY['CONNECT','CREATE','TEMPORARY']) AS p(priv)
           WHERE has_database_privilege($1, current_database(), p.priv) ORDER BY 1`,
          [CONNECTOR],
        )
      ).rows.map((r) => r.priv)
    : [];

  // Every table with an org_id column, so a NEW company table without
  // row-level security is found too, not only the ten we know about.
  const security = await db.query<{
    tbl: string; enabled: boolean; forced: boolean;
    name: string | null; command: string | null; roles: string[] | null; permissive: boolean | null;
    using_expr: string | null; check_expr: string | null;
  }>(
    `SELECT n.nspname || '.' || c.relname AS tbl, c.relrowsecurity AS enabled, c.relforcerowsecurity AS forced,
            p.polname::text AS name,
            CASE p.polcmd WHEN '*' THEN 'ALL' WHEN 'r' THEN 'SELECT' WHEN 'a' THEN 'INSERT' WHEN 'w' THEN 'UPDATE' WHEN 'd' THEN 'DELETE' END AS command,
            CASE WHEN p.oid IS NULL THEN NULL
                 ELSE array(SELECT CASE WHEN r = 0 THEN 'PUBLIC' ELSE pg_get_userbyid(r)::text END FROM unnest(p.polroles) AS r ORDER BY 1)
            END AS roles,
            p.polpermissive AS permissive,
            pg_get_expr(p.polqual, p.polrelid) AS using_expr,
            pg_get_expr(p.polwithcheck, p.polrelid) AS check_expr
     FROM pg_class c
     JOIN pg_namespace n ON n.oid = c.relnamespace
     LEFT JOIN pg_policy p ON p.polrelid = c.oid
     WHERE c.relkind IN ('r', 'p')
       AND n.nspname NOT IN ('pg_catalog', 'information_schema') AND n.nspname NOT LIKE 'pg_%'
       AND EXISTS (SELECT 1 FROM pg_attribute a WHERE a.attrelid = c.oid AND a.attname = 'org_id' AND NOT a.attisdropped)
     ORDER BY 1, 4`,
  );
  const tables: TableSecurity[] = [];
  for (const r of security.rows) {
    let t = tables.find((x) => x.table === r.tbl);
    if (!t) tables.push((t = { table: r.tbl, enabled: r.enabled, forced: r.forced, policies: [] }));
    if (r.name) {
      t.policies.push({ name: r.name, command: r.command ?? "", roles: r.roles ?? [], permissive: r.permissive ?? true, using: r.using_expr, check: r.check_expr });
    }
  }

  // Functions in user schemas that run as their owner (prosecdef) and that
  // stockroom_app could call, including through EXECUTE granted to PUBLIC,
  // which every new function gets by default.
  const definerFunctions = connector
    ? (
        await db.query<{ name: string }>(
          `SELECT n.nspname || '.' || p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ')' AS name
           FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
           WHERE p.prosecdef
             AND n.nspname NOT IN ('pg_catalog', 'information_schema') AND n.nspname NOT LIKE 'pg_%'
             AND has_function_privilege($1, p.oid, 'EXECUTE')
           ORDER BY 1`,
          [CONNECTOR],
        )
      ).rows.map((r) => r.name)
    : [];

  // Views and materialized views stockroom_app can SELECT from. A view reads
  // its tables with its OWNER's rights unless it is security_invoker.
  const readable = connector
    ? (
        await db.query<{ name: string; kind: string; invoker: boolean }>(
          `SELECT n.nspname || '.' || c.relname AS name, c.relkind::text AS kind,
                  coalesce(EXISTS (SELECT 1 FROM unnest(c.reloptions) o
                                   WHERE lower(o) IN ('security_invoker=true', 'security_invoker=on', 'security_invoker=1', 'security_invoker=yes')), false) AS invoker
           FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
           WHERE c.relkind IN ('v', 'm')
             AND n.nspname NOT IN ('pg_catalog', 'information_schema') AND n.nspname NOT LIKE 'pg_%'
             AND has_table_privilege($1, c.oid, 'SELECT')
           ORDER BY 1`,
          [CONNECTOR],
        )
      ).rows
    : [];
  const unsafeViews = readable.filter((v) => v.kind === "v" && !v.invoker).map((v) => v.name);
  const materializedViews = readable.filter((v) => v.kind === "m").map((v) => v.name);

  // TRUNCATE skips row-level security, so the owner must not hold it either.
  const ownerTruncate = tables.length
    ? (
        await db.query<{ name: string }>(
          `SELECT t AS name FROM unnest($1::text[]) AS t WHERE has_table_privilege(current_user, t, 'TRUNCATE') ORDER BY 1`,
          [tables.map((t) => t.table)],
        )
      ).rows.map((r) => r.name)
    : [];

  return {
    connector, owner, memberOf, tablePrivileges, columnPrivileges, createInSchemas, ownsObjects, databasePrivileges,
    tables, definerFunctions, unsafeViews, materializedViews, ownerTruncate,
  };
}

// Everything wrong with the connector role, in plain words. Empty = all good.
export function connectorProblems(r: RoleReport): string[] {
  if (!r.connector) return [`${CONNECTOR} doesn't exist: run the migrations (004_connector_role.sql).`];
  const c = r.connector;
  const problems: string[] = [];
  for (const attr of ["superuser", "bypassrls", "createrole", "createdb", "replication", "inherit"] as const) {
    if (c[attr]) problems.push(`${CONNECTOR} has ${attr.toUpperCase()}`);
  }
  if (!c.login) problems.push(`${CONNECTOR} can't log in (the Worker needs LOGIN)`);
  if (r.memberOf.length) problems.push(`${CONNECTOR} is a member of: ${r.memberOf.join(", ")}`);
  const extra = r.tablePrivileges.filter((p) => !EXPECTED_TABLE_PRIVILEGES.includes(p));
  const missing = EXPECTED_TABLE_PRIVILEGES.filter((p) => !r.tablePrivileges.includes(p));
  if (extra.length) problems.push(`unexpected privileges: ${extra.join("; ")}`);
  if (missing.length) problems.push(`missing privileges: ${missing.join("; ")}`);
  const extraCols = r.columnPrivileges.filter((p) => !EXPECTED_COLUMN_PRIVILEGES.includes(p));
  const missingCols = EXPECTED_COLUMN_PRIVILEGES.filter((p) => !r.columnPrivileges.includes(p));
  if (extraCols.length) problems.push(`unexpected column privileges: ${extraCols.join("; ")}`);
  if (missingCols.length) problems.push(`missing column privileges: ${missingCols.join("; ")}`);
  if (r.createInSchemas.length) problems.push(`can CREATE in schema(s): ${r.createInSchemas.join(", ")}`);
  if (r.ownsObjects.length) problems.push(`owns: ${r.ownsObjects.join(", ")}`);
  if (r.databasePrivileges.includes("CREATE")) problems.push(`can CREATE schemas in this database`);
  return [...problems, ...rlsProblems(r)];
}

// Everything wrong with row-level security and the gaps around it.
export function rlsProblems(r: RoleReport): string[] {
  const problems: string[] = [];
  for (const name of TENANT_TABLES) {
    if (!r.tables.some((t) => t.table === name)) problems.push(`${name}: missing (or has no org_id column)`);
  }
  for (const t of r.tables) {
    if (!t.enabled) problems.push(`${t.table}: row-level security is not enabled`);
    if (!t.forced) problems.push(`${t.table}: row-level security is not forced (its owner would skip it)`);
    if (t.policies.length === 0) problems.push(`${t.table}: has no policy`);
    if (t.table === LOOKUP_POLICY.table && !t.policies.some((p) => p.name === LOOKUP_POLICY.name)) {
      problems.push(`${t.table}: is missing the ${LOOKUP_POLICY.name} policy`);
    }
    for (const p of t.policies) {
      if (
        t.table === LOOKUP_POLICY.table && p.name === LOOKUP_POLICY.name && p.command === LOOKUP_POLICY.command &&
        p.roles.join(",") === LOOKUP_POLICY.roles && p.permissive && p.using === LOOKUP_POLICY.using && p.check === null
      ) continue;
      // Policies of the same kind are OR-ed together, so ANY extra or looser
      // policy widens what a company sees. Only the exact one is allowed.
      const where = `${t.table} policy ${p.name}`;
      if (p.command !== "ALL") problems.push(`${where}: is FOR ${p.command}, expected FOR ALL`);
      if (p.roles.join(",") !== "PUBLIC") problems.push(`${where}: applies TO ${p.roles.join(", ")}, expected TO PUBLIC (every role)`);
      if (!p.permissive) problems.push(`${where}: is RESTRICTIVE, expected the one PERMISSIVE policy`);
      if (p.using !== TENANT_EXPR) problems.push(`${where}: USING is ${p.using ?? "missing"}, expected ${TENANT_EXPR}`);
      if (p.check !== TENANT_EXPR) problems.push(`${where}: WITH CHECK is ${p.check ?? "missing"}, expected ${TENANT_EXPR}`);
    }
  }
  if (r.definerFunctions.length) problems.push(`${CONNECTOR} can call SECURITY DEFINER function(s): ${r.definerFunctions.join(", ")}`);
  if (r.unsafeViews.length) problems.push(`${CONNECTOR} can read view(s) that aren't security_invoker: ${r.unsafeViews.join(", ")}`);
  if (r.materializedViews.length) problems.push(`${CONNECTOR} can read materialized view(s): ${r.materializedViews.join(", ")}`);
  if (r.ownerTruncate.length) problems.push(`the owner (${r.owner.role}) can TRUNCATE: ${r.ownerTruncate.join(", ")}`);
  return problems;
}
