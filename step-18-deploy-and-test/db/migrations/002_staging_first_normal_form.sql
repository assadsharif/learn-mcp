-- 002: first normal form (1NF).
--
-- The rule: every cell holds ONE value, and there are no repeating groups.
-- Where it breaks in staging.flat_sales: product_name, category, unit_price
-- and quantity. Three rows hold lists, such as
--   product_name 'Basmati Rice 5kg, Red Lentils 1kg', unit_price '1850.00, 340.00'
-- The fix: one row per product, and each column gets a real type (numbers
-- as numbers), which a list in a text cell could never have.
--
-- staging.flat_sales is left exactly as it was, so we can always compare.

CREATE TABLE staging.sales_lines_1nf (
  org_id         text NOT NULL,
  order_number   text NOT NULL,
  product_name   text NOT NULL,
  -- Which spreadsheet row this line came from, and its position in that
  -- row's list (1 for an ordinary row), so every line can be traced back.
  source_row_id  integer NOT NULL REFERENCES staging.flat_sales (row_id),
  item_no        integer NOT NULL CHECK (item_no >= 1),
  order_date     date NOT NULL,
  customer_name  text NOT NULL,
  customer_email text NOT NULL,
  customer_city  text NOT NULL,
  category       text NOT NULL,
  unit_price     numeric(10, 2) NOT NULL CHECK (unit_price > 0),
  quantity       integer NOT NULL CHECK (quantity > 0),
  -- A natural key: an order lists each product once. If the sheet had the
  -- same product twice in one order, this key would make the migration fail
  -- instead of silently keeping both.
  PRIMARY KEY (org_id, order_number, product_name),
  UNIQUE (source_row_id, item_no)
);

-- Split each list cell on commas and line the pieces up by position:
-- the 1st product goes with the 1st category, 1st price and 1st quantity.
-- unnest() with several arrays pads a shorter list with NULL, so a row whose
-- lists have different lengths hits a NOT NULL constraint and the whole
-- migration rolls back, rather than guessing which price goes with which
-- product. (This simple split assumes no product name contains a comma,
-- which is true of this sheet.)
INSERT INTO staging.sales_lines_1nf
  (org_id, order_number, product_name, source_row_id, item_no, order_date,
   customer_name, customer_email, customer_city, category, unit_price, quantity)
SELECT
  f.org_id,
  f.order_number,
  trim(item.product_name),
  f.row_id,
  item.item_no,
  f.order_date,
  f.customer_name,
  f.customer_email,
  f.customer_city,
  trim(item.category),
  trim(item.unit_price)::numeric(10, 2),
  trim(item.quantity)::integer
FROM staging.flat_sales AS f
CROSS JOIN LATERAL unnest(
  string_to_array(f.product_name, ','),
  string_to_array(f.category, ','),
  string_to_array(f.unit_price, ','),
  string_to_array(f.quantity, ',')
) WITH ORDINALITY AS item (product_name, category, unit_price, quantity, item_no);
