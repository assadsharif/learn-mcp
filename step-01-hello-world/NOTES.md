Live MCP URL: https://learn-mcp-step-01.asadsharif.workers.dev/mcp

# Step 01 notes: Hello World MCP server

A minimal remote MCP server on Cloudflare Workers with two read-only tools:

- `greet`: takes a required `name` (1 to 100 characters) and returns a friendly greeting.
- `get_time`: takes an optional IANA `timezone` (for example `Asia/Karachi`) and returns the current time. With no timezone it uses UTC. An unknown zone returns a clear error (`isError: true`) instead of crashing.

## How it is built

- `src/index.ts`: `createMcpHandler` (from `agents/mcp/server`) is created once at module level. It holds only the factory `createServer()`, which builds a fresh `McpServer` (MCP SDK v2, `@modelcontextprotocol/server`) and registers both tools on every request. No request data is kept in module scope.
- `wrangler.jsonc`: Worker `learn-mcp-step-01`, `compatibility_date` 2026-12-05 (UTC), no `nodejs_compat` flag.
- `test/stateless.test.ts`: sends 20 concurrent `greet` calls with different names and checks that each reply greets its own name. Runs in the Workers runtime through `@cloudflare/vitest-plugin`.
- No secrets in this step, so there is no `.dev.vars` or `.dev.vars.example` yet.

## Run, test and deploy

Run every command from inside `step-01-hello-world/`.

```powershell
npm install          # install the pinned dependencies
npm run typecheck    # wrangler types && tsc (type-check only, no output files)
npm test             # Vitest in the Workers runtime
npm run dev          # local server at http://localhost:8787/mcp
npm run deploy       # wrangler deploy (needs `npx wrangler login` first)
```

Inspect the server without any AI app (local or live URL):

```powershell
npx @modelcontextprotocol/inspector --cli http://localhost:8787/mcp --method tools/list
npx @modelcontextprotocol/inspector --cli https://learn-mcp-step-01.asadsharif.workers.dev/mcp --method tools/call --tool-name greet --tool-arg name=Asad
```

Or run `npx @modelcontextprotocol/inspector` for the web UI: transport Streamable HTTP, URL ending in `/mcp`.

## Client testing (5 December 2026)

- Claude (claude.ai): connected as a custom connector with no sign-in. Claude called `greet` with "Asad" and got "Hello, Asad! Welcome to Stockroom's MCP server." Screenshots: `claude.png` (the tool call) and `claude1.png` (prompt and reply).
- ChatGPT: **not tested yet.** My ChatGPT account is on the Free plan, which has no "Add custom MCP server" option under Plugins. I will connect it, add `chatgpt.png` and only then tag `step-01-done`.

## Problems and how I fixed them

- `wrangler dev` and `wrangler types` crashed with an access violation on Windows, even for an empty Worker. Installing the latest Microsoft Visual C++ Redistributable (x64) fixed it.
- An `npm install wrangler` ran in the repo root by mistake and created a root `package.json`. I deleted it, because each step is self-contained.
- The first live request failed with a TLS error because the new `asadsharif.workers.dev` subdomain was still being set up. It worked about 30 seconds later.

## Who did what

- Claude (in a Claude project thread) proposed the plan, wrote the code, config and test, ran the type check, tests and Inspector checks, and drafted these notes.
- I approved the plan, pasted each prompt, answered the check questions, installed the Visual C++ fix, logged in to Wrangler, deployed, connected the Claude connector, took the screenshots, and review and commit everything myself in GitHub Desktop.

## Practice questions

### Practice — Step 01

Practice: I opened the answers before answering, so no score this time. I will complete this exercise properly from Step 02.

### My concept notes

**1. Where is the Worker name configured?**

In `wrangler.jsonc`, under the `name` property.

**2. Why should every bootcamp step have a unique Worker name?**

To prevent deploying a new step over an existing Worker.

**3. Which method registers an MCP tool?**

`server.registerTool()`.

**4. Why does a tool need a description?**

It helps the AI model understand what the tool does and when to use it.

**5. What happens if the `greet` tool receives no required `name`?**

Zod input validation rejects the invalid input before the handler executes.

**6. What is `inputSchema` used for?**

It defines and validates the expected tool input.

**7. What is MCP Inspector used for?**

To independently inspect and test an MCP server, its tools and protocol communication.

**8. Why create a new `McpServer` for each request?**

To keep request-specific state isolated and avoid sharing mutable server state across requests.

**9. What is the risk of keeping request-specific data at module scope?**

Concurrent requests may access shared data and interfere with one another.

**10. Why will Step 04 need authentication and authorization?**

Because private notes must only be accessible to authorized users.

## Reflection

- **What I learned**
  - I learned how to build, test and deploy a remote MCP server using Cloudflare Workers.
  - I understood why creating a fresh `McpServer` per request helps isolate concurrent requests.
  - I learned how to connect and test the server using Claude.

- **What was hard and how I got past it**
  - PowerShell did not support `&&` in my terminal, so I ran commands separately.
  - Wrangler initially crashed because the Microsoft Visual C++ Redistributable was outdated. Installing it fixed the issue.
  - I learned to use the `/mcp` endpoint instead of opening the root URL.

- **What I will learn next on my own**
  - I will learn more about MCP transports, tool schemas, authentication and authorization.
  - I will practice testing concurrent requests and improving error handling.
