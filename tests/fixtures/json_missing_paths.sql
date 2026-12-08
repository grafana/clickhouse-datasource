-- Fixture for negated filters on a path of a JSON column that some rows do not have. The e2e
-- tests in tests/e2e/filters/jsonPathNegatedFilter.spec.ts filter out a level, which keeps the row
-- without one, and filter out the empty level, which drops it, as for a Map key.

CREATE DATABASE IF NOT EXISTS e2e_test;

-- The JSON type is stable from ClickHouse 25.3 onwards (see seed.sql).
SET enable_json_type = 1;

DROP TABLE IF EXISTS e2e_test.json_missing_paths;
-- Dropped and recreated on every load so re-running the e2e-data-loader
-- (e.g. docker compose up against an existing stack) cannot duplicate rows.
CREATE TABLE e2e_test.json_missing_paths
(
    timestamp  DateTime,
    message    String,
    attributes JSON
)
ENGINE = MergeTree
ORDER BY timestamp;

INSERT INTO e2e_test.json_missing_paths (timestamp, message, attributes) VALUES
    ('2024-03-15 10:00:00', 'payment failed', '{"level":"error","user":"a"}'),
    ('2024-03-15 10:01:00', 'page view',      '{"level":"info","user":"b"}'),
    ('2024-03-15 10:02:00', 'blank level',    '{"level":"","user":"c"}'),
    ('2024-03-15 10:03:00', 'health check',   '{"user":"d"}');
