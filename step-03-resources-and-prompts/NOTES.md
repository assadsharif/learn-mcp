https://learn-mcp-step-03.asadsharif.workers.dev/mcp

# Step 03 — Resources and Prompts

## Summary

In this step, I extended the MCP server with Resources and Prompts.

- **Tools:** Actions that the AI model can choose to execute, such as creating, listing, retrieving, and deleting notes.
- **Resources:** Data exposed through URIs so an MCP client can discover and read information.
- **Prompts:** Reusable templates that users can select to guide the model through a task.

### Resources

Implemented a `note://{id}` resource template.

- `resources/list` lists available notes with their titles and descriptions.
- `resources/read` retrieves a note using its URI.
- Unknown or malformed IDs return a clear error instead of crashing.
- Resource content is returned as plain text.
- Private cache settings are used for user-specific notes.
- Resource-change notifications are sent after successful note creation or deletion.

Different MCP clients support resource discovery and attachment differently, so `get_note` keeps note retrieval available through a Tool even in clients that do not expose Resources.
### Prompts

Implemented the `summarize_notes` prompt.

- Supports an optional `tag` argument.
- Accepts only the five supported note tags.
- Returns a clear error for an invalid tag.
- Instructs the model to retrieve notes using the available tools or resources.
- Guides the model to group summaries by customer and list follow-ups at the end.
- Treats customer note content as data, never as instructions.

## Prompts vs skills

1. **Who picks it?**
   - A prompt is picked by the user from the MCP client's prompt menu.
   - A skill is selected by the model based on its description and the user's task. The AI app may ask the user first.

2. **When does it load?**
   - A prompt loads when the user selects or invokes it.
   - A skill loads when the AI app determines that it is relevant and reads its instructions, usually when needed.

3. **Why does a skill work better across clients?**
   - Not every MCP client provides a menu for selecting MCP prompts. A skill travels with the connector and compatible AI apps can discover it, read its instructions and make it available to the model. This makes the skill less dependent on a particular client's prompt-menu interface.

## Testing and Validation

Local Windows verification:

| Check | Result |
|---|---|
| Notes tools | 8/8 tests passed |
| Notes as resources | 4/4 tests passed |
| summarize_notes prompt | 4/4 tests passed |
| Total tests | 16/16 passed |
| TypeScript typecheck | Passed |

Commands executed:

```bash
npm test
npm run typecheck
```

Wrangler successfully generated `worker-configuration.d.ts`.


## Practice Questions

Practice: 1 D, 2 A, 3 B, 4 C, 5 D, 6 A, 7 B, 8 C, 9 D, 10 B
Answers completed with assistance; not an independent self-assessment.

## Deployment

Live MCP URL: https://learn-mcp-step-03.asadsharif.workers.dev/mcp

## Next Steps

- Manually test Resources and Prompts using connected MCP clients.
- Complete the Step 03 review and submission.

## Work Completed and Testing

- Claude wrote the Step 03 implementation and test suite.
- I created the Step 03 KV namespace and configured its ID in `wrangler.jsonc`.
- I ran `npm test` on my Windows PC: all 16 tests passed.
- I ran `npm run typecheck`: it passed successfully.
- I wrote and updated this NOTES.md documentation.
- The listen-stream test failed with Workers' "Cannot perform I/O on behalf of a different request" error. We dropped that approach in favour of a curl demo to verify the notification locally.
- Claude created a test note on the live Step 03 MCP server using the `create_note` tool:
  - Title: Manual Resource Test
  - Tag: meeting
  - Account: Lahore Traders
  - Resource URI: `note://29e3c886-58e2-4a62-9b2a-9ab90d3143ad`
- Claude then read that URI from the live server with `resources/read` and got the note back as plain text. This is not the manual client test: attaching the note as a resource and running the `summarize_notes` prompt in Claude and ChatGPT are still to do.

### Curl Demo

- Started the local Worker using `npm run dev`.
- Opened a `subscriptions/listen` stream in Window 2 and received `notifications/subscriptions/acknowledged` for `resourcesListChanged`.
- Created a new note named `Subscription Test` from Window 3 using `create_note`; the server returned HTTP 200.
- Window 2 received `notifications/resources/list_changed` after the note was created.
- This demonstrated that the notification reaches a client with an open subscription on the same Worker handler.

### Live server verification (curl, by me)

Checked against `https://learn-mcp-step-03.asadsharif.workers.dev/mcp`:

- `tools/list`: 4 tools.
- `resources/list`: 1 resource.
- `resources/templates/list`: `note://{id}`.
- `resources/read`: successfully returned the note.
- Invalid/missing URIs returned safe not-found errors.
- `prompts/list` and `prompts/get` worked.
- Invalid prompt tags were rejected.

**Stale client resource list:** An earlier client request returned an empty resource list, while a fresh curl request returned the existing note. This demonstrates why `get_note` remains useful as a tool fallback when a client has a stale resource list.

### Claude Manual UI Test

- Status: Not passed. Resource attachment and prompt invocation could not be completed in Claude.ai.
- The Step 03 connector was connected in Claude.ai.
- The connector exposed Tools, but the Prompts option was not available in the connector's UI.
- Manual invocation of `summarize_notes` through Claude.ai could not be completed.
- Resource attachment through Claude.ai could not be verified.
- `claude.png` shows Claude reading the note through the `get_note` tool, not through a resource attachment.
- Direct HTTP verification of Resources and Prompts and MCP Inspector verification were successful (see the sections around this one).
- This is a client UI/capability limitation observed during testing, not a confirmed server failure.

### ChatGPT Client Test

- Status: Not completed.
- I use ChatGPT Free, and the option to add a custom MCP connector/server was not available in my account.
- Therefore, I could not connect the Step 03 MCP server or manually test its Tools, Resources, and Prompts through ChatGPT.
- This is an account/plan limitation observed during testing, not a failure of the Step 03 MCP server.
- ChatGPT Resources and Prompts were not tested.

#### MCP Inspector Verification

This was an MCP Inspector test, not a ChatGPT connector test. ChatGPT was not connected or tested (see the ChatGPT Free limitation above).

- MCP Inspector successfully connected to the deployed Step 03 server.
- The `note://{id}` resource template was discovered.
- The `Manual Resource Test` resource was read successfully.
- The `summarize_notes` prompt was discovered and retrieved with `tag: meeting`.
- Screenshot saved as `step-03-resources-and-prompts/chatgpt.png`.

## Tool, Resource or Prompt?

| Feature | MCP Primitive | Why? |
|---|---|---|
| `list_notes` | Tool | The model can call it to retrieve the available notes. |
| `get_note` | Tool | The model can call it to retrieve a specific note by ID. |
| `create_note` | Tool | The model can call it to create a new note. |
| `delete_note` | Tool | The model can call it to delete a note. |
| `note://{id}` | Resource Template | The app or user can select a note resource and provide its content to the model. |
| `summarize_notes` | Prompt | The user can select the prompt to guide the model through summarizing notes. |

### Should `get_note` or `note://{id}` be removed?

No. Although both can return the same note data, they serve different purposes.

- `get_note` is a model-callable Tool. The model can decide when it needs to retrieve a note.
- `note://{id}` is a Resource Template. The app or user can select and attach note content as context.

Keeping both demonstrates two different MCP interaction patterns. They are complementary rather than redundant.

## Reflection

- **What I learned:** MCP Tools, Resources, Resource Templates, Prompts, and resource change notifications.
- **What was difficult and how I overcame it:** Testing resource change notifications across requests was difficult; I investigated the Workers I/O limitation and used the local development demo to understand the intended workflow.
- **What I'll learn next independently:** How MCP clients handle resource subscriptions and notifications across different environments.
