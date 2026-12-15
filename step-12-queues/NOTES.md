Live MCP URL: (not deployed yet)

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
| Hyperdrive | `learn-mcp-step-12-prod` | **not created yet**. `cloudflare.config.ts` holds the placeholder `PENDING-learn-mcp-step-12-prod` |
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
