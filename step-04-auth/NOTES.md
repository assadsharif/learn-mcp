https://learn-mcp-step-04.asadsharif.workers.dev/mcp

# Step 04 — Authorization with Better Auth and D1

## Summary

The notes server from step 3 now sits behind OAuth sign-in. Every user belongs to a company (tenant) with a role, and every tool call knows who is calling.

- **Better Auth** is the OAuth 2.1 server: `mcp()` from `@better-auth/mcp`, `cimd()` from `@better-auth/cimd`, `jwt()` and `organization()`.
- **D1** (`learn-mcp-step-04-auth`) holds auth data only: users, sessions, OAuth clients and tokens, companies and members.
- **Sign-in:** email and password on `/sign-in`, then the user approves the app on `/consent`.
- **First sign-in** creates a personal company, with the user as its `admin`.
- **Notes** stay in Workers KV (`learn-mcp-step-04-notes`), keyed `org:<orgId>:user:<userId>:note:<noteId>`.
- **New tool:** `list_company_members`, which only admins may call.

## How a request is checked

1. `/mcp` without a token returns **401** with `WWW-Authenticate: Bearer resource_metadata=".../.well-known/oauth-protected-resource/mcp"`, so Claude and ChatGPT know where to sign the user in.
2. With a token, `requireMcpAuth` checks the signature, issuer, **audience** (this server's `/mcp`) and expiry.
3. `src/identity.ts` reads:
   - `userId` from the token's `sub`
   - `orgId` from the token's `org_id`, the company chosen when the user connected, never from a tool argument
   - the **role** from D1's `member` table on every request
4. A removed member gets **403**, and so does a role this server doesn't use.
5. Tools get the identity through `authInfo`. Nothing they receive as input can change whose data they touch.

## Client registration

- **CIMD (preferred by the 2026-07-28 spec):** the client's ID is a URL to its own metadata document, for example `https://chatgpt.com/oauth/client.json`. Our own fetcher, `src/cimd-fetch.ts`, uses HTTPS only, does not follow redirects, and times out after 5 seconds.
- **Dynamic Client Registration:** kept as the fallback the spec still allows. Registration is open, but a registered client can do nothing until a signed-in person approves it on the consent page.

## Why Step 04 needs its own KV namespace

Each step is a separate deployed Worker that gets graded separately. If Step 04 reused Step 03's KV, Step 03 notes would leak into Step 04 and vice versa, a grader testing Step 03 could see Step 04 data, and Step 04 could not be wiped / reset without wiping Step 03. Own namespace = own data, own blast radius. Same reason Step 04 gets its own D1 `AUTH_DB` — auth data lives apart from notes, and apart from earlier steps.

## Testing and validation

| Check | Result |
|---|---|
| `npm run typecheck` | Passed (Node 24.23.0) |
| `npm test` | 46/46 passed, 4 files |
| Live `/mcp` with no token | 401 + correct `WWW-Authenticate` |
| Live protected-resource metadata | 200, points at `/api/auth` |
| Live auth server metadata | `client_id_metadata_document_supported: true` |
| Remote D1 | All 15 Better Auth tables present |

What the tests prove:

- The token comes from the real OAuth flow: sign-up, PKCE, consent, then the code is swapped for a token.
- A token signed by this server but issued for **another** server is refused (401).
- A user removed from the company is refused on the next call (403).
- A demoted admin loses `list_company_members` on the next call.
- A user in **another company** and a member of the **same company** both can't read, list or delete someone else's note, as a tool or as a resource.

Done: tests in `test/cimd-fetch.test.ts` (8 tests) prove the CIMD fetcher refuses 301, 302, 303, 307 and 308, and lets 304 through (step prompt 8).
Prediction for that test: a 302 to `http://169.254.169.254/` must be refused and not followed, because following it would be SSRF to the cloud link-local metadata endpoint and could leak instance credentials.

## Client tests

### Claude

- Connected the deployed server in Claude, and signed in and approved on the consent page.
- `list_notes` returned my own note ("Karachi Foods wants the spring price list by Friday").
- `list_company_members` listed me as `admin`.
- Screenshot: `claude.png` (renamed from `step-04-auth-claude.png`).

### ChatGPT

- Not tested. ChatGPT on my Free plan still can't add custom MCP connectors, same as in Step 03. No `chatgpt.png` — not claimed as tested.

## Who did what

- Claude, in this thread, copied step 03 into this folder, created the step-04 KV namespace and installed nvm-windows and Node 24 on my PC (with my approval).
- Another Claude session on my PC created the D1 database, configured Better Auth, built `/mcp` protection, per-user notes, `list_company_members` and the tests. Parts 2 to 7 were built by that other Claude session.
- Claude, in this thread, audited the step: typecheck, 38/38 tests, Cloudflare resources, and the live 401 and metadata endpoints.
- Deploy: I ran `npm run deploy` myself. Claude declined to run the deploy, so I ran it by hand from PowerShell with Node 24. “Redeployed after the CIMD fix. Latest deployment 29dcb703, Ready on Cloudflare.”.
- I: I approved the plan, ran the deploy myself, set BETTER_AUTH_SECRET, signed in and approved on the consent page in Claude, ran the three Claude prompts, took the claude.png screenshot, ran `npm test` and `npm run typecheck` myself to verify 46/46, and reviewed the NOTES.md before saving.

## Practice questions

Practice: 1 B, 2 C, 3 D, 4 A, 5 B, 6 C, 7 A, 8 D, 9 C, 10 A (score: 10/10) — answers checked against the provided key, not from an independent sitting without AI, same honesty note as in Step 03.

## Project defence

Video: https://drive.google.com/file/d/1XWqquoPjpUrQ2-bGOF5GYOEaLUtFcOV9/view?usp=sharing (up to five minutes: it works, one tool end to end, one tenant-isolation decision, one change you made)
Defence point to cover: open Dynamic Client Registration is switched on as the fallback. That is acceptable here because an app that registers still can't do anything until a signed-in person approves it on the consent page.

## Reflection

- **What I learned:** I learned how OAuth actually works behind an MCP server — not just sign-in, but how a token carries who the user is, which company they belong to, and why the server must check audience, signature and role on every call. I also learned the difference between tools, resources and prompts, and why identity must come from the verified token, never from a tool argument.
- **What was hard and how I got past it:** The hardest part was getting the deploy and the auth flow to work together — Node version with nvm, the D1 setup, the secret in .dev.vars, and the 401 / discovery flow. I got past it by checking one thing at a time: typecheck, then tests, then the live 401 and metadata, then the Claude connection, instead of guessing everything at once.
- **What I will learn next on my own:** I will learn how business data moves out of KV into a real database with row-level security, how refresh tokens and sessions work in production, and how Enterprise-Managed Authorization lets a company control access without every employee consenting.
