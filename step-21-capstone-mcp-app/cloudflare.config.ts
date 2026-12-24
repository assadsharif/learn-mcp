import { bindings, defineConfig, exports, triggers } from "cf/config";

// Stockroom Inventory's Worker (step 21), configured for the Cloudflare CLI (cf). `cf dev`,
// `cf deploy`, `cf workers types`, the Vite plugin and the Vitest plugin all
// read this one file.
//
// Two environments, chosen with --mode, that share NOTHING: each has its own
// Worker, sign-in database, KV, Hyperdrive config (and so its own Neon branch),
// queues, Workflow and secrets.
//   npm run deploy           production
//   npm run deploy:staging   staging (cf deploy --mode staging)
// An empty id means "not created yet": Cloudflare refuses that deploy, so a
// half-made staging can never use production's data by mistake.
const PRODUCTION = {
	worker: "learn-mcp-step-21",
	url: "https://learn-mcp-step-21.asad-misrani-sharif.workers.dev",
	d1: "dc384438-f812-4225-9f1b-ecfbde151827",
	kv: "604c2407851d499d8ee3c52d22cb402d",
	hyperdrive: "02da2e9959b340b196f6e320a8932d89",
};
const STAGING: typeof PRODUCTION = {
	worker: "learn-mcp-step-21-staging",
	url: "https://learn-mcp-step-21-staging.asad-misrani-sharif.workers.dev",
	d1: "8858a8fa-8bd6-46bd-af4c-22352d8e543f",
	kv: "a786fc9596d04bd09a642ef53c5df0e5",
	hyperdrive: "3134546c3a1744fc86233b557daa20fe",
};

export default defineConfig(({ mode }) => {
	const env = mode === "staging" ? STAGING : PRODUCTION;
	return {
	worker: {
		// Each step deploys as its own Worker, so earlier steps stay live while they are graded.
		name: env.worker,
		// The day this step was created, in UTC. No nodejs_compat flag: Node.js
		// compatibility is on by default for dates from 2026-08-04.
		compatibilityDate: "2026-12-23",
		entrypoint: "src/index.ts",
		// Workers Logs and traces. Every request is logged and traced
		// (rate 1): a bootcamp server sees little traffic. Lower the trace rate
		// first if traffic grows. Query strings are removed from logged URLs.
		observability: {
			enabled: true,
			redactQueryString: true,
			logs: { enabled: true, headSamplingRate: 1, invocationLogs: true },
			traces: { enabled: true, headSamplingRate: 1 },
		},
		env: {
			// The public URL of the deployed Worker; Better Auth uses it as the OAuth
			// issuer and to build the /mcp token audience. .dev.vars overrides it with
			// http://localhost:8787 for local runs. BETTER_AUTH_SECRET is a secret:
			// .dev.vars locally, `npx cf workers secrets update BETTER_AUTH_SECRET`
			// (run by you, in your own terminal) when deployed.
			// The same workers.dev subdomain as steps 14 to 18. If the deploy prints another URL, put that one here and deploy again.
			BETTER_AUTH_URL: bindings.text(env.url),
			// Declared, never valued here: the Worker needs this secret, and its value
			// comes from .dev.vars locally and from the secret you set when deployed.
			BETTER_AUTH_SECRET: bindings.secret(),
			// Seals the confirmations (src/confirm.ts). At least 32 bytes; .dev.vars
			// locally, `cf workers secrets update REQUEST_STATE_KEY` when deployed.
			REQUEST_STATE_KEY: bindings.secret(),
			// Better Auth's database: users, sessions, OAuth clients and tokens,
			// companies and memberships. Auth data only; business data goes to Neon.
			// Its own database, learn-mcp-step-21-auth.
			// Its migrations are in ./migrations. The CLI config has no
			// migrations folder setting, so the package.json scripts pass it:
			// `cf d1 migrations apply <database-id> --dir migrations` (add
			// --local for the local copy; without it, cf writes to the remote database).
			AUTH_DB: bindings.d1({
				name: `${env.worker}-auth`,
				id: env.d1,
			}),

			// Business data lives in Neon Postgres (project learn-mcp-step-18, branch
			// step-21, database "inventory"), reached ONLY through Hyperdrive, as the
			// least-privilege role stockroom_app, with query caching OFF: a cache
			// keyed on the SQL text doesn't know which company asked.
			//
			// Created with `npx cf hyperdrive create` in Asad's own terminal (the request
			// holds a database password); its id is in PRODUCTION or STAGING above.
			// Local runs and tests never use this id: they read
			// CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE (.env).
			HYPERDRIVE: bindings.hyperdrive({
				id: env.hyperdrive,
			}),

			// A short-lived copy of each company's settings.
			// Neon is the source of truth; every key is org:<orgId>:settings, built
			// only by tenantKey() in src/tenant-context.ts.
			// Its own namespace, learn-mcp-step-21-settings.
			// `cf dev` and the tests use a local KV store, not this namespace.
			SETTINGS_CACHE: bindings.kv({
				id: env.kv,
			}),

			// The PRODUCER side of the CSV import queue: start_csv_import puts small
			// batches of lines on it and answers at once. A queue has ONE consumer,
			// so its name carries the step number.
			CSV_IMPORTS: bindings.queue({ name: `${env.worker}-csv-imports` }),

			// The purchase-order Workflow (src/po-workflow.ts), one run per order. The
			// class lives in this Worker and is declared under `exports` below.
			PO_WORKFLOW: bindings.workflow({
				name: `${env.worker}-purchase-order`,
				worker: env.worker,
				exportName: "PurchaseOrderWorkflow",
			}),
		},
		// The CONSUMER side: Cloudflare calls this Worker's queue() handler
		// (src/index.ts) with batches from the queue.
		triggers: [
			triggers.queue({
				name: `${env.worker}-csv-imports`,
				maxBatchSize: 5,
				maxBatchTimeout: 2,
				// Neon asleep or a dropped connection: try again, then give up into the
				// dead-letter queue, whose consumer reports the lines as failed.
				maxRetries: 3,
				retryDelay: 30,
				// Few at once, so a big file never uses up Neon's connections.
				maxConcurrency: 2,
				deadLetterQueue: `${env.worker}-csv-imports-dlq`,
			}),
			triggers.queue({
				name: `${env.worker}-csv-imports-dlq`,
				maxBatchSize: 5,
				maxBatchTimeout: 5,
				maxRetries: 10,
				retryDelay: 300,
				maxConcurrency: 1,
			}),
		],
		exports: {
			PurchaseOrderWorkflow: exports.workflow({ name: `${env.worker}-purchase-order` }),
		},
	},
	};
});
