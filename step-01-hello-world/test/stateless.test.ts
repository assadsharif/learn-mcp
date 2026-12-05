import { exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";

const PROTOCOL_VERSION = "2026-07-28";

// Builds one tools/call request for `greet`, the way an MCP client sends it
// under the 2026-07-28 spec: no session, and every request carries its own
// protocol version and client capabilities (in headers and in `_meta`).
function greetRequest(id: number, name: string): Request {
  return new Request("http://example.com/mcp", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      "mcp-protocol-version": PROTOCOL_VERSION,
      "mcp-method": "tools/call",
      "mcp-name": "greet",
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id,
      method: "tools/call",
      params: {
        name: "greet",
        arguments: { name },
        _meta: {
          "io.modelcontextprotocol/protocolVersion": PROTOCOL_VERSION,
          "io.modelcontextprotocol/clientCapabilities": {},
        },
      },
    }),
  });
}

// The shape of the reply we read. Only the fields this test checks.
type GreetReply = {
  id: number;
  result?: { structuredContent?: { greeting?: string } };
  error?: { message: string };
};

describe("the server keeps no state between requests", () => {
  it("answers 20 concurrent greet calls, each with its own name", async () => {
    const names = Array.from({ length: 20 }, (_, i) => `User-${i + 1}`);

    // Fire all 20 at once, so they overlap inside the same Worker.
    const replies = await Promise.all(
      names.map(async (name, i) => {
        const response = await exports.default.fetch(greetRequest(i + 1, name));
        expect(response.status).toBe(200);
        return { name, id: i + 1, body: (await response.json()) as GreetReply };
      }),
    );

    for (const { name, id, body } of replies) {
      expect(body.error).toBeUndefined();
      expect(body.id).toBe(id);
      // Each reply must greet its own caller, never someone else's name.
      expect(body.result?.structuredContent?.greeting).toBe(
        `Hello, ${name}! Welcome to Stockroom's MCP server.`,
      );
    }
  });
});
