// GET and POST /billing/upgrade (step 20): the plain upgrade link. The limit
// message shows it, and it works in every app, because it opens in a browser.
//
// The company in the address is only a request: the person must be signed in
// here, and be an admin of that company NOW, or they see nothing about it.
import { getAuth } from "./auth";
import { PAID_PLANS, startUpgrade } from "./billing";
import { esc, htmlPage } from "./confirm";
import { currentRole } from "./member-role";
import { PLANS } from "./plans";

// A listed ChatGPT plugin may not promote upgrades or link to checkout
// (DISTRIBUTION.md), so LISTING_MODE "chatgpt" turns every upgrade path off.
export const upgradesShown = (env: Env): boolean => (env.LISTING_MODE as string) !== "chatgpt";
export const upgradeLink = (env: Env, orgId: string): string => `${env.BETTER_AUTH_URL}/billing/upgrade?company=${encodeURIComponent(orgId)}`;

export async function handleUpgradePage(request: Request, env: Env): Promise<Response> {
  if (!upgradesShown(env)) return new Response("Not Found", { status: 404 });
  if (request.method !== "GET" && request.method !== "POST") return new Response("Method Not Allowed", { status: 405, headers: { allow: "GET, POST" } });
  const session = await getAuth().api.getSession({ headers: request.headers }).catch(() => null);
  if (!session) return htmlPage("Sign in first", `<p><a href="/sign-in">Sign in</a>, then open the upgrade link again.</p>`, 401);

  const form = request.method === "POST" ? await request.formData().catch(() => null) : null;
  const orgId = String((form ? form.get("company") : new URL(request.url).searchParams.get("company")) ?? "");
  // The same answer for a member, a stranger and a made-up company.
  if (!orgId || (await currentRole(session.user.id, orgId)) !== "admin") {
    return htmlPage("Only a company admin can upgrade", "<p>Ask an admin of your company to open this link.</p>", 403);
  }

  if (form) {
    const plan = PAID_PLANS.find((p) => p === form.get("plan"));
    if (!plan) return htmlPage("Choose a plan", "<p>Open the upgrade link again and choose Pro or Team.</p>", 400);
    const result = await startUpgrade(env, { orgId, role: "admin" }, plan);
    if (!result.ok) return htmlPage("The payment page couldn't open", `<p>${esc(result.message)}</p>`, 503);
    return new Response(null, { status: 303, headers: { location: result.url, "cache-control": "no-store" } });
  }
  const button = (plan: (typeof PAID_PLANS)[number]) =>
    `<p><button type="submit" name="plan" value="${plan}">${PLANS[plan].name}: ${PLANS[plan].monthlyCalls.toLocaleString("en-US")} tool calls a month</button></p>`;
  return htmlPage(
    "Upgrade your company's plan",
    `<p>Choose a plan. The price and the payment are on Stripe's page, which opens next.</p>
     <form method="POST" action="/billing/upgrade"><input type="hidden" name="company" value="${esc(orgId)}">${PAID_PLANS.map(button).join("")}</form>`,
  );
}
