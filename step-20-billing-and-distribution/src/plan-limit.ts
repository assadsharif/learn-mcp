// The plan check (step 20): every tool call but the two about the plan itself, read or write, first takes one
// call from its company's monthly allowance (src/company-usage.ts). It is
// applied in ONE place, like the write limit in src/rate-limit.ts, so a tool
// added later is checked without anyone remembering to add a line.
//
// Order in a call: the SDK checks the input against the Zod schema, THEN this
// plan check, THEN the tool's own work. A malformed call costs no allowance.
import type { McpServer } from "@modelcontextprotocol/server";
import { env } from "cloudflare:workers";
import { companyUsageFor } from "./company-usage";
import { errorCode, logEvent } from "./log";
import { PLANS, type PlanId, isPlanId, monthKey, nextResetAt } from "./plans";
import { upgradeLink, upgradesShown } from "./upgrade-page";
import { type HandlerContext, tenantOf } from "./tenant-context";

export const PLAN_LIMIT_REACHED = "PLAN_LIMIT_REACHED";

// The company's plan, read from Neon once for this request (lookupRoute in
// src/db.ts), so a plan change applies from the company's next request.
export function planOf(ctx: HandlerContext): PlanId {
  const plan = ctx.http?.authInfo?.extra?.plan;
  if (typeof plan !== "string" || !isPlanId(plan)) throw new Error("No plan on this request.");
  return plan;
}

// Never counted and never refused: a company at its limit must still be able to
// see its plan and to buy a bigger one.
const ALWAYS_ALLOWED: ReadonlySet<string> = new Set(["get_my_plan", "start_upgrade"]);

type AnyRegister = (
  name: string,
  config: { annotations?: { readOnlyHint?: boolean } },
  handler: (...args: unknown[]) => unknown,
) => unknown;

// What the model reads when the month's allowance is used up: the plan, the
// limit, when it resets, that nothing was done, and a link to upgrade that opens
// in the browser (src/upgrade-page.ts), unless this is a listing that may not
// show one.
function planLimitReached(orgId: string, plan: PlanId, limit: number, now: Date) {
  const resets = nextResetAt(now).toISOString().slice(0, 10);
  const name = PLANS[plan].name;
  const link = upgradesShown(env) ? upgradeLink(env, orgId) : undefined;
  return {
    isError: true,
    content: [
      {
        type: "text" as const,
        text: `Your company has used all ${limit} tool calls on the ${name} plan this month. The allowance resets on ${resets} (UTC). Nothing was done. ${link ? `An admin of your company can upgrade here: ${link}` : "Ask an admin of your company about the plan."}`,
      },
    ],
    structuredContent: { code: PLAN_LIMIT_REACHED, plan, monthlyCalls: limit, resetsOn: resets, ...(link ? { upgradeUrl: link } : {}) },
  };
}

// Takes one call from the company's allowance. Returns null if the call may
// go on, or the refusal to send back instead. Fails CLOSED: if the count can't
// be checked, the call is refused rather than run for free.
async function refusalIfOverPlan(tool: string, ctx: HandlerContext) {
  const { orgId } = tenantOf(ctx);
  const now = new Date();
  let slot;
  try {
    slot = await companyUsageFor(orgId).takeCall(monthKey(now), planOf(ctx));
  } catch (err) {
    logEvent({ event: "plan_limit", tool, orgId, outcome: "usage_error", code: errorCode(err) });
    return {
      isError: true,
      content: [{ type: "text" as const, text: "The server couldn't check your company's plan, so nothing was done. Try the same call again in a moment." }],
    };
  }
  if (slot.ok) return null;
  logEvent({ event: "plan_limit", tool, orgId, outcome: "limited", plan: slot.plan });
  return planLimitReached(orgId, slot.plan, slot.limit, now);
}

// Called once in createServer, before any tool is registered (after
// limitWriteTools, so the plan check runs first for every call).
export function limitPlanTools(server: McpServer): void {
  const register = server.registerTool.bind(server) as unknown as AnyRegister;
  const limited: AnyRegister = (name, config, handler) =>
    register(name, config, async (...args: unknown[]) => {
      if (ALWAYS_ALLOWED.has(name)) return handler(...args);
      const ctx = args[args.length - 1] as HandlerContext;
      return (await refusalIfOverPlan(name, ctx)) ?? handler(...args);
    });
  server.registerTool = limited as unknown as McpServer["registerTool"];
}
