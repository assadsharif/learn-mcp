// The TaskStatus widget's thinking (widgets/shared/task-status.ts), in Node:
// which report it follows, what it shows, and when it stops asking.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { REPORT_STATUSES, type StoredReport } from "../../src/report-store.ts";
import { reportResult } from "../../src/report-text.ts";
import {
  ASK_EVERY_MS,
  GIVE_UP_MS,
  type Report,
  STATUS_TITLES,
  isFinished,
  progressOf,
  readReply,
  readToolResult,
  titleOf,
  watchReport,
} from "../../widgets/shared/task-status.ts";

const ID = "11111111-2222-4333-8444-555555555555";
const OTHER_ID = "99999999-2222-4333-8444-555555555555";

const stored = (more: Partial<StoredReport> = {}): StoredReport => ({
  report_id: ID,
  year: null,
  from_month: "2025-03",
  to_month: "2026-08",
  status: "running",
  current_step: "month-2025-06",
  reason: null,
  started_by_you: true,
  created_at: "2026-12-20T00:00:00Z",
  updated_at: "2026-12-20T00:00:05Z",
  summary: null,
  approx_orders: 40,
  ...more,
});
const summary: StoredReport["summary"] = {
  year: null,
  revenue: "1234.50",
  orders: 3,
  units: 7,
  months: [{ month: 3, year_month: "2025-03", revenue: "1234.50", orders: 3 }],
  topProducts: [{ name: "Rice 5kg", revenue: "1234.50", units: 7 }],
  topCustomers: [{ name: "Karachi Mart", revenue: "1234.50", orders: 3 }],
};
// Made by the server's own code, so the widget can't drift from what it sends.
const result = (more: Partial<StoredReport> = {}) => reportResult(stored(more)).structuredContent;
const report = (more: Partial<StoredReport> = {}): Report => {
  const shown = readToolResult(result(more));
  if (shown.kind !== "report") throw new Error(shown.kind);
  return shown.report;
};

describe("which report the widget follows", () => {
  it("generate_sales_report and get_report_status: the report ID and task ID in the result", () => {
    const shown = readToolResult({ ...result(), already_started: false });
    expect(shown).toMatchObject({ kind: "report", partial: false, report: { reportId: ID, taskId: `rpt-${ID}`, status: "running" } });
  });

  it("start_sales_report: the same IDs, with the year as January to December", () => {
    const shown = readToolResult({ report_id: ID, run_id: `rpt-${ID}`, year: 2025, status: "queued", already_started: false });
    expect(shown).toMatchObject({ kind: "report", partial: true, report: { reportId: ID, taskId: `rpt-${ID}`, range: { from: "2025-01", to: "2025-12" } } });
  });

  it("no ID (an app following a task, or nothing yet): being started, and no report is guessed", () => {
    for (const none of [undefined, null, {}, { report: {} }, { taskId: `rpt-${ID}` }, { report_id: "not-an-id" }]) {
      expect(readToolResult(none), JSON.stringify(none)).toEqual({ kind: "starting" });
    }
  });

  it("a list of the newest reports is only a list: none of them is followed", () => {
    const { report: one } = result();
    expect(readToolResult({ recent: [one] })).toMatchObject({ kind: "list", reports: [{ reportId: ID }] });
    expect(readToolResult({ recent: [] })).toEqual({ kind: "list", reports: [] });
  });

  it("says so when the result has an ID but the rest can't be read", () => {
    const { report: one } = result();
    for (const bad of [{ report: { ...one, status: "unheard_of" } }, { report: { ...one, from_month: "March" } }, { report: { ...one, summary: { revenue: 5 } } }, { recent: [{}] }]) {
      expect(readToolResult(bad)).toEqual({ kind: "unreadable" });
    }
  });

  it("a reply about another report, an error or a list is no answer", () => {
    expect(readReply({ structuredContent: result() }, ID)?.reportId).toBe(ID);
    expect(readReply({ structuredContent: result({ report_id: OTHER_ID }) }, ID)).toBeNull();
    expect(readReply({ isError: true, structuredContent: result() }, ID)).toBeNull();
    expect(readReply({ structuredContent: { recent: [] } }, ID)).toBeNull();
    expect(readReply({}, ID)).toBeNull();
  });
});

describe("what it shows", () => {
  it("has words for every status the server can send, and knows which are final", () => {
    expect(Object.keys(STATUS_TITLES).sort()).toEqual([...REPORT_STATUSES].sort());
    expect(REPORT_STATUSES.filter((s) => !isFinished(s)).sort()).toEqual(["awaiting_size_confirmation", "queued", "running"]);
  });

  it("counts months across a change of year", () => {
    expect(progressOf(report())).toEqual({ text: "Month 4 of 18", done: 3, total: 18 });
    expect(progressOf(report({ current_step: "month-2026-08" }))).toMatchObject({ text: "Month 18 of 18", done: 17 });
    expect(progressOf(report({ current_step: "totals" }))).toMatchObject({ done: 18, total: 18 });
    // A step that isn't a month shows no made-up month number.
    expect(progressOf(report({ current_step: null }))).toMatchObject({ text: "Getting ready to add up 18 months", done: 0 });
    expect(progressOf(report({ current_step: "recheck-member" }))).toMatchObject({ done: 0 });
  });

  it("reads the finished figures, and names the months", () => {
    const done = report({ status: "waiting_approval", summary });
    expect(titleOf(done)).toBe("Sales report: March 2025 to August 2026");
    expect(done.summary).toEqual({
      revenue: 1234.5,
      orders: 3,
      units: 7,
      months: [{ label: "March 2025", revenue: 1234.5, orders: 3 }],
      topProducts: [{ name: "Rice 5kg", revenue: 1234.5, units: 7 }],
      topCustomers: [{ name: "Karachi Mart", revenue: 1234.5, orders: 3 }],
    });
  });

  it("names the months of a step 13 report, whose months have no year", () => {
    const old = { ...summary!, year: 2025, months: [{ month: 2, revenue: "10.00", orders: 1 }] };
    const done = report({ year: 2025, from_month: "2025-01", to_month: "2025-12", status: "published", summary: old });
    expect(done.summary?.months[0]?.label).toBe("February 2025");
  });
});

describe("asking again", () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  const watch = (ask: () => Promise<Report | null>, now = false) => {
    const seen = { onReport: vi.fn(), onPaused: vi.fn(), ask: vi.fn(ask) };
    return { ...seen, stop: watchReport({ ...seen, now }) };
  };

  it("asks every 5 seconds; or at once when told to", async () => {
    const w = watch(async () => report());
    await vi.advanceTimersByTimeAsync(ASK_EVERY_MS - 1);
    expect(w.ask).toHaveBeenCalledTimes(0);
    await vi.advanceTimersByTimeAsync(1);
    expect(w.ask).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(ASK_EVERY_MS * 3);
    expect(w.ask).toHaveBeenCalledTimes(4);
    w.stop();

    const atOnce = watch(async () => report(), true);
    await vi.advanceTimersByTimeAsync(0);
    expect(atOnce.ask).toHaveBeenCalledTimes(1);
    atOnce.stop();
  });

  it("stops at every finished status, and keeps asking at every other", async () => {
    for (const status of REPORT_STATUSES) {
      const w = watch(async () => report({ status }));
      await vi.advanceTimersByTimeAsync(ASK_EVERY_MS * 4);
      expect(w.ask, status).toHaveBeenCalledTimes(isFinished(status) ? 1 : 4);
      expect(w.onReport, status).toHaveBeenLastCalledWith(expect.objectContaining({ status }));
      expect(w.onPaused, status).not.toHaveBeenCalled();
      w.stop();
    }
  });

  it("pauses after three checks in a row with no answer; one answer starts the count again", async () => {
    const replies = ["throw", null, "ok", null, "throw", null];
    const w = watch(async () => {
      const next = replies.shift();
      if (next === "throw") throw new Error("offline");
      return next === "ok" ? report() : null;
    });
    await vi.advanceTimersByTimeAsync(ASK_EVERY_MS * 5);
    expect(w.onPaused).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(ASK_EVERY_MS * 10);
    expect(w.onPaused.mock.calls).toEqual([["no-answer"]]);
    expect(w.ask).toHaveBeenCalledTimes(6);
  });

  it("pauses after 15 minutes", async () => {
    const w = watch(async () => report());
    await vi.advanceTimersByTimeAsync(GIVE_UP_MS - ASK_EVERY_MS);
    expect(w.onPaused).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(GIVE_UP_MS);
    expect(w.onPaused.mock.calls).toEqual([["too-long"]]);
    expect(w.ask).toHaveBeenCalledTimes(GIVE_UP_MS / ASK_EVERY_MS);
  });

  it("never has two checks waiting at once, and ignores a reply that comes after it was stopped", async () => {
    let answer!: (r: Report) => void;
    const w = watch(() => new Promise((resolve) => (answer = resolve)));
    await vi.advanceTimersByTimeAsync(ASK_EVERY_MS * 10);
    expect(w.ask).toHaveBeenCalledTimes(1);
    w.stop();
    answer(report());
    await vi.advanceTimersByTimeAsync(ASK_EVERY_MS * 10);
    expect(w.onReport).not.toHaveBeenCalled();
    expect(w.ask).toHaveBeenCalledTimes(1);
  });
});
