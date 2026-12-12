Live MCP URL: https://learn-mcp-step-09.asadsharif.workers.dev/mcp

## Step 09 Setup Notes

### Branch and Hyperdrive Issue

Initially, both enterprise Step 09 branches were accidentally created from `production` instead of the correct Step 08 parent branches. This caused database credential issues (`[2013]`) and left migrations 008, 009, and 010 missing.

### How the Issue Was Identified

The issue was identified through read-only database login tests and `db:status:all`. These checks revealed the incorrect branch ancestry and missing migrations.

### How It Was Fixed

Both enterprise branches were recreated with the correct Step 08 parent branches. The enterprise Hyperdrive origin was then updated using `cf hyperdrive edit`.

### Responsibilities

- **My work:** Created the Neon branches, copied connection strings into local environment files, and ran the Hyperdrive create/edit commands.
- **Claude's work:** Created the D1 and KV resources, configured their IDs, corrected configuration files, and ran verification checks.

### Final Verification

- Typecheck: PASS
- Tests: 675/675 PASS
- Main Hyperdrive: Correct main Step 09 branch
- Enterprise Hyperdrive: Correct enterprise Step 09 branch
- Both Hyperdrive resources use `stockroom_app`.
- Caching is disabled on both resources.
- No secret files are included in Git changes.

### Lesson Learned

Always verify the Parent branch immediately after creating a new Neon branch. Incorrect branch ancestry can cause missing migrations, missing data, and connection problems.

## Widgets built (instructions 3 to 6)

- Three React widgets, each bundled into one self-contained `ui://stockroom/*.html` resource (about 450 KB each, no outside scripts, `csp: {}`):
  - **OrdersTable**, linked to `list_orders`, with Previous/Next buttons that call `list_orders` again through the host.
  - **SalesChart**, linked to `get_sales_summary`, with SVG bars (vertical by month, horizontal for products and customers) and a hidden table for screen readers.
  - **OrderForm**, linked to the new read-only `open_order_form` tool, which calls `create_order` through the host only when I press **Create order**.
- Tool descriptions say which screen each tool shows and when not to use it, so the model picks table, chart or form (prompts in `WIDGET-PROMPTS.md`).
- Size budget raised from 400 KB to 600 KB: React plus the ext-apps SDK came to about 450 KB per widget (about 126 KB gzipped).
- Before deploy: typecheck PASS, tests 717/717 PASS.

## Deploy and test data

- Deployed on 2026-12-12, version `e33ea819-af1c-4e94-93f6-72becc800b82`.
- Company A = "Asad Sharif's company" (shared tier), connected from Claude. Company B = "Newzo ment's company" (dedicated enterprise database), connected from ChatGPT.
- Each company was seeded with 125 orders, 7 customers, 10 products and 3 policy documents. Company A's discount cap is 15% and company B's is 10%. The retrieval eval was 10/10 found and 2/2 abstentions.

## Client test results (2026-12-12)

| Test | claude.ai (A) | Claude Desktop (A) | ChatGPT (B) |
| --- | --- | --- | --- |
| Right server and company | PASS | PASS | PASS (after the setup problems below) |
| Orders table widget | PASS | PASS | PASS |
| Next page (widget calls the tool again) | PASS, page 2 = SO-1110 to SO-1101 | not tested | PASS, page 2 = SO-1110 to SO-1101 |
| Chart by month | PASS | not tested | PASS |
| "Top 5 customers" | PASS, our horizontal-bar widget | not tested | No widget: ChatGPT drew its own chart (it seems to have picked another tool) |
| Order form widget | PASS, created SO-W-A1 (Rs 950) | not tested | PASS, created SO-W-B1 (Rs 1,760) |
| New order shows at the top | PASS | PASS | PASS |
| Reversed dates | Server error shown as text, not in the widget | not tested | Server error shown as text, not in the widget |
| Dark and light theme | PASS (dark) | PASS (light) | PASS (dark and light) |
| Policy question, no widget | PASS, 15% | not tested | PASS, 10% |

**Tenant isolation:** company A's 5 newest orders show SO-W-A1 and never SO-W-B1, and company B's show SO-W-B1 and never SO-W-A1, although both were created the same day. In claude.ai, "Find order SO-W-B1" searched all 125 of company A's orders and did not find it.

## Problems and differences between clients

- **ChatGPT setup:** first, "Plugin Creator" made a Codex desktop plugin that kept looping on "Opening ChatGPT…", so it was not used. Then ChatGPT answered "List my companies" from memory with step 08's company ("Bravo Distributors") without calling a tool. Choosing the step 09 connector with `@` and naming the tool fixed it.
- **Wrong connector in Claude:** with several Stockroom connectors switched on, Claude Desktop used "Stockroom step 07" from the Code tab, and then "Alpha Traders" (an older connector) in a chat. Widgets showed only after I switched off every other Stockroom connector in a new chat. Lesson: during a test, keep only this step's connector on.
- **Currency:** the widgets always show Rs, but ChatGPT wrote "$" and "USD" in its own text, because company B's currency setting was never set and defaults to USD. This is a real gap: the server's own text should follow the company's currency setting, or that setting should be set to PKR.
- **ChatGPT repeats the data:** under each widget, ChatGPT also writes its own table or summary of the same data.
- **Errors:** both clients showed the reversed-date error as text and did not open the widget, so the widget's error screen was not tested in a real client. It is covered by the tests.
- **Screenshots:** a printed or PDF copy of the chat does not show widgets, because they run in iframes. The `claude.png` and `chatgpt.png` evidence must be screen captures.

## Who did what

- **Claude:** wrote the widget code, build script, tool links, `open_order_form`, descriptions and tests; did the dry-run deploy; seeded both companies after my confirmation; ran the read-only checks (D1 users, live 401 and metadata, secrets list, seeded data); and drafted these notes.
- **Me:** reviewed and committed each instruction in GitHub Desktop, ran the deploy, signed up both users, connected the clients, ran every client test by hand, took the screenshots and fixed the connector problems.

## Practice a
nswers Practice: 1 A, 2 B, 3 D, 4 C, 5 A, 6 C, 7 D, 8 C, 9 B, 10 C, 11 D, 12 D, 13 D, 14 A, 15 A (score: 12/15)

## Reflection

- **What I learned:** I learned how MCP Apps use React widgets, `ui://` resources, and sandboxed iframes to display interactive tables, charts, and forms inside AI chats. I also learned about widget-to-tool communication, portability between Claude and ChatGPT, and secure data handling.

- **What was hard and how I got past it:** The hardest part was setting up the Neon branches, Hyperdrive connections, and environment variables correctly. I used read-only checks, verified branch parents, fixed the configurations, and ran the tests until all 675 tests passed.

- **What I will learn next on my own:** I will learn more about React, MCP Apps, widget-to-host communication, and how to build accessible, secure, and interactive AI-powered interfaces.