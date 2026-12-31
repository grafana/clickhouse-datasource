-- Fixture for Map key and JSON path discovery on the logs table of a data source. Two rows fall in
-- the fixture window (2024-03-15 09:45 to 10:15 UTC), with the Map key `checkout.step` and the JSON
-- path `request.id`. One row is a day earlier, with the Map key `nightly.job` and the JSON path
-- `batch.id`. The e2e tests in tests/e2e/filters/keyDiscoveryTimeRange.spec.ts check that discovery
-- reads the rows of the time range only.

CREATE DATABASE IF NOT EXISTS e2e_test;

-- The JSON type is stable from ClickHouse 25.3 onwards (see seed.sql).
SET enable_json_type = 1;

DROP TABLE IF EXISTS e2e_test.discovery_time_window;
-- Dropped and recreated on every load so re-running the e2e-data-loader
-- (e.g. docker compose up against an existing stack) cannot duplicate rows.
CREATE TABLE e2e_test.discovery_time_window
(
    timestamp   DateTime,
    message     String,
    labels      Map(String, String),
    attributes  JSON
)
ENGINE = MergeTree
ORDER BY timestamp;

INSERT INTO e2e_test.discovery_time_window (timestamp, message, labels, attributes) VALUES
    ('2024-03-14 10:00:00', 'nightly job ran',  {'nightly.job': 'compact'},   '{"batch":{"id":"b-1"}}'),
    ('2024-03-15 10:00:00', 'checkout started', {'checkout.step': 'cart'},    '{"request":{"id":"r-1"}}'),
    ('2024-03-15 10:01:00', 'checkout paid',    {'checkout.step': 'payment'}, '{"request":{"id":"r-2"}}');
