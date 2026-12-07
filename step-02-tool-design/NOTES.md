**Live MCP URL:**  
https://learn-mcp-step-02.asadsharif.workers.dev/mcp

# Step 02 notes: Tool design

The MCP server provides four tools: `create_note` creates a note, `list_notes` lists all saved notes, `get_note` retrieves a specific note, and `delete_note` permanently deletes a note. Each tool has a separate responsibility to make tool selection clear and predictable, while keeping retrieval and destructive operations distinct.

## Run and test

Run every command from inside `step-02-tool-design/`.

```powershell
npm install
npm run typecheck    # wrangler types && tsc
npm test             # Vitest in the Workers runtime (8 tests)
npm run dev          # local server at http://localhost:8787/mcp
npm run deploy       # wrangler deploy
```

Storage: the notes live in their own Workers KV namespace, bound as `NOTES`. No secrets in this step, so there is no `.dev.vars`.



## Client testing (7 December 2026)

| # | Prompt I typed | Tool Claude picked | Tool ChatGPT picked |
| --- | --- | --- | --- |
| 1 | Remember that Karachi Foods needs the spring price list by Friday 11 December 2026. Mark it as a follow-up. | `create_note` | `create_note` |
| 2 | Log that I had a meeting with Lahore Traders about a bulk rice order. | `create_note` | `create_note` |
| 3 | Show me all my saved notes. | `list_notes` | `list_notes` |
| 4 | Find all notes related to Karachi Foods. | `list_notes` + `get_note` | `list_notes` |
| 5 | Delete the Lahore Traders meeting note permanently. | `list_notes` + `delete_note` | `delete_note` |

- Claude: Connected and tested through the claude.ai custom connector. Screenshot: `claude.png`.
- ChatGPT: Connected and tested through the ChatGPT custom connector. Screenshot: `chatgpt.png`.

**Note about prompt 5:** ChatGPT called `delete_note` directly without calling `list_notes` first because the note ID was already available in the conversation from prompt 2. In a fresh conversation, it would need to call `list_notes` first to find the correct note ID.

## Problems and how I fixed them

- Wrangler added an extra `remote: true` setting to the KV binding. The duplicate setting was removed.
- I initially saved the screenshots inside the `test/` folder. I moved `claude.png` and `chatgpt.png` into the root of `step-02-tool-design/`.
- ChatGPT could directly delete the Lahore Traders note because its ID was available from the earlier conversation. This demonstrated why a fresh conversation may need to list notes before deleting one.

## Who did what

- Claude (in a Claude project thread) proposed the plan, wrote the code, tests and the first draft of `TOOL-DESIGN.md`, ran the type check and tests, and removed the extra `remote: true` KV binding.
- I created the KV namespace, deployed the server, tested it in Claude and ChatGPT, captured and organized the screenshots, reviewed `TOOL-DESIGN.md`, and reviewed and committed the project myself in GitHub Desktop.

## Practice questions

Practice: 1 B, 2 A, 3 C, 4 D, 5 A, 6 B, 7 D, 8 A, 9 C, 10 D (score: 10/10)

## Reflection

- **What I learned:** I learned how to design and implement MCP tools with separate responsibilities for creating, listing, retrieving, and deleting notes.
- **What was hard, and how I got past it:** Wrangler added an extra `remote: true` KV binding. It was removed, and I created the KV namespace and redeployed the server. I also moved the screenshots into the correct folder.
- **What I will learn next on my own:** I want to improve my understanding of MCP tool selection, error handling, and safe execution of destructive operations.
