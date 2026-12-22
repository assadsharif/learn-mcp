// SalesChart widget, shown in the chat with a get_sales_summary result: one
// Chart (widgets/shared/components/Chart.tsx).
//   by month               -> bars over time, oldest to newest
//   by product or customer -> ranked bars, largest first

import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "../shared/theme.css";
import { parseSalesSummary, showingNote } from "../shared/chart.ts";
import { Chart } from "../shared/components/Chart.tsx";
import { formatRupees, plural } from "../shared/format.ts";
import { textOf } from "../shared/orders.ts";
import { useStockroomApp } from "../shared/useStockroomApp.ts";

function SalesChart() {
  const { connected, error, result } = useStockroomApp("Stockroom SalesChart");

  if (error) return <p className="sr-error">Couldn't connect to the chat app: {error.message}</p>;
  if (!connected) return <p className="sr-muted">Connecting…</p>;
  if (!result) return <p className="sr-muted">Loading sales…</p>;
  if (result.isError) return <p className="sr-error" role="alert">{textOf(result) || "The sales couldn't be loaded."}</p>;

  const data = parseSalesSummary(result.structuredContent);
  if (!data) return <p className="sr-error" role="alert">The sales arrived in a shape this chart doesn't recognise.</p>;
  if (data.bars.length === 0) return <p className="sr-muted">No sales in this period.</p>;

  const showing = showingNote(data);
  const note = `${formatRupees(data.totals.revenue)} from ${plural(data.totals.orders, "order")}${showing ? ` · ${showing}` : ""}`;
  return <Chart title={`Revenue by ${data.by}`} note={note} layout={data.by === "month" ? "time" : "ranked"} of={data.by} bars={data.bars} />;
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <SalesChart />
  </StrictMode>,
);
