-- Fixture for a JSON column with more paths than max_dynamic_paths and a Dynamic column with more
-- types than max_types. ClickHouse keeps the paths and types beyond the limits in shared data,
-- which the plugin reads with the flattened serialization of ClickHouse 25.6 and later.
-- tests/e2e/jsonSharedData.spec.ts queries them.

CREATE DATABASE IF NOT EXISTS e2e_test;

-- The JSON type is stable from ClickHouse 25.3 onwards (see seed.sql).
SET enable_json_type = 1;

DROP TABLE IF EXISTS e2e_test.json_shared_paths;
-- Dropped and recreated on every load so re-running the e2e-data-loader
-- (e.g. docker compose up against an existing stack) cannot duplicate rows.
CREATE TABLE e2e_test.json_shared_paths
(
    timestamp  DateTime,
    attributes JSON(max_dynamic_paths = 1),
    value      Dynamic(max_types = 1)
)
ENGINE = MergeTree
ORDER BY timestamp;

-- One insert, one part: the path `region` and the type Int64 come first and get their own
-- sub-columns, so `host`, `zone`, String and Float64 go to shared data.
INSERT INTO e2e_test.json_shared_paths (timestamp, attributes, value) VALUES
    ('2024-03-15 10:00:00', '{"region":"eu"}', 42::Int64),
    ('2024-03-15 10:01:00', '{"host":"web-1"}', 'warm'),
    ('2024-03-15 10:02:00', '{"zone":"b"}', 1.5::Float64);
