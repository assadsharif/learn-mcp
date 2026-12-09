https://learn-mcp-step-05.asadsharif.workers.dev/mcp

# Step 05: Relational Databases and Normal Forms with Neon

## Summary

The step 4 server now has a business database: Neon Postgres (PostgreSQL 18.7), reached with `pg` from the Worker. D1 keeps auth only, and the KV notes are gone. Numbered SQL migrations in `db/migrations/` load a flat sales spreadsheet and normalize it to 3NF.

- **Neon branches:**
  - `step-05`: the branch the deployed Worker reads.
  - `dev`: made from `step-05`, for experiments. Claude applied migrations 001 to 003 to `dev`.
  - The `step-05` branch is migrated and seeded with `npm run db:migrate:step-05` and `npm run db:seed:step-05`.
  - Both commands ran successfully on the `step-05` branch (confirmed by Asad on 2026-12-09).
- **Tools:** `describe_schema`, `answer_business_question` (10 named questions) and `compare_designs`. All three are read-only, run only the fixed SQL in `src/sales.ts`, and take the company from the token, never from tool input.
- **Migration runner:** `scripts/migrator.ts`, which:
  - applies each file once, in order
  - records each file's name and checksum in `schema_migrations`
  - runs each file and its record in one transaction
  - refuses a file that was edited after it was applied
  - takes an advisory lock, so two runs can't race
- **Tests:** a Docker Postgres 18 database (`step05_test` on `127.0.0.1:54329`) that each run drops and rebuilds. It never touches Neon.

## From the spreadsheet to 3NF

### The flat sheet (migration 001)

`staging.flat_sales` has 245 rows, one per order line. Every row repeats the customer's name, email and city and the product's name, category and price. It shows all three anomalies:

| Anomaly | What we saw |
| --- | --- |
| Update | Ayesha Traders: 48 lines say Lahore, 12 say Karachi. Ghee: 19 lines "Oils", 7 lines "Oil & Ghee" |
| Insert | A new product (Cardamom) can't be added without an order: `null value in column "order_number"` |
| Delete | Deleting order SO-2004 removes the only record that Saffron exists, with its category and price |

### First normal form (migration 002)

- **The rule:** one value per cell, and no repeating groups.
- **What broke it:** `product_name`, `category`, `unit_price` and `quantity` on SO-2001, SO-2002 and SO-2003 held lists such as `'Basmati Rice 5kg, Red Lentils 1kg'`.
- **The fix:** `staging.sales_lines_1nf` has one row per product.
  - The lists are split on commas and paired up by position (`unnest … WITH ORDINALITY`). If the lists had different lengths, the migration would stop instead of guessing.
  - Prices and quantities become real numbers.
  - Each line keeps its `source_row_id`, so it can be traced back to the sheet.
  - The 245 rows become 249 lines.
- **Key:** `(org_id, order_number, product_name)`.

### Second normal form (migration 003)

- **The rule:** every non-key column depends on the whole key, not just part of it.
- **What broke it:**
  - `order_date` and the customer columns depend only on the order, `(org_id, order_number)`.
  - `category` and the product's price depend only on the product, `(org_id, product_name)`.
- **The fix:**
  - order facts go to `orders`
  - product facts go to `products`
  - only `quantity` and `unit_price`, which depend on the whole key, stay on `order_items`

### Third normal form (migration 003)

- **The rule:** no non-key column depends on another non-key column.
- **What broke it:**
  - In `orders`, the customer's name and city depend on the customer's email, not on the order.
  - The category is a fact with its own identity, and typed as free text it drifted.
- **The fix:** `customers` and `categories` tables, and the other tables point to them by key.

### The copy we keep on purpose

`order_items.unit_price` is the price paid on that day. `products.list_price` is today's price. Cooking oil sold at 560 on 7 lines and at 610 on 7 lines after June. An old order must not change when the catalog price changes, so this copy is deliberate.

### Resolving the conflicts (recorded, not silent)

Each conflict was settled by an explicit row in `staging.cleanup_decisions`, with its reason. Migration 003 stops if any conflict has no decision, or if a decision picks a value the sheet never had.

| Conflict | Decision | Why |
| --- | --- | --- |
| Ayesha Traders: Lahore or Karachi | Karachi | Moved in July 2026; later "Lahore" rows were copied from older rows |
| Ghee 1kg: Oils or Oil & Ghee | Oils | 19 of 26 rows; "Oil & Ghee" is used by no other product |

`staging.flat_sales` is unchanged, so every original value can still be checked.

### Keys and constraints

- **The company is in every key** (book lesson 19.7). Every primary key starts with `org_id`:
  - `customers (org_id, customer_id)`
  - `categories (org_id, category_id)`
  - `products (org_id, product_id)`
  - `orders (org_id, order_id)`
  - `order_items (org_id, order_id, product_id)`
- **Every foreign key includes `org_id` too**, for example `order_items (org_id, product_id) → products (org_id, product_id)`.
- **Why:**
  - A line keeps its own company's `org_id`, so the product it points to must exist *in that same company*. Pointing an order line at another company's product fails with a foreign-key error, even if someone writes the SQL by hand.
  - The same names (an email, a product name, an order number) can exist in many companies without clashing.
  - Every query starts from `WHERE org_id = $1`, with the company taken from the verified token.
- **UNIQUE:**
  - `customers (org_id, email)`
  - `categories (org_id, name)`
  - `products (org_id, name)`
  - `orders (org_id, order_number)`
- **CHECK:**
  - prices and quantities are above 0
  - the email looks like `a@b`
  - the order date is in 2000 or later
  - `org_id` isn't empty
- **The proof check:** at the end of 003, the line count, order count and revenue must match the 1NF lines exactly, or the migration rolls back. On dev: 249 lines, 125 orders, Rs 839,290.

### ER diagram

```mermaid
erDiagram
    customers ||--o{ orders : places
    orders ||--|{ order_items : contains
    products ||--o{ order_items : "sold as"
    categories ||--o{ products : groups

    customers {
        text org_id PK
        int customer_id PK
        text name
        text email "UNIQUE per org"
        text city
    }
    categories {
        text org_id PK
        int category_id PK
        text name "UNIQUE per org"
    }
    products {
        text org_id PK, FK
        int product_id PK
        int category_id FK
        text name "UNIQUE per org"
        numeric list_price "today's price"
    }
    orders {
        text org_id PK, FK
        int order_id PK
        text order_number "UNIQUE per org"
        date order_date
        int customer_id FK
    }
    order_items {
        text org_id PK, FK
        int order_id PK, FK
        int product_id PK, FK
        int quantity
        numeric unit_price "price paid, copy on purpose"
    }
```

## Who did what

- **Asad:**
  - created the Neon project and the `step-05` and `dev` branches, and pasted the connection strings into `.dev.vars` and `.dev.vars.step-05`
  - reviewed and approved each plan and each migration before it ran
  - chose the two cleanup decisions (Karachi, Oils)
  - deployed the Worker, set the `BETTER_AUTH_SECRET` and `DATABASE_URL` secrets, signed in from Claude and ran the Claude tests
  - ran `db:migrate:step-05` and `db:seed:step-05` himself (Claude did not run them)
- **Claude:**
  - copied Step 04 and created the `learn-mcp-step-05-auth` D1 database (with approval)
  - wrote the code: `src/db.ts`, `src/sales.ts` and the tools in `src/index.ts`
  - wrote the migration runner, migrations 001 to 003 and the seed scripts
  - wrote the tests (55 passing on the Docker test database) and these notes
  - applied 001 to 003 to Neon `dev` (with approval)
- **Problems found and fixed while building:**
  - The test runner loaded an empty stand-in for `pg`'s Workers socket. Fixed with `ssr.resolve.conditions` in `vitest.config.ts`.
  - The concurrency test found a race in creating `schema_migrations`.
  - The BEGIN/COMMIT guard wrongly refused the `DO $$ BEGIN … END $$` blocks.
  - Claude's first draft of 001 never gave Ayesha Traders a Karachi row. Testing it on Docker caught this before it reached Neon.

## Live test results (Claude)

Server: https://learn-mcp-step-05.asadsharif.workers.dev/mcp. Before sign-in, `/mcp` answers 401 with the protected-resource metadata, checked on 2026-12-09.

What the data should give: total revenue **Rs 839,290** over 125 orders and 249 order lines, from December 2025 to November 2026. These figures are checked by the tests against the 1NF lines, and on the Neon `dev` branch.

| # | Question asked in Claude | Tool Claude should use | What Claude answered (fill in) |
| --- | --- | --- | --- |
| 1 | Explain how my sales database is designed and why it's split into these tables. | `describe_schema` | 5 tables, each holds one kind of thing, linked: categories —< products —< order_items >— orders >— customers. customers: one row per customer, name/email/current city, key (org_id, customer_id), email unique per company. categories: one row per category, name, key (org_id, category_id). products: one row per product, name/category/today's list price, key (org_id, product_id), links to categories. orders: one row per order, order number/date/which customer, key (org_id, order_id), order number unique, links to customers. order_items: one row per line on an order, product/quantity/unit price actually paid, key (org_id, order_id, product_id), links to orders and products. |
| 2 | What was our revenue each month? | `answer_business_question` (`monthly_revenue`); the months add up to Rs 839,290 | Monthly revenue (PKR): Dec 2025 — 11 orders, 90,260 (highest); Jan 2026 — 11, 61,070; Feb 2026 — 9, 65,690; Mar 2026 — 12, 76,300; Apr 2026 — 11, 72,500; May 2026 — 11, 69,970; Jun 2026 — 10, 62,410; Jul 2026 — 10, 68,690; Aug 2026 — 11, 77,750; Sep 2026 — 11, 74,820; Oct 2026 — 10, 66,570. Nov 2026 was cut off in the screenshot, not guessed — months shown sum to 786,030, expected total from tests is 839,290. |
| 3 | Who are our three best customers? | `answer_business_question` (`best_customers`, limit 3) | Top 3 by spend (Dec 2025–Nov 2026, price actually paid): 1. Indus Mart (Hyderabad) — 21 orders, Rs 189,650; 2. Ayesha Traders (Karachi) — 20 orders, Rs 180,100; 3. Peshawar Wholesale (Peshawar) — 20 orders, Rs 177,570. Only ~Rs 12,000 separates 1st from 3rd, order counts nearly same, so difference is order size. Indus ahead partly due to SO-2002, split by 1NF into 3 lines. Ayesha counted under Karachi only (cleanup decision). Total Rs 839,290. |
| 4 | Which products changed price, and what did customers actually pay? | `answer_business_question` (`price_changes`): Cooking Oil 1L, paid 560 and 610, list price 610 | Only Cooking Oil 1L sold at more than one price: lowest paid 560, highest paid 610, today's list price 610, 2 distinct prices paid. Every other product sold at a single price. Claude explained this works because order_items stores the price actually paid, not the current list price. |
| 5 | Why did the old spreadsheet give Ayesha Traders two different cities? | `compare_designs` (`customer_cities`): the sheet has Karachi and Lahore, the table has Karachi | Update anomaly: city was typed on every order line, so each row had its own copy. Ayesha moved Lahore → Karachi in July 2026, but later rows were copied from older rows and still said Lahore. Sheet ended with 48 lines Lahore, 12 lines Karachi. In clean tables city is stored once in customers (one row per customer), orders link by customer_id and hold no city. |

Screenshot: `claude.png`

## ChatGPT

**Not tested — access limitation.** Asad is using ChatGPT Free. In his current ChatGPT account/interface, the option to add or connect a custom MCP server is not available, so he cannot connect this Step 05 server from that account at the moment. This is an access/UI limitation; it does **not** mean the MCP server failed or that a ChatGPT connection test was completed.

There is no `chatgpt.png` because the ChatGPT connector test could not be performed. Keep this checklist item open until an account/plan or interface that supports adding a custom MCP server is available.

## Practice answers

Practice: 1 D, 2 A, 3 D, 4 C, 5 A, 6 C, 7 B, 8 C, 9 A, 10 B, 11 D, 12 D, 13 B, 14 A, 15 C (score: 8/15)

## Reflection

- What I learned: How to take flat spreadsheet data through 1NF, 2NF and 3NF — one value per cell, then removing partial dependencies, then removing transitive dependencies — and why every key needs org_id, so one company's data can never leak into another's.

- What was hard and how I got past it: The hardest part was mixing up the dev and step-05 branch endpoints — the migration almost ran on the wrong branch. I stopped, checked the branch in the Neon console, pasted the correct string again, and only then ran the migration. The other hard part was Claude's tool call getting stuck, which I fixed with a refresh and a new chat.

- What I will learn next on my own: In Step 06, how to run Neon in production with Hyperdrive, and what changes when the connection goes through pooling instead of the direct pg driver.
