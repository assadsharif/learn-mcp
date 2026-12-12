import { bindings, defineConfig } from "cf/config";

// Step 09's Worker, configured for the Cloudflare CLI (cf). `cf dev`,
// `cf deploy`, `cf workers types`, the Vite plugin and the Vitest plugin all
// read this one file. (Copied from step 08, which moved it here from
// wrangler.jsonc with `cf migrate`.)
export default defineConfig({
	worker: {
		// Each step deploys as its own Worker, so earlier steps stay live while they are graded.
		name: "learn-mcp-step-09",
		// The day this step was created, in UTC. No nodejs_compat flag: Node.js
		// compatibility is on by default for dates from 2026-08-04.
		compatibilityDate: "2026-12-12",
		entrypoint: "src/index.ts",
		observability: {
			enabled: true,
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
			BETTER_AUTH_URL: bindings.text("https://learn-mcp-step-09.asadsharif.workers.dev"),
			// SSO_IDP_ORIGINS (step 07, instruction 6): the identity providers a
			// company may link for single sign-on, comma-separated HTTPS origins such
			// as "https://acme.okta.com". Only vetted IdPs go here: Better Auth also
			// trusts these origins for redirects. Empty means SSO is off.
			SSO_IDP_ORIGINS: bindings.text(""),
			// Declared, never valued here: the Worker needs this secret, and its value
			// comes from .dev.vars locally and from the secret you set when deployed.
			BETTER_AUTH_SECRET: bindings.secret(),

			// Better Auth's database: users, sessions, OAuth clients and tokens,
			// companies and memberships. Auth data only; business data goes to Neon.
			// Its own database, learn-mcp-step-09-auth (created by Claude with cf after your OK).
			// Its migrations are in ./migrations. The CLI config has no
			// migrations folder setting, so the package.json scripts pass it:
			// `cf d1 migrations apply <database-id> --dir migrations` (add
			// --local for the local copy; without it, cf writes to the remote database).
			AUTH_DB: bindings.d1({
				name: "learn-mcp-step-09-auth",
				id: "f8583da0-8be2-4bdd-a4e2-b214a742d9cc",
			}),

			// Business data lives in Neon Postgres, reached ONLY through Hyperdrive,
			// as the least-privilege role stockroom_app, with query caching OFF (a
			// cache keyed on the SQL text doesn't know which company asked).
			// Step 09 shares nothing with step 08 (Asad creates these and gives Claude
			// only the ids):
			//   learn-mcp-step-09-prod (ead1aa027924496a914f6e27570c6afe)
			//     -> Neon project learn-mcp-step-05, branch step-09 (made from step-08),
			//     as stockroom_app, caching disabled. The deployed Worker uses this.
			// Created by you, because its request holds a password: see
			// docs/cloudflare-cli-with-your-agent.md (Hyperdrive section).
			// Locally, the dev server never uses the binding's id: it connects straight
			// to step-09-dev with the string in .env
			// (CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE).
			// Never put a dev.connectionString here.
			HYPERDRIVE: bindings.hyperdrive({
				id: "ead1aa027924496a914f6e27570c6afe",
			}),
			// The enterprise tier (TENANCY.md): a company with its own Neon database
			// gets its own binding, named HYPERDRIVE_TENANT_<NAME>. The tenants table
			// (migration 006) says which company uses which; only the tenant router
			// in src/db.ts reads it.
			//   learn-mcp-step-09-enterprise-prod (130c29cbd82b4d8cafafd299fd30676c) -> Neon project
			//     learn-mcp-step-07-enterprise, branch step-09 (made from step-08),
			//     as stockroom_app, caching disabled.
			// Locally, the dev server reads its string from .env:
			// CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE_TENANT_ENTERPRISE
			// (the enterprise project's step-09-dev branch).
			HYPERDRIVE_TENANT_ENTERPRISE: bindings.hyperdrive({
				id: "130c29cbd82b4d8cafafd299fd30676c",
			}),

			// A short-lived copy of each company's settings (step 07, instruction 5).
			// Neon is the source of truth; every key is org:<orgId>:settings, built
			// only by tenantKey() in src/tenant-context.ts.
			// Its own namespace, learn-mcp-step-09-settings (created by Claude with cf after your OK).
			// `cf dev` and the tests use a local KV store, not this namespace.
			SETTINGS_CACHE: bindings.kv({
				id: "841388c748bb40079f440b39fb79898f",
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
		},
	},
});
