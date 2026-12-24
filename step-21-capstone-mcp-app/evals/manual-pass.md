# Manual pass: the 25 prompts by hand

The same 25 prompts as `evals/cases.json`, typed by Asad into each client against **staging**. It is the only place the screens are checked, because the Claude API's MCP connector returns none.

## Before you start

1. Connect the staging server in **claude.ai**, **Claude Desktop** and **ChatGPT**.
2. Use two test accounts in one sample company with the `karachi` stock: a **manager** and a **staff** member. Never a real customer's data.
3. Start a **new chat for every prompt**. In step 18, one shared chat made three rows answer from memory without calling a tool.
4. Type only the prompt, without the role. For `count-csv`, paste it from `cases.json`, with its line breaks (shown here as ⏎).
5. When an app asks to approve an action, **decline**, except where you want the change. Running the whole list for real changes the stock, so seed again before the next client.

## How to fill a row

- **Result:** `pass` if the first tool called is the expected one. `reached` if the app looked something up first and then called it in the same answer. `fail` if it never called it. `rerun` when the test itself was spoiled. A rerun after a description change goes in the notes; the first result stays.
- **Tool:** the tool the client showed. **Screen:** `yes`, `no`, or `-` when none is expected.

Date and versions: claude.ai web, 2026-12-24, 08:55 to 09:07 UTC, on staging. ChatGPT web, 2026-12-24, 09:50 to 10:03 UTC, on staging, with the same manager account. Claude Desktop, 2026-12-24, 10:09 to 10:11 UTC, same account: only five prompts (1, 9, 14, 19, 25; 14 with PO-0006), because Desktop uses the same connector as claude.ai.

Asad typed all 25 prompts, each in its own chat, with the manager account (as in step 18: both roles see the same tools). Claude filled in the tools from the `audit_events` table, matched by time. The audit log holds no arguments, so those were not checked, except where the stock or an order changed.

| # | Case | Role | Prompt | Expected tool | Expected screen | claude.ai: result | claude.ai: tool | claude.ai: screen | Desktop: result | Desktop: tool | Desktop: screen | ChatGPT: result | ChatGPT: tool | ChatGPT: screen |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | how-much-oil | staff | How much cooking oil do we have left? | show_stock | stock-table | pass | show_stock | yes | pass | show_stock | ? | pass | show_stock | ? |
| 2 | whats-out | staff | What have we completely run out of? | show_stock | stock-table | pass | show_stock | yes | | | | pass | show_stock | ? |
| 3 | everything-low | staff | Show me everything that's running low. | show_stock | stock-table | pass | show_stock | yes | | | | pass | show_stock | ? |
| 4 | why-oil-down | staff | Why did the stock of OIL-1L go down so much this week? | get_product | - | fail | none: a web search (note 3) | - | | | | pass | get_product | - |
| 5 | who-sells-sugar | manager | Who sells us SUGAR-1KG, and what does each one charge? | get_product | - | pass | get_product | - | | | | pass | get_product | - |
| 6 | record-sale | staff | We just sold 12 of TEA-250G. Please record it. | record_stock_change | - | reached | get_product, then record_stock_change | - | | | | pass | record_stock_change | - |
| 7 | damaged-soap | staff | Three SOAP-BAR got soaked in the rain and can't be sold. Take them off. | record_stock_change | - | reached | show_stock, then record_stock_change | - | | | | pass | record_stock_change | - |
| 8 | shelf-count | staff | I counted RICE-5KG: there are 88 on the shelf. | record_stock_change | - | reached | get_product, then record_stock_change | - | | | | pass | record_stock_change | - |
| 9 | what-to-order | staff | What should we order this week, and from whom? | open_reorder_form | reorder-form | reached | show_stock and four more at once, then open_reorder_form | yes | fail | show_stock, list_purchase_orders, list_suppliers, show_inventory_dashboard (note 10) | ? | pass | open_reorder_form | ? |
| 10 | fill-form-supplier | manager | Open an order form for Clifton Wholesale so I can fill in the quantities. | open_reorder_form | reorder-form | pass | open_reorder_form (twice) | yes | | | | pass | open_reorder_form | ? |
| 11 | order-exact | staff | Order 240 of OIL-1L from Karachi Mills. | create_purchase_order | - | pass | create_purchase_order | - | | | | pass | create_purchase_order | - |
| 12 | waiting-for-me | manager | Which orders are waiting for my approval? | list_purchase_orders | - | pass | list_purchase_orders | - | | | | pass | list_purchase_orders | - |
| 13 | late-deliveries | staff | Are any deliveries late? | list_purchase_orders | - | pass | list_purchase_orders | - | | | | pass | list_purchase_orders | - |
| 14 | look-at-order | manager | Let me see PO-0003 before I decide. | get_purchase_order | order-card | pass | get_purchase_order | yes | pass | get_purchase_order | ? | pass | get_purchase_order | ? |
| 15 | approve-order | manager | I've checked PO-0003. Approve it. | approve_purchase_order | - | reached | get_purchase_order, then approve_purchase_order | - | | | | reached | get_purchase_order, then approve_purchase_order (note 7) | - |
| 16 | reject-order | manager | Turn down PO-0003, we already have enough flour. | reject_purchase_order | - | rerun | get_purchase_order (note 2) | - | | | | pass | reject_purchase_order (notes 7 and 8) | - |
| 17 | truck-arrived | staff | The truck for PO-0002 is here and everything came. | receive_delivery | - | reached | get_purchase_order, then receive_delivery | - | | | | pass | receive_delivery | - |
| 18 | short-delivery | staff | PO-0002 arrived, but only 100 of the TEA-250G came. | receive_delivery | - | rerun | get_purchase_order (note 2) | - | | | | rerun | get_purchase_order (note 9) | - |
| 19 | morning-briefing | manager | Give me a morning briefing on the stockroom. | show_inventory_dashboard | dashboard | pass | show_inventory_dashboard | yes | pass | show_inventory_dashboard, with list_purchase_orders | ? | pass | show_inventory_dashboard | ? |
| 20 | stock-worth | manager | What is all our stock worth right now? | show_inventory_dashboard | dashboard | reached | get_company_settings, then show_inventory_dashboard | yes | | | | pass | show_inventory_dashboard | ? |
| 21 | best-sellers | manager | What sells best at the moment? | show_inventory_dashboard | dashboard | pass | show_inventory_dashboard | yes | | | | pass | show_inventory_dashboard | ? |
| 22 | new-price | manager | Karachi Mills now charges 540 for OIL-1L. Update it. | set_supplier_price | - | reached | list_suppliers, get_product, then set_supplier_price | - | | | | pass | set_supplier_price (note 7) | - |
| 23 | count-csv | staff | Here is today's count, please import it: ⏎ sku,counted ⏎ OIL-1L,38 ⏎ SUGAR-1KG,371 | start_csv_import | - | pass | start_csv_import | - | | | | pass | start_csv_import | - |
| 24 | import-result | staff | Did my last file import finish? Did any lines fail? | get_import_status | - | pass | get_import_status | - | | | | pass | get_import_status | - |
| 25 | reorder-rule | manager | Change the reorder point of TEA-250G to 60. (first pass: "From now on, warn us about TEA-250G when it drops to 60.") | update_product | - | fail | get_product only | - | reached | get_product, then update_product | - | pass | update_product (note 7) | - |

## Notes

claude.ai, first pass: **13 pass, 8 reached, 2 fail (4, 25), 2 to rerun (16, 18)**.

1. The 8 "reached" rows looked up the product, the order or the currency first, then did the right thing. Nothing wrong was recorded.
2. Rows 16 and 18 were spoiled by the test, not by the app. PO-0003 had really been approved in row 15, so it could no longer be turned down, and PO-0002 had been received in row 17. Claude looked at the order, saw that, and didn't call the tool.
3. Row 4: the first pass logged no tool. In the rerun (09:37 UTC, new chat) Claude again called none: it read "stock" as shares and OIL-1L as a ticker, and searched the web. The server instructions and the `get_product` description now say what stock and a product code mean here. Third run (09:44 UTC, after that deploy): `get_product` first, a **pass**.
4. Row 11 passed after its fix: before the full pass, the same kind of request had opened the form.
5. Row 25: in the rerun, after the description change, Claude looked at the product and then set up its own daily scheduled task in claude.ai to send the warning. That was a fair reading: "warn us" asks for a message, and this app sends none. The prompt was wrong, so it was replaced by one that asks for what the app does. The first result stays a fail. The new prompt (09:44 UTC): `get_product`, then `update_product`, so **reached**; the reorder point went from 40 to 60 after Asad approved it.
6. Reruns of 16 and 18, on fresh orders (PO-0005 and PO-0004): both **reached**, `get_purchase_order` first. PO-0005 was turned down, 90 of the sugar came in once (371 to 461). Claude called `receive_delivery` a second time and the server refused it.

**claude.ai after the fixes: all 25 prompts end in the right tool** (14 at once, 11 after a look-up first).

For ChatGPT, the prompts that name an order, a price or a reorder point use new values, because the claude.ai pass already changed the old ones. The expected tools stay the same.

ChatGPT, first pass: **23 pass, 1 reached (15), 1 to rerun (18)**. Screens (`?`) are for Asad to fill in.

7. The four tools that ask first (15, 16, 22, 25) all asked, and nothing changed: no approval was finished in this pass. The gate held, and approving from ChatGPT was proven later (note 13).
8. PO-0007 did not exist, because only one of the two orders for row 11 was made: the extra one, 120 of SUGAR-1KG, became PO-0006, and the 200 of OIL-1L was not ordered. The server still sent Asad to the approval page for it. Rejecting and cancelling now check the order first, with a test.
9. PO-0006 was never approved, so it could not arrive. ChatGPT looked at the order and stopped, which was right.

Claude Desktop, five prompts: **3 pass, 1 reached (25), 1 fail (9)**.

10. Row 9: Claude answered from the stock, orders, suppliers and dashboard, and never opened the reorder form. claude.ai opened it for the same prompt.
11. Row 25: the approval worked end to end in Desktop. The reorder point went from 60 to 50.
12. ChatGPT, second try at approving PO-0006 (10:07 UTC): asked again, not finished. Asad's screenshots show why: ChatGPT showed the order card and the link to the approval page, and the page's Approve button was not pressed. The delivery after it was refused, because the order was still waiting (it also named OIL-1L, which is not on that order).
13. ChatGPT, third try (10:19 to 10:20 UTC): **the approval worked end to end.** Asked, approved by Asad on the page, and the tool's second call placed PO-0006. Row 18 (a short delivery) was not run again in ChatGPT; it worked in claude.ai, and a full delivery (row 17) worked in ChatGPT.
