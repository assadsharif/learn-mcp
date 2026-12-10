// Used ONLY by Better Auth's CLI to generate the D1 schema:
//   npx auth generate --config scripts/auth-schema.config.ts --adapter kysely --dialect sqlite
//
// The CLI runs in Node, where src/auth.ts can't load (it reads the Worker's
// env from "cloudflare:workers"). The schema depends only on WHICH plugins
// are on and their schema-related options, so this file lists the same
// plugins with placeholder values.
//
// KEEP IN SYNC with the plugins list in src/auth.ts. If you add a plugin
// there, add it here and generate a new migration.

import { betterAuth } from "better-auth";
import { jwt, organization } from "better-auth/plugins";
import { mcp } from "@better-auth/mcp";
import { cimd } from "@better-auth/cimd";
import { sso } from "@better-auth/sso";
import { DatabaseSync } from "node:sqlite";

export const auth = betterAuth({
  // An EMPTY in-memory SQLite database (same SQL dialect as D1). The CLI
  // compares the plugins' tables with it, so it writes the full schema.
  database: new DatabaseSync(":memory:"),
  baseURL: "http://localhost:8787",
  basePath: "/api/auth",
  secret: "schema-generation-only-not-a-real-secret-000000",
  emailAndPassword: { enabled: true },
  plugins: [
    organization({ creatorRole: "admin" }),
    jwt(),
    mcp({ resource: "http://localhost:8787/mcp", loginPage: "/sign-in", consentPage: "/consent" }),
    cimd({ fetchClientMetadataResource: fetch, metadataProfile: "mcp-2026-07-28" }),
    sso(),
  ],
});
