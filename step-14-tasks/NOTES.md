Live MCP URL: https://learn-mcp-step-14.asad-misrani-sharif.workers.dev/mcp

# Step 14 notes: Tasks

> Claude wrote this draft from the work log. Lines marked **TO DO (Asad)** are mine to fill in.

Route: **TO DO (Asad)** Semester edition / On my own / FDE Hackathon (keep one)
Hours: **TO DO (Asad)** in class ___ · at home ___ · total ___

## What was built and how to run it

`generate_sales_report` builds a sales report for 1 to 24 whole months. It is step 13's Workflow, offered as an MCP task:

- **A task is a report.** The task ID is the Workflow run's ID (`rpt-<report_id>`), and Neon holds the status. "Completed" means built and saved; an admin's approval is separate.
- **More than 12 months asks first.** An app with Tasks and forms gets a form (`input_required`). Any other app gets an error telling the model to ask the user, then call again with `confirm_large`.
- **Cancel** is for the starter or a company admin. Neon is marked first, then the Workflow run is terminated.
- **Authority at run time.** The starter's membership is read again in every step that writes figures. If they were removed, the report is cancelled.
- **TaskStatus widget** (`ui://stockroom/task-status.html`): progress, then the figures. It follows only the report ID in the tool result, by calling `get_report_status` every 5 seconds, and never guesses.
- **Fallback:** `start_sales_report`, `get_report_status` and `approve_report` from step 13 still work.

Run it from this folder: `npm install`, `npm run dev`. For the tests: `npm run db:test:up`, `npm test`, `npm run db:test:down` (Docker Desktop must be running).

## Setup and resources

Copied from step 13 and renamed. Nothing is shared with step 13. `compatibilityDate` is `2026-12-19`, with no `nodejs_compat`.

| Resource | Name | ID |
| --- | --- | --- |
| Cloudflare account | a second account (first one was at its free limits) | `1995e0cc30f387784803caefa82b3397` |
| D1 (sign-in) | `learn-mcp-step-14-auth` | `30cd7cc0-70f9-4375-8881-ef89727e4a07` |
| KV | `learn-mcp-step-14-settings` | `03cfccc6c73e43cd86825189971528b8` |
| Queue | `learn-mcp-step-14-order-imports` | `ee1466a4d0904253b7e477c559b85ddb` |
| Queue | `learn-mcp-step-14-order-imports-dlq` | `aa7a8f0ca87d4e8cb6c122bc6d479409` |
| Hyperdrive, caching off | `learn-mcp-step-14-prod` | `73b60b925b0641bfac300eb23c97835a` |
| Neon, shared tier | project `learn-mcp-step-14`, branch `step-14` | `br-twilight-scene-bntchrbe` |
| Neon, enterprise tier | project `learn-mcp-step-07-enterprise`, branch `step-14` (from `step-13`) | `br-long-flower-ber8ffa8` |

- **Why a new Neon project:** `learn-mcp-step-05` was at the free plan's 10 branches. So the shared branch was not made from step 13's branch; all migrations were run on the new project instead.
- **Enterprise branch `step-08-dev` was deleted** to make room for `step-14`, after I approved it. Step 8's enterprise scripts for local development no longer have a database.
- There is no `step-14-dev` branch, so every "dev" database script changes the live branch.
- The enterprise database is not connected to the deployed Worker. A dedicated company gets a clear error, never the shared database.

## SDK upgrade

The Tasks extension is not in `@modelcontextprotocol/server` 2.4.0, so this step uses 2.6.0. `agents` 0.35.0 asks for exactly 2.4.0, so `package.json` has an `overrides` entry that makes it use 2.6.0. Remove the override once `agents` asks for 2.6.0 or later.

## Migration 014

Adds `from_month`, `to_month` and `approx_orders`, the statuses `awaiting_size_confirmation` and `cancelled`, and a limit of 24 months. It drops four CHECK rules and one index and adds them back with the new limits, because Postgres can't edit a CHECK rule in place. No table, column or row is deleted. It was applied to both `step-14` branches after I approved it with the DROPs listed. Row-level security is still forced, and `stockroom_app` still can't DELETE.

## Tests and deploy

- Typecheck clean. `npm test`: **1068 of 1068 pass** (58 files), also after the real Hyperdrive ID went in.
- **Tenant isolation:** another company, a teammate and a made-up task ID get the same "Task not found" from `tasks/get`, `tasks/update` and `tasks/cancel`.
- **Cancel** terminates the Workflow run. **A starter removed** while the task waits in `input_required` has the task cancelled, with nothing added up.
- With the owner, admin, terminate and membership checks taken out on purpose, 15 of 43 tests failed. The checks were then put back.
- Deployed version `acdbaec8-6889-407f-bb2b-d342754c8de4`. Without a token `/mcp` answers 401, and the sign-in metadata answers 200. The Workflow and both queues are attached.

## Trying it in the clients

| Test | Claude | ChatGPT |
| --- | --- | --- |
| 1. January to March 2026 | Pass: widget, Rs 203,060, 32 orders, 189 units (checked against the orders in Neon) | Pass: same figures as Claude, checked in Neon, 17.5 s. Its text said "not yet completed" while the widget went on to show the finished report |
| 2. November 2025 to December 2026 (14 months) | Pass: Claude asked in the chat, I said yes, one report, Rs 839,290, 125 orders, 11.5 s | Pass: ChatGPT asked in the chat first, I said yes, one report, same figures as Claude, 47 s |
| 3. October 2025 to December 2026, answer "no" | Pass: I said no, and no third report was made (checked in Neon) | Pass: ChatGPT asked, I said no, and no report was made |
| 4. List the latest reports | Pass: the two reports, right figures | Not run as its own prompt; checking one report by ID worked |
| 5. Approve a report | Pass: published at 20:11:10 UTC, Workflow run complete, 8 steps. Claude first said it couldn't approve from there; it worked once I named `approve_report` and the report ID | Pass on the second try: published at 20:29:40 UTC. The first time I said it was done, Neon showed no approval |
| 6. The other company's report ID | Not tried from this side | Pass: I gave it the Claude company's report ID. "No sales report with that ID in this company" |

Screenshots: `claude.png`, `claude-2.png` and `chatgpt.png`. The long ones are several screens joined together.

**Tasks support, honestly:** the step's README says Tasks is generally available in Claude for Pro, Max and Ultra plans. In my chat, Claude used the fallback: it asked in the chat and checked with `get_report_status`, with no task form. ChatGPT did the same. So the Tasks path is proven by the local tests only, and not yet seen in a real client.

Each client signs in as its own company. Both had to be registered before they could connect (the trap from steps 11 to 13). Claude registered them as shared tier and added the demo sales and policies (`company-a` for the Claude company, `company-b` for the ChatGPT one).

## Known limits

- Cancelling a task has not been seen in a real client. An app without Tasks has no cancel tool.
- In an app with Tasks, the widget gets the report ID only at the end, so it shows "Report is being started" until then, and may stay there if the task is cancelled.
- The widget's list of newest reports doesn't show report IDs, so I had to get the ID another way to approve one.
- Reports are always in PKR, but a new company's currency setting starts as USD. ChatGPT noticed the mismatch. Claude then set the ChatGPT company to PKR in Neon, with my yes (`updated_by` says `script:set-currency`). It also changed the Claude company by mistake, after misreading my answer, and put it back to USD. An admin can change it with `update_company_settings`.
- Once a report is built, the widget stops checking, so a later approval shows only after a new check.
- A 24-month report has not been run on the live free plan. 14 months worked.
- `tasks/update` and `tasks/cancel` don't count toward the write limit.

## Mix-ups

- Claude's first deploy command needed PowerShell 7 and failed in my Windows PowerShell 5.1. Nothing was deployed by that try.
- `BETTER_AUTH_SECRET` can't be set before the Worker exists, so it went in with the first deploy, from a temporary file that the command then deleted.

## Who did what

- **Me (Asad):** opened the second Cloudflare account, approved the plans, the branch deletion, migration 014 and the widget, made every commit, ran the deploy, signed up in Claude and signed up in ChatGPT, typed every prompt in both apps and took the screenshots.
- **Claude:** wrote the code and tests, created the cloud resources, applied the migrations, registered and seeded both companies, set the currency, checked the results in Neon and drafted these notes.

## Practice

Practice: **TO DO (Asad)**

## Reflection

**TO DO (Asad): three lines in my own words.**

- What I learned: I learned how the MCP Tasks extension handles long-running jobs by connecting task handles with Cloudflare Workflow instances, allowing clients to track progress, retrieve results, and cancel tasks.
- What was hard, and how I got past it: The challenging part was understanding task lifecycle management, tenant ownership checks, cancellation, and handling user confirmation through input_required. I worked through these concepts by understanding how Tasks and Workflows work together.
- What I will learn next on my own: Next, I will learn how to manage and coordinate multiple long-running tasks while improving reliability, security, and user experience in MCP applications.
