// The draft order tools (step 11, instruction 4), end to end through /mcp:
// add_to_draft, view_draft, clear_draft and submit_draft. The draft lives in
// the caller's UserState Durable Object; only submit_draft writes to Neon,
// through create_order's own logic.
import { beforeAll, describe, expect, it } from "vitest";
import { seedCompany } from "../scripts/seed.ts";
import { inTenantTransaction } from "../src/tenant";
import { type Draft, userStateFor } from "../src/user-state";
import { callTool, rpc, textOf } from "./mcp";
import { withOwnerDb } from "./owner-db";
import { connectNewUser, type Connected } from "./oauth";

const CUSTOMER = "buy@ayeshatraders.example";
let alice: Connected;

beforeAll(async () => {
  alice = await connectNewUser("alice.draft@example.test");
  await withOwnerDb((db) => seedCompany(db, alice.orgId));
});

const call = (tool: string, args: Record<string, unknown> = {}) => callTool(alice.accessToken, tool, args);
const draftOf = async (): Promise<Draft> => (await call("view_draft")).result?.structuredContent?.draft as Draft;
const ordersNumbered = async (n: string) =>
  withOwnerDb((db) =>
    inTenantTransaction(db, alice.orgId, async () =>
      Number((await db.query("SELECT count(*) AS n FROM orders WHERE org_id = $1 AND order_number = $2", [alice.orgId, n])).rows[0].n),
    ),
  );

describe("the draft tools", () => {
  it("are listed with the right annotations", async () => {
    const tools = (await rpc(alice.accessToken, "tools/list", {})).result?.tools ?? [];
    const ann = (name: string) => tools.find((t) => t.name === name)?.annotations;
    expect(ann("view_draft")).toMatchObject({ readOnlyHint: true, destructiveHint: false });
    expect(ann("add_to_draft")).toMatchObject({ readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false });
    expect(ann("clear_draft")).toMatchObject({ readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false });
    expect(ann("submit_draft")).toMatchObject({ readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false });
  });

  it("build a draft over several calls, view it, and clear it", async () => {
    await call("clear_draft");
    expect((await draftOf()).lines).toEqual([]);

    await call("add_to_draft", { product: "Cooking Oil 1L", quantity: 2, customer_email: CUSTOMER });
    await call("add_to_draft", { product: "Basmati Rice 5kg", quantity: 1 });
    // The same product in another case adds to its line.
    const third = await call("add_to_draft", { product: "cooking oil 1l", quantity: 3 });
    expect(third.result?.isError).toBeFalsy();

    const draft = await draftOf();
    expect(draft.customer_email).toBe(CUSTOMER);
    expect(draft.lines).toEqual([
      { product: "Basmati Rice 5kg", quantity: 1 },
      { product: "Cooking Oil 1L", quantity: 5 },
    ]);
    expect(draft.updated_at).not.toBeNull();

    const cleared = await call("clear_draft");
    expect(cleared.result?.structuredContent).toEqual({ cleared_lines: 2 });
    expect((await draftOf()).lines).toEqual([]);
  });

  it("refuse, with a reason, what the draft or the schema can't hold", async () => {
    await call("clear_draft");
    // The schema: a quantity out of range never reaches the object.
    expect((await call("add_to_draft", { product: "Cooking Oil 1L", quantity: 0 })).result?.isError).toBe(true);
    // The object: one line can't grow past 1000.
    await call("add_to_draft", { product: "Cooking Oil 1L", quantity: 900 });
    const over = await call("add_to_draft", { product: "Cooking Oil 1L", quantity: 200 });
    expect(over.result?.isError).toBe(true);
    expect(textOf(over)).toContain("at most 1000");
    expect((await draftOf()).lines).toEqual([{ product: "Cooking Oil 1L", quantity: 900 }]);
    // Submitting needs lines and a customer.
    await call("clear_draft");
    const empty = await call("submit_draft", { order_number: "DRAFT-EMPTY-1" });
    expect(empty.result?.isError).toBe(true);
    expect(textOf(empty)).toContain("empty");
    await call("add_to_draft", { product: "Cooking Oil 1L", quantity: 1 });
    const noCustomer = await call("submit_draft", { order_number: "DRAFT-NOCUST-1" });
    expect(noCustomer.result?.isError).toBe(true);
    expect(textOf(noCustomer)).toContain("customer");
    expect(await ordersNumbered("DRAFT-NOCUST-1")).toBe(0);
  });

  it("submit_draft writes exactly one order, then clears the draft", async () => {
    await call("clear_draft");
    await call("add_to_draft", { product: "Cooking Oil 1L", quantity: 2, customer_email: CUSTOMER });
    await call("add_to_draft", { product: "Basmati Rice 5kg", quantity: 1 });
    const reply = await call("submit_draft", { order_number: "DRAFT-1001" });
    expect(reply.result?.isError, textOf(reply)).toBeFalsy();
    expect(reply.result?.structuredContent).toMatchObject({ already_saved: false, draft_cleared: true });
    const order = reply.result?.structuredContent?.order as { lines: { product: string; quantity: number }[]; units: number };
    expect(order.units).toBe(3);
    expect(await ordersNumbered("DRAFT-1001")).toBe(1);
    expect((await draftOf()).lines).toEqual([]);

    // The same call again: nothing to submit, and still one order.
    const again = await call("submit_draft", { order_number: "DRAFT-1001" });
    expect(again.result?.isError).toBe(true);
    expect(await ordersNumbered("DRAFT-1001")).toBe(1);
  });

  it("a refused save (unknown product) keeps the draft, unlocked, so it can be fixed", async () => {
    await call("clear_draft");
    await call("add_to_draft", { product: "Ghost Widget", quantity: 1, customer_email: CUSTOMER });
    const reply = await call("submit_draft", { order_number: "DRAFT-GHOST-1" });
    expect(reply.result?.isError).toBe(true);
    expect(textOf(reply)).toContain("draft is kept");
    const draft = await draftOf();
    expect(draft.lines).toEqual([{ product: "Ghost Widget", quantity: 1 }]);
    expect(draft.submitting_order_number).toBeNull();
    expect(await ordersNumbered("DRAFT-GHOST-1")).toBe(0);
  });

  it("an order number another order already uses is refused, and the draft is kept", async () => {
    await call("clear_draft");
    await call("add_to_draft", { product: "Cooking Oil 1L", quantity: 1, customer_email: CUSTOMER });
    // DRAFT-1001 was saved above with different contents.
    const reply = await call("submit_draft", { order_number: "DRAFT-1001" });
    expect(reply.result?.isError).toBe(true);
    expect(textOf(reply)).toContain("isn't this draft");
    expect((await draftOf()).lines).toHaveLength(1);
    expect(await ordersNumbered("DRAFT-1001")).toBe(1);
  });

  it("if a submit stopped before saving, the draft is kept and locked, and the retry saves it once", async () => {
    await call("clear_draft");
    await call("add_to_draft", { product: "Cooking Oil 1L", quantity: 4, customer_email: CUSTOMER });
    // The failure point: the draft was locked to the number, then the call
    // died before Neon saved anything (a network error, a timeout).
    const begun = await userStateFor(alice).beginSubmit("DRAFT-2001");
    expect(begun.ok).toBe(true);
    expect(await ordersNumbered("DRAFT-2001")).toBe(0);

    const draft = await draftOf();
    expect(draft.lines).toEqual([{ product: "Cooking Oil 1L", quantity: 4 }]);
    expect(draft.submitting_order_number).toBe("DRAFT-2001");
    // Locked: it can't change under the unfinished submit.
    expect((await call("add_to_draft", { product: "Basmati Rice 5kg", quantity: 1 })).result?.isError).toBe(true);

    const retry = await call("submit_draft", { order_number: "DRAFT-2001" });
    expect(retry.result?.structuredContent).toMatchObject({ already_saved: false, draft_cleared: true });
    expect(await ordersNumbered("DRAFT-2001")).toBe(1);
  });

  it("if the order was saved but the draft not cleared, the retry creates no second order", async () => {
    await call("clear_draft");
    await call("add_to_draft", { product: "Basmati Rice 5kg", quantity: 2, customer_email: CUSTOMER });
    // The failure point: locked, then the order was saved in Neon (here with
    // create_order and the same contents), then the clearing was lost.
    expect((await userStateFor(alice).beginSubmit("DRAFT-3001")).ok).toBe(true);
    const saved = await call("create_order", { order_number: "DRAFT-3001", customer_email: CUSTOMER, items: [{ product: "Basmati Rice 5kg", quantity: 2 }] });
    expect(saved.result?.isError, textOf(saved)).toBeFalsy();
    expect((await draftOf()).lines).toHaveLength(1);

    const retry = await call("submit_draft", { order_number: "DRAFT-3001" });
    expect(retry.result?.isError, textOf(retry)).toBeFalsy();
    expect(retry.result?.structuredContent).toMatchObject({ already_saved: true, draft_cleared: true });
    expect(await ordersNumbered("DRAFT-3001")).toBe(1);
    expect((await draftOf()).lines).toEqual([]);
  });
});

describe("drafts across companies, through /mcp", () => {
  let bob: Connected;

  beforeAll(async () => {
    bob = await connectNewUser("bob.draft@example.test");
  });

  it("one company's draft is invisible to another, whatever IDs the arguments name", async () => {
    await call("clear_draft");
    await call("add_to_draft", { product: "Cooking Oil 1L", quantity: 7, customer_email: CUSTOMER });
    const spoof = { org_id: alice.orgId, orgId: alice.orgId, user_id: alice.userId, userId: alice.userId };

    const bobView = await callTool(bob.accessToken, "view_draft", spoof);
    expect(JSON.stringify(bobView)).not.toContain("Cooking Oil");
    expect((bobView.result?.structuredContent?.draft as Draft).lines).toEqual([]);

    // Bob clearing "alice's" draft clears only his own.
    await callTool(bob.accessToken, "clear_draft", spoof);
    expect((await draftOf()).lines).toEqual([{ product: "Cooking Oil 1L", quantity: 7 }]);
    await call("clear_draft");
  });
});
