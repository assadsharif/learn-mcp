// Purchase order card, shown with a get_purchase_order result.
//
// "Everything arrived" records the delivery through the host, after a second
// press. "Approve" doesn't approve anything: it asks in the chat, and the
// approval itself happens on our own page, where the person is signed in. The
// server decides both; a hidden or shown button is not a permission.
import type { App } from "@modelcontextprotocol/ext-apps/react";
import { useState } from "react";
import { z } from "zod";
import { PoDetailSchema } from "../../src/purchase-orders.ts";
import { callTool, show, tellChat } from "../shared/Screen.tsx";
import { Badge } from "../shared/components/Badge.tsx";
import { Actions } from "../shared/components/Form.tsx";
import { Table } from "../shared/components/Table.tsx";
import { EVENT_LABEL, ORDER_LABEL, count, money } from "../shared/format.ts";
import "./order-card.css";

const Data = z.object({ order: PoDetailSchema, currency: z.string(), youMay: z.array(z.string()).default([]) });

function OrderCard({ app, data }: { app: App; data: z.infer<typeof Data> }) {
  const [{ order, currency, youMay }, setCard] = useState(data);
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ text: string; bad?: boolean } | null>(null);

  async function receive() {
    setBusy(true);
    const reply = await callTool(app, "receive_delivery", { order_number: order.orderNumber }, Data);
    setBusy(false);
    setAsking(false);
    if ("problem" in reply) return setMessage({ text: reply.problem, bad: true });
    setCard(reply.data);
    setMessage({ text: "Received. The products are in stock." });
    tellChat(app, `On the order card the user recorded that ${order.orderNumber} was delivered in full.`);
  }

  async function approve() {
    setBusy(true);
    try {
      const sent = await app.sendMessage({ role: "user", content: [{ type: "text", text: `I want to approve purchase order ${order.orderNumber}.` }] });
      setMessage(sent.isError ? { text: `Type in the chat: approve ${order.orderNumber}`, bad: true } : { text: "Continue in the chat: you will get a page to approve it on." });
    } catch {
      setMessage({ text: `Type in the chat: approve ${order.orderNumber}`, bad: true });
    }
    setBusy(false);
  }

  return (
    <article className="order">
      <header>
        <h1>{order.orderNumber}</h1>
        <Badge {...ORDER_LABEL[order.status]} />
      </header>
      <p>
        {order.supplier} · <span className="sr-muted">{order.supplierEmail}{order.paymentTerms && ` · ${order.paymentTerms}`}</span>
      </p>
      {order.dueOn && order.status === "ordered" && <p className={order.overdue ? "sr-error" : "sr-muted"}>{order.overdue ? "Overdue, was expected" : "Expected"} {order.dueOn}</p>}
      <Table
        title="Products"
        columns={[{ label: "Product" }, { label: "Quantity", numeric: true }, { label: "Unit price", numeric: true }, { label: "Amount", numeric: true }]}
        rows={order.items.map((i) => [i.name, `${count(i.quantity)} ${i.unit}`, money(i.unitCost, currency), money(i.lineTotal, currency)])}
        footer={{ label: "Total", value: money(order.total, currency) }}
      />
      {order.note && <p>Note: {order.note}</p>}
      <ol className="history">
        {order.history.map((h, i) => (
          <li key={i}>
            <strong>{EVENT_LABEL[h.event] ?? h.event}</strong> <span className="sr-muted">{h.at.slice(0, 10)}{h.byApp && " · by the app"}</span>
            {h.reason && <div className="sr-muted">{h.reason}</div>}
          </li>
        ))}
      </ol>
      {message && <p className={message.bad ? "sr-error" : "ok"} role="status">{message.text}</p>}
      {youMay.length > 0 && (
        <Actions>
          {youMay.includes("approve") && <button type="button" className="primary" disabled={busy} onClick={approve}>Approve…</button>}
          {youMay.includes("receive") && !asking && <button type="button" className="primary" onClick={() => setAsking(true)}>Everything arrived</button>}
          {youMay.includes("receive") && asking && (
            <>
              <button type="button" disabled={busy} onClick={() => setAsking(false)}>Not yet</button>
              <button type="button" className="primary" disabled={busy} onClick={receive}>{busy ? "Saving…" : "Yes, add it all to stock"}</button>
            </>
          )}
        </Actions>
      )}
    </article>
  );
}

show("Purchase order card", Data, OrderCard);
