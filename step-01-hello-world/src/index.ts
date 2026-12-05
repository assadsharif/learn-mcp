import { createMcpHandler } from "agents/mcp/server";
import { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";

// The factory. The handler calls it once for EVERY request, so each request
// gets its own fresh McpServer and nothing is shared between requests.
function createServer(): McpServer {
  const server = new McpServer({ name: "learn-mcp-step-01", version: "1.0.0" });

  server.registerTool(
    "greet",
    {
      title: "Greet someone",
      // Descriptions are read by the model, so say what the tool does AND when to use it.
      description:
        "Return a short, friendly greeting for one person by name. Use this when the user asks you to greet, welcome or say hello to someone.",
      inputSchema: z.object({
        name: z
          .string()
          .trim()
          .min(1)
          .max(100)
          .describe("The name of the person to greet, for example \"Ayesha\"."),
      }),
      outputSchema: z.object({ greeting: z.string() }),
      // Tells clients this tool only reads: it changes nothing anywhere.
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ name }) => {
      const greeting = `Hello, ${name}! Welcome to Stockroom's MCP server.`;
      // Structured content for programs, plus a short text summary for the model.
      return {
        content: [{ type: "text", text: greeting }],
        structuredContent: { greeting },
      };
    },
  );

  server.registerTool(
    "get_time",
    {
      title: "Get the current time",
      description:
        "Return the current date and time, optionally in a given time zone. Use this when the user asks what time or date it is, here or in a city or region. If no timezone is given, the time is in UTC.",
      inputSchema: z.object({
        timezone: z
          .string()
          .max(64)
          .optional()
          .describe(
            "An IANA time zone name such as \"Asia/Karachi\", \"Europe/London\" or \"America/New_York\". Leave it out for UTC.",
          ),
      }),
      outputSchema: z.object({
        timezone: z.string(),
        localTime: z.string(),
        isoUtc: z.string(),
      }),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ timezone }) => {
      const zone = timezone ?? "UTC";
      const now = new Date();
      let localTime: string;
      try {
        localTime = new Intl.DateTimeFormat("en-GB", {
          timeZone: zone,
          dateStyle: "full",
          timeStyle: "long",
        }).format(now);
      } catch {
        // An unknown zone throws a RangeError. Return a clear, recoverable error
        // so the model can fix the input and try again, instead of a crash.
        return {
          isError: true,
          content: [
            {
              type: "text",
              text: `"${zone}" is not a valid IANA time zone. Use a name like "Asia/Karachi" or "Europe/London", or leave timezone out for UTC.`,
            },
          ],
        };
      }
      const result = { timezone: zone, localTime, isoUtc: now.toISOString() };
      return {
        // The formatted time already ends with the zone's short name (e.g. "GMT+5"
        // or "UTC"), so the summary adds the IANA name only when one was given.
        content: [
          { type: "text", text: timezone ? `It is ${localTime} (${zone}).` : `It is ${localTime}.` },
        ],
        structuredContent: result,
      };
    },
  );

  return server;
}

// The handler is created once, when the Worker starts. That is safe because it
// holds only the recipe (the factory), never data from a request.
const handler = createMcpHandler(createServer, { route: "/mcp" });

export default {
  fetch(request, env, ctx) {
    return handler(request, env, ctx);
  },
} satisfies ExportedHandler<Env>;
