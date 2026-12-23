// The plan check (step 20): each company's tool calls are counted per month in
// its CompanyUsage Durable Object and refused once the plan's allowance is used.
// Each test uses its own company, so no test sees another's calls.
import { describe, expect, it } from "vitest";
import { companyUsageFor } from "../src/company-usage";
import { PLANS, monthKey, nextResetAt } from "../src/plans";
import { callTool, textOf } from "./mcp";
import { connectNewUser } from "./oauth";

const freshCompany = () => `org_plan_${crypto.randomUUID().slice(0, 8)}`;

describe("the plan check inside CompanyUsage", () => {
  it("a new company is on Free: 200 calls at once, exactly 200 allowed and 5 refused", async () => {
    const usage = companyUsageFor(freshCompany());
    const period = monthKey();
    const results = await Promise.all(Array.from({ length: 205 }, () => usage.takeCall(period, "free")));
    expect(results.filter((r) => r.ok)).toHaveLength(PLANS.free.monthlyCalls);
    const refused = results.filter((r) => !r.ok);
    expect(refused).toHaveLength(5);
    for (const r of refused) expect(r).toMatchObject({ plan: "free", limit: PLANS.free.monthlyCalls });
  });

  it("a refused call is not counted, so the count stops at the limit", async () => {
    const usage = companyUsageFor(freshCompany());
    const period = monthKey();
    for (let i = 0; i < PLANS.free.monthlyCalls; i++) await usage.takeCall(period, "free");
    expect(await usage.takeCall(period, "free")).toMatchObject({ ok: false, used: PLANS.free.monthlyCalls });
    expect(await usage.takeCall(period, "free")).toMatchObject({ ok: false, used: PLANS.free.monthlyCalls });
  });

  it("upgrading the plan lifts the limit on the next call", async () => {
    const usage = companyUsageFor(freshCompany());
    const period = monthKey();
    for (let i = 0; i < PLANS.free.monthlyCalls; i++) await usage.takeCall(period, "free");
    expect((await usage.takeCall(period, "free")).ok).toBe(false);
    expect(await usage.takeCall(period, "pro")).toMatchObject({ ok: true, plan: "pro", used: PLANS.free.monthlyCalls + 1, limit: PLANS.pro.monthlyCalls });
  });

  it("a new month starts a new count", async () => {
    const usage = companyUsageFor(freshCompany());
    for (let i = 0; i < PLANS.free.monthlyCalls; i++) await usage.takeCall("2026-11", "free");
    expect((await usage.takeCall("2026-11", "free")).ok).toBe(false);
    expect(await usage.takeCall("2026-12", "free")).toMatchObject({ ok: true, used: 1 });
  });

  it("one company's calls never count against another's", async () => {
    const a = companyUsageFor(freshCompany());
    const b = companyUsageFor(freshCompany());
    const period = monthKey();
    for (let i = 0; i < PLANS.free.monthlyCalls; i++) await a.takeCall(period, "free");
    expect((await a.takeCall(period, "free")).ok).toBe(false);
    expect(await b.takeCall(period, "free")).toMatchObject({ ok: true, used: 1 });
  });
});

describe("plan helpers", () => {
  it("the reset is the first moment of the next UTC month", () => {
    expect(nextResetAt(new Date("2026-12-23T08:00:00Z")).toISOString()).toBe("2027-01-01T00:00:00.000Z");
    expect(monthKey(new Date("2026-12-31T23:59:59Z"))).toBe("2026-12");
  });
});

// get_my_plan goes through the real /mcp endpoint, as a person would call it.

describe("get_my_plan", () => {
  it("shows the plan and the calls used; looking at it is free, other tools take one call", async () => {
    const user = await connectNewUser(`plan.me.${crypto.randomUUID().slice(0, 8)}@example.test`);
    const first = await callTool(user.accessToken, "get_my_plan", {});
    expect(first.result?.isError).not.toBe(true);
    expect(first.result?.structuredContent).toMatchObject({ plan: "free", planName: "Free", limit: PLANS.free.monthlyCalls });
    const before = (first.result?.structuredContent as { used: number }).used;
    await callTool(user.accessToken, "get_company_settings", {});
    const again = await callTool(user.accessToken, "get_my_plan", {});
    expect((again.result?.structuredContent as { used: number }).used).toBe(before + 1);
    expect(textOf(again)).toContain("tool calls used this month");
  });
});
