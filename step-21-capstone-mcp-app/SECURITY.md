# Security: threat model for Stockroom Inventory

Written for the first release. "Held" means the code stops it **and** the named test would fail if it stopped doing so. Section 5 lists what is not held.

## 1. What we protect

1. Each company's stock, suppliers, prices and purchase orders, from every other company.
2. The decision to spend money: only a manager approves an order.
3. The correctness of stock levels and prices.
4. Sign-in data: accounts, tokens, memberships.
5. The server's secrets and the database password.

## 2. Who might attack

| | Attacker | Starts with |
| --- | --- | --- |
| A | A stranger on the internet | The public URL |
| B | A user of another company | A valid token for their own company |
| C | A staff member | A valid staff token, wanting a manager's powers |
| D | Someone who was removed or demoted | A token that hasn't expired |
| E | Whoever writes text we store (a supplier's notes, a CSV file) | Text a model will read later |
| F | The model itself, mistaken or misled | Every tool the user may call |

## 3. Ways in

`/mcp` (signed token), the OAuth and sign-in pages, `/approve` (session cookie), the invitation page, the CSV text, the import queue and its dead-letter queue, and the purchase-order Workflow.

## 4. Risks, what holds each one, and its test

| # | Risk | Who | What holds it | Test |
| --- | --- | --- | --- | --- |
| R1 | One company reads or changes another's data | B | The company comes only from the verified token. Row-level security is forced on every table, for a role that can't bypass it. No tool takes a company or a user as input | `test/tenancy/tools.test.ts` (every tool, with the other company's codes and names), `row-level-security.test.ts`, `coverage-guard.test.ts` (fails when a tool isn't attacked) |
| R2 | A forged, expired or foreign token is accepted | A | Signature, issuer, audience and expiry are checked before any tool runs | `test/tenancy/tokens.test.ts`, `test/auth.test.ts` |
| R3 | Staff do a manager's work, or a read-only token writes | C | The role is read from the database on every call; scopes are checked before the tool runs | `test/tenancy/roles.test.ts`, `scopes.test.ts` |
| R4 | A removed or demoted person keeps acting | D | The membership is re-read on every call. The queue consumer checks the role again before it writes, and the Workflow checks the approver again before it places the order | `test/auth.test.ts`, `test/tenancy/roles.test.ts`, `test/imports.test.ts`, `test/purchase-orders.test.ts` |
| R5 | The model approves an order, or overwrites or removes something, by itself | F | Those tools run only after the signed-in person presses Approve on the server's own page. The approval fits one call, once, for five minutes. Pressing Accept in the app is not enough | `test/tenancy/confirm.test.ts` |
| R6 | Instructions hidden in stored text steer the model | E | People's text reaches the model quoted and labelled as data. If the model obeys it anyway, R5 still stops the approval | `test/tenancy/injection.test.ts` |
| R7 | A wrong price or quantity through the chat | F | Prices come from the supplier's price list on the server. Quantities are bounded | `test/purchase-orders.test.ts`, `test/tenancy/input-bounds.test.ts` |
| R8 | Something counts twice (a retry, a double press, a message delivered twice) | F | Request keys, a lock on the order, and one saved result per CSV line | `test/stock.test.ts`, `test/purchase-orders.test.ts`, `test/imports.test.ts` |
| R9 | Oversized or malformed input | A, C | Every field has a limit; a CSV is at most 100,000 bytes and 2,000 lines | `test/tenancy/input-bounds.test.ts`, `test/imports.test.ts` |
| R10 | A queue message or Workflow run is relabelled with another company | B | The envelope is checked against the import's or the order's own row | `test/imports.test.ts`, `test/purchase-orders.test.ts` |
| R11 | Secrets or customer data in the logs | - | Log lines have fixed fields only: IDs, counts and codes | `test/tenancy/secrets-in-logs.test.ts`, `test/node/log.test.ts` |
| R12 | Nobody can say who did what | C, D | One audit row per tool call, with no arguments; each order keeps its own history | `test/tenancy/audit.test.ts` |
| R13 | A client-ID document leads the server to a private address (SSRF) | A | https only, and redirects are refused | `test/cimd-fetch.test.ts` |
| R14 | The database role quietly gains rights | - | `npm run db:check-role` compares its rights with a fixed list. Run it after every migration | `test/node/connector-role.test.ts` |
| R15 | A dedicated company falls back to the shared database | - | The router refuses when the company's own database isn't connected | `test/router.test.ts` |

## 5. Known gaps

1. **No rate limit.** A signed-in person can call the tools as often as they like, which costs money and load. The per-person limit of step 11 was left out of this product on purpose (see NOTES.md, extras left out). Add it before opening sign-up to the public.
2. **`start_csv_import` has no approval page**, although it can overwrite many levels or prices. Reason: every line keeps its own result, a stock count is recorded as a movement (so the old level can be worked out), and prices need a manager. An old **price** is not kept, though. A mistaken price list must be corrected with the right one.
3. **A manager may approve their own request.** Small shops often have one manager. It is written to the log (`selfApproved`), but it isn't blocked.
4. **The audit log can miss a call** if the database fails right after the tool finished. That is logged as `audit_failed`.
5. **No email is sent**, so an email address can't be verified by the app and nobody is warned about a new sign-in.
6. **No outside penetration test** has been done, and nobody has tried to attack the deployed server. On staging, sign-in, the refusal of an unregistered company and the approval page were seen to work in real clients; the attacks above run only in the test suite.

## 6. Secrets

| Secret | Where | To replace it |
| --- | --- | --- |
| `BETTER_AUTH_SECRET` | Worker secret | `npx cf workers secrets update BETTER_AUTH_SECRET`. Everyone signs in again, and the stored signing keys must be made again (they are encrypted with it) |
| `REQUEST_STATE_KEY` | Worker secret | The same command. Approvals that are open stop working; ask again |
| `stockroom_app`'s password | Neon and Hyperdrive | A new password in Neon, then update the Hyperdrive config from your own terminal |
| Owner's connection string | `.dev.vars.step-21` on the owner's computer only | Reset the password in Neon |

Staging and production have different values for every one.

## 7. If something leaks

Replace the secret first. Then search the logs by `orgId` and `requestId` (OBSERVABILITY.md), and `audit_events` for what was done. Tell the companies concerned what happened, and write it in NOTES.md.
