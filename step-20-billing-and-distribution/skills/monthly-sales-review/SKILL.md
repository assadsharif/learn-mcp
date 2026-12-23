---
name: monthly-sales-review
description: Prepare a monthly sales review for the user's Stockroom company. Use when the user asks for a monthly or end-of-month sales review, a month-over-month comparison, or "how did we do last month". Pulls totals, top products, top customers and notable orders with Stockroom's tools, shows them as one dashboard, and ends with a short summary and recommendations.
---

# Monthly sales review

A review of ONE calendar month for the user's own company, compared with the
month before it. Use only Stockroom's tools and only what they return. Never
fill a gap from general knowledge or another company.

## 1. Pick the month

- If the user named a month, use it. Otherwise use the last full calendar month.
- Work out `from` (first day) and `to` (last day) as YYYY-MM-DD, and the same
  for the month before, for the comparison.
- Call `get_company_settings` once. Use its fiscal year start month if the user
  asks about the fiscal year. Its sales threshold is the order size the company
  wants to notice.

## 2. The review on one screen (dashboard)

Call `show_dashboard` once, with:

- `panels`: `["kpis", "sales_trend", "top_products", "top_customers"]`
- for the last full month, `period: "last_month"`; for any other month, its
  first and last day as `from` and `to`.

In apps with widgets this shows the whole review as one dashboard. `kpis`
gives the month's revenue, orders and average order. With `last_month` the
change is against the month before. With `from` and `to` it is against the
same number of days just before; the note under the figure names the dates.
Take month-by-month figures from `sales_trend`, which shows six months.

If the user asked for less detail, leave out panels and say which.
If the month has no sales, say so plainly, skip step 3, and don't invent
numbers.

## 3. Notable orders (table)

Only when the user wants the orders themselves: call `list_orders` with the
month's `from` and `to` and `limit: 10`. Point out orders at or above the
company's sales threshold. Don't page through every order: one page is enough
for a review.

## 4. Looking ahead (only if asked)

If the user asks what comes next, call `show_dashboard` with
`panels: ["forecast"]`. It is a plain average of the last three full months,
so always call it an estimate and say how it was worked out.

## 5. Optional extra checks

Only if the user asks, or a number above looks odd, use
`answer_business_question` with one of:
`customers_without_recent_orders` (who stopped buying),
`price_changes` (the same product sold at different prices),
`average_order_value`.

## 6. Write the review

Keep the written part short: the widgets already show the numbers.

1. **Headline** (one sentence): revenue and orders this month, and the change
   from last month in rupees and percent.
2. **What drove it** (2 or 3 bullets): the top products and customers, and
   any big order.
3. **Watch** (1 or 2 bullets): a drop, a customer who stopped buying, a price
   that moved.
4. **Recommendations** (2 or 3 bullets): concrete next steps the team can take
   this month, each tied to a number above.

If this company's `company-playbook` skill is available, compare the month
with the targets in it and follow its sign-off steps before calling the review
final.

## Rules

- Amounts from these tools are Pakistani rupees: write them as "Rs 12,500".
- Read-only: this review never creates, changes or deletes anything. If the
  user wants to record a sale, that is `open_order_form`, a separate task.
- Don't repeat the full dashboard or table as text under a widget: summarise it.
- If a tool returns an error, tell the user what failed and continue with the
  parts that worked. Don't retry more than once.
