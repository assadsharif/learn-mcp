# Step 19 notes: generative UI dashboard

Live server: https://learn-mcp-step-19.asad-misrani-sharif.workers.dev/mcp
Route: FDE Hackathon
Hours: total 6 se 8

## What this step added

- **One new tool, `show_dashboard`.** The model reads the question and picks 1 to 4 panels from a fixed list of ten, plus a period. The server fills them with the company's live data and returns one screen. The model never sends HTML, SQL or a number.
- **Why one tool and not three calls:** each tool call shows its own widget, so three calls would give three separate boxes in the chat. One call gives one screen, read in one database transaction.
- **A widget library** in `widgets/shared/components/`: KpiCard, Chart, Table, Form and Report. The four older widgets now use it too, so all five screens share one look.
- **Dates come from the server.** "Last quarter" is worked out in `src/dashboard-period.ts` from the company's fiscal year, not guessed by the model.
- **The forecast is a plain average** of the last three full months, drawn dashed and labelled as an estimate. With a month of no sales among the three it says "not enough history" instead of guessing.
- **The `monthly-sales-review` skill** now opens the whole review as one dashboard.

## Tenant isolation

- The company and user come only from the token. `show_dashboard` has no company or user input, and extra ones sent anyway have no effect (`test/tenancy/dashboard.test.ts` tries it on all ten panels).
- Sales, imports and reports are read under row-level security. The draft comes from the caller's own Durable Object, so a colleague in the same company doesn't see it.
- If one panel fails, only that panel shows an error, and the reason stays in our log.

## Checks

- Automated tests: see "Test results" below.
- The widgets were opened in a real Chromium with a small test host: light and dark, and at 720 and 360 pixels wide for the main dashboard. A product called `<script>alert(1)</script>` appeared as plain text and nothing ran. This was not claude.ai or ChatGPT.
- Live check on 2026-12-22 after the first deploy: the sign-in metadata answers, and `/mcp` refuses a call with no token or a made-up token (401).
- In Claude and in ChatGPT, "How did we do last quarter?" and "Show me next quarter's sales forecast." each opened the right dashboard, with the figures Claude had worked out beforehand from Neon (Rs 221,260 from 32 orders; Rs 64,883 a month).
- Not done: the evals through the Claude API, which need a paid API key.

## Test results

Run by Claude in its cloud container on 2026-12-22, on the final code (after the evaluation fixes): 76 files, **1,287 tests passed**, typecheck passed, architecture check passed. The five widgets are each under the 600 KB budget. Step 19 added 50 tests to the 1,237 copied from step 18.

## Evaluation: 20 prompts

- Cases: `evals/dashboard-cases.json`. Table to fill by hand: `evals/dashboard-manual-pass.md`.
- `npm run evals:dashboard` checks tool choice through the Claude API's MCP connector. It needs an API key in `.dev.vars.evals`. Not run yet.
- **Claude: 19 of 20 chose the expected tool. ChatGPT: 19 of 20.** The tools were read from the server's audit log; the full table is in `evals/dashboard-manual-pass.md`.
- Claude's rows 4 to 11 and 14 to 20 were run in one chat, so they are weaker evidence than a new chat for each.
- **Claude failed row 3, twice** ("best customers this year, and which cities"). It called two older tools instead of the dashboard, and the city figures it got covered all time, not this year. Saying so in the description of `answer_business_question` didn't change its choice. So now the ANSWER also says "all time", and a wrong choice can't quietly pass off an all-time total as this year's.
- **ChatGPT failed row 8** ("which cities are we selling to this quarter?"). It listed orders instead. `list_orders` now sends questions about cities to `show_dashboard`.
- After the last deploy Asad ran row 3 in Claude, row 8 in ChatGPT and the forecast again. The audit log shows only two calls for the three runs, both `show_dashboard`; the second fits the forecast screenshot. So one of the two failed rows opened the dashboard this time, and the log can't say which. Neither is counted as fixed: the scores stay 19 of 20.
- A few prompts (1, 4, 5 and 11) are close to the examples in the tool's own description, so they are easier than a real user's words.

## Generative or fixed UI?

A first view from building it. To be checked against the evaluation results.

Where generative UI should work well:

- Broad questions ("how did we do last quarter?"), where the right mix of figures and charts depends on the question.
- Two things at once ("my imports and my draft"), which no fixed page had been built for.

Where a fixed UI is better:

- Entering an order. Every order needs the same fields in the same places, so `open_order_form` stays a fixed form.
- Daily checks. Someone who opens the same screen every morning wants it to look the same, and the model may choose different panels on different days.
- Paging through many orders, or following one report: `list_orders` and `get_report_status` keep their own screens.

Seen in the first live runs:

- **ChatGPT drew its own second dashboard under ours**, with the same figures. In its version the forecast months are solid bars like real sales, while ours are dashed and say "estimate". The server decides how its own widget looks, but not what the chat app adds around it, so the text result says "(estimate)" too.

## Who did what

- Claude planned the dashboard, wrote the code, the tests, the evaluation cases and the first draft of these notes, created the Neon branch, registered the new company there and copied the demo sales in (after Asad's yes), read the audit log, and ran the checks above in its cloud container.
- Asad approved the plan and every new resource, created the D1 database, the KV namespace and the Hyperdrive config, reset the database role's password, applied the D1 migrations to the remote database, created the four queues, set the three secrets, deployed, ran every prompt by hand in claude.ai and ChatGPT, took the screenshots and wrote the reflection.

## What went wrong

- Claude first made the step's copy only in its cloud container, so Asad's folder was empty until a zip was sent. The zip also lacked `.dev.vars.example`.
- Claude gave wrong syntax for `cf d1 create` and `cf kv namespaces create`. The right forms take `--name` and `--title`.
- Creating the Hyperdrive config took several tries: Windows PowerShell 5.1 strips the quotes from JSON, so it needed PowerShell 7 (`pwsh`).
- The first full test run failed because the test database wasn't running.
- Four of Claude's first dashboard tests failed because the tests were wrong (the demo sales end in November 2026, not September; Cooking Oil isn't a top-five product; one rounding check). The code they tested was right.
- Looking at the screens found two faults that no test had caught: a forecast headed "Last quarter", and estimates shown with paisas, which made a rough guess look exact. Both are fixed.
- **First live try in Claude (2026-12-22): "How did we do last quarter?" chose the wrong tool.** Claude called `get_sales_summary` twice and showed two separate charts, so there was no comparison with the quarter before. (The prompt also began with "I have the Stockroom step 19 plugin.", so it wasn't word for word.) The likely cause: `get_sales_summary` said it was for "totals, trends, rankings and comparisons", and only its last words pointed to the dashboard. Claude rewrote both descriptions: `get_sales_summary` is now for ONE named breakdown, and `show_dashboard` opens with that very question. The forecast prompt chose the dashboard correctly, with the expected figures.
- **Second live try, after the fix: the dashboard was chosen, but one sentence was wrong.** Claude wrote that June was the weakest month of last quarter. June isn't in July to September; the weakest month there was July (Rs 68,690). The figures were right, but the trend chart adds earlier months for comparison and didn't say so. Now each earlier month is marked "before the chosen period", with a test. The other claims in the answer matched the data (8% up, 32 orders, and three customers with about 66% of revenue).
- **Month labels ran into each other** on a chart of twelve months. Claude had only checked charts of up to seven. Asad's Claude screenshot showed it. The fix names every second month and looks right in Chromium, but `claude-2.png`, taken after the deploy, still shows the old chart. The likely cause is that claude.ai keeps a copy of the widget under its unchanged `ui://` address. Not confirmed; a new address for each widget version would test it.

## Known limits

- The forecast knows nothing about trends or seasons.
- Panels are read in one transaction, but an order saved at that same moment could appear in one panel and not another.
- The dashboard always shows rupees and doesn't read the company's currency setting. A new company starts on the default, USD, and ChatGPT noticed the two didn't match.
- Changing the panels needs a new question. The dashboard has no buttons.
- On a phone-sized screen the chart labels are small.

## Reflection

- What I learned: I learned how generative UI uses user intent to select and combine approved widgets, while MCP connects them to live data safely.
- What was hard and how I got past it: Mapping different user questions to the correct tools and widgets was challenging, so I tested realistic prompts in Claude and ChatGPT and improved the descriptions and mappings.
- What I will learn next on my own: I will learn how to turn these MCP capabilities into a complete product, with a focus on deployment, reliability, governance, and real-world user needs.
