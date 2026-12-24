# Verification: Stockroom Inventory (step 21)

**Draft.** Levels 1 and 2 ran on Claude's cloud machine on the date below. Levels 3 and 4 need staging. No commit yet: fill in the commit and repeat levels 1 and 2 in CI before tagging.

| Level | What ran | Result | Evidence |
| --- | --- | --- | --- |
| 1. Source code | typecheck (server and screens), architecture check | pass, 2026-12-24 | `npm run typecheck`, `npm run check:architecture`; CI run: (link) |
| 2. Automated tests | the whole suite, with every tool attacked from another company | pass, 286 tests, 2026-12-24 | `npm test`; CI run: (link) |
| 2. Evals | 25 prompts, Claude API and by hand in three clients | not run | `evals/results/`, `evals/manual-pass.md` |
| 3. Browser | the four screens in claude.ai and ChatGPT, on staging, as two test users | not run | `verification/browser/` |
| 4. Domain | the oracle cases | not run | `verification/oracle.md` |

What level 2 does not cover: the tests use PostgreSQL 16 in Claude's environment (18 in CI and on Neon), a local queue and a local Workflow. Real Queues, Workflows, Hyperdrive and sign-in in a client are checked on staging only.

The four screens were also looked at in a real browser through a small stand-in for the chat app, light and dark, before this draft. That is not level 3, because no real client was involved.

## What failed and what changed

- The sample data went below zero stock for three products. The openings were raised, and a test now checks it.
- The queue consumer knew only production's queue name, so staging imports would never have run. It now goes by how the name ends, with a test.

## What was not verified

Everything marked "not run" above.
