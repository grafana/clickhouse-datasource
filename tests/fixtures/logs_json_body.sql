-- Fixture for a logs table whose JSON body is derived from the raw body: `Body` holds
-- a JSON object on some rows and plain text on others, and `JsonBody` is MATERIALIZED
-- from it with typed paths, so a text row reads every typed path as ''. The table is
-- sorted and partitioned by `TimestampTime`, like the clickhouseexporter layout. The
-- e2e tests in tests/e2e/logsColumns.spec.ts check the value suggestions of a typed
-- path on it.

CREATE DATABASE IF NOT EXISTS e2e_test;

-- The JSON type is stable from ClickHouse 25.3 onwards (see seed.sql).
SET enable_json_type = 1;

DROP TABLE IF EXISTS e2e_test.logs_json_body;
-- Dropped and recreated on every load so re-running the e2e-data-loader
-- (e.g. docker compose up against an existing stack) cannot duplicate rows.
CREATE TABLE e2e_test.logs_json_body
(
    Timestamp      DateTime64(9),
    TimestampTime  DateTime DEFAULT toDateTime(Timestamp),
    ServiceName    LowCardinality(String),
    SeverityText   LowCardinality(String),
    Body           String,
    JsonBody       JSON(`request.method` LowCardinality(String), `request.path` String, `response.status` LowCardinality(String))
                   MATERIALIZED multiIf(JSONType(Body) = 'Object', Body, '{}')
)
ENGINE = MergeTree
PARTITION BY toDate(TimestampTime)
ORDER BY (ServiceName, TimestampTime);

INSERT INTO e2e_test.logs_json_body (Timestamp, ServiceName, SeverityText, Body) VALUES
    ('2024-03-15 10:00:00.000', 'edge', 'INFO',  '{"request":{"method":"GET","path":"/cart"},"response":{"status":"200"},"client":{"agent":"Mozilla/5.0 (X11; Linux x86_64)"}}'),
    ('2024-03-15 10:00:01.000', 'edge', 'INFO',  '{"request":{"method":"POST","path":"/checkout"},"response":{"status":"201"}}'),
    ('2024-03-15 10:00:02.000', 'edge', 'WARN',  'upstream timed out after 30s'),
    ('2024-03-15 10:00:03.000', 'edge', 'INFO',  '{"request":{"method":"GET","path":"/search"},"response":{"status":"200"}}'),
    ('2024-03-15 10:00:04.000', 'edge', 'ERROR', 'failed to parse upstream record'),
    ('2024-03-15 10:00:05.000', 'edge', 'INFO',  '{"request":{"method":"DELETE","path":"/cart/item"},"response":{"status":"204"}}');
