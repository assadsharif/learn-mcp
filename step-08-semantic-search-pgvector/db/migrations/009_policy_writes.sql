-- 009: let the Worker replace a company's policy documents (step 08,
-- instruction 6: the admin-only add_policy_document tool).
--
-- Migration 008 gave stockroom_app only SELECT on the policy tables, on
-- purpose: no right before a tool needs it. The tool now needs exactly:
--   policy_documents  INSERT (a new document), UPDATE (title, version and
--                     updated_at when a document is replaced)
--   policy_passages   INSERT (the new rules), DELETE (the old rules of THAT
--                     document, in the same transaction)
-- Nothing else: no DELETE of whole documents, no TRUNCATE, and no rights on
-- products (their embeddings are written only by npm run embed, as the
-- owner).
--
-- Who may call the tool (admins only) is checked by the Worker on every
-- request. Which company a write may touch is held by row-level security's
-- WITH CHECK (migration 008, forced): a row whose org_id isn't the
-- transaction's company is refused, whatever the SQL says.
GRANT INSERT, UPDATE ON public.policy_documents TO stockroom_app;
GRANT INSERT, DELETE ON public.policy_passages TO stockroom_app;
