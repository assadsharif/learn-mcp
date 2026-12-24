// BarChart: units per week or per product, as horizontal or upright bars.
//
// Our own SVG, no chart library: nothing extra in the bundle, and every label
// is React text (never HTML), so a product named "<script>" is drawn as those
// characters. Hovering a bar names it exactly; a hidden table gives screen
// readers the same numbers.
import { useId } from "react";
import { count } from "../format.ts";
import "./components.css";

export interface Series {
  name: string;
  values: number[];
}
export interface BarChartProps {
  title: string;
  note?: string;
  labels: string[];
  /** One or two. Colour follows the series' place, so "in" is always the same colour. */
  series: Series[];
  layout: "over_time" | "ranked";
  empty: string;
}

const WIDTH = 600;
const share = (value: number, max: number) => (max > 0 ? Math.max(0, value) / max : 0);
const short = (label: string) => (label.length > 24 ? `${label.slice(0, 23)}…` : label);

// A bar with rounded corners at its data end only, sitting flat on the baseline.
const upright = (x: number, base: number, w: number, h: number) => {
  const r = Math.min(4, w / 2, h);
  return `M${x},${base}V${base - h + r}Q${x},${base - h} ${x + r},${base - h}H${x + w - r}Q${x + w},${base - h} ${x + w},${base - h + r}V${base}Z`;
};
const sideways = (x: number, y: number, w: number, h: number) => {
  const r = Math.min(4, h / 2, w);
  return `M${x},${y}H${x + w - r}Q${x + w},${y} ${x + w},${y + r}V${y + h - r}Q${x + w},${y + h} ${x + w - r},${y + h}H${x}Z`;
};

function OverTime({ labels, series, max, labelledBy }: { labels: string[]; series: Series[]; max: number; labelledBy: string }) {
  const plot = 150;
  const top = 18;
  const slot = WIDTH / labels.length;
  const bar = Math.min(20, (slot * 0.6) / series.length);
  const left = (i: number) => i * slot + (slot - series.length * bar - (series.length - 1) * 2) / 2;
  return (
    <svg viewBox={`0 0 ${WIDTH} ${top + plot + 24}`} width="100%" role="img" aria-labelledby={labelledBy}>
      <line x1={0} x2={WIDTH} y1={top + plot} y2={top + plot} className="axis" />
      {labels.map((label, i) => (
        <g key={label} className="mark">
          {/* The whole column answers the mouse, not only the thin bars. */}
          <rect x={i * slot} y={0} width={slot} height={top + plot + 24} className="hit" />
          <title>{`${label}: ${series.map((s) => `${s.name} ${count(s.values[i] ?? 0)}`).join(", ")}`}</title>
          {series.map((s, k) => {
            const value = s.values[i] ?? 0;
            const h = share(value, max) * plot;
            const x = left(i) + k * (bar + 2);
            return value > 0 && (
              <g key={s.name}>
                <path d={upright(x, top + plot, bar, Math.max(h, 2))} className={`series-${k + 1}`} />
                {value === max && <text x={x + bar / 2} y={top + plot - h - 5} textAnchor="middle" className="value">{count(value)}</text>}
              </g>
            );
          })}
          <text x={i * slot + slot / 2} y={top + plot + 17} textAnchor="middle" className="label">{label}</text>
        </g>
      ))}
    </svg>
  );
}

function Ranked({ labels, values, max, labelledBy }: { labels: string[]; values: number[]; max: number; labelledBy: string }) {
  const row = 26;
  const from = 178;
  const space = WIDTH - from - 70;
  return (
    <svg viewBox={`0 0 ${WIDTH} ${labels.length * row}`} width="100%" role="img" aria-labelledby={labelledBy}>
      {labels.map((label, i) => {
        const value = values[i] ?? 0;
        const w = Math.max(share(value, max) * space, 2);
        return (
          <g key={`${label}-${i}`} className="mark">
            <rect x={0} y={i * row} width={WIDTH} height={row} className="hit" />
            <title>{`${label}: ${count(value)}`}</title>
            <text x={from - 8} y={i * row + row / 2} textAnchor="end" dominantBaseline="middle" className="label">{short(label)}</text>
            <path d={sideways(from, i * row + 5, w, row - 10)} className="series-1" />
            <text x={from + w + 6} y={i * row + row / 2} dominantBaseline="middle" className="value">{count(value)}</text>
          </g>
        );
      })}
    </svg>
  );
}

export function BarChart({ title, note, labels, series, layout, empty }: BarChartProps) {
  const id = useId();
  const max = Math.max(0, ...series.flatMap((s) => s.values));
  return (
    <figure className="chart">
      <figcaption>
        <strong id={id}>{title}</strong>
        {note && <span className="sr-muted"> · {note}</span>}
        {series.length > 1 && (
          <span className="legend">
            {series.map((s, k) => <span key={s.name} className={`key-${k + 1}`}>{s.name}</span>)}
          </span>
        )}
      </figcaption>
      {max === 0 ? <p className="sr-muted">{empty}</p> : layout === "ranked"
        ? <Ranked labels={labels} values={series[0]?.values ?? []} max={max} labelledBy={id} />
        : <OverTime labels={labels} series={series} max={max} labelledBy={id} />}
      {max > 0 && (
        <table className="sr-only">
          <caption>{title}</caption>
          <thead><tr><th scope="col">{layout === "ranked" ? "Product" : "Week of"}</th>{series.map((s) => <th scope="col" key={s.name}>{s.name}</th>)}</tr></thead>
          <tbody>
            {labels.map((label, i) => (
              <tr key={`${label}-${i}`}><th scope="row">{label}</th>{series.map((s) => <td key={s.name}>{count(s.values[i] ?? 0)}</td>)}</tr>
            ))}
          </tbody>
        </table>
      )}
    </figure>
  );
}
