// create_order, end to end through /mcp, as the Worker's least-privilege
// role. Checks are made the other way round too: straight from the tables,
// as the owner with the company set.
//
// The people:
//   alice  her company holds a copy of the demo sales
//   bob    another company with one customer and one product of its own
import { beforeAll, describe, expect, it } from "vitest";
import { seedCompany } from "../scripts/seed.ts";
import { inTenantTransaction } from "../src/tenant";
import { callTool, rpc, textOf, type Reply } from "./mcp";
import { withOwnerDb } from "./owner-db";
import { connectNewUser, type Connected } from "./oauth";

let alice: Connected;
let bob: Connected;

const ALICE_CUSTOMER = "buy@ayeshatraders.example";
const BOB_CUSTOMER = "only.bob@example.test";
const BOB_PRODUCT = "Bob Only Widget";

// What the tables hold for alice's company, read as the owner.
async function asAlice<T>(sql: string, params: unknown[] = []): Promise<T[]> {
  return withOwnerDb((db) => inTenantTransaction(db, alice.orgId, async () => (await db.query(sql, [alice.orgId, ...params])).rows as T[]));
}
const orderCount = async () => Number((await asAlice<{ n: string }>("SELECT count(*) AS n FROM orders WHERE org_id = $1"))[0]!.n);
const listPrice = async (name: string) =>
  Number((await asAlice<{ p: string }>("SELECT list_price AS p FROM products WHERE org_id = $1 AND name = $2", [name]))[0]!.p);

beforeAll(async () => {
  alice = await connectNewUser("alice.create@example.test");
  bob = await connectNewUser("bob.create@example.test");
  await withOwnerDb(async (db) => {
    await seedCompany(db, alice.orgId);
    await inTenantTransaction(db, bob.orgId, async () => {
      await db.query("INSERT INTO customers (org_id, name, email, city) VALUES ($1, 'Bob Only Shop', $2, 'Quetta')", [bob.orgId, BOB_CUSTOMER]);
      await db.query("INSERT INTO categories (org_id, name) VALUES ($1, 'Bob Only Category')", [bob.orgId]);
      await db.query(
        "INSERT INTO products (org_id, category_id, name, list_price) SELECT $1, category_id, $2, 10 FROM categories WHERE org_id = $1",
        [bob.orgId, BOB_PRODUCT],
      );
    });
  });
  // The demo data must hold the customer this file orders for.
  expect((await asAlice("SELECT 1 FROM customers WHERE org_id = $1 AND email = $2", [ALICE_CUSTOMER])).length).toBe(1);
});

const create = (who: Connected, args: Record<string, unknown>) => callTool(who.accessToken, "create_order", args);
const orderOf = (reply: Reply) =>
  reply.result?.structuredContent?.order as {
    order_number: string;
    order_date: string;
    lines: { product: string; quantity: number; unit_price: number; line_total: number }[];
    units: number;
    total: number;
  };

describe("create_order", () => {
  it("is listed as a write that only adds: not read-only, not destructive, idempotent", async () => {
    const reply = await rpc(alice.accessToken, "tools/list", {});
    const tool = reply.result?.tools?.find((t) => t.name === "create_order");
    expect(tool?.annotations).toMatchObject({ readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false });
  });

  it("creates the order and all its lines, each charged the product's current list price", async () => {
    const oil = await listPrice("Cooking Oil 1L");
    const rice = await listPrice("Basmati Rice 5kg");
    const before = await orderCount();
    const reply = await create(alice, {
      order_number: "SO-9001",
      order_date: "2026-03-15",
      customer_email: ALICE_CUSTOMER.toUpperCase(), // any case
      items: [
        { product: "cooking oil 1l", quantity: 3 }, // any case
        { product: "Basmati Rice 5kg", quantity: 2 },
      ],
    });
    expect(reply.result?.isError, textOf(reply)).toBeFalsy();
    const order = orderOf(reply);
    expect(order).toMatchObject({ order_number: "SO-9001", order_date: "2026-03-15", units: 5, total: 3 * oil + 2 * rice });
    expect(order.lines.map((l) => [l.product, l.quantity, l.unit_price]).sort()).toEqual(
      [
        ["Basmati Rice 5kg", 2, rice],
        ["Cooking Oil 1L", 3, oil],
      ].sort(),
    );
    expect(await orderCount()).toBe(before + 1);
    // And it is really in the tables, with the prices copied.
    const stored = await asAlice<{ unit_price: string }>(
      `SELECT oi.unit_price FROM order_items oi JOIN orders o USING (org_id, order_id)
       WHERE o.org_id = $1 AND o.order_number = 'SO-9001' ORDER BY 1`,
    );
    expect(stored.map((r) => Number(r.unit_price)).sort((a, b) => a - b)).toEqual([oil, rice].sort((a, b) => a - b));
  });

  it("keeps the price paid when the list price changes later", async () => {
    await withOwnerDb((db) =>
      inTenantTransaction(db, alice.orgId, () =>
        db.query("UPDATE products SET list_price = list_price + 100 WHERE org_id = $1 AND name = 'Cooking Oil 1L'", [alice.orgId]),
      ),
    );
    const paid = await asAlice<{ unit_price: string; list_price: string }>(
      `SELECT oi.unit_price, p.list_price FROM order_items oi
       JOIN orders o USING (org_id, order_id) JOIN products p USING (org_id, product_id)
       WHERE o.org_id = $1 AND o.order_number = 'SO-9001' AND p.name = 'Cooking Oil 1L'`,
    );
    expect(Number(paid[0]!.list_price) - Number(paid[0]!.unit_price)).toBe(100);
  });

  it("dates the order today when no date is given, and it shows up in list_orders", async () => {
    const reply = await create(alice, { order_number: "SO-9002", customer_email: ALICE_CUSTOMER, items: [{ product: "Saffron 1g", quantity: 1 }] });
    expect(reply.result?.isError, textOf(reply)).toBeFalsy();
    expect(orderOf(reply).order_date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    const listed = await callTool(alice.accessToken, "list_orders", { product: "saffron", limit: 50 });
    expect(JSON.stringify(listed.result?.structuredContent)).toContain("SO-9002");
  });

  it("refuses an order number already used, and a retry creates nothing twice", async () => {
    const before = await orderCount();
    const reply = await create(alice, { order_number: "SO-9001", customer_email: ALICE_CUSTOMER, items: [{ product: "Saffron 1g", quantity: 1 }] });
    expect(reply.result?.isError).toBe(true);
    expect(textOf(reply)).toContain("already exists");
    expect(textOf(reply)).toContain("nothing was created");
    expect(await orderCount()).toBe(before);
  });

  it("refuses an unknown customer or product, names what to fix, and writes nothing", async () => {
    const before = await orderCount();
    const noCustomer = await create(alice, { order_number: "SO-9003", customer_email: "nobody@example.test", items: [{ product: "Saffron 1g", quantity: 1 }] });
    expect(noCustomer.result?.isError).toBe(true);
    expect(textOf(noCustomer)).toContain("No customer with the email nobody@example.test");
    // One good product, one unknown: the order isn't half-created.
    const noProduct = await create(alice, {
      order_number: "SO-9004",
      customer_email: ALICE_CUSTOMER,
      items: [
        { product: "Saffron 1g", quantity: 1 },
        { product: "Gold Bars", quantity: 1 },
      ],
    });
    expect(noProduct.result?.isError).toBe(true);
    expect(textOf(noProduct)).toContain('No product named "Gold Bars"');
    expect(textOf(noProduct)).not.toContain("Saffron");
    expect(await orderCount()).toBe(before);
  });

  it("gives another company's customer or product exactly the reply of one that exists nowhere", async () => {
    const reply = async (email: string, product: string) => {
      const r = await create(alice, { order_number: "SO-9005", customer_email: email, items: [{ product, quantity: 1 }] });
      expect(r.result?.isError).toBe(true);
      return textOf(r);
    };
    // Customer: bob's real email vs an email nobody has, with the echo removed.
    const bobsCustomer = (await reply(BOB_CUSTOMER, "Saffron 1g")).replace(BOB_CUSTOMER, "<email>");
    const nobody = (await reply("ghost@example.test", "Saffron 1g")).replace("ghost@example.test", "<email>");
    expect(bobsCustomer).toBe(nobody);
    // Product: bob's real product vs a product nobody has.
    const bobsProduct = (await reply(ALICE_CUSTOMER, BOB_PRODUCT)).replace(BOB_PRODUCT, "<product>");
    const noProduct = (await reply(ALICE_CUSTOMER, "Ghost Widget")).replace("Ghost Widget", "<product>");
    expect(bobsProduct).toBe(noProduct);
  });

  it.each([
    ["an order number with spaces", { order_number: "SO 9006" }, "order_number"],
    ["a future date", { order_date: "2099-01-01" }, "between 2000-01-01 and today"],
    ["a date that doesn't exist", { order_date: "2026-02-30" }, "YYYY-MM-DD"],
    ["an email that isn't one", { customer_email: "ayesha" }, "email"],
    ["no lines", { items: [] }, "at least one product"],
    ["21 lines", { items: Array.from({ length: 21 }, (_, i) => ({ product: `P${i}`, quantity: 1 })) }, "at most 20 lines"],
    ["a quantity of 0", { items: [{ product: "Saffron 1g", quantity: 0 }] }, "quantity"],
    ["a fractional quantity", { items: [{ product: "Saffron 1g", quantity: 1.5 }] }, "quantity"],
    ["a price (the server sets prices)", { items: [{ product: "Saffron 1g", quantity: 1, unit_price: 1 }] }, ""],
    [
      "the same product twice",
      { items: [{ product: "Saffron 1g", quantity: 1 }, { product: "saffron 1G", quantity: 2 }] },
      "Add the quantities together",
    ],
  ])("refuses %s with a clear error, and writes nothing", async (_name, change, message) => {
    const before = await orderCount();
    const reply = await create(alice, {
      order_number: "SO-9007",
      customer_email: ALICE_CUSTOMER,
      items: [{ product: "Saffron 1g", quantity: 1 }],
      ...change,
    });
    if (message === "") {
      // A price is not an input: it is ignored, and the list price is used.
      expect(reply.result?.isError, textOf(reply)).toBeFalsy();
      expect(orderOf(reply).lines[0]!.unit_price).toBe(await listPrice("Saffron 1g"));
      return;
    }
    expect(reply.result?.isError).toBe(true);
    expect(textOf(reply)).toContain(message);
    expect(await orderCount()).toBe(before);
  });

  it("creates nothing in another company: bob can't see alice's new orders", async () => {
    const listed = await callTool(bob.accessToken, "list_orders", { limit: 50 });
    expect(listed.result?.structuredContent?.orders).toEqual([]);
  });
});
