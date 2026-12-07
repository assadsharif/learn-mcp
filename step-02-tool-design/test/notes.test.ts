import { env, exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";

const PROTOCOL_VERSION = "2026-07-28";

// The parts of a tools/call reply these tests read.
type ToolReply = {
  result?: {
    isError?: boolean;
    content?: { type: string; text: string }[];
    structuredContent?: Record<string, unknown>;
  };
  error?: { code: number; message: string };
};

// Sends one tools/call request the way an MCP client does under the
// 2026-07-28 spec: no session, and each request carries its own protocol
// version and client capabilities. Every call is a separate request, just
// like in production, so nothing can be passed between calls in memory.
async function callTool(name: string, args: Record<string, unknown>): Promise<ToolReply> {
  return rpc("tools/call", name, { name, arguments: args });
}

async function rpc(method: string, name: string | undefined, params: Record<string, unknown>): Promise<ToolReply> {
  const response = await exports.default.fetch(
    new Request("http://example.com/mcp", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        "mcp-protocol-version": PROTOCOL_VERSION,
        "mcp-method": method,
        ...(name ? { "mcp-name": name } : {}),
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method,
        params: {
          ...params,
          _meta: {
            "io.modelcontextprotocol/protocolVersion": PROTOCOL_VERSION,
            "io.modelcontextprotocol/clientCapabilities": {},
          },
        },
      }),
    }),
  );
  expect(response.status).toBe(200);
  return (await response.json()) as ToolReply;
}

const textOf = (reply: ToolReply) => reply.result?.content?.[0]?.text ?? "";
const idIn = (text: string) => text.match(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/)?.[0];

describe("notes tools", () => {
  it("creates a note in one request and reads it back in another", async () => {
    const created = await callTool("create_note", {
      title: "Karachi Foods wants a price list",
      body: "Called Ali. Send the spring price list by Friday.",
      tag: "follow_up",
      account: "Karachi Foods",
    });
    expect(created.result?.isError).toBeFalsy();
    // Structured content carries the new ID, so nothing has to parse the text.
    const id = created.result?.structuredContent?.id as string;
    expect(id).toBe(idIn(textOf(created)));

    const read = await callTool("get_note", { id });
    expect(read.result?.isError).toBeFalsy();
    expect(textOf(read)).toContain("Send the spring price list by Friday.");
    expect(read.result?.structuredContent).toMatchObject({ id, tag: "follow_up", account: "Karachi Foods" });

    const listed = await callTool("list_notes", {});
    expect(textOf(listed)).toContain(id);
    // The list carries summaries only, never the note's full text.
    expect(textOf(listed)).not.toContain("Send the spring price list");
  });

  it("pages through notes with a cursor", async () => {
    for (let i = 1; i <= 3; i++) {
      await callTool("create_note", { title: `Note ${i}`, body: `Body ${i}` });
    }
    const first = await callTool("list_notes", { limit: 2 });
    const page = first.result?.structuredContent as { notes: unknown[]; nextCursor?: string };
    expect(page.notes).toHaveLength(2);
    const cursor = page.nextCursor;
    expect(cursor).toBeDefined();
    const second = await callTool("list_notes", { limit: 2, cursor });
    expect(second.result?.isError).toBeFalsy();
  });

  it("deletes a note, and a second delete says nothing was there", async () => {
    const created = await callTool("create_note", { title: "Temp", body: "Delete me" });
    const id = idIn(textOf(created));

    const deleted = await callTool("delete_note", { id });
    expect(deleted.result?.isError).toBeFalsy();
    expect(textOf(deleted)).toContain("Deleted note");
    expect(deleted.result?.structuredContent).toEqual({ deleted: true, id, title: "Temp" });

    const again = await callTool("delete_note", { id });
    expect(again.result?.isError).toBe(true);
    expect(textOf(again)).toContain("list_notes");
  });

  it("returns a recoverable error for an unknown ID", async () => {
    const reply = await callTool("get_note", { id: crypto.randomUUID() });
    expect(reply.result?.isError).toBe(true);
    expect(textOf(reply)).toContain("Call list_notes");
  });

  it("rejects bad input with an error that says how to fix it", async () => {
    const reply = await callTool("create_note", { title: "", body: "x", tag: "urgent" });
    // The SDK refuses the call before the tool runs, so nothing is saved,
    // and the model reads our own wording for each field.
    expect(reply.result?.isError).toBe(true);
    expect(textOf(reply)).toContain("give the note a short headline");
    expect(textOf(reply)).toContain("use other if none fits");

    const badId = await callTool("get_note", { id: "abc" });
    expect(badId.result?.isError).toBe(true);
    expect(textOf(badId)).toContain("call list_notes");
  });

  it("explains an empty page after a cursor instead of saying there are no notes", async () => {
    const reply = await callTool("list_notes", { cursor: "not-a-real-cursor" });
    expect(textOf(reply)).not.toContain("There are no notes yet");
    expect(textOf(reply)).toContain("without a cursor");
  });

  it("reports a damaged note clearly instead of crashing", async () => {
    const id = crypto.randomUUID();
    await env.NOTES.put(`note:${id}`, "this is not JSON");
    const reply = await callTool("get_note", { id });
    expect(reply.error).toBeUndefined();
    expect(reply.result?.isError).toBe(true);
    expect(textOf(reply)).toContain("can't be opened");
  });

  it("labels each tool with the right annotations", async () => {
    const reply = (await rpc("tools/list", undefined, {})) as unknown as {
      result: { tools: { name: string; annotations?: Record<string, boolean>; outputSchema?: unknown }[] };
    };
    const byName = Object.fromEntries(reply.result.tools.map((t) => [t.name, t]));
    expect(Object.keys(byName).sort()).toEqual(["create_note", "delete_note", "get_note", "list_notes"]);
    expect(byName.list_notes?.annotations?.readOnlyHint).toBe(true);
    expect(byName.get_note?.annotations?.readOnlyHint).toBe(true);
    expect(byName.create_note?.annotations?.readOnlyHint).toBe(false);
    expect(byName.delete_note?.annotations?.destructiveHint).toBe(true);
    for (const tool of Object.values(byName)) expect(tool.outputSchema).toBeDefined();
  });
});
