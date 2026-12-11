Live /mcp URL: https://learn-mcp-step-08.asadsharif.workers.dev/mcp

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

## Instruction 8: vector index and cost (Claude did the code and measurements)

**EXPLAIN at today's size** (`npm run explain:search -- <id>`, step-08-dev, read-only): 15 passages for the company. Postgres finds them through the primary key (`org_id` is its first column), then a top-N heapsort by distance. 0.2 ms, no vector index involved.
- Note: on Neon the owner can't `SET ROLE stockroom_app`, so this EXPLAIN runs as the owner (no RLS filter in the plan). The Docker benchmark runs as stockroom_app.

**Migration 010:** HNSW indexes (`vector_cosine_ops`) on `policy_passages.embedding` and `products.description_embedding`.

**When it starts to matter** (`npm run bench:index`, Docker only, random 1,024-number vectors, two companies of equal size, as stockroom_app):

| Passages per company | Exact (no index) | Planner's choice with HNSW | Index build |
|---|---|---|---|
| 1,000 | 18 ms | HNSW, 2.6 ms | 4.5 s |
| 10,000 | 183 ms | seq scan, 190 ms (planner judged HNSW not worth it) | 77 s |
| 50,000 | 1,151 ms | HNSW, 33 ms | 462 s |

- **Rule of thumb from this:** below about a thousand passages per company, the index changes nothing a user notices. From tens of thousands, exact search takes over a second and the index is about 35x faster.
- **HNSW is approximate.** At 50k, default `ef_search` 40: same first result as exact search 8/10. With `ef_search` 200 the planner went back to the exact scan (10/10).
- **Build cost:** with the default 64 MB `maintenance_work_mem`, the 20k-row build took 200 s; at 1 GB, 77 s. A big build on production would need more memory and `CREATE INDEX CONCURRENTLY`.
- **Filter pitfall, measured:** a company with 15 rules in a 100,000-row table, HNSW forced, got **1 result instead of 3** without iterative scan, and 3 with it. The searches now `SET LOCAL hnsw.iterative_scan = strict_order` (pgvector 0.8.7 on Neon dev, 1.0.0 in Docker).
- The small-company numbers came from a probe run with the same settings the fixed benchmark script now uses; the script itself was not re-run after that fix.

**Storage per 1,000 passages** (measured at 100,000): table with TOAST **5.5 MB**, HNSW index **7.8 MB**, so about **13 MB** together. A `vector(1024)` is 4 bytes per number plus 8 bytes of header: 4,104 bytes. Neon's free plan has 0.5 GB per project, so roughly 35,000 passages with the index.

**Workers AI cost** (bge-m3: $0.012 per million input tokens, 1,075 neurons per million tokens; 10,000 free neurons a day; pricing page checked 2026-12-11):
- Our rules average 83 characters, about 25 tokens. 1,000 passages ≈ 25,000 tokens ≈ **$0.0003** and about 27 neurons, well inside the free daily allowance.
- Even at the 1,000-character rule limit (about 250 tokens), 1,000 passages ≈ $0.003.
- Each search embeds its question too: 1,000 questions of about 15 tokens ≈ $0.0002.
- Storage, not embedding, is the cost that grows.

### Deploy (instruction 8)

- **Production database:** after my OK, Claude applied 008, 009 and 010 to both production `step-08` branches (`ep-raspy-mouse`, `ep-dawn-sound`) and ran the role check on both (PASS). `auth:migrate:remote` had nothing to apply: the D1 tables were already there, with 0 users.
- **The secret couldn't be set first:** `cf workers secrets update BETTER_AUTH_SECRET` can't attach a secret to a Worker that doesn't exist yet, and `cf deploy` then refused: "required secrets have not been set". The fix was to supply it with the first deploy:
  - generate it straight into a git-ignored `.dev.vars.step-08-secrets` (never shown on screen);
  - run `npx cf deploy --secrets-file .dev.vars.step-08-secrets`;
  - delete the file.
- **Who deployed:** Claude's `npm run deploy` was blocked by this machine's permission settings, so I ran the deploy myself.
- **Production companies** (I signed up both users; Claude read the IDs from D1, then set the tiers, seeded and embedded after my OK):
  - A: `Zj2noMbCaSBWGu4N6k3UwXzlF5INDXVs`, shared, company-a policies (15% limit).
  - B: `ng7AGoSHDK1mVJegJt4cvHlNMwkUN5d1`, dedicated through `HYPERDRIVE_TENANT_ENTERPRISE`, company-b policies (10% limit).
  - Each has the demo sales, 3 documents, 15 passages and 10 product embeddings, all with bge-m3.
- **Retrieval eval against production** (read-only): 10/10 found in top three, 2/2 correct abstentions, the same as dev.
- Live `/mcp`: https://learn-mcp-step-08.asadsharif.workers.dev/mcp

### Client tests (I ran them by hand; Claude read the screenshots and wrote this section)

**Claude, as user A (Alpha Traders, shared, 15%): `claude.png`. Passed.**
1. *"A shopkeeper wants a big cut on a large order…"*: it called the policy search and answered **15%** maximum, citing (Discounts, line 3), (Discounts, line 5) and (Discounts, line 1). It also mentioned the bulk rule (up to 10% for 100+ units, inside the 15% cap) and the 5% a rep may give without asking.
2. *"Do we deliver free if the order is above 50,000 rupees?"*, asked twice: it **abstained** both times. It said the policies don't cover delivery and to ask a manager. The second time it searched with different words and still found nothing. It noted the only nearby rule was the credit-terms cap, and didn't make up a delivery rule.
3. *"I need something for making chai every morning…"*: `find_products` returned **Black Tea 900g first**, then Sugar 1kg, by meaning (no product name in the question).

**ChatGPT, meant to be user B (Bravo Distributors, dedicated, 10%): `chatgpt.png`. Not passed: the screenshot shows no call to the Stockroom server.**
- To the discount question it said it *"can't confirm your exact discount limit from the available company policy"* and asked me to share the policy. Company B's discount rule exists and the server would have cited 10%.
- It turned down the delivery question too, but in its own words, with no tool call shown.
- For chai it said it *"doesn't currently have your company's product catalogue"*. B has the same 10 products, with embeddings.
- So these answers came from ChatGPT on its own, not from my server. The "abstention" here doesn't count as evidence. The likely cause is that the connector wasn't switched on in that chat. To redo:
  - start a new chat;
  - turn on the Stockroom step 08 connector for it;
  - confirm a tool call appears and the answer cites "(Discounts, line 3)" with **10%**.

**Not done yet in either client:** prompt 4, the same maximum-discount question as A and as B, each getting its own rule (15% vs 10%). Needed before I tag.

**ChatGPT retry (18:25): still not working, and not because of my server's sign-in.**
- In a new chat, with `@Bravo Distributors` selected, ChatGPT replied: "I'm unable to access Bravo Distributors' actions in this chat right now". It made no tool call.
- Claude checked the D1 sign-in database, read-only. ChatGPT's client (`https://chatgpt.com/oauth/client.json`) completed OAuth for user B at 18:01: consent recorded, refresh token issued, not revoked. So sign-in works for ChatGPT; it's the use of the tools in chat that fails.
- My account is on **ChatGPT Free**. In steps 04 to 07 Free couldn't even add a custom connector. Now it can add and sign in, but can't use the actions. That's probably still the plan limit, not proven.
- **Result:** the ChatGPT client test is **not passed**, and the screenshot shows the failure, not a working answer. Company B's answers will be shown in Claude instead.

**ChatGPT, third try (18:30): passed, as user B (Bravo Distributors, dedicated). The new `chatgpt.png` replaces the failed one.**
- Before this try I looked at the plugin's page: connected as my Bravo account, to the step 08 URL. Then I retried.
- *"A shopkeeper wants a big cut on a large order…"*: **10%** maximum, 3% without approval, above 3% up to 10% needs a manager. Source "Discounts policy, lines 2–3". These are exactly company B's rules 1 to 3.
- *Free delivery above Rs. 50,000*: **abstained**: "couldn't find a company policy confirming free delivery… confirm with your manager".
- *Chai*: **Black Tea 900g** as "Best match", then Sugar 1kg, with the catalogue prices (Rs. 1,380 and Rs. 150).
  - **Caution:** ChatGPT added product pictures, including a real tea brand's packet. My server returns no images, so ChatGPT made those up. A client demo should say the pictures aren't Stockroom's.
- *"What is the maximum discount a sales rep can give, and who must approve anything above it?"*: 3% alone, manager up to 10%, nothing above 10%. Source "Discounts, lines 1–3".

**Same question, two companies (prompt 4): passed.** The identical prompt *"A shopkeeper wants a big cut on a large order. What's the most I'm allowed to knock off?"* got:
- in Claude as company A: **15%**, citing (Discounts, line 3);
- in ChatGPT as company B: **10%**, citing Discounts lines 2–3.

Neither mentioned the other company's limit. The earlier ChatGPT failures (no tool calls) are kept above as they happened.

## Project defence

Video (step 08): https://drive.google.com/file/d/1-b-7uOjjSvPPymwJbnFcI9h22XTrFGDU/view?usp=sharing

## Reflection

**What I learned:** I learned how to build a production-ready multi-tenant MCP server with semantic search using pgvector, embeddings, Cloudflare Workers, and Neon PostgreSQL. I also learned how authentication, role-based permissions, and Row-Level Security protect company data.

**What was difficult and how I handled it:** The most difficult part was configuring separate shared and dedicated database connections while ensuring tenant isolation. I handled it by checking database roles, testing both companies independently, and verifying that Company A's 15% discount policy never leaked into Company B's 10% policy.

**What I will learn next on my own:** I will explore advanced semantic retrieval, improve evaluation coverage with larger datasets, and learn more about production monitoring, performance optimization, and secure MCP architecture.
