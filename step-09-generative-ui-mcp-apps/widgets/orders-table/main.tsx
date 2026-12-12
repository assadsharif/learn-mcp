// OrdersTable widget: a STUB for instruction 3, only to prove the build
// pipeline end to end (React -> one self-contained HTML -> ui:// resource).
// Instruction 4 replaces it with the real table for list_orders.

import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "../shared/theme.css";
import { plural } from "../shared/format.ts";
import { useStockroomApp } from "../shared/useStockroomApp.ts";

function OrdersTableStub() {
  const { connected, error, result } = useStockroomApp("Stockroom OrdersTable");

  if (error) return <p className="sr-error">Couldn't connect to the chat app: {error.message}</p>;
  if (!connected) return <p className="sr-muted">Connecting…</p>;
  if (!result) return <p className="sr-muted">Waiting for orders…</p>;

  // structuredContent is whatever list_orders returned; the real widget will
  // check its shape. React renders every value as text, never as HTML.
  const orders = (result.structuredContent as { orders?: unknown[] } | undefined)?.orders ?? [];
  return <p>Connected. {plural(orders.length, "order")} received (the table comes in instruction 4).</p>;
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <OrdersTableStub />
  </StrictMode>,
);
