-- Step 18, R2: a destructive tool runs only after the signed-in user presses
-- Approve on a page the server shows (src/confirm.ts). One row per request.
-- The row is written by the first call, approved_at is set only by the page
-- (a POST that carries the user's session cookie), and used_at is set once,
-- when the tool consumes the approval. Nothing here is a secret.
CREATE TABLE IF NOT EXISTS tool_approvals (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  tool TEXT NOT NULL,
  args_hash TEXT NOT NULL,
  summary TEXT NOT NULL,
  created_at INTEGER NOT NULL DEFAULT (unixepoch() * 1000),
  expires_at INTEGER NOT NULL,
  approved_at INTEGER,
  used_at INTEGER
);
