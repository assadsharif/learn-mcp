import { bindings, defineConfig, exports, triggers } from "cf/config";

// Step 20's Worker, configured for the Cloudflare CLI (cf). `cf dev`,
// `cf deploy`, `cf workers types`, the Vite plugin and the Vitest plugin all
// read this one file. (Copied from step 16; step 08 moved it here from
// wrangler.jsonc with `cf migrate`.)
export default defineConfig({
	worker: {
		// Each step deploys as its own Worker, so earlier steps stay live while they are graded.
		name: "learn-mcp-step-20",
		// The day this step was created, in UTC. No nodejs_compat flag: Node.js
		// compatibility is on by default for dates from 2026-08-04.
		compatibilityDate: "2026-12-23",
		entrypoint: "src/index.ts",
		// Step 18: Workers Logs and traces. Every request is logged and traced
		// (rate 1): a bootcamp server sees little traffic. Lower the trace rate
		// first if traffic grows. Query strings are removed from logged URLs.
		observability: {
			enabled: true,
			redactQueryString: true,
			logs: { enabled: true, headSamplingRate: 1, invocationLogs: true },
			traces: { enabled: true, headSamplingRate: 1 },
		},
		// The zod/v4 -> zod alias that wrangler.jsonc had is not a Worker
		// setting any more: it is a bundler setting, so it lives in
		// vite.config.ts (and vitest.config.ts for the tests).
		env: {
			// The public URL of the deployed Worker; Better Auth uses it as the OAuth
			// issuer and to build the /mcp token audience. .dev.vars overrides it with
			// http://localhost:8787 for local runs. BETTER_AUTH_SECRET is a secret:
			// .dev.vars locally, `npx cf workers secrets update BETTER_AUTH_SECRET`
			// (run by you, in your own terminal) when deployed.
			// The same workers.dev subdomain as steps 14 to 18. If the deploy prints another URL, put that one here and deploy again.
			BETTER_AUTH_URL: bindings.text("https://learn-mcp-step-20.asad-misrani-sharif.workers.dev"),
			// SSO_IDP_ORIGINS (step 07, instruction 6): the identity providers a
			// company may link for single sign-on, comma-separated HTTPS origins such
			// as "https://acme.okta.com". Only vetted IdPs go here: Better Auth also
			// trusts these origins for redirects. Empty means SSO is off.
			SSO_IDP_ORIGINS: bindings.text(""),
			// Declared, never valued here: the Worker needs this secret, and its value
			// comes from .dev.vars locally and from the secret you set when deployed.
			BETTER_AUTH_SECRET: bindings.secret(),
			// Step 16 (kept in step 18): seals the confirmations (src/confirm.ts). At least 32 bytes; .dev.vars
			// locally, `cf workers secrets update REQUEST_STATE_KEY` when deployed.
			REQUEST_STATE_KEY: bindings.secret(),
			// Step 18: signs list_orders' page cursors (src/cursor.ts), its own secret
			// since Asad's decision on rule C. At least 32 characters; .dev.vars
			// locally, `cf workers secrets update CURSOR_SECRET` when deployed.
			CURSOR_SECRET: bindings.secret(),

			// Step 20: Stripe, in TEST mode only. The secret key and the webhook's
			// signing secret are secrets: .dev.vars locally, and
			// `npx cf workers secrets update <NAME>` (run by you) when deployed.
			// The price IDs are not secret; they name the test-mode prices.
			STRIPE_SECRET_KEY: bindings.secret(),
			STRIPE_WEBHOOK_SECRET: bindings.secret(),
			STRIPE_PRICE_PRO: bindings.text("price_1UpnKE9Ha2RazONep63IL8Ow"),
			STRIPE_PRICE_TEAM: bindings.text("price_1UpnKE9Ha2RazONeBpEvXv8O"),
			// "chatgpt" for a server listed in ChatGPT's directory: the limits
			// stay, every upgrade link and start_upgrade go (DISTRIBUTION.md).
			LISTING_MODE: bindings.text(""),

			// Better Auth's database: users, sessions, OAuth clients and tokens,
			// companies and memberships. Auth data only; business data goes to Neon.
			// Its own database, learn-mcp-step-20-auth (created by Asad with cf).
			// Its migrations are in ./migrations. The CLI config has no
			// migrations folder setting, so the package.json scripts pass it:
			// `cf d1 migrations apply <database-id> --dir migrations` (add
			// --local for the local copy; without it, cf writes to the remote database).
			AUTH_DB: bindings.d1({
				name: "learn-mcp-step-20-auth",
				id: "155f9553-0d02-49c8-93b8-33c570243b29",
			}),

			// Business data lives in Neon Postgres, reached ONLY through Hyperdrive,
			// as the least-privilege role stockroom_app, with query caching OFF (a
			// cache keyed on the SQL text doesn't know which company asked).
			// Step 20 shares nothing with step 18:
			//   learn-mcp-step-20-prod
			//     -> Neon project learn-mcp-step-18, branch step-20 (made from
			//     branch step-18), as stockroom_app, caching disabled. The deployed Worker uses this.
			// Asad created learn-mcp-step-20-prod in their own terminal, because the
			// request holds a password. tenants.test
			// checks only the id's shape; `cf hyperdrive get <id>` shows the real one.
			// Its password is never printed or put in this repo.
			// Locally, the dev server never uses the binding's id: it connects straight
			// to that same step-20 branch (there is no step-20-dev) with the string in .env
			// (CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE).
			// Never put a dev.connectionString here.
			HYPERDRIVE: bindings.hyperdrive({
				id: "9096d234d8a041bf9a41779647038f89",
			}),
			// The enterprise tier (TENANCY.md): a company with its own Neon database
			// gets its own binding, named HYPERDRIVE_TENANT_<NAME>. The tenants table
			// (migration 006) says which company uses which; only the tenant router
			// in src/db.ts reads it.
			//   learn-mcp-step-20-enterprise-prod (not created yet) -> Neon project
			//     learn-mcp-step-07-enterprise, branch step-20 (not created either:
			//     that project is at the free plan's 10 branches), as
			//     stockroom_app, caching disabled.
			// Once both exist, the dev server reads its string from .env:
			// CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE_TENANT_ENTERPRISE
			// (the enterprise project's step-20 branch, which is dev and production too).
			//
			// NOT IN THE DEPLOYED CONFIG (carried over from step 11): the account was at the free plan's 10
			// Hyperdrive configs, and Cloudflare refuses a deploy whose binding id
			// isn't real. In step 11, Asad chose to test on the shared tier only
			// for now. Without this binding, the tenant router fails CLOSED for a
			// dedicated company: its calls get "This company's database isn't
			// connected to this server", and nothing ever falls back to the shared
			// database (src/db.ts lookupRoute; test/router.test.ts). The tests keep
			// a local, test-only copy of the binding (vitest.config.ts), so the
			// enterprise checks still run.
			// To restore, once learn-mcp-step-20-enterprise-prod exists: add a
			// HYPERDRIVE_TENANT_ENTERPRISE entry here, shaped like HYPERDRIVE above,
			// with that config's 32-hex id, and add the name back to the binding
			// list in test/node/tenants.test.ts.

			// A short-lived copy of each company's settings (step 07, instruction 5).
			// Neon is the source of truth; every key is org:<orgId>:settings, built
			// only by tenantKey() in src/tenant-context.ts.
			// Its own namespace, learn-mcp-step-20-settings (created by Asad with cf).
			// `cf dev` and the tests use a local KV store, not this namespace.
			SETTINGS_CACHE: bindings.kv({
				id: "e4a4032e1e204f33b873f7cd95bdfbe7",
			}),

			// Workers AI (step 08, instruction 4): turns a question or a policy
			// rule into a vector with @cf/baai/bge-m3 (1,024 numbers). Only
			// src/embed.ts calls it. The binding is the permission, so the Worker
			// holds no API key. `cf dev` sends these calls to Cloudflare (Workers
			// AI has no local copy); the tests never do (EMBEDDER = "test" there).
			AI: bindings.ai(),
			// Which embedder src/embed.ts uses: "bge-m3" (real) or "test" (the
			// deterministic stand-in in src/embedding.ts). vitest.config.ts sets
			// "test", so unit tests and CI need no network and no login.
			EMBEDDER: bindings.text("bge-m3"),

			// Step 12: the PRODUCER side of the order-import queue. The
			// bulk_import_orders tool calls env.ORDER_IMPORTS.sendBatch(...) to put
			// import batches on it and answers at once. The queue's name carries
			// the step number: a queue has ONE consumer, so a later step that
			// copies this file with the same name would take this step's messages.
			// `cf dev` and the tests run a local copy of the queue.
			ORDER_IMPORTS: bindings.queue({ name: "learn-mcp-step-20-order-imports" }),

			// Step 15: the PRODUCER side of the events queue. After an order
			// commits, create_order and submit_draft put one small "publish"
			// message here (the company and who placed it, never the event's
			// data, which waits in the Neon outbox) and answer at once. Failed
			// webhook POSTs come back here too, with a delay, to be tried again.
			EVENTS: bindings.queue({ name: "learn-mcp-step-20-events" }),

			// Step 13: the year-end sales report Workflow (src/sales-report-workflow.ts).
			// The class is declared under `exports` below; this binding is how the
			// tools start a run (env.SALES_REPORT.create) and look one up
			// (env.SALES_REPORT.get). `worker` is this Worker's own name, because
			// the class lives here, next to /mcp. The Workflow's name carries the
			// step number, like the queues, so step 15 can't pick up step 14's runs.
			SALES_REPORT: bindings.workflow({
				name: "learn-mcp-step-20-sales-report",
				worker: "learn-mcp-step-20",
				exportName: "SalesReportWorkflow",
			}),
		},
		// Step 12: the CONSUMER side. Cloudflare calls this Worker's queue()
		// handler (src/index.ts, next to fetch) with batches from the queue, so
		// the same Worker that serves /mcp does the background writing.
		triggers: [
			// Step 15: the events consumer (src/events-consumer.ts). It opens the
			// company's outbox, re-checks each webhook subscriber's membership,
			// and hands the events to the Events extension, which POSTs them.
			triggers.queue({
				name: "learn-mcp-step-20-events",
				// Messages name a company, and one call can deliver for several.
				maxBatchSize: 10,
				maxBatchTimeout: 5,
				// Neon asleep or a dropped connection: try again, then the
				// dead-letter queue. Nothing is lost there: the events are still
				// unpublished in the outbox, and the cron sweep below re-queues them.
				maxRetries: 3,
				retryDelay: 30,
				// A delivery waits for webhook answers (at most 25 seconds), so a
				// few at once keep events moving without many Neon connections.
				maxConcurrency: 2,
				deadLetterQueue: "learn-mcp-step-20-events-dlq",
			}),
			// Its dead-letter queue only records that a message gave up.
			triggers.queue({
				name: "learn-mcp-step-20-events-dlq",
				maxBatchSize: 10,
				maxBatchTimeout: 5,
				maxRetries: 0,
				maxConcurrency: 1,
			}),
			// Step 15: the outbox sweep, every 5 minutes (scheduled() in
			// src/index.ts). It queues any company whose events have waited more
			// than 2 minutes, in case a queue message was lost.
			triggers.scheduled({ schedule: "*/5 * * * *" }),
			triggers.queue({
				name: "learn-mcp-step-20-order-imports",
				// Up to 10 messages per call. Each message holds about 50 rows (whole
				// orders only), so one call handles about 500 rows with few Neon
				// connections. Cloudflare's default is 10; the maximum is 100.
				maxBatchSize: 10,
				// Or after 5 seconds, whichever comes first, so a small import (one
				// or two messages) doesn't sit waiting for a full batch. Default 5,
				// maximum 60.
				maxBatchTimeout: 5,
				// A message whose write keeps failing for a passing reason (Neon
				// waking up, a dropped connection) is tried again up to 3 times,
				// then moved to the dead-letter queue below. Rows that can never
				// work (a bad date, an unknown product) are NOT retried: the consumer
				// records them as failed and acks.
				maxRetries: 3,
				// Wait 30 seconds before a retry, so a sleeping Neon has time to wake.
				// The consumer can ask for longer with msg.retry({ delaySeconds }).
				retryDelay: 30,
				// At most 2 consumer calls at once, so Hyperdrive and Neon only ever
				// get a couple of connections from imports. Unset, Cloudflare scales
				// consumers up with the backlog.
				maxConcurrency: 2,
				// Messages that used up their retries go here instead of being
				// deleted. On the Workers Free plan every queue, this one included,
				// keeps a message for only 24 hours and then deletes it, so the
				// consumer below marks their rows failed before then and lets the
				// import finish.
				deadLetterQueue: "learn-mcp-step-20-order-imports-dlq",
			}),
			// The dead-letter queue's own consumer (giveUp in
			// src/imports-consumer.ts). It saves no orders: it records the rows as
			// failed, so the import finishes instead of waiting forever.
			triggers.queue({
				name: "learn-mcp-step-20-order-imports-dlq",
				maxBatchSize: 10,
				maxBatchTimeout: 5,
				// A message usually lands here because Neon was down, and this
				// consumer needs Neon too. So it is patient: every 30 minutes, up to
				// 40 times, which is 20 hours and inside the 24 hours a message
				// lives. There is no dead-letter queue after this one: a message
				// that still fails then is gone, and its import stays unfinished.
				maxRetries: 40,
				retryDelay: 1800,
				maxConcurrency: 1,
			}),
		],
		// Classes this Worker exports to Cloudflare (step 11). UserState is one
		// Durable Object per signed-in person in a company (src/user-state.ts),
		// with SQLite storage, which Cloudflare recommends for every new class
		// and which the free plan allows. A class in this same Worker needs no
		// env binding: the code reaches it through `exports` from
		// "cloudflare:workers" (the cf types say to use that for a Worker's own
		// classes), so there is no second name to keep in sync.
		exports: {
			UserState: exports.durableObject({ storage: "sqlite" }),
			// Step 13: the Workflow class. Its runs are stored by Cloudflare,
			// not in this Worker's memory, so a crash or redeploy resumes them.
			// The free plan keeps a finished run for 3 days; every report is
			// also saved in Neon (migration 013), which is the real record.
			SalesReportWorkflow: exports.workflow({ name: "learn-mcp-step-20-sales-report" }),
			// Step 15: one object per company (org:<orgId>:events) holding its
			// webhook subscriptions for the Events extension (src/event-hub.ts).
			CompanyEvents: exports.durableObject({ storage: "sqlite" }),
			// Step 20: one object per company counting its tool calls per month
			// (src/company-usage.ts). The plan itself is in Neon (migration 017).
			CompanyUsage: exports.durableObject({ storage: "sqlite" }),
		},
	},
});
