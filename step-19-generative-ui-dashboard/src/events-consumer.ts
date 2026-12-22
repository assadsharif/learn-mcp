// Delivering events from the outbox (step 15): the queue consumer for
// learn-mcp-step-19-events, its dead-letter queue, and the cron sweep.
//
// HOW AN EVENT TRAVELS
//   1. create_order saves the order AND its outbox rows in one transaction
//      (src/events.ts), then puts { kind: "publish", tenant } on the queue
//      and answers. The order never waits for a subscriber.
//   2. Here, publishCompany() opens that company's database, LOCKS its
//      unpublished outbox rows, re-checks every webhook subscriber's
//      membership, hands each event to the SDK (which signs and POSTs it),
//      and marks the rows published in the same transaction.
//   3. A POST that fails comes back later as { kind: "redeliver" } (the SDK
//      gives it to webhookRetryQueue, src/events-extension.ts).
//   4. If step 1's queue message is ever lost (the send failed after the
//      commit), the cron sweep finds the company's old unpublished rows and
//      queues them again. So an event can be late, but never lost.
//
// WHY A REPEAT IS HARMLESS. Queues deliver at least once. A second
// "publish" for the same company finds the rows already published (or
// locked by the first, SKIP LOCKED) and sends nothing. And every POST of the
// same event carries the same eventId, so a receiver can drop a copy.
//
// AUTHORITY AT DELIVERY TIME. Each subscriber's membership is read from D1
// right before sending. A removed member gets nothing more, and their
// subscription is ended. The work itself runs with no person behind it: the
// sweep uses the service identity SWEEP_USER, and the log says so.
import { env } from "cloudflare:workers";
import { forEnvelope } from "./db";
import { getSubscription, inEventScope, listSubscriptions } from "./event-hub";
import { lockUnpublished, markPublished, hasStaleUnpublished } from "./events";
import { EVENTS_DEAD_LETTER_QUEUE, EVENTS_QUEUE, type EventsMessage, EventsMessageSchema, emitStored, endSubscription, events } from "./events-extension";
import { errorCode, logEvent } from "./log";
import { currentRole } from "./member-role";
import { type TenantEnvelope, parseTenantObjectName } from "./tenant-context";

// At most this many events per company per message; more waiting means one
// more message, so one busy company can't hold the consumer for long.
export const PUBLISH_BATCH = 25;
// How long one delivery pass may wait for every POST to be answered or
// handed to the retry queue.
const SETTLE_MS = 25_000;
// The cron sweep re-queues events waiting longer than this.
export const STALE_SECONDS = 120;
// The service identity for work with no person behind it (book lesson
// 20.14). A NamePart, so it can ride in a tenant envelope.
export const SWEEP_USER = "service-events-sweep";

export type PublishOutcome = { sent: number; ended: number; hasMore: boolean };

export async function publishCompany(tenant: TenantEnvelope): Promise<PublishOutcome> {
  const { orgId } = tenant;
  return forEnvelope(tenant, async (db) => {
    const pending = await lockUnpublished(db, orgId, PUBLISH_BATCH);
    if (pending.length === 0) return { sent: 0, ended: 0, hasMore: false };

    // Who may still receive: read each subscriber's role from D1 NOW.
    const records = await listSubscriptions(orgId);
    const allowed = new Set<string>();
    const removed: { name: string; id: string }[] = [];
    const roles = new Map<string, string | null>();
    for (const r of records) {
      const who = parseTenantObjectName(r.principal);
      if (!who || who.orgId !== orgId) continue;
      if (!roles.has(r.principal)) roles.set(r.principal, await currentRole(who.userId, orgId));
      if (roles.get(r.principal)) allowed.add(r.principal);
      else removed.push({ name: r.name, id: r.id });
    }

    await inEventScope({ orgId, allowed }, async () => {
      for (const r of removed) await endSubscription(r.name, r.id);
      for (const e of pending) {
        await emitStored(e.name, { eventId: e.event_id, timestamp: e.created_at, data: e.data });
      }
      await events.settled({ signal: AbortSignal.timeout(SETTLE_MS) });
    });
    // Handed over: answered, or on the retry queue. Same transaction as the
    // lock, so a crash before here leaves the rows unpublished for a retry.
    await markPublished(db, orgId, pending.map((e) => e.event_id));
    return { sent: pending.length, ended: removed.length, hasMore: pending.length === PUBLISH_BATCH };
  });
}

// One failed POST, tried again: only if its subscriber is still a member.
async function redeliver(orgId: string, redelivery: Extract<EventsMessage, { kind: "redeliver" }>["redelivery"]): Promise<string> {
  const record = await getSubscription(orgId, redelivery.subscriptionId);
  if (!record) return "subscription_gone";
  const who = parseTenantObjectName(record.principal);
  if (!who || who.orgId !== orgId) return "subscription_gone";
  if (!(await currentRole(who.userId, orgId))) {
    await inEventScope({ orgId }, () => endSubscription(record.name, record.id));
    return "not_a_member";
  }
  await inEventScope({ orgId }, () => events.redeliver(redelivery));
  return "ok";
}

export function isEventsQueue(name: string): boolean {
  return name === EVENTS_QUEUE || name === EVENTS_DEAD_LETTER_QUEUE;
}

export async function handleEventsQueue(batch: MessageBatch): Promise<void> {
  for (const msg of batch.messages) {
    const parsed = EventsMessageSchema.safeParse(msg.body);
    if (!parsed.success) {
      logEvent({ event: "events_message", outcome: "bad_shape" });
      msg.ack();
      continue;
    }
    const m = parsed.data;
    const orgId = m.kind === "publish" ? m.tenant.orgId : m.orgId;
    // A message that used up its retries. Nothing is lost: its rows are
    // still unpublished in the outbox, and the cron sweep queues them again.
    if (batch.queue === EVENTS_DEAD_LETTER_QUEUE) {
      logEvent({ event: "events_gave_up", orgId, outcome: m.kind });
      msg.ack();
      continue;
    }
    try {
      if (m.kind === "publish") {
        const r = await publishCompany(m.tenant);
        logEvent({ event: "events_published", orgId, requestId: m.tenant.requestId, count: r.sent, outcome: "ok" });
        if (r.ended) logEvent({ event: "events_subscriptions_ended", orgId, count: r.ended, outcome: "not_a_member" });
        if (r.hasMore) await env.EVENTS.send(m);
      } else {
        logEvent({ event: "events_redelivered", orgId, outcome: await redeliver(m.orgId, m.redelivery) });
      }
      msg.ack();
    } catch (err) {
      logEvent({ event: "events_message", orgId, outcome: "retry", code: errorCode(err) });
      msg.retry({ delaySeconds: 30 * msg.attempts });
    }
  }
}

// The cron sweep (cloudflare.config.ts, every 5 minutes). It has no request
// and no person: it runs as SWEEP_USER and only ever QUEUES work, one
// "publish" message per company with events waiting too long. The list of
// companies comes from the sign-in database (D1), the one place that knows
// them all; each company's outbox is then opened under its own company.
export async function sweepOutboxes(limit = 200): Promise<number> {
  const { results } = await env.AUTH_DB.prepare(`SELECT "id" FROM "organization" ORDER BY "createdAt" DESC LIMIT ?`).bind(limit).all<{ id: string }>();
  let queued = 0;
  for (const { id: orgId } of results) {
    const tenant: TenantEnvelope = { orgId, userId: SWEEP_USER, requestId: crypto.randomUUID() };
    try {
      if (await forEnvelope(tenant, (db) => hasStaleUnpublished(db, orgId, STALE_SECONDS))) {
        await env.EVENTS.send({ kind: "publish", tenant } satisfies EventsMessage);
        queued += 1;
      }
    } catch (err) {
      // A company that isn't registered or routed yet has no outbox to sweep.
      logEvent({ event: "events_sweep", orgId, outcome: "skipped", code: errorCode(err) });
    }
  }
  logEvent({ event: "events_sweep", outcome: "ok", count: queued });
  return queued;
}

// Called by the tools right after their transaction commits. If the send
// fails, the order is still saved and its events are in the outbox: the
// sweep will queue them. So this never fails the tool.
export async function announce(tenant: TenantEnvelope): Promise<boolean> {
  try {
    await env.EVENTS.send({ kind: "publish", tenant } satisfies EventsMessage);
    return true;
  } catch (err) {
    logEvent({ event: "events_announce", orgId: tenant.orgId, requestId: tenant.requestId, outcome: "send_failed", code: errorCode(err) });
    return false;
  }
}
