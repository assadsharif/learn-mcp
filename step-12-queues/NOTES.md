Live MCP URL: https://learn-mcp-step-12.asadsharif.workers.dev/mcp

# Step 12 notes

## Setup (copying step 11)

Done on 2026-12-15.

**What was copied and renamed.** The step 11 source and config files were copied into this folder. The bootcamp's `README.md` was left as it was, and `NOTES.md`, the screenshots, `node_modules/`, `.cloudflare/`, `.wrangler/`, `dist/`, `.env` and the step 11 `.dev.vars` files were left out. `.dev.vars.workers-ai` was copied as a plain file, without opening it. Step 11 became step 12 everywhere it names something: the Worker `learn-mcp-step-12`, the package, the MCP server name, `BETTER_AUTH_URL`, the `db:*` script names, the env file names, the test container `learn-mcp-step12-testdb` and the test databases. Comments that say which step built a feature still say "step 11". `compatibilityDate` is `2026-12-15`, with no `nodejs_compat`.

**Resources created for step 12.** None of them are shared with step 11.

| Resource | Name | ID / parent |
| --- | --- | --- |
| D1 (sign-in data) | `learn-mcp-step-12-auth` | `2cc51024-b4dc-48ed-9d29-6ee643238d59`. Auth migrations applied locally only so far |
| KV (settings cache) | `learn-mcp-step-12-settings` | `3f795ca2e007403dbaa0c07c51c1c558` |
| Neon branch | `learn-mcp-step-05` / `step-12` | `br-rough-block-bdgtvpey`, made from `step-11` |
| Neon branch | `learn-mcp-step-05` / `step-12-dev` | `br-hidden-shadow-bd01icky`, made from `step-12` |
| Neon branch | `learn-mcp-step-07-enterprise` / `step-12` | `br-rapid-wave-be9g0p24`, made from `step-11` |
| Neon branch | `learn-mcp-step-07-enterprise` / `step-12-dev` | `br-snowy-dust-bezr04ov`, made from `step-12` |
| Hyperdrive | `learn-mcp-step-12-prod` | `38cf9d0165aa448dac9693f68687f405`, pointing at `learn-mcp-step-05` / `step-12` (direct host), as `stockroom_app`, caching off. Created at deploy (instruction 7) |
| Hyperdrive | `learn-mcp-step-12-enterprise-prod` | **not created yet**, and not in the deployed config (same as step 11) |

Each branch's parent was read back after it was created.

**Neon branches deleted to make room.** `step-11-dev` and `step-10-dev`, in both projects (four branches). I approved this on 2026-12-15. Both projects were at the free plan's 10 branches, and Neon won't delete a branch that has children. `step-11-dev` was made from `step-10-dev`, so both had to go, and `step-12-dev` is made from `step-12` instead of from `step-11-dev`. Before deleting, Claude checked that no Hyperdrive config pointed at any of the four, so the live Workers aren't affected. Steps 10 and 11 can no longer run locally against Neon with their old `.env` files.

**Checks after setup.**
- Migrations 001 to 011 are applied on all four branches, with nothing pending (`db:status:all`, `db:status:all:dev`).
- `db:check-role` and `db:check-role:step-12` both PASS.
- The owner can log in on all four branches, and `stockroom_app` can log in with both local strings in `.env`.
- `npm run typecheck` passes.
- `npm test`: 789 of 790 pass. The one failure is expected: "gives each HYPERDRIVE* binding a different id" fails because the Hyperdrive id is still a placeholder.

## Limits

- **Hyperdrive: 10 of 10.** One config has to be freed before step 12 can deploy. Step 11's enterprise config is waiting for a place too.
- **D1: 9 of 10.** Step 13 takes the last one.
- **Neon: 10 of 10 branches** in both projects again, so step 13 needs another clean-up.

## Mix-ups (recorded honestly)

- The plan was to reuse step 11's passwords and change only the host. That failed for `stockroom_app` on the enterprise `step-12-dev` branch (wrong password), because `step-11` and `step-11-dev` had different passwords there. Claude set that role's password, on that new branch only, to the dev password already in step 11's `.env`. It was never shown. The enterprise `step-12` branch still has the password it got from `step-11`.
- Neon answered "401" to both `step-12-dev` create calls, but the enterprise one had in fact been created. Claude read the branch lists before retrying, so there is no duplicate.
- The first `.dev.vars` came out with both settings on one line. Claude wrote it again with a new secret.

## Who did what

- **Me (Asad):** asked for the setup, and approved the four branch deletions.
- **Claude:** ran all the commands: the copy and renames, the D1 database, KV namespace and Neon branches, the git-ignored connection files, and the checks and tests.

## Queues (instruction 3)

Claude created both queues with `cf queues create` on 2026-12-15, after I approved it, and read them back with `cf queues list`. Both keep messages for 24 hours (`message_retention_period` 86400). They have no producer or consumer attached until the Worker is deployed.

| Queue | Name | ID |
| --- | --- | --- |
| Dead-letter queue (created first) | `learn-mcp-step-12-order-imports-dlq` | `6ac814341f204c3181299b9f484ae0e0` |
| Order imports | `learn-mcp-step-12-order-imports` | `66312ca08e584948ad67af77e8257d20` |

**Consumer settings** in `cloudflare.config.ts`, written by Claude:
- Batch size: up to 10 messages per call.
- Batch timeout: 5 seconds, if the batch isn't full sooner.
- Retries: 3 after the first try.
- Retry delay: 30 seconds.
- Concurrency: at most 2 consumer calls at once.
- Dead-letter queue: `learn-mcp-step-12-order-imports-dlq`. Its own consumer is added in instruction 5.

**Checks.** `npm run typecheck` passes and `env.ORDER_IMPORTS` has the type `Queue`. `npm test`: 789 of 790 pass, and the one failure is still the Hyperdrive placeholder.

## bulk_import_orders (instruction 4)

**What it does.** An admin sends CSV text. The tool checks the file's shape, records the import in Neon, puts the rows on the queue and answers with an import ID. No orders are saved yet: the consumer that saves them is instruction 5, and `get_import_status` is instruction 6.

**What was added**
- `db/migrations/012_order_imports.sql`: `order_imports` (one row per import) and `order_import_rows` (one row per CSV line once it is handled, for instruction 5). Both have forced row-level security and the company in every key.
- `src/imports.ts`: the CSV reader, the shape checks, the batches and the queue message's schema.
- `src/import-store.ts`: the queries on `order_imports`.
- The tool in `src/index.ts`, and the import ID and batch count in `src/log.ts` (never anything from the file).

**Decisions**
- Admins only (my decision). A member gets a 403 and nothing is recorded.
- Header: `order_number,order_date,customer_email,product,quantity`, in that order, with an optional sixth column, `unit_price`.
- Limits: 100,000 bytes, 1,000 rows, 20 lines per order, 200 characters per value.
- Up to 50 rows per message. An order is never split between messages, so some batches hold fewer than 50.
- A broken file shape refuses the whole file. A bad value (unknown customer, wrong date) fails only its own order or row, later, in the consumer.
- Each message carries the step 7 envelope (company, user, request), and never the role.
- Annotations: not read-only, not destructive, idempotent, not open-world.
- The same file sent again by the same person joins the unfinished import. A unique index enforces it, so a double click can't start two.
- `sent_at` records that the queue accepted the messages. If the Worker stops before that, sending the file again sends the messages instead of answering "already queued" forever.

**Price (my decision, 2026-12-15).** I chose an optional `unit_price` column, so old orders keep the price they were sold at. Where it is empty or left out, the product's list price at import time is used. The consumer (instruction 5) checks the value.

**Checks on 2026-12-15.** `npm run typecheck` passes. `npm test`: 878 of 879 pass, and the one failure is still the Hyperdrive placeholder. The queue is replaced by a spy in these tests, so no message has gone through a real queue yet.

**Migration 012** is applied to the two `step-12-dev` branches only. The two `step-12` branches need it before the deploy (`npm run db:migrate:all`).

**Who did what.** Me (Asad): asked for the tool and decided admins only. Claude: wrote the code, migration and tests, ran the checks and applied the migration to the dev branches.

## Queue consumers (instruction 5)

**What it does.** The Worker's `queue()` handler takes the messages from `bulk_import_orders` and saves the orders. For each message it checks that the import belongs to that company and person, looks up the person's role again in D1, checks the values, saves the good orders through the tenant router, and records every CSV line as imported or failed with a reason. A second consumer handles the dead-letter queue.

**What was added**
- `src/imports-consumer.ts`: both consumers. Its first comment explains what retries.
- `src/import-check.ts`: the value checks (dates, quantities, prices, orders whose lines disagree).
- `src/member-role.ts`: the role lookup, shared by `/mcp` and the consumer, and the one rule for who may import (admins).
- `forEnvelope` in `src/db.ts`: the tenant router for work with no request behind it.
- An optional price per line in `createOrder`. `create_order` and `submit_draft` never use it.
- The dead-letter queue's trigger in `cloudflare.config.ts`.
- No new migration: 012 already had both tables.

**What retries**

| What happened | Retry? | Why |
| --- | --- | --- |
| Neon or Hyperdrive doesn't answer, or the connection drops | Yes | It may work in a minute |
| D1 can't be read, so the role is unknown | Yes | Not knowing is neither a yes nor a no |
| The company's database isn't connected to the Worker | Yes | The setup can be fixed. It never falls back to the shared database |
| A bad date, quantity or price; an unknown customer or product; a number already used | No | The same file gives the same answer. The order fails with a reason |
| The person was removed or demoted | No | The import is marked refused, with the reason |
| The import is another company's or another person's | No | Nothing is written |
| The message isn't in our shape | No | Nothing is written, and it is logged |

The main queue tries 4 times in all, waiting 30, 60, then 90 seconds. The dead-letter consumer also needs Neon, so it tries every 30 minutes, up to 40 times (20 hours). The Workers Free plan keeps a message for 24 hours, not four days.

**Why a repeat never makes a duplicate.** A message's orders and its line records (key: company, import ID, row number) are saved in one transaction, so both are there or neither is. A line that is already recorded is skipped.

**Decisions**
- An order is saved whole or not at all: one bad line fails its order, never the other orders.
- The same product twice in one order is refused, not added up, because the two lines may have different prices.
- If the person is removed mid-import, orders already saved stay. Getting the role back doesn't restart the import.

**Limits to know about**
- "Today" is the UTC date, so between midnight and 5 a.m. in Pakistan an order dated today is refused as a future date.
- If Neon stays down for more than 20 hours, the dead-letter message is lost and the import stays unfinished.

**Checks on 2026-12-15.** `npm run typecheck` passes. `npm test`: 925 of 926 pass, and the one failure is still the Hyperdrive placeholder. The tests hand messages to the consumer directly, so the real queues are still untested until the deploy.

**Who did what.** Me (Asad): asked for both consumers. Claude: wrote the code and tests, and ran the checks.

## get_import_status (instruction 6)

**What it does.** With an import ID, it answers how many rows are done, failed and pending, whether the import has finished, why it stopped if it did, and why rows failed. Without an ID, it lists the caller's 5 newest imports.

**What was added**
- `src/import-status.ts`: the queries and the failure summary.
- The read-only tool in `src/index.ts`. No new migration.

**Who sees what**
- Only imports the signed-in user started. I predicted that a member should see an admin's import too. The step asks for the signed-in user's imports only, so Claude followed the step.
- A colleague's import, another company's import and an ID that doesn't exist all get the same "no import with that ID" answer, so nobody can find out that an import exists.
- Someone demoted after starting an import can still read its status.

**Keeping it small.** It shows the first 20 failed rows, with rows that have their own problem first, and counts all the failures by kind of reason (at most 10 kinds). In a test with 1,000 failed rows, the failure summary stays under 4,000 characters.

**Checks on 2026-12-15.** `npm run typecheck` passes. `npm test`: 945 of 946 pass, and the one failure is still the Hyperdrive placeholder.

**One test failure, cause not found.** In the first full run, the "5 newest imports" test failed once: it got 5 imports, but not the expected 5 in the expected order. It ran after another test had timed out. The next full run passed with that test unchanged, and four tries at recreating the timeout didn't bring it back. Claude also watched the test database's clock, since the list is sorted by time, and saw no jump. The query already had a fixed order for imports with the same time, so a tie does not explain it. The test now sets its own times instead of relying on the clock, and also checks the tie. The status tests then passed 20 times in a row. Look at it again if it comes back.

**Who did what.** Me (Asad): asked for the tool and answered the prediction question. Claude: wrote the code and tests, and ran the checks.

## Deploy (instruction 7, 2026-12-15)

**Deployed.** Version `0e5e0877-f820-4fca-9cb5-93ce3f89a071`, 16:20 UTC. I ran the command myself, because my PC's permission setting refused it from Claude (as in step 11).

**Done on 2026-12-15 (Claude, after I asked for the deploy; only step 12's own resources)**
- [x] Migration 012 on both `step-12` branches (`npm run db:migrate:all`). `npm run db:check-role:step-12`: PASS.
- [x] Sign-in tables in the online `learn-mcp-step-12-auth` (`npm run auth:migrate:remote`): `0001_better_auth.sql` and `0002_sso_provider.sql`.
- [x] Both queues read with `npx cf queues metrics get`: backlog 0 messages, 0 bytes.

- [x] Freed a Hyperdrive config: Claude deleted `learn-mcp-step-09-enterprise-prod` (`130c29cbd82b4d8cafafd299fd30676c`) after I chose it. In the live step 9 Worker, the enterprise company has no database now. The main company isn't affected, and no Neon data was deleted. To undo it: create the config again, put the new ID in step 9 and redeploy step 9.
- [x] Created `learn-mcp-step-12-prod` and put its ID in `cloudflare.config.ts`. The password went from a git-ignored file to Cloudflare without being printed. The account is at 10 of 10 again.
- [x] `npm run typecheck` passes. `npm test`: **946 of 946 pass**.

- [x] Deployed with a temporary secrets file that held a new `BETTER_AUTH_SECRET`, then was deleted. (Step 11's trap: cf refuses a new Worker without the secret.)
- [x] Checked by Claude on the live server: `POST /mcp` without a token answers 401 and points to the sign-in metadata; both metadata pages answer 200 with step 12's address; that version gets 100% of the traffic; `learn-mcp-step-12` is the consumer of both queues with the settings in `cloudflare.config.ts`; the Durable Object namespace `learn-mcp-step-12_UserState` exists.
- [x] Backlog after the deploy (`npx cf queues metrics get`): 0 messages in both queues.

**Still to do**
- [x] Clicked **Reconnect** in Claude (16:34 UTC): every `/mcp` call answers 200 now.
- [x] Prompts 1 and 2 in Claude: 13 rows saved, 9 failed, as expected (see "Client tests: Claude").
- [x] Saved `claude.png` and ran prompt 4 in Claude (see "Client tests: Claude").
- [x] Signed in from ChatGPT (Edge) and had its company registered, seeded and embedded.
- [x] Connected ChatGPT to Step 12 (17:32 UTC).
- [x] Imported the sample in ChatGPT and saved `chatgpt.png`.

**First connect in Claude (2026-12-15)**
- My first try showed `ERR_CONNECTION_RESET` in Chrome. Workers Logs had no such request, so the connection was cut before it reached the server. Claude then got 16 of 16 answers from the same PC, and my reload worked. What cut it is unknown.
- I created a new account, because step 12 has its own sign-in database. The token step answered 200 after 5.7 s.
- Claude then showed "Can't connect. Server not responding". The real reason was 403 `not_registered` (16:28:36 UTC): the server refuses a company that isn't in the `tenants` table. This is step 11's trap again.
- After my OK, Claude ran these for my new company (`QZT310uyN5v5lb7mwtGjzqhPH58pXGv7`), on `learn-mcp-step-05` / `step-12` only:
  1. `db:set-tier:step-12`: registered on the shared tier.
  2. `db:seed:step-12`: 7 customers, 7 categories, 10 products, 125 orders, 249 order lines, 245 sheet rows.
  3. `embed:step-12` with `policies/company-a`: 3 documents, 15 passages and 10 product descriptions, with `@cf/baai/bge-m3`.

**First try of prompt 1 in Claude: nothing was imported.** Claude reviewed the file itself, listed its problems and asked what I wanted, instead of calling `bulk_import_orders`. Its review had mistakes: it counted 14 orders (there are 16), it missed line 18 (a product that doesn't exist), and it treated blank prices as a problem (the column is optional). The server log and Neon confirm that no import was started. My next message says that blank prices are allowed and that the bad rows are there on purpose.

The enterprise database stays out of the deployed Worker, as in step 11, unless a second Hyperdrive config is freed.

**Chrome's connection reset came back when I connected ChatGPT (2026-12-15, about 17:00 UTC)**
- ChatGPT's own calls reached the server at 16:55, but my browser's sign-in request never did.
- Claude reproduced it on my PC with Chrome in empty temporary profiles, on the plain `/sign-in` page. Step 11's page failed the same way, so it isn't step 12's code.
- Chrome can hide the site's name while connecting (Encrypted Client Hello, ECH). Over normal TCP connections, 6 of 6 tries with ECH were reset, and 12 of 12 without it worked. `curl` worked every time (it made no ECH connections that we know of). Chrome sometimes gets through over QUIC, which is why a reload can help.
- So something between my PC and Cloudflare seems to cut ECH connections. Whether that is the Wi-Fi router, the internet provider or something else is not known.
- Edge worked in 8 of 8 tries, and I connected ChatGPT there. (10 reloads in Chrome had not helped.)

**ChatGPT connected in Edge (2026-12-15)**
- I made a second Stockroom account at 17:15:45 UTC, with its own company, "Newzo ment's company" (`mThcvFgxAWAvl7Kz9rhQI8z8Dqo1jD5Z`, "company B"). ChatGPT got its access token at 17:16:04.
- ChatGPT then showed "We couldn't confirm the connection". The reason was 403 `not_registered` again.
- After my OK, Claude ran `db:set-tier:step-12` (shared), `db:seed:step-12` (7 customers, 10 products, 125 orders) and `embed:step-12` with `policies/company-b` (3 documents, 15 passages, 10 product descriptions), for this company only.
- **Tenant isolation, checked read-only in Neon as `stockroom_app`:** after Claude's import for company A, company B has exactly its 125 demo orders, no IMP orders and no imports.

**The cost of freeing step 9's Hyperdrive config, seen live (2026-12-15, 17:29 UTC)**
- In ChatGPT, my first question went to my older "Stockroom Step 09" connector instead of Step 12, and got "The sales database didn't answer. Nothing was changed."
- Step 9's log: `list_orders` was routed to `tier=dedicated binding=HYPERDRIVE_TENANT_ENTERPRISE` and failed with `db_error` (58000). That is the config deleted today, so this is the cost I accepted, and not a fault in step 12. The server failed safely: it didn't fall back to the shared database.
- My ChatGPT account in step 9 is that enterprise company, so **step 9 doesn't work from ChatGPT until this is undone**. Step 9's files and its notes were not changed.
- To undo it when a Hyperdrive slot is free: create the config again, put its new ID in step 9's `cloudflare.config.ts`, and redeploy step 9.
- Lesson: pick the right connector with `@` when several Stockroom steps are connected.

## Sample import (instruction 7)

`samples/order-import-sample.csv` has 22 rows in 16 orders. It uses the demo customers and products, so the company must be seeded first. Expected: **13 rows done, 9 failed, finished with errors**. Claude ran the file once through the real tool and consumer on the local test database and got exactly this.

| Line | Order | Why it should fail |
| --- | --- | --- |
| 15 | IMP-0009 | The date is in the future |
| 16 | IMP-0010 | Quantity 0 |
| 17 | IMP-0011 | Quantity "ten" |
| 18 | IMP-0012 | No product "Olive Oil 1L" |
| 19 | IMP-0013 | No customer with that email |
| 20 | SO-1101 | The order number already exists in the demo data |
| 21 | IMP-0014 | Price 12.345 has 3 decimals |
| 22 | IMP-0015 | Line 23 of the same order has a problem |
| 23 | IMP-0015 | Its date differs from line 22 |

**Prompts for Claude and ChatGPT** (attach the CSV to the first one)
1. Import the attached CSV of past orders into Stockroom exactly as it is. Don't fix or leave out any rows, even if they look wrong. Give me the import ID.
2. Check that import. If it isn't finished, wait a little and check again. When it is, tell me how many rows were saved, and list each failed line with its reason.
3. List our orders from 1 March to 30 June 2025. What unit price did Cooking Oil 1L have in IMP-0001, and what did Ghee 1kg have in IMP-0003? (Expected: 560 from the file, and 720, the list price.)
4. Import the same file again and check it. (Expected: nothing is saved twice; the 8 good orders now fail with "already exists".)

## Client tests: Claude (2026-12-15, claude.ai)

I ran the prompts by hand in claude.ai. Claude Code wrote the prompts, and afterwards checked Workers Logs, Neon and the queues, read-only.

- **First try: nothing imported.** Claude reviewed the file and asked what to do, instead of calling the tool. Details are in the Deploy section.
- **Second try, saying the bad rows were deliberate: PASS.** Import `746a57bc-facf-4231-834a-ebe52ad3ccee`: 22 rows queued in 1 message, **13 saved and 9 failed**, finished with errors. All 9 lines and reasons match the table above.
- **Neon:** the company went from 125 to 133 orders (IMP-0001 to IMP-0008). `order_import_rows` holds 22 rows, 13 imported and 9 failed. Prices in the file were kept (Cooking Oil 1L at 560.00 in IMP-0001), and blank ones got the list price (Ghee 1kg at 720.00 in IMP-0003).
- **Workers Logs (UTC):** `import_queued` at 16:40:01, the consumer started at about 16:40:08, and its one message ended `ok` at 16:40:16. No retries, and nothing went to the dead-letter queue.
- **Backlog after the import** (`npx cf queues metrics get`): 0 messages and 0 bytes in both queues.

**The same file again (prompt 4): PASS.** Import `8327b971-3854-48f2-b99c-bc74edada67e`: **0 saved, 22 failed**.
- My prediction was 9 rows saved. That was wrong: the 13 good rows were already in the company, and the 9 bad rows were still bad.
- 14 rows said "Order number already exists" (the 13 from IMP-0001 to IMP-0008, and SO-1101). The other 8 failed for the same reasons as before.
- Neon (Claude checked, read-only): still 133 orders, and the IMP orders still have their 13 lines, so nothing was saved twice.
- Log: the consumer ended `ok` at 16:48:58 UTC with no retry. Backlog: 0 in both queues.
- What protects this case is the order number, which is unique in a company. The import ID and row number protect a different case: the same queue message delivered twice.

**Seen in the log**
- The consumer needed about 8 seconds for 16 orders, because each order takes several round trips to Neon. A file with hundreds of orders will take minutes, not seconds.
- `finished_at` is the time the last transaction started, so it was about 8 seconds early here.
- One `/mcp` call from claude.ai at 16:39:02 was canceled after 94 seconds, before the import started. It didn't affect the import. The cause is unknown.

## Client tests: ChatGPT (2026-12-15, chatgpt.com in Edge, company B)

I ran the prompts by hand in ChatGPT. Claude Code wrote them, and checked Workers Logs and Neon, read-only.

- **Tenant isolation: PASS.** Before importing anything here, I asked for our orders from 1 March to 30 June 2025 and any IMP- order numbers. ChatGPT, using Stockroom Step 12, found 0 orders. In Neon, company A (Claude) has 8 orders in those dates, all IMP- orders, and company B has none. The log shows the call at 17:33:13 UTC, on the shared tier, so both companies use the same tables and row-level security kept them apart.
- **Sample import: PASS.** Import `c40001d3-5238-4423-b13e-ad65434c53b9`: 22 rows queued in 1 message at 17:35:02 UTC, **13 saved and 9 failed**, the same as in Claude. Company B went from 125 to 133 orders.
- My prediction was "0" (read as 0 rows saved, because IMP-0001 to IMP-0008 already existed in company A). That was wrong: order numbers are unique per company, so company B can have its own IMP-0001.
- Log: the consumer's one message ended `ok` at 17:35:29 with no retry. Backlog afterwards: 0 in both queues.

## End-of-step check (2026-12-15, before committing)

Run by Claude:
- `npm run typecheck` passes. `npm test`: **946 of 946** (53 files). `POST /mcp` without a token on the live server: 401.
- Secrets: only `.dev.vars.example` is tracked, and the files to commit hold no keys or connection strings.
- Authority at run time: the tests remove or demote the person after the first of 3 messages. The 50 saved orders stay and the other 60 are refused with the reason.
- Both screenshots show the import being started and the 9 failed rows, with nothing private.

Known limits:
- No message has reached the live dead-letter queue. Its consumer is tested only with hand-made messages.
- The consumer takes about half a second per order, so large files take minutes.
- "Today" is the UTC date (see instruction 5).
- One test failed once and the cause was never found (see instruction 6).
- Step 9's enterprise company has no database until its Hyperdrive config is rebuilt, and step 12 has no enterprise config either.

## File uploads (looking ahead)

Claude wrote this note because I asked it to.

- **Now:** the CSV travels as text inside the `bulk_import_orders` call, so it passes through the model's context. That is why the tool stops at 100,000 bytes and 1,000 rows, and why the model could change or drop rows on the way.
- **Once clients support MCP's File Uploads extension** (still an experimental draft): the server would give the client a short-lived, pre-signed URL for Cloudflare R2, and the client would send the file straight there. The tool would then receive a reference to the uploaded file instead of the CSV text, so the limits could be much higher.
- **Where the file would live:** in R2 under a key that starts with `org:<orgId>:`. The server would build that key from the company in the verified token, never from the file or the tool's input, and would refuse a reference to another company's file.
- **What stays the same:** an uploaded file is still untrusted. The admin check, the size and header checks, the queue, the consumer's checks and `get_import_status` would all stay. The file should be deleted once the import is finished.

## Practice 
- 1 A, 2 D, 3 A, 4 C, 5 D, 6 A, 7 A, 8 C, 9 C, 10 A, 11 B, 12 A, 13 B, 14 D, 15 C (score: 12/15)

## Reflection
1. What I learned: I learned how Cloudflare Queues handle background jobs, process bulk imports in batches, and retry failed messages safely.
2. What was hard and how I got past it: Preventing duplicate records during message retries was challenging, but I understood how idempotent writes and unique constraints solve this problem.
3. What I'll learn next: I'll learn Cloudflare Workflows to build reliable, multi-step background jobs that can survive failures and resume execution.