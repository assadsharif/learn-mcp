Live MCP URL: (not deployed yet)

# Step 11 notes

## Setup (copying step 10)

**What was copied and renamed.** The step 10 source and config files were copied into this folder. The bootcamp's `README.md`, `NOTES.md`, `node_modules/`, `.cloudflare/`, `.wrangler/`, `dist/` and the `.dev.vars` files were left out. Step 10 became step 11 everywhere it appears: the Worker name `learn-mcp-step-11` (in `cloudflare.config.ts` and `package.json`), `BETTER_AUTH_URL`, the server name, and the test database container `learn-mcp-step11-testdb`. That means step 11 deploys beside steps 1 to 10, and step 10 keeps running while it is graded.

**Resources created for step 11.** None of them are shared with step 10.

| Resource | Name | ID / parent |
| --- | --- | --- |
| D1 (sign-in data) | `learn-mcp-step-11-auth` | `70f81327-c940-4ddc-8f63-c8c207fc0fd3`. Auth migrations applied locally only so far |
| KV (settings cache) | `learn-mcp-step-11-settings` | `198300593ded47279828406681d3a45d` |
| Neon branch | `learn-mcp-step-05` / `step-11` | `br-twilight-bread-bd9z0w0d`, made from `step-10` |
| Neon branch | `learn-mcp-step-05` / `step-11-dev` | `br-holy-lab-bd2f6ow2`, made from `step-10-dev` |
| Neon branch | `learn-mcp-step-07-enterprise` / `step-11` | `br-young-surf-beaw5jz3`, made from `step-10` |
| Neon branch | `learn-mcp-step-07-enterprise` / `step-11-dev` | `br-falling-sunset-beexwp8i`, made from `step-10-dev` |
| Hyperdrive | `learn-mcp-step-11-prod` | `7b5e4bec98564ab6a9acbffed2842f54`, pointing at `learn-mcp-step-05` / `step-11` (direct host), as `stockroom_app`, caching off |
| Hyperdrive | `learn-mcp-step-11-enterprise-prod` | **not created yet** (see "Limits hit") |

Each branch's parent was read back after it was created, and none came from production (the step 9 trap).

**Checks after setup.**
- Migrations 001 to 011 are applied on all four branches, with nothing pending (`db:status:all`, `db:status:all:dev`).
- `db:check-role` and `db:check-role:step-11` both PASS: `stockroom_app` has no bypass, and row-level security is forced on every company table.
- `stockroom_app` can log in with both local strings in `.env`.
- `npm run typecheck` passes.
- `npm test`: 760 of 761 pass. The one failure is expected: "gives each HYPERDRIVE* binding a different id" fails because the enterprise Hyperdrive id is still a placeholder.

## Limits hit

- **Neon allows 10 branches per project on the free plan.** `learn-mcp-step-05` was full. At my request, `step-07-dev` was deleted by Claude, and I deleted `step-06-dev` myself in the Neon Console. My live step 6 and step 7 Workers use `step-06` and `step-07`, not the `-dev` branches, so they keep working while they are graded. Both projects are now at 10 branches again, so step 12 will need more cleanup once earlier steps are graded.
- **Cloudflare allows 10 Hyperdrive configs per account on the free plan.** The account was full. `learn-mcp-step-06-neon` pointed at the deleted `step-06-dev` and no Worker used it, so it was deleted. That freed one slot, which went to `learn-mcp-step-11-prod`. The enterprise config `learn-mcp-step-11-enterprise-prod` waits for another free slot. Until then, the enterprise company's tools fail in the deployed Worker, and the one test above fails.

## Mix-ups (recorded honestly)

- Claude deleted `step-07-dev` before running its safety check (whether a Hyperdrive config still pointed at the branch). The check ran afterwards and showed nothing used it, so nothing broke. From now on, the check comes before any delete.
- The bootcamp asks the learner to run the Hyperdrive create command by hand, because the request holds a database password. At my request, Claude created the Neon branches and the `learn-mcp-step-11-prod` Hyperdrive config itself. The `stockroom_app` password went from Neon to Cloudflare in one script, without being printed or saved in any file.
- Running `npx cf hyperdrive create --body (Get-Content hyperdrive.json -Raw)` in PowerShell 7 fails with "Invalid JSON in --body", because the `npx` `.cmd` wrapper drops the quotes. Calling `node node_modules\cf\bin\cf ...` directly works.

## Who did what

- **Me (Asad):** approved each step, deleted `step-06-dev` by hand in the Neon Console, and chose which resources to free (`step-06-dev`, `step-07-dev`, and the Hyperdrive config `learn-mcp-step-06-neon`).
- **Claude:** did the copy and renames, created the D1 database, KV namespace, Neon branches and Hyperdrive config, filled the git-ignored `.dev.vars.step-11*` and `.env` files, and ran the checks and tests.

## Still to do

- [ ] Free one Hyperdrive slot (after another step is graded), then create `learn-mcp-step-11-enterprise-prod` and put its id in `cloudflare.config.ts`. The failing test must pass before tagging.
- [ ] Run `auth:migrate:remote` on `learn-mcp-step-11-auth` (needs my OK).
- [ ] Before the first connect, register both companies in `tenants`, then seed and embed the data on the `step-11` branches. Step 10 showed that skipping this gives a 403.
- [ ] Set `BETTER_AUTH_SECRET` myself at deploy, with `cf workers secrets update` in my own terminal.
