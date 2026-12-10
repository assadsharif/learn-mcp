Live /mcp URL: https://learn-mcp-step-07.asadsharif.workers.dev/mcp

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

## Instruction 7: cross-tenant test suite (2026-12-10)

### Who did what

- **Claude:** listed every tool, resource, prompt and KV key, then wrote
  `test/tenancy/`. It has two companies: A on the shared tier, and B on the
  dedicated tier, with decoy rows under B's ID planted in the shared
  database. The 72 tests act as A and try to reach B in these ways:
  - all 12 tools, with B's IDs slipped into the arguments
  - guessed order numbers, customers and products
  - guessed resource URIs and prompt names
  - KV keys, including B's settings planted in the cache
  - `SELECT` and `UPDATE` with no WHERE clause, on all 10 company tables,
    in both databases, and with no company set at all
  - switching to B
  - after removal and after demotion

  Claude also bound the `list_orders` page cursor to the company and person
  it was given to (`src/cursor.ts`, HMAC-signed), because an unbound cursor
  was the one gap found in the listing. Claude wrote the results table in
  TENANCY.md and ran the full suite in a copy of the step first (529 of 529).
- **Me:** approved the plan and the cursor change, then ran the typecheck
  (clean) and the full suite on my machine. Before running it, I predicted
  that deleting the RLS policy on `orders` would turn the shared-database
  `orders` test red. I also explained that the decoys matter because an
  empty result only proves something when B's rows were really there to
  leak. Claude confirmed both.

### Results

- **Cross-tenant suite: 72 of 72 attempts blocked.** Details and test names
  are in TENANCY.md, "Cross-tenant test results".
- **Full suite on my machine: 528 of 529.** The one failure was a
  30-second timeout in an instruction 4 test ("stops at the first database
  that fails"). It drops and creates real databases while 24 other files
  hit the same Docker Postgres. Run alone, it passed in 2.3 s (16 of 16 in
  `test/node/tenants.test.ts`). This is a timeout under load, not a leak.

### Honest notes

- **The suite is local only.** It runs on Docker Postgres and the Workers
  runtime in Vitest, not against the deployed Worker, Neon or real
  Hyperdrive. Instruction 8 checks the deployed server by hand.
- **No notes or resources in this step,** so the URI attempts can only show
  that guessed URIs reach nothing.
- **The `db_connection ... error` lines on Windows:** while writing this
  suite, Claude found the likely cause. Closing a Postgres connection in
  the Workers runtime makes pg report an "error" as the socket shuts, and
  `src/db.ts` logs it. In Claude's copy, a raw test connection with no
  listener raised two "socket has been closed" errors until a listener was
  added. Likely harmless, but not proven on my machine.

## Instruction 8: deploy and test in Claude (2026-12-10 / 11)

Live: https://learn-mcp-step-07.asadsharif.workers.dev/mcp (final version
`8fe12bfd`).

### Who did what

- **Claude:**
  - added a `db_route` log line: one per Neon query, giving the company,
    the tier and the binding name, never a connection string; with a test
  - wrote the deploy plan, every command and the test script
  - fixed the sign-in and consent wording, which still said "notes" (a
    step 4 leftover, Claude's miss)
  - gave the slow `migrateEvery` test group 120 s instead of 30 s
- **Me:**
  - approved and ran every remote action
  - ran every test in claude.ai, checked Neon in the SQL Editor, and read
    Workers Logs and `wrangler tail`
  - typecheck clean, and the full suite at 530 of 530

### Deploy record (each remote step approved separately)

1. D1 migration `0002_sso_provider.sql` applied remotely, the Worker
   deployed, and a fresh `BETTER_AUTH_SECRET` piped straight into
   `wrangler secret put` (never shown).
2. Company A (`JEkI…`) registered `shared` and seeded on the step-07
   branch (`ep-empty-lab`).
3. Company B (`mHxl…`) seeded on the enterprise project
   (`ep-weathered-dew`), then registered `dedicated` through
   `HYPERDRIVE_TENANT_ENTERPRISE`. The `tenants` row lives in the shared
   database.
4. User B's email marked verified by hand in D1, so B could accept an
   invitation. It is my own test inbox, and there is no email service yet.

### Results in Claude (claude.ai)

| Check | Result | Evidence |
| --- | --- | --- |
| A new company that isn't registered | Refused on every `/mcp` call (`tenant_lookup … not_registered`), so Claude couldn't connect: fail closed | tail |
| Which database each company reached | A: `shared` / `HYPERDRIVE`; B: `dedicated` / `HYPERDRIVE_TENANT_ENTERPRISE`, both in one tail | tail screenshot |
| Same thing, seen from Neon | step-07 `orders` has A and no B; enterprise `orders` has B and no A; `tenants` has A shared and B dedicated | SQL Editor screenshots |
| List orders as A and as B | Each sees only its own orders | screenshots |
| The other company's order by number | A can't find BRAVO-7001, and B can't find ALPHA-7001 | screenshots |
| Change settings as admin | A changed USD to EUR; B stayed USD | screenshots |
| Change settings as a member | Server refused: `Forbidden (403): only company admins can change company settings` | screenshot |
| Accept an invitation with an unverified email | Refused | screenshot |
| A user in two companies on the deployed server | The picker listed both. Picked A (member), then B (admin), then A again: no loop | screenshots |

**ChatGPT:** not tested. Custom MCP connectors aren't available on my
ChatGPT Free plan, so there is no `chatgpt.png` evidence for this step.

### Mistakes and findings (recorded honestly)

- **Wrong connector answered.** My first "3 most recent orders" as A was
  answered by an older connector (Asadsharif MCP), which also has
  `list_orders`. Step 7's logs had no `db_route` line for it, which is
  how we caught it. After that, only Stockroom step 07 was switched on.
- **One connector, one identity.** claude.ai keeps one connection per
  connector per Claude account. A private window only changes who signs
  in at Connect time. So A and B were tested one after the other by
  disconnecting and reconnecting.
- **Consent text said "notes"** (Claude's leftover from step 4). Fixed and
  redeployed.
- **I deployed that wording fix before the suite was fully green.** The
  one failure was the timeout below, and only page text changed.
- **Flaky test.** "stops at the first database that fails" timed out at
  30 s twice under a full run on Docker for Windows, but passed alone in
  2.3 s. Its group now has 120 s. After that: 530 of 530.
- **The settings change was blocked by claude.ai first.** That "Didn't
  run" proved nothing about the server. After I allowed the tool, the
  server returned its own 403.
- **Tool-design gap:** `list_orders` returns no customer email or product
  names, so Claude couldn't fill in `create_order` from the tools alone.
  I had to give it the email and product.
- **Currency:** the default is USD, but the demo amounts are rupees, and
  Claude flagged the mismatch. Order dates use the database's UTC date.
- **Leftover rows:** step-07 still holds orders for three old company IDs
  from steps 5 and 6 (one is the literal `YOUR_COMPANY_ID`). They aren't
  in `tenants`, so nobody can reach them. Left in place; deleting them is
  a later decision.
- The `db_connection … unknown` lines appear in production too, one per
  closed connection. Harmless, as found in instruction 7.
- **Screenshots and wrap-up (Claude and me):** I took the screenshots; Claude
  stitched `claude.png` from them and I cropped `neon-routing.png` myself.
  My reflection lines first went into the step's `README.md` by mistake;
  Claude restored README.md to the committed version with my approval.
- **Claude's slip:** Claude's `git status` check in my clone left a stale
  `.git/index.lock`, which blocked my first commit. I deleted the lock in
  PowerShell and committed again. Claude now reads git without touching
  the index.

## Reflection

1. What I learned: Multi-tenancy, database routing, RLS aur defence in depth.
2. What was difficult: Neon/Hyperdrive configuration aur A/B identity isolation; logs aur SQL se issues resolve kiye.
3. What I'll learn next: Production-grade authentication, authorization aur secure MCP architecture.
