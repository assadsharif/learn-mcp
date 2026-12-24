# Verification: Stockroom Inventory (step 21)

Checked on 2026-12-24. Levels 1 and 2 passed in CI for commit `9ef152f`, with PostgreSQL 18. Later commits changed only documents. Level 3 ran against staging data, and level 4 on staging and production data.

| Level | What ran | Result | Evidence |
| --- | --- | --- | --- |
| 1. Source code | typecheck (server and screens), architecture check | pass, 2026-12-24 | `npm run typecheck`, `npm run check:architecture`; CI run: [GitHub Actions, commit 9ef152f](https://github.com/assadsharif/learn-mcp/actions/runs/51583486426) |
| 2. Automated tests | the whole suite, with every tool attacked from another company | pass, 287 tests, 2026-12-24 | `npm test`; CI run: [GitHub Actions, commit 9ef152f](https://github.com/assadsharif/learn-mcp/actions/runs/51583486426) |
| 2. Evals | 25 prompts by hand on staging: claude.ai and ChatGPT in full, Claude Desktop 5 of them. The Claude API run was not done | claude.ai: all 25 reach the right tool after two fixes (first pass 21). ChatGPT: 24 of 25, one spoiled by the test. Desktop: 4 of 5 | `evals/results/`, `evals/manual-pass.md` |
| 3. Browser | the four built screens in a real Chromium driven by Claude (Playwright), each with the result the staging server returned to Asad's manager account; dark at 720 px and light at 360 px | 8 of 8 pass: 46 values readable at each size, no console error, nothing wider than the page, 2026-12-24 | `verification/browser/check.cjs`, `staging-results.json`, `*.png` |
| 3. Real clients, by hand | stock table, order card and dashboard in claude.ai and ChatGPT, on production, opened by Asad | the same numbers in both | `claude*.png`, `chatgpt*.png` |
| 4. Domain | 5 questions from the client's tests, answered with plain SQL on Neon and compared with the server and its screens | 6 of 6 rows match, 2026-12-24 | `verification/oracle.md` |

Levels 1 and 2 also passed on Asad's own computer on 2026-12-24, with PostgreSQL 18 in Docker (286 tests). What level 2 does not cover: the tests ran on PostgreSQL 16 in Claude's environment and on PostgreSQL 18 in Docker on Asad's computer (18 in CI and on Neon), a local queue and a local Workflow. Real Queues, Workflows, Hyperdrive and sign-in in a client are checked on staging only.

## What failed and what changed

- The sample data went below zero stock for three products. The openings were raised, and a test now checks it.
- The queue consumer knew only production's queue name, so staging imports would never have run. It now goes by how the name ends, with a test.

## What was not verified

- **The oracle is not independent.** Claude wrote its SQL, at Asad's request, and Claude also wrote the server.
- The evals through the Claude API.
- **No agent has driven claude.ai or ChatGPT.** Claude in Chrome was tried on 2026-12-24 and refused, because claude.ai is a blocked site for it. So level 3 uses a small stand-in for the chat app, and the real clients were checked by Asad's own eyes.
- **Buttons were not pressed at level 3,** only the screens read. The manager's screens only: no staff account has signed in to staging.
- On the stock value: Claude multiplied the staging levels by the lowest prices separately and got the same PKR 544,370. That is a check, not an oracle, because Claude also wrote the server.
