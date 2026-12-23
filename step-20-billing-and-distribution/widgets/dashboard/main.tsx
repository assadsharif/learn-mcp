// Dashboard widget, shown in the chat with a show_dashboard result.
//
// The model chose the panels and their order; the server filled them. This
// file only maps each kind of panel to its part of the widget library, so a
// new screen needs no new code here. Every name is React text, never HTML.

import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "../shared/theme.css";
import "./dashboard.css";
import { Chart } from "../shared/components/Chart.tsx";
import { KpiRow } from "../shared/components/KpiCard.tsx";
import { ReportList } from "../shared/components/Report.tsx";
import { Table } from "../shared/components/Table.tsx";
import { type Panel, parseDashboard } from "../shared/dashboard.ts";
import { textOf } from "../shared/orders.ts";
import { useStockroomApp } from "../shared/useStockroomApp.ts";

function PanelView({ panel }: { panel: Panel }) {
  switch (panel.kind) {
    case "kpis":
      return <KpiRow cards={panel.cards} />;
    case "chart":
      return <Chart {...panel} />;
    case "table":
      if (panel.rows.length > 0) return <Table title={panel.title} columns={panel.columns} rows={panel.rows} />;
      return (
        <p className="sr-muted">
          <strong>{panel.title}</strong> · {panel.empty}
        </p>
      );
    case "report":
      return <ReportList title={panel.title} reports={panel.reports} />;
    case "error":
      return (
        <p className="sr-error" role="alert">
          <strong>{panel.title}</strong> · {panel.message}
        </p>
      );
  }
}

function Dashboard() {
  const { connected, error, result } = useStockroomApp("Stockroom Dashboard");

  if (error) return <p className="sr-error">Couldn't connect to the chat app: {error.message}</p>;
  if (!connected) return <p className="sr-muted">Connecting…</p>;
  if (!result) return <p className="sr-muted">Loading the dashboard…</p>;
  if (result.isError) return <p className="sr-error" role="alert">{textOf(result) || "The dashboard couldn't be loaded."}</p>;

  const data = parseDashboard(result.structuredContent);
  if (!data) return <p className="sr-error" role="alert">The dashboard arrived in a shape this screen doesn't recognise.</p>;
  return (
    <main className="dashboard">
      <h1>
        {data.label}{" "}
        <span className="sr-muted small">
          {data.from === data.to ? data.from : `${data.from} to ${data.to}`}
        </span>
      </h1>
      {data.panels.map((panel, i) => (
        <PanelView key={i} panel={panel} />
      ))}
    </main>
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <Dashboard />
  </StrictMode>,
);
