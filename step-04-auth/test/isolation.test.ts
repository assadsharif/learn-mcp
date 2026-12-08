// Each user sees only their own notes, and only admins may list members.
//
// The people:
//   alice  admin of her own company (signed up through the real OAuth flow)
//   bob    admin of a DIFFERENT company (also signed up for real)
//   dave   a plain member of ALICE's company (added to it, then given a
//          token for alice's company)

import { env, exports } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import { MCP_URL, connectNewUser, tokenFor, type Connected } from "./oauth";

type Reply = {
  result?: {
    isError?: boolean;
    content?: { type: string; text: string }[];
    contents?: { text: string }[];
    resources?: { uri: string }[];
    structuredContent?: Record<string, unknown>;
  };
  error?: { code: number; message: string };
};

async function rpc(token: string, method: string, params: Record<string, unknown>, name?: string): Promise<Reply> {
  const response = await exports.default.fetch(
    new Request(MCP_URL, {
      method: "POST",
      headers: {
        authorization: `Bearer ${token}`,
        host: "localhost:8787",
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        "mcp-protocol-version": "2026-07-28",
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
            "io.modelcontextprotocol/protocolVersion": "2026-07-28",
            "io.modelcontextprotocol/clientCapabilities": {},
          },
        },
      }),
    }),
  );
  expect(response.status).toBe(200);
  return (await response.json()) as Reply;
}

const callTool = (token: string, name: string, args: Record<string, unknown>) =>
  rpc(token, "tools/call", { name, arguments: args }, name);
const textOf = (reply: Reply) => reply.result?.content?.[0]?.text ?? "";

let alice: Connected;
let bob: Connected;
let dave: { userId: string; token: string };
let aliceNoteId = "";

beforeAll(async () => {
  alice = await connectNewUser("alice@example.test");
  bob = await connectNewUser("bob@example.test");

  // Dave signs up (getting his own personal company), then alice's company
  // adds him as a member, and he connects for alice's company.
  const daveSignup = await connectNewUser("dave@example.test");
  await env.AUTH_DB.prepare(
    `INSERT INTO "member" ("id", "organizationId", "userId", "role", "createdAt") VALUES (?, ?, ?, 'member', ?)`,
  )
    .bind(crypto.randomUUID(), alice.orgId, daveSignup.userId, new Date().toISOString())
    .run();
  dave = { userId: daveSignup.userId, token: await tokenFor(daveSignup.userId, alice.orgId) };

  const created = await callTool(alice.accessToken, "create_note", {
    title: "Alice's private note",
    body: "Discount for Karachi Foods: 12 percent. Do not share.",
  });
  aliceNoteId = created.result?.structuredContent?.id as string;
  expect(aliceNoteId).toBeTruthy();
});

describe("notes are per user", () => {
  it("stores the note under alice's company and user", async () => {
    const { keys } = await env.NOTES.list({ prefix: `org:${alice.orgId}:user:${alice.userId}:note:` });
    expect(keys.map((k) => k.name)).toContain(`org:${alice.orgId}:user:${alice.userId}:note:${aliceNoteId}`);
  });

  for (const who of ["bob (another company)", "dave (same company)"] as const) {
    const tokenOf = () => (who.startsWith("bob") ? bob.accessToken : dave.token);

    it(`${who} can't read alice's note by its ID`, async () => {
      const reply = await callTool(tokenOf(), "get_note", { id: aliceNoteId });
      expect(reply.result?.isError).toBe(true);
      // The same answer as for a note that doesn't exist: nothing leaks.
      expect(textOf(reply)).toContain(`No note has ID ${aliceNoteId}`);
      expect(JSON.stringify(reply)).not.toContain("12 percent");
    });

    it(`${who} can't delete alice's note`, async () => {
      const reply = await callTool(tokenOf(), "delete_note", { id: aliceNoteId });
      expect(reply.result?.isError).toBe(true);
      expect(textOf(reply)).toContain("nothing was deleted");
      // Still there for alice.
      const mine = await callTool(alice.accessToken, "get_note", { id: aliceNoteId });
      expect(mine.result?.isError).toBeFalsy();
    });

    it(`${who} doesn't see alice's note in list_notes`, async () => {
      const reply = await callTool(tokenOf(), "list_notes", {});
      expect(textOf(reply)).not.toContain(aliceNoteId);
      expect(textOf(reply)).toContain("There are no notes yet.");
    });

    it(`${who} can't list or read alice's note as a resource`, async () => {
      const listed = await rpc(tokenOf(), "resources/list", {});
      expect(listed.result?.resources?.map((r) => r.uri) ?? []).not.toContain(`note://${aliceNoteId}`);
      const uri = `note://${aliceNoteId}`;
      // The 2026-07-28 transport wants the resource URI in the Mcp-Name header too.
      const read = await rpc(tokenOf(), "resources/read", { uri }, uri);
      expect(read.error).toBeDefined();
      expect(JSON.stringify(read)).not.toContain("12 percent");
    });
  }

  it("alice still sees her own note everywhere", async () => {
    expect(textOf(await callTool(alice.accessToken, "list_notes", {}))).toContain(aliceNoteId);
    const uri = `note://${aliceNoteId}`;
    const read = await rpc(alice.accessToken, "resources/read", { uri }, uri);
    expect(read.result?.contents?.[0]?.text).toContain("12 percent");
  });
});

describe("list_company_members is admin-only", () => {
  it("lets an admin list their own company's members, and no one else's", async () => {
    const reply = await callTool(alice.accessToken, "list_company_members", {});
    expect(reply.result?.isError).toBeFalsy();
    const members = reply.result?.structuredContent?.members as { email: string; role: string }[];
    expect(members.map((m) => `${m.email}:${m.role}`).sort()).toEqual([
      "alice@example.test:admin",
      "dave@example.test:member",
    ]);
    // bob is in another company.
    expect(textOf(reply)).not.toContain("bob@example.test");
  });

  it("refuses a member with a clear 403-style error", async () => {
    const reply = await callTool(dave.token, "list_company_members", {});
    expect(reply.result?.isError).toBe(true);
    expect(textOf(reply)).toContain("Forbidden (403)");
    expect(textOf(reply)).not.toContain("alice@example.test");
  });

  it("follows a promotion and a demotion on the very next call", async () => {
    const setRole = (role: string) =>
      env.AUTH_DB.prepare(`UPDATE "member" SET "role" = ? WHERE "userId" = ? AND "organizationId" = ?`)
        .bind(role, dave.userId, alice.orgId)
        .run();

    await setRole("admin");
    expect((await callTool(dave.token, "list_company_members", {})).result?.isError).toBeFalsy();

    await setRole("member");
    expect((await callTool(dave.token, "list_company_members", {})).result?.isError).toBe(true);
  });
});
