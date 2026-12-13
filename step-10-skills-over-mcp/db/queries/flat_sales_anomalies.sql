-- Queries that show what is wrong with staging.flat_sales (migration 001).
-- Read-only except section 3, which runs inside a transaction and is rolled
-- back, so the table is left exactly as it was.

-- 1. UPDATE ANOMALY: one customer, two cities.
-- Ayesha Traders' city is stored on every row, and the rows disagree.
SELECT customer_name, customer_city, count(*) AS lines, min(order_date) AS first_seen, max(order_date) AS last_seen
FROM staging.flat_sales
WHERE customer_name = 'Ayesha Traders'
GROUP BY customer_name, customer_city
ORDER BY first_seen;

-- The same problem for a product: Ghee has two categories.
SELECT product_name, category, count(*) AS lines
FROM staging.flat_sales
WHERE product_name = 'Ghee 1kg'
GROUP BY product_name, category;

-- 2. INSERT ANOMALY: a new product can't be added until someone buys it.
-- Every row needs an order number, date and customer, so there is nowhere
-- to record "we now sell Cardamom 50g at 600 rupees" on its own. This fails:
--   INSERT INTO staging.flat_sales (org_id, product_name, category, unit_price, quantity)
--   VALUES ('demo-stockroom', 'Cardamom 50g', 'Spices', '600.00', '0');
--   ERROR: null value in column "order_number" violates not-null constraint
-- The only way in is a fake order, which then pollutes every sales total.

-- 3. DELETE ANOMALY: cancelling one order forgets a product.
BEGIN;
SELECT DISTINCT product_name, category, unit_price FROM staging.flat_sales WHERE product_name = 'Saffron 1g';
DELETE FROM staging.flat_sales WHERE order_number = 'SO-2004';
-- Now nothing in the database says saffron exists, what category it is in,
-- or what it costs:
SELECT count(*) AS saffron_rows_left FROM staging.flat_sales WHERE product_name LIKE 'Saffron%';
ROLLBACK;

-- 4. (Preview of 1NF) Cells that hold several values at once.
SELECT order_number, product_name, unit_price, quantity
FROM staging.flat_sales
WHERE product_name LIKE '%,%';
