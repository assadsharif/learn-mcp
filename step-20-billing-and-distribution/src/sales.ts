// The sales questions the tools can answer. Every query here is FIXED SQL,
// written and reviewed by us, with the company passed as parameter $1. The
// model only ever picks a question by name: it never writes or changes SQL,
// so it can't read another company's rows or run something expensive.
//
// Number and date formats are chosen in SQL so the results are plain JSON:
//   money -> float8 (rupees, two decimals), counts -> int, dates -> 'YYYY-MM-DD'
// (the pg driver would otherwise turn numeric into strings and dates into
// JavaScript Dates shifted by the server's time zone).
import type { Client } from "pg";
import { z } from "zod";

export type Row = Record<string, string | number | null>;

// ---------------------------------------------------------------------------
// answer_business_question
// ---------------------------------------------------------------------------

export const QUESTIONS = [
  "monthly_revenue",
  "top_products",
  "best_customers",
  "revenue_by_category",
  "revenue_by_city",
  "average_order_value",
  "orders_per_month",
  "price_changes",
  "customers_without_recent_orders",
  "product_sales_count",
] as const;
export type Question = (typeof QUESTIONS)[number];

interface QuestionDef {
  // One line for the model: what the question answers.
  about: string;
  // $1 is always the company. $2 is `limit` where `usesLimit`, and `days`
  // where `usesDays`. Nothing else ever reaches the SQL.
  sql: string;
  usesLimit?: boolean;
  usesDays?: boolean;
}

const LINE_TOTAL = "oi.quantity * oi.unit_price";

export const QUESTION_DEFS: Record<Question, QuestionDef> = {
  monthly_revenue: {
    about: "Revenue and orders per month, oldest first.",
    sql: `SELECT to_char(date_trunc('month', o.order_date), 'YYYY-MM') AS month,
                 count(DISTINCT o.order_id)::int AS orders,
                 sum(${LINE_TOTAL})::float8 AS revenue
          FROM orders o JOIN order_items oi ON (oi.org_id, oi.order_id) = (o.org_id, o.order_id)
          WHERE o.org_id = $1
          GROUP BY 1 ORDER BY 1`,
  },
  top_products: {
    about: "Products by revenue, with units sold.",
    usesLimit: true,
    sql: `SELECT p.name AS product, c.name AS category,
                 sum(oi.quantity)::int AS units, sum(${LINE_TOTAL})::float8 AS revenue
          FROM order_items oi
          JOIN products p ON (p.org_id, p.product_id) = (oi.org_id, oi.product_id)
          JOIN categories c ON (c.org_id, c.category_id) = (p.org_id, p.category_id)
          WHERE oi.org_id = $1
          GROUP BY p.name, c.name ORDER BY revenue DESC, product LIMIT $2`,
  },
  best_customers: {
    about: "Customers by spend, with order count and city.",
    usesLimit: true,
    sql: `SELECT cu.name AS customer, cu.city,
                 count(DISTINCT o.order_id)::int AS orders, sum(${LINE_TOTAL})::float8 AS revenue
          FROM customers cu
          JOIN orders o ON (o.org_id, o.customer_id) = (cu.org_id, cu.customer_id)
          JOIN order_items oi ON (oi.org_id, oi.order_id) = (o.org_id, o.order_id)
          WHERE cu.org_id = $1
          GROUP BY cu.customer_id, cu.name, cu.city ORDER BY revenue DESC, customer LIMIT $2`,
  },
  revenue_by_category: {
    about: "Revenue and units per category.",
    sql: `SELECT c.name AS category, sum(oi.quantity)::int AS units, sum(${LINE_TOTAL})::float8 AS revenue
          FROM order_items oi
          JOIN products p ON (p.org_id, p.product_id) = (oi.org_id, oi.product_id)
          JOIN categories c ON (c.org_id, c.category_id) = (p.org_id, p.category_id)
          WHERE oi.org_id = $1
          GROUP BY c.name ORDER BY revenue DESC, category`,
  },
  revenue_by_city: {
    about: "Revenue by each customer's current city.",
    sql: `SELECT cu.city, count(DISTINCT cu.customer_id)::int AS customers, sum(${LINE_TOTAL})::float8 AS revenue
          FROM customers cu
          JOIN orders o ON (o.org_id, o.customer_id) = (cu.org_id, cu.customer_id)
          JOIN order_items oi ON (oi.org_id, oi.order_id) = (o.org_id, o.order_id)
          WHERE cu.org_id = $1
          GROUP BY cu.city ORDER BY revenue DESC, cu.city`,
  },
  average_order_value: {
    about: "Total orders, revenue and average order value.",
    sql: `SELECT count(*)::int AS orders,
                 coalesce(sum(t.total), 0)::float8 AS revenue,
                 coalesce(round(avg(t.total), 2), 0)::float8 AS average_order_value
          FROM (SELECT o.order_id, sum(${LINE_TOTAL}) AS total
                FROM orders o JOIN order_items oi ON (oi.org_id, oi.order_id) = (o.org_id, o.order_id)
                WHERE o.org_id = $1 GROUP BY o.order_id) AS t`,
  },
  orders_per_month: {
    about: "Orders and distinct customers per month, oldest first.",
    sql: `SELECT to_char(date_trunc('month', o.order_date), 'YYYY-MM') AS month,
                 count(*)::int AS orders, count(DISTINCT o.customer_id)::int AS customers
          FROM orders o WHERE o.org_id = $1
          GROUP BY 1 ORDER BY 1`,
  },
  price_changes: {
    about: "Products sold at several prices: lowest, highest, today's list price.",
    sql: `SELECT p.name AS product, p.list_price::float8 AS list_price,
                 min(oi.unit_price)::float8 AS lowest_paid, max(oi.unit_price)::float8 AS highest_paid,
                 count(DISTINCT oi.unit_price)::int AS prices
          FROM products p JOIN order_items oi ON (oi.org_id, oi.product_id) = (p.org_id, p.product_id)
          WHERE p.org_id = $1
          GROUP BY p.product_id, p.name, p.list_price
          HAVING count(DISTINCT oi.unit_price) > 1 ORDER BY product`,
  },
  customers_without_recent_orders: {
    about: "Customers with no order in `days` days (default 90), with last order date.",
    usesDays: true,
    sql: `SELECT cu.name AS customer, cu.city, to_char(max(o.order_date), 'YYYY-MM-DD') AS last_order,
                 (current_date - max(o.order_date))::int AS days_ago
          FROM customers cu
          JOIN orders o ON (o.org_id, o.customer_id) = (cu.org_id, cu.customer_id)
          WHERE cu.org_id = $1
          GROUP BY cu.customer_id, cu.name, cu.city
          HAVING max(o.order_date) < current_date - $2::int
          ORDER BY last_order, customer`,
  },
  product_sales_count: {
    about: "Every product's order lines and units sold, never-sold ones included.",
    sql: `SELECT p.name AS product, c.name AS category,
                 count(oi.order_id)::int AS order_lines, coalesce(sum(oi.quantity), 0)::int AS units
          FROM products p
          JOIN categories c ON (c.org_id, c.category_id) = (p.org_id, p.category_id)
          LEFT JOIN order_items oi ON (oi.org_id, oi.product_id) = (p.org_id, p.product_id)
          WHERE p.org_id = $1
          GROUP BY p.product_id, p.name, c.name ORDER BY order_lines DESC, product`,
  },
};

export async function answerQuestion(
  db: Client,
  orgId: string,
  question: Question,
  options: { limit: number; days: number },
): Promise<Row[]> {
  const def = QUESTION_DEFS[question];
  const params: (string | number)[] = [orgId];
  if (def.usesLimit) params.push(options.limit);
  if (def.usesDays) params.push(options.days);
  const { rows } = await db.query<Row>(def.sql, params);
  return rows;
}

// ---------------------------------------------------------------------------
// compare_designs: the same question asked of the flat sheet and the
// normalized tables, so the model can show what normalization fixed.
// ---------------------------------------------------------------------------

export const COMPARISONS = ["customer_cities", "product_categories", "total_revenue"] as const;
export type Comparison = (typeof COMPARISONS)[number];

export interface ComparisonResult {
  flat: Row[];
  normalized: Row[];
  differences: string[];
}

export const COMPARISON_ABOUT: Record<Comparison, string> = {
  customer_cities: "Which city each customer is in.",
  product_categories: "Which category each product is in.",
  total_revenue: "Total revenue (Pakistani rupees) across all orders.",
};

export async function compareDesigns(db: Client, orgId: string, comparison: Comparison): Promise<ComparisonResult> {
  if (comparison === "customer_cities") {
    const flat = (
      await db.query<Row>(
        `SELECT customer_name AS customer, string_agg(DISTINCT customer_city, ', ' ORDER BY customer_city) AS cities,
                count(DISTINCT customer_city)::int AS city_count
         FROM staging.flat_sales WHERE org_id = $1 GROUP BY customer_name ORDER BY customer_name`,
        [orgId],
      )
    ).rows;
    const normalized = (
      await db.query<Row>(`SELECT name AS customer, city FROM customers WHERE org_id = $1 ORDER BY name`, [orgId])
    ).rows;
    const differences = flat
      .filter((r) => Number(r.city_count) > 1)
      .map((r) => {
        const now = normalized.find((n) => n.customer === r.customer)?.city ?? "unknown";
        return `${r.customer}: the sheet gives ${r.city_count} cities (${r.cities}) because the city is copied onto every order line and the copies disagree; the customers table stores it once (${now}).`;
      });
    return { flat, normalized, differences };
  }

  if (comparison === "product_categories") {
    // Only single-product rows: a cell like 'Oils, Pulses' isn't a category.
    const flat = (
      await db.query<Row>(
        `SELECT product_name AS product, string_agg(DISTINCT category, ', ' ORDER BY category) AS categories,
                count(DISTINCT category)::int AS category_count
         FROM staging.flat_sales WHERE org_id = $1 AND product_name NOT LIKE '%,%'
         GROUP BY product_name ORDER BY product_name`,
        [orgId],
      )
    ).rows;
    const normalized = (
      await db.query<Row>(
        `SELECT p.name AS product, c.name AS category
         FROM products p JOIN categories c ON (c.org_id, c.category_id) = (p.org_id, p.category_id)
         WHERE p.org_id = $1 ORDER BY p.name`,
        [orgId],
      )
    ).rows;
    const differences = flat
      .filter((r) => Number(r.category_count) > 1)
      .map((r) => {
        const now = normalized.find((n) => n.product === r.product)?.category ?? "unknown";
        return `${r.product}: the sheet spells its category ${r.category_count} ways (${r.categories}); the products table links it to one category (${now}).`;
      });
    return { flat, normalized, differences };
  }

  // total_revenue. A sheet cell such as '1850.00, 340.00' can't be multiplied,
  // so a plain SUM over the sheet must skip those rows (or crash).
  const flat = (
    await db.query<Row>(
      `SELECT coalesce(sum(unit_price::numeric * quantity::int) FILTER (WHERE product_name NOT LIKE '%,%'), 0)::float8 AS revenue_of_summable_rows,
              (count(*) FILTER (WHERE product_name LIKE '%,%'))::int AS rows_with_several_products
       FROM staging.flat_sales WHERE org_id = $1`,
      [orgId],
    )
  ).rows;
  const normalized = (
    await db.query<Row>(
      `SELECT coalesce(sum(quantity * unit_price), 0)::float8 AS revenue, count(*)::int AS order_lines
       FROM order_items WHERE org_id = $1`,
      [orgId],
    )
  ).rows;
  const sheet = flat[0]!;
  const clean = normalized[0]!;
  const differences: string[] = [];
  if (Number(sheet.rows_with_several_products) > 0) {
    differences.push(
      `${sheet.rows_with_several_products} sheet rows hold several products in one cell, so they can't be summed without splitting them first. The summable rows give Rs ${sheet.revenue_of_summable_rows}; the normalized tables give Rs ${clean.revenue}, a difference of Rs ${Number(clean.revenue) - Number(sheet.revenue_of_summable_rows)}.`,
    );
  }
  return { flat, normalized, differences };
}

// ---------------------------------------------------------------------------
// describe_schema: the business tables' columns, keys and links, read from
// Postgres's own catalog so it can never drift from the real schema.
// ---------------------------------------------------------------------------

export const SCHEMA_TABLES = ["customers", "categories", "products", "orders", "order_items"] as const;

const TABLE_ABOUT: Record<(typeof SCHEMA_TABLES)[number], string> = {
  customers: "One row per customer of the company: name, email and the city they are in now.",
  categories: "The product categories the company sells in.",
  products: "The catalog: each product's category and today's list price.",
  orders: "One row per order: its number, date and the customer who placed it.",
  order_items: "The lines of each order: product, quantity and the unit price actually paid (kept on purpose, so old orders don't change when list prices do).",
};

export interface TableShape {
  table: string;
  about: string;
  columns: { name: string; type: string; nullable: boolean }[];
  primaryKey: string[];
  unique: string[][];
  foreignKeys: { columns: string[]; references: string; referencedColumns: string[] }[];
}

export async function describeSchema(db: Client): Promise<TableShape[]> {
  const tables = [...SCHEMA_TABLES];
  const columns = await db.query<{ tbl: string; name: string; type: string; nullable: boolean }>(
    `SELECT table_name::text AS tbl, column_name::text AS name, data_type::text AS type, is_nullable = 'YES' AS nullable
     FROM information_schema.columns
     WHERE table_schema = 'public' AND table_name = ANY($1)
     ORDER BY table_name, ordinal_position`,
    [tables],
  );
  const constraints = await db.query<{ tbl: string; kind: string; columns: string[]; ref_table: string | null; ref_columns: string[] | null }>(
    `SELECT rel.relname::text AS tbl, con.contype::text AS kind,
            array(SELECT a.attname FROM unnest(con.conkey) WITH ORDINALITY k(n, i)
                  JOIN pg_attribute a ON (a.attrelid, a.attnum) = (con.conrelid, k.n) ORDER BY k.i)::text[] AS columns,
            ref.relname::text AS ref_table,
            CASE WHEN con.contype = 'f' THEN
              array(SELECT a.attname FROM unnest(con.confkey) WITH ORDINALITY k(n, i)
                    JOIN pg_attribute a ON (a.attrelid, a.attnum) = (con.confrelid, k.n) ORDER BY k.i)::text[]
            END AS ref_columns
     FROM pg_constraint con
     JOIN pg_class rel ON rel.oid = con.conrelid
     JOIN pg_namespace ns ON ns.oid = rel.relnamespace
     LEFT JOIN pg_class ref ON ref.oid = con.confrelid
     WHERE ns.nspname = 'public' AND rel.relname = ANY($1) AND con.contype IN ('p', 'u', 'f')
     ORDER BY rel.relname, con.contype, con.conname`,
    [tables],
  );
  return tables.map((table) => {
    const mine = constraints.rows.filter((c) => c.tbl === table);
    return {
      table,
      about: TABLE_ABOUT[table],
      columns: columns.rows.filter((c) => c.tbl === table).map(({ name, type, nullable }) => ({ name, type, nullable })),
      primaryKey: mine.find((c) => c.kind === "p")?.columns ?? [],
      unique: mine.filter((c) => c.kind === "u").map((c) => c.columns),
      foreignKeys: mine
        .filter((c) => c.kind === "f")
        .map((c) => ({ columns: c.columns, references: c.ref_table ?? "", referencedColumns: c.ref_columns ?? [] })),
    };
  });
}

// ---------------------------------------------------------------------------
// list_orders: one page of orders, newest first, with optional filters.
// ---------------------------------------------------------------------------
//
// Paging uses a KEYSET cursor, not OFFSET: the cursor holds the date and ID
// of the last order on the page, and the next page starts strictly after it
// in the same order (order_date DESC, order_id DESC). Each page is one quick
// indexed query, however deep you page, and an order added while you page
// can't make a row repeat or shift by one, as it would with OFFSET.
//
// What a keyset cursor does NOT promise (each page is read on its own, not
// from one snapshot): orders may be entered with any past date, so an order
// added mid-way with a date older than the cursor appears on a LATER page,
// and one dated newer than the cursor is skipped by this pass (it shows on a
// fresh first page). Fine for browsing; a report that must be exact over
// one moment would need a snapshot (for example an "as of" time saved in the
// cursor), which this step doesn't add.

export const MAX_PAGE = 50;

export interface OrderFilters {
  from?: string; // 'YYYY-MM-DD', inclusive
  to?: string; // 'YYYY-MM-DD', inclusive
  customer?: string; // part of the customer's name or email
  product?: string; // part of a product name on the order
}

export interface Cursor {
  d: string; // order_date of the last order on the page
  id: number; // its order_id, which breaks ties between orders on one day
}

export interface OrderPage {
  orders: Row[];
  nextCursor?: Cursor;
}

// The text a person typed becomes part of a LIKE pattern, so % and _ in it
// must match themselves, not "anything".
function likeContains(text: string): string {
  return `%${text.replace(/[\%_]/g, (c) => `\${c}`)}%`;
}

export async function listOrders(
  db: Client,
  orgId: string,
  filters: OrderFilters,
  limit: number,
  cursor?: Cursor,
): Promise<OrderPage> {
  const { rows } = await db.query<Row & { order_id: number }>(
    `SELECT o.order_id, o.order_number, to_char(o.order_date, 'YYYY-MM-DD') AS order_date,
            cu.name AS customer, cu.city,
            count(oi.product_id)::int AS lines, coalesce(sum(oi.quantity), 0)::int AS units,
            coalesce(sum(${LINE_TOTAL}), 0)::float8 AS total
     FROM orders o
     JOIN customers cu ON (cu.org_id, cu.customer_id) = (o.org_id, o.customer_id)
     LEFT JOIN order_items oi ON (oi.org_id, oi.order_id) = (o.org_id, o.order_id)
     WHERE o.org_id = $1
       AND ($2::date IS NULL OR o.order_date >= $2::date)
       AND ($3::date IS NULL OR o.order_date <= $3::date)
       AND ($4::text IS NULL OR cu.name ILIKE $4 OR cu.email ILIKE $4)
       AND ($5::text IS NULL OR EXISTS (
             SELECT 1 FROM order_items x
             JOIN products p ON (p.org_id, p.product_id) = (x.org_id, x.product_id)
             WHERE (x.org_id, x.order_id) = (o.org_id, o.order_id) AND p.name ILIKE $5))
       AND ($6::date IS NULL OR (o.order_date, o.order_id) < ($6::date, $7::int))
     GROUP BY o.order_id, o.order_number, o.order_date, cu.name, cu.city
     ORDER BY o.order_date DESC, o.order_id DESC
     LIMIT $8`,
    [
      orgId,
      filters.from ?? null,
      filters.to ?? null,
      filters.customer ? likeContains(filters.customer) : null,
      filters.product ? likeContains(filters.product) : null,
      cursor?.d ?? null,
      cursor?.id ?? null,
      // One extra row tells us whether another page exists, without a count.
      limit + 1,
    ],
  );
  const page = rows.slice(0, limit);
  const last = page[page.length - 1];
  // order_id is only for the cursor; the model sees the order number.
  const orders = page.map(({ order_id: _id, ...rest }) => rest);
  return rows.length > limit && last ? { orders, nextCursor: { d: String(last.order_date), id: last.order_id } } : { orders };
}

// ---------------------------------------------------------------------------
// get_sales_summary: totals grouped by month, product or customer.
// ---------------------------------------------------------------------------
//
// The same joins and sums as answer_business_question's monthly_revenue,
// top_products and best_customers (same LINE_TOTAL, same company keys, same
// ordering), plus an optional date range. With no range the groups are
// exactly what those questions return; test/sales.test.ts checks that.

export const SUMMARY_BY = ["month", "product", "customer"] as const;
export type SummaryBy = (typeof SUMMARY_BY)[number];

export interface SalesSummary {
  groups: Row[];
  totalGroups: number;
  totals: { orders: number; revenue: number };
}

const DATE_RANGE = `($2::date IS NULL OR o.order_date >= $2::date) AND ($3::date IS NULL OR o.order_date <= $3::date)`;

const SUMMARY_SQL: Record<SummaryBy, string> = {
  // Oldest first, like monthly_revenue.
  month: `SELECT to_char(date_trunc('month', o.order_date), 'YYYY-MM') AS month,
                 count(DISTINCT o.order_id)::int AS orders,
                 sum(${LINE_TOTAL})::float8 AS revenue
          FROM orders o JOIN order_items oi ON (oi.org_id, oi.order_id) = (o.org_id, o.order_id)
          WHERE o.org_id = $1 AND ${DATE_RANGE}
          GROUP BY 1 ORDER BY 1`,
  // By revenue, like top_products.
  product: `SELECT p.name AS product, c.name AS category,
                   sum(oi.quantity)::int AS units, sum(${LINE_TOTAL})::float8 AS revenue
            FROM order_items oi
            JOIN orders o ON (o.org_id, o.order_id) = (oi.org_id, oi.order_id)
            JOIN products p ON (p.org_id, p.product_id) = (oi.org_id, oi.product_id)
            JOIN categories c ON (c.org_id, c.category_id) = (p.org_id, p.category_id)
            WHERE oi.org_id = $1 AND ${DATE_RANGE}
            GROUP BY p.name, c.name ORDER BY revenue DESC, product`,
  // By revenue, like best_customers.
  customer: `SELECT cu.name AS customer, cu.city,
                    count(DISTINCT o.order_id)::int AS orders, sum(${LINE_TOTAL})::float8 AS revenue
             FROM customers cu
             JOIN orders o ON (o.org_id, o.customer_id) = (cu.org_id, cu.customer_id)
             JOIN order_items oi ON (oi.org_id, oi.order_id) = (o.org_id, o.order_id)
             WHERE cu.org_id = $1 AND ${DATE_RANGE}
             GROUP BY cu.customer_id, cu.name, cu.city ORDER BY revenue DESC, customer`,
};

export async function salesSummary(
  db: Client,
  orgId: string,
  by: SummaryBy,
  range: { from?: string; to?: string },
  limit: number,
): Promise<SalesSummary> {
  const params = [orgId, range.from ?? null, range.to ?? null];
  // All groups are computed (at most a few hundred for a small company) so
  // totalGroups is exact; only `limit` of them go back to the model.
  const { rows } = await db.query<Row>(SUMMARY_SQL[by], params);
  const totals = (
    await db.query<{ orders: number; revenue: number }>(
      `SELECT count(DISTINCT o.order_id)::int AS orders, coalesce(sum(${LINE_TOTAL}), 0)::float8 AS revenue
       FROM orders o JOIN order_items oi ON (oi.org_id, oi.order_id) = (o.org_id, o.order_id)
       WHERE o.org_id = $1 AND ${DATE_RANGE}`,
      params,
    )
  ).rows[0]!;
  return { groups: rows.slice(0, limit), totalGroups: rows.length, totals };
}

// Revenue by the city each customer is in now, for the dashboard (step 20).
// answer_business_question's revenue_by_city is all time; this one takes a
// date range. The same joins and company keys as SUMMARY_SQL.
export async function salesByCity(
  db: Client,
  orgId: string,
  range: { from?: string; to?: string },
  limit: number,
): Promise<{ groups: Row[]; totalGroups: number }> {
  const { rows } = await db.query<Row>(
    `SELECT cu.city, count(DISTINCT cu.customer_id)::int AS customers, sum(${LINE_TOTAL})::float8 AS revenue
     FROM customers cu
     JOIN orders o ON (o.org_id, o.customer_id) = (cu.org_id, cu.customer_id)
     JOIN order_items oi ON (oi.org_id, oi.order_id) = (o.org_id, o.order_id)
     WHERE cu.org_id = $1 AND ${DATE_RANGE}
     GROUP BY cu.city ORDER BY revenue DESC, cu.city`,
    [orgId, range.from ?? null, range.to ?? null],
  );
  return { groups: rows.slice(0, limit), totalGroups: rows.length };
}

// The cursor the model gets back is opaque text (base64url of the JSON), so
// it is copied, never edited. Decoding checks its shape strictly: a damaged
// or invented cursor is refused with a clear error. Even a forged one can
// only move the starting point within the caller's own company: the query
// still filters on org_id, and row-level security still applies. On top of
// that, list_orders signs every cursor for the company and person it was
// given to (src/cursor.ts), so an edited or borrowed one never gets here.
const CursorSchema = z.object({ d: z.iso.date(), id: z.number().int().positive() }).strict();

export function encodeCursor(c: Cursor): string {
  return btoa(JSON.stringify(c)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function decodeCursor(text: string): Cursor | null {
  try {
    const json = atob(text.replace(/-/g, "+").replace(/_/g, "/"));
    const parsed = CursorSchema.safeParse(JSON.parse(json));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}
