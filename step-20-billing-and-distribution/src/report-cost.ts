// What a sales report costs in monthly tool calls (step 20). A report reads
// every order of every month it covers, so it counts for more than one call.
// Only sums and words, no Workers imports: src/report-charge.ts takes the calls.
import { PLANS, type PlanId } from "./plans";
import { type MonthRange, countMonths } from "./report-range";

export const CALLS_PER_REPORT_MONTH = 5;
// Ask first for a report of a year or more, or one that uses this share of the
// company's whole monthly limit.
export const ASK_FROM_MONTHS = 12;
export const ASK_FROM_SHARE = 0.25;

export const reportCost = (range: MonthRange): number => countMonths(range) * CALLS_PER_REPORT_MONTH;

export function shouldAsk(range: MonthRange, plan: PlanId): boolean {
  return countMonths(range) >= ASK_FROM_MONTHS || reportCost(range) / PLANS[plan].monthlyCalls >= ASK_FROM_SHARE;
}

// "60 of the 200 tool calls your Free plan has each month (30%)"
export function costText(range: MonthRange, plan: PlanId): string {
  const { name, monthlyCalls } = PLANS[plan];
  const percent = (reportCost(range) / monthlyCalls) * 100;
  return `${reportCost(range)} of the ${monthlyCalls} tool calls your ${name} plan has each month (${percent < 1 ? "less than 1" : Math.round(percent)}%)`;
}

export const notEnoughCalls = (range: MonthRange, left: number): string =>
  `This report needs ${reportCost(range)} tool calls and your company has ${left} left this month, so it was not started. Choose fewer months, wait for the monthly reset, or ask an admin to upgrade the plan (get_my_plan shows both).`;
