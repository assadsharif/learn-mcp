import { createMcpHandler } from "agents/mcp/server";
import { McpServer } from "@modelcontextprotocol/server";
import { env } from "cloudflare:workers";
import { z } from "zod";
import { getAuth } from "./auth";
import { protectMcp } from "./identity";
import { type HandlerContext, tenantOf } from "./tenant-context";
import { MemberSchema, listMembers } from "./members";
import { RoutingError, forTenant } from "./db";
import { errorCode, logDbFailure, logEvent } from "./log";
import { createOrder } from "./orders";
import { consentPage, noCompanyPage, signInPage } from "./pages";
import {
  COMPARISON_ABOUT,
  COMPARISONS,
  QUESTION_DEFS,
  MAX_PAGE,
  QUESTIONS,
  SUMMARY_BY,
  type Row,
  answerQuestion,
  compareDesigns,
  decodeCursor,
  describeSchema,
  encodeCursor,
  listOrders,
  salesSummary,
} from "./sales";

// Step 5 replaces the step 2-4 notes (Workers KV) with sales data in Neon
// Postgres, behind three read-only tools. The step 4 member tool stays.
// Step 6 adds list_orders (filters and cursor pagination) and
// get_sales_summary (totals by month, product or customer), and the first
// tool that writes: create_order.

// The text the model reads when a call is rejected: what was wrong AND what
// to do next, instead of an exception that reaches the client as an opaque
// protocol failure.
function toolError(text: string) {
  return { isError: true, content: [{ type: "text" as const, text }] };
}

// Annotations are hints the host (Claude, ChatGPT) reads to decide when to
// ask the user first. Nothing here changes data or reaches outside our own
// databases.
// When Neon can't be reached or a query fails: log the company, tool and
// error CODE for us (src/log.ts: never rows, SQL or connection details), and
// tell the model something it can act on. The model never sees the error
// itself, so no row from any company can reach it through an error.
function dbError(tool: string, ctx: HandlerContext, err: unknown) {
  logDbFailure(tool, tenantOf(ctx).orgId, err);
  // The tenant router refused (src/db.ts): retrying won't help, so say so.
  if (err instanceof RoutingError) {
    return toolError("This company's database isn't connected to this server. Nothing was changed. Tell the user to contact Stockroom support.");
  }
  return toolError("The sales database didn't answer. Nothing was changed. Wait a moment and try the same call again.");
}

// One result row as a short line of text, for the model's text summary.
function rowAsText(row: Row): string {
  return "- " + Object.entries(row).map(([k, v]) => `${k}: ${v}`).join(", ");
}

const RowSchema = z.record(z.string(), z.union([z.string(), z.number(), z.null()]));

const TableShapeSchema = z.object({
  table: z.string(),
  about: z.string(),
  columns: z.array(z.object({ name: z.string(), type: z.string(), nullable: z.boolean() })),
  primaryKey: z.array(z.string()),
  unique: z.array(z.array(z.string())),
  foreignKeys: z.array(z.object({ columns: z.array(z.string()), references: z.string(), referencedColumns: z.array(z.string()) })),
});

const READ_ONLY = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };

// The factory. The handler calls it once for EVERY request, so each request
// gets its own fresh McpServer and nothing is kept in memory between them.
function createServer(): McpServer {
  const server = new McpServer({ name: "learn-mcp-step-07", version: "1.0.0" });

  server.registerTool(
    "list_company_members",
    {
      title: "List company members",
      description:
        "List the people in the user's company with their name, email, role (admin or member) and when they joined. Only company admins may use this; for anyone else it returns an error saying so. Use it when an admin asks who is in their company or who has which role.",
      inputSchema: z.object({
        limit: z.number().int().min(1).max(100).default(50).describe("How many members to return, 1 to 100. Defaults to 50."),
        offset: z
          .number()
          .int()
          .min(0)
          .max(10_000)
          .default(0)
          .describe("Leave out for the first page. For the next page, pass the nextOffset from the previous result."),
      }),
      outputSchema: z.object({ members: z.array(MemberSchema), nextOffset: z.number().int().optional() }),
      annotations: READ_ONLY,
    },
    async ({ limit, offset }, ctx) => {
      const { orgId, role } = tenantOf(ctx);
      // The role was looked up in the database for THIS request, so a demoted
      // admin is refused on their next call.
      if (role !== "admin") {
        return toolError(
          "Forbidden (403): only company admins can list members, and you are a member. Tell the user to ask one of their company's admins.",
        );
      }
      let page;
      try {
        page = await listMembers(env.AUTH_DB, orgId, limit, offset);
      } catch (err) {
        logEvent({ event: "tool_failed", tool: "list_company_members", orgId, outcome: "d1_error", code: errorCode(err) });
        return toolError("The member list couldn't be read. Nothing was changed. Wait a moment and try again.");
      }
      const { members, hasMore } = page;
      const nextOffset = hasMore ? offset + members.length : undefined;
      const lines = members.map((m) => `- ${m.name} <${m.email}>, ${m.role}, joined ${m.joinedAt.slice(0, 10)}`);
      const text =
        `${members.length} member(s):\n${lines.join("\n")}` +
        (nextOffset !== undefined ? `\nMore members exist: call list_company_members again with offset ${nextOffset}.` : "");
      return {
        content: [{ type: "text", text }],
        structuredContent: nextOffset !== undefined ? { members, nextOffset } : { members },
      };
    },
  );

  // --- Sales tools (Neon) ---------------------------------------------------
  // All three are read-only and run only the fixed SQL in src/sales.ts, each
  // inside forTenant (src/db.ts): one transaction, with app.tenant_id set to
  // the company from the verified token, never from the tool's input. So no
  // argument can reach another company's rows, and row-level security hides
  // them even if a query forgot its filter.

  server.registerTool(
    "describe_schema",
    {
      title: "Describe the sales database",
      description:
        "Describe the company's sales database: the five tables (customers, categories, products, orders, order_items), what each holds, its columns, primary key, unique keys and foreign-key links. Use it when the user asks how the data is organised or why the design looks the way it does. It returns structure only, no data rows; use answer_business_question for numbers.",
      inputSchema: z.object({}),
      outputSchema: z.object({ tables: z.array(TableShapeSchema) }),
      annotations: READ_ONLY,
    },
    async (_args, ctx) => {
      let tables;
      try {
        // Reads the catalog only (no company rows), but still goes through
        // forTenant, so there is no second way to reach the database.
        tables = await forTenant(ctx, (db) => describeSchema(db));
      } catch (err) {
        return dbError("describe_schema", ctx, err);
      }
      const text = tables
        .map((t) => {
          const links = t.foreignKeys.map((f) => `${f.columns.join(", ")} -> ${f.references}`).join("; ");
          return `${t.table} (key: ${t.primaryKey.join(", ")}): ${t.about}${links ? ` Links: ${links}.` : ""}`;
        })
        .join("\n");
      return { content: [{ type: "text", text }], structuredContent: { tables } };
    },
  );

  server.registerTool(
    "answer_business_question",
    {
      title: "Answer a sales question",
      description:
        "Answer one of ten fixed questions about the user's company's sales, from its own data only. Pick the question that matches what the user asked:\n" +
        QUESTIONS.map((q) => `- ${q}: ${QUESTION_DEFS[q].about}`).join("\n") +
        "\nAmounts are Pakistani rupees. If none of these fits, say so instead of guessing.",
      inputSchema: z.object({
        question: z
          .enum(QUESTIONS, { error: `must be one of: ${QUESTIONS.join(", ")}` })
          .describe("Which question to answer."),
        limit: z
          .number()
          .int()
          .min(1)
          .max(50)
          .default(10)
          .describe("For top_products and best_customers: how many to return, 1 to 50. Defaults to 10. Ignored otherwise."),
        days: z
          .number()
          .int()
          .min(1)
          .max(3650)
          .default(90)
          .describe("For customers_without_recent_orders: how many days without an order counts as 'not recent'. Defaults to 90."),
      }),
      outputSchema: z.object({ question: z.enum(QUESTIONS), rows: z.array(RowSchema) }),
      annotations: READ_ONLY,
    },
    async ({ question, limit, days }, ctx) => {
      let rows;
      try {
        rows = await forTenant(ctx, (db, orgId) => answerQuestion(db, orgId, question, { limit, days }));
      } catch (err) {
        return dbError("answer_business_question", ctx, err);
      }
      const text =
        rows.length === 0
          ? `${question}: no matching data for this company.`
          : `${question} (${rows.length} row${rows.length === 1 ? "" : "s"}):\n${rows.map(rowAsText).join("\n")}`;
      return { content: [{ type: "text", text }], structuredContent: { question, rows } };
    },
  );

  server.registerTool(
    "compare_designs",
    {
      title: "Compare the flat sheet with the normalized tables",
      description:
        "Ask the same question of the company's original flat spreadsheet (staging.flat_sales) and of the normalized tables, and list where they disagree and why. Use it when the user asks why the old spreadsheet gave different answers or what normalization fixed. Comparisons:\n" +
        COMPARISONS.map((c) => `- ${c}: ${COMPARISON_ABOUT[c]}`).join("\n"),
      inputSchema: z.object({
        comparison: z
          .enum(COMPARISONS, { error: `must be one of: ${COMPARISONS.join(", ")}` })
          .describe("Which question to ask of both designs."),
      }),
      outputSchema: z.object({
        comparison: z.enum(COMPARISONS),
        flat: z.array(RowSchema),
        normalized: z.array(RowSchema),
        differences: z.array(z.string()),
      }),
      annotations: READ_ONLY,
    },
    async ({ comparison }, ctx) => {
      let result;
      try {
        result = await forTenant(ctx, (db, orgId) => compareDesigns(db, orgId, comparison));
      } catch (err) {
        return dbError("compare_designs", ctx, err);
      }
      const text =
        result.differences.length > 0
          ? `${comparison}: the designs disagree in ${result.differences.length} place(s).\n${result.differences.map((d) => `- ${d}`).join("\n")}`
          : `${comparison}: the flat sheet and the normalized tables agree for this company.`;
      return { content: [{ type: "text", text }], structuredContent: { comparison, ...result } };
    },
  );

  // --- Orders and summaries (step 6) ----------------------------------------

  // A calendar date the model can type. z.iso.date() also rejects dates that
  // don't exist, such as 2026-02-30.
  const DateInput = (what: string) =>
    z.iso.date({ error: "must be a date written YYYY-MM-DD, for example 2026-03-31" }).optional().describe(what);

  // "from" after "to" can't match anything: say so instead of returning an
  // empty answer the model might report as "no sales".
  const badRange = (from?: string, to?: string) =>
    from && to && from > to ? toolError(`"from" (${from}) is after "to" (${to}). Swap them, or leave one out.`) : null;

  const OrderSchema = z.object({
    order_number: z.string(),
    order_date: z.string(),
    customer: z.string(),
    city: z.string(),
    lines: z.number().int(),
    units: z.number().int(),
    total: z.number(),
  });

  server.registerTool(
    "list_orders",
    {
      title: "List orders",
      description:
        "List the company's orders, newest first, one page at a time: order number, date, customer and city, number of lines, units and total (Pakistani rupees). Filter by a date range, by customer (part of the name or email) and by product (orders that include a product whose name contains this text). Use it to look up or browse individual orders; for totals over many orders use get_sales_summary instead. If the result has nextCursor, more orders match: call again with the same filters and cursor set to nextCursor. Pages are read one at a time, so an order entered meanwhile with an older date can appear on a later page.",
      inputSchema: z.object({
        from: DateInput("Only orders on or after this date (YYYY-MM-DD). Leave out for no lower limit."),
        to: DateInput("Only orders on or before this date (YYYY-MM-DD). Leave out for no upper limit."),
        customer: z
          .string()
          .trim()
          .min(1)
          .max(100)
          .optional()
          .describe("Only orders from customers whose name or email contains this text (any case), e.g. 'Ayesha'."),
        product: z
          .string()
          .trim()
          .min(1)
          .max(100)
          .optional()
          .describe("Only orders that include a product whose name contains this text (any case), e.g. 'oil'."),
        limit: z.number().int().min(1).max(MAX_PAGE).default(20).describe(`Orders per page, 1 to ${MAX_PAGE}. Defaults to 20.`),
        cursor: z
          .string()
          .max(200)
          .optional()
          .describe("Leave out for the first page. For the next page, pass nextCursor from the previous result, unchanged, with the same filters."),
      }),
      outputSchema: z.object({ orders: z.array(OrderSchema), nextCursor: z.string().optional() }),
      annotations: READ_ONLY,
    },
    async ({ from, to, customer, product, limit, cursor }, ctx) => {
      const rangeError = badRange(from, to);
      if (rangeError) return rangeError;
      const position = cursor === undefined ? undefined : decodeCursor(cursor);
      if (position === null) {
        return toolError("That cursor isn't one list_orders gave out. Call list_orders again without a cursor to start from the first page.");
      }
      let page;
      try {
        page = await forTenant(ctx, (db, orgId) => listOrders(db, orgId, { from, to, customer, product }, limit, position));
      } catch (err) {
        return dbError("list_orders", ctx, err);
      }
      const orders = page.orders as z.infer<typeof OrderSchema>[];
      const nextCursor = page.nextCursor ? encodeCursor(page.nextCursor) : undefined;
      const lines = orders.map(
        (o) => `- ${o.order_number}, ${o.order_date}, ${o.customer} (${o.city}): ${o.lines} line(s), ${o.units} unit(s), Rs ${o.total}`,
      );
      const text =
        (orders.length === 0 ? "No orders match these filters." : `${orders.length} order(s), newest first:\n${lines.join("\n")}`) +
        (nextCursor ? `\nMore orders match: call list_orders again with the same filters and cursor "${nextCursor}".` : "");
      return { content: [{ type: "text", text }], structuredContent: nextCursor ? { orders, nextCursor } : { orders } };
    },
  );

  server.registerTool(
    "get_sales_summary",
    {
      title: "Summarize sales",
      description:
        "Total the company's sales, grouped by month (oldest first), by product or by customer (both highest revenue first), optionally within a date range. Returns each group's revenue (Pakistani rupees) with orders or units, how many groups there are in all, and the overall order count and revenue for the range. Use it for questions like 'sales by month this year' or 'top customers since March'; use list_orders to see individual orders.",
      inputSchema: z.object({
        by: z.enum(SUMMARY_BY, { error: `must be one of: ${SUMMARY_BY.join(", ")}` }).describe("How to group the totals."),
        from: DateInput("Only sales on or after this date (YYYY-MM-DD). Leave out for no lower limit."),
        to: DateInput("Only sales on or before this date (YYYY-MM-DD). Leave out for no upper limit."),
        limit: z
          .number()
          .int()
          .min(1)
          .max(50)
          .default(12)
          .describe("How many groups to return, 1 to 50 (the first ones in the order above). Defaults to 12."),
      }),
      outputSchema: z.object({
        by: z.enum(SUMMARY_BY),
        groups: z.array(RowSchema),
        totalGroups: z.number().int(),
        totals: z.object({ orders: z.number().int(), revenue: z.number() }),
      }),
      annotations: READ_ONLY,
    },
    async ({ by, from, to, limit }, ctx) => {
      const rangeError = badRange(from, to);
      if (rangeError) return rangeError;
      let summary;
      try {
        summary = await forTenant(ctx, (db, orgId) => salesSummary(db, orgId, by, { from, to }, limit));
      } catch (err) {
        return dbError("get_sales_summary", ctx, err);
      }
      const range = from || to ? ` from ${from ?? "the start"} to ${to ?? "today"}` : "";
      const text =
        summary.totalGroups === 0
          ? `No sales${range}.`
          : `Sales by ${by}${range}: ${summary.totals.orders} order(s), Rs ${summary.totals.revenue} in all.\n` +
            summary.groups.map(rowAsText).join("\n") +
            (summary.totalGroups > summary.groups.length
              ? `\nShowing ${summary.groups.length} of ${summary.totalGroups} ${by} groups; ask with a larger limit (up to 50) or a narrower date range for more.`
              : "");
      return { content: [{ type: "text", text }], structuredContent: { by, ...summary } };
    },
  );

  // --- create_order (step 6): the first tool that writes --------------------

  // Hints for the host. It writes (not read-only), but only ADDS an order and
  // never changes or removes anything (not destructive). Calling it again
  // with the same arguments changes nothing more, because the order number
  // is unique within the company and a repeat is refused (idempotent).
  const CREATES = { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false };

  const LineSchema = z.object({ product: z.string(), quantity: z.number().int(), unit_price: z.number(), line_total: z.number() });

  server.registerTool(
    "create_order",
    {
      title: "Create an order",
      description:
        "Record a new sales order for the user's company: an order number, the customer (by email), and one or more products (by exact name, any case) with quantities. Each line is charged the product's CURRENT list price, set by the server; you never supply a price. The order and all its lines are saved together, or not at all. Only call it when the user has asked to create this order and confirmed the details. The customer and products must already exist; if one doesn't, the error says so and nothing is saved. Order numbers are unique: a repeat with the same number is refused, so retrying is safe.",
      inputSchema: z.object({
        order_number: z
          .string()
          .trim()
          .regex(/^[A-Za-z0-9][A-Za-z0-9-]{0,29}$/, {
            error: "must be 1 to 30 letters, digits or hyphens, starting with a letter or digit, for example SO-2101",
          })
          .describe("The new order's number, unique in the company, e.g. SO-2101. Ask the user if they haven't given one."),
        order_date: DateInput("The order date (YYYY-MM-DD), today or earlier. Leave out for today."),
        customer_email: z
          .email({ error: "must be the customer's email address, for example orders@ayesha-traders.pk" })
          .max(200)
          .describe("The customer's email, exactly as stored for that customer (any case)."),
        items: z
          .array(
            z.object({
              product: z.string().trim().min(1).max(200).describe("The product's exact name (any case), e.g. 'Cooking Oil 1L'."),
              quantity: z.number().int().min(1).max(1000).describe("How many, 1 to 1000."),
            }),
          )
          .min(1, { error: "must list at least one product" })
          .max(20, { error: "can hold at most 20 lines; split a bigger order" })
          .describe("The products on the order, each listed once with its quantity."),
      }),
      outputSchema: z.object({
        order: z.object({
          order_number: z.string(),
          order_date: z.string(),
          customer: z.string(),
          city: z.string(),
          lines: z.array(LineSchema),
          units: z.number().int(),
          total: z.number(),
        }),
      }),
      annotations: CREATES,
    },
    async ({ order_number, order_date, customer_email, items }, ctx) => {
      // Checks the schema can't express, each with what to do next.
      const today = new Date().toISOString().slice(0, 10);
      if (order_date && (order_date > today || order_date < "2000-01-01")) {
        return toolError(`order_date ${order_date} must be between 2000-01-01 and today (${today}). Nothing was created.`);
      }
      const seen = new Set<string>();
      const repeated = items.map((i) => i.product.toLowerCase()).filter((p) => (seen.has(p) ? true : (seen.add(p), false)));
      if (repeated.length > 0) {
        return toolError(
          `Each product may appear once per order, but ${[...new Set(repeated)].map((p) => `"${p}"`).join(", ")} is listed more than once. Add the quantities together into one line and try again. Nothing was created.`,
        );
      }
      let result;
      try {
        result = await forTenant(ctx, (db, orgId) =>
          createOrder(db, orgId, { orderNumber: order_number, orderDate: order_date, customerEmail: customer_email, items }),
        );
      } catch (err) {
        // Any failure inside rolled the whole transaction back.
        return dbError("create_order", ctx, err);
      }
      if (!result.ok) return toolError(result.message);
      const o = result.order;
      const text =
        `Created order ${o.order_number} on ${o.order_date} for ${o.customer} (${o.city}): ${o.units} unit(s), Rs ${o.total}.\n` +
        o.lines.map((l) => `- ${l.product}: ${l.quantity} x Rs ${l.unit_price} = Rs ${l.line_total}`).join("\n");
      return { content: [{ type: "text", text }], structuredContent: { order: o } };
    },
  );

  return server;
}

// Created once, when the Worker starts. That is safe because it holds only
// the recipe (the factory), never data from a request.
const handler = createMcpHandler(createServer, { route: "/mcp" });

// The MCP handler behind sign-in. Created once, like the handler itself.
const protectedMcp = protectMcp((request, authInfo) => handler.fetch(request, { authInfo }));

export default {
  fetch(request, env, ctx) {
    const { pathname } = new URL(request.url);

    // Better Auth: its API (sign-in, OAuth authorize/token, JWKS) and the
    // discovery documents MCP clients read first. The /.well-known paths must
    // sit at the root of the origin, so they are routed here too.
    if (pathname.startsWith("/api/auth/") || pathname.startsWith("/.well-known/")) {
      return getAuth().handler(request);
    }

    // The pages a person sees while connecting an app.
    if (request.method === "GET") {
      if (pathname === "/sign-in") return signInPage();
      if (pathname === "/consent") return consentPage();
      if (pathname === "/no-company") return noCompanyPage();
    }

    // /mcp needs a valid access token for this server. protectMcp verifies
    // it, resolves the tenant context (src/tenant-context.ts) and the
    // company's database route, and hands them to the MCP handler as
    // authInfo, which the SDK passes to every tool, resource and prompt
    // handler.
    if (pathname === "/mcp") {
      return protectedMcp(request);
    }

    return new Response("Not Found", { status: 404 });
  },
} satisfies ExportedHandler<Env>;
