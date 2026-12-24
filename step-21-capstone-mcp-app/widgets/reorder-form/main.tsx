// Reorder form, shown with an open_reorder_form result.
//
//   Edit    pick a supplier; the quantities the server suggests are filled in.
//   Review  every line and the total. Nothing is saved before "Send".
//   Sent    the server's own answer: the order's number and its total.
//
// "Send" calls create_purchase_order through the host, as the signed-in user.
// The form sends codes and quantities only: the server reads the prices from
// the supplier's price list, and a manager still has to approve.
import type { App } from "@modelcontextprotocol/ext-apps/react";
import { useState } from "react";
import { z } from "zod";
import { type PoDetail, PoDetailSchema, ReorderChoicesSchema } from "../../src/purchase-orders.ts";
import { callTool, show, tellChat } from "../shared/Screen.tsx";
import { Actions, Field, Form, Problems } from "../shared/components/Form.tsx";
import { Table } from "../shared/components/Table.tsx";
import { count, money, orderTotal } from "../shared/format.ts";
import { MAX_LINES, MAX_QUANTITY, chosenLines, newRequestKey, problemsWith, suggestedQuantities } from "../shared/reorder.ts";
import "./reorder-form.css";

const Data = ReorderChoicesSchema.extend({ currency: z.string() });
const Created = z.object({ order: PoDetailSchema });
type Step = "edit" | "review" | "sending";

function ReorderForm({ app, data }: { app: App; data: z.infer<typeof Data> }) {
  const { suppliers, currency } = data;
  const [name, setName] = useState(suppliers[0]?.name ?? "");
  const [quantities, setQuantities] = useState(() => suggestedQuantities(suppliers));
  const [note, setNote] = useState("");
  const [step, setStep] = useState<Step>("edit");
  const [problems, setProblems] = useState<string[]>([]);
  const [sent, setSent] = useState<PoDetail | null>(null);
  // One key per order: pressing Send again after a lost answer finds the same
  // order instead of making a second one.
  const [requestKey, setRequestKey] = useState(() => newRequestKey());

  const supplier = suppliers.find((s) => s.name === name);
  if (!supplier) return <p className="sr-muted">No supplier has a price list yet, so there is nothing to order from.</p>;
  const lines = chosenLines(supplier, quantities);
  const total = orderTotal(lines);

  async function send() {
    setStep("sending");
    const reply = await callTool(
      app,
      "create_purchase_order",
      { supplier: name, items: lines.map((l) => ({ sku: l.sku, quantity: l.quantity })), ...(note.trim() ? { note: note.trim() } : {}), request_key: requestKey },
      Created,
    );
    if ("problem" in reply) {
      setProblems([reply.problem]);
      return setStep("review");
    }
    setSent(reply.data.order);
    tellChat(app, `In the reorder form the user created purchase order ${reply.data.order.orderNumber}, ${money(reply.data.order.total, currency)}. It is waiting for a manager's approval.`);
  }

  if (sent) {
    return (
      <div className="form" role="status">
        <h2>{sent.orderNumber} was sent for approval</h2>
        <p>{sent.supplier} · {sent.lines} product(s) · {money(sent.total, currency)}. A manager must approve it before it is placed.</p>
        <button type="button" onClick={() => { setQuantities((q) => ({ ...q, [name]: {} })); setNote(""); setProblems([]); setRequestKey(newRequestKey()); setSent(null); setStep("edit"); }}>
          Make another order
        </button>
      </div>
    );
  }

  if (step !== "edit") {
    return (
      <Form title={`Check the order for ${name}`}>
        <Table
          title={`Usually delivered in ${supplier.leadTimeDays} day(s)`}
          columns={[{ label: "Product" }, { label: "Quantity", numeric: true }, { label: "Unit price", numeric: true }, { label: "Amount", numeric: true }]}
          rows={lines.map((l) => [l.name, `${count(l.quantity)} ${l.unit}`, money(l.unitCost, currency), money(orderTotal([l]), currency)])}
          footer={{ label: "Total", value: money(total, currency) }}
        />
        {note.trim() && <p className="sr-muted">Note: {note.trim()}</p>}
        <Problems list={problems} />
        <Actions>
          <button type="button" disabled={step === "sending"} onClick={() => { setProblems([]); setStep("edit"); }}>Back</button>
          <button type="button" className="primary" disabled={step === "sending"} onClick={send}>{step === "sending" ? "Sending…" : "Send for approval"}</button>
        </Actions>
      </Form>
    );
  }

  return (
    <Form
      title="Reorder"
      onSubmit={() => {
        const found = problemsWith(lines);
        setProblems(found);
        if (found.length === 0) setStep("review");
      }}
    >
      <Field label="Supplier">
        <select value={name} onChange={(e) => { setName(e.target.value); setProblems([]); }}>
          {suppliers.map((s) => {
            const n = s.items.filter((i) => i.suggested > 0).length;
            return <option key={s.name} value={s.name}>{s.name}{n ? ` (${n} to reorder)` : ""}</option>;
          })}
        </select>
      </Field>
      <div className="lines">
        <Table
          title={`Quantity 0 leaves a product out. Up to ${MAX_LINES} products per order.`}
          columns={[{ label: "Product" }, { label: "Order" }, { label: "In stock", numeric: true }, { label: "On the way", numeric: true }, { label: "Unit price", numeric: true }]}
          rows={supplier.items.map((i) => [
            i.name,
            <input
              type="number"
              inputMode="numeric"
              min={0}
              max={MAX_QUANTITY}
              aria-label={`How many ${i.name} to order`}
              value={quantities[name]?.[i.sku] ?? ""}
              placeholder="0"
              onChange={(e) => setQuantities({ ...quantities, [name]: { ...quantities[name], [i.sku]: e.target.value } })}
            />,
            `${count(i.onHand)} ${i.unit}`,
            i.onOrder ? count(i.onOrder) : "–",
            money(i.unitCost, currency),
          ])}
        />
      </div>
      {data.truncated && <p className="sr-muted">Only the first products are listed. Ask in the chat for one supplier to see all of theirs.</p>}
      <Field label="Note for the manager (optional)">
        <input value={note} maxLength={500} onChange={(e) => setNote(e.target.value)} />
      </Field>
      <Problems list={problems} />
      <p><strong>{money(total, currency)}</strong> <span className="sr-muted">· {lines.length} product(s)</span></p>
      <Actions><button type="submit" className="primary">Check the order</button></Actions>
    </Form>
  );
}

show("Reorder form", Data, ReorderForm);
