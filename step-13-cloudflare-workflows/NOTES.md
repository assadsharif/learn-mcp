Live MCP URL: not deployed yet (will be https://learn-mcp-step-13.asadsharif.workers.dev/mcp)

# Step 13 notes

## Setup (copying step 12)

Done on 2026-12-16.

**What was copied and renamed.** The step 12 source and config files were copied into this folder. I did not copy the bootcamp's `README.md`, `NOTES.md`, the screenshots, `node_modules/`, `.cloudflare/`, `.wrangler/`, `dist/`, `.env` or step 12's `.dev.vars` files. `.dev.vars.workers-ai` was copied as a plain file without being opened. Step 12 is renamed to step 13 everywhere it is part of a name: the Worker `learn-mcp-step-13`, the package, the MCP server name, `BETTER_AUTH_URL`, both queue names (in the config and in `src/imports-consumer.ts`), the `db:*` script names, the env file names, the test container `learn-mcp-step13-testdb` and the test databases. Comments that say which step built a feature still say "step 12". `compatibilityDate` is `2026-12-16`, and there is no `nodejs_compat`. Step 12 already used `cloudflare.config.ts`, so `cf migrate` wasn't needed.

**Why the queues needed new names.** A queue has only one consumer. If step 13 kept step 12's queue names, deploying it would take step 12's messages and break step 12 while it is graded.

**Resources created for step 13.** None of them are shared with step 12.

| Resource | Name | ID / parent |
| --- | --- | --- |
| D1 (sign-in data) | `learn-mcp-step-13-auth` | `daba8384-00f0-414b-a5a8-b313bc7fff87`. Auth migrations applied locally only so far |
| KV (settings cache) | `learn-mcp-step-13-settings` | `45768b0cf63648af9b79e1fdd2e07036` |
| Queue | `learn-mcp-step-13-order-imports` | `c6d6b33fa52c439890cabd9d8e6dfff7` |
| Queue | `learn-mcp-step-13-order-imports-dlq` | `7e5d8ecd92584ec2b85b7fb7e0569e77` |
| Neon branch | `learn-mcp-step-05` / `step-13` | `br-blue-truth-bdni1wia`, made from `step-12`. Used for local dev **and** the deployed Worker (no `step-13-dev`, see below) |
| Neon branch | `learn-mcp-step-07-enterprise` / `step-13` | `br-curly-frost-be637n0a`, made from `step-12` |
| Neon branch | `learn-mcp-step-07-enterprise` / `step-13-dev` | `br-orange-king-be1rmfvj`, made from `step-13` |
| Hyperdrive | `learn-mcp-step-13-prod` | **not created yet.** The id in `cloudflare.config.ts` is an all-zeros placeholder until deploy (instruction 6) |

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

## Limits

- **D1: 10 of 10.** Step 13 took the last slot, so step 14 needs a clean-up or a paid plan.
- **Hyperdrive: 10 of 10.** One config has to be freed before step 13 can deploy.
- **Neon: 10 of 10 branches** in both projects again, so step 14 needs another clean-up.

## Mix-ups (recorded honestly)

- My copy plan said one test ("gives each HYPERDRIVE* binding a different id") would fail on purpose until deploy. It doesn't fail, because it accepts the all-zeros placeholder. So a green test run doesn't show that the real Hyperdrive id is missing. The comment in `cloudflare.config.ts` was corrected.
- `stockroom_app` couldn't log in on either enterprise branch, because the password copied from step 12 was only valid on the deleted enterprise `step-12-dev`. After my OK, Claude set a new random password on enterprise `step-13-dev` only and saved it in `.env` without showing it. The enterprise `step-13` (production) password is still unknown. That only matters if the enterprise database is connected to the deployed Worker.
- My first "OK" in the thread came before Claude's questions about the Cloudflare resources and the test plugin, so Claude waited for an explicit "yes to both" before creating anything.

## Who did what

- **Me (Asad):** asked for the setup, approved the plan, chose the three branch deletions, and said yes to the Cloudflare resources, the test plugin update and the password reset.
- **Claude:** wrote the plan, did the copy and renames, and ran all the commands: Cloudflare resources, Neon branches, the git-ignored connection files, the password reset, and the checks and tests.
