Live /mcp URL: https://learn-mcp-step-06.asadsharif.workers.dev/mcp (deployed 2026-12-09, version d548585b; production branch step-06 via Hyperdrive learn-mcp-step-06-prod)

# Step 06: Production Data Tools on Neon

## Instruction 3: Hyperdrive, branches and a least-privilege role

### Neon branch mix-up (recorded honestly)

- **What went wrong.** The first Step 06 branches were created from the
  `production` root branch instead of from `step-05`. `step-06` was a sibling
  of `step-05`, not its child, so it was completely empty: no tables, no
  migration ledger, no data. `step-06-dev` was created from that empty `step-06`.
- **How it showed up.** Migration 004 was approved for the dev branch only.
  When Claude ran `npm run db:migrate` on that first `step-06-dev`
  (endpoint `ep-bold-credit…`), it reported "4 applied, 0 already applied"
  instead of the expected "1 applied, 3 already applied". The dev branch had
  no Step 05 schema, so 001 to 004 all ran there. Claude didn't check the
  branch's migration ledger before running, which would have caught this
  earlier. A read-only inspection afterwards confirmed that `step-06` was
  empty and that `step-06-dev` held only the demo company.
- **The fix.** I created replacement branches in the Neon console, at first
  under temporary names with a `-fixed` suffix: the production branch
  **from `step-05`**, and the development branch **from that production
  branch**. I pasted their owner connection strings into
  `.dev.vars.step-06` and `.dev.vars.step-06-dev` (both git-ignored).
- **Verified.** Before migrating, a read-only check of the new development
  branch showed migrations 001 to 003 already recorded with step-05's own
  timestamps (2026-12-09 12:32 UTC), and all three companies' Step 05 data.
  Migration 004 then ran there with "1 applied, 3 already applied", and
  `npm run db:check-role` passed.
- **Renames complete.** The replacement branches now carry the step's real
  names: `step-06` (production, endpoint `ep-misty-cherry…`, child of
  `step-05`) and `step-06-dev` (development, endpoint `ep-autumn-bird…`,
  child of `step-06`). The temporary `-fixed` names are no longer in use.
  Apart from "What went wrong" and "How it showed up", which describe the
  original, wrongly created branches, every mention of `step-06` and `step-06-dev` in these
  notes means the corrected branches. Renaming kept the endpoints, so the env
  files and the Hyperdrive config still point at the right branches.
- **The original branches still exist** (checked in the Neon console on
  2026-12-09). They aren't deleted, and nothing in this step uses them. Tell
  the four branches apart by endpoint ID, not by name:

  | Role | Endpoint ID | Parent | Status |
  | --- | --- | --- | --- |
  | Production `step-06` (correct) | `ep-misty-cherry-bdka8zdb` | `step-05` | In use; migrations 001 to 003 only, 004 pending |
  | Development `step-06-dev` (correct) | `ep-autumn-bird-bdn79dbe` | `step-06` | In use; migrations 001 to 004, `stockroom_app`, Hyperdrive target |
  | Old incorrect step-06 | `ep-rapid-feather-bdwurape` | `production` (empty root) | Still exists, unused, empty |
  | Old incorrect step-06-dev | `ep-bold-credit-bd8vtxil` | old `ep-rapid-feather…` | Still exists, unused; demo data and 001 to 004 from the mistaken run |

### Where things stand

- **Connector role `stockroom_app`** (migration 004) exists on
  `step-06-dev` only. It has no BYPASSRLS, no superuser or other
  elevated attributes, and no memberships. It has SELECT on the five
  business tables and `staging.flat_sales`, and INSERT on `orders` and
  `order_items` only.
- **The owner `neondb_owner` has BYPASSRLS on Neon.** So FORCE ROW LEVEL
  SECURITY can't hold it. Its scripts must still set the company, and the
  Worker must never use it.
- **Hyperdrive `learn-mcp-step-06-neon`** (id
  `f79d86df5a5945109ed0349015653ed9`, query caching disabled) currently
  targets the **development branch `step-06-dev`**, direct host, as
  `stockroom_app`. It does **not** point at production yet.
- **Still pending, each with its own approval:**
  1. migration 004 on the production branch `step-06` (it still has
     only 001 to 003 and no `stockroom_app`)
  2. a `stockroom_app` password on production
  3. a Hyperdrive config for production, or this one repointed
  4. deployment of `learn-mcp-step-06` (never deployed so far)

### Who did what

- **Claude:** Implemented migration 004, connector-role tests and `db:check-role`. Updated the Worker to use the HYPERDRIVE binding and verified Wrangler's local environment-variable behavior. Ran the approved migrations on the development branches, performed security and data checks, created the Hyperdrive configuration, updated its ID in `wrangler.jsonc`, and reviewed the implementation and Git changes.
- **Me:** Created and corrected the Neon branches, saved the owner connection strings in the local environment files, executed the SQL to initialize the `stockroom_app` password, and saved its direct connection string in `.env`. I inspected the GitHub Desktop diff and explicitly approved the remote operations.
- **Shared responsibility:** Claude handled implementation and technical verification; I handled account-level actions and approvals. Production migration and deployment have not been approved.

## Instruction 6: row-level security

Done locally on the Docker test database only. Nothing has run on Neon yet
(see "Neon: still pending" below). Instructions 4 and 5 (`list_orders`,
`get_sales_summary`, `create_order`) aren't built yet, so this covers the
four tools that exist: `describe_schema`, `answer_business_question`,
`compare_designs` and `list_company_members` (D1, not Postgres).

### What changed

- **Migration `005_row_level_security.sql`.** On all eight company tables
  (`customers`, `categories`, `products`, `orders`, `order_items`,
  `staging.flat_sales`, `staging.sales_lines_1nf`,
  `staging.cleanup_decisions`): ENABLE and FORCE row level security, and
  one policy `tenant_isolation` FOR ALL, TO PUBLIC (every role, not only
  `stockroom_app`), with `USING (org_id = current_setting('app.tenant_id',
  true))` and the same `WITH CHECK`. With no company set, nothing is
  visible and nothing can be written. It also revokes TRUNCATE on those
  tables from PUBLIC, `stockroom_app` and the owner.
- **`forTenant(ctx, fn)`** in `src/db.ts`, the only way a tool reaches
  Postgres. It takes the company from the verified token (`identityOf`),
  opens a transaction, runs `SELECT set_config('app.tenant_id', $1, true)`
  with the company as a parameter, runs the tool's queries and commits.
  Any error rolls it all back. The old `withDb` is gone and the
  connection helper isn't exported, so a tool can't query outside it. All
  three Postgres tools use it, `describe_schema` included. The
  transaction code itself lives in `src/tenant.ts` (`setTenant`,
  `inTenantTransaction`), with no Workers-only imports, so the scripts and
  Node tests run the very same code.
- **Owner scripts set the company.** `scripts/seed.ts` now works in two
  halves of ONE transaction. It reads the demo rows as the demo company,
  then switches to the target company and inserts them. A transaction is
  one company at a time, so no query ever sees both. Dates now pass
  through as text, so time zones can't shift them. Migrations 001 to 003
  loaded their data before 005 existed. Any later data migration must set
  the company the same way, as the header of 005 says.
- **Logs and errors carry no rows.** `src/log.ts` writes one JSON line:
  event, tool, company, outcome and error code (SQLSTATE). It never logs
  the error object, whose `detail` can quote a row ("Failing row contains
  (...)") and whose message can quote SQL. The model only ever gets the
  generic "The sales database didn't answer" message.
- **The role check** (`scripts/role-report.ts`, `npm run db:check-role`)
  now also fails on:
  - any table with an `org_id` column (found automatically, so a new
    table counts) that isn't ENABLED and FORCED
  - any policy on such a table other than the exact `tenant_isolation`:
    FOR ALL, TO PUBLIC, PERMISSIVE, exact USING and exact WITH CHECK
  - a SECURITY DEFINER function `stockroom_app` can EXECUTE (PUBLIC gets
    EXECUTE by default)
  - a view it can read that isn't `security_invoker`
  - any materialized view it can read
  - the owner holding TRUNCATE on a company table
- **"Not found" replies:** no tool takes a row ID yet, so there's no "not
  found" reply to make identical. A test in the tools matrix fails as soon
  as any tool gets an input ending in `id` or `_number`. That's the
  reminder to add the identical-reply test (another company's ID versus
  an ID that exists nowhere) with `list_orders` and `create_order`.

### Test setup change: a Docker owner that row-level security holds

Until now, the Docker tests migrated and seeded as the container's
superuser. A superuser skips row-level security even when it's FORCED, so
FORCE would never have been tested. Global setup now creates
`stockroom_owner` (LOGIN, CREATEROLE, **no** BYPASSRLS, not superuser).
`step06_test` and every fresh test database are owned by it, and it runs
the migrations, like `neondb_owner` on Neon but without the bypass. The
superuser `test` is kept for two jobs: planting role attributes in tests,
and acting as "a role that bypasses row-level security" for the query
check. All test passwords are fixed test-only values that open only the
local container.

### Security decisions

- **The policy is TO PUBLIC, not TO stockroom_app.** With FORCE, the
  owner is held too. A connector-only policy would leave the owner with
  no policy at all, which means it sees nothing.
- **On Neon, `neondb_owner` has BYPASSRLS**, so FORCE can't hold it there.
  The seed still sets the company, so it behaves the same everywhere, and
  the Worker never uses the owner. The Docker tests use an owner without
  the bypass, to prove the scripts don't depend on it.
- **The tools keep `WHERE org_id = $1`.** Row-level security is the safety
  net, not the only filter. The query check enforces this.
- **No default-privilege change for functions.** Revoking EXECUTE from
  PUBLIC by default would also block functions that a later step's
  extension adds (pgvector in step 8). The role check catches any
  SECURITY DEFINER function in reach instead.
- **The owner gives up TRUNCATE on its own tables.** An owner could grant
  it back to itself, so the role check fails if it ever does.
- **Timing differences** between "another company's row" and "no row"
  (lesson 19.10, gap 7) are accepted at this size and not tested.

### Tests

`npm test`: **13 files, 253 tests, all passing.** That's 165 more than the
88 before this instruction. `npm run typecheck` passes. New files:

| File | What it proves |
| --- | --- |
| `test/node/row-level-security.test.ts` | Catalog: all eight tables ENABLED and FORCED with the exact policy. It plants each gap in a rolled-back transaction and shows the check fails on it: a table not forced or not enabled, WITH CHECK true, an extra SELECT policy, a policy only for the connector, a new table without RLS, a SECURITY DEFINER function, a view that isn't security_invoker, a materialized view, and the owner taking TRUNCATE back. Behaviour: with no company set, both roles see 0 rows in all eight tables. The setting is gone after COMMIT. A non-invoker view really leaks. Neither role can TRUNCATE. |
| `test/node/data-matrix.test.ts` | The tables half of the data matrix (lesson 19.12). Both roles × eight tables act as company ALPHA, with BRAVO as the other company. Cells: no company set sees 0; reads see exactly ALPHA's rows; inserting a BRAVO row is refused; inserting ALPHA's row works where the role may insert; UPDATE and DELETE of BRAVO touch 0 rows; moving a row to BRAVO is refused. Plus one connection switching between ALPHA and BRAVO 100 times. |
| `test/data-matrix.test.ts` | The tools half, through `/mcp`. It acts as alice (a demo copy) and as bob (rows marked "Marker"). Every question, every comparison, `describe_schema` and `list_company_members` must show the caller's own data and nothing of the other company's. The tool list must equal the tools the matrix covers. |
| `test/node/query-check.test.ts` | The query check. It runs every question and comparison once normally (as `stockroom_app`, company set) and once as the superuser, which skips row-level security, then requires the same answer. A query without its own `org_id` filter picks up the other companies' rows and differs. |
| `test/node/log.test.ts` | A Postgres error carrying a row in `detail`, SQL in its message and a connection string becomes a log line with only the event, tool, company, outcome and SQLSTATE. |

Changed: `db.test.ts`, which now tests `forTenant`: company set, one
transaction, refuses a call with no identity, rolls back on error. Also
`seed.test.ts`, which runs as the held owner, checks dates exactly, and
checks that the owner sees nothing with no company set.
`connector-role.test.ts` uses the superuser only to plant BYPASSRLS, which
an owner can't grant. `sales.test.ts` reads its expected answers as the
demo company.

### The three planted bugs: which check catches which

Each bug was planted on its own, the full suite was run, and the bug was
removed (`grep PLANTED` finds nothing). Claude did the planting and the
runs.

| Planted bug | Data matrix | Query check | Role check | Result |
| --- | --- | --- | --- | --- |
| **1. `WITH CHECK (true)` on `orders`** (added to the end of 005) | **Caught**: "as ALPHA, can't insert a row for BRAVO" on `public.orders` failed for both `stockroom_app` and `stockroom_owner` | not run on this (the queries are fine) | **Caught**: the catalog tests failed with "WITH CHECK is true, expected ..." | 7 failed / 246 passed |
| **2. A query outside `forTenant`**: `compare_designs` called through the raw connection with no company set | **Caught**: all three comparisons failed "shows the caller's own data" for both alice and bob (8 tests), because with no company set row-level security hides everything | passes (the SQL itself still filters by company) | passes | 11 failed (8 matrix + 3 in `sales.test.ts`) |
| **3. No `org_id` in a tool query's WHERE**: the `compare_designs` customers query became `SELECT name, city FROM customers ORDER BY name` | **Missed**: every matrix test passed, both halves. Row-level security still hid the other company's customers, so every answer looked right. | **Caught**: "compare_designs customer_cities filters by company itself" failed. Without the policies, the query returned every company's customers. | passes | 1 failed / 252 passed |

Why each check catches what it does:
- **Bug 1 is a policy bug.** Reads still look right, because USING is
  unchanged. Only a write of another company's row shows it, which is
  what the matrix's "insert BRAVO's row" cell tries. Writing a moved row
  as an UPDATE was still refused, because an UPDATE whose WHERE reads the
  row also checks the new row against USING. So the INSERT cell is what
  catches it. The role check also sees the policy text.
- **Bug 2 is a missing company.** The query runs with no
  `app.tenant_id`, so the policies show nothing. That's the safe way to
  fail: no leak, just empty answers. The matrix catches it because it
  requires each company to see its OWN data, not only "nothing foreign".
- **Bug 3 is a missing filter that the safety net hides.** As long as
  the policies are on, it leaks nothing, so no test that goes through
  row-level security can see it. It becomes a leak the moment the net is
  gone: an owner with BYPASSRLS, as on Neon, a copied script, or a
  dropped policy. Only the query check, which removes the net on
  purpose, catches it.

### Neon: still pending (needs your approval)

Nothing below has run. The plan for `step-06-dev` (endpoint
`ep-autumn-bird-bdn79dbe`) only:
1. `npm run db:status`, read-only: confirm the target is `ep-autumn-bird`
   and that 001 to 004 are applied and 005 is pending.
2. `npm run db:migrate`: apply 005 only.
3. `npm run db:check-role`, read-only: expect PASS, all eight tables
   enabled, forced and with the policy, and nothing in reach.
4. A read-only spot check as `stockroom_app` from `.env`: with no company
   set it sees 0 orders, and with your company set it sees only your
   company's rows. Counts only, no row contents.

Production `step-06` (`ep-misty-cherry-bdka8zdb`) still has only 001 to
003. It needs 004, the `stockroom_app` password, then 005, each approved
separately with instruction 7.

### Who did what (instruction 6)

- **Claude:** wrote migration 005, `forTenant` and `src/tenant.ts`, the
  safe logging, the seed rewrite, the extended role check, the Docker
  owner setup, and all the new tests. Planted the three bugs, ran the
  suite for each, removed them, and wrote this section.
- **Me:** to review the diff in GitHub Desktop and approve (or not) the
  Neon plan above.

## Instruction 4: list_orders and get_sales_summary

Built and tested locally (Docker only; nothing on Neon, nothing deployed).

- **`list_orders`** (read-only): the company's orders, newest first, one
  page at a time. Each order shows its number, date, customer, city, line
  count, units and total. Filters:
  - `from` and `to` (dates, inclusive; a back-to-front range gets a clear
    error);
  - `customer` (part of the name or email, any case);
  - `product` (orders that include a matching product).

  `%` and `_` typed in a filter match themselves, not "anything". `limit`
  is 1 to 50 (default 20).
- **Cursor pagination** is keyset, not OFFSET. The cursor holds the last
  order's date and ID, and the next page starts strictly after them
  (`order_date DESC, order_id DESC`, an indexed range scan however deep
  you page). It's opaque base64url text with a strictly checked shape, so
  a damaged or invented cursor gets "call again without a cursor". A
  forged cursor can only move the starting point inside the caller's own
  company. **Its limit:** each page is read on its own, not from one
  snapshot. Orders may carry past dates, so an order added while you page
  with an older date than the cursor shows up on a later page, and one
  dated newer is missed until a fresh first page. The tool description
  tells the model this. A snapshot ("as of" time in the cursor) would be
  a separate change, not made here.
- **`get_sales_summary`** (read-only): totals by `month` (oldest first),
  `product` or `customer` (highest revenue first), with an optional date
  range. It returns `limit` groups (1 to 50, default 12), `totalGroups`,
  and the overall orders and revenue for the range. It reuses the
  joins, sums and ordering of `monthly_revenue`, `top_products` and
  `best_customers`, with a date range added. With no range, a test proves
  its groups equal those three questions' rows exactly.
- **Context size:** at most 50 orders or 50 groups per call, a few short
  fields each, and a one-line text summary per row.
- **Isolation:** both tools run inside `forTenant`, and every query filters
  on `org_id = $1`.
  - The tools data matrix now covers all six tools.
  - Filtering by the other company's customer or product name finds
    nothing.
  - The query check runs `list_orders` with each filter and on a second
    page, and `get_sales_summary` by each grouping, as a role that
    bypasses row-level security. All give the same answers.

Also on disk from the review just before this instruction (requested,
then stopped mid-way). They now pass with everything else:
- `scripts/migrate.ts`, `check-role.ts`, `seed-my-company.ts` and the
  migration runner print an error code only, never the error object.
- A foreign-key test in `test/node/data-matrix.test.ts`: an ALPHA order
  pointing at a BRAVO customer, an ALPHA line pointing at a BRAVO product,
  and an ALPHA product in a BRAVO category are all refused by the
  company-scoped foreign keys.

The concurrency test and the tool-level logging test from that review were
dropped when we went back to the README's seven instructions.

**Tests:** `npm test` gives 14 files and 292 tests, all passing (the new
`test/orders.test.ts` has 17). `npm run typecheck` passes.

## Instruction 5: create_order

Built and tested locally (Docker only; nothing on Neon, nothing deployed).

- **Input** (Zod, strict):
  - `order_number`: 1 to 30 letters, digits or hyphens, e.g. `SO-2101`.
  - `order_date`: optional, a real date between 2000-01-01 and today;
    defaults to today.
  - `customer_email`: a valid email.
  - `items`: 1 to 20 lines of `{ product, quantity }`, quantity a whole
    number from 1 to 1000, each product listed once.

  No IDs and **no price**: a `unit_price` sent by the model is dropped.
- **One transaction.** The tool runs inside `forTenant`, so it's one
  transaction with the company set, and the order and all its lines are
  saved together or not at all.
- **Lookups stay inside the company.** The customer is looked up by email
  and the products by name (any case), both with `org_id = $1` and under
  row-level security.
- **Price copied at sale time.** Each line's `unit_price` is copied from
  the product's current `list_price` in SQL, as designed in step 5. A test
  raises the list price afterwards and checks the order keeps the price
  paid.
- **Annotations:** `readOnlyHint: false`, `destructiveHint: false` (it
  only adds), `idempotentHint: true` (a repeat with the same order number
  is refused, so a retry can't create it twice), `openWorldHint: false`.
- **Clear, recoverable errors**, each saying "nothing was created" and what
  to do next:
  - unknown customer;
  - unknown product(s), named;
  - order number already used (with "if this was a retry, the first
    attempt worked");
  - a product listed twice ("add the quantities together");
  - bad date, email, quantity or number of lines.
- **Isolation:** another company's customer or product gets word for word
  the same reply as one that exists nowhere (lesson 19.10). Another
  company's order number is free to use, because the key is
  `(org_id, order_number)`, so it reveals nothing.
  - The tools data matrix now covers all seven tools. Its ID-input guard
    allows exactly one input, `create_order.order_number`, with the reason
    in a comment.
  - The query check runs `create_order` as the superuser with no safety
    net, while both companies hold the same emails and product names. It
    proves every written row, and every row it points at, belongs to the
    caller's company. Each run is rolled back.

**Tests:** `npm test` gives 15 files and 315 tests, all passing (the new
`test/create-order.test.ts` has 18). `npm run typecheck` passes.

**Not done here (on purpose):** there's no confirmation step before the
write. Elicitation confirmations come in step 16; for now the tool
description tells the model to call it only after the user has confirmed
the details.

## Instruction 7: production, deploy and client testing

Done (each phase approved separately):
- step-06-dev (`ep-autumn-bird`): migration 005 applied; `db:check-role`
  PASS; count check as `stockroom_app`: 0 rows with no company set.
- Production step-06 (`ep-misty-cherry`): migrations 004 and 005 applied;
  `db:check-role:step-06` PASS.
- New Hyperdrive config `learn-mcp-step-06-prod` (`7e03c0a6…`, created by
  me, Asad): production direct host, user `stockroom_app`, caching off.
  `wrangler.jsonc` binds it. The dev config `f79d86df…` isn't bound.
- D1 `learn-mcp-step-06-auth` (remote): Better Auth migration applied.
  `BETTER_AUTH_SECRET` set by me with `wrangler secret put`.
- Deployed by me (`npm run deploy`, version `d548585b`). `/mcp` without a
  token answers 401 with OAuth metadata.
- My company seeded on production. Its counts match the demo company: 125
  orders, 249 lines, Rs 839,290.00.

Client testing:
- **Claude testing: complete (done by me, Asad).** All six prompts passed
  in Claude:
  - 5 most recent orders;
  - next page, with no repeats;
  - saffron in March 2026;
  - sales by month and the top 3 customers;
  - `create_order` SO-9101 at list prices (Rs 2,170);
  - the repeat refused as "already exists".

  `claude.png` shows the paging and the created order.
- **Hyperdrive confirmed (Cloudflare dashboard, `learn-mcp-step-06-prod`
  metrics, after the Claude tests):** 57 queries, 11.26 kB uncached, 0 B
  cached, 0 errors, 18 ms latency. The dev config `f79d86df…` showed no new
  testing traffic.
- **ChatGPT connector testing: blocked by current plan availability.** On
  my current ChatGPT Free plan, the custom connector option isn't
  available, as in the earlier steps.
- **chatgpt.png: not available.** It isn't created and isn't marked
  complete.

## Reflection

**What I learned:** I learned how Neon branches, Cloudflare Hyperdrive, database roles, and Row-Level Security work together to protect tenant data. I also learned how to build and test secure MCP tools.

**What was difficult and how I handled it:** The most difficult part was fixing the Neon branch setup and verifying that the Worker used the correct database branch. I checked the branch endpoints and tested the setup before proceeding.

**What I want to learn next:** I want to learn more about production monitoring, database performance, and deploying secure MCP applications.
