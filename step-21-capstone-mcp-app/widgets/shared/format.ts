// How the widgets write amounts, quantities and statuses. Kept out of React so
// it is easy to test (test/node/widgets.test.ts).
export const money = (amount: number, currency: string) => `${currency} ${amount.toLocaleString("en", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
export const count = (n: number) => n.toLocaleString("en");

// Cents, so 0.1 + 0.2 never shows as 0.30000000000000004.
export const orderTotal = (lines: { quantity: number; unitCost: number }[]) => lines.reduce((sum, l) => sum + l.quantity * Math.round(l.unitCost * 100), 0) / 100;

export type Tone = "good" | "warning" | "bad" | "quiet";

export const STOCK_LABEL = { out: { text: "Out of stock", tone: "bad" }, low: { text: "Low", tone: "warning" }, ok: { text: "OK", tone: "good" } } as const satisfies Record<string, { text: string; tone: Tone }>;

export const ORDER_LABEL = {
  pending_approval: { text: "Waiting for approval", tone: "warning" },
  approved: { text: "Approved, being placed", tone: "good" },
  ordered: { text: "Waiting for delivery", tone: "good" },
  delivered: { text: "Delivered", tone: "quiet" },
  rejected: { text: "Rejected", tone: "bad" },
  cancelled: { text: "Cancelled", tone: "quiet" },
  expired: { text: "Expired", tone: "quiet" },
} as const satisfies Record<string, { text: string; tone: Tone }>;

export const EVENT_LABEL: Record<string, string> = {
  created: "Asked for",
  approved: "Approved",
  approval_void: "Approval no longer valid",
  rejected: "Rejected",
  ordered: "Placed",
  reminder: "Delivery reminder",
  delivered: "Delivered",
  cancelled: "Cancelled",
  expired: "Expired",
};
