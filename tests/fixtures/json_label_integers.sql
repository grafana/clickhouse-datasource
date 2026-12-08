-- Fixture for integers of a JSON attribute column beyond 2^53, which a JavaScript number cannot
-- hold exactly. tests/e2e/logs/jsonLabelIntegers.spec.ts reads them from the log labels.

CREATE DATABASE IF NOT EXISTS e2e_test;

-- The JSON type is stable from ClickHouse 25.3 onwards (see seed.sql).
SET enable_json_type = 1;

DROP TABLE IF EXISTS e2e_test.json_label_integers;
-- Dropped and recreated on every load so re-running the e2e-data-loader
-- (e.g. docker compose up against an existing stack) cannot duplicate rows.
CREATE TABLE e2e_test.json_label_integers
(
    timestamp  DateTime,
    message    String,
    attributes JSON
)
ENGINE = MergeTree
ORDER BY timestamp;

INSERT INTO e2e_test.json_label_integers (timestamp, message, attributes) VALUES
    ('2024-03-15 10:00:00', 'order placed', '{"order_id":9007199254740993,"count":42,"ids":[9007199254740993,1]}');
