// A DELIBERATELY BAD version of create_note, kept only for comparison in
// TOOL-DESIGN.md. It is never registered on the server: index.ts doesn't
// import this file, so the model can never see or call it.
//
// Everything wrong here is on purpose. Compare it with create_note in index.ts.

import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";

export function registerBadSaveTool(server: McpServer, notes: KVNamespace): void {
  server.registerTool(
    // Vague name: "save" what? It matches almost any request with "save" in it.
    "save",
    {
      // No title, no description, no annotations, no outputSchema.
      inputSchema: z.object({
        // One free-form string for everything: no limits, no hint of the format.
        data: z.string(),
        // Free text where a fixed list belongs: "Call", "call", "phone" all pass.
        type: z.string().optional(),
      }),
    },
    async ({ data, type }) => {
      const id = String(Date.now()); // Two saves in the same millisecond collide.
      // No size check, no error handling: a KV failure throws an opaque error.
      await notes.put(id, JSON.stringify({ data, type }));
      // A bare "ok": the model never learns the new note's ID.
      return { content: [{ type: "text", text: "ok" }] };
    },
  );
}
