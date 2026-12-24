-- Fixture for filtering on values of log lines that the query builder would otherwise render
-- as SQL rather than as quoted strings: a user agent with parentheses in a JSON attribute column,
-- a Map attribute column and a plain column, a value with a quote, a value that ends in a
-- backslash and a value with a Grafana variable in the JSON column, and a log message with a
-- quote. The newest row holds all of them. The e2e tests in
-- tests/e2e/filters/filterValueLiterals.spec.ts filter for and against them from the log details
-- and search the log messages for the quote.

CREATE DATABASE IF NOT EXISTS e2e_test;

-- The JSON type is stable from ClickHouse 25.3 onwards (see seed.sql).
SET enable_json_type = 1;

DROP TABLE IF EXISTS e2e_test.filter_value_literals;
-- Dropped and recreated on every load so re-running the e2e-data-loader
-- (e.g. docker compose up against an existing stack) cannot duplicate rows.
CREATE TABLE e2e_test.filter_value_literals
(
    timestamp  DateTime,
    message    String,
    client     String,
    tags       Map(String, String),
    attributes JSON
)
ENGINE = MergeTree
ORDER BY timestamp;

INSERT INTO e2e_test.filter_value_literals (timestamp, message, client, tags, attributes) VALUES
    ('2024-03-15 10:00:00', 'page view', 'curl/8.5.0', {'agent': 'curl/8.5.0'},
     '{"agent":"curl/8.5.0","note":"plain","path":"/tmp","wait":"1s"}'),
    ('2024-03-15 10:01:00', 'page view', 'curl/8.5.0', {'agent': 'curl/8.5.0'},
     '{"agent":"curl/8.5.0","note":"plain","path":"/var","wait":"1s"}'),
    ('2024-03-15 10:02:00', 'can''t reach the upstream', 'Mozilla/5.0 (X11; Linux x86_64)',
     {'agent': 'Mozilla/5.0 (X11; Linux x86_64)'},
     '{"agent":"Mozilla/5.0 (X11; Linux x86_64)","note":"it''s cached","path":"C:\\\\temp\\\\","wait":"sleep $__interval"}');
