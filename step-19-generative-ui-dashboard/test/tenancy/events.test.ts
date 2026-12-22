// Events (step 15, instruction 6): the outbox, list_recent_events, the Events
// extension's webhook delivery, and the queue consumer, through the real
// /mcp endpoint and the Worker's own queue() handler.
//
// What is proven:
//   - create_order writes order.created in the same transaction: a refused
//     or rolled-back order writes none; the payload holds no personal data
//   - sales.threshold_reached fires ONCE per month and target, admins set
//     the target, members can't
//   - TENANT ISOLATION: company A's events never reach company B (dedicated
//     tier) or company C (shared tier, same tables as A), neither through
//     list_recent_events nor through a webhook subscription
//   - a duplicate queue message delivers nothing twice, and every copy of an
//     event carries the same eventId
//   - a subscriber removed from the company gets nothing more, and their
//     subscription is ended
//   - webhook URLs are checked (https, no private or local address, no
//     redirects) before the server ever calls them
import { createExecutionContext, createMessageBatch, getQueueResult } from "cloudflare:test";
import { env } from "cloudflare:workers";
import type { WebhookSendRequest } from "@modelcontextprotocol/server/ext/events";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { seedCompany } from "../../scripts/seed.ts";
import { destinationProblem, isPrivateIp, safeWebhookSender, urlProblem } from "../../src/event-webhooks";
import { listSubscriptions } from "../../src/event-hub";
import { EVENTS_DEAD_LETTER_QUEUE, EVENTS_QUEUE, type EventsMessage, webhookTransport } from "../../src/events-extension";
import { publishCompany, sweepOutboxes } from "../../src/events-consumer";
import worker from "../../src/index";
import { inTenantTransaction } from "../../src/tenant";
import { callTool, rpc, textOf } from "../mcp";
import { connectNewUser, signUp, tokenFor } from "../oauth";
import { withOwnerDb } from "../owner-db";
import { type Companies, twoCompanies } from "./companies";

const EVENTS_CAP = { extensions: { "io.modelcontextprotocol/events": {} } };
const OIL = "Cooking Oil 1L";
const A_CUSTOMER = "buy@ayeshatraders.example";

let c: Companies;
let cToken: string; // company C: shared tier, same tables as A
let cOrgId: string;
let sent: EventsMessage[];
let posts: { url: string; headers: Record<string, string>; body: string }[];
const realSend = webhookTransport.send;

beforeAll(async () => {
  c = await twoCompanies("events");
  const charlie = await connectNewUser("c-admin.events@tenancy.test");
  await withOwnerDb((db) => seedCompany(db, charlie.orgId));
  cToken = charlie.accessToken;
  cOrgId = charlie.orgId;
});

// A fake receiver for every webhook: it answers the endpoint check by
// echoing the challenge, and records every event POST. Nothing reaches the
// network.
beforeEach(() => {
  sent = [];
  posts = [];
  vi.spyOn(env.EVENTS, "send").mockImplementation(async (body) => {
    sent.push(body as EventsMessage);
    return undefined as never;
  });
  webhookTransport.send = async (req: WebhookSendRequest) => {
    const body = JSON.parse(req.body) as { type?: string; challenge?: string };
    if (body.type === "verification") return { status: 200, body: JSON.stringify({ challenge: body.challenge }) };
    posts.push({ url: req.url, headers: { ...req.headers }, body: req.body });
    return { status: 200, body: "" };
  };
});
afterEach(() => {
  vi.restoreAllMocks();
  webhookTransport.send = realSend;
});

let counter = 0;
const nextNumber = (p: string) => `${p}-${Date.now().toString(36)}-${++counter}`;
const order = (token: string, number = nextNumber("EV"), quantity = 1) =>
  callTool(token, "create_order", { order_number: number, customer_email: A_CUSTOMER, items: [{ product: OIL, quantity }] });
const recent = (token: string, args: Record<string, unknown> = {}) => callTool(token, "list_recent_events", args);
type Ev = { event_id: string; name: string; cursor: string; data: Record<string, unknown> };
const eventsIn = (reply: Awaited<ReturnType<typeof recent>>) => (reply.result?.structuredContent as { events: Ev[] }).events;

const asOwner = <T>(orgId: string, sql: string, params: unknown[] = []) =>
  withOwnerDb((db) => inTenantTransaction(db, orgId, async (tx) => (await tx.query(sql, params)).rows as T[]));

// Delivers queue message bodies to the Worker's queue() handler.
async function deliver(bodies: unknown[], queue = EVENTS_QUEUE) {
  const batch = createMessageBatch(queue, bodies.map((body, i) => ({ id: `m${i}`, timestamp: new Date(), attempts: 1, body })));
  const ctx = createExecutionContext();
  await worker.queue(batch);
  return getQueueResult(batch, ctx);
}

const secret = () => {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return `whsec_${btoa(String.fromCharCode(...bytes))}`;
};
const subscribe = (token: string, name: string, url: string, key = secret()) =>
  rpc(token, "events/subscribe", { name, arguments: {}, delivery: { mode: "webhook", url, secret: key } }, name, EVENTS_CAP);

// Standard Webhooks: v1,base64(HMAC-SHA256(secret, "<id>.<timestamp>.<body>")).
async function signatureOk(post: (typeof posts)[number], key: string): Promise<boolean> {
  const raw = Uint8Array.from(atob(key.replace(/^whsec_/, "")), (ch) => ch.charCodeAt(0));
  const hmac = await crypto.subtle.importKey("raw", raw, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const h = Object.fromEntries(Object.entries(post.headers).map(([k, v]) => [k.toLowerCase(), v]));
  const mac = await crypto.subtle.sign("HMAC", hmac, new TextEncoder().encode(`${h["webhook-id"]}.${h["webhook-timestamp"]}.${post.body}`));
  const expected = `v1,${btoa(String.fromCharCode(...new Uint8Array(mac)))}`;
  return (h["webhook-signature"] ?? "").split(" ").includes(expected);
}

describe("the outbox: an event exists exactly when its order does", () => {
  it("create_order writes one order.created with IDs and amounts only, and queues one publish message", async () => {
    const number = nextNumber("OUT");
    const reply = await order(c.aMember.token, number, 2);
    expect(reply.result?.isError, textOf(reply)).toBeFalsy();
    const rows = await asOwner<{ name: string; payload: Record<string, unknown>; created_by: string }>(
      c.aAdmin.orgId,
      "SELECT name, payload, created_by FROM event_outbox WHERE org_id = $1 AND payload->>'order_number' = $2",
      [c.aAdmin.orgId, number],
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]!.name).toBe("order.created");
    expect(rows[0]!.created_by).toBe(c.aMember.userId);
    expect(Object.keys(rows[0]!.payload).sort()).toEqual(["currency", "customer_name", "order_date", "order_id", "order_number", "total", "units"]);
    expect(JSON.stringify(rows[0]!.payload)).not.toContain("@");
    expect(sent).toEqual([{ kind: "publish", tenant: { orgId: c.aAdmin.orgId, userId: c.aMember.userId, requestId: expect.any(String) } }]);
  });

  it("a refused order (unknown product, or a number already used) writes no event and queues nothing", async () => {
    const number = nextNumber("NO");
    await order(c.aMember.token, number);
    sent = [];
    const before = await asOwner<{ n: number }>(c.aAdmin.orgId, "SELECT count(*)::int AS n FROM event_outbox WHERE org_id = $1", [c.aAdmin.orgId]);
    const dup = await order(c.aMember.token, number);
    expect(dup.result?.isError).toBe(true);
    const unknown = await callTool(c.aMember.token, "create_order", { order_number: nextNumber("NO"), customer_email: A_CUSTOMER, items: [{ product: "No Such Thing", quantity: 1 }] });
    expect(unknown.result?.isError).toBe(true);
    const after = await asOwner<{ n: number }>(c.aAdmin.orgId, "SELECT count(*)::int AS n FROM event_outbox WHERE org_id = $1", [c.aAdmin.orgId]);
    expect(after[0]!.n).toBe(before[0]!.n);
    expect(sent).toEqual([]);
  });

  it("an order whose transaction rolls back after the event was written leaves no event", async () => {
    // A failure late in the transaction: the threshold check's lock query
    // throws, after the order, its lines and order.created were written.
    await callTool(c.aAdmin.accessToken, "set_monthly_sales_target", { target: 1 });
    const number = nextNumber("RB");
    await withOwnerDb((db) => db.query("CREATE OR REPLACE FUNCTION public.fail_threshold_lock() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'planted'; END $$"));
    await withOwnerDb((db) =>
      db.query("CREATE TRIGGER fail_threshold_lock BEFORE INSERT ON public.threshold_notices FOR EACH ROW EXECUTE FUNCTION public.fail_threshold_lock()"),
    );
    try {
      // The month's target (1) is long passed, so if no notice exists yet
      // the insert runs and the trigger fails the whole transaction.
      await asOwner(c.aAdmin.orgId, "DELETE FROM threshold_notices WHERE org_id = $1", [c.aAdmin.orgId]).catch(() => {});
      const reply = await order(c.aMember.token, number);
      expect(reply.result?.isError).toBe(true);
    } finally {
      await withOwnerDb((db) => db.query("DROP TRIGGER fail_threshold_lock ON public.threshold_notices; DROP FUNCTION public.fail_threshold_lock()"));
      await callTool(c.aAdmin.accessToken, "set_monthly_sales_target", { target: null });
    }
    const orders = await asOwner(c.aAdmin.orgId, "SELECT 1 FROM orders WHERE org_id = $1 AND order_number = $2", [c.aAdmin.orgId, number]);
    const events = await asOwner(c.aAdmin.orgId, "SELECT 1 FROM event_outbox WHERE org_id = $1 AND payload->>'order_number' = $2", [c.aAdmin.orgId, number]);
    expect(orders).toEqual([]);
    expect(events).toEqual([]);
    expect(sent).toEqual([]);
  });
});

describe("sales.threshold_reached", () => {
  it("only an admin may set the monthly target; anyone may read it", async () => {
    const denied = await callTool(c.aMember.token, "set_monthly_sales_target", { target: 5000 });
    expect(denied.result?.isError).toBe(true);
    const read = await callTool(c.aMember.token, "set_monthly_sales_target", {});
    expect(read.result?.isError, textOf(read)).toBeFalsy();
  });

  it("fires once when this month's sales pass the target, and not again for later orders", async () => {
    // A target just above this month's sales so far: the next order passes it.
    const [{ total }] = await asOwner<{ total: string }>(
      c.aAdmin.orgId,
      `SELECT coalesce(sum(oi.quantity * oi.unit_price), 0)::text AS total FROM orders o JOIN order_items oi USING (org_id, order_id)
        WHERE o.org_id = $1 AND date_trunc('month', o.order_date) = date_trunc('month', current_date)`,
      [c.aAdmin.orgId],
    );
    const target = Math.floor(Number(total)) + 1;
    const set = await callTool(c.aAdmin.accessToken, "set_monthly_sales_target", { target });
    expect((set.result?.structuredContent as { monthly_sales_target: number }).monthly_sales_target).toBe(target);
    for (let i = 0; i < 3; i++) expect((await order(c.aMember.token)).result?.isError).toBeFalsy();
    const notices = await asOwner<{ payload: Record<string, unknown> }>(
      c.aAdmin.orgId,
      "SELECT payload FROM event_outbox WHERE org_id = $1 AND name = 'sales.threshold_reached' AND (payload->>'threshold')::numeric = $2",
      [c.aAdmin.orgId, target],
    );
    expect(notices).toHaveLength(1);
    expect(notices[0]!.payload).toMatchObject({ month: new Date().toISOString().slice(0, 7), threshold: target, currency: "PKR" });
    expect(Number(notices[0]!.payload.total)).toBeGreaterThanOrEqual(target);
    await callTool(c.aAdmin.accessToken, "set_monthly_sales_target", { target: null });
  });
});

describe("tenant isolation: one company never receives another company's events", () => {
  it("list_recent_events shows only the caller's company, even with since=0", async () => {
    const number = nextNumber("ISO");
    await order(c.aMember.token, number);
    const mine = eventsIn(await recent(c.aMember.token, { since: "0", limit: 50 }));
    expect(mine.length).toBeGreaterThan(0);
    for (const token of [c.bAdmin.accessToken, cToken]) {
      const reply = await recent(token, { since: "0", limit: 50 });
      expect(reply.result?.isError, textOf(reply)).toBeFalsy();
      expect(JSON.stringify(reply)).not.toContain(number);
      expect(JSON.stringify(reply)).not.toContain(c.aAdmin.orgId);
    }
  });

  it("a webhook subscriber in company C (shared tier) or B (dedicated) gets nothing of A's", async () => {
    expect((await subscribe(c.aMember.token, "order.created", "https://hooks.alpha.example/in")).error).toBeUndefined();
    expect((await subscribe(cToken, "order.created", "https://hooks.charlie.example/in")).error).toBeUndefined();
    expect((await subscribe(c.bAdmin.accessToken, "order.created", "https://hooks.bravo.example/in")).error).toBeUndefined();
    const number = nextNumber("HOOK");
    await order(c.aMember.token, number);
    await deliver(sent.splice(0));
    const mine = posts.filter((p) => p.body.includes(number));
    expect(mine.map((p) => p.url)).toEqual(["https://hooks.alpha.example/in"]);
    // Each company's subscriptions live in its own object.
    expect((await listSubscriptions(cOrgId)).every((r) => r.principal.startsWith(`org:${cOrgId}:`))).toBe(true);
    expect((await listSubscriptions(c.aAdmin.orgId)).some((r) => r.url.includes("charlie"))).toBe(false);
  });
});

describe("delivery", () => {
  it("a signed POST carries the outbox event's own ID; a duplicate queue message sends nothing twice", async () => {
    const key = secret();
    expect((await subscribe(c.aAdmin.accessToken, "order.created", "https://hooks.alpha.example/signed", key)).error).toBeUndefined();
    const number = nextNumber("DUP");
    await order(c.aMember.token, number);
    const message = sent.splice(0)[0]!;
    await deliver([message]);
    await deliver([message]); // the same message again: at-least-once delivery
    const mine = posts.filter((p) => p.url.endsWith("/signed") && p.body.includes(number));
    expect(mine).toHaveLength(1);
    const body = JSON.parse(mine[0]!.body) as { eventId: string; name: string; data: Record<string, unknown> };
    const [row] = await asOwner<{ event_id: string; published: boolean }>(
      c.aAdmin.orgId,
      "SELECT event_id, published_at IS NOT NULL AS published FROM event_outbox WHERE org_id = $1 AND payload->>'order_number' = $2",
      [c.aAdmin.orgId, number],
    );
    expect(body).toMatchObject({ eventId: row!.event_id, name: "order.created", data: { order_number: number } });
    expect(row!.published).toBe(true);
    expect(await signatureOk(mine[0]!, key)).toBe(true);
  });

  it("a subscriber removed from the company gets nothing more, and the subscription ends", async () => {
    const { userId } = await signUp(`gone.${crypto.randomUUID().slice(0, 8)}@tenancy.test`);
    await env.AUTH_DB.prepare(`INSERT INTO "member" ("id", "organizationId", "userId", "role", "createdAt") VALUES (?, ?, ?, 'member', ?)`)
      .bind(crypto.randomUUID(), c.aAdmin.orgId, userId, new Date().toISOString())
      .run();
    const token = await tokenFor(userId, c.aAdmin.orgId);
    expect((await subscribe(token, "order.created", "https://hooks.gone.example/in")).error).toBeUndefined();
    await env.AUTH_DB.prepare(`DELETE FROM "member" WHERE "organizationId" = ? AND "userId" = ?`).bind(c.aAdmin.orgId, userId).run();
    const number = nextNumber("GONE");
    await order(c.aMember.token, number);
    await deliver(sent.splice(0));
    expect(posts.filter((p) => p.url.includes("gone.example") && p.body.includes(number))).toEqual([]);
    expect((await listSubscriptions(c.aAdmin.orgId)).some((r) => r.url.includes("gone.example"))).toBe(false);
  });

  it("a lost queue message is found by the sweep, which queues the company again", async () => {
    const number = nextNumber("LOST");
    await order(c.aMember.token, number);
    sent = []; // the message was "lost"
    await withOwnerDb((db) =>
      inTenantTransaction(db, c.aAdmin.orgId, (tx) =>
        tx.query("UPDATE event_outbox SET created_at = created_at - interval '10 minutes' WHERE org_id = $1 AND payload->>'order_number' = $2", [c.aAdmin.orgId, number]),
      ),
    );
    await sweepOutboxes();
    expect(sent.some((m) => m.kind === "publish" && m.tenant.orgId === c.aAdmin.orgId && m.tenant.userId === "service-events-sweep")).toBe(true);
    const r = await publishCompany({ orgId: c.aAdmin.orgId, userId: "service-events-sweep", requestId: crypto.randomUUID() });
    expect(r.sent).toBeGreaterThanOrEqual(1);
  });

  it("the dead-letter queue acknowledges and keeps the events in the outbox for the sweep", async () => {
    const result = await deliver([{ kind: "publish", tenant: { orgId: c.aAdmin.orgId, userId: c.aMember.userId, requestId: crypto.randomUUID() } }], EVENTS_DEAD_LETTER_QUEUE);
    expect(result.explicitAcks).toEqual(["m0"]);
  });
});

describe("webhook addresses are checked before the server calls them", () => {
  it("refuses http, local names, private and metadata addresses", () => {
    for (const url of ["http://hooks.example.com/x", "https://localhost/x", "https://printer.local/x", "https://10.0.0.5/x", "https://169.254.169.254/latest", "https://[::1]/x", "https://192.168.1.1/x", "https://user:pw@hooks.example.com/x", "https://hooks.example.com:8443/x"]) {
      expect(urlProblem(url), url).not.toBeNull();
    }
    expect(urlProblem("https://hooks.example.com/x")).toBeNull();
    expect(isPrivateIp("::ffff:127.0.0.1")).toBe(true);
    expect(isPrivateIp("8.8.8.8")).toBe(false);
  });

  it("refuses a public name that points to a private address (DNS rebinding)", async () => {
    expect(await destinationProblem("https://evil.example/x", async () => ["93.184.216.34", "127.0.0.1"])).not.toBeNull();
    expect(await destinationProblem("https://ok.example/x", async () => ["93.184.216.34"])).toBeNull();
  });

  it("never follows a redirect: a 3xx is a failed delivery", async () => {
    const calls: RequestInit[] = [];
    const send = safeWebhookSender(async () => ["93.184.216.34"], async (_u, init) => {
      calls.push(init!);
      return new Response(null, { status: 302, headers: { location: "https://10.0.0.1/" } });
    });
    const outcome = await send({ url: "https://ok.example/hook", headers: {}, body: "{}", trusted: false, signal: new AbortController().signal });
    expect(outcome).toEqual({ status: 302, body: "" });
    expect(calls[0]!.redirect).toBe("manual");
  });

  it("events/subscribe with a private URL is refused, and nothing is stored", async () => {
    webhookTransport.send = safeWebhookSender(async () => ["10.1.2.3"], async () => new Response("should not be called"));
    const reply = await subscribe(c.aAdmin.accessToken, "order.created", "https://intranet-hook.example/in");
    expect(reply.error).toBeDefined();
    expect((await listSubscriptions(c.aAdmin.orgId)).some((r) => r.url.includes("intranet-hook"))).toBe(false);
  });
});
