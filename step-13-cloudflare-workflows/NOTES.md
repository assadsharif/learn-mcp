Live MCP URL: https://learn-mcp-step-13.asadsharif.workers.dev/mcp

# Step 13 notes

## Setup (copying step 12)

Done on 2026-12-16.

**What was copied and renamed.** The step 12 source and config files were copied into this folder. I did not copy the bootcamp's `README.md`, `NOTES.md`, the screenshots, `node_modules/`, `.cloudflare/`, `.wrangler/`, `dist/`, `.env` or step 12's `.dev.vars` files. `.dev.vars.workers-ai` was copied as a plain file without being opened. Step 12 is renamed to step 13 everywhere it is part of a name: the Worker `learn-mcp-step-13`, the package, the MCP server name, `BETTER_AUTH_URL`, both queue names (in the config and in `src/imports-consumer.ts`), the `db:*` script names, the env file names, the test container `learn-mcp-step13-testdb` and the test databases. Comments that say which step built a feature still say "step 12". `compatibilityDate` is `2026-12-16`, and there is no `nodejs_compat`. Step 12 already used `cloudflare.config.ts`, so `cf migrate` wasn't needed.

**Why the queues needed new names.** A queue has only one consumer. If step 13 kept step 12's queue names, deploying it would take step 12's messages and break step 12 while it is graded.

**Resources created for step 13.** None of them are shared with step 12.

| Resource | Name | ID / parent |
| --- | --- | --- |
| D1 (sign-in data) | `learn-mcp-step-13-auth` | `daba8384-00f0-414b-a5a8-b313bc7fff87`. Auth migrations applied locally and online |
| KV (settings cache) | `learn-mcp-step-13-settings` | `45768b0cf63648af9b79e1fdd2e07036` |
| Queue | `learn-mcp-step-13-order-imports` | `c6d6b33fa52c439890cabd9d8e6dfff7` |
| Queue | `learn-mcp-step-13-order-imports-dlq` | `7e5d8ecd92584ec2b85b7fb7e0569e77` |
| Neon branch | `learn-mcp-step-05` / `step-13` | `br-blue-truth-bdni1wia`, made from `step-12`. Used for local dev **and** the deployed Worker (no `step-13-dev`, see below) |
| Neon branch | `learn-mcp-step-07-enterprise` / `step-13` | `br-curly-frost-be637n0a`, made from `step-12` |
| Neon branch | `learn-mcp-step-07-enterprise` / `step-13-dev` | `br-orange-king-be1rmfvj`, made from `step-13` |
| Hyperdrive | `learn-mcp-step-13-prod` | `fe310606f209438595968256ce407b60`, created at deploy (instruction 6), query caching off |

Each new branch's parent was read back after it was created.

**Neon branches deleted to make room.** `step-12-dev` in both projects, and `step-09-dev` in `learn-mcp-step-07-enterprise` (three branches). I chose them on a decision card on 2026-12-16. Both projects were at the free plan's 10 branches. Before each delete, Claude checked that the branch had no children and that no Hyperdrive config pointed at it, so no live Worker is affected. Step 12 can no longer run locally against Neon with its old `.env`.

**Why `learn-mcp-step-05` has no `step-13-dev`.** Only one branch in that project could be freed: every other branch is used by a live step's Hyperdrive config or has a child branch. So `step-13` is both dev and production there. Trap: `db:migrate`, `db:seed:mine` and the other "dev" scripts change the branch the deployed Worker will use.

**Test plugin updated.** `@cloudflare/vitest-plugin` went from 1.10.3 to 1.12.0, in step 13 only. The old plugin's runtime accepted dates up to 2026-12-15 only, so 29 test files couldn't start with today's date. With a temporary 2026-12-15 test config (since removed), all 946 tests passed on the old plugin, so the copied code was fine. I kept today's date as AGENTS.md asks.

**Checks after setup.**
- Migrations 001 to 012 are applied on all three new branches, with nothing pending.
- `db:check-role` and `db:check-role:step-13` pass, and the role check passes on the enterprise `step-13-dev` branch too.
- The owner can log in on all three branches. `stockroom_app` can log in with both local strings in `.env` (`learn-mcp-step-05` / `step-13` and enterprise `step-13-dev`).
- `npm run typecheck` passes.
- `npm test`: **946 of 946 pass** (53 files).
- `git status` shows new files only in `step-13-cloudflare-workflows/`, and no `.env` or `.dev.vars` file except `.dev.vars.example`.

## The report Workflow (instructions 2 to 5)

**Plan first.** Claude explained durable execution, steps, retries, `step.sleep` and `step.waitForEvent`, and wrote the plan (`workflow-plan.md` in the project files). I decided three things: any member may start a report, an admin may approve a report they started, and approval times out after 7 days.

**What was built.**
- `db/migrations/013_sales_reports.sql`: `sales_reports` and `sales_report_lines`, both with `org_id`, row-level security forced (`tenant_isolation`), and `stockroom_app` allowed SELECT, INSERT and UPDATE but not DELETE. Only one unfinished report per company and year.
- `src/sales-report-workflow.ts` (`SalesReportWorkflow`, declared with `exports.workflow` and bound as `SALES_REPORT` with `bindings.workflow` in `cloudflare.config.ts`). Steps: `check-starter`, `month-01` to `month-12`, `year-totals`, `save-report`, `wait-for-approval`, `publish` (plus `stop-report` and `expire` when needed). Each database step retries up to 5 times (10 s, exponential) with a 1 minute timeout.
- **Why each step is safe to retry:** month lines are upserts on their key (company, report, section, period, item), so a second run overwrites the same rows instead of adding to them. Totals are recomputed with `GROUP BY` from the saved lines. Status changes are guarded (`WHERE status = ...`), so a repeated step changes nothing.
- Tools in `src/index.ts`: `start_sales_report` (returns the report and run ID at once; starting the same year again returns the same report), `get_report_status` (the current step, any error, and the summary when built; the 5 newest when no ID is given) and `approve_report` (admins only; sends the `report-approved` event).
- **Governance:** the Workflow's params are the step 7 tenant envelope (`orgId`, `userId`, `requestId`), and every step's queries go through the tenant router. Right before publishing, the `publish` step re-reads the roles in the database: the approver must still be an admin and the starter still a member, or the run ends as `refused` with a clear reason. A report from another company, or an ID that doesn't exist, gets the same "No sales report with that ID in this company".
- Migration 013 is on `learn-mcp-step-05` / `step-13` and enterprise `step-13-dev`. Enterprise `step-13` (production) has 001 to 012 only.
- Before deploy: `npm test` **1007 of 1007 passed**, typecheck clean.

## Deploy (instruction 6)

- **Hyperdrive:** to make room, `learn-mcp-step-08-enterprise-prod` was deleted after I chose it on a decision card. Step 8's enterprise company no longer works until it gets a config again (step 9's enterprise company was already in that state). New config: `learn-mcp-step-13-prod`, id `fe310606f209438595968256ce407b60`, query caching off. After the id went into `cloudflare.config.ts`, `tenants.test` passed 19 of 19.
- Online sign-in tables applied to the remote D1. I approved the deploy on my PC: version `7ba4394f-068b-4269-ab30-7ba2e4577613`. `/mcp` answered 401 without a token, the Workflow `learn-mcp-step-13-sales-report` exists, and step 13 consumes both of its queues.

## Trying it in Claude and ChatGPT (2026-12-16)

**Chrome couldn't open the sign-in page (ERR_CONNECTION_RESET).** The server was fine: it answered from outside Pakistan, and from my PC on the command line. In throwaway Chrome profiles the sign-in page opened 1 time in 10 with Encrypted Client Hello (ECH) and 10 in 10 without it, so something between my PC and Cloudflare (probably my internet provider) resets ECH connections. Mobile data, turning Secure DNS off and changing flags didn't help. After I said yes, Claude set the Chrome policy `EncryptedClientHelloEnabled = 0` in `HKLM\SOFTWARE\Policies\Google\Chrome` (undo: `reg delete "HKLM\SOFTWARE\Policies\Google\Chrome" /v EncryptedClientHelloEnabled /f` as admin). Trade-off: my provider can see the names of sites I open in Chrome. Claude also installed Cloudflare WARP (2026.9.4083.0) on my PC; it is not switched on and wasn't needed. Claude's first advice (choose Cloudflare as the Secure DNS provider) pointed the wrong way, and the `chrome://flags` ECH switch no longer exists in Chrome 159.

**New companies had to be registered (the step 11 and 12 trap).** Each step has its own sign-in database, so signing up made new companies, and the server refuses a company that isn't in `tenants` (Claude: "refused Claude's request"; ChatGPT: "no available connector actions"). After my "haan" each time, Claude registered them on `learn-mcp-step-05` / `step-13` as shared tier, seeded the demo sales (7 customers, 10 products, 125 orders from December 2025 to November 2026) and embedded the policies:
- Claude: "Asad Sharif's company" (`company-a` policies).
- ChatGPT (in Edge, another account): "Newzo ment's company" (`company-b` policies).

**Results.**

| Check | Claude | ChatGPT |
| --- | --- | --- |
| Start, check until built, approve, published | Pass. Report `d4fe09d4-6ccc-49c5-ba6e-19589fca151c`: Rs 749,030, 114 orders, 704 units | Pass. Report `78bca969-d979-4f63-833a-38843e20ab07`, same figures because both companies have the same demo data |
| Run in `cf workflows instances get` | complete, 17 steps, no retries; waited 159.5 s for approval, publish 1 s | complete, 17 steps, no retries; waited 212 s, publish 2.2 s |
| Made-up report ID | "No sales report with that ID in this company" | Same |
| Tenant isolation: the other company's real report ID | — | Same "No sales report" answer for Claude's real report. I predicted it would show the record; it doesn't, because the company comes from the sign-in token and row-level security hides other companies' rows |

Screenshots: `claude.png` (start, check, approve), `claude-2.png` (published), `chatgpt.png` (start to published), `chatgpt-2.png` (isolation).

**While a run waits for approval** no Worker runs and nothing is billed: Cloudflare saves the finished steps, sleeps the instance, and wakes it when the approval event arrives, replaying the saved steps without running them again.

## Retry test

On my PC, against the Docker test database only: the Workflow test file passed **10 of 10**. `month-03` failing once ("Neon is waking up") was retried and the report still reached `waiting_approval`; `month-05` failing every time ended the report as `failed` with "The server couldn't build this report after several tries. Start it again." The same file covers the refused approvals (a member, another company's admin, an approver demoted after approving, a starter removed). Limits, honestly: the first test checks that the report finishes, not March's figures or the number of attempts (Claude first said it checks "the right report"), the errors were fake with retry delays switched off, and no live step has needed a retry yet.

## Limits

- **D1: 10 of 10.** Step 13 took the last slot, so step 14 needs a clean-up or a paid plan.
- **Hyperdrive: 10 of 10.** `learn-mcp-step-08-enterprise-prod` was deleted to make room for step 13, so step 14 needs another one freed.
- **Neon: 10 of 10 branches** in both projects again, so step 14 needs another clean-up.

## Mix-ups (recorded honestly)

- My copy plan said one test ("gives each HYPERDRIVE* binding a different id") would fail on purpose until deploy. It doesn't fail, because it accepts the all-zeros placeholder. So a green test run doesn't show that the real Hyperdrive id is missing. The comment in `cloudflare.config.ts` was corrected.
- `stockroom_app` couldn't log in on either enterprise branch, because the password copied from step 12 was only valid on the deleted enterprise `step-12-dev`. After my OK, Claude set a new random password on enterprise `step-13-dev` only and saved it in `.env` without showing it. The enterprise `step-13` (production) password is still unknown. That only matters if the enterprise database is connected to the deployed Worker.
- My first "OK" in the thread came before Claude's questions about the Cloudflare resources and the test plugin, so Claude waited for an explicit "yes to both" before creating anything.

## Who did what

- **Me (Asad):** asked for the setup, approved the plan, chose the three branch deletions, and said yes to the Cloudflare resources, the test plugin update and the password reset. Made the three Workflow decisions, applied migration 013 after my yes, approved the deploy on my PC, chose the Hyperdrive deletion, signed up in both clients, typed every client prompt myself, took the screenshots, approved the Chrome ECH change and both company registrations.
- **Claude:** wrote the plan, did the copy and renames, and ran all the commands: Cloudflare resources, Neon branches, the git-ignored connection files, the password reset, and the checks and tests. Wrote the Workflow, migration 013, the three tools and their tests, ran the deploy commands, diagnosed the Chrome resets, set the ECH policy, installed WARP, registered and seeded both companies, read the runs with `cf workflows instances` and Neon, and ran the retry tests.

## Reflection

- **What I learned:** I learned how Cloudflare Workflows provide durable execution, allowing long-running jobs to survive crashes, retry failed steps, and wait for human approval.
- **What was hard and how I got past it:** Understanding retries, idempotency, and tenant isolation was challenging. I worked through the concepts by studying the workflow steps and how each tool manages job status and permissions.
- **What I will learn next on my own:** I will learn more about MCP Tasks and how to integrate standard task management with durable workflows.