// Inventory dashboard, shown with a show_inventory_dashboard result. The model
// chose the panels and their order from the user's question; this page draws
// whichever arrive. Every number was worked out by the server.
import type { App } from "@modelcontextprotocol/ext-apps/react";
import { z } from "zod";
import { type PanelData, PanelSchema } from "../../src/dashboard.ts";
import { show } from "../shared/Screen.tsx";
import { Badge } from "../shared/components/Badge.tsx";
import { BarChart } from "../shared/components/BarChart.tsx";
import { KpiRow } from "../shared/components/KpiCard.tsx";
import { Table } from "../shared/components/Table.tsx";
import { ORDER_LABEL, STOCK_LABEL, count, money } from "../shared/format.ts";
import "./dashboard.css";

const Data = z.object({ panels: z.array(PanelSchema), currency: z.string() });
const firstOf = (shown: number, total: number) => (total > shown ? ` · first ${shown} of ${count(total)}` : "");

function Panel({ p, currency }: { p: PanelData; currency: string }) {
  switch (p.panel) {
    case "key_figures": {
      const f = p.figures;
      return (
        <KpiRow
          cards={[
            { title: "Stock value", value: money(f.stockValue, currency), note: f.unpriced ? `${f.unpriced} product(s) without a price left out` : "at the lowest supplier prices" },
            { title: "Low or out", value: count(f.low + f.out), note: f.out ? `${f.out} out of stock` : `of ${count(f.products)} products`, alert: f.out > 0 },
            { title: "Waiting for approval", value: count(f.waitingApproval), note: "purchase orders" },
            { title: "On the way", value: money(f.onTheWayValue, currency), note: f.overdue ? `${f.overdue} of ${f.onTheWay} overdue` : `${f.onTheWay} order(s)`, alert: f.overdue > 0 },
          ]}
        />
      );
    }
    case "low_stock":
      return p.total === 0 ? <p className="sr-muted">Nothing is low.</p> : (
        <Table
          title={`Reorder first${firstOf(p.products.length, p.total)}`}
          columns={[{ label: "Product" }, { label: "Status" }, { label: "In stock", numeric: true }, { label: "Reorder at", numeric: true }, { label: "On the way", numeric: true }]}
          rows={p.products.map((x) => [x.name, <Badge {...STOCK_LABEL[x.status]} />, `${count(x.onHand)} ${x.unit}`, count(x.reorderPoint), x.onOrder ? count(x.onOrder) : "–"])}
        />
      );
    case "open_orders":
      return p.total === 0 ? <p className="sr-muted">No open orders.</p> : (
        <Table
          title={`Open orders${firstOf(p.orders.length, p.total)}`}
          columns={[{ label: "Order" }, { label: "Supplier" }, { label: "Status" }, { label: "Due" }, { label: "Total", numeric: true }]}
          rows={p.orders.map((o) => [o.orderNumber, o.supplier, <Badge {...(o.overdue ? { text: "Overdue", tone: "bad" as const } : ORDER_LABEL[o.status])} />, o.dueOn ?? "–", money(o.total, currency)])}
        />
      );
    case "stock_movement":
      return (
        <BarChart
          title="Units in and out"
          note="per week, by the Monday it starts"
          layout="over_time"
          labels={p.weeks.map((w) => new Date(`${w.weekOf}T00:00:00Z`).toLocaleDateString("en", { day: "numeric", month: "short", timeZone: "UTC" }))}
          series={[{ name: "In", values: p.weeks.map((w) => w.in) }, { name: "Out", values: p.weeks.map((w) => w.out) }]}
          empty="Nothing moved in the last 8 weeks."
        />
      );
    case "top_sellers":
      return (
        <BarChart
          title="Most sold"
          note="units, last 30 days"
          layout="ranked"
          labels={p.products.map((x) => x.name)}
          series={[{ name: "Sold", values: p.products.map((x) => x.sold) }]}
          empty="No sales recorded in the last 30 days."
        />
      );
  }
}

const Dashboard = ({ data }: { app: App; data: z.infer<typeof Data> }) => (
  <main className="dashboard">
    {data.panels.map((p) => <section key={p.panel}><Panel p={p} currency={data.currency} /></section>)}
  </main>
);

show("Inventory dashboard", Data, Dashboard);
