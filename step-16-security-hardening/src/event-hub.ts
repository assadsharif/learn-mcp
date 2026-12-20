// Where webhook subscriptions live (step 15): one Durable Object per
// COMPANY, named org:<orgId>:events from the verified company ID only.
//
// THE TRADE-OFF (also in NOTES.md). Subscriptions could live in each user's
// UserState object (step 11), which is simple per person, but a company-wide
// event such as sales.threshold_reached would then have to find every
// subscribed user, and nothing lists "every UserState of a company". One
// object per company gives delivery one place to read from. The price: it
// holds every member's subscriptions, so delivery re-checks each
// subscriber's membership before sending (src/events-publish.ts), and every
// record is tagged with its subscriber.
//
// The SDK's Events extension needs a WebhookSubscriptionStore with get, put,
// delete and listByName, and gives those calls no request or company. So the
// company comes from an AsyncLocalStorage scope (eventScope) that this server
// opens around each /mcp request (src/identity.ts hands the tenant in) and
// around each delivery. A store call with no scope throws: there is no
// "every company" store. Records hold the client's webhook secret, so they
// live only here, never in a log or a tool result.
import { AsyncLocalStorage } from "node:async_hooks";
import type { WebhookSubscriptionRecord, WebhookSubscriptionStore } from "@modelcontextprotocol/server/ext/events";
import { DurableObject, exports } from "cloudflare:workers";
import { z } from "zod";
import { parseTenantObjectName, tenantKey } from "./tenant-context";

// The company the current work is for, and (during a delivery) the
// subscribers that may still receive events: their membership was checked
// just before. Undefined `allowed` means "not delivering", so match() in
// src/events-extension.ts sends nothing.
export interface EventScope {
  orgId: string;
  allowed?: ReadonlySet<string>;
}
const scope = new AsyncLocalStorage<EventScope>();

export function inEventScope<T>(s: EventScope, fn: () => T): T {
  return scope.run(s, fn);
}

export function currentEventScope(): EventScope | undefined {
  return scope.getStore();
}

function scopedOrg(): string {
  const s = scope.getStore();
  if (!s) throw new Error("No company for this webhook store call.");
  return s.orgId;
}

const RecordSchema = z.object({
  id: z.string().min(1).max(200),
  principal: z.string().min(1),
  name: z.string().min(1).max(100),
  arguments: z.record(z.string(), z.unknown()),
  url: z.string().min(1).max(2048),
  secret: z.string().min(1),
  previousSecret: z.object({ secret: z.string(), expiresAt: z.number() }).optional(),
  expiresAt: z.number(),
  createdAt: z.number(),
});

// The most webhook subscriptions one company may hold. Each event is POSTed
// once per subscription, so this bounds the work one order can cause.
export const MAX_COMPANY_SUBSCRIPTIONS = 50;

// Records cross the Durable Object boundary as JSON text: their
// `arguments` is "any JSON", which RPC's types can't describe.
export class CompanyEvents extends DurableObject<Env> {
  // orgId is passed on every call and checked against each record's
  // subscriber, so a record can only ever be saved in its own company's
  // object.
  async getRecord(orgId: string, id: string): Promise<string | null> {
    const r = await this.#get(orgId, id);
    return r ? JSON.stringify(r) : null;
  }

  async #get(orgId: string, id: string): Promise<WebhookSubscriptionRecord | undefined> {
    const r = await this.ctx.storage.get<WebhookSubscriptionRecord>(`sub:${id}`);
    return r && ownerOrg(r) === orgId ? r : undefined;
  }

  async putRecord(orgId: string, json: string): Promise<void> {
    const r = RecordSchema.parse(JSON.parse(json)) as WebhookSubscriptionRecord;
    if (ownerOrg(r) !== orgId) throw new Error("A subscription can only be saved for its own company.");
    const existing = await this.ctx.storage.get(`sub:${r.id}`);
    if (!existing) {
      const count = (await this.ctx.storage.list({ prefix: "sub:" })).size;
      if (count >= MAX_COMPANY_SUBSCRIPTIONS) throw new Error("This company has the most webhook subscriptions allowed.");
    }
    await this.ctx.storage.put(`sub:${r.id}`, r);
  }

  async deleteRecord(orgId: string, id: string): Promise<boolean> {
    const r = await this.#get(orgId, id);
    if (!r) return false;
    return this.ctx.storage.delete(`sub:${id}`);
  }

  async listRecords(orgId: string, name?: string): Promise<string> {
    const all = await this.ctx.storage.list<WebhookSubscriptionRecord>({ prefix: "sub:" });
    return JSON.stringify([...all.values()].filter((r) => ownerOrg(r) === orgId && (name === undefined || r.name === name)));
  }
}

// The company a record's subscriber belongs to, from its principal
// (org:<orgId>:user:<userId>, built by src/events-extension.ts).
function ownerOrg(r: Pick<WebhookSubscriptionRecord, "principal">): string | undefined {
  return parseTenantObjectName(r.principal)?.orgId;
}

// The company's object. Named only from the verified company ID.
export function companyEventsFor(orgId: string): DurableObjectStub<CompanyEvents> {
  const ns = exports.CompanyEvents as unknown as DurableObjectNamespace<CompanyEvents> | undefined;
  if (!ns) throw new Error("CompanyEvents is not exported: check `exports` in cloudflare.config.ts.");
  return ns.getByName(tenantKey({ orgId }, "events"));
}

// Typed reads of a company's records.
export async function getSubscription(orgId: string, id: string): Promise<WebhookSubscriptionRecord | undefined> {
  const json = await companyEventsFor(orgId).getRecord(orgId, id);
  return json ? (RecordSchema.parse(JSON.parse(json)) as WebhookSubscriptionRecord) : undefined;
}

export async function listSubscriptions(orgId: string, name?: string): Promise<WebhookSubscriptionRecord[]> {
  const json = await companyEventsFor(orgId).listRecords(orgId, name);
  return z.array(RecordSchema).parse(JSON.parse(json)) as WebhookSubscriptionRecord[];
}

// The store the Events extension uses: each call goes to the object of the
// company in the current scope, and nowhere else.
export const companyWebhookStore: WebhookSubscriptionStore = {
  get: (id) => getSubscription(scopedOrg(), id),
  put: (record) => companyEventsFor(scopedOrg()).putRecord(scopedOrg(), JSON.stringify(record)),
  delete: (id) => companyEventsFor(scopedOrg()).deleteRecord(scopedOrg(), id),
  async *listByName(name) {
    for (const r of await listSubscriptions(scopedOrg(), name)) yield r;
  },
};
