// The data matrix, tables half (book lesson 19.12): act as ONE company
// against every company table, as BOTH roles that touch data, and prove
// that company can reach its own rows and nothing of another company's.
// (The tools half, test/data-matrix.test.ts, does the same through /mcp.)
//
//   roles:      stockroom_app (the Worker) and stockroom_owner (migrations
//               and seeds; like neondb_owner minus BYPASSRLS)
//   tables:     every company table (TENANT_TABLES)
//   companies:  ALPHA (the one we act as) and BRAVO (the other one), each a
//               copy of the demo sales
//
// The cells, for each role and table:
//   no company set           sees 0 rows
//   as ALPHA, read           sees exactly ALPHA's rows, all of them
//   as ALPHA, insert BRAVO's refused (by the policy, or the role has no
//                            INSERT on that table at all)
//   as ALPHA, insert ALPHA's allowed where the role may insert (so the
//                            refusals above aren't "refuses everything")
//   as ALPHA, update/delete  touch 0 of BRAVO's rows
//   as ALPHA, move a row     setting org_id to BRAVO is refused
// plus one shared connection switching between companies many times.
//
// Every cell runs in a transaction that is rolled back.
import type { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { TENANT_TABLES } from "../../scripts/role-report.ts";
import { seedCompany } from "../../scripts/seed.ts";
import { companyOfStripeReference, inTenantTransaction, setStripeReference, setTenant } from "../../src/tenant.ts";
import { appUrl, bypassUrl, ownerUrl } from "../test-db.ts";
import { connect, freshMigratedDb } from "./fresh-db.ts";

const NAME = `step20_matrix_${process.pid}_test`;
const ALPHA = "org_matrix_alpha01";
const BRAVO = "org_matrix_bravo01";
// Both companies' seeded import has this ID: the key is (org_id, import_id).
const IMPORT_ID = "0b0f6a52-1d8e-4c1e-9a53-5c1f0a2b3c4d";
// The same for both companies' seeded sales report (key: org_id, report_id).
const REPORT_ID = "6d1c2b3a-4e5f-4a7b-8c9d-0e1f2a3b4c5d";

let owner: Client;
let app: Client;
let superuser: Client;

// What stockroom_app was granted in migration 004. Everything else is
// refused with "permission denied" before row-level security is even asked.
// (Migration 006 adds SELECT on public.tenants: the router reads a company's
// own tier. Migration 007 adds SELECT, INSERT and UPDATE on
// public.company_settings: an admin saves the company's settings with an
// upsert. It is the only table stockroom_app may UPDATE, and it may DELETE
// from none. Migration 008 adds SELECT on the two policy tables: search is
// read-only. Migration 009 lets add_policy_document replace a document:
// INSERT and UPDATE on policy_documents, INSERT and DELETE on
// policy_passages, the only table stockroom_app may DELETE from. Migration
// 011 adds SELECT, INSERT and UPDATE on public.company_playbook, the same
// upsert as the settings. Migration 012 adds SELECT, INSERT and UPDATE on
// order_imports, and SELECT and INSERT on order_import_rows. Migration 013
// adds SELECT, INSERT and UPDATE on sales_reports and sales_report_lines;
// migration 014 adds columns there and no new right. Migration 015 adds
// SELECT and INSERT on event_outbox and threshold_notices; its one UPDATE
// right is on the column event_outbox.published_at only, so UPDATE of
// org_id below is still refused.)
const APP_CAN_READ = [
  "public.company_plans", // 017: billing
  "public.stripe_references",
  "public.stripe_events",
  "public.audit_events", // 016: read its own company's audit trail
  "public.customers",
  "public.categories",
  "public.products",
  "public.orders",
  "public.order_items",
  "public.tenants",
  "public.company_settings",
  "public.company_playbook",
  "public.policy_documents",
  "public.policy_passages",
  "public.order_imports",
  "public.order_import_rows",
  "public.sales_reports",
  "public.sales_report_lines",
  "public.event_outbox",
  "public.threshold_notices",
  "staging.flat_sales",
];
const APP_CAN_INSERT = [
  "public.company_plans", // 017: billing
  "public.stripe_references",
  "public.stripe_events",
  "public.audit_events", // 016: one row per tool call
  "public.orders",
  "public.order_items",
  "public.company_settings",
  "public.company_playbook",
  "public.policy_documents",
  "public.policy_passages",
  "public.order_imports",
  "public.order_import_rows",
  "public.sales_reports",
  "public.sales_report_lines",
  "public.event_outbox",
  "public.threshold_notices",
];
const APP_CAN_UPDATE = [
  "public.company_plans", // 017: the webhook changes the plan
  "public.company_settings",
  "public.company_playbook",
  "public.policy_documents",
  "public.order_imports",
  "public.sales_reports",
  "public.sales_report_lines",
];
const APP_CAN_DELETE = ["public.policy_passages"];

interface Ids {
  customer: number;
  category: number;
  product: number;
  freeOrder: number; // an order and a product with no line together yet,
  freeProduct: number; // so a new order line doesn't hit the primary key
  sheetRow: number;
}
const ids: Record<string, Ids> = {};
const truth: Record<string, Record<string, number>> = {};

beforeAll(async () => {
  await freshMigratedDb(NAME);
  owner = await connect(ownerUrl(NAME));
  app = await connect(appUrl(NAME));
  superuser = await connect(bypassUrl(NAME));
  await seedCompany(owner, ALPHA);
  await seedCompany(owner, BRAVO);
  // The truth, read by the superuser, which skips the policies.
  for (const org of [ALPHA, BRAVO]) {
    const { rows } = await superuser.query(
      `SELECT (SELECT min(customer_id) FROM customers WHERE org_id = $1) AS customer,
              (SELECT min(category_id) FROM categories WHERE org_id = $1) AS category,
              (SELECT min(product_id) FROM products WHERE org_id = $1) AS product,
              (SELECT min(row_id) FROM staging.flat_sales WHERE org_id = $1) AS "sheetRow"`,
      [org],
    );
    const free = await superuser.query(
      `SELECT o.order_id, p.product_id FROM orders o JOIN products p ON p.org_id = o.org_id
       WHERE o.org_id = $1 AND NOT EXISTS (SELECT 1 FROM order_items i
         WHERE (i.org_id, i.order_id, i.product_id) = (o.org_id, o.order_id, p.product_id))
       ORDER BY 1, 2 LIMIT 1`,
      [org],
    );
    ids[org] = { ...rows[0], freeOrder: free.rows[0].order_id, freeProduct: free.rows[0].product_id };
    // seedCompany copies the business tables and the flat sheet; give the
    // other two staging tables one row per company as well, written AS that
    // company (the owner is held by the policies too).
    await inTenantTransaction(owner, org, async () => {
      await owner.query(
        `INSERT INTO staging.sales_lines_1nf (org_id, order_number, product_name, source_row_id, item_no, order_date,
           customer_name, customer_email, customer_city, category, unit_price, quantity)
         VALUES ($1, 'MATRIX-SEED-1', 'Seed', $2, 98, '2026-01-01', 'Seed', 'seed@matrix.test', 'Nowhere', 'Seed', 1, 1)`,
        [org, ids[org]!.sheetRow],
      );
      await owner.query(
        `INSERT INTO staging.cleanup_decisions (org_id, entity, entity_key, field, chosen_value, reason)
         VALUES ($1, 'customer', 'seed@matrix.test', 'customer_city', 'Nowhere', 'matrix seed row')`,
        [org],
      );
      // Each company is registered in the tenants table (migration 006).
      await owner.query("INSERT INTO tenants (org_id, tier) VALUES ($1, 'shared')", [org]);
      // And has saved its settings once (migration 007).
      await owner.query(
        "INSERT INTO company_settings (org_id, currency, fiscal_year_start_month, sales_threshold, updated_by) VALUES ($1, 'PKR', 7, 5000, 'matrix-seed')",
        [org],
      );
      // And has saved a playbook once (migration 011).
      await owner.query(
        "INSERT INTO company_playbook (org_id, sales_targets, updated_by) VALUES ($1, ARRAY['Matrix seed target'], 'matrix-seed')",
        [org],
      );
      // And has started one import, with one line handled (migration 012).
      await owner.query(
        `INSERT INTO order_imports (org_id, import_id, created_by, request_id, content_sha256, status, rows_total, orders_total, batches_total)
         VALUES ($1, $2, 'matrix-seed', gen_random_uuid(), repeat('a', 64), 'running', 2, 1, 1)`,
        [org, IMPORT_ID],
      );
      await owner.query("INSERT INTO order_import_rows (org_id, import_id, row_number, outcome) VALUES ($1, $2, 2, 'imported')", [org, IMPORT_ID]);
      // And has one sales report with one month line (migration 013).
      await owner.query(
        `INSERT INTO sales_reports (org_id, report_id, year, from_month, to_month, created_by, request_id, status)
         VALUES ($1, $2, 2025, '2025-01-01', '2025-12-01', 'matrix-seed', gen_random_uuid(), 'running')`,
        [org, REPORT_ID],
      );
      await owner.query(
        `INSERT INTO sales_report_lines (org_id, report_id, section, period, item_key, label, revenue, orders, units)
         VALUES ($1, $2, 'month', 1, 'total', '2025-01', 0, 0, 0)`,
        [org, REPORT_ID],
      );
      // And has one event in its outbox, with a threshold notice (migration 015).
      const event = await owner.query<{ event_id: string }>(
        `INSERT INTO event_outbox (org_id, event_id, name, payload, created_by, request_id)
         VALUES ($1, gen_random_uuid(), 'order.created', '{"order_number":"MATRIX-1"}', 'matrix-seed', gen_random_uuid()) RETURNING event_id`,
        [org],
      );
      await owner.query("INSERT INTO threshold_notices (org_id, month, threshold, event_id) VALUES ($1, '2024-01-01', 5, $2)", [org, event.rows[0]!.event_id]);
      // And has one policy document with one rule (migration 008). The
      // embedding is a fixed placeholder: these tests are about who may see
      // a row, not about search.
      await owner.query("INSERT INTO policy_documents (org_id, document_id, title) VALUES ($1, 'discounts', 'Discounts')", [org]);
      await owner.query(
        `INSERT INTO policy_passages (org_id, document_id, line, content, embedding, embedding_model)
         VALUES ($1, 'discounts', 1, 'Matrix seed rule.', array_fill(0.1::real, ARRAY[1024])::vector, 'matrix-test')`,
        [org],
      );
      // Step 16 (R10): a tool call leaves an audit row. The matrix seeds
      // rows directly, so it seeds one audit row too, to keep every tenant table non-empty.
      await owner.query(
        `INSERT INTO audit_events (org_id, user_id, tool, outcome, code) VALUES ($1, 'matrix-user', 'find_products', 'ok', 'none')`,
        [org],
      );
      // And has bought a plan once (migration 017).
      await owner.query("INSERT INTO company_plans (org_id, plan, stripe_subscription_id, changed_at) VALUES ($1, 'pro', $2, 1000)", [org, `sub_${org}`]);
      await owner.query("INSERT INTO stripe_references (org_id, reference, kind, plan) VALUES ($1, $2, 'checkout_session', 'pro')", [org, `cs_${org}`]);
      await owner.query("INSERT INTO stripe_events (org_id, event_id, type) VALUES ($1, 'evt_matrix_seed', 'checkout.session.completed')", [org]);
    });
    truth[org] = {};
    for (const table of TENANT_TABLES) {
      truth[org]![table] = Number((await superuser.query(`SELECT count(*) AS n FROM ${table} WHERE org_id = $1`, [org])).rows[0].n);
      expect(truth[org]![table], `${org} has rows in ${table}`).toBeGreaterThan(0);
    }
  }
});

afterAll(async () => {
  await owner?.end();
  await app?.end();
  await superuser?.end();
});

// One new row of `org` for each table, with that company's own IDs for the
// foreign keys. (Foreign keys are checked without row-level security, so
// pointing at another company's IDs would succeed: that's why every key
// includes org_id, from step 5.)
function newRow(table: string, org: string): [string, unknown[]] {
  const i = ids[org]!;
  switch (table) {
    case "public.customers":
      return ["INSERT INTO customers (org_id, name, email, city) VALUES ($1, 'Matrix Probe', 'probe@matrix.test', 'Nowhere')", [org]];
    case "public.categories":
      return ["INSERT INTO categories (org_id, name) VALUES ($1, 'Matrix Probe Category')", [org]];
    case "public.products":
      return ["INSERT INTO products (org_id, category_id, name, list_price) VALUES ($1, $2, 'Matrix Probe Product', 1)", [org, i.category]];
    case "public.orders":
      return ["INSERT INTO orders (org_id, order_number, order_date, customer_id) VALUES ($1, 'MATRIX-PROBE-1', '2026-01-01', $2)", [org, i.customer]];
    case "public.order_items":
      return [
        "INSERT INTO order_items (org_id, order_id, product_id, quantity, unit_price) VALUES ($1, $2, $3, 1, 1)",
        [org, i.freeOrder, i.freeProduct],
      ];
    case "staging.flat_sales":
      return [
        `INSERT INTO staging.flat_sales (org_id, order_number, order_date, customer_name, customer_email, customer_city,
           product_name, category, unit_price, quantity)
         VALUES ($1, 'MATRIX-PROBE-1', '2026-01-01', 'Probe', 'probe@matrix.test', 'Nowhere', 'Probe', 'Probe', '1.00', '1')`,
        [org],
      ];
    case "staging.sales_lines_1nf":
      return [
        `INSERT INTO staging.sales_lines_1nf (org_id, order_number, product_name, source_row_id, item_no, order_date,
           customer_name, customer_email, customer_city, category, unit_price, quantity)
         VALUES ($1, 'MATRIX-PROBE-1', 'Probe', $2, 99, '2026-01-01', 'Probe', 'probe@matrix.test', 'Nowhere', 'Probe', 1, 1)`,
        [org, i.sheetRow],
      ];
    case "staging.cleanup_decisions":
      return [
        `INSERT INTO staging.cleanup_decisions (org_id, entity, entity_key, field, chosen_value, reason)
         VALUES ($1, 'customer', 'probe@matrix.test', 'customer_city', 'Nowhere', 'matrix probe row')`,
        [org],
      ];
    case "public.tenants":
      // Every company already has its one row (org_id is the key), so the
      // probe writes it again: an upsert, which is still an INSERT to the
      // privilege check and to the policy's WITH CHECK.
      return [
        "INSERT INTO tenants (org_id, tier) VALUES ($1, 'shared') ON CONFLICT (org_id) DO UPDATE SET tier = EXCLUDED.tier",
        [org],
      ];
    case "public.company_settings":
      // One row per company, like tenants: the probe is the same upsert
      // update_company_settings runs.
      return [
        `INSERT INTO company_settings (org_id, currency, fiscal_year_start_month, sales_threshold, updated_by)
         VALUES ($1, 'USD', 1, 1000, 'matrix-probe')
         ON CONFLICT (org_id) DO UPDATE SET currency = EXCLUDED.currency`,
        [org],
      ];
    case "public.company_playbook":
      // One row per company: the same upsert update_company_playbook runs.
      return [
        `INSERT INTO company_playbook (org_id, sales_targets, updated_by)
         VALUES ($1, ARRAY['Matrix probe target'], 'matrix-probe')
         ON CONFLICT (org_id) DO UPDATE SET sales_targets = EXCLUDED.sales_targets`,
        [org],
      ];
    case "public.order_imports":
      return [
        `INSERT INTO order_imports (org_id, import_id, created_by, request_id, content_sha256, status, rows_total, orders_total, batches_total)
         VALUES ($1, gen_random_uuid(), 'matrix-probe', gen_random_uuid(), repeat('b', 64), 'queued', 1, 1, 1)`,
        [org],
      ];
    case "public.order_import_rows":
      // Line 3 of the company's own seeded import: line 2 is taken.
      return ["INSERT INTO order_import_rows (org_id, import_id, row_number, outcome, reason) VALUES ($1, $2, 3, 'failed', 'Matrix probe')", [org, IMPORT_ID]];
    case "public.sales_reports":
      // A finished year, so the one-unfinished-report-per-year index allows it.
      return [
        `INSERT INTO sales_reports (org_id, report_id, year, from_month, to_month, created_by, request_id, status, reason)
         VALUES ($1, gen_random_uuid(), 2024, '2024-01-01', '2024-12-01', 'matrix-probe', gen_random_uuid(), 'failed', 'Matrix probe')`,
        [org],
      ];
    case "public.sales_report_lines":
      // Month 2 of the company's own seeded report: month 1 is taken.
      return [
        `INSERT INTO sales_report_lines (org_id, report_id, section, period, item_key, label, revenue, orders, units)
         VALUES ($1, $2, 'month', 2, 'total', '2025-02', 0, 0, 0)`,
        [org, REPORT_ID],
      ];
    case "public.event_outbox":
      return [
        `INSERT INTO event_outbox (org_id, event_id, name, payload, created_by, request_id)
         VALUES ($1, gen_random_uuid(), 'order.created', '{"order_number":"MATRIX-PROBE-1"}', 'matrix-probe', gen_random_uuid())`,
        [org],
      ];
    case "public.threshold_notices":
      // Its foreign key to the event is checked at COMMIT, and every cell
      // rolls back, so the probe needs no event of its own.
      return ["INSERT INTO threshold_notices (org_id, month, threshold, event_id) VALUES ($1, '2024-02-01', 5, gen_random_uuid())", [org]];
    case "public.policy_documents":
      return ["INSERT INTO policy_documents (org_id, document_id, title) VALUES ($1, 'matrix-probe', 'Matrix Probe')", [org]];
    case "public.policy_passages":
      // Line 2 of the company's own seeded document: line 1 is taken.
      return [
        `INSERT INTO policy_passages (org_id, document_id, line, content, embedding, embedding_model)
         VALUES ($1, 'discounts', 2, 'Matrix probe rule.', array_fill(0.1::real, ARRAY[1024])::vector, 'matrix-test')`,
        [org],
      ];
    case "public.audit_events":
      // 016: one audit row, the same shape the server writes. Append-only, so
      // the matrix only checks INSERT; the role may not UPDATE or DELETE it.
      return ["INSERT INTO audit_events (org_id, user_id, tool, outcome, code) VALUES ($1, 'matrix-probe', 'find_products', 'ok', 'none')", [org]];
    case "public.company_plans":
      // One row per company: the same kind of upsert the webhook runs.
      return [
        `INSERT INTO company_plans (org_id, plan, changed_at) VALUES ($1, 'team', 2000)
         ON CONFLICT (org_id) DO UPDATE SET plan = EXCLUDED.plan`,
        [org],
      ];
    case "public.stripe_references":
      return ["INSERT INTO stripe_references (org_id, reference, kind, plan) VALUES ($1, 'cs_matrix_probe', 'checkout_session', 'pro')", [org]];
    case "public.stripe_events":
      return ["INSERT INTO stripe_events (org_id, event_id, type) VALUES ($1, 'evt_matrix_probe', 'checkout.session.completed')", [org]];
    default:
      throw new Error(`No probe row for ${table}: add one here.`);
  }
}

// Run fn in a transaction as `company` (or none), always rolled back.
async function as<T>(db: Client, company: string | null, fn: () => Promise<T>): Promise<T> {
  await db.query("BEGIN");
  try {
    if (company) await setTenant(db, company);
    return await fn();
  } finally {
    await db.query("ROLLBACK");
  }
}

const ROLES = [
  {
    role: "stockroom_app",
    db: () => app,
    canRead: (t: string) => APP_CAN_READ.includes(t),
    canInsert: (t: string) => APP_CAN_INSERT.includes(t),
    canUpdate: (t: string) => APP_CAN_UPDATE.includes(t),
    canDelete: (t: string) => APP_CAN_DELETE.includes(t),
  },
  { role: "stockroom_owner", db: () => owner, canRead: () => true, canInsert: () => true, canUpdate: () => true, canDelete: () => true },
];

describe.each(ROLES)("as $role", ({ db, canRead, canInsert, canUpdate, canDelete }) => {
  describe.each(TENANT_TABLES)("%s", (table) => {
    it("sees no rows with no company set", async () => {
      const read = as(db(), null, async () => Number((await db().query(`SELECT count(*) AS n FROM ${table}`)).rows[0].n));
      if (canRead(table)) expect(await read).toBe(0);
      else await expect(read).rejects.toThrow(/permission denied/);
    });

    it("as ALPHA, sees exactly ALPHA's rows, all of them", async () => {
      const read = as(db(), ALPHA, async () =>
        (await db().query(`SELECT count(*)::int AS n, (count(*) FILTER (WHERE org_id <> $1))::int AS other FROM ${table}`, [ALPHA])).rows[0],
      );
      if (canRead(table)) expect(await read).toEqual({ n: truth[ALPHA]![table], other: 0 });
      else await expect(read).rejects.toThrow(/permission denied/);
    });

    it("as ALPHA, can't insert a row for BRAVO", async () => {
      const [sql, params] = newRow(table, BRAVO);
      await expect(as(db(), ALPHA, () => db().query(sql, params))).rejects.toThrow(
        canInsert(table) ? /new row violates row-level security policy/ : /permission denied/,
      );
    });

    it("as ALPHA, can insert a row for ALPHA where the role may insert", async () => {
      const [sql, params] = newRow(table, ALPHA);
      const insert = as(db(), ALPHA, async () => (await db().query(sql, params)).rowCount);
      if (canInsert(table)) expect(await insert).toBe(1);
      else await expect(insert).rejects.toThrow(/permission denied/);
    });

    it("as ALPHA, updates and deletes none of BRAVO's rows", async () => {
      // Functions, not promises: one connection runs one transaction at a time.
      const update = () => as(db(), ALPHA, async () => (await db().query(`UPDATE ${table} SET org_id = org_id WHERE org_id = $1`, [BRAVO])).rowCount);
      const remove = () => as(db(), ALPHA, async () => (await db().query(`DELETE FROM ${table} WHERE org_id = $1`, [BRAVO])).rowCount);
      // Where the role may update or delete, row-level security still
      // hides BRAVO's rows, so nothing matches.
      if (canUpdate(table)) expect(await update()).toBe(0);
      else await expect(update()).rejects.toThrow(/permission denied/);
      if (canDelete(table)) expect(await remove()).toBe(0);
      else await expect(remove()).rejects.toThrow(/permission denied/);
    });

    it("as ALPHA, can't move one of its rows to BRAVO", async () => {
      const move = as(db(), ALPHA, () =>
        db().query(`UPDATE ${table} SET org_id = $2 WHERE ctid = (SELECT ctid FROM ${table} WHERE org_id = $1 LIMIT 1)`, [ALPHA, BRAVO]),
      );
      await expect(move).rejects.toThrow(canUpdate(table) ? /new row violates row-level security policy/ : /permission denied/);
    });
  });
});

describe("composite foreign keys: a row can't point at another company's row", () => {
  // Foreign keys are checked WITHOUT row-level security, so the policy can't
  // stop a link to another company's row: the keys must. Every key starts
  // with org_id (step 5), so (ALPHA, BRAVO's customer ID) matches no
  // customer at all. Each insert is a row FOR ALPHA, so the policy allows it.
  const cases = [
    {
      name: "an ALPHA order referencing a BRAVO customer",
      sql: "INSERT INTO orders (org_id, order_number, order_date, customer_id) VALUES ($1, 'MATRIX-FK-1', '2026-01-01', $2)",
      params: () => [ALPHA, ids[BRAVO]!.customer],
      constraint: "orders_org_id_customer_id_fkey",
    },
    {
      name: "an ALPHA order line referencing a BRAVO product",
      sql: "INSERT INTO order_items (org_id, order_id, product_id, quantity, unit_price) VALUES ($1, $2, $3, 1, 1)",
      params: () => [ALPHA, ids[ALPHA]!.freeOrder, ids[BRAVO]!.product],
      constraint: "order_items_org_id_product_id_fkey",
    },
    {
      name: "an ALPHA product in a BRAVO category",
      sql: "INSERT INTO products (org_id, category_id, name, list_price) VALUES ($1, $2, 'Matrix FK Product', 1)",
      params: () => [ALPHA, ids[BRAVO]!.category],
      constraint: "products_org_id_category_id_fkey",
    },
  ];

  it.each(cases)("refuses $name", async ({ sql, params, constraint }) => {
    // BRAVO's IDs really exist (identity values are unique across companies),
    // so only the company in the key stops the link.
    expect(ids[BRAVO]!.customer).not.toBe(ids[ALPHA]!.customer);
    await expect(as(owner, ALPHA, () => owner.query(sql, params()))).rejects.toThrow(
      new RegExp(`violates foreign key constraint "${constraint}"`),
    );
  });

  it("refuses it for stockroom_app too (the Worker's role)", async () => {
    const [first] = cases;
    await expect(as(app, ALPHA, () => app.query(first!.sql, first!.params()))).rejects.toThrow(/violates foreign key constraint/);
  });
});

describe("the narrow Stripe lookup (017): one ID shows one row, and nothing else", () => {
  // As the webhook: stockroom_app, no company set, holding one Stripe ID.
  const holding = (reference: string, sql: string, params: unknown[] = []) =>
    as(app, null, async () => {
      await setStripeReference(app, reference);
      return app.query(sql, params);
    });

  it("returns only the company that ID belongs to", async () => {
    expect(await companyOfStripeReference(app, `cs_${ALPHA}`)).toBe(ALPHA);
    expect(await companyOfStripeReference(app, `cs_${BRAVO}`)).toBe(BRAVO);
    expect(await companyOfStripeReference(app, "cs_never_created")).toBeNull();
  });

  it("can't list the other rows, even with no filter in the query", async () => {
    const { rows } = await holding(`cs_${ALPHA}`, "SELECT org_id FROM stripe_references");
    expect(rows).toEqual([{ org_id: ALPHA }]);
  });

  it("opens no other table and allows no write", async () => {
    expect((await holding(`cs_${ALPHA}`, "SELECT 1 FROM company_plans")).rowCount).toBe(0);
    expect((await holding(`cs_${ALPHA}`, "SELECT 1 FROM stripe_events")).rowCount).toBe(0);
    await expect(
      holding("cs_planted", "INSERT INTO stripe_references (org_id, reference, kind, plan) VALUES ($1, 'cs_planted', 'checkout_session', 'pro')", [ALPHA]),
    ).rejects.toThrow(/new row violates row-level security policy/);
  });

  it("leaves nothing behind on the connection", async () => {
    await companyOfStripeReference(app, `cs_${ALPHA}`);
    expect((await app.query("SELECT 1 FROM stripe_references")).rowCount).toBe(0);
  });
});

describe("one shared connection, two companies taking turns", () => {
  it("each transaction sees only its own company, and nothing is left between them", async () => {
    // Like Hyperdrive handing the same Neon connection to request after request.
    const count = async () => Number((await app.query("SELECT count(*) AS n FROM orders")).rows[0].n);
    for (let i = 0; i < 100; i++) {
      const org = i % 2 === 0 ? ALPHA : BRAVO;
      await app.query("BEGIN");
      await setTenant(app, org);
      const { rows } = await app.query<{ n: number; other: number }>(
        "SELECT count(*)::int AS n, (count(*) FILTER (WHERE org_id <> $1))::int AS other FROM orders",
        [org],
      );
      expect(rows[0]).toEqual({ n: truth[org]!["public.orders"], other: 0 });
      await app.query("COMMIT");
      expect(await count()).toBe(0);
    }
  });
});
