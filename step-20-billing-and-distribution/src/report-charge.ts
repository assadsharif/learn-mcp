// Taking a report's calls from the company's month, and giving them back (step 20).
import { companyUsageFor } from "./company-usage";
import { type PlanId, monthKey } from "./plans";
import { reportCost } from "./report-cost";
import type { MonthRange } from "./report-range";

// Takes the report's calls, once per report: the report's ID is the key, so a
// repeated call or a repeated answer never charges twice.
export async function chargeReport(orgId: string, plan: PlanId, reportId: string, range: MonthRange) {
  return companyUsageFor(orgId).takeCalls(monthKey(), plan, reportCost(range), reportId);
}
export async function refundReport(orgId: string, reportId: string): Promise<void> {
  await companyUsageFor(orgId).giveBack(reportId);
}
export async function callsLeft(orgId: string, plan: PlanId): Promise<number> {
  const { used, limit } = await companyUsageFor(orgId).snapshot(monthKey(), plan);
  return Math.max(0, limit - used);
}
