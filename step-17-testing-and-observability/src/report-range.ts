// The months a sales report covers (step 14): "YYYY-MM" text, from the first
// month to the last, both included. Plain functions with no imports, so the
// tools, the Workflow, the task store and the Node tests all count alike.

// More than this many months is a big report: the starter must confirm it.
export const CONFIRM_ABOVE_MONTHS = 12;
// The most one report may cover (migration 014 enforces it too).
export const MAX_REPORT_MONTHS = 24;

export const MONTH_PATTERN = /^20\d{2}-(0[1-9]|1[0-2])$/;

export interface MonthRange {
  from: string;
  to: string;
}

// "2026-03" as a count of months, so months can be subtracted and compared.
const asNumber = (month: string): number => Number(month.slice(0, 4)) * 12 + Number(month.slice(5, 7)) - 1;

export const countMonths = (r: MonthRange): number => asNumber(r.to) - asNumber(r.from) + 1;

// Every month of the range, in order. Built only from the range, so a
// Workflow that replays gets the same list, and so the same step names.
export function monthsOf(r: MonthRange): string[] {
  const first = asNumber(r.from);
  return Array.from({ length: countMonths(r) }, (_, i) => {
    const n = first + i;
    return `${Math.floor(n / 12)}-${String((n % 12) + 1).padStart(2, "0")}`;
  });
}

export const calendarYear = (year: number): MonthRange => ({ from: `${year}-01`, to: `${year}-12` });

// The year, when the range is exactly January to December of it; else null.
export function yearOf(r: MonthRange): number | null {
  const year = Number(r.from.slice(0, 4));
  const whole = calendarYear(year);
  return r.from === whole.from && r.to === whole.to ? year : null;
}

// "2025", "March 2026" or "March 2025 to August 2026".
export function rangeText(r: MonthRange): string {
  const year = yearOf(r);
  if (year !== null) return String(year);
  return r.from === r.to ? monthText(r.from) : `${monthText(r.from)} to ${monthText(r.to)}`;
}

const NAMES = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
export const monthText = (month: string): string => `${NAMES[Number(month.slice(5, 7)) - 1]} ${month.slice(0, 4)}`;

// What is wrong with a range the user asked for, in words the model can act
// on, or null when it is fine. `thisMonth` is the current month in UTC.
export function rangeProblem(r: MonthRange, thisMonth: string): string | null {
  const months = countMonths(r);
  if (months < 1) return `from_month (${r.from}) is after to_month (${r.to}). Nothing was started. Swap them and try again.`;
  if (r.to > thisMonth) return `${monthText(r.to)} hasn't happened yet. Nothing was started. Choose a to_month of ${thisMonth} or earlier.`;
  if (months > MAX_REPORT_MONTHS) {
    return `That is ${months} months, and one report covers at most ${MAX_REPORT_MONTHS}. Nothing was started. Choose a shorter range, or make two reports.`;
  }
  return null;
}
