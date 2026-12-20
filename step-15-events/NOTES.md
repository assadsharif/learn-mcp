# Step 15 notes: Events

Live MCP URL: https://learn-mcp-step-15.asad-misrani-sharif.workers.dev/mcp

> Claude drafted these notes from the work log. The reflection will be in my own words.

Route: FDE Hackathon
Hours: total 12 to 14

## What was built and how to run it

The sales server now announces two business events, `order.created` and `sales.threshold_reached`. Apps that support MCP Events can subscribe by webhook. Any other app reads the same events with the `list_recent_events` tool. An admin sets the monthly target with `set_monthly_sales_target`.

- Run locally: `npm install`, then `npm run dev`. It needs `.dev.vars` and `.env`; see `.dev.vars.example`.
- Tests: start Docker Desktop, then `npm run db:test:up` and `npm test`.
- Types: `npm run typecheck`.

## Setup and resources

Copied from step 14 and renamed. `compatibilityDate` is `2026-12-20`, with no `nodejs_compat`.

| Resource | Name | ID |
| --- | --- | --- |
| Cloudflare account | the second account, as in step 14 | `1995e0cc30f387784803caefa82b3397` |
| D1 (sign-in) | `learn-mcp-step-15-auth` | `e4ab9198-1796-4479-a006-e11301f1dbfa` |
| KV | `learn-mcp-step-15-settings` | `762919f54098466eb5de878e80e94a57` |
| Queue | `learn-mcp-step-15-order-imports` | `363d53bfb92f40439da1d41541170c1f` |
| Queue | `learn-mcp-step-15-order-imports-dlq` | `6cbca0c7231f49f58180582dd6f71c4c` |
| Queue | `learn-mcp-step-15-events` | `6314e1d1d9a043a69dcc55ad75852b84` |
| Queue | `learn-mcp-step-15-events-dlq` | `7bc40495612042d38b52ce8b78f887ad` |
| Hyperdrive, caching off | `learn-mcp-step-15-prod` | `c6cb8b9602b74910a41a4e9857860c37` |
| Neon, shared tier | project `learn-mcp-step-14`, branch `step-15` (from `step-14`) | `br-winter-pond-bnr3cj0k` |
| Neon, enterprise tier | none (see below) | none |

- **No enterprise branch.** The project `learn-mcp-step-07-enterprise` is at the free plan's 10 branches, and I chose to go on without one rather than delete an earlier step's branch. The deployed config has no enterprise binding, as in step 14. The enterprise isolation tests run on a local Docker database. Scripts that need the enterprise files, such as `db:migrate:all`, don't run in this step.
- There is no `step-15-dev` branch, so every "dev" database script changes the live branch.
- **Cloudflare profile trap:** a profile is bound to a folder. This folder was on the first account until `npx cf auth activate second-account` was run here.
- **Baseline before any event code:** typecheck passes, and all 1,068 tests in 58 files pass (2026-12-20).

## Deploy

- Deployed version `fd23706e-a9ff-47cf-9cde-cae0c94ff732` (2026-12-20). `BETTER_AUTH_SECRET` went in with the first deploy from a temporary file that the command then deleted.
- Checked after the deploy: without a token `/mcp` answers 401, and the sign-in metadata answers 200. The Workflow, both Durable Object classes, all four queue consumers and both dead-letter queues are attached. The `*/5` cron ran at 13:50 UTC without an error.
- **Connecting trap (again, as in steps 11 to 14):** my first connection from Claude signed in, then got 403, because a new company has no row in the Neon `tenants` table. With my yes, Claude registered it as shared tier and added the demo sales (10 products, 125 orders). `find_products` then found nothing, because it searches by meaning and the new products had no embeddings. Claude ran `embed:step-15`, with my yes: 10 product embeddings and the 3 demo policies from `company-a`.
- Webhook delivery is proven by the local tests only (see "Webhook try in ChatGPT").

## Design

**How an event travels.** `create_order` and `submit_draft` save the order and its event in one Neon transaction (the outbox), then put a small message on the events queue and answer. The queue consumer delivers the event and marks it published. A rolled-back order leaves no event. If the queue message is lost, the `*/5` cron finds events that have waited more than 2 minutes.

**Two events.** `order.created` (order ID, number, date, total, units, customer name) and `sales.threshold_reached` (month, total, target). No email, phone or address. Every event has its own ID, so a receiver can drop a copy.

**Where the state lives, and the trade-off.**

- *Webhook subscriptions:* one `CompanyEvents` Durable Object per company (`org:<orgId>:events`). Keeping them in each person's `UserState` object would be simpler, but a company-wide event would then have to find every subscribed user, and nothing lists them. One object per company gives one place to fan out. The price is that it holds every member's subscriptions, so each subscriber's membership is checked again just before every delivery.
- *Threshold already announced:* the `threshold_notices` table in Neon, not a Durable Object, so the check is part of the order's own transaction. One row per company, month and target means it can fire only once.

**Example flow: an event leads to a report.** `sales.threshold_reached` arrives (or shows in `list_recent_events`). The model tells the user and offers `generate_sales_report` for that month. Only after a yes does it start the step 14 task, and the `TaskStatus` widget shows the progress. An event never starts work by itself. I have not run this flow live.

**How to trigger each event.** Create an order for `order.created`. For the other, set a target with `set_monthly_sales_target`, then create an order dated today that takes the month past it. Check both with `list_recent_events`.

**My decision: no enterprise branch.** The enterprise Neon project was full (10 of 10 branches on the free plan). I skipped the branch rather than delete one from an earlier step that may still be graded. The cost: enterprise isolation passes in the local tests, but it has not been tested on the live server, so a problem that shows only there could be missed.

## Client support for Events (checked 2026-12-20)

From the [client support matrix](https://modelcontextprotocol.io/extensions/client-matrix):

- **Claude (web, Desktop, Code):** no Events support listed, so Claude uses the `list_recent_events` tool.
- **ChatGPT:** webhook delivery only, in eligible chats ([OpenAI docs](https://developers.openai.com/plugins/build/mcp-events)).

### Webhook try in ChatGPT

I asked ChatGPT to monitor `order.created`. It read the events with `list_recent_events`, then offered a scheduled check instead, and said my plan has no hourly automations. I did not turn on the daily one. The server logs show no `events/subscribe` call, so **no webhook was delivered to a real client**.

SO-1502 (Rs 150), made in another chat, still got its event, published in about 7 seconds.

Possible reasons, neither proven:

- My ChatGPT plan or chat is not eligible for MCP Events.
- OpenAI's docs look for `capabilities.events` in the server's answer, while the MCP SDK announces Events under `capabilities.extensions`.

## Tests (2026-12-20)

- Full run with the event code: 1,118 of 1,119 tests passed, in 60 files, in about 13 minutes. One failed: the `playbook.test.ts` check that company A never sees company B's playbook ran past its 30-second limit. No wrong data was reported.
- Run again on its own, twice: 9 of 9 passed both times, and that test took 2 to 6 seconds. The PC had little free memory during the full run, which is the likely cause but is not proven. A second full run later the same day was fully green: 1,119 of 1,119 tests in 60 files, in about 10 minutes.
- Typecheck passes.

## Client tests: Claude (2026-12-20)

| Test | Result |
| --- | --- |
| `create_order` SO-1501 (Rs 1,940) | One `order.created` event, published from the outbox about 7 seconds later by the queue |
| Monthly target Rs 3,000, then SO-1502 (Rs 1,850) | `order.created` and one `sales.threshold_reached` (Rs 3,790), saved at the same moment |
| SO-1503 (Rs 150), already over the target | `order.created` only: the threshold event did not fire again |
| `list_recent_events` | All four events, newest first. No email in any payload |

Claude read these with the fallback tool `list_recent_events`, not through the Events extension.

## Client tests: ChatGPT (2026-12-20)

ChatGPT signed in as its own company, which Claude registered with my yes (shared tier, demo sales, embeddings, the `company-b` policies).

| Test | Result |
| --- | --- |
| `list_recent_events` before any order | 0 events, while the Claude company had 4 |
| `create_order` SO-1501 (Rs 310) | Saved. The Claude company already had an SO-1501: order numbers are unique per company |
| `list_recent_events` again | Only its own SO-1501, Rs 310 |

**My wrong guess:** I expected ChatGPT to see the Claude company's 4 events. It saw none, because the company comes from the verified token and row-level security hides every other company's rows.

## Who did what

- **Me (Asad):** approved the plan, the Cloudflare resources and the choice to have no enterprise branch, asked Claude to make the Neon branch, created the Hyperdrive config, ran the deploy, signed up in Claude and in ChatGPT, typed every prompt in both apps, took the screenshots, recorded the defence and wrote the reflection. I also switched to a faster Claude model to save time.
- **Claude:** created the Cloudflare resources and the Neon branch, applied the sign-in migrations, wrote the local settings files, the event code and its tests, applied migration 015, registered and seeded both companies with my yes, ran the checks and drafted these notes.

## Project defence

- Defence video: https://drive.google.com/file/d/13Tc1sBJKtlbUrbxoFm8MpPuT7tYe2W0a/view?usp=sharing

## Practice 

- Second try, after hints from Claude (10 of 15): 1 B, 2 A, 3 A, 4 C, 5 B, 6 A, 7 A, 8 C, 9 B, 10 D, 11 B, 12 B, 13 A, 14 D, 15 C


## Reflection – Step 15: Events

- I learned how the MCP Events extension enables servers to notify clients about important business changes using subscriptions, event delivery, and Cloudflare Queues. I also understood event deduplication, tenant isolation, and how events can work together with Tasks and widgets.
- The challenging part was understanding reliable event delivery, preventing duplicate notifications, and ensuring events never cross company boundaries. I overcame this by understanding the transactional outbox pattern, tenant-aware subscriptions, and event IDs.
- Next, I will explore how to build more advanced event-driven AI applications where multiple services and agents can communicate reliably and respond automatically to business events.
- I expected ChatGPT to show 4 events, but it returned 0. This helped me understand that the company is identified through the token.