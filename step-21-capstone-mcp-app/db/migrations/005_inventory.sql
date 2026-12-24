-- 005: the inventory itself: products, suppliers, prices, stock movements and
-- purchase orders.
--
-- Third normal form, table by table. Each fact is stored once, where its whole
-- key decides it:
--   products               facts about a product alone (name, unit, when to reorder)
--   suppliers              facts about a supplier alone (contact, lead time)
--   supplier_prices        the price depends on supplier AND product together
--   stock_movements        one line per change. The level in stock is their SUM,
--                          never a second number that could disagree with them
--   purchase_orders        facts about one order
--   purchase_order_lines   what was ordered, at the price agreed that day (not
--                          today's price, so it isn't a copy of supplier_prices)
--   purchase_order_events  what happened to the order, when, and who did it
--
-- The company is part of every key, and every foreign key carries it, so a row
-- can never point at another company's row even if a query were wrong.

CREATE TABLE public.products (
  org_id           text NOT NULL CHECK (org_id <> ''),
  product_id       bigint GENERATED ALWAYS AS IDENTITY,
  sku              text NOT NULL CHECK (sku ~ '^[A-Z0-9][A-Z0-9-]{0,29}$'),
  name             text NOT NULL CHECK (name <> '' AND length(name) <= 120),
  unit             text NOT NULL CHECK (unit <> '' AND length(unit) <= 20),
  -- At or below this level the product is "low".
  reorder_point    integer NOT NULL CHECK (reorder_point BETWEEN 0 AND 1000000),
  -- How many to order at a time.
  reorder_quantity integer NOT NULL CHECK (reorder_quantity BETWEEN 1 AND 1000000),
  PRIMARY KEY (org_id, product_id),
  UNIQUE (org_id, sku)
);

CREATE TABLE public.suppliers (
  org_id         text NOT NULL CHECK (org_id <> ''),
  supplier_id    bigint GENERATED ALWAYS AS IDENTITY,
  name           text NOT NULL CHECK (name <> '' AND length(name) <= 120),
  email          text NOT NULL CHECK (email <> '' AND length(email) <= 200),
  phone          text CHECK (length(phone) <= 40),
  lead_time_days smallint NOT NULL CHECK (lead_time_days BETWEEN 0 AND 365),
  payment_terms  text NOT NULL DEFAULT '' CHECK (length(payment_terms) <= 200),
  -- Free text people typed. The tools hand it to the model as quoted data.
  notes          text NOT NULL DEFAULT '' CHECK (length(notes) <= 500),
  PRIMARY KEY (org_id, supplier_id)
);
-- "Karachi Mills" and "karachi mills" are the same supplier.
CREATE UNIQUE INDEX suppliers_org_name ON public.suppliers (org_id, lower(name));

CREATE TABLE public.supplier_prices (
  org_id      text NOT NULL,
  supplier_id bigint NOT NULL,
  product_id  bigint NOT NULL,
  unit_cost   numeric(12, 2) NOT NULL CHECK (unit_cost > 0),
  PRIMARY KEY (org_id, supplier_id, product_id),
  FOREIGN KEY (org_id, supplier_id) REFERENCES public.suppliers (org_id, supplier_id),
  FOREIGN KEY (org_id, product_id) REFERENCES public.products (org_id, product_id)
);
CREATE INDEX supplier_prices_org_product ON public.supplier_prices (org_id, product_id);

CREATE TABLE public.purchase_orders (
  org_id      text NOT NULL CHECK (org_id <> ''),
  po_id       bigint GENERATED ALWAYS AS IDENTITY,
  po_number   text NOT NULL CHECK (po_number ~ '^PO-[0-9]{4,}$'),
  supplier_id bigint NOT NULL,
  status      text NOT NULL DEFAULT 'pending_approval'
              CHECK (status IN ('pending_approval', 'approved', 'ordered', 'delivered', 'rejected', 'cancelled', 'expired')),
  note        text NOT NULL DEFAULT '' CHECK (length(note) <= 500),
  created_by  text NOT NULL CHECK (created_by <> ''),
  created_at  timestamptz NOT NULL DEFAULT now(),
  -- When the supplier should have delivered; known once the order is placed.
  due_on      date,
  -- The Workflow run that follows this order.
  run_id      uuid NOT NULL,
  -- The same request sent twice makes one order.
  request_key text CHECK (request_key <> '' AND length(request_key) <= 80),
  PRIMARY KEY (org_id, po_id),
  UNIQUE (org_id, po_number),
  UNIQUE (org_id, request_key),
  FOREIGN KEY (org_id, supplier_id) REFERENCES public.suppliers (org_id, supplier_id),
  CONSTRAINT purchase_orders_due_when_ordered CHECK (status NOT IN ('ordered', 'delivered') OR due_on IS NOT NULL)
);
CREATE INDEX purchase_orders_org_status ON public.purchase_orders (org_id, status, po_id);

CREATE TABLE public.purchase_order_lines (
  org_id     text NOT NULL,
  po_id      bigint NOT NULL,
  product_id bigint NOT NULL,
  quantity   integer NOT NULL CHECK (quantity BETWEEN 1 AND 100000),
  unit_cost  numeric(12, 2) NOT NULL CHECK (unit_cost > 0),
  PRIMARY KEY (org_id, po_id, product_id),
  FOREIGN KEY (org_id, po_id) REFERENCES public.purchase_orders (org_id, po_id),
  FOREIGN KEY (org_id, product_id) REFERENCES public.products (org_id, product_id)
);
CREATE INDEX purchase_order_lines_org_product ON public.purchase_order_lines (org_id, product_id);

CREATE TABLE public.purchase_order_events (
  org_id   text NOT NULL,
  po_id    bigint NOT NULL,
  event_no integer NOT NULL CHECK (event_no >= 1),
  event    text NOT NULL CHECK (event IN ('created', 'approved', 'approval_void', 'rejected', 'ordered', 'reminder', 'delivered', 'cancelled', 'expired')),
  -- NULL when the app itself did it (the Workflow), not a person.
  user_id  text CHECK (user_id <> ''),
  reason   text NOT NULL DEFAULT '' CHECK (length(reason) <= 300),
  at       timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, po_id, event_no),
  FOREIGN KEY (org_id, po_id) REFERENCES public.purchase_orders (org_id, po_id)
);

CREATE TABLE public.stock_movements (
  org_id      text NOT NULL CHECK (org_id <> ''),
  movement_id bigint GENERATED ALWAYS AS IDENTITY,
  product_id  bigint NOT NULL,
  -- Plus for stock coming in, minus for stock going out.
  quantity    integer NOT NULL CHECK (quantity <> 0),
  reason      text NOT NULL CHECK (reason IN ('opening', 'sold', 'returned', 'damaged', 'counted', 'delivered')),
  note        text NOT NULL DEFAULT '' CHECK (length(note) <= 200),
  po_id       bigint,
  user_id     text NOT NULL CHECK (user_id <> ''),
  at          timestamptz NOT NULL DEFAULT now(),
  request_key text CHECK (request_key <> '' AND length(request_key) <= 80),
  PRIMARY KEY (org_id, movement_id),
  UNIQUE (org_id, request_key),
  FOREIGN KEY (org_id, product_id) REFERENCES public.products (org_id, product_id),
  FOREIGN KEY (org_id, po_id) REFERENCES public.purchase_orders (org_id, po_id),
  CONSTRAINT stock_movements_direction CHECK (
    (reason IN ('sold', 'damaged') AND quantity < 0)
    OR (reason IN ('opening', 'returned', 'delivered') AND quantity > 0)
    OR reason = 'counted'),
  CONSTRAINT stock_movements_delivery_has_order CHECK ((reason = 'delivered') = (po_id IS NOT NULL))
);
-- A level is a SUM over one product's movements, so keep them side by side.
CREATE INDEX stock_movements_org_product ON public.stock_movements (org_id, product_id, at) INCLUDE (quantity);

DO $$
DECLARE
  t regclass;
BEGIN
  -- One loop, so every table gets exactly the same rule: a row is seen or
  -- written only when its company is the one src/tenant.ts set for this
  -- transaction. FORCE applies it to the tables' owner as well.
  FOREACH t IN ARRAY ARRAY[
    'public.products', 'public.suppliers', 'public.supplier_prices', 'public.stock_movements',
    'public.purchase_orders', 'public.purchase_order_lines', 'public.purchase_order_events'
  ]::regclass[] LOOP
    EXECUTE format('ALTER TABLE %s ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %s FORCE ROW LEVEL SECURITY', t);
    EXECUTE format(
      $p$CREATE POLICY tenant_isolation ON %s AS PERMISSIVE FOR ALL TO PUBLIC
           USING (org_id = current_setting('app.tenant_id', true))
           WITH CHECK (org_id = current_setting('app.tenant_id', true))$p$,
      t);
    EXECUTE format('REVOKE ALL ON %s FROM PUBLIC, stockroom_app', t);
    -- TRUNCATE never looks at a row, so row-level security can't stop it.
    EXECUTE format('REVOKE TRUNCATE ON %s FROM CURRENT_USER', t);
  END LOOP;
END
$$;

-- Only what the tools do. Nothing here can be deleted, and history (movements,
-- order lines, order events) can't be changed either.
GRANT SELECT, INSERT ON public.products, public.suppliers, public.supplier_prices, public.stock_movements,
  public.purchase_orders, public.purchase_order_lines, public.purchase_order_events TO stockroom_app;
GRANT UPDATE (name, unit, reorder_point, reorder_quantity) ON public.products TO stockroom_app;
GRANT UPDATE (unit_cost) ON public.supplier_prices TO stockroom_app;
GRANT UPDATE (status, due_on) ON public.purchase_orders TO stockroom_app;
