Live MCP URL: https://learn-mcp-step-11.asadsharif.workers.dev/mcp

# Step 11 notes

## Setup (copying step 10)

**What was copied and renamed.** The step 10 source and config files were copied into this folder. The bootcamp's `README.md`, `NOTES.md`, `node_modules/`, `.cloudflare/`, `.wrangler/`, `dist/` and the `.dev.vars` files were left out. Step 10 became step 11 everywhere it appears: the Worker name `learn-mcp-step-11` (in `cloudflare.config.ts` and `package.json`), `BETTER_AUTH_URL`, the server name, and the test database container `learn-mcp-step11-testdb`. That means step 11 deploys beside steps 1 to 10, and step 10 keeps running while it is graded.

**Resources created for step 11.** None of them are shared with step 10.

| Resource | Name | ID / parent |
| --- | --- | --- |
| D1 (sign-in data) | `learn-mcp-step-11-auth` | `70f81327-c940-4ddc-8f63-c8c207fc0fd3`. Auth migrations applied locally only so far |
| KV (settings cache) | `learn-mcp-step-11-settings` | `198300593ded47279828406681d3a45d` |
| Neon branch | `learn-mcp-step-05` / `step-11` | `br-twilight-bread-bd9z0w0d`, made from `step-10` |
| Neon branch | `learn-mcp-step-05` / `step-11-dev` | `br-holy-lab-bd2f6ow2`, made from `step-10-dev` |
| Neon branch | `learn-mcp-step-07-enterprise` / `step-11` | `br-young-surf-beaw5jz3`, made from `step-10` |
| Neon branch | `learn-mcp-step-07-enterprise` / `step-11-dev` | `br-falling-sunset-beexwp8i`, made from `step-10-dev` |
| Hyperdrive | `learn-mcp-step-11-prod` | `7b5e4bec98564ab6a9acbffed2842f54`, pointing at `learn-mcp-step-05` / `step-11` (direct host), as `stockroom_app`, caching off |
| Hyperdrive | `learn-mcp-step-11-enterprise-prod` | **not created yet** (see "Limits hit") |

Each branch's parent was read back after it was created, and none came from production (the step 9 trap).

**Checks after setup.**
- Migrations 001 to 011 are applied on all four branches, with nothing pending (`db:status:all`, `db:status:all:dev`).
- `db:check-role` and `db:check-role:step-11` both PASS: `stockroom_app` has no bypass, and row-level security is forced on every company table.
- `stockroom_app` can log in with both local strings in `.env`.
- `npm run typecheck` passes.
- `npm test`: 760 of 761 pass. The one failure is expected: "gives each HYPERDRIVE* binding a different id" fails because the enterprise Hyperdrive id is still a placeholder.

## Limits hit

- **Neon allows 10 branches per project on the free plan.** `learn-mcp-step-05` was full. At my request, `step-07-dev` was deleted by Claude, and I deleted `step-06-dev` myself in the Neon Console. My live step 6 and step 7 Workers use `step-06` and `step-07`, not the `-dev` branches, so they keep working while they are graded. Both projects are now at 10 branches again, so step 12 will need more cleanup once earlier steps are graded.
- **Cloudflare allows 10 Hyperdrive configs per account on the free plan.** The account was full. `learn-mcp-step-06-neon` pointed at the deleted `step-06-dev` and no Worker used it, so it was deleted. That freed one slot, which went to `learn-mcp-step-11-prod`. The enterprise config `learn-mcp-step-11-enterprise-prod` waits for another free slot. Until then, the enterprise company's tools fail in the deployed Worker, and the one test above fails.

## Mix-ups (recorded honestly)

- Claude deleted `step-07-dev` before running its safety check (whether a Hyperdrive config still pointed at the branch). The check ran afterwards and showed nothing used it, so nothing broke. From now on, the check comes before any delete.
- The bootcamp asks the learner to run the Hyperdrive create command by hand, because the request holds a database password. At my request, Claude created the Neon branches and the `learn-mcp-step-11-prod` Hyperdrive config itself. The `stockroom_app` password went from Neon to Cloudflare in one script, without being printed or saved in any file.
- Running `npx cf hyperdrive create --body (Get-Content hyperdrive.json -Raw)` in PowerShell 7 fails with "Invalid JSON in --body", because the `npx` `.cmd` wrapper drops the quotes. Calling `node node_modules\cf\bin\cf ...` directly works.

## Who did what

- **Me (Asad):** approved each step, deleted `step-06-dev` by hand in the Neon Console, and chose which resources to free (`step-06-dev`, `step-07-dev`, and the Hyperdrive config `learn-mcp-step-06-neon`).
- **Claude:** did the copy and renames, created the D1 database, KV namespace, Neon branches and Hyperdrive config, filled the git-ignored `.dev.vars.step-11*` and `.env` files, and ran the checks and tests.

## Deploy (2026-12-14)

- **Remote auth migration:** Claude ran `npm run auth:migrate:remote` after my OK. `0001_better_auth.sql` and `0002_sso_provider.sql` were applied to `learn-mcp-step-11-auth`.
- **First deploy attempts failed, and nothing was deployed:**
  1. `npm run deploy` from Claude was refused by my PC's permission setting, so I ran it myself.
  2. cf 1.1 refused to create a new Worker without `BETTER_AUTH_SECRET`, and `cf workers secrets update` can't set a secret on a Worker that doesn't exist yet (it also wants `--type`).
  3. By mistake, I pasted old terminal output back into PowerShell. That only produced harmless "not recognized" errors.
  4. The deploy with a secrets file got as far as the upload, then Cloudflare refused it: `[10156] Invalid hyperdrive database ID 'PENDING-…'`.
- **Fix (my choice: test Company A only, delete nothing):** Claude took `HYPERDRIVE_TENANT_ENTERPRISE` out of the deployed `cloudflare.config.ts`, with a comment saying how to restore it.
  - A dedicated company now gets "This company's database isn't connected to this server", and never the shared database (the router fails closed; `test/router.test.ts` covers it).
  - The tests keep a local, test-only enterprise binding in `vitest.config.ts`, so the isolation tests still run.
  - `test/node/tenants.test.ts` now expects only `HYPERDRIVE`, and still requires a real 32-hex id for each binding and different ids.
  - Full suite: 789/790. The one failure was the restore example in my comment matching the test's pattern; Claude reworded it, and the three affected test files then passed 66/66.
- **Secret:** set with the first deploy through a temporary secrets file in `%TEMP%` that the same command deletes. It is newly generated, never shown, and not copied from `.dev.vars`.
- **Deployed (I ran the secrets-file command):** version `148588a1-ebd3-4984-bf93-c8864b2c45ad`. cf reported "Durable Object exports reconciliation: Created: UserState", and the bindings had no enterprise Hyperdrive.
- **Durable Object namespace** (`npx cf durable-objects namespaces list`, run by Claude): `learn-mcp-step-11_UserState`, id `aa53da6181b44c8cb3dfa945a5b34608`, class `UserState`, script `learn-mcp-step-11`, `use_sqlite: true`.
- **Smoke check (Claude):**
  - `POST /mcp` without a token returns 401, with `WWW-Authenticate` pointing at `/.well-known/oauth-protected-resource/mcp`.
  - That metadata returns 200 for the step-11 `/mcp` URL.
  - The authorization-server metadata (`/.well-known/oauth-authorization-server/api/auth`) returns 200, with issuer `https://learn-mcp-step-11.asadsharif.workers.dev/api/auth`.

## First connect in Claude (2026-12-14)

- **My account:** I added the "Stockroom Step 11" connector in claude.ai and created a new account. The step-11 sign-in database is new, so my step-10 account doesn't exist there. The server made my company ("Asad Sharif's company", id `cBV47VISlU7IZKFBOMJOM8lx19P6Qi4C`) with me as admin.
- **Tries 1 and 2 (13:00 and 13:01 UTC) failed** with "Claude couldn't finish connecting".
  - Workers Logs: sign-up and consent answered 200, but `POST /api/auth/oauth2/token` was "canceled" after about 9–10 s of waiting, with only 0.06–0.17 s of CPU. No token was issued.
  - Claude checked, read-only: the signing key wasn't created yet. Requesting `/api/auth/jwks` created it in 1.2 s, so that wasn't the cause.
  - Likely cause, **not proven**: during the token step, the server's fetch of Claude's client description (CIMD) from claude.ai hung until our 5 s timeout, twice (≈10 s), and Claude gave up. The code is the same as step 10.
- **Try 3 (13:05 UTC):** the token step answered 200, after 5.1 s (≈ one timeout).
  - Then every `/mcp` call got 403 `tenant_lookup not_registered`, which is expected: my new company wasn't in Neon's `tenants` table yet, and the server fails closed.
- **Claude ran, with my OK ("1, 2, 3, you do it"), on Neon `learn-mcp-step-05` / branch `step-11` only:**
  1. `npm run db:set-tier:step-11 -- cBV47VISlU7IZKFBOMJOM8lx19P6Qi4C shared`: registered.
  2. `npm run db:seed:step-11 -- cBV47VISlU7IZKFBOMJOM8lx19P6Qi4C`: 7 customers, 7 categories, 10 products, 125 orders, 249 order lines, 245 sheet rows.
  3. Copied step 10's `.dev.vars.workers-ai` (the Workers AI token) into this folder as a plain file copy, without opening it; git ignores it. Then ran `npm run embed:step-11 -- cBV47VISlU7IZKFBOMJOM8lx19P6Qi4C=policies/company-a`: 3 documents, 15 passages and 10 product descriptions, embedded with `@cf/baai/bge-m3`.
- **Follow-up idea (not done):** log the CIMD fetch's duration and outcome, and consider a shorter timeout, so a slow claude.ai fetch can't hold the token step near Claude's ≈10 s limit.

## Client tests: Claude (2026-12-14, Company A, claude.ai)

I ran these by hand in claude.ai. Claude wrote the prompts and read the Workers Logs afterwards.

- **The draft survives across chats: PASS.** I built a draft over three messages. In a new chat, "What's in my draft order?" called `view_draft` and showed Basmati Rice 5kg × 1 and Cooking Oil 1L × 3 (the second Cooking Oil add went onto the same line).
- **Submit as SO-1101: refused, correctly.** The prompt Claude gave me used a number that already exists in the seeded demo data (a September order, Rs 9,010). `submit_draft` refused it ("already exists… isn't this draft"), created nothing, and kept the draft. A retry with the same number was refused the same way.
  - SO-1120, my next try, was also taken: the demo numbers run up to SO-2005. Claude checked Neon read-only and found SO-2101 free.
- **A successful submit: PASS.** "Submit my draft as order SO-2101" created SO-2101 for Ayesha Traders (Karachi), dated 2026-12-14: Basmati Rice 5kg 1 × Rs 1,850 + Cooking Oil 1L 2 × Rs 610 = Rs 3,070, 3 units, and "The draft is now cleared". Claude confirmed read-only in Neon that the company now has 126 orders, one of them SO-2101.
- **A second rate-limit run: PASS.** Again 20 worked, and call 21 said "Try again in 36 second(s)…". The classifier blocked 2 calls; the rest were rate-limit errors.
- **Screenshots in this folder** (I took them; Claude checked they show the right answers and nothing private):
  - `claude.png`: the SO-2101 submit.
  - `claude-rate-limit.png`: the second rate-limit run.
  - `step-11-durable-objects.png`: the first rate-limit run.
- **The rate limit: PASS.** "Call add_to_draft 30 times": 20 worked. The first failure (call 21) said: "You've made 20 changes in the last minute. Try again in 35 second(s); retrying sooner will be refused too. Nothing was changed."
  - Some later calls never reached the server: Claude's own auto-mode safety classifier blocked them as "Destructive or Unwanted Actions".
- **clear_draft:** it cleared the draft (3 products). Claude did **not** ask me first, even though the tool is marked `destructiveHint: true`. The annotation is only a hint; the host decides. A real confirmation step comes in step 16 (elicitation).
- **Workers Logs, about 13:05–13:19 UTC (Claude's read-only check):**
  - 58 × `POST /mcp` → 200.
  - 12 × `rate_limit tool=add_to_draft outcome=limited`.
  - 68 × `UserState` RPC calls (the Durable Object).
  - 12 × 403 `not_registered`, all at 13:05, before my company was registered. None after.
  - No routing errors, and only my own company was routed (`db_route ok`).
  - The many `db_connection outcome=error code=unknown` lines are pg's known noise when a connection is closed in the Workers runtime (see `src/db.ts`); the queries themselves succeeded.

## Still to do

- [ ] Free one Hyperdrive slot (after another step is graded), create `learn-mcp-step-11-enterprise-prod`, restore the binding in `cloudflare.config.ts` and in the list in `test/node/tenants.test.ts`, then test Company B and ChatGPT. Don't tag `step-11-done` before this.
- [x] Run `auth:migrate:remote` on `learn-mcp-step-11-auth`.
- [x] After my first connect in Claude, register my company in `tenants`, then seed and embed its data on the `step-11` branch.
- [x] Test in Claude: a draft over several messages, and the rate limit.
- [x] Test a successful `submit_draft` in Claude (SO-2101), and save `claude.png`.
- [x] Test in ChatGPT (as Company B, on the shared tier) and save `chatgpt.png` and `chatgpt-rate-limit.png`.
- [ ] Clear Company B's draft in ChatGPT ("Clear my draft"): it still holds 25 Saffron from the rate-limit test (the 24-hour alarm would clear it anyway).
- [x] Write my Practice line and my three Reflection lines (in my own words).

## ChatGPT setup (2026-12-14)

- My ChatGPT runs in another browser, on a second ChatGPT account. When I connected "Stockroom Step 11" there (14:06 UTC), ChatGPT registered itself correctly. On the step-11 sign-in page I created a **second Stockroom account**, and the server gave it its own company (id `bdZCTG32GT1KatXPFR6iHn6dERHXYAqi`).
- That company wasn't registered in Neon, so every tool call got 403 `not_registered` (14:06:51, 14:16:29 and 14:17:37 in Workers Logs), and ChatGPT said the actions were "not available". The server was right to refuse an unknown company.
- I chose to keep the second account (option 2). Claude ran these, with my OK ("2 karo"), on Neon `learn-mcp-step-05` / branch `step-11` only:
  1. `npm run db:set-tier:step-11 -- bdZCTG32GT1KatXPFR6iHn6dERHXYAqi shared`. **Company B is on the shared tier for step 11** until the enterprise Hyperdrive slot frees.
  2. `npm run db:seed:step-11 -- bdZCTG32GT1KatXPFR6iHn6dERHXYAqi`: 7 customers, 7 categories, 10 products, 125 orders, 249 order lines.
  3. `npm run embed:step-11 -- bdZCTG32GT1KatXPFR6iHn6dERHXYAqi=policies/company-b`: 3 documents, 15 passages, 10 product descriptions.
- So Claude (company A) and ChatGPT (company B) now act as **two different companies**, each with its own UserState objects. ChatGPT can't see Claude's draft, which also shows tenant isolation.
- A free order number for company B's submit test: SO-2102, checked read-only (its demo numbers also run up to SO-2005).

## Client tests: ChatGPT (2026-12-14, Company B, chatgpt.com Developer mode)

I ran these by hand in ChatGPT; Claude checked the server logs and Neon afterwards.

- **A draft over several messages, read back in a new chat: PASS.** The new chat showed Basmati Rice 5kg ×1 and Cooking Oil 1L ×3 for buy@ayeshatraders.example.
- **A successful submit: PASS.** "Submit my draft as order SO-2102" created SO-2102 for Ayesha Traders (Karachi), 14 December 2026: Basmati 1 × Rs 1,850 + Cooking Oil 3 × Rs 610 = Rs 3,680, 4 units, and the draft cleared.
- **Rate limit: PASS.** Of 30 add_to_draft calls, 1–20 worked, and call 21 got "You've made 20 changes in the last minute. Try again in 11 second(s); retrying sooner will be refused too. Nothing was changed." Calls 21–25 were refused, and 26–30 worked again, because ChatGPT's calls were slow enough that the oldest calls left the 60-second window. That's how a sliding window should behave. Workers Logs show 6 `rate_limit … outcome=limited` lines for company `bdZCTG32…`.
- **Tenant isolation, checked read-only in Neon:** Company B has 126 orders, with SO-2102 and no SO-2101. Company A (mine, in Claude) has 126 orders, with SO-2101 and no SO-2102. The same order number space is kept apart per company.
- **Isolation in the clients too: PASS.** Right after the ChatGPT run, Claude (Company A) said my draft had no customer and only Saffron 1g ×20, left from Claude's own rate-limit run. It showed none of ChatGPT's 25 Saffron. Each company and user has its own UserState object. I then sent "Clear my draft".
- **Screenshots** (I took them; Claude checked they show the right answers and nothing private; the only email shown is the demo customer):
  - `chatgpt.png`: the SO-2102 submit.
  - `chatgpt-rate-limit.png`: 25 of 30 worked and the first failure.

## End-of-step check (2026-12-14, before committing)

- Typecheck: passes. Full test suite: **790/790** (47 files), run by Claude.
- Secrets: only `.dev.vars.example` (placeholders) is tracked. `.dev.vars*`, `.env` and `.dev.vars.workers-ai` are git-ignored.
- Claude and ChatGPT: both PASS (draft, submit, rate limit), as two different companies.
- Still open: the enterprise Hyperdrive config (Company B runs on the shared tier for now), my Practice and Reflection lines, and the tag.
- [x] Deploy with the secrets-file command (it sets `BETTER_AUTH_SECRET`), and record the URL and version id.

## Practice 
- 1 A, 2 D, 3 B, 4 C, 5 A, 6 D, 7 A, 8 B, 9 C, 10 C, 11 D, 12 B, 13 A, 14 C, 15 D (score: 14/15)

## Reflection
- What I learned: I learned about idempotency, database locking, rate limiting, and Durable Object alarms.
- What was hard and how I got past it: Understanding duplicate requests, race conditions, and alarm retries was challenging. I understood them through practical scenarios.
- What I will learn next on my own: I will explore Neon transactions, concurrency control, and reliable background jobs.