---
name: monthly-sales-review
description: Prepare a monthly sales review for the user's Stockroom company. Use when the user asks for a monthly or end-of-month sales review, a month-over-month comparison, or "how did we do last month". Pulls totals, top products, top customers and notable orders with Stockroom's tools, shows them as the chart and table widgets, and ends with a short summary and recommendations.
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
  wants to notice (step 4).

## 2. Headline numbers and trend (chart)

Call `get_sales_summary` with `by: "month"`, `from` = the first day of the month
five months before the review month, `to` = the review month's last day, and
`limit: 6`. In apps with widgets this shows the bar chart. Take the review
month's revenue and orders, and the previous month's, from its `groups`.

If the review month has no sales, say so plainly, skip steps 3 and 4, and
don't invent numbers.

## 3. What sold and who bought (ranked bars)

- `get_sales_summary` with `by: "product"`, the review month's `from` and `to`, `limit: 5`.
- `get_sales_summary` with `by: "customer"`, the same range, `limit: 5`.

If the user asked for less detail, skip one of these and say which.

## 4. Notable orders (table)

Call `list_orders` with the review month's `from` and `to` and `limit: 10`.
Point out orders at or above the company's sales threshold. Don't page through
every order: one page is enough for a review. Offer the Next page button if the
user wants more.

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
- Don't repeat the full chart or table as text under a widget: summarise it.
- If a tool returns an error, tell the user what failed and continue with the
  parts that worked. Don't retry more than once.
