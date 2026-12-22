# Step 18 notes: deploy and test

Live server: https://learn-mcp-step-18.asad-misrani-sharif.workers.dev/mcp
Hours: total [10 to 14]

## Defence video (pass/fail gate)

Defence video: https://drive.google.com/file/d/1NeYN3scwf-tMHNrPBz6wul81nzI74jA1/view?usp=sharing

## What I built and how it was checked

- **Approval page for destructive tools (R2).** A destructive tool no longer runs on a plain yes from the model. The first call returns an approval link. The user signs in, opens the link and presses Approve. Only that POST, with the user's session cookie, sets the approval. The tool runs only on a second call that uses an approved, unused, unexpired approval for the same company, user, tool and arguments. Code: `src/confirm.ts`, `src/index.ts` (`/approve` route and the six guarded tools), `migrations/0003_tool_approvals.sql`.
- **Tests:** `test/tenancy/confirm.test.ts` (6 tests) and `test/tenancy/destructive-tools.test.ts` (16 tests, four tools x four checks). Full suite: 71 files, 1221 tests passed. The total is 14 below step 17's 1235 because the 20 old form and token tests in `confirm.test.ts` were replaced.
- **Live check:** in claude.ai and ChatGPT, the approval link came first and the draft changed only after Approve.
- **Security:** the R2 rows in `SECURITY.md` are updated.

## Who did what

- Claude wrote the approval code, the migration, the tests and the SECURITY.md update, and could not run the typecheck or tests itself.
- Asad ran the typecheck, the local and remote migrations, the full test suite, the deploy and the live checks in claude.ai and ChatGPT.
- The first `migrations list` for remote D1 showed `[]` and did not say whether `0003` had applied. The D1 console query `SELECT name FROM d1_migrations;` confirmed it was applied.

## Known gaps

- The per-tool wrong-input checks for `remove_member`, `update_company_settings`, `add_policy_document` and `update_company_playbook` (for example, a wrong email or a changed list) were in the old form tests and are now covered only by the generic approval checks.
