// The dates a dashboard covers (step 20). The model names a period ("last
// quarter") and the SERVER works out the dates, so "last quarter" can't mean
// one thing in Claude and another in ChatGPT. Plain functions with no
// imports from the Worker, tested in test/node/dashboard-period.test.ts.
//
// Every date is 'YYYY-MM-DD' text in UTC, like the rest of the server.

export const PERIODS = ["this_month", "last_month", "this_quarter", "last_quarter", "this_year", "last_year", "last_12_months"] as const;
export type Period = (typeof PERIODS)[number];

export interface DateRange {
  from: string;
  to: string;
}

export interface Resolved extends DateRange {
  label: string;
  /** The range to compare with: the period before, cut to the same length while this one is still running. */
  previous: DateRange;
}

const iso = (d: Date): string => d.toISOString().slice(0, 10);
const parse = (day: string): Date => new Date(`${day}T00:00:00Z`);

export function addDays(day: string, n: number): string {
  const d = parse(day);
  d.setUTCDate(d.getUTCDate() + n);
  return iso(d);
}

const daysBetween = (a: string, b: string): number => Math.round((parse(b).getTime() - parse(a).getTime()) / 86_400_000);

/** The first day of the month `n` months after the month `day` is in. */
export function monthStart(day: string, n = 0): string {
  const d = parse(day);
  return iso(new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + n, 1)));
}

/**
 * The first day of the quarter `day` is in. Quarters follow the company's
 * fiscal year: a year that starts in February has quarters from February,
 * May, August and November.
 */
export function quarterStart(day: string, fiscalYearStartMonth: number): string {
  const month = parse(day).getUTCMonth(); // 0 to 11
  const into = (month - (fiscalYearStartMonth - 1) + 12) % 3;
  return monthStart(day, -into);
}

const LABELS: Record<Period, string> = {
  this_month: "This month so far",
  last_month: "Last month",
  this_quarter: "This quarter so far",
  last_quarter: "Last quarter",
  this_year: "This year so far",
  last_year: "Last year",
  last_12_months: "Last 12 months",
};

// Where each period starts, how many months long it is, and whether it is
// over (else it runs to today).
function shape(period: Period, today: string, fiscalYearStartMonth: number): { start: string; months: number; over: boolean } {
  const january = `${today.slice(0, 4)}-01-01`;
  const quarter = quarterStart(today, fiscalYearStartMonth);
  switch (period) {
    case "this_month":
      return { start: monthStart(today), months: 1, over: false };
    case "last_month":
      return { start: monthStart(today, -1), months: 1, over: true };
    case "this_quarter":
      return { start: quarter, months: 3, over: false };
    case "last_quarter":
      return { start: monthStart(quarter, -3), months: 3, over: true };
    case "this_year":
      return { start: january, months: 12, over: false };
    case "last_year":
      return { start: monthStart(january, -12), months: 12, over: true };
    case "last_12_months":
      return { start: monthStart(today, -11), months: 12, over: false };
  }
}

export function resolvePeriod(period: Period, today: string, fiscalYearStartMonth: number): Resolved {
  const { start, months, over } = shape(period, today, fiscalYearStartMonth);
  const before = monthStart(start, -months);
  const lastDayBefore = addDays(start, -1);
  if (over) {
    return { label: LABELS[period], from: start, to: addDays(monthStart(start, months), -1), previous: { from: before, to: lastDayBefore } };
  }
  // Still running: compare the first N days with the first N days of the
  // period before, or a month of 5 days would always look like a collapse.
  const sameLength = addDays(before, daysBetween(start, today));
  return { label: LABELS[period], from: start, to: today, previous: { from: before, to: sameLength < lastDayBefore ? sameLength : lastDayBefore } };
}

/** A range the user named themselves, compared with the same number of days before it. */
export function customRange(from: string, to: string): Resolved {
  const days = daysBetween(from, to) + 1;
  return { label: "Chosen dates", from, to, previous: { from: addDays(from, -days), to: addDays(from, -1) } };
}

const SHORT = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
/** "2026-11" as "Nov 2026". */
export const shortMonth = (month: string): string => `${SHORT[Number(month.slice(5, 7)) - 1]} ${month.slice(0, 4)}`;

/** Every month from the one `from` is in to the one `to` is in, as 'YYYY-MM'. */
export function monthsBetween(from: string, to: string): string[] {
  const months: string[] = [];
  for (let m = monthStart(from); m <= to; m = monthStart(m, 1)) months.push(m.slice(0, 7));
  return months;
}
