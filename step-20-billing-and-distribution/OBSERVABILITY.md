# Observability: where to look when something breaks

This is the step 20 runbook for the deployed Worker `learn-mcp-step-20`. It says what the server writes, where to find it and how to follow one request from the tool call into the background work it starts.

## What the server writes

| Signal | Where it comes from | What it holds | What it never holds |
| --- | --- | --- | --- |
| **`tool_call` log line** | `audited()` in `src/audit.ts`, the one wrapper every tool goes through | `tool`, `orgId`, `userId`, `requestId`, `durationMs`, `outcome` (`ok`, `input_required`, `refused`, `error`), `errorType` when not ok (`forbidden`, `rate_limited`, `confirmation_required`, `not_confirmed`, `tool_error`, or a Postgres/network code for `error`) | arguments, rows, the reply text, names, emails, tokens |
| **Other event lines** | `logEvent()` in `src/log.ts` (`db_route`, `import_queued`, `import_message`, `report_started`, `report_step`, `events_published` and others) | the same rule: IDs, counts, codes; `requestId` where a request is behind the work | the same |
| **Audit rows** | `audit_events` in Neon (step 16, R10) | who, which tool, when, outcome, code | arguments |
| **Traces** | Workers traces (`observability.traces` in `cloudflare.config.ts`) plus the custom spans in `src/trace.ts` | spans `tool <name>`, `db tenant transaction` (tier, binding name), `queue send order-imports` (message count), `workflow create sales-report` (report ID), each with `stockroom.request_id` | the same rule as logs |

`LogEvent` is a closed list of typed fields, and `test/tenancy/secrets-in-logs.test.ts` fails if a line holds any other field. `test/tenancy/tool-call-log.test.ts` checks the `tool_call` line: exactly one per call, a marker argument never appears, a refused call gets `refused` and `forbidden`.

Sampling: logs and traces both at `headSamplingRate: 1` (every request), because a bootcamp server sees little traffic. If traffic grows, lower the trace rate first. Query strings are removed from logged URLs (`redactQueryString: true`), because the OAuth pages carry codes in them.

## Follow one request

Every request gets a fresh `requestId` (`src/identity.ts`). It is on the `tool_call` line, and it rides in the tenant envelope (`orgId`, `userId`, `requestId`) on every queue message and Workflow run:

1. Find the call: filter the logs on `tool` and `orgId`, read its `requestId`.
2. Filter on that `requestId`: you get `db_route`, then `import_queued` (bulk import) or `report_started` (sales report).
3. The queue consumer's `import_message` lines and the Workflow's `report_step` lines carry the same `requestId`, so the background half of the work shows up in the same search.
4. In the trace view, the same request shows the `tool <name>` span with the database, queue and Workflow spans inside it.

Two kinds of background work have no request behind them, so they make a new `requestId`: the events cron sweep (`src/events-consumer.ts`) and the task store's own runs (`src/tasks.ts`).

## Where to look

- **Dashboard:** Workers & Pages, `learn-mcp-step-20`, then **Observability**. Logs: add a filter on a field such as `tool`, `orgId` or `requestId`. Traces: the **Traces** tab, one row per traced request.
- **Live tail in your terminal**, while you reproduce the problem (Claude runs it; you approve):

```text
npx cf observability tail --worker learn-mcp-step-20
```

  Only errors (`console.error` lines, which is every outcome that isn't `ok`):

```text
npx cf observability tail --worker learn-mcp-step-20 --filters '{"filterCombination":"and","filters":[{"key":"$metadata.level","type":"string","operation":"eq","value":"error"}]}'
```

- **Past logs, by query:** `npx cf o11y telemetry query` runs a saved or ad hoc query over Workers Logs (`--timeframe-from`, `--timeframe-to`, `--parameters-filters`, `--view`). Its filter body is long; ask Claude to build it for a field (for example `requestId` equal to one value) and to run it with `--dry-run` first.
- **Metrics:** the Worker's **Metrics** tab (requests, errors, CPU time, duration). The Queue's and the Workflow's own pages show backlog, retries and failed runs.

## Known traps

- **A refusal before the tenant is known writes no `tool_call` line.** A missing or wrong token (401), a missing scope or a company that isn't registered is refused in `protectMcp` before any tool runs, so `audited()` never sees it. Look for the HTTP status in the invocation log instead, and for the `db_route` line that is then missing.
- **The `not_registered` 403 (step 16).** A company created in D1 (Better Auth) but never added to the Neon `tenants` table is refused with 403 on every `/mcp` call, before the tenant context exists (`lookupRoute` in `src/db.ts`). For a new step's D1 database, register its companies in Neon first.
- **`durationMs` is wait time, not CPU time.** In a Worker the clock moves only across I/O, so a slow call is almost always a slow database, queue or fetch. Check the spans to see which.
- **Tests write no traces.** Local `workerd` records nothing when traces are off, and `src/trace.ts` falls back to running the work as is. Spans can only be checked after a deploy.
- **Checked after the first deploy (2026-12-21):** Workers Logs parses each JSON line from `logEvent` into separate fields (`source.event`, `tool`, `orgId`, `requestId`), so a filter such as `event = tool_call` works. The custom spans show up by name (`tool list_orders`, `db tenant transaction`) when you query with all datasets, not only `cloudflare-workers`.

## Step 20: billing lines

| Line | Outcomes | What to do |
| --- | --- | --- |
| `plan_limit` | `limited`: the company has used its month. `usage_error`: the count couldn't be read, so the call was refused | `limited` is normal. For `usage_error`, check the `CompanyUsage` Durable Object. |
| `billing` | `checkout_created`, `checkout_failed`, `upgrade_applied`, `upgrade_duplicate`, `upgrade_stale`, `cancel_applied`, `cancel_duplicate`, `cancel_stale` | `checkout_failed`: check the key and the price IDs. Duplicate and stale are normal. |
| `billing` | `bad_signature` | Many of these after a deploy usually mean the webhook secret is wrong. |
| `billing` | `company_mismatch` | Shouldn't happen: the event named a different company than our record. Look at that session in Stripe. |
| `billing` | `unknown_subscription` | We answered 409, so Stripe sends it again. If it never stops, the subscription wasn't made by this server. |
| `import_message` / `report_step` | `plan_ended` / `cancelled` | Queued work stopped because the plan was cancelled or reduced. |

`logEvent` writes every outcome other than `ok` as an error line, so a normal upgrade also shows up in the errors-only tail above.
