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
// chart, open_order_form -> order form, and the three report tools
// (generate_sales_report, start_sales_report, get_report_status) -> task
// status, show_dashboard -> dashboard. create_order has NO widget: the form calls it through the host, and
// a plain create_order call answers in text.

import { RESOURCE_MIME_TYPE, registerAppResource } from "@modelcontextprotocol/ext-apps/server";
import type { McpServer } from "@modelcontextprotocol/server";
import dashboardHtml from "../dist/widgets/dashboard.html?raw";
import planHtml from "../dist/widgets/plan.html?raw";
import orderFormHtml from "../dist/widgets/order-form.html?raw";
import ordersTableHtml from "../dist/widgets/orders-table.html?raw";
import salesChartHtml from "../dist/widgets/sales-chart.html?raw";
import taskStatusHtml from "../dist/widgets/task-status.html?raw";

export const WIDGETS = {
  ordersTable: {
    uri: "ui://stockroom/orders-table.html",
    name: "Stockroom orders table",
    description: "Orders table shown by list_orders: one page of individual orders (number, date, customer, city, lines, units, total) with Previous and Next page.",
    html: ordersTableHtml,
  },
  salesChart: {
    uri: "ui://stockroom/sales-chart.html",
    name: "Stockroom sales chart",
    description: "Bar chart shown by get_sales_summary: revenue bars over time for months, ranked bars for products and customers, with totals.",
    html: salesChartHtml,
  },
  orderForm: {
    uri: "ui://stockroom/order-form.html",
    name: "Stockroom order form",
    description: "Order form shown by open_order_form: pick a customer and products, review the estimated total, then create the order with create_order.",
    html: orderFormHtml,
  },
  taskStatus: {
    uri: "ui://stockroom/task-status.html",
    name: "Stockroom report progress",
    description: "Sales report progress shown by generate_sales_report, start_sales_report and get_report_status: the month being added up, then the finished report's figures.",
    html: taskStatusHtml,
  },
  plan: {
    uri: "ui://stockroom/plan.html",
    name: "Stockroom plan and usage",
    description: "Plan shown by get_my_plan: the company's plan, this month's tool calls used and left, and when the allowance resets. No checkout inside the widget.",
    html: planHtml,
  },
  dashboard: {
    uri: "ui://stockroom/dashboard.html",
    name: "Stockroom dashboard",
    description: "Dashboard shown by show_dashboard: one to four panels the model chose, each a row of key figures, a bar chart, a table or the report list, for one period.",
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
          // No connectDomains or resourceDomains: the widget may reach no
          // outside origin at all. Everything it needs is inside the file,
          // and live data comes only through our own tools, via the host.
          _meta: { ui: { csp: {} } },
        },
      ],
    }));
  }
}
