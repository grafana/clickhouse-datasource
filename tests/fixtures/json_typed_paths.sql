-- Fixture for builder filters on a JSON column with typed paths. The column's type lists them,
-- `http.status UInt16` and `http.endpoint String`, so it names a number type and a path with
-- "int" in its name. The e2e test in tests/e2e/filters/jsonTypedPathFilter.spec.ts checks that a
-- filter on one of its paths offers the string operators and a text value.

CREATE DATABASE IF NOT EXISTS e2e_test;

-- The JSON type is stable from ClickHouse 25.3 onwards (see seed.sql).
SET enable_json_type = 1;

DROP TABLE IF EXISTS e2e_test.json_typed_paths;
-- Dropped and recreated on every load so re-running the e2e-data-loader
-- (e.g. docker compose up against an existing stack) cannot duplicate rows.
CREATE TABLE e2e_test.json_typed_paths
(
    timestamp  DateTime,
    message    String,
    attributes JSON(`http.status` UInt16, `http.endpoint` String)
)
ENGINE = MergeTree
ORDER BY timestamp;

INSERT INTO e2e_test.json_typed_paths (timestamp, message, attributes) VALUES
    ('2024-03-15 10:00:00', 'cart viewed',     '{"http":{"status":200,"endpoint":"/cart"}}'),
    ('2024-03-15 10:01:00', 'checkout failed', '{"http":{"status":502,"endpoint":"/checkout"}}'),
    ('2024-03-15 10:02:00', 'cart viewed',     '{"http":{"status":200,"endpoint":"/cart"}}');
