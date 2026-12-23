// The widgets as ui:// resources, end to end through /mcp (step 09).
//
// What a host needs to render a widget: the resource is listed, it reads back
// as text/html;profile=mcp-app (the MCP Apps mime type, so the host shows it
// in a sandboxed frame instead of printing the source), and it is ONE
// self-contained file. The sandbox blocks scripts and styles from other
// origins, so any <script src="https://..."> would leave a blank widget.
import { RESOURCE_MIME_TYPE } from "@modelcontextprotocol/ext-apps/server";
import { beforeAll, describe, expect, it } from "vitest";
import { WIDGETS } from "../src/widgets";
import { callTool, rpc, textOf } from "./mcp";
import { connectNewUser, type Connected } from "./oauth";

// Keep in step with scripts/build-widgets.ts.
const MAX_BYTES = 600 * 1024;

type ResourceReply = {
  result?: {
    resources?: { uri: string; name: string; mimeType?: string }[];
    contents?: { uri: string; mimeType?: string; text?: string; _meta?: { ui?: { csp?: Record<string, unknown> } } }[];
  };
  error?: { code: number; message: string };
};

let user: Connected;

beforeAll(async () => {
  user = await connectNewUser("carol.widgets@example.test");
});

describe("widgets as ui:// resources", () => {
  it("lists every widget, with the MCP Apps mime type", async () => {
    const reply = (await rpc(user.accessToken, "resources/list", {})) as ResourceReply;
    expect(reply.error).toBeUndefined();
    for (const widget of Object.values(WIDGETS)) {
      const listed = reply.result?.resources?.find((r) => r.uri === widget.uri);
      expect(listed, widget.uri).toBeDefined();
      expect(listed?.mimeType).toBe(RESOURCE_MIME_TYPE);
    }
  });

  for (const widget of Object.values(WIDGETS)) {
    it(`${widget.uri} reads back as one self-contained HTML file within budget`, async () => {
      const reply = (await rpc(user.accessToken, "resources/read", { uri: widget.uri }, widget.uri)) as ResourceReply;
      expect(reply.error).toBeUndefined();
      const content = reply.result?.contents?.[0];
      expect(content?.uri).toBe(widget.uri);
      expect(content?.mimeType).toBe("text/html;profile=mcp-app");
      const html = content?.text ?? "";
      expect(html).toMatch(/^<!doctype html>/i);
      // Nothing loaded from outside the file: no script or stylesheet with an
      // http(s) or protocol-relative address, and no <script src> at all.
      expect(html).not.toMatch(/<(script|link)\b[^>]*\b(src|href)\s*=\s*["']?(https?:)?\/\//i);
      expect(html).not.toMatch(/<script\b[^>]*\bsrc=/i);
      expect(new TextEncoder().encode(html).length).toBeLessThan(MAX_BYTES);
      // The widget may reach no outside origin: no domains declared.
      expect(content?._meta?.ui?.csp).toEqual({});
    });
  }

  it("each widget tool names its widget, and create_order has none", async () => {
    const reply = (await rpc(user.accessToken, "tools/list", {})) as {
      result?: { tools?: { name: string; annotations?: { readOnlyHint?: boolean }; _meta?: { ui?: { resourceUri?: string } } }[] };
    };
    const uriOf = (name: string) => reply.result?.tools?.find((t) => t.name === name)?._meta?.ui?.resourceUri;
    expect(uriOf("list_orders")).toBe(WIDGETS.ordersTable.uri);
    expect(uriOf("get_sales_summary")).toBe(WIDGETS.salesChart.uri);
    expect(uriOf("open_order_form")).toBe(WIDGETS.orderForm.uri);
    expect(uriOf("show_dashboard")).toBe(WIDGETS.dashboard.uri);
    // The report tools share one screen (step 14); approving one shows none.
    for (const tool of ["generate_sales_report", "start_sales_report", "get_report_status"]) expect(uriOf(tool), tool).toBe(WIDGETS.taskStatus.uri);
    expect(uriOf("approve_report")).toBeUndefined();
    // The form calls create_order through the host; create_order itself shows no widget.
    expect(uriOf("create_order")).toBeUndefined();
    // Opening the form changes nothing.
    expect(reply.result?.tools?.find((t) => t.name === "open_order_form")?.annotations?.readOnlyHint).toBe(true);
    // Every widget a tool names is one the server serves.
    const linked = (reply.result?.tools ?? []).map((t) => t._meta?.ui?.resourceUri).filter((u): u is string => !!u);
    const served = Object.values(WIDGETS).map((w) => w.uri);
    for (const uri of linked) expect(served).toContain(uri);
  });

  // Descriptions are prompts for the model (step 09, instruction 6). These
  // checks only read the text; whether the model really picks the right
  // screen is checked by hand with WIDGET-PROMPTS.md after deploying.
  it("each widget tool names its own screen, says when not to use it, and no two claim the same screen", async () => {
    const reply = (await rpc(user.accessToken, "tools/list", {})) as { result?: { tools?: { name: string; description?: string }[] } };
    const tools = reply.result?.tools ?? [];
    const screens: Record<string, string> = {
      list_orders: "as an orders table",
      get_sales_summary: "as a bar chart",
      open_order_form: "as an order form",
      show_dashboard: "as a dashboard",
    };
    const others = Object.keys(screens);
    for (const [tool, phrase] of Object.entries(screens)) {
      const text = tools.find((t) => t.name === tool)?.description ?? "";
      expect(text, tool).toContain(phrase);
      expect(text, tool).toContain("Don't use it");
      // It points the model to at least one of the other widget tools.
      expect(others.filter((o) => o !== tool).some((o) => text.includes(o)), tool).toBe(true);
    }
    // Each screen is claimed by exactly one tool.
    for (const [tool, phrase] of Object.entries(screens)) {
      const claimers = tools.filter((t) => (t.description ?? "").includes(phrase)).map((t) => t.name);
      expect(claimers, phrase).toEqual([tool]);
    }
    // Kept short enough for the model's context.
    for (const t of tools) expect((t.description ?? "").length, t.name).toBeLessThan(1500);
  });

  it("get_sales_summary and open_order_form still answer in text too", async () => {
    for (const [tool, args] of [
      ["get_sales_summary", { by: "month" }],
      ["open_order_form", {}],
    ] as const) {
      const reply = await callTool(user.accessToken, tool, args);
      expect(reply.result?.isError, tool).toBeFalsy();
      expect(textOf(reply).length, tool).toBeGreaterThan(0);
    }
  });

  it("list_orders still answers in text too, for hosts that show no widget", async () => {
    const reply = await callTool(user.accessToken, "list_orders", {});
    expect(reply.result?.isError).toBeFalsy();
    expect(textOf(reply).length).toBeGreaterThan(0);
    expect(Array.isArray(reply.result?.structuredContent?.orders)).toBe(true);
  });

  it("serves the same static page to every company (no data or token inside)", async () => {
    const other = await connectNewUser("dave.widgets@example.test");
    const uri = WIDGETS.ordersTable.uri;
    const a = (await rpc(user.accessToken, "resources/read", { uri }, uri)) as ResourceReply;
    const b = (await rpc(other.accessToken, "resources/read", { uri }, uri)) as ResourceReply;
    expect(a.result?.contents?.[0]?.text).toBe(b.result?.contents?.[0]?.text);
    expect(a.result?.contents?.[0]?.text).not.toContain(user.accessToken);
  });
});
