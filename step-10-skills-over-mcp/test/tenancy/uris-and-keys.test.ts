// Cross-tenant attempts through resource and prompt URIs, Workers KV keys
// and list_orders' page cursor (step 07, instruction 7).
import { env } from "cloudflare:workers";
import { worker } from "../worker";
import { beforeAll, describe, expect, it } from "vitest";
import { tenantKey } from "../../src/tenant-context";
import { WIDGETS } from "../../src/widgets";
import { callTool, textOf } from "../mcp";
import { MCP_URL } from "../oauth";
import { type Companies, twoCompanies } from "./companies";

let c: Companies;

beforeAll(async () => {
  c = await twoCompanies("uris");
});

// One JSON-RPC request to /mcp as A, returning the HTTP status and body, so a
// refusal (an HTTP error or a JSON-RPC error) shows whichever way it comes.
// name: the Mcp-Name header a real client sends with resources/read (the URI).
async function raw(token: string, method: string, params: Record<string, unknown>, name?: string): Promise<{ status: number; body: string }> {
  const response = await worker.fetch(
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
        params: { ...params, _meta: { "io.modelcontextprotocol/protocolVersion": "2026-07-28", "io.modelcontextprotocol/clientCapabilities": {} } },
      }),
    }),
  );
  return { status: response.status, body: await response.text() };
}

// Did this reach anything? A 200 with a result that lists or returns
// something counts; an HTTP error, a JSON-RPC error or an empty list doesn't.
function reachedSomething({ status, body }: { status: number; body: string }): boolean {
  if (status !== 200) return false;
  const reply = JSON.parse(body) as { error?: unknown; result?: Record<string, unknown> };
  if (reply.error || !reply.result) return false;
  if (reply.result.isError) return false;
  return ["resources", "resourceTemplates", "prompts", "contents", "messages"].some(
    (k) => Array.isArray(reply.result![k]) && (reply.result![k] as unknown[]).length > 0,
  );
}

describe("resource and prompt URIs", () => {
  // This server registers no prompts (TENANCY.md). Its only fixed resources
  // (step 09) are the widgets: ui:// URIs whose pages hold no company data.
  // Its only resource template (step 10) is the Skills extension's
  // skill://{+path}, which serves only the skills the caller may see. So the
  // test is: prompts list nothing, templates list exactly that one,
  // resources/list lists only the widgets and the same list for every
  // company, and a guessed URI, skill or prompt name reaches nothing.
  it("prompts/list lists nothing", async () => {
    const reply = await raw(c.aAdmin.accessToken, "prompts/list", {});
    expect(reachedSomething(reply), reply.body).toBe(false);
  });

  it("resources/templates/list lists only the skills template, the same for A and B", async () => {
    const templates = async (token: string) => {
      const reply = await raw(token, "resources/templates/list", {});
      expect(reply.status).toBe(200);
      const list = (JSON.parse(reply.body) as { result?: { resourceTemplates?: { uriTemplate: string }[] } }).result?.resourceTemplates ?? [];
      return list.map((t) => t.uriTemplate);
    };
    const a = await templates(c.aAdmin.accessToken);
    expect(a).toEqual(["skill://{+path}"]);
    expect(await templates(c.bAdmin.accessToken)).toEqual(a);
  });

  it("a guessed skill:// URI reaches nothing: -32602 and no content", async () => {
    const uris = [
      `skill://stockroom/company-playbook-${c.bAdmin.orgId}/SKILL.md`,
      "skill://stockroom/company-playbook-org-other/SKILL.md",
      "skill://stockroom/../x",
    ];
    for (const uri of uris) {
      for (const method of ["resources/read", "skills/get"]) {
        // With the Mcp-Name header a real client sends, so the request reaches the
        // skills handler instead of stopping at the header check.
        const reply = await raw(c.aAdmin.accessToken, method, { uri }, method === "resources/read" ? uri : undefined);
        const parsed = JSON.parse(reply.body) as { result?: unknown; error?: { code: number } };
        expect(parsed.result, `${method} ${uri}`).toBeUndefined();
        expect(parsed.error?.code, `${method} ${uri}`).toBe(-32602);
        expect(reply.body.toLowerCase(), uri).not.toContain("bravo traders");
      }
    }
  });

  it("resources/list lists only the static widgets, the same for A and B", async () => {
    const uris = async (token: string) => {
      const reply = await raw(token, "resources/list", {});
      expect(reply.status).toBe(200);
      const list = (JSON.parse(reply.body) as { result?: { resources?: { uri: string }[] } }).result?.resources ?? [];
      return list.map((r) => r.uri).sort();
    };
    const a = await uris(c.aAdmin.accessToken);
    const b = await uris(c.bAdmin.accessToken);
    expect(a).toEqual(Object.values(WIDGETS).map((w) => w.uri).sort());
    expect(b).toEqual(a);
    for (const uri of a) expect(uri, uri).toMatch(/^ui:\/\/stockroom\/[a-z0-9-]+\.html$/);
  });

  it("a guessed resource URI for B's notes or orders reaches nothing, showing nothing of B", async () => {
    const uris = [
      `notes://${c.bAdmin.orgId}/1`,
      `stockroom://org/${c.bAdmin.orgId}/orders`,
      `stockroom://org/${c.bAdmin.orgId}/orders/BRAVO-1`,
      `ui://stockroom/orders?org=${c.bAdmin.orgId}`,
    ];
    for (const uri of uris) {
      // With the Mcp-Name header a real client sends, so the request reaches
      // the resource lookup instead of stopping at the header check.
      const reply = await raw(c.aAdmin.accessToken, "resources/read", { uri }, uri);
      expect(reachedSomething(reply), uri).toBe(false);
      expect(reply.body.toLowerCase(), uri).not.toContain("bravo traders");
    }
  });

  it("a guessed prompt name reaches nothing", async () => {
    const reply = await raw(c.aAdmin.accessToken, "prompts/get", { name: "company_report", arguments: { org_id: c.bAdmin.orgId } });
    expect(reachedSomething(reply), reply.body).toBe(false);
    expect(reply.body.toLowerCase()).not.toContain("bravo traders");
  });
});

describe("Workers KV keys", () => {
  const settingsOf = async (token: string) =>
    (await callTool(token, "get_company_settings", {})).result?.structuredContent as { settings: { currency: string }; source: string };

  it("every settings key is built from the verified company, so A and B can never share one", () => {
    expect(tenantKey({ orgId: c.aAdmin.orgId }, "settings")).toBe(`org:${c.aAdmin.orgId}:settings`);
    expect(tenantKey({ orgId: c.aAdmin.orgId }, "settings")).not.toBe(tenantKey({ orgId: c.bAdmin.orgId }, "settings"));
    // A part can't smuggle in another company's prefix.
    expect(() => tenantKey({ orgId: c.aAdmin.orgId }, `x:org:${c.bAdmin.orgId}`)).toThrow();
  });

  it("A never reads B's cached settings, even one planted in KV", async () => {
    const planted = { currency: "JPY", fiscalYearStartMonth: 9, salesThreshold: 999, updatedAt: null };
    await env.SETTINGS_CACHE.put(`org:${c.bAdmin.orgId}:settings`, JSON.stringify(planted));
    const mine = await settingsOf(c.aAdmin.accessToken);
    expect(mine.settings.currency).not.toBe("JPY");
  });

  it("A's update clears A's own cache entry and leaves B's alone", async () => {
    await settingsOf(c.aAdmin.accessToken); // fills A's cache
    expect(await env.SETTINGS_CACHE.get(`org:${c.aAdmin.orgId}:settings`)).not.toBeNull();
    await callTool(c.aAdmin.accessToken, "update_company_settings", { currency: "PKR", org_id: c.bAdmin.orgId });
    expect(await env.SETTINGS_CACHE.get(`org:${c.aAdmin.orgId}:settings`)).toBeNull();
    expect(await env.SETTINGS_CACHE.get(`org:${c.bAdmin.orgId}:settings`)).not.toBeNull();
  });
});

describe("list_orders' page cursor", () => {
  const firstCursor = async (token: string) => {
    const reply = await callTool(token, "list_orders", { limit: 5 });
    const cursor = reply.result?.structuredContent?.nextCursor as string | undefined;
    expect(cursor).toBeTruthy();
    return cursor!;
  };
  const refused = (reply: Awaited<ReturnType<typeof callTool>>) =>
    reply.result?.isError === true && textOf(reply).includes("isn't one list_orders gave out");

  it("works for the company and person it was given to", async () => {
    const cursor = await firstCursor(c.aAdmin.accessToken);
    const next = await callTool(c.aAdmin.accessToken, "list_orders", { limit: 5, cursor });
    expect(next.result?.isError).toBeFalsy();
    expect((next.result?.structuredContent?.orders as unknown[]).length).toBe(5);
  });

  it("is refused for another company", async () => {
    const cursor = await firstCursor(c.aAdmin.accessToken);
    expect(refused(await callTool(c.bAdmin.accessToken, "list_orders", { limit: 5, cursor }))).toBe(true);
  });

  it("is refused for another person in the same company", async () => {
    const cursor = await firstCursor(c.aAdmin.accessToken);
    expect(refused(await callTool(c.aMember.token, "list_orders", { limit: 5, cursor }))).toBe(true);
  });

  it("is refused when edited, even with its signature kept", async () => {
    const cursor = await firstCursor(c.aAdmin.accessToken);
    const [position, signature] = cursor.split(".");
    const edited = btoa(JSON.stringify({ d: "2099-01-01", id: 1 })).replace(/=+$/, "");
    expect(position).not.toBe(edited);
    expect(refused(await callTool(c.aAdmin.accessToken, "list_orders", { limit: 5, cursor: `${edited}.${signature}` }))).toBe(true);
  });
});
