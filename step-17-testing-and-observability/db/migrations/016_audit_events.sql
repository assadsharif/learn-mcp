-- 016: the audit trail (step 16, risk R10).
--
--   audit_events  one row per tool call that reached its handler: which
--                 company and user, which tool, when, the outcome (ok,
--                 refused or error) and an error code. It holds NO arguments,
--                 no rows, no names, no emails and no secrets, so a row can
--                 be shared with an auditor without a second review.
--
-- Append-only: stockroom_app may INSERT and SELECT, never UPDATE or DELETE, so
-- a tool call can't be rewritten or erased by the Worker.
--
-- Same guard as every company table (migrations 005 to 015): row-level
-- security, forced, with the one tenant_isolation policy, and the company in
-- every row.

CREATE TABLE public.audit_events (
  audit_id  bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  org_id    text NOT NULL CHECK (org_id <> ''),
  user_id   text NOT NULL CHECK (user_id <> ''),
  tool      text NOT NULL CHECK (tool <> '' AND length(tool) <= 100),
  outcome   text NOT NULL CHECK (outcome IN ('ok', 'refused', 'error')),
  code      text NOT NULL DEFAULT 'none' CHECK (length(code) <= 32),
  at        timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX audit_events_org_at ON public.audit_events (org_id, at);

ALTER TABLE public.audit_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.audit_events FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation ON public.audit_events AS PERMISSIVE FOR ALL TO PUBLIC
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

GRANT SELECT, INSERT ON public.audit_events TO stockroom_app;
GRANT USAGE ON SEQUENCE public.audit_events_audit_id_seq TO stockroom_app;

-- TRUNCATE empties a table without looking at a row, so the owner gives it up
-- here, as migrations 005 to 009 do for the company tables.
REVOKE TRUNCATE ON public.audit_events FROM CURRENT_USER;
