# Observability: where to look when something breaks

For the Worker `learn-mcp-step-21` (staging: `learn-mcp-step-21-staging`).

## What the server writes

| Signal | From | Holds | Never holds |
| --- | --- | --- | --- |
| `tool_call` line, one per call | `audited()` in `src/audit.ts` | tool, orgId, userId, requestId, durationMs, outcome, errorType | arguments, replies, names, emails, tokens |
| Other lines | `logEvent()` in `src/log.ts` | the same rule: IDs, counts, codes | the same |
| Audit rows | `audit_events` in Neon | who, which tool, when, how it ended | arguments |
| Traces | `src/trace.ts` | spans `tool <name>` and `db tenant transaction`, with `stockroom.request_id` | the same |

| Event | Meaning | What to do |
| --- | --- | --- |
| `import_message`, outcome `retry` | The database didn't answer; the message comes back | Nothing, unless it keeps coming |
| `import_gave_up` | All retries failed; the lines are reported to the user as failed | Check Neon, then ask the user to import those lines again |
| `import_send`, `error` | The queue refused the messages | Check the queue in the dashboard |
| `po_step` | What the order's run found each time it looked | `missing`: another run took over, or the order isn't there |
| `po_approved` with `selfApproved` | A manager approved their own request | Allowed; useful in a dispute |
| `tenant_lookup` | A token names a company that isn't registered, or its database isn't connected | `npm run db:set-tier -- <company-id> shared` for a new company |
| `audit_failed` | An audit row couldn't be written | Check Neon |

## Follow one request

1. Filter the logs on `tool` and `orgId`, and read the `requestId`.
2. Filter on that `requestId`. The queue's `import_message` lines and the order's `po_step` lines carry it too, so the background half of the work shows up in the same search.

```text
npx cf observability tail --worker learn-mcp-step-21
```

Or in the dashboard: **Workers & Pages**, the Worker, **Observability**. Queue backlog and failed Workflow runs have their own pages.

## Traps

- A call refused before the company is known (401, 403) writes no `tool_call` line. Look at the HTTP status in the invocation log.
- `durationMs` is waiting time, not CPU time.
- The first call after a quiet time is slower, because Neon was asleep.
- Tests record no traces, so spans can be checked only after a deploy. **Not checked yet for this product.**
