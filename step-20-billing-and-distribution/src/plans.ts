// Plans (step 20): what each company may do in a month, and what that costs
// us. The limit counts every tool call, because each call costs compute and
// database time. Change a number here and every company on that plan gets it
// on its next call: nothing is copied anywhere.
export const PLANS = {
  free: { name: "Free", monthlyCalls: 200 },
  pro: { name: "Pro", monthlyCalls: 5_000 },
  team: { name: "Team", monthlyCalls: 50_000 },
} as const;

export type PlanId = keyof typeof PLANS;
export const PLAN_IDS = Object.keys(PLANS) as PlanId[];
export const DEFAULT_PLAN: PlanId = "free";

export function isPlanId(value: unknown): value is PlanId {
  return typeof value === "string" && (PLAN_IDS as string[]).includes(value);
}

// The billing month a call belongs to, in UTC, as YYYY-MM. One month of
// calls is one counter, so the count starts again at 00:00 UTC on the 1st.
export function monthKey(now: Date = new Date()): string {
  return now.toISOString().slice(0, 7);
}

// The first moment of the next month, UTC: when the counter resets.
export function nextResetAt(now: Date = new Date()): Date {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1));
}

// Is `now` a smaller plan than the one some background work was started on? Then
// that work stops at its next check, instead of finishing on a plan the company
// no longer has. The same plan or a bigger one lets it go on.
export function planDropped(startedOn: PlanId, now: PlanId): boolean {
  return PLANS[now].monthlyCalls < PLANS[startedOn].monthlyCalls;
}
export const PLAN_ENDED = "The company's plan was cancelled or reduced after this was started.";
