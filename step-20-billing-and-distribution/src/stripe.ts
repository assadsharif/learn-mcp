// Talking to Stripe (step 20) with no SDK: plain requests and one signature
// check, so the Worker stays small and every line can be read. Test mode only
// until the owner approves more (the keys in .dev.vars decide the mode).
//
// Two rules that matter here:
//  - the webhook signature is checked on the RAW body Stripe sent, before any
//    JSON parsing, because the signature covers those exact bytes;
//  - card details never reach us: Checkout is a Stripe page the user opens.

const STRIPE_API = "https://api.stripe.com/v1";
// A webhook older than this is refused, so a captured request can't be replayed later.
export const WEBHOOK_TOLERANCE_SECONDS = 300;

// True if the Stripe-Signature header is a valid HMAC-SHA256 of "<t>.<body>"
// with the endpoint's signing secret, and the time is recent.
export async function verifyStripeSignature(rawBody: string, header: string | null, secret: string, nowSeconds: number): Promise<boolean> {
  if (!header || !secret) return false;
  let timestamp = "";
  const signatures: string[] = [];
  for (const part of header.split(",")) {
    const [key, value] = part.split("=", 2);
    if (key === "t") timestamp = value ?? "";
    if (key === "v1" && value) signatures.push(value);
  }
  const t = Number(timestamp);
  if (!Number.isFinite(t) || signatures.length === 0) return false;
  if (Math.abs(nowSeconds - t) > WEBHOOK_TOLERANCE_SECONDS) return false;

  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`${timestamp}.${rawBody}`));
  const expected = [...new Uint8Array(mac)].map((b) => b.toString(16).padStart(2, "0")).join("");
  // Compare every candidate without stopping early, so timing reveals nothing.
  let ok = false;
  for (const candidate of signatures) ok = timingSafeEqual(candidate, expected) || ok;
  return ok;
}

function timingSafeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

// Creates a Checkout session for one plan's subscription and returns its
// page address. The company is set here, on our side; the session's page is
// Stripe's, and the card is typed there, never in the chat.
export async function createCheckoutSession(opts: {
  secretKey: string;
  priceId: string;
  orgId: string;
  returnUrl: string;
}): Promise<{ id: string; url: string }> {
  const body = new URLSearchParams({
    mode: "subscription",
    "line_items[0][price]": opts.priceId,
    "line_items[0][quantity]": "1",
    client_reference_id: opts.orgId,
    success_url: opts.returnUrl,
    cancel_url: opts.returnUrl,
  });
  const res = await fetch(`${STRIPE_API}/checkout/sessions`, {
    method: "POST",
    headers: { Authorization: `Bearer ${opts.secretKey}`, "Content-Type": "application/x-www-form-urlencoded" },
    body,
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) throw new Error(`Stripe refused the Checkout session (HTTP ${res.status}).`);
  const json = (await res.json()) as { id?: unknown; url?: unknown };
  if (typeof json.id !== "string" || typeof json.url !== "string") throw new Error("Stripe's answer had no Checkout address.");
  return { id: json.id, url: json.url };
}
