Live /mcp URL: not deployed yet (instruction 8)

# Step 07: Multi-tenant Architecture

## Instruction 4: tenant router and a dedicated database (2026-12-10)

### Who did what

- **Claude:** wrote the tenant router in `src/db.ts` and its lookup in
  `src/identity.ts` (an unregistered company gets 403, and a missing binding
  gets 503, with no fallback to the shared database). Also wrote migration
  `006_tenants.sql`, the scripts `db:migrate:all`, `db:status:all` and
  `db:set-tier`, the tests (`test/router.test.ts`, `test/node/tenants.test.ts`
  and updates to the existing suites) and the `wrangler.jsonc` binding
  `HYPERDRIVE_TENANT_ENTERPRISE`, with its id. In the first test run, Claude
  found and fixed a real bug: a NULL `db_binding` passed the CHECK constraint,
  because a CHECK whose condition is NULL passes. 006 had not reached Neon yet.
  Final run: 381 of 381 tests passed, and the typecheck was clean.
- **Me:** created the Neon project `learn-mcp-step-07-enterprise` (production
  and dev branches) and saved its owner strings in git-ignored files. I ran
  the status checks and migrations on all four databases: step-07-dev got 006,
  enterprise dev got 001 to 006, then, after a separate approval, step-07 got
  006 and enterprise prod got 001 to 006. I set the `stockroom_app` passwords
  on both enterprise branches, ran the role checks (PASS on all), created the
  Hyperdrive config `learn-mcp-step-07-enterprise-prod` (caching disabled), and
  registered the local test companies: my own company as `shared`, and a second
  test company, seeded into enterprise dev first, as `dedicated` through
  `HYPERDRIVE_TENANT_ENTERPRISE`.

### Mix-ups (recorded honestly)

- **`stockroom_app` had no password on enterprise dev.** Neon's "Reset
  password" refused, because migration 004 creates the role without a
  password on purpose. I set the first password with `ALTER ROLE` in the SQL
  Editor, the same way as in step 06.
- **The second `.env` line took several tries.** First I pasted the `ALTER
  ROLE` statement itself, which put a password in plain text in `.env` and
  into Claude's check output. Then I pasted the template with its `...`
  placeholders, then an owner (`neondb_owner`) string without the variable
  name, then a string with the host left as `HOST`. Claude checked each try
  without printing the secret, and told me what was wrong. The final line
  is correct: `stockroom_app`, direct, on the enterprise dev endpoint. It uses
  a different password from the one that was exposed. `.env` is git-ignored,
  so none of this was committed.
- **The local sign-up showed "Not Found" at first.** The MCP Inspector kept
  disconnecting, and the browser opened `/` instead of `/sign-in`. Typing the
  full URL `http://localhost:8787/sign-in` fixed it.
- **`hyperdrive get` failed** because I gave it the name instead of the id.
  `wrangler hyperdrive list` confirmed both configs.

## Instruction 5: company settings, invitations and removal (2026-12-10)

### Who did what

- **Claude:** wrote migration `007_company_settings.sql` (forced RLS, with no
  DELETE for the app role), `src/settings.ts` and `src/company.ts`, and the
  five tools `list_my_companies`, `get_company_settings`,
  `update_company_settings`, `invite_member` and `remove_member`. The three
  write tools are admin-only and return a 403-style error to members. Settings
  are cached in Workers KV under `tenantKey(ctx, "settings")`, and the key is
  deleted on update. Claude also wrote the company picker (`/select-company`),
  the invitation page (`/accept-invitation`, for a signed-in user with a
  verified, matching email), the TENANCY.md known limits (no email is sent;
  settings can be stale for about a minute), the tests
  (`test/company.test.ts`, `test/node/settings.test.ts` and updates to the
  matrix, query-check and role-report checks) and the `SETTINGS_CACHE`
  binding in `wrangler.jsonc`.
- **Me:** created the KV namespace `learn-mcp-step-07-settings`, then ran the
  migration status checks and applied 007. Each step had its own approval:
  first both dev databases, then step-07 and enterprise prod. I ran the role
  checks on all four databases (PASS on all) and the tests and typecheck.

### Mix-ups (recorded honestly)

- **First test run: 11 of 439 failed.** Claude passed the tool handler's
  context to `tenantKey` instead of the tenant context (`tenantOf(ctx)`).
  The key builder rejected it, so every settings call failed with "The sales
  database didn't answer". The member-role tests failed after it, because one
  test promoted a member and never set them back. Claude fixed it in two
  places. On the rerun, both affected files passed (99 of 99), giving 439 of
  439, and the typecheck was clean.
- **Wrangler added a duplicate KV binding.** `kv namespace create` wrote a
  second binding (`learn_mcp_step_07_settings`) to `wrangler.jsonc`, pointing
  at the same namespace. Claude removed it, so `SETTINGS_CACHE` is the only
  binding, and the regenerated types confirm it.

## Reflection

**What I learned:** I learned how to build a multi-tenant MCP application using shared and dedicated databases. I gained practical experience with Neon branches, Cloudflare Hyperdrive, database roles, forced Row-Level Security, tenant context, and secure database routing. I also learned how to manage company settings with Cloudflare KV caching, implement membership and invitation tools, and protect company data through tenant isolation.

**What was difficult and how I handled it:** The most difficult part was configuring and verifying the four databases, their credentials, permissions, and Hyperdrive connections without mixing up environments. I also faced challenges with local authentication, company registration, and testing shared versus dedicated database routing. I handled these by following each phase carefully, checking database endpoints and role permissions, running migrations in the correct order, and fixing issues before moving forward.

**What I want to learn next:** I want to learn more about production deployment, monitoring, database performance, backup and recovery strategies, and managing tenant migrations at scale. I also want to gain more experience with production-grade authentication, email verification, and secure enterprise MCP applications.
## Instruction 6 (optional): per-company single sign-on (2026-12-10)

### Who did what

- **Claude:** read the SSO plugin's source (`@better-auth/sso` 1.7.30) and
  found that it adds a new SSO user to the company only AFTER their session
  exists, so our step 4 session hook would have given them an empty personal
  company. Claude wrote the fix (the session hook puts an SSO user in the
  IdP's company as a member, with no personal company), the plugin setup
  (OIDC only, every provider tied to one company, only that company's admin
  can link it, IdP origins limited to `SSO_IDP_ORIGINS`), D1 migration
  `0002_sso_provider.sql`, the SSO option on `/sign-in`, the `/sso-setup` and
  `/sso-result` pages, and a fake identity provider (`test/fake-idp.ts`)
  with 17 tests in `test/sso.test.ts`. Claude also wrote TENANCY.md's
  "Single sign-on per company" section: how it differs from step 4, what
  happens to someone in two companies, and the limits. Claude ran the full
  suite in a copy of the step first (457 of 457).
- **Me:** chose to test with a fake IdP only (no real Okta or Entra
  account), installed the plugin, and ran the typecheck, the full test suite
  (457 of 457 on my machine) and the local D1 migration. I predicted that an
  existing password account would not be merged with an IdP sign-in by
  email, and the "account not linked" test confirms it.

### Honest notes

- **Claude's mistake from instruction 4, found here:** since instruction 4,
  `wrangler.jsonc` gave the `HYPERDRIVE` binding the ENTERPRISE config's id
  (`e15f…`) instead of step 07's own (`51ff…`). Once deployed, every shared
  company would have used the enterprise database. Nothing was deployed, so
  no data went anywhere. It was in two of my commits. Claude fixed it and
  added a test that fails if two Hyperdrive bindings ever share an id. The
  other tests couldn't catch it, because they use local connection strings.
- **Not tried with a real IdP.** SSO is off (`SSO_IDP_ORIGINS` is empty)
  until a real, vetted IdP is listed. The D1 migration on Cloudflare waits
  for the deploy (instruction 8).
- On my Windows machine the test run prints `db_connection ... error` lines
  (a Postgres socket error as connections close). Every test still passed,
  and Claude's Linux run shows none. Still to look into.
