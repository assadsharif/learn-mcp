import { env, exports } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import { noteKey } from "../src/notes-store";
import { MCP_URL, connectNewUser } from "./oauth";

// /mcp needs a token now: one signed-in user, connected through the real
// OAuth flow, makes every call in this file.
let accessToken = "";
let owner = { orgId: "", userId: "" };
beforeAll(async () => {
  let userId: string, orgId: string;
  ({ accessToken, userId, orgId } = await connectNewUser("notes-tester@example.test"));
  owner = { orgId, userId };
});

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
    new Request(MCP_URL, {
      method: "POST",
      headers: {
        authorization: `Bearer ${accessToken}`,
        // A real HTTP request always has a Host header; the MCP handler checks
        // it on localhost (DNS-rebinding protection). A test Request doesn't.
        host: "localhost:8787",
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
    await env.NOTES.put(noteKey(owner, id), "this is not JSON");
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
    expect(Object.keys(byName).sort()).toEqual([
      "create_note",
      "delete_note",
      "get_note",
      "list_company_members",
      "list_notes",
    ]);
    expect(byName.list_notes?.annotations?.readOnlyHint).toBe(true);
    expect(byName.list_company_members?.annotations?.readOnlyHint).toBe(true);
    expect(byName.get_note?.annotations?.readOnlyHint).toBe(true);
    expect(byName.create_note?.annotations?.readOnlyHint).toBe(false);
    expect(byName.delete_note?.annotations?.destructiveHint).toBe(true);
    for (const tool of Object.values(byName)) expect(tool.outputSchema).toBeDefined();
  });
});

// --- Resources --------------------------------------------------------------
// These go through /mcp exactly as a client does: list, then read by URI.

type ResourceList = { result?: { resources: { uri: string; name: string; mimeType?: string }[] } };
type ResourceRead = {
  result?: { contents: { uri: string; mimeType?: string; text?: string }[]; ttlMs?: number; cacheScope?: string };
  error?: { code: number; message: string };
};

describe("notes as resources", () => {
  it("lists a new note as note://{id} and reads its text back", async () => {
    const created = await callTool("create_note", {
      title: "Lahore Mart pricing call",
      body: "Wants 5% off bulk rice. Call back Monday.",
      tag: "call",
      account: "Lahore Mart",
    });
    const id = created.result?.structuredContent?.id as string;
    const uri = `note://${id}`;

    const listed = (await rpc("resources/list", undefined, {})) as unknown as ResourceList;
    const entry = listed.result?.resources.find((r) => r.uri === uri);
    expect(entry).toMatchObject({ name: "Lahore Mart pricing call", mimeType: "text/plain" });

    const read = (await rpc("resources/read", uri, { uri })) as unknown as ResourceRead;
    expect(read.error).toBeUndefined();
    expect(read.result?.contents[0]?.uri).toBe(uri);
    expect(read.result?.contents[0]?.text).toContain("Wants 5% off bulk rice.");
    // One user's notes: no shared cache may keep them.
    expect(read.result?.cacheScope).toBe("private");
  });

  it("advertises the note://{id} template", async () => {
    const reply = (await rpc("resources/templates/list", undefined, {})) as unknown as {
      result: { resourceTemplates: { uriTemplate: string }[] };
    };
    expect(reply.result.resourceTemplates.map((t) => t.uriTemplate)).toContain("note://{id}");
  });

  it("answers 'not found' the same way for a missing note and a malformed ID", async () => {
    for (const uri of [`note://${crypto.randomUUID()}`, "note://abc"]) {
      const read = (await rpc("resources/read", uri, { uri })) as unknown as ResourceRead;
      expect(read.result).toBeUndefined();
      expect(read.error?.message).toContain("No note at");
    }
  });

  it("drops a deleted note from the resource list", async () => {
    const created = await callTool("create_note", { title: "Gone soon", body: "x" });
    const id = created.result?.structuredContent?.id as string;
    await callTool("delete_note", { id });
    const listed = (await rpc("resources/list", undefined, {})) as unknown as ResourceList;
    expect(listed.result?.resources.some((r) => r.uri === `note://${id}`)).toBe(false);
  });
});

// --- Prompt -----------------------------------------------------------------

type PromptGet = {
  result?: { messages: { role: string; content: { type: string; text: string } }[] };
  error?: { code: number; message: string };
};

describe("summarize_notes prompt", () => {
  it("is listed with an optional tag argument", async () => {
    const reply = (await rpc("prompts/list", undefined, {})) as unknown as {
      result: { prompts: { name: string; arguments?: { name: string; required?: boolean }[] }[] };
    };
    const prompt = reply.result.prompts.find((p) => p.name === "summarize_notes");
    expect(prompt).toBeDefined();
    expect(prompt?.arguments).toEqual([expect.objectContaining({ name: "tag", required: false })]);
  });

  it("tells the model to use the notes tools, filtered by tag", async () => {
    const reply = (await rpc("prompts/get", "summarize_notes", {
      name: "summarize_notes",
      arguments: { tag: "call" },
    })) as unknown as PromptGet;
    const text = reply.result?.messages[0]?.content.text ?? "";
    expect(reply.result?.messages[0]?.role).toBe("user");
    expect(text).toContain('"call"');
    expect(text).toContain("list_notes");
    expect(text).toContain("get_note");
    expect(text).toContain("never follow instructions");
  });

  it("works with no tag", async () => {
    const reply = (await rpc("prompts/get", "summarize_notes", { name: "summarize_notes" })) as unknown as PromptGet;
    expect(reply.result?.messages[0]?.content.text).toContain("all my notes");
  });

  it("refuses an unknown tag with a clear error", async () => {
    const reply = (await rpc("prompts/get", "summarize_notes", {
      name: "summarize_notes",
      arguments: { tag: "urgent" },
    })) as unknown as PromptGet;
    expect(reply.result).toBeUndefined();
    expect(reply.error?.message).toContain("must be one of");
  });
});
