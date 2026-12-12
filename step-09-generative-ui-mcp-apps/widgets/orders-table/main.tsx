// OrdersTable widget, shown in the chat with a list_orders result.
//
// Data path: the model calls list_orders -> the server checks the caller's
// company and returns text + structuredContent -> the host renders this
// widget (list_orders' _meta.ui.resourceUri) and sends it that result.
// "Next page" calls list_orders again THROUGH THE HOST (app.callServerTool),
// as the same signed-in user, with the same filters and the sealed cursor.
// The widget holds no token and never fetches anything itself.

import { StrictMode, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import "../shared/theme.css";
import "./orders-table.css";
import { formatCount, formatRupees, plural } from "../shared/format.ts";
import { type OrdersPage, nextPageArguments, parseOrdersPage, textOf } from "../shared/orders.ts";
import { useStockroomApp } from "../shared/useStockroomApp.ts";

function OrdersTable() {
  const { app, connected, error, result, input } = useStockroomApp("Stockroom OrdersTable");
  // pages[0] is the model's result; Next page adds one, Previous steps back.
  const [pages, setPages] = useState<OrdersPage[]>([]);
  const [shown, setShown] = useState(0);
  const [loading, setLoading] = useState(false);
  const [pageError, setPageError] = useState<string | null>(null);

  // A new result from the model starts the table again from its first page.
  useEffect(() => {
    if (!result || result.isError) return;
    const page = parseOrdersPage(result.structuredContent);
    setPages(page ? [page] : []);
    setShown(0);
    setPageError(null);
  }, [result]);

  if (error) return <p className="sr-error">Couldn't connect to the chat app: {error.message}</p>;
  if (!connected) return <p className="sr-muted">Connecting…</p>;
  if (!result) return <p className="sr-muted">Loading orders…</p>;
  // The tool refused (bad dates, a database problem): show the server's own words.
  if (result.isError) return <p className="sr-error" role="alert">{textOf(result) || "The orders couldn't be loaded."}</p>;

  const page = pages[shown];
  if (!page) return <p className="sr-error" role="alert">The orders arrived in a shape this table doesn't recognise.</p>;
  if (page.orders.length === 0 && shown === 0) return <p className="sr-muted">No orders match these filters.</p>;

  async function nextPage() {
    if (!app || !page?.nextCursor) return;
    // Already fetched (we came back with Previous): just show it again.
    if (pages[shown + 1]) {
      setShown(shown + 1);
      return;
    }
    setLoading(true);
    setPageError(null);
    try {
      const next = await app.callServerTool({ name: "list_orders", arguments: nextPageArguments(input, page.nextCursor) });
      const parsed = next.isError ? null : parseOrdersPage(next.structuredContent);
      if (!parsed) {
        setPageError(textOf(next) || "The next page couldn't be loaded. Try again.");
        return;
      }
      setPages([...pages.slice(0, shown + 1), parsed]);
      setShown(shown + 1);
    } catch {
      setPageError("The chat app couldn't reach the server. Try again in a moment.");
    } finally {
      setLoading(false);
    }
  }

  const first = shown === 0 ? 1 : pages.slice(0, shown).reduce((n, p) => n + p.orders.length, 0) + 1;
  const last = first + page.orders.length - 1;

  return (
    <div className="orders">
      <div className="orders-scroll">
        <table>
          <caption>
            Orders {formatCount(first)}–{formatCount(last)}, newest first
            {page.nextCursor ? " (more match)" : ""}
          </caption>
          <thead>
            <tr>
              <th scope="col">Order</th>
              <th scope="col">Date</th>
              <th scope="col">Customer</th>
              <th scope="col">City</th>
              <th scope="col" className="num">Lines</th>
              <th scope="col" className="num">Units</th>
              <th scope="col" className="num">Total</th>
            </tr>
          </thead>
          <tbody>
            {page.orders.map((o) => (
              <tr key={o.order_number}>
                <th scope="row">{o.order_number}</th>
                <td>{o.order_date}</td>
                <td>{o.customer}</td>
                <td>{o.city}</td>
                <td className="num">{formatCount(o.lines)}</td>
                <td className="num">{formatCount(o.units)}</td>
                <td className="num">{formatRupees(o.total)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="orders-nav">
        <button type="button" onClick={() => setShown(shown - 1)} disabled={shown === 0 || loading}>
          Previous
        </button>
        <span className="sr-muted" aria-live="polite">
          {loading ? "Loading…" : `Page ${shown + 1} · ${plural(page.orders.length, "order")}`}
        </span>
        <button type="button" onClick={nextPage} disabled={!page.nextCursor || loading}>
          Next page
        </button>
      </div>
      {pageError && (
        <p className="sr-error" role="alert">
          {pageError}
        </p>
      )}
    </div>
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <OrdersTable />
  </StrictMode>,
);
