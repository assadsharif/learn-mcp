// Billing (step 20): the Stripe Checkout link for an upgrade, and the webhook
// that changes a company's plan when Stripe says so. The plan changes ONLY
// through the webhook, never because a tool or a page said so.
import { z } from "zod";
import { applyCancellation, applyCheckout, rememberCheckout } from "./billing-store";
import { findStripeCompany, forBilling } from "./db";
import { errorCode, logEvent } from "./log";
import { PLANS, type PlanId } from "./plans";
import { createCheckoutSession, verifyStripeSignature } from "./stripe";
import { type TenantContext } from "./tenant-context";

// The plans a person can buy. Free is the default, so it is never bought.
export const PAID_PLANS = ["pro", "team"] as const satisfies readonly PlanId[];
export type PaidPlan = (typeof PAID_PLANS)[number];

// Which Stripe price is each paid plan. Set in .dev.vars locally and with
// `npx cf workers secrets update` when deployed. Empty means billing is not set up.
function priceFor(env: Env, plan: PaidPlan): string {
  return plan === "pro" ? env.STRIPE_PRICE_PRO : env.STRIPE_PRICE_TEAM;
}

export type UpgradeResult = { ok: true; url: string; plan: PaidPlan } | { ok: false; message: string };

// The start of an upgrade, for an admin of the company only. It makes a
// Checkout session for THIS company, remembers which company and plan it is
// for (the webhook uses that record, not anything Stripe sends), and gives the
// address of Stripe's page. The plan does not change here.
export async function startUpgrade(env: Env, tenant: Pick<TenantContext, "orgId" | "role">, plan: PaidPlan): Promise<UpgradeResult> {
  if (tenant.role !== "admin") return { ok: false, message: "Only a company admin can change the plan. Nothing was changed." };
  if (!env.STRIPE_SECRET_KEY || !priceFor(env, plan)) {
    return { ok: false, message: `Billing isn't set up on this server yet, so the ${PLANS[plan].name} plan can't be bought here. Nothing was changed.` };
  }
  try {
    const session = await createCheckoutSession({
      secretKey: env.STRIPE_SECRET_KEY,
      priceId: priceFor(env, plan),
      orgId: tenant.orgId,
      returnUrl: `${env.BETTER_AUTH_URL}/billing/return`,
    });
    await forBilling(tenant.orgId, (db, orgId) => rememberCheckout(db, orgId, session.id, plan));
    logEvent({ event: "billing", outcome: "checkout_created", orgId: tenant.orgId, plan });
    return { ok: true, url: session.url, plan };
  } catch (err) {
    logEvent({ event: "billing", outcome: "checkout_failed", orgId: tenant.orgId, plan, code: errorCode(err) });
    return { ok: false, message: "Stripe couldn't open the payment page just now. Nothing was changed. Try again in a moment." };
  }
}

// POST /stripe/webhook. Returns 400 for a bad signature or body, and 500 when
// our side fails, so Stripe retries. 200 means handled, or already handled.
export async function handleStripeWebhook(request: Request, env: Env): Promise<Response> {
  if (request.method !== "POST") return new Response("Method Not Allowed", { status: 405, headers: { Allow: "POST" } });
  // The signature covers the raw bytes, so read them as text before parsing.
  const raw = await request.text();
  const nowSeconds = Math.floor(Date.now() / 1000);
  const valid = await verifyStripeSignature(raw, request.headers.get("Stripe-Signature"), env.STRIPE_WEBHOOK_SECRET, nowSeconds);
  if (!valid) {
    logEvent({ event: "billing", outcome: "bad_signature" });
    return new Response("Bad signature", { status: 400 });
  }

  const parsed = EventSchema.safeParse(safeJson(raw));
  if (!parsed.success) return new Response("Bad body", { status: 400 });

  try {
    return await handleEvent(parsed.data);
  } catch (err) {
    logEvent({ event: "billing", outcome: "handler_error", code: errorCode(err) });
    return new Response("Could not handle the event", { status: 500 });
  }
}

const EventSchema = z.object({
  id: z.string().min(1),
  type: z.string(),
  created: z.number().int().positive(),
  data: z.object({ object: z.record(z.string(), z.unknown()) }),
});

function safeJson(raw: string): unknown {
  try {
    return JSON.parse(raw);
  } catch {
    return undefined;
  }
}

const ok = (text = "OK") => new Response(text, { status: 200 });

function namesAnotherCompany(session: Record<string, unknown>, orgId: string): boolean {
  const metadata = (typeof session.metadata === "object" && session.metadata !== null ? session.metadata : {}) as Record<string, unknown>;
  return [session.client_reference_id, metadata.org_id, metadata.orgId].some((named) => named !== undefined && named !== null && named !== orgId);
}

// The company comes ONLY from the ID we recorded ourselves (findStripeCompany).
// A company named inside the event is never used to choose one. It is only
// compared: if it disagrees with our record, the event is refused.
async function handleEvent(event: z.infer<typeof EventSchema>): Promise<Response> {
  const obj = event.data.object;
  const id = typeof obj.id === "string" ? obj.id : "";

  // The second type is for payment methods that settle later: the session
  // completes "unpaid" first, and this event follows when the money arrives.
  if (event.type === "checkout.session.completed" || event.type === "checkout.session.async_payment_succeeded") {
    if (obj.payment_status === "unpaid") return ok("Not paid yet");
    const orgId = await findStripeCompany(id);
    if (!orgId) {
      // A session we never created. Acknowledge it, so Stripe stops sending it.
      logEvent({ event: "billing", outcome: "unknown_session" });
      return ok();
    }
    if (namesAnotherCompany(obj, orgId)) {
      // We set client_reference_id ourselves, so this can't happen in a normal
      // purchase. Change nothing for either company, and leave a line to look into.
      logEvent({ event: "billing", outcome: "company_mismatch", orgId });
      return new Response("The company doesn't match our record", { status: 400 });
    }
    if (typeof obj.subscription !== "string") throw new Error("A completed session without a subscription.");
    const subscriptionId = obj.subscription;
    const { result, plan } = await forBilling(orgId, (db) => applyCheckout(db, orgId, event, id, subscriptionId));
    logEvent({ event: "billing", outcome: `upgrade_${result}`, orgId, plan });
    return ok(result === "duplicate" ? "Already handled" : "OK");
  }

  if (event.type === "customer.subscription.deleted") {
    const orgId = await findStripeCompany(id);
    if (!orgId) {
      // Perhaps the cancellation overtook the purchase. Not a 200: Stripe then
      // sends it again later, when we know the subscription. If we accepted it
      // now, the late purchase would leave a cancelled company on a paid plan.
      logEvent({ event: "billing", outcome: "unknown_subscription" });
      return new Response("Unknown subscription, send it again later", { status: 409 });
    }
    const result = await forBilling(orgId, (db) => applyCancellation(db, orgId, event, id));
    logEvent({ event: "billing", outcome: `cancel_${result}`, orgId, plan: "free" });
    return ok(result === "duplicate" ? "Already handled" : "OK");
  }

  // Every other event type is acknowledged and ignored.
  return ok();
}
