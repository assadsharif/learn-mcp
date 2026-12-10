-- Test fixture: a second migration that depends on the first.
ALTER TABLE shops ADD COLUMN city text;
