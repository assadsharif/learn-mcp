-- 001: the flat sales spreadsheet, loaded as it arrived.
--
-- Stockroom's customer keeps a year of sales (December 2025 to November 2026)
-- in one spreadsheet: one row per order line, and every row repeats the
-- customer's details and the product's details. We load it UNCHANGED into a
-- separate `staging` schema, so we can see exactly what is wrong with it
-- before the next migrations normalize it into proper tables.
--
-- This table is deliberately badly designed. It has no rules beyond "every
-- cell is filled", because a spreadsheet has none either.

CREATE SCHEMA staging;

CREATE TABLE staging.flat_sales (
  -- The spreadsheet's row number. Only identifies a LINE of the sheet; it
  -- says nothing about which order, customer or product the line is about.
  row_id         integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  -- The company (tenant) whose spreadsheet this is. The sample data belongs
  -- to a demo company; a seed script copies it into your own company later.
  org_id         text NOT NULL,
  order_number   text NOT NULL,
  order_date     date NOT NULL,
  -- The customer, repeated on every line of every order they placed.
  customer_name  text NOT NULL,
  customer_email text NOT NULL,
  customer_city  text NOT NULL,
  -- The product, repeated on every line that sells it. These four columns
  -- are text because a few rows cram several products into one cell, as
  -- people do in spreadsheets: 'Basmati Rice 5kg, Red Lentils 1kg'.
  product_name   text NOT NULL,
  category       text NOT NULL,
  unit_price     text NOT NULL,  -- rupees, e.g. '1850.00' (or '1850.00, 340.00')
  quantity       text NOT NULL   -- e.g. '2' (or '2, 5')
);

-- The customers and products the sheet repeats. These lists only build the
-- sample rows below; they are NOT tables. (Quetta Corner Store and Saffron
-- are missing on purpose: each appears in exactly one hand-written row.)
INSERT INTO staging.flat_sales
  (org_id, order_number, order_date, customer_name, customer_email, customer_city,
   product_name, category, unit_price, quantity)
WITH customers (c, name, email, city) AS (
  VALUES
    (0, 'Karachi Foods',      'orders@karachifoods.example',      'Karachi'),
    (1, 'Ayesha Traders',     'buy@ayeshatraders.example',        'Lahore'),
    (2, 'Indus Mart',         'purchasing@indusmart.example',     'Hyderabad'),
    (3, 'Margalla Grocers',   'info@margallagrocers.example',     'Islamabad'),
    (4, 'Peshawar Wholesale', 'sales@peshawarwholesale.example',  'Peshawar'),
    (5, 'Multan Fresh',       'hello@multanfresh.example',        'Multan')
),
products (p, name, category, price) AS (
  VALUES
    (0, 'Basmati Rice 5kg', 'Rice & Grains', 1850.00),
    (1, 'Sella Rice 10kg',  'Rice & Grains', 3200.00),
    (2, 'Atta Flour 10kg',  'Flour',         1450.00),
    (3, 'Cooking Oil 1L',   'Oils',           560.00),
    (4, 'Ghee 1kg',         'Oils',           720.00),
    (5, 'Black Tea 900g',   'Beverages',     1380.00),
    (6, 'Red Lentils 1kg',  'Pulses',         340.00),
    (7, 'Chickpeas 1kg',    'Pulses',         310.00),
    (8, 'Sugar 1kg',        'Sugar',          150.00)
),
-- 120 orders, one every three days from 1 December 2025. The arithmetic
-- (n * 5 % 6 and so on) just spreads orders over customers and products in
-- a fixed way, so every database built from this file gets the same rows.
orders AS (
  SELECT n,
         'SO-' || (1000 + n) AS order_number,
         DATE '2025-12-01' + (n - 1) * 3 AS order_date,
         (n * 5) % 6 AS c
  FROM generate_series(1, 120) AS n
),
-- Each order has one to three lines, each line a different product.
lines AS (
  SELECT o.*, k, (o.n * 7 + k * 3) % 9 AS p, 1 + (o.n + k) % 5 AS qty
  FROM orders o
  CROSS JOIN LATERAL generate_series(0, o.n % 3) AS k
)
SELECT
  'demo-stockroom',
  l.order_number,
  l.order_date,
  c.name,
  c.email,
  -- Ayesha Traders moved from Lahore to Karachi in July 2026. The sales team
  -- typed the new city on SOME of the later rows and copied old rows for the
  -- rest, so the sheet now disagrees with itself about where they are.
  CASE WHEN c.name = 'Ayesha Traders' AND l.order_date >= DATE '2026-07-01' AND (l.n / 6) % 2 = 0
       THEN 'Karachi' ELSE c.city END,
  p.name,
  -- Someone typed Ghee's category differently on a few rows.
  CASE WHEN p.name = 'Ghee 1kg' AND l.n % 4 = 0 THEN 'Oil & Ghee' ELSE p.category END,
  -- Cooking oil went up from 560 to 610 rupees on 1 June 2026. Older lines
  -- keep the price the customer actually paid then.
  to_char(CASE WHEN p.name = 'Cooking Oil 1L' AND l.order_date >= DATE '2026-06-01' THEN 610.00 ELSE p.price END, 'FM999990.00'),
  l.qty::text
FROM lines l
JOIN customers c ON c.c = l.c
JOIN products p ON p.p = l.p
ORDER BY l.n, l.k;

-- Hand-written rows that make the sheet's problems easy to point at.
INSERT INTO staging.flat_sales
  (org_id, order_number, order_date, customer_name, customer_email, customer_city,
   product_name, category, unit_price, quantity)
VALUES
  -- Three rows that cram several products into one cell (this breaks 1NF).
  ('demo-stockroom', 'SO-2001', DATE '2026-01-18', 'Karachi Foods', 'orders@karachifoods.example', 'Karachi',
   'Basmati Rice 5kg, Red Lentils 1kg', 'Rice & Grains, Pulses', '1850.00, 340.00', '2, 5'),
  ('demo-stockroom', 'SO-2002', DATE '2026-04-09', 'Indus Mart', 'purchasing@indusmart.example', 'Hyderabad',
   'Atta Flour 10kg, Sugar 1kg, Black Tea 900g', 'Flour, Sugar, Beverages', '1450.00, 150.00, 1380.00', '3, 10, 1'),
  ('demo-stockroom', 'SO-2003', DATE '2026-09-22', 'Margalla Grocers', 'info@margallagrocers.example', 'Islamabad',
   'Ghee 1kg, Chickpeas 1kg', 'Oils, Pulses', '720.00, 310.00', '4, 6'),
  -- The ONLY sale of Saffron. Delete this order and the sheet forgets that
  -- Stockroom sells saffron at all (a delete anomaly).
  ('demo-stockroom', 'SO-2004', DATE '2026-03-14', 'Multan Fresh', 'hello@multanfresh.example', 'Multan',
   'Saffron 1g', 'Spices', '950.00', '2'),
  -- The ONLY order from Quetta Corner Store. Delete it and the customer's
  -- email and city are gone too.
  ('demo-stockroom', 'SO-2005', DATE '2026-05-30', 'Quetta Corner Store', 'owner@quettacorner.example', 'Quetta',
   'Sugar 1kg', 'Sugar', '150.00', '20');
