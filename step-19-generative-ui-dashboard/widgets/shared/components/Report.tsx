// Report: a sales report's status and progress, then its figures. Also the
// short list of the company's newest reports. Use it for work that takes
// time and ends in a document, not for a quick total.
import "./components.css";
import { formatCount, formatRupees, plural } from "../format.ts";
import { type Report as ReportData, STATUS_TITLES, type Summary, isFinished, progressOf, titleOf } from "../task-status.ts";
import { Table } from "./Table.tsx";

function CountTable({ title, first, counted, rows }: { title: string; first: string; counted: string; rows: { name: string; count: number; revenue: number }[] }) {
  if (rows.length === 0) return null;
  return (
    <Table
      title={title}
      columns={[{ label: first }, { label: counted, numeric: true }, { label: "Revenue", numeric: true }]}
      rows={rows.map((r) => [r.name, formatCount(r.count), formatRupees(r.revenue)])}
    />
  );
}

function Figures({ summary }: { summary: Summary }) {
  return (
    <>
      <p className="total">
        <strong>{formatRupees(summary.revenue)}</strong>{" "}
        <span className="sr-muted">
          from {plural(summary.orders, "order")}, {plural(summary.units, "unit")}
        </span>
      </p>
      <CountTable title="Revenue by month" first="Month" counted="Orders" rows={summary.months.map((m) => ({ name: m.label, count: m.orders, revenue: m.revenue }))} />
      <CountTable title="Top products" first="Product" counted="Units" rows={summary.topProducts.map((p) => ({ name: p.name, count: p.units, revenue: p.revenue }))} />
      <CountTable title="Top customers" first="Customer" counted="Orders" rows={summary.topCustomers.map((c) => ({ name: c.name, count: c.orders, revenue: c.revenue }))} />
    </>
  );
}

export function Report({ report }: { report: ReportData }) {
  const progress = progressOf(report);
  const asking = report.status === "awaiting_size_confirmation";
  return (
    <div className="report">
      <h1>{titleOf(report)}</h1>
      {/* role="status": a screen reader reads out each change. */}
      <p role="status" className={report.summary ? "ok" : undefined}>
        {STATUS_TITLES[report.status]}
        {!isFinished(report.status) && !asking ? `: ${progress.text}` : ""}
      </p>
      {asking && <p>This report covers more than a year. Answer the question in the chat app to build it or to stop.</p>}
      {!isFinished(report.status) && !asking && <progress value={progress.done} max={progress.total} aria-label="Months added up" />}
      {report.reason && <p>Reason: {report.reason}</p>}
      {report.summary && <Figures summary={report.summary} />}
      <p className="sr-muted small">Task ID: {report.taskId}</p>
    </div>
  );
}

export function ReportList({ title, reports }: { title: string; reports: ReportData[] }) {
  if (reports.length === 0) return <p className="sr-muted">This company has no sales reports yet.</p>;
  return <Table title={title} columns={[{ label: "Report" }, { label: "Status" }]} rows={reports.map((r) => [titleOf(r), STATUS_TITLES[r.status]])} />;
}
