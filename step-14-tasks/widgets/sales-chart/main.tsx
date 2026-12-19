// SalesChart widget, shown in the chat with a get_sales_summary result.
//
// Our own SVG bars, no chart library: a few dozen lines, nothing extra in the
// bundle, and every label is React text (never HTML), so a product named
// "<script>" is drawn as those characters.
//   by month               -> vertical bars, oldest to newest (a time line)
//   by product or customer -> horizontal bars, largest first
// The value is written beside every bar, so nobody has to judge lengths, and
// a visually hidden table gives screen readers the same numbers.

import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "../shared/theme.css";
import "./sales-chart.css";
import { type Bar, type SalesChartData, barShare, parseSalesSummary, showingNote } from "../shared/chart.ts";
import { formatCount, formatRupees } from "../shared/format.ts";
import { textOf } from "../shared/orders.ts";
import { useStockroomApp } from "../shared/useStockroomApp.ts";

const WIDTH = 600;

// Long names are shortened on the chart; the full name is in the <title>
// tooltip and in the hidden table.
function short(label: string, max: number): string {
  return label.length > max ? `${label.slice(0, max - 1)}…` : label;
}

function HorizontalBars({ data }: { data: SalesChartData }) {
  const row = 28;
  const labelWidth = 170;
  const valueWidth = 110;
  const barSpace = WIDTH - labelWidth - valueWidth;
  const height = data.bars.length * row;
  return (
    <svg viewBox={`0 0 ${WIDTH} ${height}`} width="100%" role="img" aria-labelledby="chart-title chart-desc">
      {data.bars.map((bar, i) => {
        const y = i * row;
        const w = Math.max(barShare(bar.revenue, data.bars) * barSpace, bar.revenue > 0 ? 2 : 0);
        return (
          <g key={`${bar.label}-${i}`}>
            <title>{`${bar.label}: ${formatRupees(bar.revenue)}${bar.detail ? `, ${bar.detail}` : ""}`}</title>
            <text x={labelWidth - 8} y={y + row / 2} textAnchor="end" dominantBaseline="middle" className="label">
              {short(bar.label, 24)}
            </text>
            <rect x={labelWidth} y={y + 5} width={w} height={row - 10} rx={3} className="bar" />
            <text x={labelWidth + w + 6} y={y + row / 2} dominantBaseline="middle" className="value">
              {formatRupees(bar.revenue)}
            </text>
          </g>
        );
      })}
    </svg>
  );
}

function VerticalBars({ data }: { data: SalesChartData }) {
  const height = 240;
  const top = 22; // room for the value above the tallest bar
  const bottom = 40; // room for the month labels
  const plot = height - top - bottom;
  const slot = WIDTH / Math.max(data.bars.length, 1);
  const barWidth = Math.min(48, slot * 0.7);
  // Values above bars get crowded past ~8 months; then the tooltip and table carry them.
  const showValues = data.bars.length <= 8;
  return (
    <svg viewBox={`0 0 ${WIDTH} ${height}`} width="100%" role="img" aria-labelledby="chart-title chart-desc">
      <line x1={0} x2={WIDTH} y1={top + plot} y2={top + plot} className="axis" />
      {data.bars.map((bar: Bar, i) => {
        const h = Math.max(barShare(bar.revenue, data.bars) * plot, bar.revenue > 0 ? 2 : 0);
        const x = i * slot + (slot - barWidth) / 2;
        const cx = i * slot + slot / 2;
        return (
          <g key={`${bar.label}-${i}`}>
            <title>{`${bar.label}: ${formatRupees(bar.revenue)}${bar.detail ? `, ${bar.detail}` : ""}`}</title>
            <rect x={x} y={top + plot - h} width={barWidth} height={h} rx={3} className="bar" />
            {showValues && (
              <text x={cx} y={top + plot - h - 6} textAnchor="middle" className="value">
                {formatRupees(bar.revenue)}
              </text>
            )}
            <text x={cx} y={top + plot + 18} textAnchor="middle" className="label">
              {bar.label}
            </text>
          </g>
        );
      })}
    </svg>
  );
}

function SalesChart() {
  const { connected, error, result } = useStockroomApp("Stockroom SalesChart");

  if (error) return <p className="sr-error">Couldn't connect to the chat app: {error.message}</p>;
  if (!connected) return <p className="sr-muted">Connecting…</p>;
  if (!result) return <p className="sr-muted">Loading sales…</p>;
  if (result.isError) return <p className="sr-error" role="alert">{textOf(result) || "The sales couldn't be loaded."}</p>;

  const data = parseSalesSummary(result.structuredContent);
  if (!data) return <p className="sr-error" role="alert">The sales arrived in a shape this chart doesn't recognise.</p>;
  if (data.bars.length === 0) return <p className="sr-muted">No sales in this period.</p>;

  const title = `Revenue by ${data.by}`;
  const note = showingNote(data);
  return (
    <figure className="chart">
      <figcaption>
        <strong id="chart-title">{title}</strong>
        <span className="sr-muted" id="chart-desc">
          {" "}
          · {formatRupees(data.totals.revenue)} from {formatCount(data.totals.orders)} order{data.totals.orders === 1 ? "" : "s"}
          {note ? ` · ${note}` : ""}
        </span>
      </figcaption>
      {data.by === "month" ? <VerticalBars data={data} /> : <HorizontalBars data={data} />}
      <table className="sr-only">
        <caption>{title}</caption>
        <thead>
          <tr>
            <th scope="col">{data.by}</th>
            <th scope="col">Revenue</th>
            <th scope="col">Detail</th>
          </tr>
        </thead>
        <tbody>
          {data.bars.map((bar, i) => (
            <tr key={`${bar.label}-${i}`}>
              <th scope="row">{bar.label}</th>
              <td>{formatRupees(bar.revenue)}</td>
              <td>{bar.detail}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </figure>
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <SalesChart />
  </StrictMode>,
);
