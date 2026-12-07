// Everything that touches Workers KV lives here, so the tools in index.ts
// never build keys or parse stored JSON themselves.
//
// Why KV and not a variable in memory: Cloudflare runs many copies of this
// Worker in many places, and any copy can answer the next call. A note kept
// in one copy's memory is missing in every other copy, and it vanishes when
// that copy is restarted. KV is a store that every copy can read.

import { z } from "zod";

// The kinds of note a sales rep writes. An enum stops the model from
// inventing a new tag on every call ("Call", "phone call", "called").
export const NOTE_TAGS = ["call", "meeting", "follow_up", "order", "other"] as const;

export const NoteSchema = z.object({
  id: z.uuid(),
  title: z.string(),
  body: z.string(),
  tag: z.enum(NOTE_TAGS),
  account: z.string().optional(),
  createdAt: z.iso.datetime(),
});
export type Note = z.infer<typeof NoteSchema>;

// What list_notes returns for each note: everything except the body, so a
// long list stays small. get_note fetches one note's full text.
export const NoteSummarySchema = NoteSchema.omit({ body: true });
export type NoteSummary = z.infer<typeof NoteSummarySchema>;

// One key per note. The prefix lets list_notes ask KV for notes only.
const PREFIX = "note:";
const keyFor = (id: string) => `${PREFIX}${id}`;

export type NewNote = Pick<Note, "title" | "body" | "tag"> & { account?: string | undefined };

export async function createNote(kv: KVNamespace, input: NewNote): Promise<Note> {
  const note: Note = {
    id: crypto.randomUUID(),
    title: input.title,
    body: input.body,
    tag: input.tag,
    ...(input.account ? { account: input.account } : {}),
    createdAt: new Date().toISOString(),
  };
  const { body: _body, ...summary } = note;
  // The summary is also saved as the key's metadata (KV allows 1 KB), so
  // listing notes never has to read every note's full value.
  await kv.put(keyFor(note.id), JSON.stringify(note), { metadata: summary });
  return note;
}

// Thrown when a stored value no longer matches NoteSchema (for example after
// a manual edit in the dashboard). The tools turn it into a clear error.
export class DamagedNoteError extends Error {
  constructor(readonly id: string) {
    super(`Note ${id} is stored in a shape this server can't read.`);
  }
}

export async function getNote(kv: KVNamespace, id: string): Promise<Note | null> {
  const raw = await kv.get(keyFor(id));
  if (raw === null) return null;
  // Check what we stored instead of trusting it blindly.
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new DamagedNoteError(id);
  }
  const result = NoteSchema.safeParse(parsed);
  if (!result.success) throw new DamagedNoteError(id);
  return result.data;
}

export async function listNotes(
  kv: KVNamespace,
  limit: number,
  cursor?: string,
): Promise<{ notes: NoteSummary[]; nextCursor?: string }> {
  const page = await kv.list<NoteSummary>({ prefix: PREFIX, limit, ...(cursor ? { cursor } : {}) });
  const notes = page.keys
    .map((key) => NoteSummarySchema.safeParse(key.metadata))
    .filter((r) => r.success)
    .map((r) => r.data);
  return page.list_complete ? { notes } : { notes, nextCursor: page.cursor };
}

// Returns the deleted note, or null when there was nothing to delete.
export async function deleteNote(kv: KVNamespace, id: string): Promise<Note | null> {
  const existing = await getNote(kv, id);
  if (!existing) return null;
  await kv.delete(keyFor(id));
  return existing;
}
