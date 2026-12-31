import {
  AggregateType,
  BuilderMode,
  ColumnHint,
  FilterOperator,
  OrderByDirection,
  QueryBuilderOptions,
  QueryType,
  SelectedColumn,
  TimeUnit,
} from 'types/queryBuilder';
import {
  _testExports,
  generateSql,
  getColumnByHint,
  getColumnIndexByHint,
  getColumnsByHints,
  isAggregateQuery,
  isPlainStringValue,
  JSON_SENTINEL_KEY,
} from './sqlGenerator';
import { getQueryOptionsFromSql } from 'components/queryBuilder/utils';

describe('SQL Generator', () => {
  it('generates simple table query', () => {
    const opts: QueryBuilderOptions = {
      database: 'default',
      table: 'sample',
      queryType: QueryType.Table,
      columns: [
        { name: 'a', type: 'UInt64' },
        { name: 'b', type: 'String' },
        { name: 'c', type: 'String' },
      ],
      limit: 1000,
      filters: [
        {
          filterType: 'custom',
          key: 'b',
          type: 'String',
          condition: 'AND',
          operator: FilterOperator.IsNotNull,
        },
      ],
      orderBy: [],
    };

    const expectedSqlParts = ['SELECT a, b, c FROM "default"."sample"', 'WHERE ( b IS NOT NULL ) LIMIT 1000'];

    const sql = generateSql(opts);
    expect(sql).toEqual(expectedSqlParts.join(' '));
  });

  it('uses bracket access for a Map map-key filter and dot access for a JSON map-key filter', () => {
    const mapOpts: QueryBuilderOptions = {
      database: 'default',
      table: 'otel_logs',
      queryType: QueryType.Table,
      columns: [{ name: 'Body', type: 'String' }],
      limit: 1000,
      filters: [
        {
          filterType: 'custom',
          key: 'LogAttributes',
          mapKey: 'method',
          type: 'Map(String, String)',
          condition: 'AND',
          operator: FilterOperator.Equals,
          value: 'F',
        },
      ],
      orderBy: [],
    };
    const mapSql = generateSql(mapOpts);
    expect(mapSql).toContain("LogAttributes['method'] = 'F'");
    expect(mapSql).not.toContain('LogAttributes.`method`');

    const jsonOpts: QueryBuilderOptions = {
      ...mapOpts,
      filters: [
        {
          filterType: 'custom',
          key: 'LogAttributes',
          mapKey: 'method',
          type: 'JSON',
          condition: 'AND',
          operator: FilterOperator.Equals,
          value: 'F',
        },
      ],
    };
    const jsonSql = generateSql(jsonOpts);
    expect(jsonSql).toContain('LogAttributes.`method`');
  });

  // Log-context filters are declared with sentinel type 'string', but JSON-typed
  // attribute columns can carry numeric values at runtime. See getLogRowContext.
  it('renders a numeric value on a string-typed filter without throwing', () => {
    const opts: QueryBuilderOptions = {
      database: 'default',
      table: 'otel_logs',
      queryType: QueryType.Table,
      columns: [{ name: 'Body', type: 'String' }],
      limit: 1000,
      filters: [
        {
          filterType: 'custom',
          key: "LogAttributes['bytes']",
          type: 'string',
          condition: 'AND',
          operator: FilterOperator.Equals,
          value: 42,
        },
      ],
      orderBy: [],
    };

    const sql = generateSql(opts);
    expect(sql).toContain("LogAttributes['bytes'] = 42");
  });

  it('generates aggregate table query', () => {
    const opts: QueryBuilderOptions = {
      database: 'default',
      table: 'sample',
      queryType: QueryType.Table,
      mode: BuilderMode.Aggregate,
      columns: [
        { name: 'a', type: 'DateTime' },
        { name: 'b', type: 'String' },
        { name: 'c', type: 'String' },
      ],
      aggregates: [{ aggregateType: AggregateType.Count, column: '*', alias: 'd' }],
      limit: 1000,
      filters: [
        {
          filterType: 'custom',
          key: 'b',
          type: 'String',
          condition: 'AND',
          operator: FilterOperator.IsNotNull,
        },
      ],
      groupBy: ['a'],
      orderBy: [],
    };

    const expectedSqlParts = [
      'SELECT a, b, c, count(*) as d FROM "default"."sample"',
      'WHERE ( b IS NOT NULL ) GROUP BY a LIMIT 1000',
    ];

    const sql = generateSql(opts);
    expect(sql).toEqual(expectedSqlParts.join(' '));
  });

  it('generates logs query', () => {
    const opts: QueryBuilderOptions = {
      database: 'default',
      table: 'logs',
      queryType: QueryType.Logs,
      columns: [
        { name: 'log_ts', type: 'DateTime', hint: ColumnHint.Time },
        { name: 'log_level', type: 'String', hint: ColumnHint.LogLevel },
        { name: 'log_body', type: 'String', hint: ColumnHint.LogMessage },
      ],
      limit: 1000,
      filters: [
        {
          filterType: 'custom',
          type: 'datetime',
          key: '',
          condition: 'AND',
          hint: ColumnHint.Time,
          operator: FilterOperator.WithInGrafanaTimeRange,
        },
        {
          filterType: 'custom',
          type: 'String',
          key: '',
          value: 'error',
          condition: 'AND',
          hint: ColumnHint.LogLevel,
          operator: FilterOperator.Equals,
        },
      ],
      orderBy: [{ name: '', hint: ColumnHint.Time, dir: OrderByDirection.DESC }],
    };

    const expectedSqlParts = [
      'SELECT log_ts as "timestamp", log_body as "body", log_level as "level"',
      'FROM "default"."logs"',
      'WHERE ( timestamp >= $__fromTime AND timestamp <= $__toTime )',
      "AND ( level = 'error' )",
      'ORDER BY timestamp DESC LIMIT 1000',
    ];

    const sql = generateSql(opts);
    expect(sql).toEqual(expectedSqlParts.join(' '));
  });

  it('returns an empty query when a logs query has no selected columns', () => {
    // Cold-load transient in the compact editor: a non-OTel table has no columns until the
    // schema fetch resolves and the default-column hooks run. Emitting `SELECT  FROM table`
    // would be rejected by ClickHouse with a syntax error, so the generator emits nothing.
    const opts: QueryBuilderOptions = {
      database: 'system',
      table: 'query_log',
      queryType: QueryType.Logs,
      columns: [],
      limit: 1000,
    };

    expect(generateSql(opts)).toEqual('');
  });

  // Regression test for #1882: opentelemetry-collector-contrib clickhouseexporter v0.151.0
  // dropped the TimestampTime column from otel_logs. The default WHERE filter and ORDER BY
  // entries the logs query builder installs reference ColumnHint.FilterTime; when that hint
  // isn't mapped (the 1.3.0 OTel schema), the generator must fall back to ColumnHint.Time and
  // emit `Timestamp`, not `TimestampTime`.
  it('falls back to Time column when FilterTime is unmapped (collector-contrib v0.151.0+ schema)', () => {
    const opts: QueryBuilderOptions = {
      database: 'otel',
      table: 'otel_logs',
      queryType: QueryType.Logs,
      columns: [
        { name: 'Timestamp', type: 'DateTime64(9)', hint: ColumnHint.Time },
        { name: 'SeverityText', type: 'String', hint: ColumnHint.LogLevel },
        { name: 'Body', type: 'String', hint: ColumnHint.LogMessage },
      ],
      limit: 1000,
      filters: [
        {
          filterType: 'custom',
          type: 'datetime',
          key: '',
          condition: 'AND',
          hint: ColumnHint.FilterTime,
          operator: FilterOperator.WithInGrafanaTimeRange,
        },
      ],
      orderBy: [
        { name: '', hint: ColumnHint.FilterTime, dir: OrderByDirection.DESC, default: true },
        { name: '', hint: ColumnHint.Time, dir: OrderByDirection.DESC, default: true },
      ],
    };

    const expectedSqlParts = [
      'SELECT Timestamp as "timestamp", Body as "body", SeverityText as "level"',
      'FROM "otel"."otel_logs"',
      'WHERE ( timestamp >= $__fromTime_ms AND timestamp < $__toTime_ms + INTERVAL 1 MILLISECOND )',
      'ORDER BY timestamp DESC LIMIT 1000',
    ];

    const sql = generateSql(opts);
    expect(sql).toEqual(expectedSqlParts.join(' '));
    expect(sql).not.toContain('TimestampTime');
  });

  // Companion to the v0.151.0 test above: when both FilterTime and Time are mapped (the older
  // 1.2.9 schema where otel_logs has both `TimestampTime` and `Timestamp` columns), the grouped
  // ORDER BY must still emit `(TimestampTime, Timestamp) DESC` and the WHERE filter must use
  // `TimestampTime`. Locks in the pre-0.151 behavior so re-pointing `latest` to 1.3.0 doesn't
  // silently regress users on the older schema.
  it('emits TimestampTime when FilterTime is mapped (collector-contrib v0.150.x and earlier schema)', () => {
    const opts: QueryBuilderOptions = {
      database: 'otel',
      table: 'otel_logs',
      queryType: QueryType.Logs,
      columns: [
        { name: 'TimestampTime', type: 'DateTime', hint: ColumnHint.FilterTime },
        { name: 'Timestamp', type: 'DateTime64(9)', hint: ColumnHint.Time },
        { name: 'SeverityText', type: 'String', hint: ColumnHint.LogLevel },
        { name: 'Body', type: 'String', hint: ColumnHint.LogMessage },
      ],
      limit: 1000,
      filters: [
        {
          filterType: 'custom',
          type: 'datetime',
          key: '',
          condition: 'AND',
          hint: ColumnHint.FilterTime,
          operator: FilterOperator.WithInGrafanaTimeRange,
        },
      ],
      orderBy: [
        { name: '', hint: ColumnHint.FilterTime, dir: OrderByDirection.DESC, default: true },
        { name: '', hint: ColumnHint.Time, dir: OrderByDirection.DESC, default: true },
      ],
    };

    // The FilterTime column (TimestampTime) is used verbatim in the WHERE clause, which keeps partition and
    // primary key pruning. The Time column adds a millisecond bound so a logs page that starts inside a busy
    // second makes progress. Both are grouped in the ORDER BY via the Time column's alias ("timestamp").
    const expectedSqlParts = [
      'SELECT Timestamp as "timestamp", Body as "body", SeverityText as "level"',
      'FROM "otel"."otel_logs"',
      'WHERE ( TimestampTime >= $__fromTime AND TimestampTime <= $__toTime )',
      'AND ( timestamp >= $__fromTime_ms AND timestamp < $__toTime_ms + INTERVAL 1 MILLISECOND )',
      'ORDER BY (TimestampTime, timestamp) DESC LIMIT 1000',
    ];

    const sql = generateSql(opts);
    expect(sql).toEqual(expectedSqlParts.join(' '));
  });

  it('does not add a millisecond bound when the logs time column is only second precision', () => {
    const opts: QueryBuilderOptions = {
      database: 'otel',
      table: 'otel_logs',
      queryType: QueryType.Logs,
      columns: [
        { name: 'TimestampTime', type: 'DateTime', hint: ColumnHint.FilterTime },
        { name: 'Timestamp', type: 'DateTime', hint: ColumnHint.Time },
        { name: 'Body', type: 'String', hint: ColumnHint.LogMessage },
      ],
      limit: 1000,
      filters: [
        {
          filterType: 'custom',
          type: 'datetime',
          key: '',
          condition: 'AND',
          hint: ColumnHint.FilterTime,
          operator: FilterOperator.WithInGrafanaTimeRange,
        },
      ],
    };

    const sql = generateSql(opts);
    expect(sql).toContain('TimestampTime >= $__fromTime AND TimestampTime <= $__toTime');
    expect(sql).not.toContain('_ms');
  });

  it('generates simple time series query', () => {
    const opts: QueryBuilderOptions = {
      database: 'default',
      table: 'time_data',
      queryType: QueryType.TimeSeries,
      columns: [
        { name: 'time_field', type: 'DateTime', hint: ColumnHint.Time },
        { name: 'number_field', type: 'UInt64' },
      ],
      limit: 100,
      filters: [
        {
          filterType: 'custom',
          key: 'number_field',
          type: 'UInt64',
          condition: 'AND',
          operator: FilterOperator.GreaterThan,
          value: 0,
        },
      ],
      orderBy: [{ name: '', hint: ColumnHint.Time, dir: OrderByDirection.ASC }],
    };
    const expectedSqlParts = [
      'SELECT time_field as "time", number_field',
      'FROM "default"."time_data" WHERE ( number_field > 0 )',
      'ORDER BY time ASC LIMIT 100',
    ];

    const sql = generateSql(opts);
    expect(sql).toEqual(expectedSqlParts.join(' '));
  });

  it('generates aggregate time series query', () => {
    const opts: QueryBuilderOptions = {
      database: 'default',
      table: 'time_data',
      queryType: QueryType.TimeSeries,
      columns: [
        { name: 'time_field', type: 'DateTime', hint: ColumnHint.Time },
        { name: 'number_field', type: 'UInt64' },
      ],
      limit: 100,
      aggregates: [{ aggregateType: AggregateType.Sum, column: 'number_field', alias: 'total' }],
      filters: [
        {
          filterType: 'custom',
          key: 'number_field',
          type: 'UInt64',
          condition: 'AND',
          operator: FilterOperator.GreaterThan,
          value: 0,
        },
      ],
      orderBy: [{ name: '', hint: ColumnHint.Time, dir: OrderByDirection.ASC }],
    };
    const expectedSqlParts = [
      'SELECT time_field as "time", number_field, sum(number_field) as total',
      'FROM "default"."time_data" WHERE ( number_field > 0 )',
      'GROUP BY time ORDER BY time ASC LIMIT 100',
    ];

    const sql = generateSql(opts);
    expect(sql).toEqual(expectedSqlParts.join(' '));
  });

  it.each([
    ['DateTime', '$__timeInterval'],
    ['Nullable(DateTime)', '$__timeInterval'],
    ["DateTime('UTC')", '$__timeInterval'],
    ['Date', '$__timeInterval'],
    [undefined, '$__timeInterval'],
    ['DateTime64(3)', '$__timeInterval_ms'],
    ["DateTime64(9, 'UTC')", '$__timeInterval_ms'],
    ['Nullable(DateTime64(6))', '$__timeInterval_ms'],
    ['LowCardinality(Nullable(DateTime64(3)))', '$__timeInterval_ms'],
  ])('buckets a %s time column in aggregate time series mode with %s', (type, macro) => {
    const opts: QueryBuilderOptions = {
      database: 'default',
      table: 'time_data',
      queryType: QueryType.TimeSeries,
      mode: BuilderMode.Trend,
      columns: [{ name: 'ts', type, hint: ColumnHint.Time }],
      aggregates: [{ aggregateType: AggregateType.Count, column: '*', alias: 'n' }],
    };
    expect(generateSql(opts)).toEqual(
      `SELECT ${macro}(ts) as "time", count(*) as n FROM "default"."time_data" GROUP BY time`
    );
  });

  it.each([
    ['p95 latency', 'p95_latency'],
    ['p95-latency', '"p95-latency"'],
    ['95th', '"95th"'],
    ['avg(x)', '"avg(x)"'],
    ['say "hi"', '"say_""hi"""'],
  ])('renders the aggregate alias %j as %s', (alias, expected) => {
    const aggregates = [{ aggregateType: AggregateType.Max, column: 'x', alias }];
    const trend: QueryBuilderOptions = {
      database: 'default',
      table: 't',
      queryType: QueryType.TimeSeries,
      mode: BuilderMode.Trend,
      columns: [{ name: 'ts', type: 'DateTime', hint: ColumnHint.Time }],
      aggregates,
    };
    expect(generateSql(trend)).toContain(`max(x) as ${expected}`);

    const simple: QueryBuilderOptions = { ...trend, mode: BuilderMode.List };
    expect(generateSql(simple)).toContain(`max(x) as ${expected}`);

    const table: QueryBuilderOptions = {
      database: 'default',
      table: 't',
      queryType: QueryType.Table,
      mode: BuilderMode.Aggregate,
      columns: [],
      aggregates,
    };
    expect(generateSql(table)).toEqual(`SELECT max(x) as ${expected} FROM "default"."t"`);
  });

  it('generates trace ID query without OTel enabled', () => {
    const opts: QueryBuilderOptions = {
      database: 'default',
      table: 'otel_traces',
      queryType: QueryType.Traces,
      columns: [
        { name: 'TraceId', type: 'String', hint: ColumnHint.TraceId },
        { name: 'SpanId', type: 'String', hint: ColumnHint.TraceSpanId },
        { name: 'ParentSpanId', type: 'String', hint: ColumnHint.TraceParentSpanId },
        { name: 'ServiceName', type: 'LowCardinality(String)', hint: ColumnHint.TraceServiceName },
        { name: 'SpanName', type: 'LowCardinality(String)', hint: ColumnHint.TraceOperationName },
        { name: 'Timestamp', type: 'DateTime64(9)', hint: ColumnHint.Time },
        { name: 'Duration', type: 'Int64', hint: ColumnHint.TraceDurationTime },
        { name: 'SpanAttributes', type: 'Map(LowCardinality(String), String)', hint: ColumnHint.TraceTags },
        { name: 'ResourceAttributes', type: 'Map(LowCardinality(String), String)', hint: ColumnHint.TraceServiceTags },
        { name: 'StatusCode', type: 'LowCardinality(String)', hint: ColumnHint.TraceStatusCode },
      ],
      filters: [],
      meta: {
        minimized: true,
        otelEnabled: false,
        otelVersion: 'latest',
        traceDurationUnit: TimeUnit.Nanoseconds,
        isTraceIdMode: true,
        traceId: 'abcdefg',
      },
      limit: 1000,
      orderBy: [],
    };
    const expectedSqlParts = [
      'SELECT "TraceId" as traceID, "SpanId" as spanID, "ParentSpanId" as parentSpanID,',
      '"ServiceName" as serviceName, "SpanName" as operationName, multiply(toUnixTimestamp64Nano("Timestamp"), 0.000001) as startTime,',
      'multiply("Duration", 0.000001) as duration,',
      `arrayMap(key -> map('key', key, 'value',"SpanAttributes"[key]),`,
      `mapKeys("SpanAttributes")) as tags,`,
      `arrayMap(key -> map('key', key, 'value',"ResourceAttributes"[key]), mapKeys("ResourceAttributes")) as serviceTags,`,
      `if("StatusCode" IN ('Error', 'STATUS_CODE_ERROR'), 2, 0) as statusCode`,
      `FROM "default"."otel_traces" WHERE traceID = 'abcdefg'`,
    ];

    const sql = generateSql(opts);
    expect(sql).toEqual(expectedSqlParts.join(' '));
  });

  it('generates trace ID query with JSON-typed tags columns', () => {
    const opts: QueryBuilderOptions = {
      database: 'default',
      table: 'otel_traces',
      queryType: QueryType.Traces,
      columns: [
        { name: 'TraceId', type: 'String', hint: ColumnHint.TraceId },
        { name: 'SpanId', type: 'String', hint: ColumnHint.TraceSpanId },
        { name: 'ParentSpanId', type: 'String', hint: ColumnHint.TraceParentSpanId },
        { name: 'ServiceName', type: 'LowCardinality(String)', hint: ColumnHint.TraceServiceName },
        { name: 'SpanName', type: 'LowCardinality(String)', hint: ColumnHint.TraceOperationName },
        { name: 'Timestamp', type: 'DateTime64(9)', hint: ColumnHint.Time },
        { name: 'Duration', type: 'Int64', hint: ColumnHint.TraceDurationTime },
        { name: 'SpanAttributes', type: 'JSON', hint: ColumnHint.TraceTags },
        { name: 'ResourceAttributes', type: 'JSON', hint: ColumnHint.TraceServiceTags },
      ],
      filters: [],
      meta: {
        minimized: true,
        otelEnabled: false,
        traceDurationUnit: TimeUnit.Nanoseconds,
        isTraceIdMode: true,
        traceId: 'abcdefg',
      },
      limit: 1000,
      orderBy: [],
    };

    const sql = generateSql(opts);

    expect(sql).toContain('"SpanAttributes" as tags');
    expect(sql).toContain('"ResourceAttributes" as serviceTags');
    expect(sql).not.toContain('JSONAllPaths("SpanAttributes")');
    expect(sql).not.toContain('JSONAllPaths("ResourceAttributes")');
    expect(sql).not.toContain('mapKeys("SpanAttributes")');
    expect(sql).not.toContain('mapKeys("ResourceAttributes")');
    expect(sql).not.toContain('CAST');
  });

  it.each([
    { traceId: "O'Brien", hasTraceTimestampTable: false, expected: "traceID = 'O\\'Brien'" },
    { traceId: 'C:\\temp\\', hasTraceTimestampTable: false, expected: "traceID = 'C:\\\\temp\\\\'" },
    { traceId: "O'Brien", hasTraceTimestampTable: true, expected: "'O\\'Brien' as __gf_trace_id," },
    {
      traceId: 'a value that ends with a backslash\\',
      hasTraceTimestampTable: true,
      expected: "'a value that ends with a backslash\\\\' as __gf_trace_id,",
    },
    { traceId: 'abcdefg', hasTraceTimestampTable: false, expected: "traceID = 'abcdefg'" },
    { traceId: '$traceId', hasTraceTimestampTable: false, expected: "traceID = '$traceId'" },
    { traceId: '${__value.raw}', hasTraceTimestampTable: true, expected: "'${__value.raw}' as __gf_trace_id," },
  ])(
    'keeps the text of trace ID $traceId (timestamp table: $hasTraceTimestampTable)',
    ({ traceId, hasTraceTimestampTable, expected }) => {
      const sql = generateSql({
        database: 'otel',
        table: 'otel_traces',
        queryType: QueryType.Traces,
        columns: [
          { name: 'TraceId', type: 'String', hint: ColumnHint.TraceId },
          { name: 'Timestamp', type: 'DateTime64(9)', hint: ColumnHint.Time },
        ],
        filters: [],
        meta: { isTraceIdMode: true, traceId, hasTraceTimestampTable },
      });

      expect(sql).toContain(expected);
    }
  );

  it('generates trace ID query with JSON-typed tags and events/links columns, flatten nested disabled', () => {
    const opts: QueryBuilderOptions = {
      database: 'default',
      table: 'otel_traces',
      queryType: QueryType.Traces,
      columns: [
        { name: 'TraceId', type: 'String', hint: ColumnHint.TraceId },
        { name: 'SpanId', type: 'String', hint: ColumnHint.TraceSpanId },
        { name: 'ParentSpanId', type: 'String', hint: ColumnHint.TraceParentSpanId },
        { name: 'ServiceName', type: 'LowCardinality(String)', hint: ColumnHint.TraceServiceName },
        { name: 'SpanName', type: 'LowCardinality(String)', hint: ColumnHint.TraceOperationName },
        { name: 'Timestamp', type: 'DateTime64(9)', hint: ColumnHint.Time },
        { name: 'Duration', type: 'Int64', hint: ColumnHint.TraceDurationTime },
        { name: 'SpanAttributes', type: 'JSON', hint: ColumnHint.TraceTags },
        { name: 'ResourceAttributes', type: 'JSON', hint: ColumnHint.TraceServiceTags },
      ],
      filters: [],
      meta: {
        minimized: true,
        otelEnabled: true,
        otelVersion: 'latest',
        traceDurationUnit: TimeUnit.Nanoseconds,
        isTraceIdMode: true,
        traceId: 'abcdefg',
        flattenNested: false,
        traceEventsColumnPrefix: 'Events',
        traceLinksColumnPrefix: 'Links',
        tagsAreJSON: true,
      },
      limit: 1000,
      orderBy: [],
    };

    const sql = generateSql(opts);

    expect(sql).toContain('"SpanAttributes" as tags');
    expect(sql).toContain('"ResourceAttributes" as serviceTags');
    expect(sql).not.toContain('JSONAllPaths("SpanAttributes")');
    expect(sql).not.toContain('JSONAllPaths("ResourceAttributes")');
    // events/links attributes are passed as raw JSON and expanded client-side
    expect(sql).toContain(`map('key', '${JSON_SENTINEL_KEY}', 'value', toJSONString(attributes))`);
    expect(sql).not.toContain('mapKeys(attributes)');
    expect(sql).not.toContain('CAST');
  });

  it('generates trace ID query with JSON-typed tags and events/links columns, flatten nested enabled', () => {
    const opts: QueryBuilderOptions = {
      database: 'default',
      table: 'otel_traces',
      queryType: QueryType.Traces,
      columns: [
        { name: 'TraceId', type: 'String', hint: ColumnHint.TraceId },
        { name: 'SpanId', type: 'String', hint: ColumnHint.TraceSpanId },
        { name: 'ParentSpanId', type: 'String', hint: ColumnHint.TraceParentSpanId },
        { name: 'ServiceName', type: 'LowCardinality(String)', hint: ColumnHint.TraceServiceName },
        { name: 'SpanName', type: 'LowCardinality(String)', hint: ColumnHint.TraceOperationName },
        { name: 'Timestamp', type: 'DateTime64(9)', hint: ColumnHint.Time },
        { name: 'Duration', type: 'Int64', hint: ColumnHint.TraceDurationTime },
        { name: 'SpanAttributes', type: 'JSON', hint: ColumnHint.TraceTags },
        { name: 'ResourceAttributes', type: 'JSON', hint: ColumnHint.TraceServiceTags },
      ],
      filters: [],
      meta: {
        minimized: true,
        otelEnabled: true,
        otelVersion: 'latest',
        traceDurationUnit: TimeUnit.Nanoseconds,
        isTraceIdMode: true,
        traceId: 'abcdefg',
        flattenNested: true,
        traceEventsColumnPrefix: 'Events',
        traceLinksColumnPrefix: 'Links',
        tagsAreJSON: true,
      },
      limit: 1000,
      orderBy: [],
    };

    const sql = generateSql(opts);

    expect(sql).toContain('"SpanAttributes" as tags');
    expect(sql).toContain('"ResourceAttributes" as serviceTags');
    expect(sql).not.toContain('JSONAllPaths("SpanAttributes")');
    expect(sql).not.toContain('JSONAllPaths("ResourceAttributes")');
    // events/links attributes are passed as raw JSON and expanded client-side
    expect(sql).toContain(`map('key', '${JSON_SENTINEL_KEY}', 'value', toJSONString(event.Attributes))`);
    expect(sql).toContain(`map('key', '${JSON_SENTINEL_KEY}', 'value', toJSONString(link.Attributes))`);
    expect(sql).not.toContain('mapKeys(event.Attributes)');
    expect(sql).not.toContain('mapKeys(link.Attributes)');
    expect(sql).not.toContain('CAST');
  });

  it('generates trace ID query with additional fields, flatten nested disabled', () => {
    const opts: QueryBuilderOptions = {
      database: 'default',
      table: 'otel_traces',
      queryType: QueryType.Traces,
      columns: [
        { name: 'TraceId', type: 'String', hint: ColumnHint.TraceId },
        { name: 'SpanId', type: 'String', hint: ColumnHint.TraceSpanId },
        { name: 'ParentSpanId', type: 'String', hint: ColumnHint.TraceParentSpanId },
        { name: 'ServiceName', type: 'LowCardinality(String)', hint: ColumnHint.TraceServiceName },
        { name: 'SpanName', type: 'LowCardinality(String)', hint: ColumnHint.TraceOperationName },
        { name: 'Timestamp', type: 'DateTime64(9)', hint: ColumnHint.Time },
        { name: 'Duration', type: 'Int64', hint: ColumnHint.TraceDurationTime },
        { name: 'SpanAttributes', type: 'Map(LowCardinality(String), String)', hint: ColumnHint.TraceTags },
        { name: 'ResourceAttributes', type: 'Map(LowCardinality(String), String)', hint: ColumnHint.TraceServiceTags },
        { name: 'StatusCode', type: 'LowCardinality(String)', hint: ColumnHint.TraceStatusCode },
        { name: 'Kind', type: 'String', hint: ColumnHint.TraceKind },
        { name: 'StatusMessage', type: 'String', hint: ColumnHint.TraceStatusMessage },
        { name: 'InstrumentationLibraryName', type: 'String', hint: ColumnHint.TraceInstrumentationLibraryName },
        { name: 'InstrumentationLibraryVersion', type: 'String', hint: ColumnHint.TraceInstrumentationLibraryVersion },
        { name: 'TraceState', type: 'String', hint: ColumnHint.TraceState },
      ],
      filters: [],
      meta: {
        minimized: true,
        otelEnabled: true,
        otelVersion: 'latest',
        traceDurationUnit: TimeUnit.Nanoseconds,
        isTraceIdMode: true,
        traceId: 'abcdefg',
        flattenNested: false,
        traceEventsColumnPrefix: 'Events',
        traceLinksColumnPrefix: 'Links',
        hasTraceTimestampTable: true,
      },
      limit: 1000,
      orderBy: [],
    };

    const expectedSqlParts = [
      `WITH 'abcdefg' as __gf_trace_id, (SELECT min(Start) FROM "default"."otel_traces_trace_id_ts" WHERE TraceId = __gf_trace_id) as __gf_trace_start,`,
      `(SELECT max(End) + 1 FROM "default"."otel_traces_trace_id_ts" WHERE TraceId = __gf_trace_id) as __gf_trace_end`,
      'SELECT "TraceId" as traceID, "SpanId" as spanID, "ParentSpanId" as parentSpanID,',
      '"ServiceName" as serviceName, "SpanName" as operationName, multiply(toUnixTimestamp64Nano("Timestamp"), 0.000001) as startTime,',
      'multiply("Duration", 0.000001) as duration,',
      `arrayMap(key -> map('key', key, 'value',"SpanAttributes"[key]),`,
      `mapKeys("SpanAttributes")) as tags,`,
      `arrayMap(key -> map('key', key, 'value',"ResourceAttributes"[key]), mapKeys("ResourceAttributes")) as serviceTags,`,
      `if("StatusCode" IN ('Error', 'STATUS_CODE_ERROR'), 2, 0) as statusCode,`,
      `arrayMap((name, timestamp, attributes) -> tuple(name, toString(toUnixTimestamp64Milli(timestamp)), arrayMap(key -> map('key', key, 'value', attributes[key]), mapKeys(attributes)))::Tuple(name String, timestamp String, fields Array(Map(String, String))), "Events".Name, "Events".Timestamp, "Events".Attributes) AS logs,`,
      `arrayMap((traceID, spanID, attributes) -> tuple(traceID, spanID, arrayMap(key -> map('key', key, 'value', attributes[key]), mapKeys(attributes)))::Tuple(traceID String, spanID String, tags Array(Map(String, String))), "Links".TraceId, "Links".SpanId, "Links".Attributes) AS references,`,
      '"Kind" as kind,',
      '"StatusMessage" as statusMessage,',
      '"InstrumentationLibraryName" as instrumentationLibraryName,',
      '"InstrumentationLibraryVersion" as instrumentationLibraryVersion,',
      '"TraceState" as traceState',
      `FROM "default"."otel_traces" WHERE traceID = __gf_trace_id AND "Timestamp" >= __gf_trace_start AND "Timestamp" <= __gf_trace_end`,
    ];

    const sql = generateSql(opts);
    expect(sql).toEqual(expectedSqlParts.join(' '));
  });

  it('generates trace ID query with additional fields, flatten nested enabled', () => {
    const opts: QueryBuilderOptions = {
      database: 'default',
      table: 'otel_traces',
      queryType: QueryType.Traces,
      columns: [
        { name: 'TraceId', type: 'String', hint: ColumnHint.TraceId },
        { name: 'SpanId', type: 'String', hint: ColumnHint.TraceSpanId },
        { name: 'ParentSpanId', type: 'String', hint: ColumnHint.TraceParentSpanId },
        { name: 'ServiceName', type: 'LowCardinality(String)', hint: ColumnHint.TraceServiceName },
        { name: 'SpanName', type: 'LowCardinality(String)', hint: ColumnHint.TraceOperationName },
        { name: 'Timestamp', type: 'DateTime64(9)', hint: ColumnHint.Time },
        { name: 'Duration', type: 'Int64', hint: ColumnHint.TraceDurationTime },
        { name: 'SpanAttributes', type: 'Map(LowCardinality(String), String)', hint: ColumnHint.TraceTags },
        { name: 'ResourceAttributes', type: 'Map(LowCardinality(String), String)', hint: ColumnHint.TraceServiceTags },
        { name: 'StatusCode', type: 'LowCardinality(String)', hint: ColumnHint.TraceStatusCode },
        { name: 'Kind', type: 'String', hint: ColumnHint.TraceKind },
        { name: 'StatusMessage', type: 'String', hint: ColumnHint.TraceStatusMessage },
        { name: 'InstrumentationLibraryName', type: 'String', hint: ColumnHint.TraceInstrumentationLibraryName },
        { name: 'InstrumentationLibraryVersion', type: 'String', hint: ColumnHint.TraceInstrumentationLibraryVersion },
        { name: 'TraceState', type: 'String', hint: ColumnHint.TraceState },
      ],
      filters: [],
      meta: {
        minimized: true,
        otelEnabled: true,
        otelVersion: 'latest',
        traceDurationUnit: TimeUnit.Nanoseconds,
        isTraceIdMode: true,
        traceId: 'abcdefg',
        flattenNested: true,
        traceEventsColumnPrefix: 'Events',
        traceLinksColumnPrefix: 'Links',
        hasTraceTimestampTable: true,
      },
      limit: 1000,
      orderBy: [],
    };

    const expectedSqlParts = [
      `WITH 'abcdefg' as __gf_trace_id, (SELECT min(Start) FROM "default"."otel_traces_trace_id_ts" WHERE TraceId = __gf_trace_id) as __gf_trace_start,`,
      `(SELECT max(End) + 1 FROM "default"."otel_traces_trace_id_ts" WHERE TraceId = __gf_trace_id) as __gf_trace_end`,
      'SELECT "TraceId" as traceID, "SpanId" as spanID, "ParentSpanId" as parentSpanID,',
      '"ServiceName" as serviceName, "SpanName" as operationName, multiply(toUnixTimestamp64Nano("Timestamp"), 0.000001) as startTime,',
      'multiply("Duration", 0.000001) as duration,',
      `arrayMap(key -> map('key', key, 'value',"SpanAttributes"[key]),`,
      `mapKeys("SpanAttributes")) as tags,`,
      `arrayMap(key -> map('key', key, 'value',"ResourceAttributes"[key]), mapKeys("ResourceAttributes")) as serviceTags,`,
      `if("StatusCode" IN ('Error', 'STATUS_CODE_ERROR'), 2, 0) as statusCode,`,
      `arrayMap(event -> tuple(multiply(toFloat64(event.Timestamp), 1000), arrayConcat(arrayMap(key -> map('key', key, 'value', event.Attributes[key]), mapKeys(event.Attributes)), [map('key', 'message', 'value', event.Name)]))::Tuple(timestamp Float64, fields Array(Map(String, String))), "Events") as logs,`,
      `arrayMap(link -> tuple(link.TraceId, link.SpanId, arrayMap(key -> map('key', key, 'value', link.Attributes[key]), mapKeys(link.Attributes)))::Tuple(traceID String, spanID String, tags Array(Map(String, String))), "Links") AS references,`,
      '"Kind" as kind,',
      '"StatusMessage" as statusMessage,',
      '"InstrumentationLibraryName" as instrumentationLibraryName,',
      '"InstrumentationLibraryVersion" as instrumentationLibraryVersion,',
      '"TraceState" as traceState',
      `FROM "default"."otel_traces" WHERE traceID = __gf_trace_id AND "Timestamp" >= __gf_trace_start AND "Timestamp" <= __gf_trace_end`,
    ];

    const sql = generateSql(opts);
    expect(sql).toEqual(expectedSqlParts.join(' '));
  });

  it('generates trace ID query with OTel enabled', () => {
    const opts: QueryBuilderOptions = {
      database: 'default',
      table: 'otel_traces',
      queryType: QueryType.Traces,
      columns: [
        { name: 'TraceId', type: 'String', hint: ColumnHint.TraceId },
        { name: 'SpanId', type: 'String', hint: ColumnHint.TraceSpanId },
        { name: 'ParentSpanId', type: 'String', hint: ColumnHint.TraceParentSpanId },
        { name: 'ServiceName', type: 'LowCardinality(String)', hint: ColumnHint.TraceServiceName },
        { name: 'SpanName', type: 'LowCardinality(String)', hint: ColumnHint.TraceOperationName },
        { name: 'Timestamp', type: 'DateTime64(9)', hint: ColumnHint.Time },
        { name: 'Duration', type: 'Int64', hint: ColumnHint.TraceDurationTime },
        { name: 'SpanAttributes', type: 'Map(LowCardinality(String), String)', hint: ColumnHint.TraceTags },
        { name: 'ResourceAttributes', type: 'Map(LowCardinality(String), String)', hint: ColumnHint.TraceServiceTags },
        { name: 'StatusCode', type: 'LowCardinality(String)', hint: ColumnHint.TraceStatusCode },
      ],
      filters: [],
      meta: {
        minimized: true,
        otelEnabled: true,
        otelVersion: 'latest',
        traceDurationUnit: TimeUnit.Nanoseconds,
        isTraceIdMode: true,
        traceId: 'abcdefg',
        hasTraceTimestampTable: true,
      },
      limit: 1000,
      orderBy: [],
    };
    const expectedSqlParts = [
      `WITH 'abcdefg' as __gf_trace_id, (SELECT min(Start) FROM "default"."otel_traces_trace_id_ts" WHERE TraceId = __gf_trace_id) as __gf_trace_start,`,
      `(SELECT max(End) + 1 FROM "default"."otel_traces_trace_id_ts" WHERE TraceId = __gf_trace_id) as __gf_trace_end`,
      'SELECT "TraceId" as traceID, "SpanId" as spanID, "ParentSpanId" as parentSpanID,',
      '"ServiceName" as serviceName, "SpanName" as operationName, multiply(toUnixTimestamp64Nano("Timestamp"), 0.000001) as startTime,',
      'multiply("Duration", 0.000001) as duration,',
      `arrayMap(key -> map('key', key, 'value',"SpanAttributes"[key]),`,
      `mapKeys("SpanAttributes")) as tags,`,
      `arrayMap(key -> map('key', key, 'value',"ResourceAttributes"[key]), mapKeys("ResourceAttributes")) as serviceTags,`,
      `if("StatusCode" IN ('Error', 'STATUS_CODE_ERROR'), 2, 0) as statusCode`,
      `FROM "default"."otel_traces" WHERE traceID = __gf_trace_id AND "Timestamp" >= __gf_trace_start AND "Timestamp" <= __gf_trace_end`,
    ];

    const sql = generateSql(opts);
    expect(sql).toEqual(expectedSqlParts.join(' '));
  });

  it('generates an OTel trace ID query without the time range optimization when the trace timestamp table does not exist ', () => {
    const opts: QueryBuilderOptions = {
      database: 'default',
      table: 'otel_traces',
      queryType: QueryType.Traces,
      columns: [
        { name: 'TraceId', type: 'String', hint: ColumnHint.TraceId },
        { name: 'SpanId', type: 'String', hint: ColumnHint.TraceSpanId },
        { name: 'ParentSpanId', type: 'String', hint: ColumnHint.TraceParentSpanId },
        { name: 'ServiceName', type: 'LowCardinality(String)', hint: ColumnHint.TraceServiceName },
        { name: 'SpanName', type: 'LowCardinality(String)', hint: ColumnHint.TraceOperationName },
        { name: 'Timestamp', type: 'DateTime64(9)', hint: ColumnHint.Time },
        { name: 'Duration', type: 'Int64', hint: ColumnHint.TraceDurationTime },
        { name: 'SpanAttributes', type: 'Map(LowCardinality(String), String)', hint: ColumnHint.TraceTags },
        { name: 'ResourceAttributes', type: 'Map(LowCardinality(String), String)', hint: ColumnHint.TraceServiceTags },
        { name: 'StatusCode', type: 'LowCardinality(String)', hint: ColumnHint.TraceStatusCode },
      ],
      filters: [],
      meta: {
        minimized: true,
        otelEnabled: true,
        otelVersion: 'latest',
        traceDurationUnit: TimeUnit.Nanoseconds,
        isTraceIdMode: true,
        traceId: 'abcdefg',
        hasTraceTimestampTable: false, // trace timestamp table does not exist
      },
      limit: 1000,
      orderBy: [],
    };
    const expectedSqlParts = [
      'SELECT "TraceId" as traceID, "SpanId" as spanID, "ParentSpanId" as parentSpanID,',
      '"ServiceName" as serviceName, "SpanName" as operationName, multiply(toUnixTimestamp64Nano("Timestamp"), 0.000001) as startTime,',
      'multiply("Duration", 0.000001) as duration,',
      `arrayMap(key -> map('key', key, 'value',"SpanAttributes"[key]),`,
      `mapKeys("SpanAttributes")) as tags,`,
      `arrayMap(key -> map('key', key, 'value',"ResourceAttributes"[key]), mapKeys("ResourceAttributes")) as serviceTags,`,
      `if("StatusCode" IN ('Error', 'STATUS_CODE_ERROR'), 2, 0) as statusCode`,
      `FROM "default"."otel_traces" WHERE traceID = 'abcdefg'`,
    ];

    const sql = generateSql(opts);
    expect(sql).toEqual(expectedSqlParts.join(' '));
  });

  it('regression #1541: trace ID query does not apply LIMIT (spans must not be truncated)', () => {
    const opts: QueryBuilderOptions = {
      database: 'default',
      table: 'otel_traces',
      queryType: QueryType.Traces,
      columns: [
        { name: 'TraceId', type: 'String', hint: ColumnHint.TraceId },
        { name: 'SpanId', type: 'String', hint: ColumnHint.TraceSpanId },
        { name: 'Timestamp', type: 'DateTime64(9)', hint: ColumnHint.Time },
      ],
      filters: [],
      meta: {
        minimized: true,
        otelEnabled: false,
        otelVersion: 'latest',
        isTraceIdMode: true,
        traceId: 'abcdefg',
      },
      // Inherited from the trace-search builder; this is the bug: spans of
      // the selected trace must not be capped at this number.
      limit: 3,
      orderBy: [],
    };
    const sql = generateSql(opts);
    expect(sql).not.toMatch(/\bLIMIT\b/);
  });

  it('generates an optimized trace ID query without OTel when a trace timestamp table exists', () => {
    const opts: QueryBuilderOptions = {
      database: 'default',
      table: 'custom_traces',
      queryType: QueryType.Traces,
      columns: [
        { name: 'TraceId', type: 'String', hint: ColumnHint.TraceId },
        { name: 'SpanId', type: 'String', hint: ColumnHint.TraceSpanId },
        { name: 'ParentSpanId', type: 'String', hint: ColumnHint.TraceParentSpanId },
        { name: 'ServiceName', type: 'LowCardinality(String)', hint: ColumnHint.TraceServiceName },
        { name: 'SpanName', type: 'LowCardinality(String)', hint: ColumnHint.TraceOperationName },
        { name: 'Timestamp', type: 'DateTime64(9)', hint: ColumnHint.Time },
        { name: 'Duration', type: 'Int64', hint: ColumnHint.TraceDurationTime },
        { name: 'SpanAttributes', type: 'Map(LowCardinality(String), String)', hint: ColumnHint.TraceTags },
        { name: 'ResourceAttributes', type: 'Map(LowCardinality(String), String)', hint: ColumnHint.TraceServiceTags },
        { name: 'StatusCode', type: 'LowCardinality(String)', hint: ColumnHint.TraceStatusCode },
      ],
      filters: [],
      meta: {
        minimized: true,
        otelEnabled: false,
        otelVersion: undefined,
        traceDurationUnit: TimeUnit.Nanoseconds,
        isTraceIdMode: true,
        traceId: 'abcdefg',
        hasTraceTimestampTable: true,
      },
      limit: 1000,
      orderBy: [],
    };
    const expectedSqlParts = [
      `WITH 'abcdefg' as __gf_trace_id, (SELECT min(Start) FROM "default"."custom_traces_trace_id_ts" WHERE TraceId = __gf_trace_id) as __gf_trace_start,`,
      `(SELECT max(End) + 1 FROM "default"."custom_traces_trace_id_ts" WHERE TraceId = __gf_trace_id) as __gf_trace_end`,
      'SELECT "TraceId" as traceID, "SpanId" as spanID, "ParentSpanId" as parentSpanID,',
      '"ServiceName" as serviceName, "SpanName" as operationName, multiply(toUnixTimestamp64Nano("Timestamp"), 0.000001) as startTime,',
      'multiply("Duration", 0.000001) as duration,',
      `arrayMap(key -> map('key', key, 'value',"SpanAttributes"[key]),`,
      `mapKeys("SpanAttributes")) as tags,`,
      `arrayMap(key -> map('key', key, 'value',"ResourceAttributes"[key]), mapKeys("ResourceAttributes")) as serviceTags,`,
      `if("StatusCode" IN ('Error', 'STATUS_CODE_ERROR'), 2, 0) as statusCode`,
      `FROM "default"."custom_traces" WHERE traceID = __gf_trace_id AND "Timestamp" >= __gf_trace_start AND "Timestamp" <= __gf_trace_end`,
    ];

    const sql = generateSql(opts);
    expect(sql).toEqual(expectedSqlParts.join(' '));
  });

  it('honours a configured traceTimestampTableSuffix in the optimized trace ID query', () => {
    const opts: QueryBuilderOptions = {
      database: 'default',
      table: 'custom_traces',
      queryType: QueryType.Traces,
      columns: [
        { name: 'TraceId', type: 'String', hint: ColumnHint.TraceId },
        { name: 'SpanId', type: 'String', hint: ColumnHint.TraceSpanId },
        { name: 'ParentSpanId', type: 'String', hint: ColumnHint.TraceParentSpanId },
        { name: 'ServiceName', type: 'LowCardinality(String)', hint: ColumnHint.TraceServiceName },
        { name: 'SpanName', type: 'LowCardinality(String)', hint: ColumnHint.TraceOperationName },
        { name: 'Timestamp', type: 'DateTime64(9)', hint: ColumnHint.Time },
        { name: 'Duration', type: 'Int64', hint: ColumnHint.TraceDurationTime },
        { name: 'SpanAttributes', type: 'Map(LowCardinality(String), String)', hint: ColumnHint.TraceTags },
        { name: 'ResourceAttributes', type: 'Map(LowCardinality(String), String)', hint: ColumnHint.TraceServiceTags },
        { name: 'StatusCode', type: 'LowCardinality(String)', hint: ColumnHint.TraceStatusCode },
      ],
      filters: [],
      meta: {
        minimized: true,
        otelEnabled: false,
        otelVersion: undefined,
        traceDurationUnit: TimeUnit.Nanoseconds,
        isTraceIdMode: true,
        traceId: 'abcdefg',
        hasTraceTimestampTable: true,
        traceTimestampTableSuffix: '_ts_index',
      },
      limit: 1000,
      orderBy: [],
    };
    const sql = generateSql(opts);

    expect(sql).toContain('FROM "default"."custom_traces_ts_index"');
    expect(sql).not.toContain('custom_traces_trace_id_ts');
    expect(sql).toContain(`WITH 'abcdefg' as __gf_trace_id`);
    expect(sql).toContain('"Timestamp" >= __gf_trace_start');
  });

  // Regression guard: the WITH aliases must never collide with physical columns
  // on the main traces table. A bare `trace_id` alias is shadowed by a physical
  // `trace_id` column, so `WHERE traceID = trace_id` becomes a tautology and
  // every span in the time window is returned mislabelled with the searched ID.
  it('does not emit WITH aliases that can be shadowed by main-table columns named trace_id/trace_start/trace_end', () => {
    const opts: QueryBuilderOptions = {
      database: 'default',
      table: 'custom_traces',
      queryType: QueryType.Traces,
      columns: [
        { name: 'trace_id', type: 'String', hint: ColumnHint.TraceId },
        { name: 'span_id', type: 'String', hint: ColumnHint.TraceSpanId },
        { name: 'trace_start', type: 'DateTime64(9)', hint: ColumnHint.Time },
        { name: 'duration', type: 'Int64', hint: ColumnHint.TraceDurationTime },
      ],
      filters: [],
      meta: {
        minimized: true,
        otelEnabled: false,
        otelVersion: undefined,
        traceDurationUnit: TimeUnit.Nanoseconds,
        isTraceIdMode: true,
        traceId: 'abcdefg',
        hasTraceTimestampTable: true,
      },
      limit: 1000,
      orderBy: [],
    };
    const sql = generateSql(opts);

    expect(sql).not.toMatch(/\bas trace_id\b/i);
    expect(sql).not.toMatch(/\bas trace_start\b/i);
    expect(sql).not.toMatch(/\bas trace_end\b/i);
    expect(sql).toContain(`WITH 'abcdefg' as __gf_trace_id`);
    expect(sql).toContain('WHERE traceID = __gf_trace_id');
    expect(sql).toContain('"trace_start" >= __gf_trace_start');
    expect(sql).toContain('"trace_start" <= __gf_trace_end');
  });

  it('generates trace search query', () => {
    const opts: QueryBuilderOptions = {
      database: 'default',
      table: 'otel_traces',
      queryType: QueryType.Traces,
      columns: [
        { name: 'TraceId', type: 'String', hint: ColumnHint.TraceId },
        { name: 'SpanId', type: 'String', hint: ColumnHint.TraceSpanId },
        { name: 'ParentSpanId', type: 'String', hint: ColumnHint.TraceParentSpanId },
        { name: 'ServiceName', type: 'LowCardinality(String)', hint: ColumnHint.TraceServiceName },
        { name: 'SpanName', type: 'LowCardinality(String)', hint: ColumnHint.TraceOperationName },
        { name: 'Timestamp', type: 'DateTime64(9)', hint: ColumnHint.Time },
        { name: 'Duration', type: 'Int64', hint: ColumnHint.TraceDurationTime },
        { name: 'SpanAttributes', type: 'Map(LowCardinality(String), String)', hint: ColumnHint.TraceTags },
        { name: 'ResourceAttributes', type: 'Map(LowCardinality(String), String)', hint: ColumnHint.TraceServiceTags },
      ],
      filters: [
        {
          condition: 'AND',
          filterType: 'custom',
          hint: ColumnHint.Time,
          key: '',
          operator: FilterOperator.WithInGrafanaTimeRange,
          type: 'datetime',
        },
        {
          condition: 'AND',
          filterType: 'custom',
          hint: ColumnHint.TraceParentSpanId,
          key: '',
          operator: FilterOperator.IsEmpty,
          type: 'string',
          value: '',
        },
        {
          condition: 'AND',
          filterType: 'custom',
          hint: ColumnHint.TraceDurationTime,
          key: '',
          operator: FilterOperator.GreaterThan,
          type: 'UInt64',
          value: 0,
        },
        {
          condition: 'AND',
          filterType: 'custom',
          hint: ColumnHint.TraceServiceName,
          key: '',
          operator: FilterOperator.IsAnything,
          type: 'string',
          value: '',
        },
      ],
      meta: {
        otelEnabled: true,
        otelVersion: 'latest',
        traceDurationUnit: TimeUnit.Nanoseconds,
      },
      limit: 1000,
      orderBy: [
        { name: '', hint: ColumnHint.Time, dir: OrderByDirection.DESC },
        { name: '', hint: ColumnHint.TraceDurationTime, dir: OrderByDirection.DESC },
      ],
    };
    const expectedSqlParts = [
      'SELECT "TraceId" as traceID, "ServiceName" as serviceName, "SpanName" as operationName,',
      '"Timestamp" as startTime, multiply("Duration", 0.000001) as duration',
      'FROM "default"."otel_traces" WHERE ( Timestamp >= $__fromTime AND Timestamp <= $__toTime )',
      "AND ( ParentSpanId = '' ) AND ( Duration > 0 ) ORDER BY Timestamp DESC, Duration DESC LIMIT 1000",
    ];

    const sql = generateSql(opts);
    expect(sql).toEqual(expectedSqlParts.join(' '));
  });

  it('generates table query with column names containing colons', () => {
    const opts: QueryBuilderOptions = {
      database: 'default',
      table: 'verifications',
      queryType: QueryType.Table,
      columns: [
        { name: 'verification:id', type: 'String' },
        { name: 'my:name', type: 'String' },
        { name: 'regular_column', type: 'String' },
      ],
      limit: 1000,
      filters: [],
      orderBy: [],
    };

    const expectedSqlParts = [
      'SELECT "verification:id", "my:name", regular_column',
      'FROM "default"."verifications" LIMIT 1000',
    ];

    const sql = generateSql(opts);
    expect(sql).toEqual(expectedSqlParts.join(' '));
  });
});

describe('isAggregateQuery', () => {
  it('returns true for aggregate query', () => {
    const builderOptions = {
      aggregates: [{ column: 'foo', aggregateType: AggregateType.Count }],
    } as QueryBuilderOptions;
    expect(isAggregateQuery(builderOptions)).toEqual(true);
  });
  it('returns false for query without aggregates', () => {
    const builderOptions = {} as QueryBuilderOptions;
    expect(isAggregateQuery(builderOptions)).toEqual(false);
  });
});

describe('getColumnByHint', () => {
  it('returns a selected column when present', () => {
    const testColumn = { name: 'time', type: 'datetime', hint: ColumnHint.Time };
    const builderOptions = { columns: [testColumn] } as QueryBuilderOptions;
    expect(getColumnByHint(builderOptions, ColumnHint.Time)).toMatchObject(testColumn);
  });
  it('returns a undefined when column not present', () => {
    const testColumn = { name: 'time', type: 'datetime' };
    const builderOptions = { columns: [testColumn] } as QueryBuilderOptions;
    expect(getColumnByHint(builderOptions, ColumnHint.Time)).toBeUndefined();
  });
});

describe('getColumnIndexByHint', () => {
  it('returns a selected column index when present', () => {
    const testColumns = [{}, { name: 'time', type: 'datetime', hint: ColumnHint.Time }];
    const builderOptions = { columns: testColumns } as QueryBuilderOptions;
    expect(getColumnIndexByHint(builderOptions, ColumnHint.Time)).toEqual(1);
  });
  it('returns -1 when column not present', () => {
    const testColumn = { name: 'time', type: 'datetime' };
    const builderOptions = { columns: [testColumn] } as QueryBuilderOptions;
    expect(getColumnIndexByHint(builderOptions, ColumnHint.Time)).toEqual(-1);
  });
});

describe('getColumnsByHints', () => {
  it('returns selected columns when present', () => {
    const testColumns = [
      { name: 'time', type: 'DateTime', hint: ColumnHint.Time },
      { name: 'level', type: 'String', hint: ColumnHint.LogLevel },
    ];
    const builderOptions = { columns: testColumns } as QueryBuilderOptions;
    expect(getColumnsByHints(builderOptions, [ColumnHint.Time, ColumnHint.LogLevel])).toHaveLength(2);
  });
  it('returns empty array when columns not present', () => {
    const testColumn = { name: 'time', type: 'datetime' };
    const builderOptions = { columns: [testColumn] } as QueryBuilderOptions;
    expect(getColumnsByHints(builderOptions, [ColumnHint.Time])).toHaveLength(0);
  });
});

describe('getColumnIdentifier', () => {
  const cases: Array<{ input: SelectedColumn; expected: string }> = [
    { input: { name: '' }, expected: `` },
    { input: { name: ' ' }, expected: `" "` },
    { input: { name: 'test' }, expected: `test` },
    { input: { name: 'test with space' }, expected: `"test with space"` },
    { input: { name: 'test with alias', alias: 'a' }, expected: `"test with alias" as "a"` },
    { input: { name: 'test_with_alias', alias: 'b' }, expected: `test_with_alias as "b"` },
    { input: { name: '"test" as a', alias: '' }, expected: `"test" as a` },
    { input: { name: 'verification:id' }, expected: `"verification:id"` },
    { input: { name: 'my:name' }, expected: `"my:name"` },
    { input: { name: 'namespace:field:value' }, expected: `"namespace:field:value"` },
    { input: { name: 'verification:id', alias: 'vid' }, expected: `"verification:id" as "vid"` },
    // The ` as ` alias sentinel is case-insensitive so users can hand-write map/array
    // extractions with either lowercase or uppercase AS (e.g. Attributes['http.route'] AS http_route)
    // in the Columns selector. See https://github.com/grafana/clickhouse-datasource/issues/2126.
    { input: { name: `Attributes['http.route'] AS http_route` }, expected: `Attributes['http.route'] AS http_route` },
    { input: { name: `Attributes['http.route'] as http_route` }, expected: `Attributes['http.route'] as http_route` },
    {
      input: { name: `Attributes['http.route']\tAS\thttp_route` },
      expected: `Attributes['http.route']\tAS\thttp_route`,
    },
  ];

  it.each(cases)('returns correct identifier (case %#)', (c) => {
    expect(_testExports.getColumnIdentifier(c.input)).toEqual(c.expected);
  });
});

describe('getTableIdentifier', () => {
  const cases: Array<{ input: { database: string; table: string }; expected: string }> = [
    { input: { database: '', table: '' }, expected: '' },
    { input: { database: 'database', table: '' }, expected: '"database"' },
    { input: { database: 'database', table: 'table' }, expected: '"database"."table"' },
    { input: { database: '', table: 'table' }, expected: '"table"' },
  ];

  it.each(cases)('returns correct identifier (case %#)', (c) => {
    expect(_testExports.getTableIdentifier(c.input.database, c.input.table)).toEqual(c.expected);
  });
});

describe('escapeIdentifier', () => {
  const cases: Array<{ input: string; expected: string }> = [
    { input: '', expected: '' },
    { input: ' ', expected: `" "` },
    { input: 'x', expected: `"x"` },
    { input: 'x x x', expected: `"x x x"` },
    { input: undefined as any as string, expected: `` },
  ];

  it.each(cases)('returns escaped identifier (case %#)', (c) => {
    expect(_testExports.escapeIdentifier(c.input)).toEqual(c.expected);
  });
});

describe('escapeValue', () => {
  const cases: Array<{ input: string; expected: string }> = [
    { input: ``, expected: `''` },
    { input: ` `, expected: `' '` },
    { input: `$variable`, expected: `$variable` },
    { input: `\${variable}`, expected: `\${variable}` },
    { input: `\${variable:singlequote}`, expected: `\${variable:singlequote}` },
    { input: `\${variable.key}`, expected: `\${variable.key}` },
    { input: `\${variable.key:singlequote}`, expected: `\${variable.key:singlequote}` },
    { input: `count(column)`, expected: `count(column)` },
    { input: `'custom expression'`, expected: `'custom expression'` },
    { input: `plain text`, expected: `'plain text'` },
    { input: `text`, expected: `'text'` },
    { input: `"column"`, expected: `"column"` },
    { input: `invalid(`, expected: `invalid(` },
    { input: `invalid)`, expected: `invalid)` },
    { input: `$()'" `, expected: `$()'" ` },
  ];

  it.each(cases)('returns escaped value (case %#)', (c) => {
    expect(_testExports.escapeValue(c.input)).toEqual(c.expected);
  });

  const nonStringCases: Array<{ input: number | boolean; expected: string }> = [
    { input: 42, expected: '42' },
    { input: 4.2, expected: '4.2' },
    { input: 0, expected: '0' },
    { input: true, expected: 'true' },
    { input: false, expected: 'false' },
  ];

  it.each(nonStringCases)('renders non-string primitive unquoted (case %#)', (c) => {
    expect(_testExports.escapeValue(c.input)).toEqual(c.expected);
  });
});

describe('concatQueryParts', () => {
  it('concats query parts', () => {
    const parts = [
      'SELECT',
      '', // empty strings should be ignored
      ' ', // spaces allowed
      '*',
      'FROM',
      'test',
    ];
    const sql = _testExports.concatQueryParts(parts);
    const expectedSql = 'SELECT   * FROM test'; // 3 spaces expected before *
    expect(sql).toEqual(expectedSql);
  });
});

describe('getOrderBy', () => {
  it('returns empty order By', () => {
    const options = {} as QueryBuilderOptions;
    const sql = _testExports.getOrderBy(options);
    const expectedSql = '';
    expect(sql).toEqual(expectedSql);
  });

  it('returns regular order By', () => {
    const options = {
      orderBy: [
        { name: 'normal', dir: OrderByDirection.ASC },
        { name: 'order', dir: OrderByDirection.DESC },
      ],
    } as QueryBuilderOptions;
    const sql = _testExports.getOrderBy(options);
    const expectedSql = 'normal ASC, order DESC';
    expect(sql).toEqual(expectedSql);
  });

  it('returns hinted order By', () => {
    const options = {
      columns: [{ name: 'hinted', hint: ColumnHint.Time }],
      orderBy: [
        { name: '', hint: ColumnHint.Time, dir: OrderByDirection.ASC },
        { name: 'normal', dir: OrderByDirection.ASC },
        { name: 'order', dir: OrderByDirection.DESC },
      ],
    } as QueryBuilderOptions;
    const sql = _testExports.getOrderBy(options);
    const expectedSql = 'hinted ASC, normal ASC, order DESC';
    expect(sql).toEqual(expectedSql);
  });

  describe('when hintsToGroup is set', () => {
    it('groups orderBy columns by hintsToGroup', () => {
      const options = {
        columns: [
          { name: 'TimestampTime', hint: ColumnHint.FilterTime },
          { name: 'Timestamp', hint: ColumnHint.Time },
          { name: 'SeverityText', hint: ColumnHint.LogLevel },
        ],
        orderBy: [
          { name: '', hint: ColumnHint.FilterTime, dir: OrderByDirection.DESC },
          { name: '', hint: ColumnHint.LogLevel, dir: OrderByDirection.ASC },
          { name: '', hint: ColumnHint.Time, dir: OrderByDirection.DESC },
        ],
      } as QueryBuilderOptions;
      const hintsToGroup = new Set([ColumnHint.FilterTime, ColumnHint.Time]);
      const sql = _testExports.getOrderBy(options, hintsToGroup);
      const expectedSql = '(TimestampTime, Timestamp) DESC, SeverityText ASC';
      expect(sql).toEqual(expectedSql);
    });

    it('does not wrap single grouped column in parentheses', () => {
      const options = {
        columns: [
          { name: 'TimestampTime', hint: ColumnHint.FilterTime },
          { name: 'Timestamp', hint: ColumnHint.Time },
          { name: 'SeverityText', hint: ColumnHint.LogLevel },
        ],
        orderBy: [
          { name: '', hint: ColumnHint.FilterTime, dir: OrderByDirection.DESC },
          { name: '', hint: ColumnHint.LogLevel, dir: OrderByDirection.ASC },
        ],
      } as QueryBuilderOptions;
      const hintsToGroup = new Set([ColumnHint.FilterTime, ColumnHint.Time]);
      const sql = _testExports.getOrderBy(options, hintsToGroup);
      const expectedSql = 'TimestampTime DESC, SeverityText ASC';
      expect(sql).toEqual(expectedSql);
    });

    it('uses direction of first grouped item for the whole group', () => {
      const options = {
        columns: [
          { name: 'TimestampTime', hint: ColumnHint.FilterTime },
          { name: 'Timestamp', hint: ColumnHint.Time },
        ],
        orderBy: [
          { name: '', hint: ColumnHint.FilterTime, dir: OrderByDirection.DESC },
          { name: '', hint: ColumnHint.Time, dir: OrderByDirection.ASC },
        ],
      } as QueryBuilderOptions;
      const hintsToGroup = new Set([ColumnHint.FilterTime, ColumnHint.Time]);
      const sql = _testExports.getOrderBy(options, hintsToGroup);
      const expectedSql = '(TimestampTime, Timestamp) DESC';
      expect(sql).toEqual(expectedSql);
    });

    it('inserts hint group at index of first grouped column when mixed with non-grouped columns', () => {
      const options = {
        columns: [
          { name: 'SeverityText', hint: ColumnHint.LogLevel },
          { name: 'TimestampTime', hint: ColumnHint.FilterTime },
          { name: 'Timestamp', hint: ColumnHint.Time },
        ],
        orderBy: [
          { name: '', hint: ColumnHint.LogLevel, dir: OrderByDirection.ASC },
          { name: '', hint: ColumnHint.FilterTime, dir: OrderByDirection.DESC },
          { name: '', hint: ColumnHint.Time, dir: OrderByDirection.DESC },
        ],
      } as QueryBuilderOptions;
      const hintsToGroup = new Set([ColumnHint.FilterTime, ColumnHint.Time]);
      const sql = _testExports.getOrderBy(options, hintsToGroup);
      const expectedSql = 'SeverityText ASC, (TimestampTime, Timestamp) DESC';
      expect(sql).toEqual(expectedSql);
    });
  });
});

describe('getLimit', () => {
  const cases: Array<{ input: number | undefined; expected: string }> = [
    { input: undefined, expected: '' },
    { input: -1, expected: '' },
    { input: 0, expected: '' },
    { input: 1, expected: 'LIMIT 1' },
    { input: 100, expected: 'LIMIT 100' },
    { input: 1000, expected: 'LIMIT 1000' },
  ];

  it.each(cases)('returns correct LIMIT clause (case %#)', (c) => {
    expect(_testExports.getLimit(c.input)).toEqual(c.expected);
  });
});

describe('is*Type', () => {
  it.each<{ input: string; expected: boolean }>([
    { input: 'String', expected: true },
    { input: 'Nullable(String)', expected: true },
    { input: 'LowCardinality(Nullable(String))', expected: true },
    { input: 'FixedString(1)', expected: true },
    { input: 'LowCardinality(Nullable(FixedString(1)))', expected: true },
    { input: 'LowCardinality(FixedString(1))', expected: true },
    { input: 'Nullable(FixedString(1))', expected: true },
    { input: 'Array(String)', expected: false },
  ])('$input isStringType $expected', (c) => {
    expect(_testExports.isStringType(c.input)).toEqual(c.expected);
  });
});

describe('getFilters', () => {
  it('returns empty filter array', () => {
    const options = {} as QueryBuilderOptions;
    const sql = _testExports.getFilters(options);
    const expectedSql = '';
    expect(sql).toEqual(expectedSql);
  });

  it('returns correct IN clause for escaped and unescaped values', () => {
    const options = {
      filters: [
        {
          condition: 'AND',
          filterType: 'custom',
          key: 'col',
          operator: FilterOperator.In,
          type: 'string',
          value: '1, (2), 3, some string, \'another string\', someFunction(123), "column reference"'.split(','),
        },
      ],
    } as QueryBuilderOptions;
    const sql = _testExports.getFilters(options);
    const expectedSql = `( col IN ('1', (2), '3', 'some string', 'another string', someFunction(123), "column reference") )`;
    expect(sql).toEqual(expectedSql);
  });

  // The editor stores IN and NOT IN values as an array for every column type that is not
  // boolean, number or date, not only for String and FixedString (#2225).
  describe.each([FilterOperator.In, FilterOperator.NotIn])('%s filter', (operator) => {
    it.each<{ type: string; value: string[]; list: string }>([
      { type: "Enum8('x' = 1, 'y' = 2, 'z' = 3)", value: ['x', 'y'], list: "('x', 'y')" },
      { type: "Nullable(Enum8('x' = 1, 'y' = 2, 'z' = 3))", value: ['x', 'y'], list: "('x', 'y')" },
      { type: "Enum16('x' = 1, 'y' = 2, 'z' = 3)", value: ['x', 'y'], list: "('x', 'y')" },
      {
        type: 'UUID',
        value: ['61f0c404-5cb3-11e7-907b-a6006ad3dba0', '00000000-0000-0000-0000-000000000000'],
        list: "('61f0c404-5cb3-11e7-907b-a6006ad3dba0', '00000000-0000-0000-0000-000000000000')",
      },
      { type: 'IPv4', value: ['10.0.0.1', '10.0.0.2'], list: "('10.0.0.1', '10.0.0.2')" },
      { type: 'IPv6', value: ['::1', '2001:db8::1'], list: "('::1', '2001:db8::1')" },
      { type: 'Bool', value: ['true', 'false'], list: "('true', 'false')" },
      { type: 'LowCardinality(String)', value: ['x', 'y'], list: "('x', 'y')" },
    ])('renders the values as a list for $type', ({ type, value, list }) => {
      const options = {
        filters: [{ condition: 'AND', filterType: 'custom', key: 'col', operator, type, value }],
      } as QueryBuilderOptions;
      expect(_testExports.getFilters(options)).toEqual(`( col ${operator} ${list} )`);
    });

    const enumType = "Enum8('x' = 1, 'y' = 2)";

    it('wraps a multi-value variable in parentheses on an Enum column', () => {
      // A multi-value variable interpolates to 'x','y', which is only valid inside the parentheses.
      const options = {
        filters: [{ condition: 'AND', filterType: 'custom', key: 'col', operator, type: enumType, value: ['$v'] }],
      } as QueryBuilderOptions;
      expect(_testExports.getFilters(options)).toEqual(`( col ${operator} ($v) )`);
    });

    it('keeps a single string value on an Enum column as one value', () => {
      // The editor always stores an array, but a query saved by hand can hold a plain string.
      const options = {
        filters: [{ condition: 'AND', filterType: 'custom', key: 'col', operator, type: enumType, value: 'x' }],
      } as QueryBuilderOptions;
      expect(_testExports.getFilters(options)).toEqual(`( col ${operator} 'x' )`);
    });
  });

  it('extracts Map value type for mapKey filter with Map(String, String)', () => {
    const options = {
      filters: [
        {
          condition: 'AND',
          filterType: 'custom',
          key: 'ResourceAttributes',
          mapKey: 'service.name',
          operator: FilterOperator.Equals,
          type: 'Map(String, String)',
          value: 'my-service',
        },
      ],
    } as QueryBuilderOptions;
    const sql = _testExports.getFilters(options);
    expect(sql).toEqual(`( ResourceAttributes['service.name'] = 'my-service' )`);
  });

  it('extracts Map value type for mapKey filter with Map(String, UInt64)', () => {
    const options = {
      filters: [
        {
          condition: 'AND',
          filterType: 'custom',
          key: 'NumericMap',
          mapKey: 'count',
          operator: FilterOperator.Equals,
          type: 'Map(String, UInt64)',
          value: 42,
        },
      ],
    } as QueryBuilderOptions;
    const sql = _testExports.getFilters(options);
    expect(sql).toEqual(`( NumericMap['count'] = 42 )`);
  });

  it('extracts Map value type for mapKey filter with Map(LowCardinality(String), String)', () => {
    const options = {
      filters: [
        {
          condition: 'AND',
          filterType: 'custom',
          key: 'SpanAttributes',
          mapKey: 'http.method',
          operator: FilterOperator.Like,
          type: 'Map(LowCardinality(String), String)',
          value: 'GET',
        },
      ],
    } as QueryBuilderOptions;
    const sql = _testExports.getFilters(options);
    expect(sql).toEqual(`( SpanAttributes['http.method'] LIKE '%GET%' )`);
  });

  it('extracts Map value type for mapKey filter with Map(LowCardinality(String), UInt64)', () => {
    const options = {
      filters: [
        {
          condition: 'AND',
          filterType: 'custom',
          key: 'NumericAttrs',
          mapKey: 'retry_count',
          operator: FilterOperator.Equals,
          type: 'Map(LowCardinality(String), UInt64)',
          value: 3,
        },
      ],
    } as QueryBuilderOptions;
    const sql = _testExports.getFilters(options);
    expect(sql).toEqual(`( NumericAttrs['retry_count'] = 3 )`);
  });

  it('generates dot-notation SQL for JSON mapKey filter (basic path)', () => {
    const options = {
      filters: [
        {
          condition: 'AND',
          filterType: 'custom',
          key: 'LogAttributes',
          mapKey: 'request_id',
          operator: FilterOperator.Equals,
          type: 'JSON',
          value: 'abc123',
        },
      ],
    } as QueryBuilderOptions;
    const sql = _testExports.getFilters(options);
    expect(sql).toEqual("( LogAttributes.`request_id`::Nullable(String) = 'abc123' )");
  });

  it('generates dot-notation SQL for JSON mapKey filter (nested path)', () => {
    const options = {
      filters: [
        {
          condition: 'AND',
          filterType: 'custom',
          key: 'SpanAttributes',
          mapKey: 'http.status_code',
          operator: FilterOperator.Equals,
          type: 'JSON',
          value: '200',
        },
      ],
    } as QueryBuilderOptions;
    const sql = _testExports.getFilters(options);
    expect(sql).toEqual("( SpanAttributes.`http`.`status_code`::Nullable(String) = '200' )");
  });

  it('generates correct IN clause for JSON mapKey filter', () => {
    const options = {
      filters: [
        {
          condition: 'AND',
          filterType: 'custom',
          key: 'LogAttributes',
          mapKey: 'level',
          operator: FilterOperator.In,
          type: 'JSON',
          value: ['error', 'warn'],
        },
      ],
    } as QueryBuilderOptions;
    const sql = _testExports.getFilters(options);
    expect(sql).toEqual("( LogAttributes.`level`::Nullable(String) IN ('error', 'warn') )");
  });

  it('generates correct NOT IN clause for JSON mapKey filter', () => {
    const options = {
      filters: [
        {
          condition: 'AND',
          filterType: 'custom',
          key: 'LogAttributes',
          mapKey: 'level',
          operator: FilterOperator.NotIn,
          type: 'JSON',
          value: ['debug', 'trace'],
        },
      ],
    } as QueryBuilderOptions;
    const sql = _testExports.getFilters(options);
    expect(sql).toEqual("( LogAttributes.`level`::Nullable(String) NOT IN ('debug', 'trace') )");
  });

  it('generates LIKE clause for JSON mapKey filter', () => {
    const options = {
      filters: [
        {
          condition: 'AND',
          filterType: 'custom',
          key: 'ResourceAttributes',
          mapKey: 'service.name',
          operator: FilterOperator.Like,
          type: 'JSON',
          value: 'my-service',
        },
      ],
    } as QueryBuilderOptions;
    const sql = _testExports.getFilters(options);
    expect(sql).toEqual("( ResourceAttributes.`service`.`name`::Nullable(String) LIKE '%my-service%' )");
  });

  it('routes a compact popover JSON filter through the JSON accessor, not bare LIKE', () => {
    // The compact filter popover keeps the real column type, which may carry
    // parameters on newer schemas (e.g. JSON(max_dynamic_paths=100)).
    const options = {
      filters: [
        {
          condition: 'AND',
          filterType: 'custom',
          key: 'LogAttributes',
          mapKey: 'service.name',
          operator: FilterOperator.Like,
          type: 'JSON(max_dynamic_paths=100)',
          value: 'grafana',
        },
      ],
    } as QueryBuilderOptions;
    const sql = _testExports.getFilters(options);
    expect(sql).toEqual("( LogAttributes.`service`.`name`::Nullable(String) LIKE '%grafana%' )");
    expect(sql).not.toContain('LogAttributes LIKE');
  });

  it('generates IS NULL clause for JSON mapKey filter', () => {
    const options = {
      filters: [
        {
          condition: 'AND',
          filterType: 'custom',
          key: 'LogAttributes',
          mapKey: 'user_id',
          operator: FilterOperator.IsNull,
          type: 'JSON',
        },
      ],
    } as QueryBuilderOptions;
    const sql = _testExports.getFilters(options);
    expect(sql).toEqual('( LogAttributes.`user_id`::Nullable(String) IS NULL )');
  });

  it('returns complex filter array', () => {
    const options = {
      columns: [{ name: 'hinted', hint: ColumnHint.Time }],
      filters: [
        {
          condition: 'AND',
          filterType: 'custom',
          hint: ColumnHint.Time,
          key: '',
          operator: FilterOperator.WithInGrafanaTimeRange,
          type: 'datetime',
        },
        {
          condition: 'AND',
          filterType: 'custom',
          key: 'text',
          operator: FilterOperator.IsEmpty,
          type: 'string',
          value: '',
        },
        {
          condition: 'AND',
          filterType: 'custom',
          key: 'volume',
          operator: FilterOperator.GreaterThan,
          type: 'UInt64',
          value: 0,
        },
        {
          condition: 'AND',
          filterType: 'custom',
          key: 'should_be_excluded_from_filters',
          operator: FilterOperator.IsAnything,
          type: 'string',
          value: '',
        },
      ],
    } as QueryBuilderOptions;
    const sql = _testExports.getFilters(options);
    const expectedSql = "( hinted >= $__fromTime AND hinted <= $__toTime ) AND ( text = '' ) AND ( volume > 0 )";
    expect(sql).toEqual(expectedSql);
  });
});

describe('isPlainStringValue', () => {
  it.each(['api', 'a b', 'a,b', 'café'])('accepts %j, which escapeValue quotes as is', (value) => {
    expect(isPlainStringValue(value)).toBe(true);
    expect(_testExports.escapeValue(value)).toBe(`'${value}'`);
  });

  it.each(['$x', '(', 'x)', "O'Brien", 'say "hi"', 'c\\d', '[[v]]', ' pad', 'pad '])('rejects %j', (value) => {
    expect(isPlainStringValue(value)).toBe(false);
  });

  it('writes a whole-number LIMIT for a fractional limit', () => {
    const opts: QueryBuilderOptions = {
      database: 'default',
      table: 'sample',
      queryType: QueryType.Table,
      columns: [{ name: 'a', type: 'UInt64' }],
      limit: 12.7,
    };

    expect(generateSql(opts)).toBe('SELECT a FROM "default"."sample" LIMIT 12');
  });

  it('omits the LIMIT for a fractional limit below one', () => {
    const opts: QueryBuilderOptions = {
      database: 'default',
      table: 'sample',
      queryType: QueryType.Table,
      columns: [{ name: 'a', type: 'UInt64' }],
      limit: 0.5,
    };

    expect(generateSql(opts)).toBe('SELECT a FROM "default"."sample"');
  });
});

describe('column names that need quoting outside the column list', () => {
  const table: QueryBuilderOptions = {
    database: 'db',
    table: 'events',
    queryType: QueryType.Table,
    mode: BuilderMode.Aggregate,
    columns: [{ name: 'Service Name' }],
    aggregates: [{ aggregateType: AggregateType.Count, column: 'id', alias: 'total' }],
    groupBy: ['Service Name'],
    filters: [
      {
        filterType: 'custom',
        key: 'Service Name',
        type: 'String',
        condition: 'AND',
        operator: FilterOperator.Equals,
        value: 'cart',
      },
    ],
    orderBy: [{ name: 'Service Name', dir: OrderByDirection.ASC }],
  };

  const tableColumns = new Set(['Service Name', 'id', 'Timestamp', 'Request Bytes']);

  it('quotes a name with a space in the WHERE, GROUP BY and ORDER BY clauses', () => {
    expect(generateSql(table)).toBe(
      `SELECT "Service Name", count(id) as total FROM "db"."events" WHERE ( "Service Name" = 'cart' ) GROUP BY "Service Name" ORDER BY "Service Name" ASC`
    );
  });

  it('reads the generated SQL back into the same builder options', () => {
    const sql = generateSql(table);
    const options = getQueryOptionsFromSql(sql);
    expect(options.groupBy).toEqual(['Service Name']);
    expect(options.orderBy).toEqual([{ name: 'Service Name', dir: OrderByDirection.ASC }]);
    expect(options.filters).toEqual([
      { key: 'Service Name', operator: FilterOperator.Equals, value: 'cart', type: 'string' },
    ]);
    expect(generateSql(options)).toBe(sql);
  });

  it('quotes the Map column of a Map key filter', () => {
    const options: QueryBuilderOptions = {
      ...table,
      mode: BuilderMode.List,
      aggregates: [],
      groupBy: [],
      orderBy: [],
      filters: [
        {
          filterType: 'custom',
          key: 'Resource Attributes',
          mapKey: 'host',
          type: 'Map(String, String)',
          condition: 'AND',
          operator: FilterOperator.Equals,
          value: 'a',
        },
      ],
    };
    expect(generateSql(options)).toContain(`WHERE ( "Resource Attributes"['host'] = 'a' )`);
  });

  it('quotes the group by columns of a time series query', () => {
    const options: QueryBuilderOptions = {
      database: 'db',
      table: 'events',
      queryType: QueryType.TimeSeries,
      mode: BuilderMode.Trend,
      columns: [{ name: 'Timestamp', type: 'DateTime', hint: ColumnHint.Time }],
      aggregates: [{ aggregateType: AggregateType.Count, column: 'id', alias: 'total' }],
      groupBy: ['Service Name'],
    };
    expect(generateSql(options)).toBe(
      `SELECT $__timeInterval(Timestamp) as "time", "Service Name", count(id) as total FROM "db"."events" GROUP BY "Service Name", time`
    );
  });

  it.each([
    'count(id)',
    '"Service Name"',
    "Attributes['a b']",
    '`Service Name`',
    'toStartOfHour(Timestamp) as hour',
    'plain_name',
    'bytes / 1024',
    'a + b',
    'a - b',
    'a * 2 + b',
    'a, b',
    'DISTINCT user',
    'Timestamp::Date',
    'x IS NULL',
    'a AND b',
  ])('leaves %s as written', (name) => {
    const options: QueryBuilderOptions = { ...table, orderBy: [{ name, dir: OrderByDirection.DESC }] };
    expect(generateSql(options, tableColumns)).toContain(`ORDER BY ${name} DESC`);
  });

  it('leaves a cast as written when the table columns are not known', () => {
    const options: QueryBuilderOptions = {
      ...table,
      orderBy: [{ name: 'Timestamp::Date', dir: OrderByDirection.DESC }],
    };
    expect(generateSql(options)).toContain('ORDER BY Timestamp::Date DESC');
  });
  it.each(['bytes / 1024', 'a + b', 'Timestamp::Date', 'x IS NULL'])(
    'does not quote the typed expression %s in GROUP BY or the time series SELECT',
    (g) => {
      const trend: QueryBuilderOptions = {
        database: 'db',
        table: 'events',
        queryType: QueryType.TimeSeries,
        mode: BuilderMode.Trend,
        columns: [{ name: 'Timestamp', type: 'DateTime', hint: ColumnHint.Time }],
        aggregates: [{ aggregateType: AggregateType.Count, column: 'id', alias: 'total' }],
        groupBy: [g],
      };
      const sql = generateSql(trend, tableColumns);
      expect(sql).toContain(`"time", ${g}, count(id) as total`);
      expect(sql).toContain(`GROUP BY ${g}, time`);
      expect(generateSql({ ...table, groupBy: [g] }, tableColumns)).toContain(`GROUP BY ${g}`);
    }
  );

  it('quotes a name with a space and a hyphen the same way the column list does', () => {
    const options: QueryBuilderOptions = {
      ...table,
      columns: [{ name: 'Req-Name x' }],
      groupBy: ['Req-Name x'],
      orderBy: [{ name: 'Req-Name x', dir: OrderByDirection.ASC }],
    };
    expect(generateSql(options)).toBe(
      `SELECT "Req-Name x", count(id) as total FROM "db"."events" WHERE ( "Service Name" = 'cart' ) GROUP BY "Req-Name x" ORDER BY "Req-Name x" ASC`
    );
  });

  it('writes a selected Map access the same way in SELECT and GROUP BY', () => {
    const options: QueryBuilderOptions = {
      ...table,
      columns: [{ name: "Attributes['a b']" }],
      groupBy: ["Attributes['a b']"],
      orderBy: [],
      filters: [],
    };
    expect(generateSql(options)).toBe(
      `SELECT Attributes['a b'], count(id) as total FROM "db"."events" GROUP BY Attributes['a b']`
    );
  });

  it.each([
    ['my total', 'my_total'],
    ['a-b', '"a-b"'],
  ])('orders by the aggregate alias %s as it is selected (%s)', (alias, written) => {
    const options: QueryBuilderOptions = {
      ...table,
      filters: [],
      aggregates: [{ aggregateType: AggregateType.Count, column: 'id', alias }],
      orderBy: [{ name: alias, dir: OrderByDirection.DESC }],
    };
    expect(generateSql(options)).toBe(
      `SELECT "Service Name", count(id) as ${written} FROM "db"."events" GROUP BY "Service Name" ORDER BY ${written} DESC`
    );
  });

  it('orders by an aggregate without an alias using the quoted column', () => {
    const options: QueryBuilderOptions = {
      ...table,
      filters: [],
      aggregates: [{ aggregateType: AggregateType.Sum, column: 'Request Bytes' }],
      orderBy: [{ name: 'sum(Request Bytes)', dir: OrderByDirection.DESC }],
    };
    expect(generateSql(options)).toBe(
      `SELECT "Service Name", sum("Request Bytes") FROM "db"."events" GROUP BY "Service Name" ORDER BY sum("Request Bytes") DESC`
    );
  });

  it.each([
    ['table', QueryType.Table, BuilderMode.Aggregate],
    ['time series', QueryType.TimeSeries, BuilderMode.Trend],
  ])('quotes the column of an aggregate in a %s query', (_n, queryType, mode) => {
    const options: QueryBuilderOptions = {
      database: 'db',
      table: 'events',
      queryType,
      mode,
      columns: [{ name: 'Timestamp', type: 'DateTime', hint: ColumnHint.Time }],
      aggregates: [
        { aggregateType: AggregateType.Sum, column: 'Request Bytes', alias: 'total' },
        { aggregateType: AggregateType.Count, column: '*' },
        { aggregateType: AggregateType.Max, column: 'toFloat64(a b)' },
      ],
      groupBy: [],
    };
    const sql = generateSql(options);
    expect(sql).toContain('sum("Request Bytes") as total');
    expect(sql).toContain('count(*)');
    expect(sql).toContain('max(toFloat64(a b))');
  });

  describe('with the table columns', () => {
    const columns = new Set(['Revenue - USD', "Customer's Name", 'Price [USD]', 'Is Active', 'bytes', 'id']);

    it.each(['Revenue - USD', "Customer's Name", 'Price [USD]', 'Is Active'])(
      'quotes the column %s everywhere it is written and reads it back',
      (name) => {
        const quoted = `"${name}"`;
        const options: QueryBuilderOptions = {
          database: 'db',
          table: 'sales',
          queryType: QueryType.Table,
          mode: BuilderMode.Aggregate,
          columns: [{ name }],
          aggregates: [{ aggregateType: AggregateType.Count, column: 'id', alias: 'total' }],
          groupBy: [name],
          orderBy: [{ name, dir: OrderByDirection.ASC }],
        };
        const sql = generateSql(options, columns);
        expect(sql).toBe(
          `SELECT ${quoted}, count(id) as total FROM "db"."sales" GROUP BY ${quoted} ORDER BY ${quoted} ASC`
        );
        const roundTrip = getQueryOptionsFromSql(sql);
        expect(roundTrip.groupBy).toEqual([name]);
        expect(generateSql({ ...options, columns: roundTrip.columns, groupBy: roundTrip.groupBy }, columns)).toBe(sql);
      }
    );

    it('quotes a column named like a subtraction in a SELECT, a filter and an aggregate', () => {
      const options: QueryBuilderOptions = {
        database: 'db',
        table: 'sales',
        queryType: QueryType.Table,
        mode: BuilderMode.List,
        columns: [{ name: 'Revenue - USD' }],
        aggregates: [{ aggregateType: AggregateType.Sum, column: 'Revenue - USD' }],
        filters: [
          {
            filterType: 'custom',
            key: 'Revenue - USD',
            type: 'Float64',
            condition: 'AND',
            operator: FilterOperator.GreaterThan,
            value: 5,
          },
        ],
      };
      expect(generateSql(options, columns)).toBe(
        `SELECT "Revenue - USD" FROM "db"."sales" WHERE ( "Revenue - USD" > 5 )`
      );
      expect(generateSql({ ...options, mode: BuilderMode.Aggregate }, columns)).toContain('sum("Revenue - USD")');
    });

    it('still leaves an expression on a column that is not in the list as written', () => {
      const options: QueryBuilderOptions = {
        database: 'db',
        table: 'sales',
        queryType: QueryType.Table,
        mode: BuilderMode.List,
        columns: [{ name: 'bytes / 1024' }, { name: 'bytes IS NULL' }],
      };
      expect(generateSql(options, columns)).toBe(`SELECT bytes / 1024, bytes IS NULL FROM "db"."sales"`);
    });

    it('orders by the quoted alias a selected column is given', () => {
      const options: QueryBuilderOptions = {
        database: 'db',
        table: 'sales',
        queryType: QueryType.Table,
        mode: BuilderMode.List,
        columns: [{ name: 'bytes', alias: 'Total Bytes' }],
        orderBy: [{ name: 'Total Bytes', dir: OrderByDirection.DESC }],
      };
      expect(generateSql(options, columns)).toBe(
        `SELECT bytes as "Total Bytes" FROM "db"."sales" ORDER BY "Total Bytes" DESC`
      );
    });
  });
});
