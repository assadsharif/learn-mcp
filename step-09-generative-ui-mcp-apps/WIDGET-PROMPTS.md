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
