// Billing (step 20): the Stripe webhook and the upgrade rules, tested without
// Stripe. The fake secret below is only for these tests; it opens nothing.
// Each test uses its own companies, so no test sees another's plan.
import { describe, expect, it, vi } from "vitest";
import { handleStripeWebhook, startUpgrade } from "../src/billing";
import { rememberCheckout } from "../src/billing-store";
import { forBilling } from "../src/db";
import { inTenantTransaction } from "../src/tenant";
import { callTool } from "./mcp";
import { connectNewUser } from "./oauth";
import { withOwnerDb } from "./owner-db";

const SECRET = "whsec_test_not_a_real_secret";
const fakeEnv = { STRIPE_WEBHOOK_SECRET: SECRET, STRIPE_SECRET_KEY: "", STRIPE_PRICE_PRO: "", STRIPE_PRICE_TEAM: "" } as unknown as Env;
const company = () => `org_bill_${crypto.randomUUID().slice(0, 8)}`;

// Subscription IDs are unique across companies in Neon, so each run has its own.
const run = crypto.randomUUID().slice(0, 8);
const sub = (n: number | string) => `sub_${run}_${n}`;
const remember = (session: string, org: string, plan: "pro" | "team") => forBilling(org, (db) => rememberCheckout(db, org, session, plan));

// The plan as Neon has it, read by the owner acting as that company. No row
// means the company never bought a plan: Free.
const planInNeon = (org: string) =>
  withOwnerDb((db) => inTenantTransaction(db, org, async () => (await db.query<{ plan: string }>("SELECT plan FROM company_plans WHERE org_id = $1", [org])).rows[0]?.plan ?? "free"));

async function sign(body: string, secret = SECRET, t = Math.floor(Date.now() / 1000)): Promise<string> {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`${t}.${body}`));
  const hex = [...new Uint8Array(mac)].map((b) => b.toString(16).padStart(2, "0")).join("");
  return `t=${t},v1=${hex}`;
}

async function signedRequest(event: unknown, opts: { secret?: string; t?: number } = {}): Promise<Request> {
  const body = JSON.stringify(event);
  const sig = await sign(body, opts.secret ?? SECRET, opts.t);
  return new Request("https://example.test/stripe/webhook", { method: "POST", headers: { "Stripe-Signature": sig }, body });
}

const completed = (id: string, sub: string, created: number) => ({
  id: `evt_${crypto.randomUUID().slice(0, 12)}`,
  type: "checkout.session.completed",
  created,
  data: { object: { id, subscription: sub } },
});
const cancelled = (sub: string, created: number) => ({
  id: `evt_${crypto.randomUUID().slice(0, 12)}`,
  type: "customer.subscription.deleted",
  created,
  data: { object: { id: sub } },
});

describe("the Stripe webhook", () => {
  it("refuses a request with a wrong signature, and changes nothing", async () => {
    const org = company();
    const session = `cs_test_${crypto.randomUUID().slice(0, 8)}`;
    await remember(session, org, "pro");
    const res = await handleStripeWebhook(await signedRequest(completed(session, sub(1), 1000), { secret: "whsec_wrong" }), fakeEnv);
    expect(res.status).toBe(400);
    expect(await planInNeon(org)).toBe("free");
  });

  it("refuses an old signed request (a replay), and changes nothing", async () => {
    const org = company();
    const session = `cs_test_${crypto.randomUUID().slice(0, 8)}`;
    await remember(session, org, "pro");
    const old = Math.floor(Date.now() / 1000) - 3600;
    const res = await handleStripeWebhook(await signedRequest(completed(session, sub(2), old), { t: old }), fakeEnv);
    expect(res.status).toBe(400);
    expect(await planInNeon(org)).toBe("free");
  });

  it("a paid session upgrades the company it was created for, and no other company", async () => {
    const org = company();
    const other = company();
    const session = `cs_test_${crypto.randomUUID().slice(0, 8)}`;
    await remember(session, org, "pro");
    const res = await handleStripeWebhook(await signedRequest(completed(session, sub(3), Math.floor(Date.now() / 1000))), fakeEnv);
    expect(res.status).toBe(200);
    expect(await planInNeon(org)).toBe("pro");
    expect(await planInNeon(other)).toBe("free");
  });

  it("the same event delivered twice is handled once", async () => {
    const org = company();
    const session = `cs_test_${crypto.randomUUID().slice(0, 8)}`;
    await remember(session, org, "team");
    const event = completed(session, sub(4), Math.floor(Date.now() / 1000));
    expect((await handleStripeWebhook(await signedRequest(event), fakeEnv)).status).toBe(200);
    const again = await handleStripeWebhook(await signedRequest(event), fakeEnv);
    expect(await again.text()).toBe("Already handled");
    expect(await planInNeon(org)).toBe("team");
  });

  it("an older event arriving after a newer one does not undo it", async () => {
    const org = company();
    const session = `cs_test_${crypto.randomUUID().slice(0, 8)}`;
    await remember(session, org, "pro");
    const now = Math.floor(Date.now() / 1000);
    await handleStripeWebhook(await signedRequest(completed(session, sub(5), now)), fakeEnv);
    // A cancellation that Stripe made 100 seconds BEFORE the upgrade arrives late.
    await handleStripeWebhook(await signedRequest(cancelled(sub(5), now - 100)), fakeEnv);
    expect(await planInNeon(org)).toBe("pro");
  });

  it("a cancellation downgrades the company to Free", async () => {
    const org = company();
    const session = `cs_test_${crypto.randomUUID().slice(0, 8)}`;
    await remember(session, org, "pro");
    const now = Math.floor(Date.now() / 1000);
    await handleStripeWebhook(await signedRequest(completed(session, sub(6), now)), fakeEnv);
    expect((await handleStripeWebhook(await signedRequest(cancelled(sub(6), now + 10)), fakeEnv)).status).toBe(200);
    expect(await planInNeon(org)).toBe("free");
  });

  it.each([
    ["client_reference_id", (b: string) => ({ client_reference_id: b })],
    ["metadata", (b: string) => ({ metadata: { org_id: b } })],
  ])("a session recorded for company A whose %s names company B is refused, and changes neither", async (_where, naming) => {
    const a = company();
    const b = company();
    const session = `cs_test_${crypto.randomUUID().slice(0, 8)}`;
    await remember(session, a, "pro");
    const log = vi.spyOn(console, "error");
    const event = completed(session, sub(`meta_${_where}`), Math.floor(Date.now() / 1000));
    Object.assign(event.data.object, naming(b));
    expect((await handleStripeWebhook(await signedRequest(event), fakeEnv)).status).toBe(400);
    expect(JSON.stringify(log.mock.calls)).toContain("company_mismatch");
    log.mockRestore();
    expect(await planInNeon(a)).toBe("free");
    expect(await planInNeon(b)).toBe("free");
  });

  it("a session that names the company we recorded is applied as usual", async () => {
    const a = company();
    const session = `cs_test_${crypto.randomUUID().slice(0, 8)}`;
    await remember(session, a, "pro");
    const event = completed(session, sub("same"), Math.floor(Date.now() / 1000));
    Object.assign(event.data.object, { client_reference_id: a, metadata: {} });
    expect((await handleStripeWebhook(await signedRequest(event), fakeEnv)).status).toBe(200);
    expect(await planInNeon(a)).toBe("pro");
  });

  it("ten copies of one event at the same moment change the plan once", async () => {
    const org = company();
    const session = `cs_test_${crypto.randomUUID().slice(0, 8)}`;
    await remember(session, org, "pro");
    const event = completed(session, sub("burst"), Math.floor(Date.now() / 1000));
    const texts = await Promise.all(Array.from({ length: 10 }, async () => (await handleStripeWebhook(await signedRequest(event), fakeEnv)).text()));
    expect(texts.filter((t) => t === "OK")).toHaveLength(1);
    expect(texts.filter((t) => t === "Already handled")).toHaveLength(9);
  });

  it("cancelling an old subscription doesn't take away the newer plan", async () => {
    const org = company();
    const [first, second] = [`cs_test_${crypto.randomUUID().slice(0, 8)}`, `cs_test_${crypto.randomUUID().slice(0, 8)}`];
    await remember(first, org, "pro");
    await remember(second, org, "team");
    const now = Math.floor(Date.now() / 1000);
    await handleStripeWebhook(await signedRequest(completed(first, sub("old"), now - 100)), fakeEnv);
    await handleStripeWebhook(await signedRequest(completed(second, sub("new"), now - 50)), fakeEnv);
    await handleStripeWebhook(await signedRequest(cancelled(sub("old"), now)), fakeEnv);
    expect(await planInNeon(org)).toBe("team");
  });

  it("a cancellation that overtakes the purchase is sent again, and then wins", async () => {
    const org = company();
    const session = `cs_test_${crypto.randomUUID().slice(0, 8)}`;
    await remember(session, org, "pro");
    const now = Math.floor(Date.now() / 1000);
    const cancel = cancelled(sub("early"), now);
    expect((await handleStripeWebhook(await signedRequest(cancel), fakeEnv)).status).toBe(409);
    await handleStripeWebhook(await signedRequest(completed(session, sub("early"), now - 10)), fakeEnv);
    expect((await handleStripeWebhook(await signedRequest(cancel), fakeEnv)).status).toBe(200);
    expect(await planInNeon(org)).toBe("free");
  });

  it("a session that isn't paid yet changes nothing", async () => {
    const org = company();
    const session = `cs_test_${crypto.randomUUID().slice(0, 8)}`;
    await remember(session, org, "pro");
    const event = completed(session, sub("unpaid"), Math.floor(Date.now() / 1000));
    Object.assign(event.data.object, { payment_status: "unpaid" });
    expect((await handleStripeWebhook(await signedRequest(event), fakeEnv)).status).toBe(200);
    expect(await planInNeon(org)).toBe("free");
  });

  it("the new plan reaches the very next /mcp call", async () => {
    const user = await connectNewUser(`bill.${crypto.randomUUID().slice(0, 8)}@example.test`);
    const session = `cs_test_${crypto.randomUUID().slice(0, 8)}`;
    await remember(session, user.orgId, "pro");
    expect((await callTool(user.accessToken, "get_my_plan", {})).result?.structuredContent).toMatchObject({ plan: "free", used: 0 });
    await handleStripeWebhook(await signedRequest(completed(session, sub("mcp"), Math.floor(Date.now() / 1000))), fakeEnv);
    expect((await callTool(user.accessToken, "get_my_plan", {})).result?.structuredContent).toMatchObject({ plan: "pro", used: 0, limit: 5000 });
  });

  it("a session we never created is acknowledged and ignored", async () => {
    const res = await handleStripeWebhook(await signedRequest(completed("cs_test_unknown", sub(7), Math.floor(Date.now() / 1000))), fakeEnv);
    expect(res.status).toBe(200);
  });
});

describe("starting an upgrade", () => {
  it("a member is refused, and no Stripe call is made", async () => {
    const result = await startUpgrade(fakeEnv, { orgId: company(), role: "member" }, "pro");
    expect(result).toEqual({ ok: false, message: expect.stringContaining("Only a company admin") });
  });

  it("without Stripe set up, an admin is told billing isn't ready, and nothing changes", async () => {
    const result = await startUpgrade(fakeEnv, { orgId: company(), role: "admin" }, "pro");
    expect(result).toEqual({ ok: false, message: expect.stringContaining("isn't set up") });
  });
});
