import { ColumnHint } from 'types/queryBuilder';

export default {
  components: {
    Config: {
      ConfigEditor: {
        serverAddress: {
          label: 'Server address',
          placeholder: 'Server address',
          tooltip: 'ClickHouse host address',
          error: 'Server address required',
        },
        serverPort: {
          label: 'Server port',
          insecureNativePort: '9000',
          insecureHttpPort: '8123',
          secureNativePort: '9440',
          secureHttpPort: '8443',
          tooltip: 'ClickHouse server port',
          error: 'Port is required',
        },
        path: {
          label: 'HTTP URL Path',
          tooltip: 'Additional URL path for HTTP requests',
          placeholder: 'additional-path',
        },
        protocol: {
          label: 'Protocol',
          tooltip: 'Native or HTTP for server protocol',
        },
        username: {
          label: 'Username',
          placeholder: 'default',
          tooltip: 'ClickHouse username',
        },
        password: {
          label: 'Password',
          placeholder: 'password',
          tooltip: 'ClickHouse password',
        },
        oauthPassThru: {
          label: 'Forward OAuth Identity',
        },
        oauthPassThruAllowFallback: {
          label: 'Allow service account fallback',
          tooltip:
            'Run queries with no signed-in user (alert rules and other backend queries) using the configured username and password instead of failing them; per-user row policies and quotas will not apply.',
        },
        tlsSkipVerify: {
          label: 'Skip TLS Verify',
          tooltip: 'Skip TLS Verify',
        },
        tlsClientAuth: {
          label: 'TLS Client Auth',
          tooltip: 'TLS Client Auth',
        },
        tlsAuthWithCACert: {
          label: 'With CA Cert',
          tooltip: 'Needed for verifying self-signed TLS Certs',
        },
        tlsCACert: {
          label: 'CA Cert',
          placeholder: 'CA Cert. Begins with -----BEGIN CERTIFICATE-----',
        },
        tlsClientCert: {
          label: 'Client Cert',
          placeholder: 'Client Cert. Begins with -----BEGIN CERTIFICATE-----',
        },
        tlsClientKey: {
          label: 'Client Key',
          placeholder: 'Client Key. Begins with -----BEGIN RSA PRIVATE KEY-----',
        },
        secure: {
          label: 'Secure Connection',
          tooltip: 'Toggle on if the connection is secure',
        },
        secureSocksProxy: {
          label: 'Enable Secure Socks Proxy',
          tooltip: 'Enable proxying the datasource connection through the secure socks proxy to a different network.',
        },
        enableRowLimit: {
          label: 'Enable row limit',
          testid: 'data-testid enable-row-limit-switch',
          tooltip:
            'The plugin always limits query results to the Grafana row limit setting. Enable to also apply the limit on the ClickHouse server, so excess rows are not sent over the network. Ensure the appropriate permissions are set for your user. Defaults to false.',
        },
        hideTableNameInAdhocFilters: {
          label: 'Hide table name in ad hoc filters',
          testid: 'data-testid hide-table-name-in-adhoc-filters-switch',
          tooltip:
            'Show only column names in ad hoc filter keys instead of the full "table.column" format. This simplifies the filter interface when working with schemas that have many tables. Defaults to false.',
        },
      },
      HttpHeadersConfig: {
        title: 'HTTP Headers',
        label: 'Custom HTTP Headers',
        description: 'Add Custom HTTP headers when querying the database',
        headerNameLabel: 'Header Name',
        headerNamePlaceholder: 'X-Custom-Header',
        insecureHeaderValueLabel: 'Header Value',
        secureHeaderValueLabel: 'Secure Header Value',
        secureLabel: 'Secure',
        addHeaderLabel: 'Add Header',
        forwardGrafanaHeaders: {
          label: 'Forward Grafana HTTP Headers',
          tooltip: 'Forward Grafana HTTP Headers to datasource.',
        },
      },
      AliasTableConfig: {
        title: 'Column Alias Tables',
        descriptionParts: [
          'Provide alias tables with a',
          '(`alias` String, `select` String, `type` String)',
          'schema to use as a source for column selection.',
        ],
        addTableLabel: 'Add Table',
        targetDatabaseLabel: 'Target Database',
        targetDatabasePlaceholder: '(optional)',
        targetTableLabel: 'Target Table',
        aliasDatabaseLabel: 'Alias Database',
        aliasDatabasePlaceholder: '(optional)',
        aliasTableLabel: 'Alias Table',
      },

      DefaultDatabaseTableConfig: {
        title: 'Default DB and table',
        database: {
          label: 'Default database',
          description: 'the default database used by the query builder',
          name: 'defaultDatabase',
          placeholder: 'default',
        },
        table: {
          label: 'Default table',
          description: 'the default table used by the query builder',
          name: 'defaultTable',
          placeholder: 'table',
        },
      },
      QuerySettingsConfig: {
        title: 'Query settings',
        connMaxLifetime: {
          label: 'Connection Max Lifetime (minutes)',
          name: 'connMaxLifetime',
          placeholder: '5',
          tooltip: 'Maximum lifetime of a connection in minutes',
        },
        dialTimeout: {
          label: 'Dial Timeout (seconds)',
          name: 'dialTimeout',
          placeholder: '10',
          tooltip: 'Timeout in seconds for connection',
        },
        maxIdleConns: {
          label: 'Max Idle Connections',
          name: 'maxIdleConns',
          placeholder: '25',
          tooltip: 'Maximum number of idle connections',
        },
        maxOpenConns: {
          label: 'Max Open Connections',
          name: 'maxOpenConns',
          placeholder: '50',
          tooltip: 'Maximum number of open connections',
        },
        queryTimeout: {
          label: 'Query Timeout (seconds)',
          name: 'queryTimeout',
          placeholder: '60',
          tooltip: 'Timeout in seconds for read queries',
        },
        rowCapacityHint: {
          label: 'Row Capacity Hint',
          name: 'rowCapacityHint',
          placeholder: '0',
          tooltip:
            'Expected number of rows per query response. Pre-allocates data frames before scanning to avoid repeated ' +
            'reallocation on large results. Applied to every query, so leave at 0 (disabled) unless queries reliably ' +
            'return a similar, large number of rows. A value larger than the typical result wastes memory. ' +
            'Values above 1000000 are clamped.',
        },
        validateSql: {
          label: 'Validate SQL',
          tooltip: 'Validate SQL in the editor.',
        },
        enableMapKeysDiscovery: {
          label: 'Suggest Map keys and JSON paths',
          testid: 'data-testid enable-map-keys-discovery-switch',
          tooltip:
            'When enabled, the filter editor probes Map(...) and JSON columns for distinct keys and paths, ' +
            'and the SQL editor suggests the paths inside JSON columns. ' +
            'On large tables with high-cardinality maps or JSON these probes can read many rows. ' +
            'Disable to suppress the probes. You can still type Map keys and JSON paths manually. Defaults to enabled.',
        },
      },
      MetricsConfig: {
        title: 'Metrics Tables',
        description:
          'OTel metrics written by the OpenTelemetry Collector ClickHouse exporter. Each metric type has its own table; the query editor picks the right one for every metric.',
        defaultDatabase: {
          label: 'Metrics database',
          description: 'The database holding the OTel metric tables',
          placeholder: 'default',
        },
        tables: {
          title: 'Table names',
          description:
            'Leave empty to use the exporter defaults. Set them when the exporter option metrics_tables uses other names.',
          gaugeTable: { label: 'Gauge table', description: 'Gauge data points' },
          sumTable: { label: 'Sum table', description: 'Sum data points (counters and up-down counters)' },
          histogramTable: { label: 'Histogram table', description: 'Histogram data points' },
          exponentialHistogramTable: {
            label: 'Exponential histogram table',
            description:
              'Exponential histogram data points. Tables of exporters before metrics_tables (otel_metrics_exponential_histogram) are found automatically.',
          },
          summaryTable: { label: 'Summary table', description: 'Summary data points' },
        },
      },
      TracesConfig: {
        title: 'Traces configuration',
        description: '(Optional) Default settings for trace queries',
        variants: {
          singleTable: {
            title: 'Traces Table & Schema',
            description: 'Configure the database, table, and column mappings for trace queries.',
          },
        },
        defaultDatabase: {
          label: 'Default trace database',
          description: 'the default database used by the trace query builder',
          name: 'defaultDatabase',
          placeholder: 'default',
        },
        defaultTable: {
          label: 'Default trace table',
          description: 'the default table used by the trace query builder',
          name: 'defaultTable',
        },
        columns: {
          title: 'Default columns',
          description: 'Default columns for trace queries. Leave empty to disable.',

          traceId: {
            label: 'Trace ID column',
            tooltip: 'Column for the trace ID',
          },
          spanId: {
            label: 'Span ID column',
            tooltip: 'Column for the span ID',
          },
          parentSpanId: {
            label: 'Parent Span ID column',
            tooltip: 'Column for the parent span ID',
          },
          serviceName: {
            label: 'Service Name column',
            tooltip: 'Column for the service name',
          },
          operationName: {
            label: 'Operation Name column',
            tooltip: 'Column for the operation name',
          },
          startTime: {
            label: 'Start Time column',
            tooltip: 'Column for the start time',
          },
          durationTime: {
            label: 'Duration Time column',
            tooltip: 'Column for the duration time',
          },
          tags: {
            label: 'Tags column',
            tooltip: 'Column for the trace tags',
          },
          serviceTags: {
            label: 'Service Tags column',
            tooltip: 'Column for the service tags',
          },
          flattenNested: {
            label: 'Use Flatten Nested',
            tooltip: 'Enable if your traces table was created with flatten_nested=1',
          },
          eventsPrefix: {
            label: 'Events prefix',
            tooltip: 'Prefix for the events column (Events.Timestamp, Events.Name, etc.)',
          },
          linksPrefix: {
            label: 'Links prefix',
            tooltip: 'Prefix for the trace references column (Links.TraceId, Links.TraceState, etc.)',
          },
          traceTimestampTableSuffix: {
            label: 'Trace timestamp table suffix',
            tooltip:
              'Suffix appended to the traces table name to locate a companion index keyed by TraceId with Start/End columns. When such a table exists, trace ID lookups narrow the main query to a small time window instead of scanning the whole table. Leave blank to use the OTel default (_trace_id_ts).',
          },
          kind: {
            label: 'Kind column',
            tooltip: 'Column for the trace kind',
          },
          statusCode: {
            label: 'Status Code column',
            tooltip: 'Column for the trace status code',
          },
          statusMessage: {
            label: 'Status Message column',
            tooltip: 'Column for the trace status message',
          },
          instrumentationLibraryName: {
            label: 'Library Name column',
            tooltip: 'Column for the instrumentation library name',
          },
          instrumentationLibraryVersion: {
            label: 'Library Version column',
            tooltip: 'Column for the instrumentation library version',
          },
          state: {
            label: 'State column',
            tooltip: 'Column for the trace state',
          },
        },
        traceIdCorrelation: {
          title: 'Trace ID correlation',
          description: 'Options for showing links to correlated data.',

          showTraceLinks: {
            label: 'Show "View trace" links',
            tooltip: 'Show "View trace" links on trace_id/traceid fields.',
          },
        },
      },
      LogsConfig: {
        title: 'Logs configuration',
        description: '(Optional) default settings for log queries',
        variants: {
          singleTable: {
            title: 'Logs Table & Schema',
            description: 'Configure the database, table, and column mappings for log queries.',
          },
        },
        defaultDatabase: {
          label: 'Default log database',
          description: 'the default database used by the logs query builder',
          name: 'defaultDatabase',
          placeholder: 'default',
        },
        defaultTable: {
          label: 'Default log table',
          description: 'the default table used by the logs query builder',
          name: 'defaultTable',
        },
        columns: {
          title: 'Default columns',
          description: 'Default columns for log queries. Leave empty to disable.',

          filterTime: {
            label: 'Filter Time column',
            tooltip: 'A lower precision column for filtering logs by timestamp',
          },
          time: {
            label: 'Time column',
            tooltip: 'Column for the log timestamp, used for high precision sorting',
          },
          level: {
            label: 'Log Level column',
            tooltip: 'Column for the log level',
          },
          message: {
            label: 'Log Message column',
            tooltip: 'Column for log message',
          },
          additionalColumns: {
            label: 'Columns',
            tooltip:
              'Columns to show as log fields, in addition to the time, level, and message columns above. Each one appears in the Fields list, can be filtered, and can be added as a displayed column. Use "Add all columns" in the dropdown to add the table\'s scalar columns at once. Leave empty to add none.',
            placeholder: 'Column name (enter key to add)',
            description:
              'These columns are projected in addition to the time, level, and message columns above. When Use OTel is on, they are added on top of the OTel default columns.',
          },
          attributeColumns: {
            label: 'Attribute columns',
            tooltip:
              'JSON or Map columns whose keys are flattened into log labels, like the OTel LogAttributes column. Each nested path (e.g. message.status) becomes a filterable field in the Fields list. The columns are also projected into the query. Leave empty to add none.',
            placeholder: 'JSON/Map column name (enter key to add)',
            description:
              'Use this for non-OTel JSON columns (e.g. a JSON body) so their paths surface as fields instead of one opaque value.',
          },
          attributeColumnExclusions: {
            label: 'Excluded paths',
            tooltip:
              'Flattened label paths to keep out of the Fields list, matched by subtree: an entry like JsonBody.content.vendor also removes JsonBody.content.vendor.email and any leaf under it. Applies to the attribute columns above and the OTel columns. Leave empty to exclude none.',
            placeholder: 'Column.path prefix (enter key to add)',
            description:
              'Use this to keep sensitive paths (e.g. emails, cookies, client IPs) out of the flattened fields. It does not block queries on them.',
          },
        },
        traceIdCorrelation: {
          title: 'Trace ID correlation',
          description: 'Options for showing links to correlated data.',

          showLogLinks: {
            label: 'Show "View logs" links',
            tooltip: 'Show "View logs" links on trace_id/traceid fields.',
          },
        },
        contextColumns: {
          title: 'Context columns',
          description:
            'These columns are used to narrow down a single log row to its original service/container/pod source. At least one is required for the log context feature to work.',

          selectContextColumns: {
            label: 'Auto-Select Columns',
            tooltip: 'When enabled, will always include context columns in log queries',
          },
          columns: {
            label: 'Context Columns',
            tooltip: "Comma separated list of column names to use for identifying a log's source",
            placeholder: 'Column name (enter key to add)',
          },
        },
      },
    },
    EditorTypeSwitcher: {
      label: 'Editor Type',
      tooltip: 'Switches between the raw SQL Editor and the Query Builder.',
      switcher: {
        title: 'Are you sure?',
        body: 'Queries that are too complex for the Query Builder will be altered.',
        confirmText: 'Continue',
        dismissText: 'Cancel',
      },
      cannotConvert: {
        title: 'Cannot convert',
        message: 'Do you want to delete your current query and use the query builder?',
        confirmText: 'Yes',
      },
    },
    expandBuilderButton: {
      label: 'Show full query',
      tooltip: 'Shows the full query builder',
    },
    QueryTypeSwitcher: {
      label: 'Query Type',
      tooltip: 'Sets the layout for the query builder',
      sqlTooltip: 'Sets the panel type for explore view',
    },
    DatabaseSelect: {
      label: 'Database',
      tooltip: 'ClickHouse database to query from',
      empty: '<select database>',
    },
    TableSelect: {
      label: 'Table',
      tooltip: 'ClickHouse table to query from',
      empty: '<select table>',
    },
    ColumnsEditor: {
      label: 'Columns',
      tooltip: 'A list of columns to include in the query',
      addAllColumns: 'Add all columns',
    },
    OtelVersionSelect: {
      label: 'Use OTel',
      tooltip:
        'Enables Open Telemetry schema versioning. The auto option matches the logs schema version to the table columns. Pick a specific version to override.',
    },
    MinIntervalEditor: {
      label: 'Min interval',
      placeholder: 'e.g. 1m',
      tooltip:
        "Lower bound for this query's interval. Raises the interval Grafana derives from the time range, so " +
        '$__timeInterval, $__interval and friends bucket no finer than this. One number plus one unit — ms, s, m, ' +
        'h, d or w (e.g. 10s, 5m, 1d). Leave empty to use the interval Grafana picks.',
      error: 'Invalid duration. Use one number plus a unit of ms, s, m, h, d or w — for example 10s, 5m or 1d.',
    },
    LimitEditor: {
      label: 'Limit',
      tooltip: 'Limits the number of rows returned by the query',
    },
    SqlPreview: {
      label: 'SQL Preview',
      tooltip: 'Preview of the generated SQL. You can safely switch to SQL Editor to customize the generated query',
    },
    AggregatesEditor: {
      label: 'Aggregates',
      tooltip: 'Aggregate functions to use',
      aliasLabel: 'as',
      aliasTooltip: 'alias for this aggregate function',
      addLabel: 'Aggregate',
    },
    OrderByEditor: {
      label: 'Order By',
      tooltip: 'Order by column',
      addLabel: 'Order By',
    },
    FilterEditor: {
      label: 'Filters',
      tooltip: `List of filters`,
      addLabel: 'Filter',
      mapKeyPlaceholder: 'map key',
      jsonPathPlaceholder: 'json path',
      durationFilter: {
        tooltip:
          'Accepts a unit suffix: ns, us (or µs), ms, s (integer or decimal, e.g. "1.2s"). A bare number is treated as nanoseconds. Values are converted to the column\u2019s configured Duration Unit before being compared.',
      },
    },
    GroupByEditor: {
      label: 'Group By',
      tooltip: 'Group the results by specific column',
    },
    signalDefaultsNotice: {
      title: (signalType: string) => `This data source queries ${signalType}`,
      text: (queryType: string, signalType: string) =>
        `This query was built for ${queryType}, so it cannot be shown in the ${signalType} editor of this data source. Use the data source defaults to replace it, or keep editing it here.`,
      action: 'Use data source defaults',
      otherTableTitle: (table: string) => `This data source queries ${table}`,
      otherTableText: (queryTable: string, table: string) =>
        `This query reads ${queryTable} instead. Use the data source defaults to point it at ${table}, keeping the filters that fit.`,
      replacedTitle: (signalType: string) => `Switched to a ${signalType} data source`,
      replacedText: (queryType: string, signalType: string) =>
        `The ${queryType} query came from another data source, so it was replaced by an empty ${signalType} query. Pick a metric to run it.`,
    },
    LogsQueryBuilder: {
      noColumnsNotice: {
        title: 'No columns selected, so no query is running',
        text: (table: string) =>
          `No columns are selected for table "${table}", so there is nothing to query. Select columns, or set the log role columns in the`,
        linkText: 'ClickHouse data source settings.',
      },
      columnsHelp: {
        text: 'Map your table columns to the roles the logs panel expects. Each column is aliased in the generated SQL.',
        linkText: 'Learn about column roles',
        href: 'https://grafana.com/docs/plugins/grafana-clickhouse-datasource/latest/query-editor/#column-roles',
      },
      logTimeColumn: {
        label: 'Time',
        tooltip:
          'Primary log timestamp. Aliased to `timestamp` in the generated SQL. Common names: Timestamp, timestamp, event_time, @timestamp, created_at. OTel: Timestamp.',
      },
      logLevelColumn: {
        label: 'Log Level',
        tooltip:
          'Log severity. Aliased to `level` in the generated SQL. Common names: level, severity, severity_text, log_level. OTel: SeverityText.',
      },
      logMessageColumn: {
        label: 'Message',
        tooltip:
          'Log message body. Aliased to `body` in the generated SQL. Common names: message, msg, body, log_message. OTel: Body.',
      },
      liveView: {
        label: 'Live View',
        tooltip: 'Enable to update logs in real time',
      },
      logMessageFilter: {
        label: 'Message Filter',
        tooltip: 'Applies a LIKE filter to the log message body',
        clearButton: 'Clear',
      },
      logLevelFilter: {
        label: 'Level Filter',
        tooltip: 'Applies a filter to the log level',
      },
    },
    TimeSeriesQueryBuilder: {
      simpleQueryModeLabel: 'Simple',
      aggregateQueryModeLabel: 'Aggregate',
      builderModeLabel: 'Builder Mode',
      builderModeTooltip: 'Switches the query builder between the simple and aggregate modes',
      columnsHelp: {
        text: 'The Time column is required — it anchors the series to the panel time range. Other selected columns become value series.',
        linkText: 'Learn about column roles',
        href: 'https://grafana.com/docs/plugins/grafana-clickhouse-datasource/latest/query-editor/#column-roles',
      },
      timeColumn: {
        label: 'Time',
        tooltip:
          'Timestamp used to order and bucket the series. Must be a DateTime/DateTime64 column. Common names: time, timestamp, event_time. OTel: Timestamp.',
      },
    },
    TableQueryBuilder: {
      simpleQueryModeLabel: 'Simple',
      aggregateQueryModeLabel: 'Aggregate',
      builderModeLabel: 'Builder Mode',
      builderModeTooltip: 'Switches the query builder between the simple and aggregate modes',
    },
    TraceQueryBuilder: {
      traceIdModeLabel: 'Trace ID',
      traceSearchModeLabel: 'Trace Search',
      traceModeLabel: 'Trace Mode',
      traceModeTooltip: 'Switches between trace ID and trace search mode',
      columnsSection: 'Columns',
      filtersSection: 'Filters',
      columnsHelp: {
        text: 'Map your table columns to the roles the traces panel expects. Each column is aliased in the generated SQL.',
        linkText: 'Learn about column roles',
        href: 'https://grafana.com/docs/plugins/grafana-clickhouse-datasource/latest/query-editor/#column-roles',
      },

      columns: {
        traceId: {
          label: 'Trace ID Column',
          tooltip:
            'Identifier shared by all spans in a trace. Aliased to `traceID` in the generated SQL. Common names: trace_id, traceId. OTel: TraceId.',
        },
        spanId: {
          label: 'Span ID Column',
          tooltip:
            'Identifier for an individual span. Aliased to `spanID` in the generated SQL. Common names: span_id, spanId. OTel: SpanId.',
        },
        parentSpanId: {
          label: 'Parent Span ID Column',
          tooltip:
            'Parent span reference, empty for root spans. Aliased to `parentSpanID` in the generated SQL. Common names: parent_span_id, parentSpanId. OTel: ParentSpanId.',
        },
        serviceName: {
          label: 'Service Name Column',
          tooltip:
            'Name of the service that emitted the span. Aliased to `serviceName` in the generated SQL. Common names: service, service_name. OTel: ServiceName.',
        },
        operationName: {
          label: 'Operation Name Column',
          tooltip:
            'Name of the operation or endpoint. Aliased to `operationName` in the generated SQL. Common names: operation, operation_name, span_name. OTel: SpanName.',
        },
        startTime: {
          label: 'Start Time Column',
          tooltip:
            'Span start time. Used to filter by the panel time range. Must be a DateTime/DateTime64 column. Common names: start_time, timestamp. OTel: Timestamp.',
        },
        durationTime: {
          label: 'Duration Time Column',
          tooltip:
            'Span duration. Set the unit field to match your column (ns, ms, s, ...). Common names: duration, duration_ns, duration_ms. OTel: Duration.',
        },
        durationUnit: {
          label: 'Duration Unit',
          tooltip:
            'Unit used by your Duration column. OTel stores nanoseconds; other schemas often use milliseconds or seconds.',
        },
        tags: {
          label: 'Tags Column',
          tooltip:
            'Span attributes, typically a Map. Aliased to `tags` in the generated SQL. Common names: tags, attributes. OTel: SpanAttributes.',
        },
        serviceTags: {
          label: 'Service Tags Column',
          tooltip:
            'Resource-level attributes, typically a Map. Aliased to `serviceTags` in the generated SQL. Common names: resource, resource_attributes. OTel: ResourceAttributes.',
        },
        flattenNested: {
          label: 'Use Flatten Nested',
          tooltip: 'Enable if your traces table was created with flatten_nested=1',
        },
        eventsPrefix: {
          label: 'Events Prefix',
          tooltip: 'Prefix for the events column (OTel default: `Events`)',
        },
        linksPrefix: {
          label: 'Links Prefix',
          tooltip: 'Prefix for the trace references column (OTel default: `Links`)',
        },
        kind: {
          label: 'Kind Column',
          tooltip:
            'Kind of span (SERVER, CLIENT, PRODUCER, CONSUMER, INTERNAL). Common names: kind, span_kind. OTel: SpanKind.',
        },
        statusCode: {
          label: 'Status Code Column',
          tooltip:
            'Span status code (Ok, Error, Unset). Aliased to `statusCode` in the generated SQL. OTel: StatusCode.',
        },
        statusMessage: {
          label: 'Status Message Column',
          tooltip: 'Human-readable status description for the span. Common names: status_message. OTel: StatusMessage.',
        },
        instrumentationLibraryName: {
          label: 'Library Name Column',
          tooltip: 'Name of the instrumentation library (Optional). OTel: ScopeName or InstrumentationLibraryName.',
        },
        instrumentationLibraryVersion: {
          label: 'Library Version Column',
          tooltip:
            'Version of the instrumentation library (Optional). OTel: ScopeVersion or InstrumentationLibraryVersion.',
        },
        state: {
          label: 'State Column',
          tooltip: 'W3C trace state baggage passed alongside the trace. OTel: TraceState.',
        },
        traceIdFilter: {
          label: 'Trace ID',
          tooltip: 'filter by a specific trace ID',
        },
      },
    },
  },
  types: {
    EditorType: {
      sql: 'SQL Editor',
      builder: 'Query Builder',
    },
    QueryType: {
      table: 'Table',
      logs: 'Logs',
      timeseries: 'Time Series',
      traces: 'Traces',
    },
    ColumnHint: {
      [ColumnHint.FilterTime]: 'Filter Time',
      [ColumnHint.Time]: 'Time',

      [ColumnHint.ResourceAttributes]: 'Resource Attributes',
      [ColumnHint.ScopeAttributes]: 'Scope Attributes',
      [ColumnHint.LogAttributes]: 'Log Attributes',

      [ColumnHint.LogLevel]: 'Level',
      [ColumnHint.LogMessage]: 'Message',

      [ColumnHint.TraceId]: 'Trace ID',
      [ColumnHint.TraceSpanId]: 'Span ID',
      [ColumnHint.TraceParentSpanId]: 'Parent Span ID',
      [ColumnHint.TraceServiceName]: 'Service Name',
      [ColumnHint.TraceOperationName]: 'Operation Name',
      [ColumnHint.TraceDurationTime]: 'Duration Time',
      [ColumnHint.TraceTags]: 'Tags',
      [ColumnHint.TraceServiceTags]: 'Service Tags',
      [ColumnHint.TraceStatusCode]: 'Status Code',
      [ColumnHint.TraceKind]: 'Kind',
      [ColumnHint.TraceStatusMessage]: 'Status Message',
      [ColumnHint.TraceInstrumentationLibraryName]: 'Instrumentation Library Name',
      [ColumnHint.TraceInstrumentationLibraryVersion]: 'Instrumentation Library Version',
      [ColumnHint.TraceState]: 'State',
    },
  },
};
