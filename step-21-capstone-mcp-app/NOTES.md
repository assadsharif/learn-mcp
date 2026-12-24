Live server: https://learn-mcp-step-21.asad-misrani-sharif.workers.dev/mcp

# Step 21 notes: Stockroom Inventory (capstone)

- Demo video (up to 3 minutes): not recorded. The shop owner did not want to be on video (Asad). The script is in section 7
- Project defence (up to 10 minutes): https://drive.google.com/file/d/1Mn5yN-ErJL6Q4EcMnAeP4UUr589XB9Zh/view?usp=sharing
- Hours: 12 to 14

## 1. The product

## 1. The product

Stockroom Inventory: an AI-native stock and purchasing app for small distributors and retailers. People ask Claude or ChatGPT about their stock, and the right screen appears in the chat. Two roles: **staff** (look, record sales and counts, ask for orders, receive deliveries) and **manager** (all of that, plus approve orders, change products and prices, manage people).

## 2. Design

**Core rows**

| Row | Where |
| --- | --- |
| Tools for products, stock, suppliers, purchase orders | 25 tools in `src/tools-*.ts` |
| Sign-in, companies, roles | Better Auth on D1, `src/auth.ts`, `src/identity.ts` |
| Tenant isolation | forced row-level security, `src/tenant.ts`, `src/db.ts`, `test/tenancy/` |
| 3NF schema | `db/migrations/005_inventory.sql`. The stock level is never stored: it is the sum of `stock_movements` |
| Four screens | stock table, reorder form, order card, dashboard (`widgets/`) |
| Security, tests, logs | SECURITY.md, `test/`, OBSERVABILITY.md |
| Verification | VERIFICATION.md, all four levels |
| Staging and production | `cloudflare.config.ts` modes, `.github/workflows/step-21.yml` (both are live) |

**Extras chosen (two)**

1. **CSV import of a stock count or a supplier price list (Queues, step 12).**
   - Need: a count is one file with hundreds of lines, and the owner must know which lines failed.
   - Why not simpler: one tool call can run out of time on a big file, and a half-finished import would hide what broke.
   - Cost: three queue operations per message of lines; 1 million a month are included in the $5 plan.
   - Fallback: none needed, it is server-side.
2. **Purchase-order approval and delivery reminders (Workflows, step 13).**
   - Need: a manager may take days to approve, and a delivery takes days or weeks.
   - Why not simpler: a tool call can't wait for days, and a queue has no memory of where an order is.
   - Cost: a few steps per order; 500,000 a month are included in the $5 plan.
   - Fallback: none needed. Every app sees plain tools.
   - **Honest limit:** the app sends no email. "Ordered" means approved and ready: the person sends it to the supplier. A reminder appears on the order's card and in the lists; nobody gets a message.

**Extras left out:** prompts and resources (the tools cover it) · company SSO (small shops have no identity provider) · dedicated database (nobody asked; the router refuses such a company rather than use the shared database) · search by meaning (codes and names are enough) · skills (the reorder rules fit in the tool descriptions) · Durable Objects (orders are saved in Neon; this also leaves out the rate limit, see section 6) · Tasks (nothing keeps a person waiting) · events · self-serve billing (the price is agreed per client) · directory listing.

## 3. Architecture

```mermaid
flowchart LR
  U["Staff or manager<br/>in Claude or ChatGPT"] -->|"OAuth token"| W["Worker /mcp<br/>25 tools, 4 screens"]
  U -->|"presses Approve"| P["/approve page"]
  P --> D1
  W --> D1[("D1<br/>sign-in, roles, approvals")]
  W --> KV[("KV<br/>settings, 5-minute copy")]
  W --> H["Hyperdrive"] --> N[("Neon Postgres<br/>row-level security")]
  W -->|"CSV lines"| Q["Queue"] --> C["Consumer<br/>checks the role again"] --> H
  Q -.->|"after 3 retries"| DL["Dead-letter queue<br/>lines reported as failed"] --> H
  W -->|"one run per order"| F["Workflow<br/>approve, place, wait, remind"] --> H
```

The company comes only from the signed token, is checked against D1 on every call, and is set inside each Neon transaction. Rules: ARCHITECTURE.md.

## 4. Resources

| | Production | Staging |
| --- | --- | --- |
| Worker | `learn-mcp-step-21` | `learn-mcp-step-21-staging` |
| D1 | `learn-mcp-step-21-auth` (created, 3 migrations applied) | `learn-mcp-step-21-staging-auth` (created, 3 migrations applied locally and remotely) |
| KV | `learn-mcp-step-21-settings` (created) | `learn-mcp-step-21-staging-settings` (created) |
| Neon | branch `step-21` (created), database `inventory` (created, 6 migrations applied; `stockroom_app` role check passed) | branch `step-21-staging` in the same project (created, database `inventory`, 6 migrations applied; role check passed) |
| Hyperdrive | `learn-mcp-step-21-prod` (created by Asad with `npm run db:connect`; caching off; host `ep-blue-smoke-bnzdm7kc`, database `inventory`, user `stockroom_app`) | `learn-mcp-step-21-staging` (created the same way; caching off; host `ep-shy-sound-bnvdag8i`, database `inventory`, user `stockroom_app`) |
| Queues | `learn-mcp-step-21-csv-imports` and `-dlq` (created) | `learn-mcp-step-21-staging-csv-imports` and `-dlq` (created) |
| Workflow | `learn-mcp-step-21-purchase-order`, made by the first deploy | `learn-mcp-step-21-staging-purchase-order` |

Staging and production share nothing. An empty id in `cloudflare.config.ts` makes Cloudflare refuse the deploy (checked with a dry run). The D1 database has one unused table, `ssoProvider`, from migration 0002, copied from step 20.

## 5. Setting up a new client

1. The manager connects the `/mcp` URL in Claude or ChatGPT, signs up, and gets their own company with the role manager.
2. **Expect a 403 at this point.** Find the company's ID (the `id` in D1's `organization` table) and register it: `npm run db:set-tier -- <company-id> shared`. Until then every call is refused.
3. Settings: "Set our currency to PKR and remind us every 2 days."
4. Add the products and suppliers in the chat, then import the price list and the first stock count as CSV. Check the failed lines.
5. Invite the staff. The app gives a link; the manager sends it. **The person's email must be marked as verified in D1 first**, because the app sends no email (section 6).
6. Run the client's five acceptance tests from CLIENT.md with them.

To show the app with sample data instead: `npm run db:seed -- <company-id> karachi` (or `bolan`).

## 6. Known limits and fallbacks

| Limit | What happens instead |
| --- | --- |
| No email: no order to the supplier, no reminder message, no email verification | The order card has the supplier's contact; reminders show in the app; an invited person's email is marked as verified by hand |
| An app that can't show screens | Every tool also answers in text |
| An app without URL elicitation | The approval link comes as plain text, and the model repeats the call after the person has approved |
| Delivery in parts | One delivery per order; order the missing part again |
| One stock level per product | No warehouses, batches or expiry dates |
| Orders waiting for approval | Expire after 14 days |
| Staff can see supplier prices (the client in CLIENT.md doesn't want that) | Don't invite staff until it changes; the owner works alone |
| No rate limit | See SECURITY.md, section 5 |
| CSV of at most 2,000 lines and 100,000 bytes | Split the file |

## 7. Demo script (three minutes)

Before: a company with a fresh `karachi` sample (production has one; staging's stock has been changed by testing). Best with one browser as manager and one as staff; with only a manager account, the manager can do every line. Practise the approval once, on staging.

| Time | Do and say |
| --- | --- |
| 0:00 | "A small distributor runs out of cooking oil because the numbers live in a notebook. This is Stockroom Inventory, inside the AI app they already use." |
| 0:15 | Staff: **"What's running low?"** The stock table opens. |
| 0:35 | Staff: **"What should we order, and from whom?"** The form opens, filled in, cheapest supplier first. Change one number and send it. |
| 1:05 | Manager: **"Which orders are waiting for my approval?"**, then **"Let me see that one."** The order card opens. |
| 1:25 | Manager: **"Approve it."** Show the approval page: "The AI can't press this button. Only the manager can." |
| 1:50 | Staff: **"The order arrived, but 10 are missing."** The stock goes up by what really came. |
| 2:10 | Staff: paste a five-line count with one wrong code. "Four lines saved, and it says which one failed and why." |
| 2:35 | Manager: **"How are we doing?"** The dashboard opens. |
| 2:50 | "Another company on the same server sees none of this, and there is a test for every tool to prove it." |

## 8. Price

**Suggested by Claude; Asad decides, and checks it with the client (CLIENT.md).**

| Cost per month (prices read on 2026-12-24) | One client | Ten clients |
| --- | --- | --- |
| Cloudflare Workers Paid ($5, includes far more than this uses) | $5.00 | $5.00 |
| Neon Launch compute, $0.106 per CU-hour at 0.25 CU (one client: 10 hours, 26 days; ten: awake all the time) | $6.89 | $19.35 |
| Neon storage, $0.35 per GB (1 GB; 5 GB) | $0.35 | $1.75 |
| **Total** | **$12.24** | **$26.10 (about $2.60 each)** |

Sources: [Cloudflare Workers pricing](https://developers.cloudflare.com/workers/platform/pricing/), [Neon plans](https://neon.com/docs/introduction/plans). The hours and gigabytes are guesses until a real client uses it. The client pays for Claude or ChatGPT themselves.

**Suggested price: $79 a month per company, up to 10 people, plus $250 once for setup.** Hosting is small, so support time decides the price: two hours a month per client is the real cost. For the client, it has to be worth less than one avoided stock-out a month. A first client could get three months at half price for feedback and a testimonial.

## 9. Evaluation results

First try on staging, by Asad in claude.ai on 2026-12-24, before the full pass:

- "Order 100 of SUGAR-1KG from Karachi Mills." opened the reorder form instead of creating the order. Both tools' descriptions now say which one is for a request that names everything.
- Approving PO-0004 worked end to end: asked, approved by Asad on the page, and placed by the real Workflow one second later.

The 25 prompts by hand, on staging, 2026-12-24 (every row in `evals/manual-pass.md`):

| Client | Right tool first | Right tool after a look-up | Failed | Spoiled by the test |
| --- | --- | --- | --- | --- |
| claude.ai, first pass | 13 | 8 | 2 | 2 |
| claude.ai, after the fixes | 14 | 11 | 0 | 0 |
| ChatGPT, first pass | 23 | 1 | 0 | 1 |
| Claude Desktop, five prompts | 3 | 1 | 1 | 0 |

- Claude took "stock of OIL-1L" for shares and searched the web. The server instructions now say what stock means here.
- "Warn us when it drops to 60" asked for a message this app does not send, so the prompt was replaced. The first result stays a fail.
- Approving on the page works end to end in claude.ai, Claude Desktop and ChatGPT. In ChatGPT it took three tries, because the page's Approve button was not pressed the first two times.
- A short delivery was not run again in ChatGPT.
- In Desktop, "What should we order this week?" was answered without opening the reorder form.

The set is in `evals/cases.json`. It can also run through the Claude API's MCP connector with `npm run evals` (needs staging and a key).

## 10. Who did what, and what went wrong

- **Claude** wrote the code, tests, screens and the drafts of these documents. **Asad** chose the product's two extras, approved creating the D1, KV and Neon resources and running the D1 migrations, and decides everything that is deployed.
- Claude's first clean-up of the step 20 code broke sign-in. It was put right before the product was built on it.
- Claude first wrote the roles as admin and member, not manager and staff as agreed in the design. Fixed with real roles, not just new labels.
- The sample stock went below zero for three products, found by looking at the screens and by a new test.
- The queue consumer only knew production's queue name, found while writing the staging config. Imports on staging would never have run.
- ARCHITECTURE.md's rules were fitted to the new files by Claude in the first version; none was loosened.
- The tests ran on PostgreSQL 16 in Claude's environment, not 18, because it has no Docker. CI uses 18.
- The first connection from claude.ai was refused with 403, because the new company wasn't registered in Neon yet. The server was right; the order of the setup steps was unclear.
- Rejecting or cancelling an order that didn't exist still sent the person to the approval page. Found in the ChatGPT pass, fixed with a test.
- Production was first deployed by Asad on 2026-12-24. The stock table, the order card and the dashboard were opened there in claude.ai and in ChatGPT (`claude*.png`, `chatgpt*.png`). Nothing has been written there except the sample company.

## 11. Required reading

After reading the four required pages, I learned that customers are more interested in business outcomes than the software itself. My first service will be a **Weekly Stock and Reorder Review Service** for small grocery stores, retailers and distributors. I will use Stockroom Inventory with AI to review stock levels, identify low-stock products, prepare reorder recommendations and draft purchase orders. A human manager will review and approve every purchase order before it is sent to a supplier. I propose an initial price of **PKR 2,000 per accepted weekly stock and reorder report**, or PKR 8,000 for four weekly reports per month. This is an initial pilot price that I will validate with real business owners after calculating hosting, AI and support costs. My goal is to sell an accurate, reviewed stock and purchasing result rather than simply selling access to software.

## Reflection

- What I learned: I learned how to turn a real business brief into a complete MCP application, design a multi-tenant architecture, protect company data, and choose technologies based on actual client needs rather than adding unnecessary features.
- What was hard, and how I got past it: The hardest part was bringing authentication, tenant isolation, database design, MCP tools, interactive UI, testing, and deployment together. I approached the work step by step, reviewed the architecture, tested each component, and fixed issues along the way.
- What I will learn next on my own: I will improve my skills in production-grade MCP applications, AI agent workflows, security, observability, and building reliable AI-powered products for real businesses.
