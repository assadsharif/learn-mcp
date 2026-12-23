// The tenant router (step 07, instruction 4): each company's queries reach
// ITS database, and nothing ever falls back to the shared one.
//
// Two test databases, both with every migration:
//   step20_test            the shared database (binding HYPERDRIVE)
//   step20_dedicated_test  an enterprise company's own database (binding
//                          HYPERDRIVE_TENANT_ENTERPRISE)
//
// The people:
//   alice  shared tier. Her sales are in the shared database. A decoy order
//          for her company is planted in the DEDICATED database.
//   dana   dedicated tier. Her sales are in the dedicated database. A decoy
//          order for her company is planted in the SHARED database.
// Each must see her own sales and never her decoy, which proves which
// database each call reached, while the tools themselves don't know.
import { worker } from "./worker";
import { Client } from "pg";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { seedCompany } from "../scripts/seed.ts";
import { forEnvelope } from "../src/db";
import { inTenantTransaction } from "../src/tenant";
import { callTool } from "./mcp";
import { MCP_URL, connectNewUser, registerTenant, type Connected } from "./oauth";
import { withDedicatedOwnerDb, withOwnerDb } from "./owner-db";

let alice: Connected;
let dana: Connected;

// One order, with its own customer, for `org`, written AS that company.
async function plantDecoy(db: Client, org: string, orderNumber: string): Promise<void> {
  await inTenantTransaction(db, org, async () => {
    const c = await db.query<{ customer_id: number }>(
      "INSERT INTO customers (org_id, name, email, city) VALUES ($1, 'Decoy Traders', $2, 'Decoyville') RETURNING customer_id",
      [org, `${orderNumber.toLowerCase()}@decoy.test`],
    );
    await db.query("INSERT INTO orders (org_id, order_number, order_date, customer_id) VALUES ($1, $2, '2025-01-01', $3)", [
      org,
      orderNumber,
      c.rows[0]!.customer_id,
    ]);
  });
}

// Is this order in this database (for this company)?
async function hasOrder(db: Client, org: string, orderNumber: string): Promise<boolean> {
  return inTenantTransaction(db, org, async () => {
    const { rowCount } = await db.query("SELECT 1 FROM orders WHERE org_id = $1 AND order_number = $2", [org, orderNumber]);
    return (rowCount ?? 0) > 0;
  });
}

// One /mcp call that returns the raw Response, so a refusal's status shows.
function rawList(token: string): Promise<Response> {
  return worker.fetch(
    new Request(MCP_URL, {
      method: "POST",
      headers: {
        authorization: `Bearer ${token}`,
        host: "localhost:8787",
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        "mcp-protocol-version": "2026-07-28",
        "mcp-method": "tools/list",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/list",
        params: { _meta: { "io.modelcontextprotocol/protocolVersion": "2026-07-28", "io.modelcontextprotocol/clientCapabilities": {} } },
      }),
    }),
  );
}

beforeAll(async () => {
  alice = await connectNewUser("alice.router@example.test");
  dana = await connectNewUser("dana.router@example.test", MCP_URL, { registerCompany: false });
  await registerTenant(dana.orgId, "dedicated", "HYPERDRIVE_TENANT_ENTERPRISE");

  await withOwnerDb(async (db) => {
    await seedCompany(db, alice.orgId);
    await plantDecoy(db, dana.orgId, "DECOY-IN-SHARED");
  });
  await withDedicatedOwnerDb(async (db) => {
    await seedCompany(db, dana.orgId);
    await plantDecoy(db, alice.orgId, "DECOY-IN-DEDICATED");
  });
});

const ordersText = async (who: Connected) => JSON.stringify((await callTool(who.accessToken, "list_orders", { limit: 50 })).result);

describe("the tenant router sends each company to its own database", () => {
  it("a shared-tier company reads the shared database, never the dedicated one", async () => {
    const text = await ordersText(alice);
    expect(text).toContain("Ayesha Traders");
    expect(text).not.toContain("DECOY-IN-DEDICATED");
  });

  it("a dedicated-tier company reads its own database, never the shared one", async () => {
    const text = await ordersText(dana);
    expect(text).toContain("Ayesha Traders");
    expect(text).not.toContain("DECOY-IN-SHARED");
  });

  it("a dedicated-tier company's new order is written to its own database only", async () => {
    const reply = await callTool(dana.accessToken, "create_order", {
      order_number: "ROUTER-DANA-1",
      customer_email: "buy@ayeshatraders.example",
      items: [{ product: "Cooking Oil 1L", quantity: 1 }],
    });
    expect(reply.result?.isError, JSON.stringify(reply.result)).toBeFalsy();
    expect(await withDedicatedOwnerDb((db) => hasOrder(db, dana.orgId, "ROUTER-DANA-1"))).toBe(true);
    expect(await withOwnerDb((db) => hasOrder(db, dana.orgId, "ROUTER-DANA-1"))).toBe(false);
  });

  it("a shared-tier company's new order is written to the shared database only", async () => {
    const reply = await callTool(alice.accessToken, "create_order", {
      order_number: "ROUTER-ALICE-1",
      customer_email: "buy@ayeshatraders.example",
      items: [{ product: "Cooking Oil 1L", quantity: 1 }],
    });
    expect(reply.result?.isError, JSON.stringify(reply.result)).toBeFalsy();
    expect(await withOwnerDb((db) => hasOrder(db, alice.orgId, "ROUTER-ALICE-1"))).toBe(true);
    expect(await withDedicatedOwnerDb((db) => hasOrder(db, alice.orgId, "ROUTER-ALICE-1"))).toBe(false);
  });
});

describe("the router fails closed", () => {
  it("refuses a company with no tenants row, instead of assuming the shared tier", async () => {
    const eve = await connectNewUser("eve.router@example.test", MCP_URL, { registerCompany: false });
    const res = await rawList(eve.accessToken);
    expect(res.status).toBe(403);
    expect(await res.text()).toContain("isn't set up on Stockroom");
  });

  it("refuses a dedicated company whose binding this Worker doesn't have, and never reads its shared decoy", async () => {
    const finn = await connectNewUser("finn.router@example.test", MCP_URL, { registerCompany: false });
    await withOwnerDb((db) => plantDecoy(db, finn.orgId, "DECOY-FINN-SHARED"));
    // Passes the table's CHECK (the name has the right shape) but no such
    // binding exists in cloudflare.config.ts.
    await registerTenant(finn.orgId, "dedicated", "HYPERDRIVE_TENANT_GHOST");
    const res = await rawList(finn.accessToken);
    expect(res.status).toBe(503);
    const body = await res.text();
    expect(body).toContain("isn't connected");
    expect(body).not.toContain("DECOY-FINN-SHARED");
  });

  it("follows a tier change on the very next call", async () => {
    const gina = await connectNewUser("gina.router@example.test");
    expect((await rawList(gina.accessToken)).status).toBe(200);
    await registerTenant(gina.orgId, "dedicated", "HYPERDRIVE_TENANT_GHOST");
    expect((await rawList(gina.accessToken)).status).toBe(503);
    await registerTenant(gina.orgId, "shared");
    expect((await rawList(gina.accessToken)).status).toBe(200);
  });
});

// Step 20: a Workflow run on the Free plan may open 50 connections, and a
// 24-month report is about 28 steps. The first live one stopped at its totals.
describe("background work (forEnvelope)", () => {
  const work = async (u: Connected) => {
    const connect = vi.spyOn(Client.prototype, "connect");
    try {
      const orders = await forEnvelope({ orgId: u.orgId, userId: u.userId, requestId: crypto.randomUUID() }, async (db) =>
        (await db.query<{ order_number: string }>("SELECT order_number FROM orders")).rows.map((r) => r.order_number),
      );
      return { orders, connections: connect.mock.calls.length };
    } finally {
      connect.mockRestore();
    }
  };

  it("opens one connection for a shared company, and reads its shared rows", async () => {
    const r = await work(alice);
    expect(r.connections).toBe(1);
    expect(r.orders.length).toBeGreaterThan(0);
    expect(r.orders.filter((o) => o.startsWith("DECOY"))).toEqual([]);
  });

  it("opens a second one for a dedicated company, and reads its own database", async () => {
    const r = await work(dana);
    expect(r.connections).toBe(2);
    expect(r.orders.length).toBeGreaterThan(0);
    expect(r.orders.filter((o) => o.startsWith("DECOY"))).toEqual([]);
  });
});
