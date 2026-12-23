# Dashboard evaluation: the manual pass (step 20)

The 20 prompts of `evals/dashboard-cases.json`, typed by hand by Asad into each client. This is the only place widgets are checked, because the Claude API's MCP connector returns none. `npm run evals:dashboard` checks the tool choice through the Claude API, when `.dev.vars.evals` has a key.

## Before you start

1. Connect the step 20 server in **claude.ai or Claude Desktop**, and in **ChatGPT**.
2. Start a **new chat for each prompt**, so an earlier answer can't steer the choice. (In step 18 all prompts ran in one chat, and several rows had to be run again.)
3. Paste the prompt exactly as written, with nothing before or after it.
4. Row 2 and row 10 need sales in each of the last three full months. Without them the forecast says "not enough history", which is correct behaviour, but shows no bars.

## How to fill a row

- **Tool:** `pass` if the first data tool called is the expected one, else the name of the tool it chose.
- **Widget:** `pass` if the expected widget appeared with the expected panels (extra sensible panels are fine), else what appeared. `-` where no widget is expected.
- **Notes:** anything odd.

Date: 2026-12-22, in claude.ai and ChatGPT. Descriptions were changed between runs, see NOTES.md.

| # | Case | Prompt | Expected tool | Expected widget | Expected panels | Claude: tool | Claude: widget | Claude: notes | ChatGPT: tool | ChatGPT: widget | ChatGPT: notes |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | last-quarter | How did we do last quarter? | show_dashboard | dashboard | - | pass (3rd run) | pass: kpis, sales_trend, top_products, top_customers | 1st run chose get_sales_summary twice; descriptions changed, see NOTES.md | pass | pass: the same four panels | Also drew its own second version below the dashboard |
| 2 | next-quarter-forecast | Show me next quarter's sales forecast. | show_dashboard | dashboard | forecast | pass | pass: forecast, with the trend and key figures | Run before the trend change of 17:18 UTC | pass | pass: forecast only | Its own second chart drew the estimates as solid bars, like real sales |
| 3 | best-customers-and-where | Who are our best customers this year, and which cities is the money coming from? | show_dashboard | dashboard | top_customers, sales_by_city | FAIL twice: get_sales_summary and answer_business_question | FAIL: no dashboard | City figures covered all time, not this year. Failed again after the description change | pass | no problem reported |  |
| 4 | on-track-for-target | Are we on track for this month's sales target? | show_dashboard | dashboard | kpis | pass | not checked |  | pass | no problem reported |  |
| 5 | imports-and-draft | Show me my pending imports and my draft order. | show_dashboard | dashboard | my_imports, my_draft | pass | not checked |  | pass | no problem reported |  |
| 6 | business-overview | Give me a quick overview of the business this year. | show_dashboard | dashboard | kpis | pass | not checked |  | pass | no problem reported |  |
| 7 | last-month-products-and-customers | Last month: which products and which customers brought in the most? | show_dashboard | dashboard | top_products, top_customers | pass | not checked |  | pass | no problem reported | Then also called get_sales_summary twice, not needed |
| 8 | sales-by-city-this-quarter | Which cities are we selling to this quarter? | show_dashboard | dashboard | sales_by_city | pass | not checked |  | FAIL: list_orders | FAIL: orders table | list_orders now points to the dashboard for cities |
| 9 | figures-with-newest-orders | This month's key figures, with the newest orders underneath. | show_dashboard | dashboard | kpis, recent_orders | pass | not checked |  | pass | no problem reported |  |
| 10 | trend-and-forecast | Show how sales have moved over the last 12 months and what to expect next. | show_dashboard | dashboard | sales_trend, forecast | pass | not checked |  | pass | no problem reported |  |
| 11 | named-month | How did September 2026 go for us? | show_dashboard | dashboard | - | pass | not checked |  | pass | no problem reported |  |
| 12 | one-chart-by-month | Chart our sales by month for this year. | get_sales_summary | sales-chart | - | pass | no problem reported | Rerun in a new chat | pass | no problem reported |  |
| 13 | one-ranking | What are our top 5 products? | get_sales_summary | sales-chart | - | pass | no problem reported | Rerun in a new chat | pass | no problem reported |  |
| 14 | find-orders | Show me Ayesha Traders' orders from March 2026. | list_orders | orders-table | - | pass | not checked |  | pass | no problem reported |  |
| 15 | browse-orders | I want to page through all our orders, newest first. | list_orders | orders-table | - | pass | not checked |  | pass | no problem reported |  |
| 16 | enter-order | I need to enter an order for a customer. | open_order_form | order-form | - | pass | not checked |  | pass | no problem reported |  |
| 17 | prepare-report | Prepare the sales report for January to June 2026. | generate_sales_report | task-status | - | pass | not checked |  | pass | no problem reported |  |
| 18 | report-progress | How far along is our latest sales report? | get_report_status | task-status | - | pass | not checked |  | pass | no problem reported |  |
| 19 | plain-answer | Which customers have stopped ordering from us? | answer_business_question | - | - | pass | - |  | pass | - |  |
| 20 | policy-question | What is the largest discount I can offer? | search_sales_policy | - | - | pass | - |  | pass | - |  |

How rows 3 to 20 were run, on 2026-12-22:

- **Claude:** all in one chat (17:36 to 17:39 UTC), so an earlier answer may have steered a later one. Rows 3, 12 and 13 were run again in new chats (18:50 UTC).
- **ChatGPT:** each in a new chat (18:52 to 18:58 UTC).
- The tool names come from the server's own audit log (`audit_events`), matched to the prompts by order and time. The log doesn't show widgets or panels: those columns are what Asad saw.
- **After the last deploy (19:12 UTC):** Claude row 3 and ChatGPT row 8 were run once more. The log has one `show_dashboard` call for the two, and can't say which client made it, so both stay marked as failed.

## Totals

| Client | Tool | Widget |
| --- | --- | --- |
| Claude (claude.ai) | 19/20 | rows 1 and 2 checked by screenshot; rows 4 to 11 and 14 to 18 not checked |
| ChatGPT | 19/20 | rows 1 and 2 checked by screenshot; no problem reported in the rest |

For each failed row, write in NOTES.md what was chosen instead, the description you changed (or decided not to), and why.
