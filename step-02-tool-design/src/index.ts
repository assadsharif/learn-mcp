import { env } from "cloudflare:workers";
import { createMcpHandler } from "agents/mcp/server";
import { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import {
  DamagedNoteError,
  NOTE_TAGS,
  NoteSchema,
  NoteSummarySchema,
  createNote,
  deleteNote,
  getNote,
  listNotes,
} from "./notes-store";

// Every tool describes a note ID the same way, so the model learns one rule:
// copy the ID exactly as list_notes or create_note returned it.
// The custom error text is what the model reads when a call is rejected, so
// it says what was wrong AND what to do next.
const noteId = z
  .uuid({ error: "must be a note ID (a UUID, as list_notes returns it); call list_notes to find the right one" })
  .describe("The note's ID, exactly as list_notes or create_note returned it.");

// Annotations are hints the host (Claude, ChatGPT) reads to decide when to
// ask the user first. None of these tools reach outside our own KV store,
// so openWorldHint is false everywhere.
// One way to turn something unexpected (KV briefly unavailable, a damaged
// note) into an error the model can act on, instead of an exception that
// reaches the client as an opaque protocol failure.
function toolError(text: string) {
  return { isError: true, content: [{ type: "text" as const, text }] };
}

function unexpectedError(err: unknown) {
  if (err instanceof DamagedNoteError) {
    return toolError(`${err.message} Tell the user this note can't be opened; other notes are unaffected.`);
  }
  // Log the real cause for us (it shows in Workers logs), but don't leak
  // internals to the model or the user.
  console.error("notes tool failed", err);
  return toolError("The notes store didn't respond. Nothing was changed. Wait a moment and try the same call again.");
}

const READ_ONLY = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };

// The factory. The handler calls it once for EVERY request, so each request
// gets its own fresh McpServer. The notes live in KV (env.NOTES), which every
// copy of the Worker can read, never in a variable here.
function createServer(): McpServer {
  const server = new McpServer({ name: "learn-mcp-step-02", version: "1.0.0" });

  server.registerTool(
    "list_notes",
    {
      title: "List account notes",
      // Says what it returns, what it leaves out, and which sibling to use instead.
      description:
        "List the sales rep's saved account notes as short summaries (ID, title, tag, customer account, date), without the note text. Use this to browse or find notes, or to look up a note's ID. To read one note's full text, call get_note with its ID.",
      inputSchema: z.object({
        limit: z
          .number()
          .int()
          .min(1)
          .max(50)
          .default(20)
          .describe("How many notes to return in this page, 1 to 50. Defaults to 20."),
        cursor: z
          .string()
          .max(1024)
          .optional()
          .describe(
            "Leave this out for the first page. For the next page, pass the nextCursor from the previous list_notes result.",
          ),
      }),
      // The shape of structuredContent. The SDK checks every result against it.
      outputSchema: z.object({
        notes: z.array(NoteSummarySchema),
        nextCursor: z.string().optional(),
      }),
      annotations: READ_ONLY,
    },
    async ({ limit, cursor }) => {
      let page;
      try {
        page = await listNotes(env.NOTES, limit, cursor);
      } catch (err) {
        if (cursor) {
          return toolError("That cursor is not valid or has expired. Call list_notes again without a cursor to start from the first page.");
        }
        return unexpectedError(err);
      }
      const { notes, nextCursor } = page;
      // An empty page after a cursor is not "no notes": say so, so the model
      // doesn't tell the user their notes are gone.
      if (cursor && notes.length === 0) {
        return {
          content: [{ type: "text", text: "No more notes after this point. To start over, call list_notes without a cursor." }],
          structuredContent: { notes },
        };
      }
      const lines = notes.map(
        (n) => `- ${n.title} [${n.tag}]${n.account ? ` (${n.account})` : ""}, id ${n.id}, ${n.createdAt}`,
      );
      const text =
        notes.length === 0
          ? "There are no notes yet."
          : `${notes.length} note(s):\n${lines.join("\n")}` +
            (nextCursor ? `\nMore notes exist: call list_notes again with cursor "${nextCursor}".` : "");
      // Structured content for code (and, from step 9, widgets); the text is for the model and the user.
      return {
        content: [{ type: "text", text }],
        structuredContent: nextCursor ? { notes, nextCursor } : { notes },
      };
    },
  );

  server.registerTool(
    "get_note",
    {
      title: "Read one account note",
      description:
        "Read one account note in full, including its text, by its ID. Use this when the user wants the details of a specific note. If you don't have the ID, call list_notes first to find it.",
      inputSchema: z.object({ id: noteId }),
      outputSchema: NoteSchema,
      annotations: READ_ONLY,
    },
    async ({ id }) => {
      let note;
      try {
        note = await getNote(env.NOTES, id);
      } catch (err) {
        return unexpectedError(err);
      }
      if (!note) {
        return toolError(`No note has ID ${id}. It may have been deleted, or the ID was mistyped. Call list_notes to find the right ID.`);
      }
      const text = `${note.title} [${note.tag}]${note.account ? ` (${note.account})` : ""}, ${note.createdAt}\n\n${note.body}`;
      return { content: [{ type: "text", text }], structuredContent: note };
    },
  );

  server.registerTool(
    "create_note",
    {
      title: "Save an account note",
      description:
        "Save a new account note for the sales rep, such as a call summary, a meeting outcome or a follow-up to remember. Use this when the user asks to note, record, log or remember something about a customer. Each call creates a new note; it never changes an existing one.",
      inputSchema: z.object({
        title: z
          .string()
          .trim()
          .min(1, { error: "is empty; give the note a short headline" })
          .max(120, { error: "is longer than 120 characters; shorten it and put the detail in body" })
          .describe('A short headline, up to 120 characters, for example "Karachi Foods wants a price list".'),
        body: z
          .string()
          .trim()
          .min(1, { error: "is empty; include the note's text" })
          .max(2000, { error: "is longer than 2,000 characters; shorten it or split it into two notes" })
          .describe("The note's full text, up to 2,000 characters, in the user's own words."),
        tag: z
          .enum(NOTE_TAGS, { error: `must be one of ${NOTE_TAGS.join(", ")}; use other if none fits` })
          .default("other")
          .describe("What kind of note this is: call, meeting, follow_up, order or other. Defaults to other."),
        account: z
          .string()
          .trim()
          .min(1)
          .max(100)
          .optional()
          .describe('The customer the note is about, for example "Karachi Foods". Leave it out if there is none.'),
      }),
      outputSchema: NoteSchema,
      // It writes, but only adds: nothing existing is lost. Not idempotent,
      // because calling it twice saves two notes.
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async (input) => {
      let note;
      try {
        note = await createNote(env.NOTES, input);
      } catch (err) {
        // A failed write can't promise "nothing changed": KV may have saved the
        // note before the error. So the model checks first instead of retrying
        // blindly and saving the same note twice.
        console.error("create_note failed", err);
        return toolError(
          "The notes store didn't confirm the save, so the note may or may not exist. Call list_notes to check before trying create_note again.",
        );
      }
      return {
        content: [{ type: "text", text: `Saved note "${note.title}" with ID ${note.id}.` }],
        // The full note, including the new ID the model needs for follow-up calls.
        structuredContent: note,
      };
    },
  );

  server.registerTool(
    "delete_note",
    {
      title: "Delete an account note",
      description:
        "Permanently delete one account note by its ID. Use this only when the user asks to delete or remove a specific note. If you don't have the ID, call list_notes first to find it.",
      inputSchema: z.object({ id: noteId }),
      outputSchema: z.object({ deleted: z.literal(true), id: z.uuid(), title: z.string() }),
      // Destructive: the note is gone for good, so hosts should ask first.
      // Idempotent: deleting the same ID twice leaves the store the same as
      // deleting it once (the second call just reports nothing was there).
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    },
    async ({ id }) => {
      let deleted;
      try {
        deleted = await deleteNote(env.NOTES, id);
      } catch (err) {
        return unexpectedError(err);
      }
      if (!deleted) {
        return toolError(`No note has ID ${id}, so nothing was deleted. It may already be gone. Call list_notes to check.`);
      }
      return {
        content: [{ type: "text", text: `Deleted note "${deleted.title}" (ID ${id}).` }],
        structuredContent: { deleted: true, id, title: deleted.title },
      };
    },
  );

  return server;
}

// Created once, when the Worker starts. That is safe because it holds only
// the recipe (the factory), never data from a request.
const handler = createMcpHandler(createServer, { route: "/mcp" });

export default {
  fetch(request, env, ctx) {
    return handler(request, env, ctx);
  },
} satisfies ExportedHandler<Env>;
