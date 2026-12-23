// Chart: revenue as bars. Use "time" for months in order, and "ranked" for
// the largest products, customers or cities.
//
// Our own SVG bars, no chart library: a few dozen lines, nothing extra in the
// bundle, and every label is React text (never HTML), so a product named
// "<script>" is drawn as those characters. The value is written beside every
// bar, so nobody has to judge lengths, and a visually hidden table gives
// screen readers the same numbers.
import { useId } from "react";
import "./components.css";
import { type Bar, barShare } from "../chart.ts";
import { formatRupees } from "../format.ts";

const WIDTH = 600;

export interface ChartProps {
  title: string;
  note?: string;
  layout: "time" | "ranked";
  /** What each bar is, for the hidden table: "month", "product"... */
  of: string;
  bars: Bar[];
}

// Long names are shortened on the chart; the full name is in the <title>
// tooltip and in the hidden table.
function short(label: string, max: number): string {
  return label.length > max ? `${label.slice(0, max - 1)}…` : label;
}

const tooltip = (bar: Bar) => `${bar.label}: ${formatRupees(bar.revenue)}${bar.estimate ? " (estimate)" : ""}${bar.detail ? `, ${bar.detail}` : ""}`;
const barClass = (bar: Bar) => (bar.estimate ? "bar-estimate" : "bar");

function RankedBars({ bars, labelledBy }: { bars: Bar[]; labelledBy: string }) {
  const row = 28;
  const labelWidth = 170;
  const valueWidth = 110;
  const barSpace = WIDTH - labelWidth - valueWidth;
  return (
    <svg viewBox={`0 0 ${WIDTH} ${bars.length * row}`} width="100%" role="img" aria-labelledby={labelledBy}>
      {bars.map((bar, i) => {
        const y = i * row;
        const w = Math.max(barShare(bar.revenue, bars) * barSpace, bar.revenue > 0 ? 2 : 0);
        return (
          <g key={`${bar.label}-${i}`}>
            <title>{tooltip(bar)}</title>
            <text x={labelWidth - 8} y={y + row / 2} textAnchor="end" dominantBaseline="middle" className="label">
              {short(bar.label, 24)}
            </text>
            <rect x={labelWidth} y={y + 5} width={w} height={row - 10} rx={3} className={barClass(bar)} />
            <text x={labelWidth + w + 6} y={y + row / 2} dominantBaseline="middle" className="value">
              {formatRupees(bar.revenue)}
            </text>
          </g>
        );
      })}
    </svg>
  );
}

function TimeBars({ bars, labelledBy }: { bars: Bar[]; labelledBy: string }) {
  const height = 240;
  const top = 22; // room for the value above the tallest bar
  const bottom = 40; // room for the month labels
  const plot = height - top - bottom;
  const slot = WIDTH / Math.max(bars.length, 1);
  const barWidth = Math.min(48, slot * 0.7);
  // Values above bars get crowded past ~8 months; then the tooltip and table
  // carry them, and only every second (or third) month is named, because
  // twelve "Jan 2026" labels ran into each other in Claude.
  const showValues = bars.length <= 8;
  const labelEvery = Math.ceil(bars.length / 8);
  return (
    <svg viewBox={`0 0 ${WIDTH} ${height}`} width="100%" role="img" aria-labelledby={labelledBy}>
      <line x1={0} x2={WIDTH} y1={top + plot} y2={top + plot} className="axis" />
      {bars.map((bar, i) => {
        const h = Math.max(barShare(bar.revenue, bars) * plot, bar.revenue > 0 ? 2 : 0);
        const x = i * slot + (slot - barWidth) / 2;
        const cx = i * slot + slot / 2;
        return (
          <g key={`${bar.label}-${i}`}>
            <title>{tooltip(bar)}</title>
            <rect x={x} y={top + plot - h} width={barWidth} height={h} rx={3} className={barClass(bar)} />
            {showValues && (
              <text x={cx} y={top + plot - h - 6} textAnchor="middle" className="value">
                {formatRupees(bar.revenue)}
              </text>
            )}
            {i % labelEvery === 0 && (
              <text x={cx} y={top + plot + 18} textAnchor="middle" className="label">
                {bar.label}
              </text>
            )}
            {bar.estimate && (
              <text x={cx} y={top + plot + 34} textAnchor="middle" className="value">
                estimate
              </text>
            )}
          </g>
        );
      })}
    </svg>
  );
}

export function Chart({ title, note, layout, of, bars }: ChartProps) {
  // Unique per chart, because a dashboard can hold several.
  const id = useId();
  const labelledBy = `${id}-title ${id}-note`;
  return (
    <figure className="chart">
      <figcaption>
        <strong id={`${id}-title`}>{title}</strong>
        <span className="sr-muted" id={`${id}-note`}>
          {note ? ` · ${note}` : ""}
        </span>
      </figcaption>
      {bars.length === 0 ? (
        <p className="sr-muted">No sales in this period.</p>
      ) : layout === "time" ? (
        <TimeBars bars={bars} labelledBy={labelledBy} />
      ) : (
        <RankedBars bars={bars} labelledBy={labelledBy} />
      )}
      {bars.length > 0 && (
        <table className="sr-only">
          <caption>{title}</caption>
          <thead>
            <tr>
              <th scope="col">{of}</th>
              <th scope="col">Revenue</th>
              <th scope="col">Detail</th>
            </tr>
          </thead>
          <tbody>
            {bars.map((bar, i) => (
              <tr key={`${bar.label}-${i}`}>
                <th scope="row">{bar.label}</th>
                <td>{formatRupees(bar.revenue)}</td>
                <td>{[bar.estimate ? "estimate" : "", bar.detail].filter(Boolean).join(", ")}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </figure>
  );
}
