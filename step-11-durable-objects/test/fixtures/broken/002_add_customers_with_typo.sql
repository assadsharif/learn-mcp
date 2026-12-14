-- Test fixture: the first statement works, the second has a typo.
-- The whole file must roll back, so customers must NOT exist afterwards.
CREATE TABLE customers (customer_id integer PRIMARY KEY);
CREAT TABLE orders (order_id integer PRIMARY KEY);
