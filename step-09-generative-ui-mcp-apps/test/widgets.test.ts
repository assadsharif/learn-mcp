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
import { rpc } from "./mcp";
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

  it("serves the same static page to every company (no data or token inside)", async () => {
    const other = await connectNewUser("dave.widgets@example.test");
    const uri = WIDGETS.ordersTable.uri;
    const a = (await rpc(user.accessToken, "resources/read", { uri }, uri)) as ResourceReply;
    const b = (await rpc(other.accessToken, "resources/read", { uri }, uri)) as ResourceReply;
    expect(a.result?.contents?.[0]?.text).toBe(b.result?.contents?.[0]?.text);
    expect(a.result?.contents?.[0]?.text).not.toContain(user.accessToken);
  });
});
