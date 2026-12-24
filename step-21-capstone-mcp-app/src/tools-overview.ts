// The dashboard, and the CSV imports.
import { registerAppTool } from "@modelcontextprotocol/ext-apps/server";
import type { McpServer } from "@modelcontextprotocol/server";
import { env } from "cloudflare:workers";
import { z } from "zod";
import { HEADERS, IMPORT_KINDS, ImportFormatError, type ImportRow, MAX_CSV_BYTES, MAX_IMPORT_ROWS, readImport, toMessages } from "./csv-import";
import { PANELS, PANEL_ABOUT, type PanelData, PanelSchema, loadPanel } from "./dashboard";
import { type ImportProgress, MAX_FAILURES_SHOWN, markNotQueued, readImportProgress, startImport } from "./imports-consumer";
import { errorCode, logEvent } from "./log";
import { canImport } from "./member-role";
import { readSettings } from "./settings";
import { envelopeOf, tenantOf } from "./tenant-context";
import { ADDS_ONCE, READ_ONLY, answer, managerOnly, money, quoted, toolError, withCompany } from "./tool-kit";
import { WIDGETS } from "./widgets";

function panelText(p: PanelData, currency: string): string {
  switch (p.panel) {
    case "key_figures": {
      const f = p.figures;
      return `Stock is worth ${money(f.stockValue, currency)} at the lowest supplier prices${f.unpriced ? ` (${f.unpriced} product(s) without a price are not counted)` : ""}. ${f.products} products: ${f.out} out, ${f.low} low. Orders: ${f.waitingApproval} waiting for approval, ${f.onTheWay} on the way (${money(f.onTheWayValue, currency)}), ${f.overdue} overdue.`;
    }
    case "low_stock":
      return p.total ? `Low or out (${p.total}): ${p.products.map((x) => `${x.name} ${x.onHand}`).join(", ")}${p.total > p.products.length ? "..." : ""}.` : "Nothing is low.";
    case "open_orders":
      return p.total ? `Open orders (${p.total}): ${p.orders.map((o) => `${o.orderNumber} ${o.supplier} ${o.status.replace("_", " ")}${o.overdue ? " OVERDUE" : ""}`).join(", ")}.` : "No open orders.";
    case "stock_movement":
      return `Units in/out by week: ${p.weeks.map((w) => `${w.weekOf} +${w.in}/-${w.out}`).join(", ")}.`;
    case "top_sellers":
      return p.products.length ? `Sold in the last 30 days: ${p.products.map((x) => `${x.name} ${x.sold}`).join(", ")}.` : "No sales recorded in the last 30 days.";
  }
}

const ProgressSchema = z.object({
  importId: z.string(),
  kind: z.enum(IMPORT_KINDS),
  startedAt: z.iso.datetime(),
  total: z.number().int(),
  done: z.number().int(),
  failed: z.number().int(),
  finished: z.boolean(),
  failures: z.array(z.object({ line: z.number().int(), reason: z.string() })),
});
const progressText = (p: ImportProgress) =>
  `${p.kind === "stock_count" ? "Stock count" : "Price list"} import ${p.importId}: ${p.finished ? "finished" : "still running, ask again in a moment"}. ${p.done} of ${p.total} line(s) done, ${p.failed} failed.` +
  (p.failures.length ? `\nFailed lines${p.failed > MAX_FAILURES_SHOWN ? ` (first ${MAX_FAILURES_SHOWN})` : ""}:\n${p.failures.map((f) => `- line ${f.line}: ${f.reason}`).join("\n")}` : "");

export function registerOverviewTools(server: McpServer): void {
  registerAppTool(
    server,
    "show_inventory_dashboard",
    {
      title: "Show the inventory dashboard",
      _meta: { ui: { resourceUri: WIDGETS.dashboard.uri } },
      description:
        "Show how the stockroom is doing, as a dashboard of 1 to 4 panels that you choose from what the user asked. Panels:\n" +
        PANELS.map((p) => `- ${p}: ${PANEL_ABOUT[p]}`).join("\n") +
        "\nUse it for an overview or several things at once: \"how are we doing?\", \"morning briefing\", \"what is our stock worth?\". Pick only panels that answer the question, most important first. Amounts come with their currency, so no other call is needed first. Don't use it to look up products (show_stock), one order (get_purchase_order) or to order (open_reorder_form).",
      inputSchema: z.object({
        panels: z.array(z.enum(PANELS)).min(1).max(4).refine((p) => new Set(p).size === p.length, { error: "Name each panel once." }).default(["key_figures", "low_stock", "open_orders"]).describe("The panels to show, in order."),
      }),
      outputSchema: z.object({ panels: z.array(PanelSchema), currency: z.string() }),
      annotations: READ_ONLY,
    },
    async ({ panels }, ctx) =>
      withCompany("show_inventory_dashboard", ctx, async (db, orgId) => {
        const { currency } = await readSettings(db, orgId);
        const data: PanelData[] = [];
        for (const panel of panels) data.push(await loadPanel(db, orgId, panel));
        return answer(data.map((p) => panelText(p, currency)).join("\n"), { panels: data, currency });
      }),
  );

  server.registerTool(
    "start_csv_import",
    {
      title: "Import a CSV file",
      description:
        `Import many lines at once from CSV text, in the background. kind stock_count sets each product's level to what was counted (anyone; header ${HEADERS.stock_count.join(",")}). kind price_list sets a supplier's prices (managers only; header ${HEADERS.price_list.join(",")}). It answers at once with an import id; then check it with get_import_status and tell the user about failed lines. Good lines are saved even when others fail. Sending the same file again is safe. Up to ${MAX_IMPORT_ROWS} lines. Never make up or change lines: send the user's file as it is.`,
      inputSchema: z.object({
        kind: z.enum(IMPORT_KINDS).describe("stock_count or price_list."),
        csv: z.string().min(1).max(MAX_CSV_BYTES).describe("The file's text, starting with the header line."),
      }),
      outputSchema: z.object({ importId: z.string(), lines: z.number().int() }),
      // Idempotent: a count or a price imported twice ends at the same value.
      // Destructive: it replaces levels and prices. The user's own app asks
      // before running it; there is no approval page, because each line stays
      // in the product's history and a second file puts it right.
      annotations: { ...ADDS_ONCE, destructiveHint: true },
    },
    async ({ kind, csv }, ctx) => {
      const tenant = tenantOf(ctx);
      if (!canImport(tenant.role, kind)) return managerOnly("import a price list");
      let rows: ImportRow[];
      try {
        rows = readImport(kind, csv);
      } catch (err) {
        if (err instanceof ImportFormatError) return toolError(`Nothing was imported. ${err.message}`);
        throw err;
      }
      const importId = crypto.randomUUID();
      const saved = await withCompany("start_csv_import", ctx, async (db, orgId, userId) => {
        await startImport(db, orgId, userId, { importId, kind, rows: rows.length });
        return answer(`Started: ${rows.length} line(s). Check it with get_import_status, import_id ${importId}.`, { importId, lines: rows.length });
      });
      if (saved.isError) return saved;
      try {
        await env.CSV_IMPORTS.sendBatch(toMessages(envelopeOf(tenant), importId, kind, rows).map((body) => ({ body })));
      } catch (err) {
        logEvent({ event: "import_send", orgId: tenant.orgId, requestId: tenant.requestId, importId, outcome: "error", code: errorCode(err) });
        await withCompany("start_csv_import", ctx, async (db, orgId) => (await markNotQueued(db, orgId, importId, rows), answer("", {})));
        return toolError("The import couldn't be started. Nothing was changed. Wait a moment and send the file again.");
      }
      return saved;
    },
  );

  server.registerTool(
    "get_import_status",
    {
      title: "Check an import",
      description: "Check a CSV import: how many lines are done, how many failed, and why. Leave import_id out for the company's newest import. It takes a few seconds per hundred lines.",
      inputSchema: z.object({ import_id: z.uuid().optional().describe("The id start_csv_import returned.") }),
      outputSchema: ProgressSchema,
      annotations: READ_ONLY,
    },
    async ({ import_id }, ctx) =>
      withCompany("get_import_status", ctx, async (db, orgId) => {
        const p = await readImportProgress(db, orgId, import_id);
        return p ? answer(progressText(p), p) : toolError(import_id ? `There is no import ${quoted(import_id)} in this company.` : "This company has no imports yet.");
      }),
  );
}
