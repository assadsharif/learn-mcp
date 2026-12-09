import { createMcpHandler } from "agents/mcp/server";
import { McpServer } from "@modelcontextprotocol/server";
import { env } from "cloudflare:workers";
import { z } from "zod";
import { getAuth } from "./auth";
import { identityOf, protectMcp } from "./identity";
import { MemberSchema, listMembers } from "./members";
import { withDb } from "./db";
import { consentPage, noCompanyPage, signInPage } from "./pages";
import {
  COMPARISON_ABOUT,
  COMPARISONS,
  QUESTION_DEFS,
  QUESTIONS,
  type Row,
  answerQuestion,
  compareDesigns,
  describeSchema,
} from "./sales";

// Step 5 replaces the step 2-4 notes (Workers KV) with sales data in Neon
// Postgres, behind three read-only tools. The step 4 member tool stays.

// The text the model reads when a call is rejected: what was wrong AND what
// to do next, instead of an exception that reaches the client as an opaque
// protocol failure.
function toolError(text: string) {
  return { isError: true, content: [{ type: "text" as const, text }] };
}

// Annotations are hints the host (Claude, ChatGPT) reads to decide when to
// ask the user first. Nothing here changes data or reaches outside our own
// databases.
// When Neon can't be reached or a query fails: log the real cause for us
// (Workers logs), and tell the model something it can act on, without
// leaking SQL or connection details.
function dbError(tool: string, err: unknown) {
  console.error(`${tool} failed`, err);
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
  const server = new McpServer({ name: "learn-mcp-step-05", version: "1.0.0" });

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
      const { orgId, role } = identityOf(ctx);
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
        console.error("list_company_members failed", err);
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
  // All three are read-only and run only the fixed SQL in src/sales.ts. The
  // company always comes from the verified token (identityOf), never from
  // the tool's input, so no argument can reach another company's rows.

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
    async () => {
      let tables;
      try {
        tables = await withDb((db) => describeSchema(db));
      } catch (err) {
        return dbError("describe_schema", err);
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
      const { orgId } = identityOf(ctx);
      let rows;
      try {
        rows = await withDb((db) => answerQuestion(db, orgId, question, { limit, days }));
      } catch (err) {
        return dbError("answer_business_question", err);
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
      const { orgId } = identityOf(ctx);
      let result;
      try {
        result = await withDb((db) => compareDesigns(db, orgId, comparison));
      } catch (err) {
        return dbError("compare_designs", err);
      }
      const text =
        result.differences.length > 0
          ? `${comparison}: the designs disagree in ${result.differences.length} place(s).\n${result.differences.map((d) => `- ${d}`).join("\n")}`
          : `${comparison}: the flat sheet and the normalized tables agree for this company.`;
      return { content: [{ type: "text", text }], structuredContent: { comparison, ...result } };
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
    // it, resolves the user, company and current role, and hands them to the
    // MCP handler as authInfo, which the SDK passes to every tool handler.
    if (pathname === "/mcp") {
      return protectedMcp(request);
    }

    return new Response("Not Found", { status: 404 });
  },
} satisfies ExportedHandler<Env>;
