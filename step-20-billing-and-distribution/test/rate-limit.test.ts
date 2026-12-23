// The write rate limit (step 11, instruction 5): at most 20 write-tool calls
// per person per company in any 60 seconds, counted in the caller's UserState
// Durable Object. test/reset-write-limits.ts empties the counters before each
// test, and each test uses its own people, so no test sees another's calls.
import { describe, expect, it } from "vitest";
import { RATE_LIMITED } from "../src/rate-limit";
import { WRITE_LIMIT, WRITE_WINDOW_MS, userStateFor } from "../src/user-state";
import { callTool, rpc, textOf } from "./mcp";
import { connectNewUser } from "./oauth";

// A made-up person, unique to the test, for calling the object directly.
const somebody = (org = `org_rl_${crypto.randomUUID().slice(0, 8)}`) => ({ orgId: org, userId: `u_rl_${crypto.randomUUID().slice(0, 8)}` });

describe("the limit inside UserState", () => {
  it("25 calls at the same moment: exactly 20 allowed, 5 refused with a wait", async () => {
    const state = userStateFor(somebody());
    const results = await Promise.all(Array.from({ length: 25 }, () => state.takeWriteSlot()));
    const allowed = results.filter((r) => r.ok);
    const refused = results.filter((r) => !r.ok);
    expect(allowed).toHaveLength(WRITE_LIMIT);
    expect(refused).toHaveLength(5);
    for (const r of refused) {
      expect(r.retryAfterSeconds).toBeGreaterThan(0);
      expect(r.retryAfterSeconds).toBeLessThanOrEqual(WRITE_WINDOW_MS / 1000);
    }
  });

  it("the window slides: a slot frees exactly when the oldest call turns 60 seconds old", async () => {
    const state = userStateFor(somebody());
    const t0 = Date.now();
    // 10 calls at 0 s and 10 at 30 s: the limit is reached.
    for (let i = 0; i < 10; i++) expect((await state.takeWriteSlot(t0)).ok).toBe(true);
    for (let i = 0; i < 10; i++) expect((await state.takeWriteSlot(t0 + 30_000)).ok).toBe(true);

    // At 45 s the first 10 are only 45 s old: refused, and told to wait 15 s.
    expect(await state.takeWriteSlot(t0 + 45_000)).toEqual({ ok: false, retryAfterSeconds: 15 });
    // Refusals aren't counted, so asking again changes nothing.
    expect(await state.takeWriteSlot(t0 + 45_000)).toEqual({ ok: false, retryAfterSeconds: 15 });

    // Just past 60 s the first 10 have left the window: 10 slots are free...
    for (let i = 0; i < 10; i++) expect((await state.takeWriteSlot(t0 + 60_001)).ok).toBe(true);
    // ...and no more, because the 10 from 30 s are still inside it.
    expect((await state.takeWriteSlot(t0 + 60_001)).ok).toBe(false);
  });

  it("is per person and per company: one person at the limit doesn't slow anyone else", async () => {
    const busy = somebody();
    for (let i = 0; i < WRITE_LIMIT; i++) await userStateFor(busy).takeWriteSlot();
    expect((await userStateFor(busy).takeWriteSlot()).ok).toBe(false);

    // A colleague in the same company.
    expect((await userStateFor({ orgId: busy.orgId, userId: somebody().userId }).takeWriteSlot()).ok).toBe(true);
    // The same user ID in another company: another object, its own limit.
    expect((await userStateFor({ orgId: somebody().orgId, userId: busy.userId }).takeWriteSlot()).ok).toBe(true);
  });
});

describe("the limit through /mcp", () => {
  it("the 21st write in a minute is refused with RATE_LIMITED and a wait; read tools still answer", async () => {
    const user = await connectNewUser(`rl.draft.${crypto.randomUUID().slice(0, 8)}@example.test`);
    for (let i = 1; i <= WRITE_LIMIT; i++) {
      const reply = await callTool(user.accessToken, "add_to_draft", { product: "Cooking Oil 1L", quantity: 1 });
      expect(reply.result?.isError, `call ${i}: ${textOf(reply)}`).toBeFalsy();
    }

    const refused = await callTool(user.accessToken, "add_to_draft", { product: "Cooking Oil 1L", quantity: 1 });
    expect(refused.result?.isError).toBe(true);
    expect(refused.result?.structuredContent).toMatchObject({ code: RATE_LIMITED, limit: 20, windowSeconds: 60 });
    const wait = (refused.result?.structuredContent as { retryAfterSeconds: number }).retryAfterSeconds;
    expect(wait).toBeGreaterThan(0);
    expect(wait).toBeLessThanOrEqual(60);
    expect(textOf(refused)).toContain(`Try again in ${wait} second(s)`);

    // The refused call changed nothing: still 20, not 21.
    const view = await callTool(user.accessToken, "view_draft", {});
    expect(view.result?.isError).toBeFalsy();
    expect(view.result?.structuredContent?.draft).toMatchObject({ lines: [{ product: "Cooking Oil 1L", quantity: 20 }] });
    // Read tools aren't limited.
    for (let i = 0; i < 5; i++) expect((await callTool(user.accessToken, "list_my_companies", {})).result?.isError).toBeFalsy();
  });

  // Valid arguments for every write tool, so each call passes its schema and
  // reaches the limit. The first test fails if a write tool is added without
  // an entry here, so a new write tool is always checked.
  const WRITE_CALLS: Record<string, Record<string, unknown>> = {
    add_policy_document: { document_id: "rl-probe", title: "Probe", rules: "1. A probe rule.\n" },
    add_to_draft: { product: "Cooking Oil 1L", quantity: 1 },
    approve_report: { report_id: "6d1c2b3a-4e5f-4a7b-8c9d-0e1f2a3b4c5d" },
    bulk_import_orders: { csv: "order_number,order_date,customer_email,product,quantity\nRL-3,2025-01-15,buy@ayeshatraders.example,Cooking Oil 1L,1" },
    clear_draft: {},
    create_order: { order_number: "RL-1", customer_email: "buy@ayeshatraders.example", items: [{ product: "Cooking Oil 1L", quantity: 1 }] },
    generate_sales_report: { from_month: "2026-01", to_month: "2026-02" },
    invite_member: { email: "rl.invitee@example.test" },
    remove_member: { email: "rl.nobody@example.test" },
    start_sales_report: { year: 2025 },
    start_upgrade: { plan: "pro" },
    submit_draft: { order_number: "RL-2" },
    update_company_playbook: { sales_targets: ["A probe target"] },
    update_company_settings: { currency: "PKR" },
    // Step 15: changes the company's monthly target (not read-only).
    set_monthly_sales_target: { target: 5000 },
  };

  it("every tool that isn't read-only is limited, and no read-only tool is", async () => {
    const user = await connectNewUser(`rl.all.${crypto.randomUUID().slice(0, 8)}@example.test`);
    const tools = (await rpc(user.accessToken, "tools/list", {})).result?.tools ?? [];
    const writes = tools.filter((t) => t.annotations?.readOnlyHint !== true).map((t) => t.name).sort();
    expect(writes).toEqual(Object.keys(WRITE_CALLS).sort());

    // Use up the user's slots directly, then try each write tool.
    for (let i = 0; i < WRITE_LIMIT; i++) await userStateFor(user).takeWriteSlot();
    for (const tool of writes) {
      const reply = await callTool(user.accessToken, tool, WRITE_CALLS[tool]!);
      expect(reply.result?.structuredContent?.code, `${tool}: ${textOf(reply)}`).toBe(RATE_LIMITED);
    }
    // And a read-only tool still answers.
    expect((await callTool(user.accessToken, "view_draft", {})).result?.isError).toBeFalsy();
  });
});
