// KpiCard: one number, and how it changed from the period before.
// Use it when the answer is a figure, not a list or a shape over time.
import { changeText } from "../format.ts";
import "./components.css";

export interface KpiCardProps {
  title: string;
  /** Already formatted, e.g. "Rs 12,500". */
  value: string;
  /** Change from the period before, as a share: 0.12 is up 12%. null: nothing to compare. */
  change?: number | null;
  note?: string;
}

export function KpiCard({ title, value, change, note }: KpiCardProps) {
  return (
    <div className="kpi">
      <dt>{title}</dt>
      <dd className="kpi-value">{value}</dd>
      {change !== undefined && change !== null && <dd>{changeText(change)}</dd>}
      {note && <dd className="sr-muted small">{note}</dd>}
    </div>
  );
}

/** A row of cards that wraps on a narrow screen. */
export function KpiRow({ cards }: { cards: KpiCardProps[] }) {
  return (
    <dl className="kpis">
      {cards.map((card) => (
        <KpiCard key={card.title} {...card} />
      ))}
    </dl>
  );
}
