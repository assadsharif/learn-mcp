// Stock table, shown with a show_stock result: the products, most urgent
// first. Previous and Next call show_stock again through the host, with the
// model's own filters, so the pages match what the user asked for.
import type { App } from "@modelcontextprotocol/ext-apps/react";
import { useState } from "react";
import { z } from "zod";
import { ProductStockSchema } from "../../src/inventory.ts";
import { callTool, show } from "../shared/Screen.tsx";
import { Badge } from "../shared/components/Badge.tsx";
import { Actions } from "../shared/components/Form.tsx";
import { Table } from "../shared/components/Table.tsx";
import { STOCK_LABEL, count } from "../shared/format.ts";

const Page = z.object({ products: z.array(ProductStockSchema), total: z.number(), nextOffset: z.number().optional() });
type Page = z.infer<typeof Page>;

function StockTable({ app, data, input }: { app: App; data: Page; input: Record<string, unknown> }) {
  const first = typeof input.offset === "number" ? input.offset : 0;
  const [page, setPage] = useState({ ...data, offset: first });
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState("");
  const size = typeof input.limit === "number" ? input.limit : 25;

  async function go(offset: number) {
    setBusy(true);
    const reply = await callTool(app, "show_stock", { ...input, offset }, Page);
    setBusy(false);
    if ("problem" in reply) return setProblem(reply.problem);
    setProblem("");
    setPage({ ...reply.data, offset });
  }

  if (page.total === 0) return <p className="sr-muted">No products match.</p>;
  return (
    <>
      <Table
        title={`Stock · ${count(page.offset + 1)} to ${count(page.offset + page.products.length)} of ${count(page.total)}, most urgent first`}
        columns={[{ label: "Product" }, { label: "Code" }, { label: "Status" }, { label: "In stock", numeric: true }, { label: "Reorder at", numeric: true }, { label: "On the way", numeric: true }]}
        rows={page.products.map((p) => [p.name, p.sku, <Badge {...STOCK_LABEL[p.status]} />, `${count(p.onHand)} ${p.unit}`, count(p.reorderPoint), p.onOrder ? count(p.onOrder) : "–"])}
      />
      {problem && <p className="sr-error" role="alert">{problem}</p>}
      {(page.offset > 0 || page.nextOffset !== undefined) && (
        <Actions>
          <button type="button" disabled={busy || page.offset === 0} onClick={() => go(Math.max(0, page.offset - size))}>Previous</button>
          <button type="button" disabled={busy || page.nextOffset === undefined} onClick={() => go(page.nextOffset!)}>Next</button>
        </Actions>
      )}
    </>
  );
}

show("Stock table", Page, StockTable);
