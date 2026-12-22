// OrderForm widget, shown in the chat with an open_order_form result.
//
// Three screens: Edit -> Review -> Done.
//   Edit    the user picks the customer and products from THEIR company's
//           lists (open_order_form's result) and sets quantities.
//   Review  every line, the estimated total, and two buttons: Back to edit,
//           or Create order. Nothing is saved before this second press.
//   Done    the server's own answer: the order number and the total it
//           actually charged, or its error message (then Back to edit).
//
// Create order calls create_order THROUGH THE HOST (app.callServerTool): the
// host sends it as the signed-in user, and the server runs all of
// create_order's checks (company from the token, current prices, unique order
// number). The widget sends only create_order's own fields, never a price or
// a company, and holds no token.

import { StrictMode, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import "../shared/theme.css";
import "./order-form.css";
import { formatRupees } from "../shared/format.ts";
import {
  type CreatedOrder,
  type Draft,
  type FormChoices,
  MAX_LINES,
  MAX_QUANTITY,
  createOrderArguments,
  estimateTotal,
  parseCreatedOrder,
  parseFormChoices,
  problemsWith,
} from "../shared/order-form.ts";
import { textOf } from "../shared/orders.ts";
import { useStockroomApp } from "../shared/useStockroomApp.ts";

type Screen = { name: "edit" } | { name: "review" } | { name: "saving" } | { name: "done"; order: CreatedOrder } | { name: "failed"; message: string };

const today = () => new Date().toISOString().slice(0, 10);
const emptyDraft = (): Draft => ({ orderNumber: "", orderDate: "", customerEmail: "", lines: [{ product: "", quantity: 1 }] });

function OrderForm() {
  const { app, connected, error, result } = useStockroomApp("Stockroom OrderForm");
  const [choices, setChoices] = useState<FormChoices | null>(null);
  const [draft, setDraft] = useState<Draft>(emptyDraft);
  const [screen, setScreen] = useState<Screen>({ name: "edit" });
  const [showProblems, setShowProblems] = useState(false);

  useEffect(() => {
    if (result && !result.isError) setChoices(parseFormChoices(result.structuredContent));
  }, [result]);

  if (error) return <p className="sr-error">Couldn't connect to the chat app: {error.message}</p>;
  if (!connected) return <p className="sr-muted">Connecting…</p>;
  if (!result) return <p className="sr-muted">Opening the order form…</p>;
  if (result.isError) return <p className="sr-error" role="alert">{textOf(result) || "The order form couldn't be opened."}</p>;
  if (!choices) return <p className="sr-error" role="alert">The form's lists arrived in a shape it doesn't recognise.</p>;
  if (choices.customers.length === 0 || choices.products.length === 0) {
    return <p className="sr-muted">This company has no customers or no products yet, so there is nothing to order.</p>;
  }

  const problems = problemsWith(draft, choices, today());
  const lines = draft.lines.filter((l) => l.product);
  const total = estimateTotal(lines, choices.products);
  const customer = choices.customers.find((c) => c.email === draft.customerEmail);
  const priceOf = (name: string) => choices.products.find((p) => p.name === name)?.list_price ?? 0;

  const setLine = (i: number, change: Partial<Draft["lines"][number]>) =>
    setDraft({ ...draft, lines: draft.lines.map((l, j) => (j === i ? { ...l, ...change } : l)) });

  async function create() {
    if (!app) return;
    setScreen({ name: "saving" });
    try {
      const reply = await app.callServerTool({ name: "create_order", arguments: createOrderArguments(draft) });
      const order = reply.isError ? null : parseCreatedOrder(reply.structuredContent);
      if (!order) {
        setScreen({ name: "failed", message: textOf(reply) || "The order wasn't created. Check the details and try again." });
        return;
      }
      setScreen({ name: "done", order });
      // Tell the conversation, so the model knows the order now exists. Not
      // every host supports this; the order is saved either way.
      app
        .updateModelContext({
          content: [{ type: "text", text: `The user created order ${order.order_number} in the order form: ${order.customer}, Rs ${order.total}.` }],
        })
        .catch(() => {});
    } catch {
      setScreen({ name: "failed", message: "The chat app couldn't reach the server. Nothing was created. Try again in a moment." });
    }
  }

  if (screen.name === "done") {
    return (
      <div className="form" role="status">
        <p className="ok">
          Order <strong>{screen.order.order_number}</strong> created for {screen.order.customer} on {screen.order.order_date}:{" "}
          {screen.order.units} units, {formatRupees(screen.order.total)}.
        </p>
        <button type="button" onClick={() => { setDraft(emptyDraft()); setShowProblems(false); setScreen({ name: "edit" }); }}>
          Enter another order
        </button>
      </div>
    );
  }

  if (screen.name === "review" || screen.name === "saving" || screen.name === "failed") {
    const saving = screen.name === "saving";
    return (
      <div className="form">
        <h2>Review the order</h2>
        <p>
          <strong>{draft.orderNumber.trim()}</strong> · {draft.orderDate || `today (${today()})`} · {customer?.name} ({customer?.city})
        </p>
        <table>
          <thead>
            <tr>
              <th scope="col">Product</th>
              <th scope="col" className="num">Qty</th>
              <th scope="col" className="num">List price</th>
              <th scope="col" className="num">Line</th>
            </tr>
          </thead>
          <tbody>
            {lines.map((l) => (
              <tr key={l.product}>
                <th scope="row">{l.product}</th>
                <td className="num">{l.quantity}</td>
                <td className="num">{formatRupees(priceOf(l.product))}</td>
                <td className="num">{formatRupees(priceOf(l.product) * l.quantity)}</td>
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr>
              <th scope="row" colSpan={3}>Estimated total</th>
              <td className="num">{formatRupees(total)}</td>
            </tr>
          </tfoot>
        </table>
        <p className="sr-muted">The server charges each product's list price at the moment the order is saved.</p>
        {screen.name === "failed" && (
          <p className="sr-error" role="alert">
            {screen.message}
          </p>
        )}
        <div className="actions">
          <button type="button" onClick={() => setScreen({ name: "edit" })} disabled={saving}>
            Back to edit
          </button>
          <button type="button" className="primary" onClick={create} disabled={saving}>
            {saving ? "Creating…" : "Create order"}
          </button>
        </div>
      </div>
    );
  }

  return (
    <form
      className="form"
      onSubmit={(e) => {
        e.preventDefault();
        setShowProblems(true);
        if (problems.length === 0) setScreen({ name: "review" });
      }}
    >
      <h2>New order</h2>
      <div className="grid">
        <label>
          Order number
          <input value={draft.orderNumber} maxLength={30} placeholder="SO-2101" onChange={(e) => setDraft({ ...draft, orderNumber: e.target.value })} />
        </label>
        <label>
          Date
          <input type="date" value={draft.orderDate} max={today()} min="2000-01-01" onChange={(e) => setDraft({ ...draft, orderDate: e.target.value })} />
        </label>
        <label className="wide">
          Customer
          <select value={draft.customerEmail} onChange={(e) => setDraft({ ...draft, customerEmail: e.target.value })}>
            <option value="">Choose a customer…</option>
            {choices.customers.map((c) => (
              <option key={c.email} value={c.email}>
                {c.name} ({c.city})
              </option>
            ))}
          </select>
        </label>
      </div>

      <fieldset>
        <legend>Products</legend>
        {draft.lines.map((line, i) => (
          <div className="line" key={i}>
            <select aria-label={`Product ${i + 1}`} value={line.product} onChange={(e) => setLine(i, { product: e.target.value })}>
              <option value="">Choose a product…</option>
              {choices.products.map((p) => (
                <option key={p.name} value={p.name}>
                  {p.name} · {formatRupees(p.list_price)}
                </option>
              ))}
            </select>
            <input
              aria-label={`Quantity ${i + 1}`}
              type="number"
              min={1}
              max={MAX_QUANTITY}
              step={1}
              value={line.quantity}
              onChange={(e) => setLine(i, { quantity: Number(e.target.value) })}
            />
            <button
              type="button"
              aria-label={`Remove product ${i + 1}`}
              disabled={draft.lines.length === 1}
              onClick={() => setDraft({ ...draft, lines: draft.lines.filter((_, j) => j !== i) })}
            >
              ✕
            </button>
          </div>
        ))}
        <button
          type="button"
          disabled={draft.lines.length >= MAX_LINES}
          onClick={() => setDraft({ ...draft, lines: [...draft.lines, { product: "", quantity: 1 }] })}
        >
          Add product
        </button>
      </fieldset>

      <p>
        Estimated total: <strong>{formatRupees(total)}</strong>
      </p>
      {choices.truncated && <p className="sr-muted">Only the first customers and products are listed here. For others, ask in the chat.</p>}
      {showProblems && problems.length > 0 && (
        <ul className="sr-error" role="alert">
          {problems.map((p) => (
            <li key={p}>{p}</li>
          ))}
        </ul>
      )}
      <div className="actions">
        <button type="submit" className="primary">
          Review order
        </button>
      </div>
    </form>
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <OrderForm />
  </StrictMode>,
);
