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
