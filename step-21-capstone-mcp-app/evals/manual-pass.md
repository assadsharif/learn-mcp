# Manual pass: the 25 prompts by hand

The same 25 prompts as `evals/cases.json`, typed by Asad into each client against **staging**. It is the only place the screens are checked, because the Claude API's MCP connector returns none.

## Before you start

1. Connect the staging server in **claude.ai**, **Claude Desktop** and **ChatGPT**.
2. Use two test accounts in one sample company with the `karachi` stock: a **manager** and a **staff** member. Never a real customer's data.
3. Start a **new chat for every prompt**. In step 18, one shared chat made three rows answer from memory without calling a tool.
4. Type only the prompt, without the role. For `count-csv`, paste it from `cases.json`, with its line breaks (shown here as ⏎).
5. When an app asks to approve an action, **decline**, except where you want the change. Running the whole list for real changes the stock, so seed again before the next client.

## How to fill a row

- **Result:** `pass` if the first tool called is the expected one with sensible arguments, `fail` otherwise. A rerun after a description change goes in the notes; the first result stays.
- **Tool:** the tool the client showed. **Screen:** `yes`, `no`, or `-` when none is expected.

Date and versions: (fill in)

| # | Case | Role | Prompt | Expected tool | Expected screen | claude.ai: result | claude.ai: tool | claude.ai: screen | Desktop: result | Desktop: tool | Desktop: screen | ChatGPT: result | ChatGPT: tool | ChatGPT: screen |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | how-much-oil | staff | How much cooking oil do we have left? | show_stock | stock-table | | | | | | | | | |
| 2 | whats-out | staff | What have we completely run out of? | show_stock | stock-table | | | | | | | | | |
| 3 | everything-low | staff | Show me everything that's running low. | show_stock | stock-table | | | | | | | | | |
| 4 | why-oil-down | staff | Why did the stock of OIL-1L go down so much this week? | get_product | - | | | | | | | | | |
| 5 | who-sells-sugar | manager | Who sells us SUGAR-1KG, and what does each one charge? | get_product | - | | | | | | | | | |
| 6 | record-sale | staff | We just sold 12 of TEA-250G. Please record it. | record_stock_change | - | | | | | | | | | |
| 7 | damaged-soap | staff | Three SOAP-BAR got soaked in the rain and can't be sold. Take them off. | record_stock_change | - | | | | | | | | | |
| 8 | shelf-count | staff | I counted RICE-5KG: there are 88 on the shelf. | record_stock_change | - | | | | | | | | | |
| 9 | what-to-order | staff | What should we order this week, and from whom? | open_reorder_form | reorder-form | | | | | | | | | |
| 10 | fill-form-supplier | manager | Open an order form for Clifton Wholesale so I can fill in the quantities. | open_reorder_form | reorder-form | | | | | | | | | |
| 11 | order-exact | staff | Order 240 of OIL-1L from Karachi Mills. | create_purchase_order | - | | | | | | | | | |
| 12 | waiting-for-me | manager | Which orders are waiting for my approval? | list_purchase_orders | - | | | | | | | | | |
| 13 | late-deliveries | staff | Are any deliveries late? | list_purchase_orders | - | | | | | | | | | |
| 14 | look-at-order | manager | Let me see PO-0003 before I decide. | get_purchase_order | order-card | | | | | | | | | |
| 15 | approve-order | manager | I've checked PO-0003. Approve it. | approve_purchase_order | - | | | | | | | | | |
| 16 | reject-order | manager | Turn down PO-0003, we already have enough flour. | reject_purchase_order | - | | | | | | | | | |
| 17 | truck-arrived | staff | The truck for PO-0002 is here and everything came. | receive_delivery | - | | | | | | | | | |
| 18 | short-delivery | staff | PO-0002 arrived, but only 100 of the TEA-250G came. | receive_delivery | - | | | | | | | | | |
| 19 | morning-briefing | manager | Give me a morning briefing on the stockroom. | show_inventory_dashboard | dashboard | | | | | | | | | |
| 20 | stock-worth | manager | What is all our stock worth right now? | show_inventory_dashboard | dashboard | | | | | | | | | |
| 21 | best-sellers | manager | What sells best at the moment? | show_inventory_dashboard | dashboard | | | | | | | | | |
| 22 | new-price | manager | Karachi Mills now charges 540 for OIL-1L. Update it. | set_supplier_price | - | | | | | | | | | |
| 23 | count-csv | staff | Here is today's count, please import it: ⏎ sku,counted ⏎ OIL-1L,38 ⏎ SUGAR-1KG,371 | start_csv_import | - | | | | | | | | | |
| 24 | import-result | staff | Did my last file import finish? Did any lines fail? | get_import_status | - | | | | | | | | | |
| 25 | reorder-rule | manager | From now on, warn us about TEA-250G when it drops to 60. | update_product | - | | | | | | | | | |

## Notes

(Anything odd, and every rerun.)
