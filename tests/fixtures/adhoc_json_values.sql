-- Fixture for the ad hoc filter value lookups of JSON paths in filters/adhocDashboard.spec.ts.
-- Neither table is a configured logs or traces table.
-- adhoc_json_by_time is sorted by its time column, so its lookups are bounded by the dashboard
-- time range: the row a day before the range holds a level that must not be suggested.
-- adhoc_json_by_id has no time column in its keys, so its lookups read a sample.
--
-- Self-contained (re-declares the database) so ordering with seed.sql does not matter.

CREATE DATABASE IF NOT EXISTS e2e_test;

SET enable_json_type = 1;

DROP TABLE IF EXISTS e2e_test.adhoc_json_by_time;
-- Dropped and recreated on every load so re-running the e2e-data-loader
-- (e.g. docker compose up against an existing stack) cannot duplicate rows.
CREATE TABLE e2e_test.adhoc_json_by_time
(
    timestamp  DateTime,
    attributes JSON
)
ENGINE = MergeTree
ORDER BY timestamp;

INSERT INTO e2e_test.adhoc_json_by_time (timestamp, attributes) VALUES
    ('2024-03-14 10:00:00', '{"level":"debug"}'),
    ('2024-03-15 10:00:00', '{"level":"info"}'),
    ('2024-03-15 10:01:00', '{"level":"error"}'),
    ('2024-03-15 10:02:00', '{"region":"eu"}');

DROP TABLE IF EXISTS e2e_test.adhoc_json_by_id;
CREATE TABLE e2e_test.adhoc_json_by_id
(
    id         UInt32,
    timestamp  DateTime,
    attributes JSON
)
ENGINE = MergeTree
ORDER BY id;

INSERT INTO e2e_test.adhoc_json_by_id (id, timestamp, attributes) VALUES
    (1, '2024-03-14 10:00:00', '{"level":"debug"}'),
    (2, '2024-03-15 10:00:00', '{"level":"info"}');
