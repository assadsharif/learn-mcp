// Table: rows of facts under headings. Use it when the user wants to read
// individual records (products, order lines), not totals or trends.
import type { ReactNode } from "react";
import "./components.css";

export interface Column {
  label: string;
  /** Right-aligned, with figures that line up. */
  numeric?: boolean;
}

export interface TableProps {
  title: string;
  columns: Column[];
  /** One cell per column. The first names the row for screen readers. */
  rows: ReactNode[][];
  footer?: { label: string; value: string };
}

export function Table({ title, columns, rows, footer }: TableProps) {
  const cls = (i: number) => (columns[i]?.numeric ? "num" : undefined);
  return (
    <div className="table-scroll">
      <table className="data-table">
        <caption>{title}</caption>
        <thead>
          <tr>
            {columns.map((c, i) => (
              <th scope="col" key={c.label} className={cls(i)}>
                {c.label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row, r) => (
            <tr key={r}>
              {row.map((cell, i) =>
                i === 0 ? (
                  <th scope="row" key={i}>
                    {cell}
                  </th>
                ) : (
                  <td key={i} className={cls(i)}>
                    {cell}
                  </td>
                ),
              )}
            </tr>
          ))}
        </tbody>
        {footer && (
          <tfoot>
            <tr>
              <th scope="row" colSpan={columns.length - 1}>
                {footer.label}
              </th>
              <td className="num">{footer.value}</td>
            </tr>
          </tfoot>
        )}
      </table>
    </div>
  );
}
