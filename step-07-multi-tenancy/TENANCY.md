# TENANCY.md: how Stockroom keeps companies apart

Decision record for step 07. Written 2026-12-10, before any step 07 code
changed. The test results section is filled in at instruction 7.

## The ask

Stockroom is signing many small distributors on a shared plan, and one large
retailer that insists on its own database and its own sign-in. One deployment
(`learn-mcp-step-07`) must serve all of them, and no company may ever see
another's data.

## The three isolation models

| | Shared tables + RLS (pool) | A schema per company (bridge) | A database per company (silo) |
|---|---|---|---|
| **What it is** | One set of tables; every row has `org_id`; row-level security shows a transaction only the rows of the company it set | One database; each company gets its own named set of tables, chosen per connection | Each company gets its own Neon database (Neon recommends its own project: own compute, own branch history) |
| **Isolation** | Strong if every transaction sets the company. RLS blocks a query that forgot its `WHERE org_id`. Weakest point: a bug in the one helper that sets the company | Depends on the connection pointing at the right schema every time. No row-level net under a wrong `search_path` | Strongest: another company's rows aren't in the database at all. Depends on the router picking the right connection |
| **Cost** | A new company costs a few rows | A set of tables per company; one database bill | A database (and, as a Neon project, its own compute) per company. Neon notes idle projects cost very little, but each is still something to run |
| **Migrations** | Run once | Run once per company; the catalog grows with every company | Run once per company database, so a script must reach every one, or databases drift apart |
| **Noisy neighbours** | One company's heavy queries slow everyone. Contain with per-company limits | Same compute is shared, so the same problem, plus catalog strain at thousands of schemas | A spike stays inside that company's compute (separate Neon project) |
| **Backups and restore** | Point-in-time restore rolls back every company together; restoring one company means copying its rows out of a restored branch | The same: one database, one restore point for all | Restore one company without touching the others (per-project point-in-time restore) |
| **Export and deletion** | Filter by `org_id`, then check as the owner that no rows are left | Copy or drop the schema | Copy or drop the database |
| **Compliance** | Hard to promise "your data is in its own database" or "in one region" | Still one database and one region | Own database, own region if needed, own backup schedule; easy to show an auditor |

Sources: [Neon: multitenancy](https://neon.com/docs/guides/multitenancy);
book lessons [19.7](https://agentfactory.panaversity.org/building-ai-workers/business-data-and-retrieval/three-ways-to-keep-data-apart/),
[19.9](https://agentfactory.panaversity.org/building-ai-workers/business-data-and-retrieval/one-company-per-transaction/),
[19.11](https://agentfactory.panaversity.org/building-ai-workers/business-data-and-retrieval/each-companys-own-rules-and-data/),
[18.10](https://agentfactory.panaversity.org/building-ai-workers/securing-connectors/where-the-tenant-comes-from/) and
[18.12](https://agentfactory.panaversity.org/building-ai-workers/securing-connectors/what-else-carries-the-company/).

Neon itself prefers a project per customer for SaaS. The book prefers to
"start every company in shared tables" and move one only with a written
reason. Both are right for their audience: Neon's customers are often few and
large; Stockroom's are many and small.

## Decision

1. **Shared tier (default): shared tables with row-level security.** Every new
   company starts here. This is the step 6 design: `org_id` on every business
   row, RLS forced on every business table, the company set for one
   transaction with `set_config('app.tenant_id', $1, true)`, the connector role
   `stockroom_app` without `BYPASSRLS`, Hyperdrive caching off.
2. **Enterprise tier: a dedicated Neon database**, for a company with a written
   reason: a contract that requires its own database, its own region or
   backup schedule, or load that hurts the shared tier. It gets its own
   Hyperdrive config. The dedicated database runs **the same numbered
   migrations, RLS included**, and the server still sets the company per
   transaction there. Defence in depth: a router bug that sent company B to
   company A's database would still see no rows.
3. **No schema per company.** It costs nearly what a database per company
   costs to run (a migration per company), without the separate compute,
   separate restore or separate region that make a dedicated database worth
   it. Neon doesn't recommend it for SaaS either.
4. **Tools never know the tier.** One tenant router turns the tenant context
   into a database connection. No tool has an `if (tier === ...)`.
5. **The company comes only from the verified token**, chosen when the user
   connects. No tool, resource or prompt takes a company or user ID as input,
   and no tool switches company: to work in another company, the user
   reconnects.

**Where the dedicated database lives: decided 2026-12-10, a separate Neon project (option a).**
- (a) **A separate Neon project** (chosen). Matches what the enterprise
  tier promises: own compute (noisy neighbours really can't reach it), own
  point-in-time restore, own region. Costs one more project on the account.
- (b) A second database inside the `step-07` branch. Cheapest, but it shares
  the branch's compute and restore point, so it gives the retailer a separate
  database in name more than in fact.

## Where the server touches company data today, and how each gets the tenant

What the copied step 6 server does, read from `src/`:

| Place | Store | How it gets the company today | Plan for step 07 |
|---|---|---|---|
| Sign-in and connect (`src/auth.ts`) | D1 | The session's active company is the user's **first** membership; it becomes the token's `org_id` claim. Membership re-checked when a token is issued or refreshed | Done in instruction 5: a user in two or more companies picks one on `/select-company` (postLogin in `src/auth.ts`, resumed through `/oauth2/continue`, which can't loop). Instruction 8 checks it on the deployed server |
| Every `/mcp` request (`src/identity.ts`) | D1 | `protectMcp` verifies the token, reads `org_id`, re-reads the role from `member` on every request; refuses with 403 if the membership is gone | Becomes the tenant module: resolves `{ orgId, userId, role, tier }` once per request (tier from the tenants table) and hands it to every handler (instruction 3) |
| `list_company_members` | D1 | `identityOf(ctx).orgId` | Takes the tenant context; still D1 (auth data) |
| `describe_schema` | Neon | `forTenant(ctx, ...)` | Through the tenant router; a dedicated company sees its own database's schema |
| `answer_business_question` | Neon | `forTenant` + `WHERE org_id = $1` | Through the router; unchanged inside |
| `compare_designs` | Neon | `forTenant` | Through the router |
| `list_orders` | Neon | `forTenant` | Through the router. **Finding:** its `cursor` is not bound to the company or user. RLS means a cursor from company A can't show company B anything, but book rule 4 says a page handle should carry the company and person and be refused for anyone else. Planned as one of the cross-tenant tests (instruction 7); fix only if you agree |
| `get_sales_summary` | Neon | `forTenant` | Through the router |
| `create_order` | Neon | `forTenant` (writes) | Through the router; RLS `WITH CHECK` still refuses a row for another company |
| Company tools (new: `list_my_companies`, `get_company_settings`, `update_company_settings`, `invite_member`, `remove_member`) | Neon, KV, D1 | — | Tenant context only; admin-only tools check `ctx.role`; settings cached in KV under `tenantKey(ctx, "settings")` (instruction 5) |
| Resources | — | None registered in step 6 | None planned. Any later resource reads through the same tenant context, with `cacheScope: "private"` when the result depends on the caller |
| Prompts | — | None registered in step 6 | None planned |
| Workers KV | — | No KV binding in step 6 | New namespace `learn-mcp-step-07-settings` (instruction 5). Every key built only by `tenantKey(ctx, ...)` = `org:<orgId>:...` |
| Logs (`src/log.ts`) | Workers logs | `orgId` is optional; tool failures carry it, connection events don't | Every line written during a tool call carries `orgId`, `userId` and a `requestId`, never rows, SQL, tokens or inputs (book rule 6) |
| Migration and seed scripts (`scripts/`) | Neon (owner) | One database per env file | `db:migrate:all` runs the numbered migrations on every tenant database in one run (instruction 4) |
| Background work | — | None yet | `TenantEnvelope = { orgId, userId, requestId }` type now; used by queues, Workflows, tasks and events from step 11 on, re-checked when handled |
| Durable Objects | — | None yet | `tenantObjectName(ctx)` = `org:<orgId>:user:<userId>` now; used from step 11 |

## Order of work

- Instruction 3: tenant module and helpers (`tenantKey`, `tenantObjectName`,
  `TenantEnvelope`) with unit and negative tests.
- Instruction 4: tenants table, tenant router, the dedicated database, and
  migrations across every tenant database.
- Instruction 5: company settings (Neon + KV cache), members, the connect-time
  company picker.
- Instruction 6 (optional): per-company SSO.
- Instruction 7: `test/tenancy/`, two companies (one shared, one dedicated),
  every attempt to cross must fail; results recorded below.

## Known limits

- **Every company must be registered before it can use the server.** The
  tenants table (migration 006) has no default row: a company with none is
  refused ("isn't set up on Stockroom yet"), so an enterprise company whose
  row went missing can never be sent to the shared database by guesswork.
  The owner registers each company with `npm run db:set-tier`. A brand-new
  sign-up is refused until then.
- **Moving a company between tiers moves no data.** `db:set-tier` only
  changes where the router looks. Copy the company's rows to its new
  database first.
- **Invitations need a verified email, and the server sends no email.**
  `invite_member` returns a link (`/accept-invitation?id=…`) that the admin
  sends to the person themselves. The invitation can only be accepted by
  someone signed in with **that** email address, and only if the address is
  **verified** (`requireEmailVerificationOnInvitation` in `src/auth.ts`).
  Without that check, anyone could sign up with someone else's address and
  take their invitation, because a password sign-up proves nothing about the
  inbox. But this server has no email service, so a password sign-up is
  never verified, and **such a person can't accept an invitation yet**.
  Until Stockroom adds an email service (or single sign-on, instruction 6,
  whose identity provider vouches for the address), Stockroom support marks
  a person's address verified by hand, after checking it some other way:
  `npx wrangler d1 execute learn-mcp-step-07-auth --remote --command "UPDATE user SET emailVerified = 1 WHERE email = 'person@example.com'"`
  (`--local` instead of `--remote` for `wrangler dev`). Invitations last 7
  days; an expired or used one is refused.
- **Settings can be up to about a minute stale in other places.** A save
  deletes the cached copy (`org:<orgId>:settings` in Workers KV), but KV is
  eventually consistent, so another Cloudflare location may serve its old
  copy for up to about 60 seconds. Every copy also expires after 5 minutes.
  Neon always holds the saved values.
- **A connection speaks for one company for its whole life.** To work in
  another company, the user disconnects and connects again, and picks it on
  `/select-company` (shown only to someone in more than one company).
  `list_my_companies` says so; no tool switches company.
- **Removing someone takes effect on their next request, not before.** Their
  access token stays valid until it expires, but `/mcp` re-reads membership
  on every request and refuses them with 403.
- **The organization plugin's own endpoints** (`/api/auth/organization/*`)
  stay reachable by a signed-in browser session and apply the plugin's own
  role checks. The connector's tools don't use them (they write through the
  adapter and check the role themselves). Review them in step 16.

## Cross-tenant test results

To be filled in at instruction 7.
