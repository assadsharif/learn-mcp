// npm run evals
//
// The tool-choice eval (step 18, instruction 4), in two parts:
//
//   Part 1, choice only. Reads the tool definitions from the STAGING
//   server's tools/list, sends each prompt in evals/cases.json to the Claude
//   API with those definitions as plain client tools, and reads which tool
//   and arguments the model chose. Nothing is ever executed: the tool_use
//   blocks are scored and thrown away.
//   Part 2, read-only cases only, with the staging server attached through
//   the Claude API's MCP connector, which REALLY runs what the model calls.
//   So the toolset enables only tools whose readOnlyHint is true, and write
//   tools can't run even if the model asks for one. The connector returns no
//   widgets: those are checked in the manual pass (evals/manual-pass.md).
//
// Writes evals/results/automated-<cases file>-<date>.md. Each run costs a little (two
// calls per read-only case, one per other case).
//
// Needs, in the git-ignored .dev.vars.evals (see .dev.vars.example):
//   ANTHROPIC_API_KEY  a Claude API key
//   EVAL_MCP_URL       the staging server's /mcp URL
//   EVAL_MCP_TOKEN     a staging access token for a test account
// With no key it stops with a message and changes nothing: on the
// zero-cost path (docs/quratulain-zero-cost-ai-workflow.md) the manual pass
// is the eval.
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { basename } from "node:path";
import Anthropic from "@anthropic-ai/sdk";
import { type EvalCase, readCases } from "./evals/cases.ts";
import { type CaseResult, resultsTable, scoreCase, type ToolCall } from "./evals/score.ts";

const ENV_FILE = ".dev.vars.evals";
const MODEL = "claude-opus-5-5";
const MCP_SERVER = "stockroom";
// The system prompt every case shares, so only the user's words change.
const SYSTEM =
  "You are the sales assistant inside Stockroom, back-office software for a small distributor. " +
  "The user works at the company. When a tool fits the request, call it; if none fits, say so.";

function fail(message: string): never {
  console.error(message);
  process.exit(1);
}

if (existsSync(ENV_FILE)) process.loadEnvFile(ENV_FILE);
const apiKey = process.env.ANTHROPIC_API_KEY;
if (!apiKey) {
  // Not an error: the automated eval is optional, and costs money.
  console.log(
    `No ANTHROPIC_API_KEY in ${ENV_FILE}, so the automated eval did not run and nothing was spent.\n` +
      "On the zero-cost path (docs/quratulain-zero-cost-ai-workflow.md) the eval is the manual pass:\n" +
      "follow evals/manual-pass.md in claude.ai or Claude Desktop, and in ChatGPT.\n" +
      `To run this script later, copy the evals lines from .dev.vars.example into ${ENV_FILE} and fill them in.`,
  );
  process.exit(0);
}
const mcpUrl = process.env.EVAL_MCP_URL ?? fail(`EVAL_MCP_URL is missing from ${ENV_FILE}: the staging server's /mcp URL.`);
const mcpToken = process.env.EVAL_MCP_TOKEN ?? fail(`EVAL_MCP_TOKEN is missing from ${ENV_FILE}: a staging access token.`);

type ListedTool = {
  name: string;
  description?: string;
  inputSchema: Record<string, unknown>;
  annotations?: { readOnlyHint?: boolean };
};

// One tools/list call to the staging server, as a real 2026-07-28 client
// sends it. The answer may come as JSON or as one server-sent event.
async function listTools(): Promise<ListedTool[]> {
  const response = await fetch(mcpUrl, {
    method: "POST",
    headers: {
      authorization: `Bearer ${mcpToken}`,
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      "mcp-protocol-version": "2026-07-28",
      "mcp-method": "tools/list",
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/list",
      params: { _meta: { "io.modelcontextprotocol/protocolVersion": "2026-07-28", "io.modelcontextprotocol/clientCapabilities": {} } },
    }),
  });
  if (!response.ok) fail(`tools/list on ${mcpUrl} answered ${response.status}. Is the token still valid?`);
  const text = await response.text();
  const json = text.trimStart().startsWith("{") ? text : (text.split("\n").find((l) => l.startsWith("data:"))?.slice(5) ?? "{}");
  const tools = (JSON.parse(json) as { result?: { tools?: ListedTool[] } }).result?.tools;
  if (!tools?.length) fail("tools/list returned no tools.");
  return tools;
}

const client = new Anthropic({ apiKey });

// Both parts use the beta endpoint for server-side fallbacks: if the model
// declines a prompt, the API retries it on a fallback model in the same call,
// and the case is still scored on what was chosen.
const FALLBACK_BETA = "server-side-fallback-2026-07-01";

function callsIn(content: Anthropic.Beta.BetaContentBlock[], type: "tool_use" | "mcp_tool_use"): ToolCall[] {
  return content.flatMap((b) => (b.type === type ? [{ name: b.name, input: (b.input ?? {}) as Record<string, unknown> }] : []));
}

async function choiceOnly(c: EvalCase, tools: Anthropic.Beta.BetaTool[]): Promise<CaseResult> {
  const response = await client.beta.messages.create({
    model: MODEL,
    max_tokens: 4096,
    betas: [FALLBACK_BETA],
    fallbacks: "default",
    output_config: { effort: "medium" },
    system: SYSTEM,
    // auto, not a forced tool: forced tool_choice is a 400 on this model, and
    // the point is to see what the model picks by itself.
    tool_choice: { type: "auto" },
    tools,
    messages: [{ role: "user", content: c.prompt }],
  });
  return scoreCase(c, callsIn(response.content, "tool_use"));
}

async function withConnector(c: EvalCase, readOnlyTools: string[]): Promise<CaseResult> {
  const response = await client.beta.messages.create({
    model: MODEL,
    max_tokens: 4096,
    betas: ["mcp-client-2025-11-20", FALLBACK_BETA],
    fallbacks: "default",
    output_config: { effort: "medium" },
    system: SYSTEM,
    mcp_servers: [{ type: "url", url: mcpUrl, name: MCP_SERVER, authorization_token: mcpToken }],
    tools: [
      {
        type: "mcp_toolset",
        mcp_server_name: MCP_SERVER,
        // Everything off, then only the read-only tools on: the connector
        // really executes calls, so a write tool must not be reachable.
        default_config: { enabled: false },
        configs: Object.fromEntries(readOnlyTools.map((name) => [name, { enabled: true }])),
      },
    ],
    messages: [{ role: "user", content: c.prompt }],
  });
  return scoreCase(c, callsIn(response.content, "mcp_tool_use"));
}

// `npm run evals` runs the 30 cases of step 17; `npm run evals:dashboard` the
// 20 of step 20.
const casesFile = process.argv[2] ?? "evals/cases.json";
const cases = readCases(casesFile);
const listed = await listTools();
const tools: Anthropic.Beta.BetaTool[] = listed.map((t) => ({
  name: t.name,
  description: t.description ?? "",
  input_schema: t.inputSchema as Anthropic.Beta.BetaTool.InputSchema,
}));
const readOnlyTools = listed.filter((t) => t.annotations?.readOnlyHint === true).map((t) => t.name);

// A case naming a tool the server doesn't list is a broken case, not a model failure.
const unknown = cases.filter((c) => !listed.some((t) => t.name === c.expectedTool)).map((c) => `${c.id} (${c.expectedTool})`);
if (unknown.length) fail(`These cases expect tools the server doesn't list: ${unknown.join(", ")}`);

console.log(`Part 1: ${cases.length} cases, choice only (nothing runs).`);
const part1: CaseResult[] = [];
for (const c of cases) {
  part1.push(await choiceOnly(c, tools));
  process.stdout.write(".");
}
const readOnlyCases = cases.filter((c) => c.readOnly);
console.log(`\nPart 2: ${readOnlyCases.length} read-only cases through the MCP connector.`);
const part2: CaseResult[] = [];
for (const c of readOnlyCases) {
  part2.push(await withConnector(c, readOnlyTools));
  process.stdout.write(".");
}

const date = new Date().toISOString().slice(0, 10);
const report = [
  `# Automated tool-choice eval, ${date}`,
  "",
  `Model ${MODEL}, ${listed.length} tools from ${new URL(mcpUrl).host}. Widgets are not checked here: see the manual pass.`,
  "",
  resultsTable("Part 1: choice only", part1),
  resultsTable("Part 2: read-only cases through the MCP connector", part2),
].join("\n");
mkdirSync("evals/results", { recursive: true });
const out = `evals/results/automated-${basename(casesFile, ".json")}-${date}.md`;
writeFileSync(out, report);
console.log(`\nWrote ${out}.`);
