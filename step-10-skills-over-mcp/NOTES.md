# Step 10 notes

## Known gap (carried from step 09)

My sales amounts are stored in Pakistani rupees, and the tool descriptions and
the monthly-sales-review skill say so ("Rs 12,500"). But `get_company_settings`
also has a currency setting, and it defaults to USD. In step 09 that's why
ChatGPT wrote "$" for company B. I'm not changing it in step 10: making the
text follow the setting would label rupee amounts as USD, which is worse. The
real fix is a data decision (store a currency with each amount, or make PKR
the default) for a later step.

## Who did what

- Claude wrote the "Known gap" section above, from my step 09 notes.


## Production Deployment

- Status: Successfully deployed
- URL: https://learn-mcp-step-10.asadsharif.workers.dev
- Version ID: 12d4f37d-a006-45b5-a4db-dea93d2f97e5
- BETTER_AUTH_SECRET: Set using a temporary git-ignored secrets file.
- Temporary secret file: Deleted after deployment.
- KV, D1, Hyperdrive (shared + enterprise), AI bindings verified in deployment output.