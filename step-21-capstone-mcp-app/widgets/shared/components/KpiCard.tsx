// KpiCard: one figure with its name. Use it when the answer is a number, not a
// list or a shape over time.
import "./components.css";

export interface KpiCardProps {
  title: string;
  /** Already formatted, e.g. "PKR 12,500.00". */
  value: string;
  note?: string;
  /** Something the user should act on. */
  alert?: boolean;
}

/** A row of cards that wraps on a narrow screen. */
export function KpiRow({ cards }: { cards: KpiCardProps[] }) {
  return (
    <dl className="kpis">
      {cards.map(({ title, value, note, alert }) => (
        <div className="kpi" key={title}>
          <dt>{title}</dt>
          <dd className="kpi-value">{value}</dd>
          {note && <dd className={`small ${alert ? "sr-error" : "sr-muted"}`}>{note}</dd>}
        </div>
      ))}
    </dl>
  );
}
