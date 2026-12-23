// The plan widget (step 20), shown in the chat with a get_my_plan result.
//
// It shows the company's plan, how much of this month's allowance is used,
// and when it resets. It has NO checkout and NO upgrade button: payment
// happens on Stripe's own page, reached through a link the server sends
// outside the chat (step 20, later). The widget holds no data of its own:
// everything it shows is in the tool result the server built for this company.

import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "../shared/theme.css";
import { useStockroomApp } from "../shared/useStockroomApp.ts";

type PlanResult = {
  plan: string;
  planName: string;
  used: number;
  limit: number;
  remaining: number;
  resetsOn: string;
};

function readPlan(value: unknown): PlanResult | null {
  if (!value || typeof value !== "object") return null;
  const v = value as Record<string, unknown>;
  if (typeof v.planName !== "string" || typeof v.used !== "number" || typeof v.limit !== "number") return null;
  return v as unknown as PlanResult;
}

function Plan() {
  const { error, connected, result } = useStockroomApp("Stockroom Plan");
  if (error) return <p className="sr-error">Couldn't connect to the chat app: {error.message}</p>;
  if (!connected) return <p className="sr-muted">Connecting…</p>;
  if (result?.isError) return <p className="sr-error" role="alert">The plan couldn't be read.</p>;

  const plan = readPlan(result?.structuredContent);
  if (!plan) return <p className="sr-muted">No plan to show yet.</p>;

  const share = plan.limit > 0 ? Math.min(100, Math.round((plan.used / plan.limit) * 100)) : 0;
  return (
    <section aria-label="Plan and usage">
      <h2 style={{ margin: "0 0 4px" }}>{plan.planName} plan</h2>
      <p className="sr-muted" style={{ margin: "0 0 12px" }}>
        {plan.used.toLocaleString()} of {plan.limit.toLocaleString()} tool calls used this month. {plan.remaining.toLocaleString()} left.
      </p>
      <div
        role="progressbar"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={share}
        style={{ height: 10, background: "var(--sr-bg)", border: "1px solid var(--sr-border)", borderRadius: 5, overflow: "hidden" }}
      >
        <div style={{ width: `${share}%`, height: "100%", background: "var(--sr-accent)" }} />
      </div>
      <p className="sr-muted" style={{ marginTop: 12 }}>
        The allowance resets on {plan.resetsOn} (UTC).
      </p>
    </section>
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <Plan />
  </StrictMode>,
);
