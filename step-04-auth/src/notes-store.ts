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

// Whose notes: the company and user from the verified token (identity.ts).
// Every function below takes one, so there is no way to touch a note
// without saying whose it is.
export type NoteOwner = { orgId: string; userId: string };

// One key per note, starting with the company, then the user:
//   org:<orgId>:user:<userId>:note:<noteId>
// list_notes asks KV only for keys under the caller's own prefix, and
// get/delete build the key from the caller's prefix too, so another user's
// note ID simply points at a key that doesn't exist for this caller.
const SAFE_ID = /^[A-Za-z0-9_-]+$/;
function ownerPrefix({ orgId, userId }: NoteOwner): string {
  // IDs come from Better Auth, never from tool input, but a ":" would let one
  // prefix reach into another's, so refuse anything unexpected.
  if (!SAFE_ID.test(orgId) || !SAFE_ID.test(userId)) throw new Error("Refusing to build a notes key from an unsafe ID.");
  return `org:${orgId}:user:${userId}:note:`;
}
export const noteKey = (owner: NoteOwner, id: string) => `${ownerPrefix(owner)}${id}`;

export type NewNote = Pick<Note, "title" | "body" | "tag"> & { account?: string | undefined };

export async function createNote(kv: KVNamespace, owner: NoteOwner, input: NewNote): Promise<Note> {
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
  await kv.put(noteKey(owner, note.id), JSON.stringify(note), { metadata: summary });
  return note;
}

// Thrown when a stored value no longer matches NoteSchema (for example after
// a manual edit in the dashboard). The tools turn it into a clear error.
export class DamagedNoteError extends Error {
  constructor(readonly id: string) {
    super(`Note ${id} is stored in a shape this server can't read.`);
  }
}

export async function getNote(kv: KVNamespace, owner: NoteOwner, id: string): Promise<Note | null> {
  const raw = await kv.get(noteKey(owner, id));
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
  owner: NoteOwner,
  limit: number,
  cursor?: string,
): Promise<{ notes: NoteSummary[]; nextCursor?: string }> {
  // A cursor only continues the listing it came from (same prefix), so a
  // cursor from another user's listing can't widen what this caller sees.
  const page = await kv.list<NoteSummary>({ prefix: ownerPrefix(owner), limit, ...(cursor ? { cursor } : {}) });
  const notes = page.keys
    .map((key) => NoteSummarySchema.safeParse(key.metadata))
    .filter((r) => r.success)
    .map((r) => r.data);
  return page.list_complete ? { notes } : { notes, nextCursor: page.cursor };
}

// Returns the deleted note, or null when there was nothing to delete.
export async function deleteNote(kv: KVNamespace, owner: NoteOwner, id: string): Promise<Note | null> {
  const existing = await getNote(kv, owner, id);
  if (!existing) return null;
  await kv.delete(noteKey(owner, id));
  return existing;
}
