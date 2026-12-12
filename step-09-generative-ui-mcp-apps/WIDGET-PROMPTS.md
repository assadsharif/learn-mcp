# Step 09: prompts that should pick each widget

Type these by hand in Claude (web and Desktop) and ChatGPT after deploying,
in a new chat with the step 09 connector on. Each should produce the screen
in the right-hand column. The last two check that the model does NOT open a
widget when none fits. Record what each client actually did in `NOTES.md`.

| # | Prompt | Expected tool | Expected screen |
| --- | --- | --- | --- |
| 1 | Show me the last 10 orders. | `list_orders` | Orders table |
| 2 | Which orders did Ayesha Traders place? | `list_orders` (customer filter) | Orders table |
| 3 | Show me sales by month for 2025. | `get_sales_summary` (by month) | Chart, vertical bars over time |
| 4 | Who are my top 5 customers by revenue? | `get_sales_summary` (by customer) | Chart, ranked horizontal bars |
| 5 | Which products sold the most? Make it a chart. | `get_sales_summary` (by product) | Chart, ranked horizontal bars |
| 6 | I want to enter a new order. | `open_order_form` | Order form |
| 7 | Create order SO-3001 for buy@ayeshatraders.example: 2 Cooking Oil 1L. | `create_order` (every detail given) | No widget; a text answer (the client may ask to confirm first) |
| 8 | What's our company's discount policy? | `search_sales_policy` | No widget; a cited text answer |

Notes:

- Prompt 7 writes a real order in your step 09 database. Use a new order
  number each time, or the server refuses the repeat.
- A client that doesn't show MCP Apps widgets should still answer prompts
  1 to 6 in text, from the same tools.

## Client test checklist (instruction 7)

Live server: `https://learn-mcp-step-09.asadsharif.workers.dev/mcp`
Company A = claude.ai user (shared tier). Company B = ChatGPT user (dedicated tier).
Both have the same demo sales (125 orders, 7 customers, 10 products), so a
leak shows only through orders you create yourself (section 5).

Run each section in **Claude web**, **Claude Desktop** and **ChatGPT**, and
tick it per client. Write what you saw in `NOTES.md`, including anything that
failed and whether Claude or you did the work.

### 0. Right server, every time

- [ ] New chat. Only the **step 09** connector is on (turn the step 07 and
      step 08 Stockroom connectors off for this chat, or disconnect them in
      ChatGPT).
- [ ] Ask "List my companies". Claude must answer "Asad Sharif's company";
      ChatGPT "Newzo ment's company". Any other name (such as Bravo
      Distributors, joined December 11) means the step 08 server answered:
      stop and switch connectors.

### 1. Rendering

- [ ] Prompts 1 to 6 above each show their widget inside the chat (table,
      chart or form), not only text.
- [ ] Prompts 7 and 8 show no widget.
- [ ] The table, chart and form fit the chat width; on a narrow window the
      table scrolls sideways.

### 2. Theming

- [ ] Switch the client to dark mode (Claude: Settings → Appearance;
      ChatGPT: Settings → General → Theme). Re-open a widget: text and bars
      stay readable, with no white box on a dark page.
- [ ] Switch back to light mode and check again.

### 3. Tool callbacks (the widget calls the server through the host)

- [ ] Orders table: press **Next page**, then **Previous**. Page 2 shows
      different, older orders; Previous shows page 1 again.
- [ ] Order form: pick a customer and two products, enter a new order
      number (e.g. `SO-W-A1` in Claude, `SO-W-B1` in ChatGPT), press
      **Review order**, then **Create order**. The Done screen shows the
      server's order number and total.
- [ ] Then ask "Show me the 5 newest orders": the new order is at the top
      (list_orders sorts newest first; it has no order-number filter).

### 4. Error states

- [ ] "Show me orders from 2026-05-01 to 2026-01-01": the table (or the
      text) shows the server's message about the date range, not a blank widget.
- [ ] "Show me sales by month for 1999": the chart says there are no sales.
- [ ] Order form with an order number that already exists (the one from
      section 3): Review → Create shows the server's refusal and **Back to
      edit**; nothing is created twice.
- [ ] Order form with nothing filled in: **Review order** lists what is
      missing and doesn't go on.

### 5. Tenant isolation

- [ ] In ChatGPT (B), ask "Show me the 5 newest orders": SO-W-A1 is not there.
- [ ] In Claude (A), ask "Show me the 5 newest orders": SO-W-B1 is not there.

### 6. Differences between clients

Note anything that behaves differently, for example: a widget that shows in
one client and only text in another, a different height or theme, whether
the model mentions the order you created in the form (the form tells the
host through updateModelContext, which not every host supports), or a
confirmation the client asks for before create_order.

### 7. Evidence

- [ ] `claude.png`: a widget (table, chart or form) in Claude, with the
      "List my companies" answer or the connector name visible.
- [ ] `chatgpt.png`: the same in ChatGPT.
- [ ] `NOTES.md`: the live `/mcp` URL at the top, these results, and your
      reflection lines.
