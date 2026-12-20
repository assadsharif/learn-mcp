-- 011: each company's playbook (step 10, instruction 5): its sales targets,
-- product terms and the sign-off steps for a monthly review. The server turns
-- it into that company's company-playbook skill (src/playbook.ts), served
-- only to that company (src/skills.ts).
--
-- One row per company, created the first time an admin saves the playbook.
-- A company with no row has no playbook skill at all.
--
-- The items are an admin's words that the model will read, so they are kept
-- short and plain: at most 10 per list, each 1 to 200 characters, no line
-- breaks and no markup that could pass for instructions in a SKILL.md. The
-- Worker checks the same rules first (src/playbook.ts, with a clear error);
-- these CHECKs hold even for a write that skips the Worker.
--
-- playbook_item is a domain (a text type with a rule), so Postgres checks
-- EVERY item of each array, which a plain CHECK on the column can't do
-- without a function.
--
-- Same guard as every company table (migrations 005 to 008): row-level
-- security, forced, with the one tenant_isolation policy.
--
-- stockroom_app may SELECT, INSERT and UPDATE this table, and nothing else,
-- exactly like company_settings (007):
--   INSERT + UPDATE  update_company_playbook saves with one upsert
--   no DELETE        a playbook is changed, never removed
-- The admin-only rule is checked by the tool itself, because Postgres
-- doesn't know which person is behind stockroom_app.

CREATE DOMAIN public.playbook_item AS text
  CHECK (
    char_length(VALUE) BETWEEN 1 AND 200
    AND VALUE = btrim(VALUE)
    AND VALUE !~ '[\r\n`<>]'
    AND VALUE !~ '^#'
  );

CREATE TABLE public.company_playbook (
  org_id         text PRIMARY KEY CHECK (org_id <> ''),
  -- e.g. "Rs 1,500,000 revenue a month"
  sales_targets  public.playbook_item[] NOT NULL DEFAULT '{}' CHECK (cardinality(sales_targets) <= 10),
  -- e.g. "Cooking Oil 1L ships in cartons of 12"
  product_terms  public.playbook_item[] NOT NULL DEFAULT '{}' CHECK (cardinality(product_terms) <= 10),
  -- e.g. "The sales manager signs off the review"
  sign_off_steps public.playbook_item[] NOT NULL DEFAULT '{}' CHECK (cardinality(sign_off_steps) <= 10),
  -- Who saved last, and when: the Better Auth user ID from the verified token.
  updated_by     text NOT NULL CHECK (updated_by <> ''),
  updated_at     timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.company_playbook ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.company_playbook FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON public.company_playbook AS PERMISSIVE FOR ALL TO PUBLIC
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

REVOKE ALL ON public.company_playbook FROM PUBLIC, stockroom_app;
REVOKE TRUNCATE ON public.company_playbook FROM CURRENT_USER;
GRANT SELECT, INSERT, UPDATE ON public.company_playbook TO stockroom_app;
