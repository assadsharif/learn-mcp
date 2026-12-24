// The screens the server can show in the chat (MCP Apps), as ui:// resources.
//
// Each one is ONE self-contained HTML file that `npm run build:widgets` makes
// from widgets/<name>/ (React, the ext-apps runtime, our code and CSS, all
// inlined). Vite's "?raw" import puts the file's text into the Worker bundle.
//
// A widget file holds no data and no token: it is the same page for every
// company. Data reaches it only as a tool result, already scoped to the
// caller's company, and its buttons call our tools through the host.
import { RESOURCE_MIME_TYPE, registerAppResource } from "@modelcontextprotocol/ext-apps/server";
import type { McpServer } from "@modelcontextprotocol/server";
import dashboardHtml from "../dist/widgets/dashboard.html?raw";
import orderCardHtml from "../dist/widgets/order-card.html?raw";
import reorderFormHtml from "../dist/widgets/reorder-form.html?raw";
import stockTableHtml from "../dist/widgets/stock-table.html?raw";

export const WIDGETS = {
  stockTable: {
    uri: "ui://stockroom-inventory/stock-table.html",
    name: "Stock table",
    description: "Shown by show_stock: products with their level, reorder point and what is on the way, most urgent first, with Previous and Next page.",
    html: stockTableHtml,
  },
  reorderForm: {
    uri: "ui://stockroom-inventory/reorder-form.html",
    name: "Reorder form",
    description: "Shown by open_reorder_form: pick a supplier, check the suggested quantities, review the total, then send the order for approval.",
    html: reorderFormHtml,
  },
  orderCard: {
    uri: "ui://stockroom-inventory/order-card.html",
    name: "Purchase order card",
    description: "Shown by get_purchase_order: one order's products, total, supplier contact, status and history, with a button to approve it or record its delivery.",
    html: orderCardHtml,
  },
  dashboard: {
    uri: "ui://stockroom-inventory/dashboard.html",
    name: "Inventory dashboard",
    description: "Shown by show_inventory_dashboard: one to four panels the model chose: key figures, low stock, open orders, weekly stock movement, top sellers.",
    html: dashboardHtml,
  },
} as const;

export function registerWidgets(server: McpServer): void {
  for (const widget of Object.values(WIDGETS)) {
    registerAppResource(server, widget.name, widget.uri, { description: widget.description }, async () => ({
      contents: [
        {
          uri: widget.uri,
          mimeType: RESOURCE_MIME_TYPE,
          text: widget.html,
          // No outside origins at all: everything the page needs is inside it.
          _meta: { ui: { csp: {} } },
        },
      ],
    }));
  }
}
