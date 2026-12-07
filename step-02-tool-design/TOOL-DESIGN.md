# Tool design: a bad tool versus a good one

The model never reads my code. It decides which tool to call, and with what arguments, only from each tool's **name**, **description**, **input schema** and **annotations**. This page compares a deliberately bad tool, `save` in [`src/bad-tool.ts`](src/bad-tool.ts), with the real `create_note` in [`src/index.ts`](src/index.ts). Both store a note in the same KV namespace. The bad one is never registered on the server.

## Side by side

| | Bad: `save` | Good: `create_note` |
| --- | --- | --- |
| **Name** | `save`: save what? It competes with any tool that saves anything, and it doesn't contain the user's word "note". | `create_note`: says the action and the thing. Clients that search tool names by the user's words find it. |
| **Description** | None. The model has to guess from the name. | Says what it saves (a call summary, a meeting outcome, a follow-up), when to use it ("note, record, log or remember something about a customer"), and what it doesn't do ("never changes an existing one"). |
| **Input schema** | `data: string` (any length, any shape) and `type: string` (any text). | `title` (1 to 120 characters), `body` (1 to 2,000), `tag` (one of five values, default `other`) and an optional `account`. Each field has a `.describe()` with an example. |
| **Bad input** | Accepted. A 5 MB string, `"type": "URGENT!!"` or an empty note are all saved. | Rejected before the code runs, with a message that says how to fix it ("use other if none fits"). |
| **Result** | The text `ok`. | A one-line summary plus `structuredContent` with the full note, including its new ID. |
| **Annotations** | None, so hosts must assume the worst. | `readOnlyHint: false`, `destructiveHint: false`, `idempotentHint: false`, `openWorldHint: false`. |
| **Errors** | A KV failure throws, and the client gets an opaque protocol error. | A clear `isError` result that says the save is unconfirmed and to check with `list_notes` first. |
| **IDs** | `Date.now()`, so two saves in the same millisecond overwrite each other. | `crypto.randomUUID()`. |

## Why the good version gets called correctly more often

1. **The model can find it.** "Remember that Ali wants samples" shares words with "create_note … note, record, log or remember". It shares nothing with a bare `save`, and some clients (claude.ai among them) only show the model tools whose name and description match the request.
2. **The model knows when *not* to use it.** Without a description, `save` looks right for "save this as a PDF" or "save my settings" too. The good description limits it to customer notes.
3. **The model fills in the right arguments.** A field called `data` gives no clue what goes in it, so each call packs the note differently. `title`, `body` and `tag` with examples and a fixed list of tags produce the same shape every time, which later search and filtering depend on.
4. **Mistakes come back as instructions.** When the model gets an argument wrong, the schema error tells it exactly what to change, so the retry works. The bad tool either saves the mistake silently or throws something the model can't act on.
5. **The model can carry on.** The returned ID lets it answer "show me that note" or "delete it" straight away. After `ok`, it has to list everything and guess.
6. **The host can protect the user.** Annotations tell ChatGPT and Claude that this tool writes, so they can ask first. With no annotations, the host has nothing to base that choice on.

## What to try

To see what the model sees, temporarily add `registerBadSaveTool(server, env.NOTES)` (imported from `./bad-tool`) to `createServer`, run `npm run dev`, and list the tools with the MCP Inspector:

```powershell
npx @modelcontextprotocol/inspector --cli http://localhost:8787/mcp --method tools/list
```

Read `save` and `create_note` one after the other, as if you were the model, and ask which one you would pick for "Note that Karachi Foods wants the spring price list by Friday". Then remove the call again before you commit, so `save` is never deployed.
