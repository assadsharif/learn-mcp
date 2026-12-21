# Step 17 notes: testing and observability

Live server: https://learn-mcp-step-17.asad-misrani-sharif.workers.dev/mcp
Route: FDE Hackathon
Hours: total 12 to 14 hours (my own estimate)


## What I built and how to run it

Step 17 adds a test and evidence layer to the sales server:
- **Tool-surface and coverage tests** (`test/tenancy/tool-surface.test.ts`, `test/tenancy/coverage-guard.test.ts`): the exact 30 tools, their annotations, descriptions of 1,024 characters or less, and a guard that every tool is tested.
- **An eval set** (`evals/cases.json`, 30 cases; `scripts/evals.ts`, `npm run evals`) through the Claude API's MCP connector, with a manual pass table for Claude and ChatGPT (`evals/manual-pass.md`).
- **Observability:** one `tool_call` log line per tool call (IDs, tool, duration, outcome, error kind; never arguments), Workers traces with custom spans (tool, tenant transaction, queue send, Workflow create), and the `requestId` carried into the queue consumer and the Workflow. See `OBSERVABILITY.md`.
- **Architecture as the control:** `ARCHITECTURE.md` (rules A to E) and `scripts/check-architecture.sh` (`npm run check:architecture`).
- **CI:** `.github/workflows/step-17.yml` runs the typecheck, every test and the architecture check on each push.

To run it locally: `cd step-17-testing-and-observability`, then `npm install`, `npm run db:test:up` (the Docker test database), `npm run dev`. Tests: `npm test`. Typecheck: `npm run typecheck`. Architecture check: `npm run check:architecture`. Evals: `npm run evals` (needs `.dev.vars.evals`; with no key it only points to the manual pass).

Who did what:
- Claude wrote the code, the tests, the eval set, `OBSERVABILITY.md`, `ARCHITECTURE.md` (from my decisions), the check script and the CI workflow.
- Claude created the Step 17 D1 database and KV namespace (after my "haan, bana do"), the Neon branch `step-17` and the git-ignored env files (after I asked), and registered and seeded my new company `6I9HWR…` on the step-17 branch (after my "haan").
- I created the Hyperdrive config `learn-mcp-step-17-prod` in my own terminal (it holds a password), set the secrets BETTER_AUTH_SECRET, REQUEST_STATE_KEY and CURSOR_SECRET in my own terminal, deployed (the latest deploy is version `35470003…` at 15:24:55 UTC on 2026-12-21, with CURSOR_SECRET),, and did the manual passes by hand.

## My decisions

- **Two long descriptions shortened** (`answer_business_question` 1,356 and `bulk_import_orders` 1,231 characters) to 1,024 or less, instead of relaxing the test. The facts were kept, including "Pakistani rupees".
- **Overlap fixes 3 to 7, description only:** `add_to_draft` points to `open_order_form` and `create_order`; `list_orders` sends "what's new" to `list_recent_events`; the playbook tools say targets are text only and alerts come from `set_monthly_sales_target`; discount, return and credit questions go to `search_sales_policy`; `list_my_companies` points to `list_company_members`. Items 1, 2, 5 (rename) and 8 wait for manual-pass data; 9 and 10 stay as they are.
- **`update_company_playbook` is destructive** (`destructiveHint: true`), because each list sent replaces the old one, like `add_policy_document`. I chose to give it the Step 16 confirmation now (sealed `requestState` plus the two-call fallback), with five tests and SECURITY.md R2 updated.
- **Architecture rules A to E** (ARCHITECTURE.md): only `src/tenant.ts` opens the tenant transaction and calls `set_config`; `SET LOCAL` only for named settings in named files; `scripts/tenant-registry.ts` added by name to A3's allowed scripts; tenant names only from the tenant helpers; each secret read only by its module; `pg` imported as a value only by `src/db.ts`, and never by the model-facing code; no company or user field in a tool input.
- **Manual pass with one account:** I ran all 30 manual-pass rows as admin, the member rows too, because both roles see the same tool list, so the tool choice doesn't change; member refusals are covered by the automated tests. No member account and no D1 change were needed.
- **A separate `CURSOR_SECRET`** for `src/cursor.ts`, so Better Auth and the page cursors no longer share one key.
- **Zero-cost evals:** I have no Claude API credits (the Console shows $0.00), so `npm run evals` is written and its scoring is unit-tested (12 tests), but it has not been run against the live server. The manual pass in claude.ai and ChatGPT is the eval I ran.
- **A database role password exposed during setup (my decision, in my own words):** I accepted this risk temporarily to complete the development setup, then reset the role password through Neon Console and updated .env; before production use, I will verify that the old password is no longer exposed through pg_stat_statements and restrict access if necessary.

## Problems and fixes

- **cf on the wrong account.** `cf` was signed in to my first Cloudflare account. `cf logout` doesn't exist in cf 1.x (it answers "Did you mean logpush?"). Fix: bind the folder to the right profile with `npx cf auth activate second-account .`.
- **claude.ai: "signed in, but refused" again.** The new Step 17 D1 made a new company (`6I9HWR…`) that wasn't in the Neon `tenants` table, so `/mcp` returned 403 `not_registered`. Fix: `npm run db:set-tier:step-17 -- <id> shared`, then `npm run db:seed:step-17 -- <id>`.
- **Hyperdrive create on Windows.** `npx` broke the JSON quotes ("Invalid JSON in --body"). Fix: run `node node_modules/cf/bin/cf hyperdrive create --body (Get-Content hyperdrive.json -Raw)` in PowerShell 7, then delete `hyperdrive.json`.
- **A copied date in a test.** `test/node/events-config.test.ts` still expected Step 16's `compatibilityDate` (2026-12-20). Fixed to 2026-12-21.
- **Tests depended on my `.dev.vars`.** `REQUEST_STATE_KEY` came from `.dev.vars`, which CI doesn't have. Fix: a fixed test value in `vitest.config.ts`; the full run was made with `.dev.vars` moved aside to prove it.
- **Still open from Step 16: the `db_connection error code=unknown` log line.** Claude checked the deployed Worker's logs on 2026-12-22 (read-only): 22 such lines since the Step 17 deploy, while every tool call in the same period returned ok. So it is still noise from the `pg` client's error handler in `src/db.ts` (the likely cause is the connection closing after the request, not checked yet), not a failed query. Still open: give it a real error code, or log it only when a query fails.

## Architecture check: the deliberate failure

I added `import { Client } from "pg";` to `src/index.ts`, ran `npm run check:architecture`, and undid the edit. The check printed:

```
BROKEN D2: src/index.ts:15
    the model-facing code imports the database driver pg
check-architecture: FAILED. See ARCHITECTURE.md for the rules.
```

After undoing it: `check-architecture: OK (rules A1 to A4, B1 to B3, C, D1, D2 and E).`

## Tests and checks

Run on my PC on 2026-12-21 (Windows, Postgres test database in Docker).
- Full suite (`npm test`), one run with nothing else running and `.dev.vars` moved aside: 71 files, 1,234 of 1,235 tests passed (506 s). The one failure was the copied date above; after the fix that file passes (3 of 3). Second full run by Claude on 2026-12-22, before my commit: 71 of 71 files, 1,235 of 1,235 tests passed (549 s). Typecheck and the architecture check passed too.
- Targeted runs during the step: tool-surface, coverage-guard, confirm (20 of 20), playbook, tool-call-log (5 of 5), tool evals scoring (12 of 12), secrets-in-logs, orders and cursors: all passed.
- Typecheck (`npm run typecheck`): passed, exit 0.
- Architecture check: OK, and it fails on the deliberate driver import above.

## Manual pass (evals/manual-pass.md)

**claude.ai, first pass (2026-12-21, about 15:28 to 15:42 UTC, version 35470003): 23 of 30 pass, 4 fail, 3 not real tests.**
- I ran every prompt myself. Claude filled the columns from my pasted transcript plus the Worker's `tool_call` log lines.
- I ran all 30 prompts in **one chat**, not a new chat each, and that caused three of the four fails: rows 16 (submit-draft), 24 (find-frying-product) and 29 (currency-and-fiscal-year) called no tool and answered from earlier turns.
- Row 22 (approve-report) checked the report ID with get_report_status first, got "not found" and never called approve_report. The fixed ID in cases.json doesn't exist in my company, so this is partly a case-design problem.
- Not real tests: row 12 (I typed "member |" in front of the prompt), row 17 (the CSV lines were not pasted) and row 21 (I typed "| get_report_status" after the prompt).
- **Final: 28 of 30.** I reran rows 12, 16, 17, 21, 22, 24 and 29, each in a new chat (16:12 to 16:14 UTC), and they called list_orders, view_draft, bulk_import_orders, get_report_status (twice), find_products and get_company_settings.
- Still failing:
  - Row 16: the model called view_draft first, saw the draft has no customer, and asked instead of calling submit_draft. That is arguably the safer choice. My decision: it stays a fail.
  - Row 22: the case's report ID doesn't exist in any company. My decision: it stays a fail.
- Row 24 chose the right tool (find_products) but found nothing for "fry": my company's 10 products have no embeddings, because seed-my-company doesn't embed and `npm run embed:step-17` was never run for my company. The same gap made row 23's policy search abstain: my company had 0 policy passages. After my yes, Claude ran `npm run embed:step-17 -- <my company>=policies/company-a` at 16:17 UTC (step-17 branch only): 3 documents, 15 passages and 10 product descriptions loaded with bge-m3. Checked afterwards: 10/10 products embedded, 15 passages. I reran rows 23 and 24 in new chats at 16:18 UTC. Row 23's search_sales_policy now cites the discount policy (lines 2, 3 and 5), and row 24's find_products finds Cooking Oil 1L and Ghee 1kg. Both still pass.
- The import from row 17 finished: IMP-0101 saved with 2 lines and 32 units.
- **ChatGPT, first pass (16:27 to 16:41 UTC): 25 of 30.** I ran the prompts myself, but again in long chats: rows 1 to 10 in one chat, 11 onward in another, until the chat ran out of context.
- Fails: 14 and 29 called no tool and answered from earlier in the chat; 16 called view_draft (same as Claude); 22 called list_my_companies, then get_report_status (the same case-design problem).
- Row 1 called get_company_settings before get_sales_summary; by the strict first-tool rule that is a fail. My decision: it stays a fail.
- **Final for ChatGPT: 27 of 30.** I reran rows 14 and 29 in new chats at 16:47 UTC: create_order (refused because SO-3101 already exists, no duplicate) and get_company_settings. Rows 1, 16 and 22 stay failed.
- **Security finding (R2), not fixed:** ChatGPT has no forms, so set_monthly_sales_target (row 27) and update_company_settings (row 28) used the confirm_token fallback. In both, the logs show `confirmation_required`, then a successful second call 7 to 8 seconds later, and my transcript shows no question to me before "Successfully updated". I checked: ChatGPT did not ask me before either change. So the model itself sent the token back. The fallback proves the arguments didn't change, not that a person agreed. **My decision:** I accept this risk temporarily in step 17, because I want to finish testing the server-side confirmation security and the workflow, but I don't consider this limitation safe. In step 18 I will enforce the user's explicit approval through an approval page or URL mode. Rows 1, 16 and 22 stay failed until this fix is verified. (Recorded in SECURITY.md, section 6.)
- **Test writes from the ChatGPT pass:**
  - the monthly target is now set to Rs 1,500,000 (row 27);
  - the big-order threshold was set to 250,000 again (row 28);
  - the draft now holds 12 Basmati Rice 5kg (row 15);
  - no new import: row 17 queued IMP-0101 again, but both rows failed with "order number already exists" (row 18), so the import is idempotent;
  - no new reports: rows 19 and 20 returned the existing reports c56ef6c3 (2025) and 4fd8f7fe (January to March 2026).

**Findings from the pass (not fixed yet):**
- **Currency mismatch.** Settings say USD, but the tools write "Rs". USD is the server default (`DEFAULT_SETTINGS` in `src/settings.ts`), used because my company never saved a currency. "Rs" is hard-coded in the tools' text (`src/index.ts`) and the widgets. This is an inconsistency carried from earlier steps, not a step 17 regression.
- **Revenue by city is all-time.** `answer_business_question`'s `revenue_by_city` has no date range and groups by each customer's current city (by design, `src/sales.ts`), so its total (Rs 839,290) is higher than the 2026 total (Rs 749,030). The model noticed this itself.
- **Test writes the pass made on step 17's data:**
  - order SO-3101 created (row 14);
  - a draft with 6 Basmati Rice 5kg left open (row 15);
  - two sales reports started: 2025 year-end and January to March 2026 (rows 19 and 20);
  - an invitation for sana@example.com, pending until 28 December (row 26);
  - the big-order threshold set to 250,000, because I confirmed the form (row 28).
  - The monthly target was not set (row 27, not confirmed).

## Logs, traces and metrics

Collected by Claude on 2026-12-21 at about 15:15 UTC, read-only, with `npx cf o11y telemetry query`. The version then live was `79b2ce95…`, deployed at 14:36 UTC: it had the observability code but not yet `CURSOR_SECRET`. I deployed `35470003…` (with `CURSOR_SECRET`) at 15:24:55 UTC. [TO FILL: add a ChatGPT call, and check these in the dashboard myself.]

**Logs:** Workers Logs parses each JSON line into separate fields, so a filter on `event = tool_call` works, and `logEvent` needs no change. My two list_orders calls from claude.ai:

```
15:10:49 UTC  tool_call  list_orders  orgId 6I9HWR…  requestId af5cee2e…  347 ms  ok
15:11:47 UTC  tool_call  list_orders  orgId 6I9HWR…  requestId 73402a82…  314 ms  ok
```

**Trace** `f4851ac8…` (the 15:11:47 call): 8 spans, 984 ms, no errors.
- `POST` (the root) holds `d1_first` (the sign-in check) and `tool list_orders` (`mcp.tool` = list_orders, `stockroom.request_id` = 73402a82…).
- Inside the tool span: `db tenant transaction` (tier shared, binding HYPERDRIVE), then `connect`.
- A second `db tenant transaction` sits directly under the root, after the tool span: the audit row write.

**Metrics** for learn-mcp-step-17 over the last 90 minutes:
- 53 requests: 51 ok, 2 canceled.
- Average CPU time 59 ms; p99 wall time 5.7 s.
- By status: 200 × 32, 403 × 12 (the `not_registered` refusals before my company was registered), 401 × 3 (calls without a token, expected with OAuth), 302 × 2, 404 × 1, 0 × 8 (closed streams).

## CI

[TO FILL: link to the green run of the step-17 workflow in my fork.]

## Practice

Practice: 1 B, 2 C, 3 B, 4 C, 5 A, 6 D, 7 C, 8 A, 9 B, 10 D, 11 D, 12 A, 13 D, 14 B, 15 B

## Reflection

- What I learned: I learned that normal unit tests are not enough for an AI-powered MCP server, so evals are needed to check whether the model selects the correct tools for different users.
- What was hard, and how I got past it: I prepared 30 eval cases for admin and member roles and learned how manual testing in both clients can help verify tool selection when API access is unavailable.
- What I will learn next on my own: I also understood how logs, traces, architecture checks and CI help catch problems early and make future code changes safer.
