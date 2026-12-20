# Step 15 notes: Events

> Claude drafted these notes from the work log. The reflection will be in my own words.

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
| Hyperdrive, caching off | `learn-mcp-step-15-prod` | not created yet |
| Neon, shared tier | project `learn-mcp-step-14`, branch `step-15` (from `step-14`) | `br-winter-pond-bnr3cj0k` |
| Neon, enterprise tier | none (see below) | none |

- **No enterprise branch.** The project `learn-mcp-step-07-enterprise` is at the free plan's 10 branches, and I chose to go on without one rather than delete an earlier step's branch. The deployed config has no enterprise binding, as in step 14. The enterprise isolation tests run on a local Docker database. Scripts that need the enterprise files, such as `db:migrate:all`, don't run in this step.
- There is no `step-15-dev` branch, so every "dev" database script changes the live branch.
- **Cloudflare profile trap:** a profile is bound to a folder. This folder was on the first account until `npx cf auth activate second-account` was run here.
- **Baseline before any event code:** typecheck passes, and all 1,068 tests in 58 files pass (2026-12-20).

## Who did what

- **Me (Asad):** approved the plan, the Cloudflare resources and the choice to have no enterprise branch, and asked Claude to make the Neon branch.
- **Claude:** created the Cloudflare resources and the Neon branch, applied the sign-in migrations, wrote the local settings files, ran the checks and drafted these notes.
