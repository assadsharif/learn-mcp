# The oracle: right answers worked out without the server's code

**Who did this: Claude, not Asad.** Asad approved the five questions and asked Claude to run the queries. Claude also wrote the server, so this is weaker proof than an oracle worked out by another hand. What it does show: the answers come from plain SQL on the Neon tables, written for this check, and not from the server's own code.

Rule for a match: money exact to the paisa, counts exact, names and order numbers exact.

Date of the run: 2026-12-24. Asked as Asad's company, role manager.

| # | Client's test (CLIENT.md) | Where | Question | Answer from SQL | Server's answer | Seen on a screen | Match |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | 1 | staging | How many SUGAR-1KG are there? | 460 | 460 (`show_stock`) | `browser/stock-table.png`: 460 bag | yes |
| 2 | 2 | production | What is at or below its reorder point, and which is furthest below? (ranking) | TEA-250G 2 (38 below), OIL-1L 38 (22 below), FLOUR-10KG 13 (12 below) | the same three, in the same order (`show_inventory_dashboard`) | `claude-3.png`: 2, 38, 13 | yes |
| 3 | 3 | staging | What do all orders to Karachi Mills add up to, whatever their status? (money total) | PKR 310,600.00 | 17,400 + 124,800 + 14,500 + 110,400 + 43,500 = PKR 310,600 (`list_purchase_orders`) | no screen shows this total | yes |
| 4a | 4 | production | Which orders are late today? (date edge) | PO-0002, due 2026-12-19 | PO-0002, overdue (`show_inventory_dashboard`) | `claude-3.png`: Overdue, 2026-12-19 | yes |
| 4b | 4 | staging | The same, where the open order is due in three days | none | none (`list_purchase_orders`, overdue) | `browser/dashboard.png`: due 2026-12-27, not late | yes |
| 5 | 2 | staging | What have we completely run out of? (empty result) | nothing | an empty list (`show_stock`, out) | `browser/dashboard.png`: 0 low or out | yes |

**Not covered here:** another company's data. Each database holds only one company, so the question would prove little. The cross-tenant tests cover it, with two companies and every tool.

## The queries

```sql
-- 1, 2 and 5: every product's stock and how far it is from its reorder point
SELECT p.sku, p.reorder_point, sum(m.quantity) AS stock, sum(m.quantity) - p.reorder_point AS gap
FROM products p JOIN stock_movements m USING (org_id, product_id)
GROUP BY p.sku, p.reorder_point ORDER BY gap;

-- 3
SELECT sum(l.quantity * l.unit_cost)
FROM purchase_orders o
JOIN suppliers s USING (org_id, supplier_id)
JOIN purchase_order_lines l USING (org_id, po_id)
WHERE s.name = 'Karachi Mills';

-- 4
SELECT po_number, due_on FROM purchase_orders WHERE status = 'ordered' AND due_on < DATE '2026-12-24';
```
