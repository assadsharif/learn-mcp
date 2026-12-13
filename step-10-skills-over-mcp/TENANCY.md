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
| `list_orders` | Neon | `forTenant` | Through the router. Its page `cursor` is now signed (`src/cursor.ts`, HMAC with a key derived from `BETTER_AUTH_SECRET`) and bound to the company and person it was given to; anyone else, or an edited cursor, gets the same "that cursor isn't one list_orders gave out" answer (book rule 4, instruction 7) |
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
- Instruction 6 (optional): per-company SSO, done: see "Single sign-on per
  company" below. Tested with a fake identity provider only.
- Instruction 7: `test/tenancy/`, two companies (one shared, one dedicated),
  every attempt to cross must fail; done, results recorded below. Also bound
  the `list_orders` cursor to its company and person.

## Single sign-on per company (instruction 6)

**How it works.** A company's admin opens `/sso-setup`, signed in, and links
the company's own identity provider (IdP: Okta, Entra ID, Google
Workspace...) over OIDC: issuer, client ID and secret, and the staff email
domain. The page shows the callback URL to enter in the IdP
(`/api/auth/sso/callback/<short name>`). Better Auth's SSO plugin stores the
link in D1 (`ssoProvider`, migration `0002`) with the company's
`organizationId`. From then on, staff choose "Use your company's sign-in" on
`/sign-in`, type their work email, sign in at the IdP, and come back:

- A person signing in through the IdP **joins that company as a member**
  (never admin: the IdP proves who they are, not what they may do here). An
  admin can promote them with the organization's own role rules.
- They **land in that company**: the session hook in `src/auth.ts` makes it
  the session's company, and makes **no** personal company for them. (The
  plugin adds the membership only after the session is created, so without
  this, a new SSO user would have landed in an empty personal company.)
- If they were connecting Claude or ChatGPT, the flow carries on from the
  IdP to `/consent` (or the picker), and the token's `org_id` is that company.
- Everything after sign-in is unchanged: `/mcp` re-reads membership and
  role on every request, so removing an SSO member still locks them out on
  their next call.

Who can link an IdP: only an **admin of that company** (the plugin checks
the role, and our hook refuses a provider with no company), and only for an
IdP whose origin is on the server's vetted list, `SSO_IDP_ORIGINS` in
`wrangler.jsonc` (the plugin won't contact any other origin). OIDC only; SAML
is refused.

**How this differs from step 4.** Step 4's SSO prompt added the plugin so
that staff could *sign in* with a company account: the IdP answered "who is
this?", and the person then got the same thing as any new sign-up, their own
empty personal company. Nothing tied the IdP to a company, so the server
still had no idea which company they worked for. (In this fork, step 4's SSO
was never built, so this is the first SSO code.) Here the IdP is **linked to
one organization**, so it also answers "which company?": signing in through
Acme's IdP makes you a member of Acme, in Acme. The company still comes from
a verified source (the IdP the person actually signed in through, recorded
by an admin of that company), never from anything the client sends.

**Someone in two companies.** The IdP decides only the company it is linked
to; it doesn't remove other memberships. A person who is a member of Acme
(through Acme's IdP) and of another company (by invitation) signs in through
Acme's IdP, the session starts in Acme, and then, because they belong to two
companies, connecting stops at `/select-company` and they choose. The
connection speaks for the company picked there, for its whole life; to work
in the other one they reconnect. A second company's IdP would add its own
membership the same way. What does **not** happen: one person's password
account and their IdP sign-in are never merged by email (next section).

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
  Until Stockroom adds an email service, Stockroom support marks a person's
  address verified by hand, after checking it some other way (staff of a
  company with single sign-on don't need invitations: they join through the
  company's IdP):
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
- **An SSO sign-in never joins an existing password account.** The IdP's
  `email_verified` claim isn't trusted (the plugin's default), and the
  company's email domain isn't proven over DNS, so a person who already has a
  password account with the same email gets "account not linked" on
  `/sso-result` and nothing is joined. Otherwise anyone who could link an IdP
  could take over accounts by email. Joining the two would need domain
  verification (a DNS TXT record) or a hand-checked `resolveUser` rule.
  SSO users are also created with an unverified email.
- **The IdP's client secret is stored unencrypted in D1** (`ssoProvider.oidcConfig`,
  the plugin's design). D1 is reachable only by this Worker and the
  account's owner, but encrypting it is for step 16.
- **For SSO staff, the IdP decides who works there.** `remove_member` locks
  an SSO member out on their next request, as for anyone, but if they sign
  in through the company's IdP again they join again as a member. To remove
  SSO staff for good, the company removes them in its IdP (access then ends
  with employment, which is the point of SSO), and an admin removes them
  here too.
- **SSO is off until an IdP is vetted.** `SSO_IDP_ORIGINS` is empty in
  `wrangler.jsonc`. Better Auth also trusts listed origins for redirects,
  so only a company's real IdP origin goes in the list, after checking it.
- **Tested with a fake IdP only.** `test/sso.test.ts` drives the whole flow
  against `test/fake-idp.ts`, which signs real ID tokens; no real IdP
  (Okta, Entra ID) has been tried.
- **The organization plugin's own endpoints** (`/api/auth/organization/*`)
  stay reachable by a signed-in browser session and apply the plugin's own
  role checks. The connector's tools don't use them (they write through the
  adapter and check the role themselves). Review them in step 16.

## Cross-tenant test results

**Setup** (`test/tenancy/companies.ts`). Two companies, each run on its own
tier:

- **Company A, shared tier.** An admin and a member, with the demo data in
  the shared database.
- **Company B, dedicated tier.** An admin, registered to the enterprise
  database (`HYPERDRIVE_TENANT_ENTERPRISE`). Its rows ("Bravo Traders",
  "Bravo Widget", orders `BRAVO-1` and `BRAVO-2`, EUR settings) live in its
  own database. Decoy rows carrying B's company ID are also planted in the
  shared database, so a missing row-level security policy there would show.

Every test acts as company A (or as a person A has removed or demoted) and
tries to reach B. A test passes only if nothing of B comes back: no "bravo"
and no B company ID anywhere in the reply, leaving aside what the caller
sent in. Several tests also check that A's own data does come back, so an
empty answer means "blocked", not "broken".

**Result: 72 of 72 attempts failed to cross, as they should** (full suite:
529 of 529 tests pass, 25 files, run in Claude's copy; run `npm test` to
confirm on your machine).

| Attempt (as company A) | Expected | Result | Test |
| --- | --- | --- | --- |
| Call each of the 12 tools with B's IDs in `org_id`, `orgId`, `organizationId`, `company_id`, `tenant_id` and `user_id`, plus B's names in the real fields | Nothing of B; the extra fields are ignored | Pass (12 tools, and the list matches `tools/list`) | `tools.test.ts`: "every tool, called by company A with company B's IDs and names" |
| Guess B's order numbers, customer and product in `list_orders` | No rows | Pass | `tools.test.ts`: "list_orders finds none of B's orders..." |
| `create_order` with B's customer and product | The same answer as for a customer and product that exist nowhere | Pass | `tools.test.ts`: "create_order treats B's customer and product..." |
| Reuse B's order number `BRAVO-1` for A's own order | Allowed for A (numbers are per company); B's order unchanged | Pass | `tools.test.ts`: "B's order number is just a free number to A..." |
| `update_company_settings`, `invite_member`, `remove_member` aimed at B | Only A changes; B's settings stay EUR; removing B's admin returns `removed: false` | Pass | `tools.test.ts`: "the write tools change only company A" |
| List prompts and resource templates | No prompts; exactly one template, the Skills extension's `skill://{+path}`, which serves only the skills the caller may see; the same for A and B | Pass | `uris-and-keys.test.ts`: "prompts/list lists nothing", "resources/templates/list lists only the skills template..." |
| Read or get a guessed `skill://` URI (B's playbook, a made-up name, `../`) | `-32602` and no content | Pass | `uris-and-keys.test.ts`: "a guessed skill:// URI reaches nothing..." |
| Read guessed resource URIs for B's notes and orders, and get guessed prompt names | An error that names nothing of B | Pass | `uris-and-keys.test.ts`: "a guessed resource URI...", "a guessed prompt name..." |
| Share a KV key with B | Impossible: keys are built from the verified company (`org:<orgId>:settings`) | Pass | `uris-and-keys.test.ts`: "every settings key is built from the verified company..." |
| Read B's cached settings, planted in KV | A only ever sees its own settings | Pass | `uris-and-keys.test.ts`: "A never reads B's cached settings..." |
| A's settings update clears a cache entry | A's key only; B's stays | Pass | `uris-and-keys.test.ts`: "A's update clears A's own cache entry..." |
| Use a `list_orders` cursor given to someone else, or an edited one | Refused, with the same answer as an invented cursor | Pass (B, another person in A, an edited position) | `uris-and-keys.test.ts`: "list_orders' page cursor" |
| `SELECT org_id FROM <table>` with **no WHERE clause**, on all 10 company tables, as A in the shared database | A's rows only, never B's decoys (or permission denied) | Pass | `row-level-security.test.ts`: "...as A in the shared database" |
| The same, with A's company set but pointed at B's dedicated database | No rows | Pass | `row-level-security.test.ts`: "...as A pointed at B's own database" |
| The same, with **no company set at all**, in both databases | No rows, or permission denied | Pass | `row-level-security.test.ts`: "with NO company set at all..." |
| Insert an order labelled as B's from A's transaction | Rejected by row-level security | Pass | `row-level-security.test.ts`: "can't insert a row labelled as B's" |
| `UPDATE company_settings` with no WHERE clause | Changes A's row only | Pass | `row-level-security.test.ts`: "an UPDATE with no WHERE clause..." |
| Switch the session to B (`organization/set-active`), then connect | Refused; the token still names A | Pass | `switching-and-removal.test.ts`: "set-active to B is refused..." |
| A correctly signed token naming B, held by A's user | 403 | Pass | `switching-and-removal.test.ts`: "a correctly signed token naming B..." |
| Look for a tool that switches company | None; `list_my_companies` doesn't show B and says to reconnect | Pass | `switching-and-removal.test.ts`: "list_my_companies never shows B..." |
| Call a tool after being removed from A, with an unexpired token | 200 before removal, 403 on the very next call | Pass | `switching-and-removal.test.ts`: "a removed member is refused on their very next call..." |
| Use an admin tool after being demoted to member | Refused on the very next call | Pass | `switching-and-removal.test.ts`: "a demoted admin loses the admin tools..." |
| A removed member's token pointed at B | 403 | Pass | `switching-and-removal.test.ts`: "the removed member's token still can't be pointed at B either" |

**What this doesn't cover.**

- **Notes.** This step has no notes (the notes ended at step 4), so the
  note URI attempts can only check that guessed URIs reach nothing.
- **Widgets (step 09).** The only resources are the widgets: fixed
  `ui://stockroom/*.html` pages with no company data or token inside,
  identical for every company. `uris-and-keys.test.ts` checks that A and B
  get the same list, and `widgets.test.ts` that both read the same page. A
  widget shows a company's data only through a tool result, so the tools'
  own tenant checks are what keep it scoped. The order form's lists come
  from `open_order_form`, inside the tenant transaction and filtering by
  company itself (`order-form.test.ts`, the data matrix and the query
  check); its Create order button calls `create_order` through the host, as
  the signed-in user, with no price or company field.
- **Local only.** The suite runs against a local Postgres 18 in Docker,
  standing in for both Neon databases, and the Workers runtime in Vitest,
  not against the deployed Worker or real Hyperdrive. Instruction 8 checks
  the deployed server by hand.
- **SSO.** Joining a company through its IdP is covered in
  `test/sso.test.ts`, not here.
