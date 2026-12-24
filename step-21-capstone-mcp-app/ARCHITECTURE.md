# Architecture: the server's boundaries

When coding agents write most of the code, nobody reads every line, so these rules govern the shape of the server instead (book lesson 15.10). `scripts/check-architecture.sh` checks each rule that a text search can check, and CI runs it on every push. A change that crosses a boundary fails the check, even when every test passes.

The rules are Asad's decisions from steps 17 and 18. This is a new product, so in its first commit they were fitted to its files, never loosened: exceptions for files that no longer exist are gone, B2 (Durable Objects) went with the last Durable Object, and D2 and E now cover every tool file. An agent may propose a change to a rule, but a rule and the code it governs are never changed in the same commit.

## A. The tenant transaction (decided 21 December 2026)

Only one module opens a tenant transaction and sets `app.tenant_id`: **`src/tenant.ts`** (`setTenant` and `inTenantTransaction`). It uses `set_config('app.tenant_id', $1, true)`, which is local to the transaction and disappears at `COMMIT` or `ROLLBACK`, so a pooled connection never carries one company into another's queries.

| Rule | What it means | Allowed exceptions, by name |
| --- | --- | --- |
| **A1** | No file but `src/tenant.ts` calls `set_config`. | none |
| **A2** | No file but `src/tenant.ts` runs `SET LOCAL`, except the named setting in the named file. These change how Postgres plans or which role runs a query; none of them sets a company. | none |
| **A3** | Tools reach the database only through `forTenant` (and `forEnvelope`, for queue and Workflow work) in `src/db.ts`. So in `src/`, only `src/db.ts` imports `src/tenant.ts`. `src/db.ts` calls `inTenantTransaction`; it never writes `set_config` itself (A1). | Outside `src/`, these import it on purpose: the seed and owner scripts `scripts/seed.ts`, `scripts/tenant-registry.ts` (`npm run db:set-tier`, added 21 December 2026 by Asad's decision); and the tests in `test/`, which read data back as the owner to prove what a tool changed. |
| **A4** | In `src/`, no file but `src/tenant.ts` opens or ends a transaction (`BEGIN`, `START TRANSACTION`, `COMMIT`, a plain `ROLLBACK`). A `SAVEPOINT` inside the open transaction is fine. | none in `src/`. The Node scripts in `scripts/` run their own owner transactions and are not checked by A4. |

## B to E (decided 21 December 2026)

| Rule | What it means | Allowed files |
| --- | --- | --- |
| **B1** | Names that start with the company (`org:<orgId>:...`) for KV keys, caches and logs are built only by the tenant helpers. No other file writes `org:` in a string. | `src/tenant-context.ts` (`tenantKey`) |
| **B3** | A KV key is never written as a literal; it comes from `tenantKey`. | `src/company.ts` uses it today |
| **C** | A secret is read from `env` only by its named module. | `BETTER_AUTH_SECRET`: `src/auth.ts` (Better Auth). `REQUEST_STATE_KEY`: `src/confirm.ts` |
| **D1** | Only `src/db.ts` imports the database driver `pg` as a value, so it alone opens connections. Other `src/` modules may import its types (`import type { Client }`) to accept the transaction client `forTenant` hands them. | `src/db.ts` |
| **D2** | The code that faces the model (tools, resources, widgets) never imports `pg` at all, not even its types: it calls the store modules, which run inside `forTenant`. | none: `src/index.ts`, `src/widgets.ts`, `src/tool-kit.ts`, `src/tools-*.ts` and `widgets/`. They name the connection `Db`, a type from `src/db.ts` |
| **E** | No tool input field names a company or a user (`orgId`, `org_id`, `userId`, `companyId`, `tenantId`, `memberId` and the like). The tenant comes only from the verified token. | none (checked in the same files) |
