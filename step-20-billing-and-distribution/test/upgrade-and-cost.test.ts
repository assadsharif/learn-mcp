// Step 20, instructions 4 and 5, through the real /mcp endpoint: the two
// questions (pay on Stripe's page, agree to a report's cost), the limit
// message and its upgrade link, and work that stops when the plan is cancelled.
// Stripe itself is never called: fetch to it is replaced by a fake.
import { env } from "cloudflare:workers";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { rememberCheckout } from "../src/billing-store";
import { handleStripeWebhook, startUpgrade } from "../src/billing";
import { companyUsageFor } from "../src/company-usage";
import { forBilling } from "../src/db";
import { handleQueue, IMPORT_QUEUE } from "../src/imports-consumer";
import { IMPORT_HEADER, type ImportMessage } from "../src/imports";
import { PLANS, PLAN_ENDED, monthKey, planDropped } from "../src/plans";
import { CALLS_PER_REPORT_MONTH } from "../src/report-cost";
import { type ReportParams } from "../src/sales-report-workflow";
import { inTenantTransaction } from "../src/tenant";
import { type Reply, rpc, textOf } from "./mcp";
import { type Connected, connectNewUser } from "./oauth";
import { withOwnerDb } from "./owner-db";
import { worker } from "./worker";

const FORM = { elicitation: { form: {} } };
const URL_MODE = { elicitation: { url: {} } };
const newUser = () => connectNewUser(`up.${crypto.randomUUID().slice(0, 8)}@example.test`);
type Asking = Reply & { result?: { resultType?: string; requestState?: string; inputRequests?: Record<string, { params: { mode: string; message: string; url?: string } }> } };
const tool = (u: Connected, name: string, args: Record<string, unknown>, caps = {}, more: Record<string, unknown> = {}) =>
  rpc(u.accessToken, "tools/call", { name, arguments: args, ...more }, name, caps) as Promise<Asking>;
const used = async (u: Connected) => (await companyUsageFor(u.orgId).snapshot(monthKey(), "free")).used;
const refused = (r: Reply) => Boolean(r.error ?? r.result?.isError);

afterEach(() => vi.restoreAllMocks());

describe("start_upgrade opens Stripe's page, and changes nothing itself", () => {
  let sessions: string[];
  beforeEach(() => {
    sessions = [];
    Object.assign(env, { STRIPE_SECRET_KEY: "sk_test_fake", STRIPE_PRICE_PRO: "price_fake_pro", STRIPE_PRICE_TEAM: "price_fake_team" });
    const real = globalThis.fetch;
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = String(input instanceof Request ? input.url : input);
      if (!url.startsWith("https://api.stripe.com/")) return real(input, init);
      const id = `cs_test_${crypto.randomUUID()}`;
      sessions.push(id);
      return Response.json({ id, url: `https://checkout.stripe.com/c/pay/${id}` });
    });
  });
  afterEach(() => Object.assign(env, { STRIPE_SECRET_KEY: "", STRIPE_PRICE_PRO: "", STRIPE_PRICE_TEAM: "" }));

  it("asks in URL mode, never with a form, and the yes makes no second session and no plan change", async () => {
    const u = await newUser();
    const first = await tool(u, "start_upgrade", { plan: "pro" }, URL_MODE);
    expect(first.result?.resultType).toBe("input_required");
    const ask = first.result!.inputRequests!.checkout!.params;
    expect(ask).toMatchObject({ mode: "url", url: `https://checkout.stripe.com/c/pay/${sessions[0]}` });
    expect(ask).not.toHaveProperty("requestedSchema");

    const second = await tool(u, "start_upgrade", { plan: "pro" }, URL_MODE, { requestState: first.result!.requestState, inputResponses: { checkout: { action: "accept" } } });
    expect(refused(second)).toBe(false);
    expect(textOf(second)).toContain("only once Stripe confirms");
    expect(sessions).toHaveLength(1);
    expect((await tool(u, "get_my_plan", {})).result?.structuredContent).toMatchObject({ plan: "free" });
  });

  it("records the session against the signed-in company, so its webhook upgrades that company", async () => {
    const u = await newUser();
    await tool(u, "start_upgrade", { plan: "team" }, URL_MODE);
    const rows = await withOwnerDb((db) => inTenantTransaction(db, u.orgId, async () => (await db.query("SELECT reference, kind, plan FROM stripe_references WHERE org_id = $1", [u.orgId])).rows));
    expect(rows).toEqual([{ reference: sessions[0], kind: "checkout_session", plan: "team" }]);
  });

  it("gives a plain link to an app that can't open a page itself", async () => {
    const r = await tool(await newUser(), "start_upgrade", { plan: "pro" });
    expect(r.result?.structuredContent).toEqual({ plan: "pro", url: `https://checkout.stripe.com/c/pay/${sessions[0]}` });
  });

  it("refuses an answer sealed for another company, or for another plan", async () => {
    const [a, b] = [await newUser(), await newUser()];
    const state = (await tool(b, "start_upgrade", { plan: "pro" }, URL_MODE)).result!.requestState;
    const answer = { requestState: state, inputResponses: { checkout: { action: "accept" } } };
    expect(refused(await tool(a, "start_upgrade", { plan: "pro" }, URL_MODE, answer))).toBe(true);
    expect(refused(await tool(b, "start_upgrade", { plan: "team" }, URL_MODE, answer))).toBe(true);
  });

  it("a member is refused before Stripe is called", async () => {
    const r = await startUpgrade(env, { orgId: "org_member_test", role: "member" }, "pro");
    expect(r).toMatchObject({ ok: false });
    expect(sessions).toHaveLength(0);
  });
});

describe("the monthly limit", () => {
  // Leaves `left` calls in the month.
  const leave = (u: Connected, left: number) => companyUsageFor(u.orgId).takeCalls(monthKey(), "free", PLANS.free.monthlyCalls - left, "test-fill");

  it("twenty tool calls at once can't go past it", async () => {
    const u = await newUser();
    await leave(u, 7);
    const replies = await Promise.all(Array.from({ length: 20 }, () => tool(u, "get_company_settings", {})));
    expect(replies.filter((r) => !r.result?.isError)).toHaveLength(7);
    expect(replies.filter((r) => r.result?.structuredContent?.code === "PLAN_LIMIT_REACHED")).toHaveLength(13);
    expect(await used(u)).toBe(PLANS.free.monthlyCalls);
  });

  it("the refusal has an upgrade link, and get_my_plan and start_upgrade still answer", async () => {
    const u = await newUser();
    await leave(u, 0);
    const r = await tool(u, "get_company_settings", {});
    expect(r.result?.isError).toBe(true);
    expect(textOf(r)).toContain(`/billing/upgrade?company=${u.orgId}`);
    expect((await tool(u, "get_my_plan", {})).result?.structuredContent).toMatchObject({ remaining: 0 });
    expect(textOf(await tool(u, "start_upgrade", { plan: "pro" }))).toContain("isn't set up"); // no Stripe keys in tests
  });

  it("LISTING_MODE chatgpt keeps the limit and drops every upgrade path", async () => {
    const u = await newUser();
    await leave(u, 0);
    Object.assign(env, { LISTING_MODE: "chatgpt" });
    try {
      const r = await tool(u, "get_company_settings", {});
      expect(r.result?.structuredContent?.code).toBe("PLAN_LIMIT_REACHED");
      expect(JSON.stringify(r.result)).not.toMatch(/https?:|upgrade/i);
      const list = await rpc(u.accessToken, "tools/list", {});
      expect(list.result?.tools?.map((t) => t.name)).not.toContain("start_upgrade");
      expect((await worker.fetch(new Request("http://localhost:8787/billing/upgrade"))).status).toBe(404);
    } finally {
      Object.assign(env, { LISTING_MODE: "" });
    }
  });
});

describe("the upgrade page", () => {
  const open = (org: string, cookie?: string) =>
    worker.fetch(new Request(`http://localhost:8787/billing/upgrade?company=${org}`, { headers: cookie ? { cookie } : {} }));

  it("needs a sign-in, and shows plans only to an admin of that company", async () => {
    const [a, b] = [await newUser(), await newUser()];
    expect((await open(a.orgId)).status).toBe(401);
    expect((await open(b.orgId, a.cookie)).status).toBe(403);
    const mine = await open(a.orgId, a.cookie);
    expect(mine.status).toBe(200);
    expect(await mine.text()).toContain("Pro: 5,000 tool calls a month");
  });
});

describe("a year-long report says what it costs, and asks first", () => {
  const cost = 12 * CALLS_PER_REPORT_MONTH;
  beforeEach(() => {
    vi.spyOn(env.SALES_REPORT, "create").mockResolvedValue({} as WorkflowInstance);
  });

  it("asks in a form with the share of the limit; nothing starts or is charged before the yes", async () => {
    const u = await newUser();
    const first = await tool(u, "start_sales_report", { year: 2025 }, FORM);
    expect(first.result?.resultType).toBe("input_required");
    expect(first.result!.inputRequests!.confirm!.params).toMatchObject({ mode: "form", message: expect.stringContaining(`${cost} of the 200 tool calls your Free plan has each month (30%)`) });
    expect(env.SALES_REPORT.create).not.toHaveBeenCalled();
    expect(await used(u)).toBe(1);

    const yes = { requestState: first.result!.requestState, inputResponses: { confirm: { action: "accept", content: { confirm: true } } } };
    const second = await tool(u, "start_sales_report", { year: 2025 }, FORM, yes);
    expect(refused(second)).toBe(false);
    expect(env.SALES_REPORT.create).toHaveBeenCalledTimes(1);
    expect(await used(u)).toBe(2 + cost);

    // The same yes again: the same report, and no second charge.
    await tool(u, "start_sales_report", { year: 2025 }, FORM, yes);
    expect(await used(u)).toBe(3 + cost);
  });

  it.each([
    ["declined", { action: "decline" }],
    ["left unticked", { action: "accept", content: { confirm: false } }],
  ])("starts nothing when the form is %s", async (_name, answer) => {
    const u = await newUser();
    const first = await tool(u, "start_sales_report", { year: 2025 }, FORM);
    const r = await tool(u, "start_sales_report", { year: 2025 }, FORM, { requestState: first.result!.requestState, inputResponses: { confirm: answer } });
    expect(refused(r)).toBe(true);
    expect(env.SALES_REPORT.create).not.toHaveBeenCalled();
  });

  it("a yes for one year doesn't start another", async () => {
    const u = await newUser();
    const first = await tool(u, "start_sales_report", { year: 2025 }, FORM);
    const r = await tool(u, "start_sales_report", { year: 2024 }, FORM, { requestState: first.result!.requestState, inputResponses: { confirm: { action: "accept", content: { confirm: true } } } });
    expect(refused(r)).toBe(true);
    expect(env.SALES_REPORT.create).not.toHaveBeenCalled();
  });

  it("without forms: refused with the cost, then started with confirm_large", async () => {
    const u = await newUser();
    const first = await tool(u, "start_sales_report", { year: 2025 });
    expect(first.result?.isError).toBe(true);
    expect(textOf(first)).toContain(`${cost} of the 200`);
    expect(refused(await tool(u, "start_sales_report", { year: 2025, confirm_large: true }))).toBe(false);
  });

  it("is refused, and not charged, when the month has too few calls left", async () => {
    const u = await newUser();
    await companyUsageFor(u.orgId).takeCalls(monthKey(), "free", 170, "test-fill");
    const r = await tool(u, "start_sales_report", { year: 2025, confirm_large: true });
    expect(textOf(r)).toContain(`needs ${cost} tool calls`);
    expect(await used(u)).toBe(171);
  });

  it("gives the calls back when the job can't be started", async () => {
    const u = await newUser();
    vi.mocked(env.SALES_REPORT.create).mockRejectedValue(new Error("no"));
    expect(refused(await tool(u, "start_sales_report", { year: 2025, confirm_large: true }))).toBe(true);
    expect(await used(u)).toBe(1);
  });
});

describe("a report of more than a year, started as a task", () => {
  it("states the cost in the task's own question, and two yeses are charged once", async () => {
    const u = await newUser();
    vi.spyOn(env.SALES_REPORT, "create").mockResolvedValue({} as WorkflowInstance);
    const sendEvent = vi.fn(async () => {});
    vi.spyOn(env.SALES_REPORT, "get").mockResolvedValue({ sendEvent, status: async () => ({ status: "waiting" }) } as unknown as WorkflowInstance);
    const caps = { ...FORM, extensions: { "io.modelcontextprotocol/tasks": {} } };
    const started = await tool(u, "generate_sales_report", { from_month: "2024-01", to_month: "2025-12" }, caps);
    const { taskId } = started.result as unknown as { taskId: string };
    // What the run's check-size step does.
    await withOwnerDb((db) => inTenantTransaction(db, u.orgId, () => db.query("UPDATE sales_reports SET status = 'awaiting_size_confirmation' WHERE org_id = $1", [u.orgId])));
    expect(await used(u)).toBe(1);

    const onTask = (method: string, more = {}) => rpc(u.accessToken, `tasks/${method}`, { taskId, ...more }, taskId, caps);
    expect(JSON.stringify((await onTask("get")).result)).toContain("120 of the 200 tool calls your Free plan has each month (60%)");
    const yes = { inputResponses: { "confirm-size": { action: "accept", content: { confirm: true } } } };
    expect((await onTask("update", yes)).error).toBeUndefined();
    expect((await onTask("update", yes)).error).toBeUndefined();
    expect(sendEvent).toHaveBeenCalled();
    expect(await used(u)).toBe(121);
  });
});

describe("a cancellation stops work that is still queued", () => {
  // A real cancellation: signed webhook, looked up from our own record.
  async function buyThenCancel(orgId: string, between: () => Promise<void>) {
    const secret = "whsec_test_not_a_real_secret";
    const [session, subscription] = [`cs_test_${crypto.randomUUID()}`, `sub_${crypto.randomUUID()}`];
    const send = async (type: string, created: number, object: object) => {
      const body = JSON.stringify({ id: `evt_${crypto.randomUUID()}`, type, created, data: { object } });
      const t = Math.floor(Date.now() / 1000);
      const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
      const mac = [...new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`${t}.${body}`)))].map((b) => b.toString(16).padStart(2, "0")).join("");
      const res = await handleStripeWebhook(new Request("https://example.test/stripe/webhook", { method: "POST", headers: { "Stripe-Signature": `t=${t},v1=${mac}` }, body }), { ...env, STRIPE_WEBHOOK_SECRET: secret } as Env);
      expect(res.status).toBe(200);
    };
    const now = Math.floor(Date.now() / 1000);
    await forBilling(orgId, (db) => rememberCheckout(db, orgId, session, "pro"));
    await send("checkout.session.completed", now - 60, { id: session, subscription, payment_status: "paid" });
    await between();
    await send("customer.subscription.deleted", now, { id: subscription });
  }

  it("an import queued on Pro saves no order after the plan is cancelled", async () => {
    const u = await newUser();
    let sent: ImportMessage[] = [];
    vi.spyOn(env.ORDER_IMPORTS, "sendBatch").mockImplementation(async (batch) => {
      sent = [...batch].map((m) => m.body as ImportMessage);
      return { metadata: { metrics: { backlogCount: 0, backlogBytes: 0 } } };
    });
    await buyThenCancel(u.orgId, async () => {
      const r = await tool(u, "bulk_import_orders", { csv: `${IMPORT_HEADER.join(",")}\nSO-9001,2025-01-05,a@b.test,Anything,1` });
      expect(refused(r)).toBe(false);
    });
    expect(sent[0]!.plan).toBe("pro");
    const ack = vi.fn();
    await handleQueue({ queue: IMPORT_QUEUE, messages: sent.map((body) => ({ body, attempts: 1, ack, retry: vi.fn() })), retryAll: vi.fn() } as unknown as MessageBatch);
    expect(ack).toHaveBeenCalledTimes(1);
    const status = await tool(u, "get_import_status", { import_id: sent[0]!.importId });
    expect(JSON.stringify(status.result)).toContain(PLAN_ENDED);
    const orders = await withOwnerDb((db) => inTenantTransaction(db, u.orgId, async () => (await db.query("SELECT 1 FROM orders WHERE org_id = $1", [u.orgId])).rowCount));
    expect(orders).toBe(0);
  });

  it("a report queued on Pro is cancelled at its first check, and adds up nothing", async () => {
    const u = await newUser();
    let params: ReportParams | undefined;
    const create = env.SALES_REPORT.create.bind(env.SALES_REPORT);
    vi.spyOn(env.SALES_REPORT, "create").mockImplementation(async (o) => {
      params = o!.params as ReportParams;
      return {} as WorkflowInstance;
    });
    await buyThenCancel(u.orgId, async () => {
      expect(refused(await tool(u, "start_sales_report", { year: 2025, confirm_large: true }))).toBe(false);
    });
    expect(params!.plan).toBe("pro");
    const run = await create({ id: `rpt-${params!.reportId}`, params });
    await vi.waitFor(async () => expect((await run.status()).status).toBe("complete"), { timeout: 15_000, interval: 100 });
    expect((await run.status()).output).toMatchObject({ outcome: "cancelled" });
    const row = await withOwnerDb((db) =>
      inTenantTransaction(db, u.orgId, async () => ({
        ...(await db.query("SELECT status, reason FROM sales_reports WHERE org_id = $1", [u.orgId])).rows[0],
        lines: (await db.query("SELECT 1 FROM sales_report_lines WHERE org_id = $1", [u.orgId])).rowCount,
      })),
    );
    expect(row).toEqual({ status: "cancelled", reason: PLAN_ENDED, lines: 0 });
  });

  it("the same plan, or a bigger one, lets queued work go on", () => {
    expect([planDropped("pro", "free"), planDropped("team", "pro")]).toEqual([true, true]);
    expect([planDropped("pro", "pro"), planDropped("free", "free"), planDropped("free", "pro")]).toEqual([false, false, false]);
  });
});
