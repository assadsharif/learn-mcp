Live /mcp URL: not deployed yet

# Step 08: Search by Meaning with pgvector

## Setup: copy, Cloudflare CLI and resources (2026-12-11)

Copied from step 07 at `step-07-done` (commit bd0b9a8): 85 source and config files, committed as bc39b44 `step-08: copy step 07 code`. No secrets, `node_modules`, `.wrangler` or screenshots were copied (only the placeholder `.dev.vars.example`).

### Who did what

- **Me:**
  - Copied step 07 into this folder and committed it (`step-08: copy step 07 code`).
  - Created the four Neon branches:
    - `step-08` from `step-07` and `step-08-dev` from `step-07-dev`, in `learn-mcp-step-05`.
    - `step-08` from `production` and `step-08-dev` from `dev`, in `learn-mcp-step-07-enterprise`.
  - Reset the `stockroom_app` password on the `step-08` branch of `learn-mcp-step-05`.
  - Created both Hyperdrive configs (caching disabled) in my own terminal, because their request holds a password:
    - `learn-mcp-step-08-prod` (`0ae6987ee854404e935605c7ed0db53d`).
    - `learn-mcp-step-08-enterprise-prod` (`5caf271d1d784fe7ae7de760edba96de`).
  - Approved the Cloudflare CLI sign-in in the browser, with both sensitive token scopes left off, then signed in again in my own terminal.
  - Gave approval for each Cloudflare change below, reviewed and committed each part in GitHub Desktop.
- **Claude:**
  - Moved the step from Wrangler to the Cloudflare CLI (`cf` 1.1.0):
    - Ran `cf migrate --dry-run`, then `cf migrate`. The one required item was D1's `migrations_dir`, which the new config doesn't have; the `auth:migrate` scripts now pass `--dir migrations`.
    - Wrote `cloudflare.config.ts` with no `nodejs_compat` flag and moved the `wrangler.jsonc` comments into it, then deleted `wrangler.jsonc`.
    - Added `vite.config.ts` with Cloudflare's Vite plugin and the `zod/v4` → `zod` alias.
    - Switched the `package.json` scripts to `cf` and pinned `cf`, `@cloudflare/vite-plugin` and `vite`, removing `wrangler`.
    - Pointed `tsconfig.json` and `vitest.config.ts` at the new config (`config: true`, `remoteBindings: false`).
    - Added `test/worker.ts`, because `cf workers types` types `exports.default` as possibly undefined when the entrypoint is a path.
    - Changed the Hyperdrive id test to read `cloudflare.config.ts`.
  - After my approval, created the D1 database `learn-mcp-step-08-auth` (`efb20ca5-fee7-41b3-a92d-848554004abe`) and the KV namespace `learn-mcp-step-08-settings` (`5f648c072e504cb88cc5a8cee729cb73`). It listed the D1 databases first: 4 before, 5 after.
  - Applied the auth migrations `0001_better_auth.sql` and `0002_sso_provider.sql`: locally first, then, after a separate approval, to the remote `learn-mcp-step-08-auth`.
  - Created `.dev.vars` with a newly generated `BETTER_AUTH_SECRET`. The value was never shown, and the file is git-ignored.
  - Wrote the git-ignored Hyperdrive request files with placeholders, and placeholder `.dev.vars.step-08*` and `.env` files with comments only, for me to fill in.
  - Diagnosed the PowerShell and password problems below, and put all four resource ids into `cloudflare.config.ts` and `package.json`.

### Windows PowerShell 5.1 and `--body`

`npx cf hyperdrive create --body (Get-Content hyperdrive.json -Raw)` failed with `Invalid JSON in --body. Expected valid JSON.` The file itself was valid: `ConvertFrom-Json` read it.

- **Cause:** Windows PowerShell 5.1 strips the double quotes inside an argument when it passes it to a native program such as `npx`. So cf received JSON with no quotes. In cf 1.1.0, `--body` takes only a string; there is no option to read it from a file or from stdin.
- **Fix:** compact the JSON and escape each quote before passing it. Claude tested this form with `--dry-run` on a dummy file (no real values) and cf received the body intact. It is the form I then used:

  ```powershell
  $b = Get-Content hyperdrive.json -Raw | ConvertFrom-Json | ConvertTo-Json -Compress -Depth 5; npx cf hyperdrive create --body ($b -replace '"','\"'); Remove-Variable b
  ```

- **Sign-in:** the first run of the fixed command then said `No authentication token found`. Claude's earlier sign-in was stored in the Claude app's private copy of AppData, which my own terminal can't see. `npx cf auth login` in my terminal fixed it.

### Hyperdrive authentication failure

- **The failure:** the enterprise config was created first time. The main config failed with `[2013] Invalid database credentials`.
- **Claude's check:** it read the request file on this machine without printing the password. The direct host (no `-pooler`), user `stockroom_app`, database `neondb`, port 5432 and scheme were all correct. The password was intact after the PowerShell step.
- **The real cause:** a direct login as `stockroom_app` failed with `28P01 password authentication failed`. So the password was wrong for that branch.
- **The fix:** I reset the `stockroom_app` password on the correct branch, `step-08` in `learn-mcp-step-05`, and the main config was then created. Claude confirmed both configs with a read-only `cf hyperdrive get`: direct hosts, `stockroom_app`, `neondb`, caching disabled.

### Mix-ups (recorded honestly)

- **Claude read a file it was told not to:** while searching for the word "wrangler", Claude also read `.dev.vars.example`, which its instructions said not to read. It holds only placeholders, and nothing in it was changed.
- **Claude assumed the enterprise branches existed:** after I said "yes", Claude assumed the two enterprise branches had been made, and gave me the Hyperdrive steps too early. They hadn't been made yet. I made them after that.
- **My duplicate branch:** I tried to create `step-08-dev` a second time in `learn-mcp-step-05` and got `branch already exists`. Nothing new was created.
- **No confirmation prompt:** `cf d1 migrations apply` doesn't ask before applying when it runs non-interactively ("Using fallback value in non-interactive context: yes"). So Claude ran the remote apply only after my separate yes.

### Branch limit

`learn-mcp-step-05` now has 10 of the Neon Free plan's 10 branches. Step 09 will need room. Either delete graded branches in the Neon console first (the old `dev` under `step-05` is the first candidate, once step 05 is graded), or start a new Neon project (`docs/costs-and-cleanup.md`).

### Result

- Typecheck: clean.
- Tests: 530 of 530 passed in 25 files, run against the Docker test database. This includes the check that each Hyperdrive binding has its own real id.

## Instructions 3 and 4: pgvector and embeddings

- **Who did what:** Claude wrote migration 008, the embedding code, the sample policies and the tests, ran `db:migrate:all:dev` (008 on both `step-08-dev` branches, after my OK) and ran `npm run embed` on the dev branches only. I checked the branch hosts (`ep-dry-lake`, `ep-empty-feather`) in Neon, created the Workers AI token from the dashboard template (Workers AI Read and Edit only) and saved it in the git-ignored `.dev.vars.workers-ai`. My file first landed in a nested `step-08-semantic-search-pgvector/` folder, so the script saw an empty file; Claude moved it to the step folder and removed the empty nested folder. Production branches were not touched.
- **Result:** both dev companies (step 7's IDs, because step 08's auth database has no companies until I sign in) got 3 documents, 15 passages and 10 product descriptions with `@cf/baai/bge-m3`. The first run embedded 0 product descriptions, because these companies were seeded before migration 008; Claude added a copy of the demo's descriptions to the embed script and re-ran it. Re-run `npm run embed` for the new company IDs after the first step-08 sign-in. Tests: 609 of 609 passed, typecheck clean.
## Instruction 7: measuring retrieval (Claude did the code and runs; Asad chose CI scope and product-code approach)

**Question set:** `evals/retrieval.json`, 12 questions (per company: 5 the policies answer, 1 off-topic), worded like a salesperson, not copied from the rules.

**Real model** (`npm run eval:retrieval -- a=<id> b=<id>`, bge-m3 on both dev branches, read-only, 2026-12-11):
- At threshold 0.60: **found in top three 10/10, correct abstentions 2/2**, wrong abstentions 0, first place 10/10.
- Sweep: 0.50 to 0.62 all give 10/10 and 2/2; from 0.64 a3 ("crushed carton", best 0.638) wrongly abstains.
- Off-topic best scores: 0.425 (warehouse hours) and 0.478 (accounting software). In instruction 5, "free delivery" scored 0.554 and must abstain.
- **Threshold kept at 0.60:** it sits between the highest score that must abstain (0.554) and the lowest that must answer (0.638). Margins are thin (about 0.04 to 0.05 either side), so re-run the eval whenever policies or the model change.

**CI:** `.github/workflows/step-08.yml` (first workflow in the fork) runs typecheck and the full suite on Docker with the test embedder, no secrets. `test/node/retrieval-eval.test.ts` fails if either number drops below `evals/baseline.json`.
- Test embedder: 9/10 and 2/2. It misses a3 because "crushed carton" shares no word with "damaged".
- Proved the gate: raising the baseline to 10 made the test fail ("expected 9 to be greater than or equal to 10").

**Search by words vs meaning** (`npm run eval:product-codes -- <id>`, `evals/product-codes.json`; products have no SKU, so sizes in names act as codes):
- Asked for 900g, 10kg, 5kg. Meaning, words (Postgres full-text) and hybrid (reciprocal rank fusion) all put the right size first, 3/3, never a wrong size above a right one.
- But meaning **shows wrong sizes** after the right one (5 in total, e.g. Sugar 1kg at 0.52 for "900g pack", above the 0.48 product threshold). Words showed 2, hybrid 5.
- **Hybrid not added:** it scored the same as meaning alone and didn't remove a single wrong-size result. If exact codes matter for a client, the better fix is a real SKU column with an exact-match filter, not fusion.
