# Step 20 notes: billing and distribution

Live server: https://learn-mcp-step-20.asad-misrani-sharif.workers.dev/mcp
Route: FDE Hackathon
Hours: total 6 to 8

## What I built and how to run it

$19 Pro: Chhoti companies aur regular users ke liye affordable entry-level paid plan. Is mein Free se zyada usage milti hai
- $79 Team: Bari companies aur multiple team members ke liye, jinhein zyada usage aur shared business workflows ki zaroorat hoti hai.
- Dono prices ka maqsad different customer sizes ko serve karna aur server/hosting costs cover karna hai.


## My decisions

$19 indiviual ke liye aur $79 package jo hai wo team work ke liye hai, Free per 200 calls checking purpose ke liye.

## Who did what

- **Claude:** wrote the code, the tests, migration 017 and the drafts of `DISTRIBUTION.md` and `SECURITY.md` section 8. Created the Neon branch `step-20`, the D1 database and the KV namespace, and ran the D1 migrations after I said yes. Applied migration 017 to the `step-20` branch, registered my company there with the demo sales, and wrote the PowerShell commands I ran.
- **Me:** approved the plan, created the Hyperdrive config in my own terminal, made the Stripe sandbox, ran the commands for the two prices, the webhook, the queues and the secrets, did every deploy, and did all the manual passes in Claude and ChatGPT.

## Tests, and what went wrong

- 2026-12-23, in Claude's cloud container on Postgres 18 with pgvector 0.8: **1,386 of 1,386 tests passed**, typecheck and architecture check passed. Stripe was a fake in every test. Not yet run on my Docker database.
- Earlier the same day Claude reported a full run as clean when it had 24 failures. Those runs used Postgres 16 with an old pgvector. The same tests pass on Postgres 18.
- The first version kept Stripe's IDs and the plan in Durable Objects. The step asks for Neon, so they were moved (migration 017).
- Resetting the `stockroom_app` Woh password sirf mere tool output mein aaya tha, chat ya git mein nah

- **The 5-minute cron did not deploy (2026-12-23).** The Workers Free plan allows 5 cron triggers per account, and steps 15 to 19 use all five. The Worker itself is live. The cron is only the backup that re-queues an event whose queue message was lost, so on the live step 20 server such an event waits until the company's next event. The sweep's code is still tested. Billing doesn't use it.

## Test-mode purchase, limit and upgrade

- Stripe doesn't offer accounts in Pakistan, so I used Stripe's own test sandbox that needs no account (`stripe sandbox create`). It was created on 2026-12-23 and expires after 7 days, so upgrades on the live server stop working after that.
- **Purchase in Claude (2026-12-23, 16:22 Karachi time), by hand:** Free, 0 of 200, then one sales question, then an upgrade to Pro on Stripe's test page. Claude read the database afterwards: Stripe made the payment at 11:22:24 UTC, and the signed webhook set the company to Pro at 11:22:25. One event is stored. The count stayed at 1 and the limit became 5,000.
- The first connection from Claude was refused (403), because the new company wasn't registered in Neon yet. Claude had given me the steps in the wrong order.
- My screenshot showed the usage bar looking full at 0 calls: its empty part was white in the dark theme. Claude fixed the colours. ChatGPT shows the fix, but in Claude the bar still looked full at 206 of 50,000 (`claude-2.png`). The likely cause, not confirmed, is that Claude kept the old widget.
- **Cancellation, by hand:** I cancelled the test subscription at 11:35:19 UTC and the webhook set the company back to Free at 11:35:21. The calls already used still counted.
- **Cost question and limit in Claude, by hand:** a 14-month report asked first ("uses 70 of the 200 tool calls your Free plan has each month (35%)") and was counted after I said yes. A 24-month report took the last calls, and then every question was refused with the upgrade link (`claude-4.png`). `claude-5.png` is the server's cost question. `claude.png` shows the same sales questions and both reports working after the Team upgrade, `claude-2.png` is the Team plan in Claude (206 of 50,000), and `claude-3.png` is Claude asking before it starts a report that already exists.
- **That limit test found two bugs.** The 24-month report stopped at its totals: each step opened two database connections, and a Workflow run on the Workers Free plan may open 50 ("Too many subrequests by single Worker invocation", read from the run). And a report that failed kept its calls. Claude changed both: background work for a shared company now uses one connection, and a failed report gives its calls back. All 1,388 tests passed afterwards (Claude's cloud container, Postgres 18). A company with its own dedicated database still needs two connections a step, so a 24-month report there would need the paid Workers plan. There is no such company on this server.
- After the fix was deployed I restarted the stuck report, and it finished at 11:50:55 UTC.
- **ChatGPT, by hand:** the limit reached in Claude also stopped ChatGPT, because the count belongs to the company (`chatgpt.png`). I then bought the Team plan from the chat. The webhook set it one second after Stripe's payment, at 11:55:42 UTC, and `get_my_plan` showed 200 of 50,000 (`chatgpt-2.png`).

## Practice

Practice: 1 D, 2 A, 3 A, 4 C, 5 B, 6 A, 7 C, 8 D, 9 A, 10 A, 11 C, 12 B, 13 D, 14 C, 15 B

## Reflection

- What I learned: I learned how to design Free, Pro and Team plans, set usage limits, and connect Stripe Checkout with server-side billing. I also learned why every tool call must check the company's plan and usage on the server.
- What was hard, and how I got past it: The hardest part was understanding how Stripe webhooks, company-level usage tracking and plan upgrades work together. I worked through it by testing the billing flow and checking that a plan changes only after Stripe confirms successful payment.
- What I will learn next on my own: Next, I will learn more about subscription lifecycle management, billing security, and preparing MCP servers for public directories.
