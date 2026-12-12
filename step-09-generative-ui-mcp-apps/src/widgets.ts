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
// No tool points at these resources yet: instruction 4 links list_orders to
// the orders table through _meta.ui.resourceUri.

import { RESOURCE_MIME_TYPE, registerAppResource } from "@modelcontextprotocol/ext-apps/server";
import type { McpServer } from "@modelcontextprotocol/server";
import ordersTableHtml from "../dist/widgets/orders-table.html?raw";

export const WIDGETS = {
  ordersTable: {
    uri: "ui://stockroom/orders-table.html",
    name: "Stockroom orders table",
    description: "A table of the company's orders, with paging, for list_orders results.",
    html: ordersTableHtml,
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
