-- Fixture for the compact view's first logs query on an OTel logs table that still has
-- `TimestampTime`: the clickhouseexporter layout before v0.151.0, which matches the
-- plugin's 1.2.9 OTel schema entry. With Use OTel on auto, the schema entry is detected
-- from the table's columns, so the query built before the columns load uses the other
-- entry and filters on `Timestamp`. The e2e test (tests/e2e/editor/compactMode.spec.ts) checks
-- that the query Explore shows filters on `TimestampTime`, the column the table is
-- sorted and partitioned by.

CREATE DATABASE IF NOT EXISTS e2e_test;

DROP TABLE IF EXISTS e2e_test.otel_logs_v150;
-- Dropped and recreated on every load so re-running the e2e-data-loader
-- (e.g. docker compose up against an existing stack) cannot duplicate rows.
CREATE TABLE e2e_test.otel_logs_v150
(
    Timestamp           DateTime64(9),
    TimestampTime       DateTime DEFAULT toDateTime(Timestamp),
    TraceId             String,
    SpanId              String,
    TraceFlags          UInt8,
    SeverityText        LowCardinality(String),
    SeverityNumber      UInt8,
    ServiceName         LowCardinality(String),
    Body                String,
    ResourceSchemaUrl   LowCardinality(String),
    ResourceAttributes  Map(LowCardinality(String), String),
    ScopeSchemaUrl      LowCardinality(String),
    ScopeName           String,
    ScopeVersion        LowCardinality(String),
    ScopeAttributes     Map(LowCardinality(String), String),
    LogAttributes       Map(LowCardinality(String), String)
)
ENGINE = MergeTree
PARTITION BY toDate(TimestampTime)
ORDER BY (ServiceName, TimestampTime, Timestamp);

INSERT INTO e2e_test.otel_logs_v150
    (Timestamp, TraceId, SpanId, TraceFlags, SeverityText, SeverityNumber, ServiceName, Body, ResourceSchemaUrl, ResourceAttributes, ScopeSchemaUrl, ScopeName, ScopeVersion, ScopeAttributes, LogAttributes) VALUES
    ('2024-03-15 10:00:00.000', 'e2e-v150-trace-1', 'span-1', 1, 'INFO',  9,  'checkout', 'cart loaded',            '', map(), '', '', '', map(), map()),
    ('2024-03-15 10:00:01.000', 'e2e-v150-trace-1', 'span-2', 1, 'WARN',  13, 'checkout', 'payment retry scheduled', '', map(), '', '', '', map(), map()),
    ('2024-03-15 10:00:02.000', 'e2e-v150-trace-1', 'span-3', 1, 'ERROR', 17, 'checkout', 'payment declined',        '', map(), '', '', '', map(), map()),
    ('2024-03-15 10:00:03.000', 'e2e-v150-trace-2', 'span-4', 1, 'INFO',  9,  'shipping', 'label printed',           '', map(), '', '', '', map(), map()),
    ('2024-03-15 10:00:04.000', 'e2e-v150-trace-2', 'span-5', 1, 'INFO',  9,  'shipping', 'parcel handed over',      '', map(), '', '', '', map(), map());
