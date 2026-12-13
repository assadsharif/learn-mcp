-- 003: second and third normal form (2NF, 3NF): the real sales tables.
--
-- Starting point: staging.sales_lines_1nf, whose key is
--   (org_id, order_number, product_name).
--
-- 2NF: every non-key column must depend on the WHOLE key, not part of it.
--   Depends on (org_id, order_number) only:  order_date, customer_*
--   Depends on (org_id, product_name) only:  category, the product's price
--   Depends on the whole key:                 quantity, the line's unit_price
--   So the order's facts move to `orders`, the product's facts to `products`,
--   and only quantity and unit_price stay on the line (`order_items`).
--
-- 3NF: no non-key column may depend on another non-key column.
--   In `orders`, customer_name and customer_city depend on customer_email,
--   not on the order: a customer's city is a fact about the customer. They
--   move to `customers`, and the order keeps only a key pointing there.
--   In `products`, the category is a fact with its own identity (a list of
--   categories the business shops by); typed on each product it drifted
--   ("Oils" vs "Oil & Ghee"). It moves to `categories`.
--
-- The copy we keep ON PURPOSE: order_items.unit_price. It is the price the
-- customer actually paid on that day. products.list_price is today's price.
-- They differ when prices change (cooking oil: 560, then 610 from June),
-- and an old invoice must never change because the catalog did.
--
-- The company is part of every key (book lesson 19.7): every primary key
-- starts with org_id and every foreign key includes it, so no row can point
-- at another company's row, even by mistake.

-- ---------------------------------------------------------------------------
-- 1. Conflicts in the sheet are resolved by an explicit, recorded decision,
--    never silently. This table records each one and why.
-- ---------------------------------------------------------------------------
CREATE TABLE staging.cleanup_decisions (
  org_id       text NOT NULL,
  entity       text NOT NULL CHECK (entity IN ('customer', 'product')),
  -- The customer's email, or the product's name.
  entity_key   text NOT NULL,
  field        text NOT NULL CHECK (field IN ('customer_name', 'customer_city', 'category')),
  chosen_value text NOT NULL,
  reason       text NOT NULL CHECK (length(reason) >= 10),
  PRIMARY KEY (org_id, entity, entity_key, field)
);

INSERT INTO staging.cleanup_decisions (org_id, entity, entity_key, field, chosen_value, reason) VALUES
  ('demo-stockroom', 'customer', 'buy@ayeshatraders.example', 'customer_city', 'Karachi',
   'Ayesha Traders moved from Lahore to Karachi in July 2026. Later rows that still say Lahore were copied from older rows. The customer record holds where they are now.'),
  ('demo-stockroom', 'product', 'Ghee 1kg', 'category', 'Oils',
   'Oils is the category used on most Ghee rows (19 of 26) and is an existing category. "Oil & Ghee" appears on no other product, so it was a typing variation.');

-- Stop the migration if the sheet has any conflict that no decision covers,
-- or a decision that picks a value the sheet never had (decisions choose
-- between real values; they never invent one).
DO $$
DECLARE
  problems text;
BEGIN
  WITH seen AS (
    SELECT org_id, 'customer' AS entity, customer_email AS entity_key, 'customer_name' AS field, customer_name AS value FROM staging.sales_lines_1nf
    UNION SELECT org_id, 'customer', customer_email, 'customer_city', customer_city FROM staging.sales_lines_1nf
    UNION SELECT org_id, 'product', product_name, 'category', category FROM staging.sales_lines_1nf
  ),
  conflicts AS (
    SELECT org_id, entity, entity_key, field, string_agg(value, ' | ' ORDER BY value) AS values_seen
    FROM seen GROUP BY org_id, entity, entity_key, field HAVING count(*) > 1
  ),
  unresolved AS (
    SELECT format('%s %s: %s has %s', c.entity, c.entity_key, c.field, c.values_seen) AS problem
    FROM conflicts c
    WHERE NOT EXISTS (SELECT 1 FROM staging.cleanup_decisions d
                      WHERE (d.org_id, d.entity, d.entity_key, d.field) = (c.org_id, c.entity, c.entity_key, c.field))
    UNION ALL
    SELECT format('decision for %s %s picks "%s", which the sheet never has', d.entity, d.entity_key, d.chosen_value)
    FROM staging.cleanup_decisions d
    WHERE NOT EXISTS (SELECT 1 FROM seen s
                      WHERE (s.org_id, s.entity, s.entity_key, s.field, s.value) = (d.org_id, d.entity, d.entity_key, d.field, d.chosen_value))
    UNION ALL
    -- An order must have one date and one customer; there is no sensible
    -- automatic choice for these, so they can only be fixed in the sheet.
    SELECT format('order %s has %s dates and %s customers', order_number, count(DISTINCT order_date), count(DISTINCT customer_email))
    FROM staging.sales_lines_1nf
    GROUP BY org_id, order_number
    HAVING count(DISTINCT order_date) > 1 OR count(DISTINCT customer_email) > 1
  )
  SELECT string_agg(problem, '; ') INTO problems FROM unresolved;
  IF problems IS NOT NULL THEN
    RAISE EXCEPTION 'The sheet has conflicts with no recorded decision: %', problems;
  END IF;
END $$;

-- ---------------------------------------------------------------------------
-- 2. The normalized tables.
-- ---------------------------------------------------------------------------
CREATE TABLE customers (
  org_id      text NOT NULL CHECK (org_id <> ''),
  customer_id integer GENERATED ALWAYS AS IDENTITY,
  name        text NOT NULL CHECK (length(name) BETWEEN 1 AND 200),
  email       text NOT NULL CHECK (email LIKE '_%@_%'),
  city        text NOT NULL CHECK (length(city) BETWEEN 1 AND 100),
  PRIMARY KEY (org_id, customer_id),
  -- One customer record per email within a company.
  UNIQUE (org_id, email)
);

CREATE TABLE categories (
  org_id      text NOT NULL CHECK (org_id <> ''),
  category_id integer GENERATED ALWAYS AS IDENTITY,
  name        text NOT NULL CHECK (length(name) BETWEEN 1 AND 100),
  PRIMARY KEY (org_id, category_id),
  UNIQUE (org_id, name)
);

CREATE TABLE products (
  org_id      text NOT NULL CHECK (org_id <> ''),
  product_id  integer GENERATED ALWAYS AS IDENTITY,
  category_id integer NOT NULL,
  name        text NOT NULL CHECK (length(name) BETWEEN 1 AND 200),
  -- Today's catalog price, in rupees.
  list_price  numeric(10, 2) NOT NULL CHECK (list_price > 0),
  PRIMARY KEY (org_id, product_id),
  UNIQUE (org_id, name),
  -- org_id is part of the foreign key, so a product can only be in a
  -- category of the SAME company.
  FOREIGN KEY (org_id, category_id) REFERENCES categories (org_id, category_id)
);

CREATE TABLE orders (
  org_id       text NOT NULL CHECK (org_id <> ''),
  order_id     integer GENERATED ALWAYS AS IDENTITY,
  order_number text NOT NULL CHECK (length(order_number) BETWEEN 1 AND 50),
  order_date   date NOT NULL CHECK (order_date >= DATE '2000-01-01'),
  customer_id  integer NOT NULL,
  PRIMARY KEY (org_id, order_id),
  UNIQUE (org_id, order_number),
  FOREIGN KEY (org_id, customer_id) REFERENCES customers (org_id, customer_id)
);

CREATE TABLE order_items (
  org_id     text NOT NULL CHECK (org_id <> ''),
  order_id   integer NOT NULL,
  product_id integer NOT NULL,
  quantity   integer NOT NULL CHECK (quantity > 0),
  -- The copy on purpose: the price paid on this line, not today's price.
  unit_price numeric(10, 2) NOT NULL CHECK (unit_price > 0),
  -- A product appears once per order (more of it means a bigger quantity).
  PRIMARY KEY (org_id, order_id, product_id),
  FOREIGN KEY (org_id, order_id) REFERENCES orders (org_id, order_id),
  FOREIGN KEY (org_id, product_id) REFERENCES products (org_id, product_id)
);

-- Foreign keys are not indexed automatically in Postgres. These support the
-- joins the sales questions use (an order's customer, a product's sales).
CREATE INDEX orders_customer_idx ON orders (org_id, customer_id);
CREATE INDEX order_items_product_idx ON order_items (org_id, product_id);
CREATE INDEX products_category_idx ON products (org_id, category_id);

-- ---------------------------------------------------------------------------
-- 3. Move the data, applying the recorded decisions.
-- ---------------------------------------------------------------------------
-- Every customer, once. A recorded decision wins; otherwise the sheet has
-- exactly one value (the check above guarantees it), which min() returns.
INSERT INTO customers (org_id, name, email, city)
SELECT l.org_id,
       coalesce(dn.chosen_value, min(l.customer_name)),
       l.customer_email,
       coalesce(dc.chosen_value, min(l.customer_city))
FROM staging.sales_lines_1nf l
LEFT JOIN staging.cleanup_decisions dn
  ON (dn.org_id, dn.entity, dn.entity_key, dn.field) = (l.org_id, 'customer', l.customer_email, 'customer_name')
LEFT JOIN staging.cleanup_decisions dc
  ON (dc.org_id, dc.entity, dc.entity_key, dc.field) = (l.org_id, 'customer', l.customer_email, 'customer_city')
GROUP BY l.org_id, l.customer_email, dn.chosen_value, dc.chosen_value
ORDER BY l.org_id, min(l.order_date);

-- Each product's category, after decisions.
CREATE TEMPORARY TABLE resolved_products ON COMMIT DROP AS
SELECT l.org_id,
       l.product_name,
       coalesce(d.chosen_value, min(l.category)) AS category,
       -- The catalog price is the most recent price the product sold at.
       (array_agg(l.unit_price ORDER BY l.order_date DESC, l.order_number DESC))[1] AS list_price
FROM staging.sales_lines_1nf l
LEFT JOIN staging.cleanup_decisions d
  ON (d.org_id, d.entity, d.entity_key, d.field) = (l.org_id, 'product', l.product_name, 'category')
GROUP BY l.org_id, l.product_name, d.chosen_value;

INSERT INTO categories (org_id, name)
SELECT DISTINCT org_id, category FROM resolved_products ORDER BY org_id, category;

INSERT INTO products (org_id, category_id, name, list_price)
SELECT r.org_id, c.category_id, r.product_name, r.list_price
FROM resolved_products r
JOIN categories c ON (c.org_id, c.name) = (r.org_id, r.category)
ORDER BY r.org_id, r.product_name;

INSERT INTO orders (org_id, order_number, order_date, customer_id)
SELECT DISTINCT l.org_id, l.order_number, l.order_date, c.customer_id
FROM staging.sales_lines_1nf l
JOIN customers c ON (c.org_id, c.email) = (l.org_id, l.customer_email)
ORDER BY l.org_id, l.order_date, l.order_number;

INSERT INTO order_items (org_id, order_id, product_id, quantity, unit_price)
SELECT l.org_id, o.order_id, p.product_id, l.quantity, l.unit_price
FROM staging.sales_lines_1nf l
JOIN orders o ON (o.org_id, o.order_number) = (l.org_id, l.order_number)
JOIN products p ON (p.org_id, p.name) = (l.org_id, l.product_name)
ORDER BY o.order_id, p.product_id;

-- ---------------------------------------------------------------------------
-- 4. Prove nothing was lost: the normalized tables must hold exactly the same
--    lines, orders and revenue as the 1NF lines. If not, the whole migration
--    rolls back.
-- ---------------------------------------------------------------------------
DO $$
DECLARE
  staged record;
  normal record;
BEGIN
  SELECT count(*) AS lines, count(DISTINCT (org_id, order_number)) AS orders, sum(quantity * unit_price) AS revenue
    INTO staged FROM staging.sales_lines_1nf;
  SELECT (SELECT count(*) FROM order_items) AS lines,
         (SELECT count(*) FROM orders) AS orders,
         (SELECT sum(quantity * unit_price) FROM order_items) AS revenue
    INTO normal;
  IF (staged.lines, staged.orders, staged.revenue) IS DISTINCT FROM (normal.lines, normal.orders, normal.revenue) THEN
    RAISE EXCEPTION 'Normalized data does not match the sheet: staged % lines, % orders, % revenue; normalized % lines, % orders, % revenue',
      staged.lines, staged.orders, staged.revenue, normal.lines, normal.orders, normal.revenue;
  END IF;
END $$;
