// The widgets the server can show in the chat (MCP Apps), as ui:// resources.
//
// Each widget is ONE self-contained HTML file that `npm run build:widgets`
// makes from widgets/<name>/ (React, the ext-apps runtime, our code and CSS,
// all inlined). Vite's "?raw" import puts the file's text into the Worker
// bundle at build time, so serving it reads nothing from disk or network.
//
// The mime type text/html;profile=mcp-app (RESOURCE_MIME_TYPE) is what tells
// the host "render this in a sandboxed iframe", rather than show the source.
//
// A widget file holds no data and no token: it is the same static page for
// every company. Data reaches it only as a tool result, which the server has
// already scoped to the caller's company.
//
// A tool shows a widget by naming its uri in _meta.ui.resourceUri (in
// src/index.ts): list_orders -> orders table, get_sales_summary -> sales
// chart, open_order_form -> order form. create_order has NO widget: the form
// calls it through the host, and a plain create_order call answers in text.

import { RESOURCE_MIME_TYPE, registerAppResource } from "@modelcontextprotocol/ext-apps/server";
import type { McpServer } from "@modelcontextprotocol/server";
import orderFormHtml from "../dist/widgets/order-form.html?raw";
import ordersTableHtml from "../dist/widgets/orders-table.html?raw";
import salesChartHtml from "../dist/widgets/sales-chart.html?raw";

export const WIDGETS = {
  ordersTable: {
    uri: "ui://stockroom/orders-table.html",
    name: "Stockroom orders table",
    description: "A table of the company's orders, with paging, for list_orders results.",
    html: ordersTableHtml,
  },
  salesChart: {
    uri: "ui://stockroom/sales-chart.html",
    name: "Stockroom sales chart",
    description: "A bar chart of sales totals by month, product or customer, for get_sales_summary results.",
    html: salesChartHtml,
  },
  orderForm: {
    uri: "ui://stockroom/order-form.html",
    name: "Stockroom order form",
    description: "A form to enter a new order, review it, and create it with create_order, for open_order_form.",
    html: orderFormHtml,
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
          // No connectDomains or resourceDomains: the widget may reach no
          // outside origin at all. Everything it needs is inside the file,
          // and live data comes only through our own tools, via the host.
          _meta: { ui: { csp: {} } },
        },
      ],
    }));
  }
}
