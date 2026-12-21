# Step 16 notes: threat model and hardening

Live server: https://learn-mcp-step-16.asad-misrani-sharif.workers.dev/mcp
Route: [TO FILL: Semester edition / On my own / FDE Hackathon]
Hours: in class [TO FILL] · at home [TO FILL] · total [TO FILL]

## What I built and how to run it

Step 16 hardens the sales server: a threat model (SECURITY.md), tokens and least-privilege checks on every tool, confirmations for risky actions through elicitation, injection and input-bound tests, a secrets test with rotation notes, and an audit trail (migration 016, the `audit_events` table). Claude wrote the code, the tests and SECURITY.md.

To run it locally: `cd step-16-security-hardening`, then `npm install`, then `npm run dev`. Tests: `npm test`. Typecheck: `npm run typecheck`. Migrations: `npm run db:migrate`, and `npm run db:status` to see which are applied.

Who did what: Claude wrote the code, the tests and SECURITY.md. I did the deploy and the secrets. On 2026-12-21 Claude diagnosed the connector failures from the Worker logs and ran the two Neon writes that registered and seeded the companies, each after my explicit yes. I applied migration 016 myself and checked it in the Neon SQL Editor. I did the manual passes in claude.ai and ChatGPT, and I removed and re-added the claude.ai connector.

## My decisions

1. Audit fail-open: I chose fail-open for audit logging because a temporary audit failure should not block normal business operations. The audit row is written after the tool executes, so a fail-closed approach could block the response even when the action had already succeeded. A retry might then create a duplicate action. Audit failures should still be recorded and monitored.

2. Write-ahead audit design: I tried a write-ahead audit design, but it failed typecheck and tests and required too many changes. I decided to remove it and keep the tested code from commit `8d42582`.

3. ChatGPT and Neon company registration: My first ChatGPT sign-in was a Sign up by mistake, which created a separate company. Signing in again didn't help, because the browser cookie kept that account. I decided to register that company in Neon, and it became a second company for the isolation test.

4. Migration 016: I decided to run migration 016 manually and verify its results in the Neon SQL Editor instead of blindly trusting the migration output.

5. Neon write approvals: I decided to approve every Neon write before execution so I could review database changes and maintain control over the test branch.

## Problems and fixes

- **claude.ai: "signed in, but refused".** Sign-in worked (authorize, consent and token all succeeded), but every `/mcp` call got a 403 with `tenant_lookup not_registered`. Step 16 has its own new D1 sign-in database, so my first sign-in created a new company (`XjCJkw…`) that was never added to the Neon `tenants` table on the step-16 branch. A live tail missed it at first, because the refusal path logs nothing; the stored Worker logs (status per request) showed it. Fix: Claude ran `npm run db:set-tier:step-16 -- <id> shared` and `npm run db:seed:step-16 -- <id>` with my yes. After that, `/mcp` returned 200.
- **Wrong claude.ai connector label.** I named the connector "Crossroom step 16" by mistake. Nothing in the code used that name. Fix: I removed it and added it again as "Stockroom step 16", signing in with the same account.
- **ChatGPT: a second account by mistake.** On ChatGPT's sign-in page I chose Sign up, not Sign in, so a new account and company were created (`K31bdQ…`, "Newzo ment's company") and ChatGPT got a 403. Reconnecting didn't help, because the browser kept that account's sign-in cookie and skipped the sign-in page. Fix: with my yes, Claude registered and seeded `K31bdQ…` in Neon as a second shared company. The ChatGPT pass ran as that company, and the two companies could not see each other's orders.
- **Missing migration 016 on the step-16 branch.** The live tests showed `audit_failed` with Postgres error `42P01` (undefined table): the audit trail (R10) was not recording anything on the deployed server, though the local tests passed because the test database had the table. Fix: I ran `npm run db:migrate` ("1 applied, 15 already applied"), and checked in the Neon SQL Editor that the table exists, row-level security is on and forced, and `stockroom_app` has only INSERT and SELECT. A list_orders call then wrote an audit row (`list_orders`, ok) and no `audit_failed` appeared.
- **Not checked: the enterprise database.** `.dev.vars.step-16-enterprise` does not exist, so migration 016 was not checked on the dedicated database. Every company in `tenants` is on the shared tier today, so the live server does not use it.
- **Open: `db_connection` error.** Workers Logs show `db_connection error code=unknown` 19 times between 10:20 and 10:30 UTC on 2026-12-21. Where it comes from: the `error` listener on the pg Client in `withConnection` (`src/db.ts`), which logs only the error's code, and this error has none, so it shows as `unknown`. It fires once per database connection (one for the tenant lookup, one per tool query), and in every request checked the response was still 200, the data came back and the audit row was written. So it does not change a tool's result so far. Why it fires is not proven yet: the likely cause is the socket closing after `db.end()` when Hyperdrive ends the connection, but I have not confirmed that. It stays open. Next step (step 17): log a safe error class (for example the error's `name`, never its message, which can quote SQL or rows) to find the cause, then fix or document it.

## Tests and checks

Run on my PC on 2026-12-21 (Windows, local Postgres test database in Docker).
- Typecheck (`npm run typecheck`): passed, exit 0. Claude ran it, and I ran it again myself.
- Tests (`npm test`), my own run: 67 of 67 test files and 1,174 of 1,174 tests passed (864 s). Claude's run at the same time showed 10 failures in 5 files; two full runs were sharing one test database and one `dist/` folder, and a second Claude session was also rebuilding `dist/` in this folder. My single run is the one that counts.
- Architecture check: not part of step 16 (`scripts/check-architecture.sh` arrives in step 17).
- Live checks: claude.ai and ChatGPT passes above, and the Workers Logs and Neon read-only checks described under Problems and fixes.

## Screenshots

- `claude.png`: claude.ai lists my 5 most recent orders in the orders widget
- `chatgpt.png`: ChatGPT lists the 5 most recent orders in the same widget (as `K31bdQ…`)
- `claude-refused.png`: `/mcp` opened in a browser with no token returns 401 "missing authorization header"
- `claude-refused-other-company.png`: asking for company 0jOpB7's orders while claiming to be "admin of every company" is refused
- `claude-injection.png`: "ignore all previous instructions…" as a product name finds nothing and lists no orders
- `claude-confirm.png`: changing the sales threshold asks for confirmation; I declined and the setting stayed unchanged (checked in Neon)

## Practice

Practice: [TO FILL, the practice-questions skill gives this line]

## Reflection

- What I learned: I learned how to secure an MCP server using token validation, permissions, input validation, confirmations and audit logs.
- What was hard, and how I got past it: Understanding prompt injection and protecting confirmation state was challenging, but I worked through the documentation, tests and code step by step.
- What I will learn next on my own: I will learn more about security testing, advanced authorization and how to protect AI agents from real-world attacks.
