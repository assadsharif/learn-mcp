-- 015: business events (step 15), written with the transactional outbox
-- pattern.
--
--   event_outbox       one row per event that happened: order.created or
--                      sales.threshold_reached. The tool that changes the
--                      data writes it IN THE SAME TRANSACTION as the change,
--                      so an order that rolls back never announces itself,
--                      and an order that commits always has its event.
--                      After the commit, a queue message says "this company
--                      has new events"; the consumer delivers them to webhook
--                      subscribers and sets published_at. Poll clients and
--                      list_recent_events read this table directly.
--   threshold_notices  one row per company, month and threshold already
--                      announced. Its primary key makes "send the monthly
--                      threshold event once" a database fact: two orders
--                      committing at the same moment can't both insert it.
--   company_settings   gains monthly_sales_target: the monthly sales total,
--                      in the company's currency, that triggers
--                      sales.threshold_reached. NULL (the default) means off,
--                      so no existing company starts getting alerts. It is
--                      NOT the existing sales_threshold, which is an ORDER
--                      amount (migration 007).
--
-- The event's ID (event_id) is a UUID made when the row is written and never
-- changed, so a client that receives the same event twice can drop the copy.
-- seq gives the order within a company and is the cursor clients resume from.
--
-- What a payload may hold: IDs, amounts, a month and the customer's name.
-- Never an email, phone, address, note or line items: a client that wants
-- more calls a tool, with the normal checks. The size limit stops a payload
-- from growing into a whole record.
--
-- Same guard as every company table (migrations 005 to 014): row-level
-- security, forced, with the one tenant_isolation policy, and the company in
-- every key.
--
-- stockroom_app gets only what events need:
--   event_outbox       SELECT, INSERT, and UPDATE of published_at only (an
--                      event's content is never changed after it is written)
--   threshold_notices  SELECT, INSERT
--   company_settings   no new right (it already has SELECT, INSERT, UPDATE)
-- No DELETE anywhere, as before. Nothing is dropped by this migration.

ALTER TABLE public.company_settings
  ADD COLUMN monthly_sales_target numeric(14, 2) CHECK (monthly_sales_target > 0);

CREATE TABLE public.event_outbox (
  org_id       text NOT NULL CHECK (org_id <> ''),
  seq          bigint GENERATED ALWAYS AS IDENTITY,
  event_id     uuid NOT NULL,
  name         text NOT NULL CHECK (name IN ('order.created', 'sales.threshold_reached')),
  payload      jsonb NOT NULL CHECK (jsonb_typeof(payload) = 'object' AND octet_length(payload::text) <= 1024),
  -- The tenant envelope (step 7): who caused the event and in which request.
  -- created_by is the Better Auth user ID from the verified token.
  created_by   text NOT NULL CHECK (created_by <> ''),
  request_id   uuid NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  -- When the queue consumer finished delivering it to webhook subscribers.
  -- NULL means not yet: the cron sweep queues it again.
  published_at timestamptz,
  PRIMARY KEY (org_id, seq),
  UNIQUE (org_id, event_id)
);

-- The consumer and the sweep look only for a company's unpublished events.
CREATE INDEX event_outbox_unpublished_idx
  ON public.event_outbox (org_id, seq)
  WHERE published_at IS NULL;

CREATE TABLE public.threshold_notices (
  org_id     text NOT NULL CHECK (org_id <> ''),
  -- The 1st of the month the target was crossed in.
  month      date NOT NULL CHECK (extract(day FROM month) = 1),
  -- The target that was crossed. If an admin raises the target later in the
  -- month, crossing the new one is a new notice.
  threshold  numeric(14, 2) NOT NULL CHECK (threshold > 0),
  event_id   uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, month, threshold),
  -- The notice's event is in the same company's outbox. Checked at COMMIT
  -- (DEFERRABLE INITIALLY DEFERRED): the notice is inserted first, so a
  -- repeat inserts nothing and no event row is written for it.
  FOREIGN KEY (org_id, event_id) REFERENCES public.event_outbox (org_id, event_id) DEFERRABLE INITIALLY DEFERRED
);

ALTER TABLE public.event_outbox ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.event_outbox FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON public.event_outbox AS PERMISSIVE FOR ALL TO PUBLIC
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

ALTER TABLE public.threshold_notices ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.threshold_notices FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON public.threshold_notices AS PERMISSIVE FOR ALL TO PUBLIC
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

REVOKE ALL ON public.event_outbox, public.threshold_notices FROM PUBLIC, stockroom_app;
REVOKE TRUNCATE ON public.event_outbox, public.threshold_notices FROM CURRENT_USER;
GRANT SELECT, INSERT ON public.event_outbox TO stockroom_app;
GRANT UPDATE (published_at) ON public.event_outbox TO stockroom_app;
GRANT SELECT, INSERT ON public.threshold_notices TO stockroom_app;
