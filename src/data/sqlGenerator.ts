import {
  AggregateColumn,
  BooleanFilter,
  BuilderMode,
  ColumnHint,
  DateFilterWithValue,
  Filter,
  FilterOperator,
  MultiFilter,
  NumberFilter,
  OrderByDirection,
  QueryBuilderOptions,
  QueryType,
  SelectedColumn,
  StringFilter,
  TimeUnit,
} from 'types/queryBuilder';
import otel from 'otel';
import { buildJSONPathAccess } from './jsonPath';
import { generateMetricsQuery } from './metrics';

/**
 * Generates a SQL string for the given QueryBuilderOptions
 */
export const generateSql = (options: QueryBuilderOptions, knownColumnNames?: ReadonlySet<string>): string => {
  const known = getKnownNames(options, knownColumnNames);
  const hasTraceIdFilter = options.meta?.isTraceIdMode && options.meta?.traceId;
  if (options.queryType === QueryType.TimeSeries && options.metric) {
    return generateMetricsQuery(options);
  } else if (options.queryType === QueryType.Traces && hasTraceIdFilter) {
    return generateTraceIdQuery(options, known);
  } else if (options.queryType === QueryType.Traces) {
    return generateTraceSearchQuery(options, known);
  } else if (options.queryType === QueryType.Logs) {
    return generateLogsQuery(options, known);
  } else if (options.queryType === QueryType.TimeSeries && options.mode !== BuilderMode.Trend) {
    return generateSimpleTimeSeriesQuery(options, known);
  } else if (options.queryType === QueryType.TimeSeries && options.mode === BuilderMode.Trend) {
    return generateAggregateTimeSeriesQuery(options, known);
  } else if (options.queryType === QueryType.Table) {
    return generateTableQuery(options, known);
  }

  return '';
};

/**
 * Generates trace search query.
 */
const generateTraceSearchQuery = (options: QueryBuilderOptions, known?: ReadonlySet<string>): string => {
  const { database, table } = options;

  const queryParts: string[] = [];

  // TODO: these columns could be a map or some other convenience function
  const selectParts: string[] = [];
  const traceId = getColumnByHint(options, ColumnHint.TraceId);
  if (traceId !== undefined) {
    selectParts.push(`${escapeIdentifier(traceId.name)} as traceID`);
  }

  const traceServiceName = getColumnByHint(options, ColumnHint.TraceServiceName);
  if (traceServiceName !== undefined) {
    selectParts.push(`${escapeIdentifier(traceServiceName.name)} as serviceName`);
  }

  const traceOperationName = getColumnByHint(options, ColumnHint.TraceOperationName);
  if (traceOperationName !== undefined) {
    selectParts.push(`${escapeIdentifier(traceOperationName.name)} as operationName`);
  }

  const traceStartTime = getColumnByHint(options, ColumnHint.Time);
  if (traceStartTime !== undefined) {
    selectParts.push(`${escapeIdentifier(traceStartTime.name)} as startTime`);
  }

  const traceDurationTime = getColumnByHint(options, ColumnHint.TraceDurationTime);
  if (traceDurationTime !== undefined) {
    const timeUnit = options.meta?.traceDurationUnit;
    selectParts.push(getTraceDurationSelectSql(escapeIdentifier(traceDurationTime.name), timeUnit));
  }

  const selectPartsSql = selectParts.join(', ');

  queryParts.push('SELECT');
  queryParts.push(selectPartsSql);
  queryParts.push('FROM');
  queryParts.push(getTableIdentifier(database, table));

  const filterParts = getFilters(options, { knownColumns: known });
  if (filterParts) {
    queryParts.push('WHERE');
    queryParts.push(filterParts);
  }

  const orderBy = getOrderBy(options, undefined, known);
  if (orderBy) {
    queryParts.push('ORDER BY');
    queryParts.push(orderBy);
  }

  const limit = getLimit(options.limit);
  if (limit !== '') {
    queryParts.push(limit);
  }

  return concatQueryParts(queryParts);
};

/**
 * Generates trace query with columns that fit Grafana's Trace panel
 * Column aliases follow this structure:
 * https://grafana.com/docs/grafana/latest/explore/trace-integration/#data-frame-structure
 */
const generateTraceIdQuery = (options: QueryBuilderOptions, known?: ReadonlySet<string>): string => {
  const { database, table } = options;

  const queryParts: string[] = [];

  // TODO: these columns could be a map or some other convenience function
  const selectParts: string[] = [];
  const traceId = getColumnByHint(options, ColumnHint.TraceId);
  if (traceId !== undefined) {
    selectParts.push(`${escapeIdentifier(traceId.name)} as traceID`);
  }

  const traceSpanId = getColumnByHint(options, ColumnHint.TraceSpanId);
  if (traceSpanId !== undefined) {
    selectParts.push(`${escapeIdentifier(traceSpanId.name)} as spanID`);
  }

  const traceParentSpanId = getColumnByHint(options, ColumnHint.TraceParentSpanId);
  if (traceParentSpanId !== undefined) {
    selectParts.push(`${escapeIdentifier(traceParentSpanId.name)} as parentSpanID`);
  }

  const traceServiceName = getColumnByHint(options, ColumnHint.TraceServiceName);
  if (traceServiceName !== undefined) {
    selectParts.push(`${escapeIdentifier(traceServiceName.name)} as serviceName`);
  }

  const traceOperationName = getColumnByHint(options, ColumnHint.TraceOperationName);
  if (traceOperationName !== undefined) {
    selectParts.push(`${escapeIdentifier(traceOperationName.name)} as operationName`);
  }

  const traceStartTime = getColumnByHint(options, ColumnHint.Time);
  if (traceStartTime !== undefined) {
    selectParts.push(`${convertTimeFieldToMilliseconds(escapeIdentifier(traceStartTime.name))} as startTime`);
  }

  const traceDurationTime = getColumnByHint(options, ColumnHint.TraceDurationTime);
  if (traceDurationTime !== undefined) {
    const timeUnit = options.meta?.traceDurationUnit;
    selectParts.push(getTraceDurationSelectSql(escapeIdentifier(traceDurationTime.name), timeUnit));
  }

  const traceTags = getColumnByHint(options, ColumnHint.TraceTags);
  const traceServiceTags = getColumnByHint(options, ColumnHint.TraceServiceTags);

  // Use only the column type to determine JSON mode. Both buildOtelColumns (in
  // traceQueryBuilderHooks.ts) and stampJsonColumnTypes (in utils.ts) stamp the
  // correct type:'JSON' on these columns before generateSql is called, so the
  // column type is authoritative. meta.tagsAreJSON is not consulted here to avoid
  // stale saved values from a prior JSON-schema table influencing SQL generation
  // when the datasource is later pointed at a Map-typed table.
  const traceTagsIsJSON = traceTags?.type?.toLowerCase().startsWith('json') === true;
  const traceServiceTagsIsJSON = traceServiceTags?.type?.toLowerCase().startsWith('json') === true;
  // Combined flag for events/links — the ClickHouse 26+ OTel schema migrates all attribute columns
  // together, so either top-level column being JSON implies all attribute columns are JSON.
  const tagsAreJSON = traceTagsIsJSON || traceServiceTagsIsJSON;

  // JSON-type tags/serviceTags: return the column as-is; client-side flattenJsonTags
  // handles the {key,value} conversion (cheaper than SQL reconstruction, more compact wire).
  if (traceTags !== undefined) {
    const col = escapeIdentifier(traceTags.name);
    if (traceTagsIsJSON) {
      selectParts.push(`${col} as tags`);
    } else {
      selectParts.push(`arrayMap(key -> map('key', key, 'value',${col}[key]), mapKeys(${col})) as tags`);
    }
  }

  if (traceServiceTags !== undefined) {
    const col = escapeIdentifier(traceServiceTags.name);
    if (traceServiceTagsIsJSON) {
      selectParts.push(`${col} as serviceTags`);
    } else {
      selectParts.push(`arrayMap(key -> map('key', key, 'value',${col}[key]), mapKeys(${col})) as serviceTags`);
    }
  }

  const traceStatusCode = getColumnByHint(options, ColumnHint.TraceStatusCode);
  if (traceStatusCode !== undefined) {
    selectParts.push(
      `if(${escapeIdentifier(traceStatusCode.name)} IN ('Error', 'STATUS_CODE_ERROR'), 2, 0) as statusCode`
    );
  }

  const flattenNested = Boolean(options.meta?.flattenNested);
  // Events/links attributes must be Array(Map(String,String)) in the typed tuple cast so
  // the conversion must happen in SQL. JSONExtractKeysAndValuesRaw returns all key-value
  // pairs from a JSON string as Array(Tuple(String,String)); values are raw JSON literals
  // (strings are quoted, numbers/booleans are not). replaceRegexpOne strips the surrounding
  // quotes from string values so every value lands as a plain string.
  const jsonAttrsToFields = (expr: string): string =>
    `[map('key', '${JSON_SENTINEL_KEY}', 'value', toJSONString(${expr}))]`;
  const attrsToFields = (expr: string) =>
    tagsAreJSON ? jsonAttrsToFields(expr) : `arrayMap(key -> map('key', key, 'value', ${expr}[key]), mapKeys(${expr}))`;

  const traceEventsPrefix = options.meta?.traceEventsColumnPrefix || '';
  if (traceEventsPrefix !== '') {
    if (flattenNested) {
      selectParts.push(
        [
          `arrayMap(event -> tuple(multiply(toFloat64(event.Timestamp), 1000),`,
          `arrayConcat(${attrsToFields('event.Attributes')}, [map('key', 'message', 'value', event.Name)]))::Tuple(timestamp Float64, fields Array(Map(String, String))),`,
          `${escapeIdentifier(traceEventsPrefix)}) as logs`,
        ].join(' ')
      );
    } else {
      selectParts.push(
        [
          `arrayMap((name, timestamp, attributes) -> tuple(name, toString(toUnixTimestamp64Milli(timestamp)),`,
          `${attrsToFields('attributes')})::Tuple(name String, timestamp String, fields Array(Map(String, String))),`,
          `${escapeIdentifier(traceEventsPrefix)}.Name, ${escapeIdentifier(traceEventsPrefix)}.Timestamp,`,
          `${escapeIdentifier(traceEventsPrefix)}.Attributes) AS logs`,
        ].join(' ')
      );
    }
  }

  const traceLinksPrefix = options.meta?.traceLinksColumnPrefix || '';
  if (traceLinksPrefix !== '') {
    if (flattenNested) {
      selectParts.push(
        [
          `arrayMap(link -> tuple(link.TraceId, link.SpanId, ${attrsToFields('link.Attributes')})::Tuple(traceID String, spanID String, tags Array(Map(String, String))),`,
          `${escapeIdentifier(traceLinksPrefix)}) AS references`,
        ].join(' ')
      );
    } else {
      selectParts.push(
        [
          `arrayMap((traceID, spanID, attributes) -> tuple(traceID, spanID, ${attrsToFields('attributes')})::Tuple(traceID String, spanID String, tags Array(Map(String, String))),`,
          `${escapeIdentifier(traceLinksPrefix)}.TraceId, ${escapeIdentifier(traceLinksPrefix)}.SpanId,`,
          `${escapeIdentifier(traceLinksPrefix)}.Attributes) AS references`,
        ].join(' ')
      );
    }
  }

  const traceKind = getColumnByHint(options, ColumnHint.TraceKind);
  if (traceKind !== undefined) {
    selectParts.push(`${escapeIdentifier(traceKind.name)} as kind`);
  }

  const traceStatusMessage = getColumnByHint(options, ColumnHint.TraceStatusMessage);
  if (traceStatusMessage !== undefined) {
    selectParts.push(`${escapeIdentifier(traceStatusMessage.name)} as statusMessage`);
  }

  const traceInstrumentationLibraryName = getColumnByHint(options, ColumnHint.TraceInstrumentationLibraryName);
  if (traceInstrumentationLibraryName !== undefined) {
    selectParts.push(`${escapeIdentifier(traceInstrumentationLibraryName.name)} as instrumentationLibraryName`);
  }

  const traceInstrumentationLibraryVersion = getColumnByHint(options, ColumnHint.TraceInstrumentationLibraryVersion);
  if (traceInstrumentationLibraryVersion !== undefined) {
    selectParts.push(`${escapeIdentifier(traceInstrumentationLibraryVersion.name)} as instrumentationLibraryVersion`);
  }

  const traceState = getColumnByHint(options, ColumnHint.TraceState);
  if (traceState !== undefined) {
    selectParts.push(`${escapeIdentifier(traceState.name)} as traceState`);
  }

  const selectPartsSql = selectParts.join(', ');

  // Optimize trace ID filtering when a companion timestamp index table is available.
  // The optimization is gated purely on that capability — OTel is not required, so
  // any schema following the `<table>_trace_id_ts` convention (or a user-configured
  // suffix) benefits from the narrowed time range.
  const hasTraceTimestampTable = options.meta?.hasTraceTimestampTable;
  const hasTraceIdFilter = options.meta?.isTraceIdMode && options.meta?.traceId;
  const applyTraceIdOptimization = hasTraceTimestampTable && hasTraceIdFilter && traceStartTime !== undefined;
  if (applyTraceIdOptimization) {
    const traceIdValue = options.meta!.traceId;
    const suffix = options.meta?.traceTimestampTableSuffix || otel.traceTimestampTableSuffix;
    const timestampTable = getTableIdentifier(database, table + suffix);
    // The WITH aliases are prefixed so they cannot collide with physical columns
    // on the main traces table. A bare `trace_id` alias shadows a physical
    // `trace_id` column, turning `WHERE traceID = trace_id` into a tautology
    // that returns every span in the time window.
    queryParts.push('WITH');
    queryParts.push(`'${escapeCHStringLiteral(traceIdValue ?? '')}' as __gf_trace_id,`);
    queryParts.push(`(SELECT min(Start) FROM ${timestampTable} WHERE TraceId = __gf_trace_id) as __gf_trace_start,`);
    queryParts.push(`(SELECT max(End) + 1 FROM ${timestampTable} WHERE TraceId = __gf_trace_id) as __gf_trace_end`);
  }

  queryParts.push('SELECT');
  queryParts.push(selectPartsSql);
  queryParts.push('FROM');
  queryParts.push(getTableIdentifier(database, table));

  const filterParts = getFilters(options, { knownColumns: known });

  if (hasTraceIdFilter || filterParts) {
    queryParts.push('WHERE');
  }

  if (applyTraceIdOptimization) {
    queryParts.push('traceID = __gf_trace_id');
    queryParts.push('AND');
    queryParts.push(`${escapeIdentifier(traceStartTime.name)} >= __gf_trace_start`);
    queryParts.push('AND');
    queryParts.push(`${escapeIdentifier(traceStartTime.name)} <= __gf_trace_end`);
  } else if (hasTraceIdFilter) {
    const traceId = options.meta!.traceId;
    queryParts.push(`traceID = '${escapeCHStringLiteral(traceId ?? '')}'`);
  }

  if (filterParts) {
    if (hasTraceIdFilter) {
      queryParts.push('AND');
    }

    queryParts.push(filterParts);
  }

  const orderBy = getOrderBy(options, undefined, known);
  if (orderBy) {
    queryParts.push('ORDER BY');
    queryParts.push(orderBy);
  }

  // Intentionally no LIMIT: this query is only reached in single-trace mode
  // (`generateSql` routes here when `isTraceIdMode && traceId` are both set),
  // and the WHERE clause already narrows to one trace ID. Applying the list's
  // LIMIT here cuts off spans in the trace waterfall — see #1541.

  return concatQueryParts(queryParts);
};

/**
 * Generates logs query with columns that fit Grafana's Logs panel
 * Column aliases follow this structure:
 * https://grafana.com/developers/plugin-tools/tutorials/build-a-logs-data-source-plugin#logs-data-frame-format
 *
 * note: column order seems to matter as well as alias name
 */
const generateLogsQuery = (_options: QueryBuilderOptions, known?: ReadonlySet<string>): string => {
  // Copy columns so column aliases can be safely mutated
  const options = { ..._options, columns: _options.columns?.map((c) => ({ ...c })) };
  const { database, table } = options;

  const queryParts: string[] = [];

  // TODO: these columns could be a map or some other convenience function
  const selectParts: string[] = [];
  const logTime = getColumnByHint(options, ColumnHint.Time) || getColumnByHint(options, ColumnHint.FilterTime);
  if (logTime !== undefined) {
    // Must be first column in list.
    logTime.alias = logColumnHintsToAlias.get(logTime.hint!);
    selectParts.push(getColumnIdentifier(logTime, known));
  }

  const logMessage = getColumnByHint(options, ColumnHint.LogMessage);
  if (logMessage !== undefined) {
    // Must be second column in list.
    logMessage.alias = logColumnHintsToAlias.get(ColumnHint.LogMessage);
    selectParts.push(getColumnIdentifier(logMessage, known));
  }

  const logLevel = getColumnByHint(options, ColumnHint.LogLevel);
  if (logLevel !== undefined) {
    // TODO: "severity" should be a number, but "level" can be a string? Perhaps we can check the column type here?
    logLevel.alias = logColumnHintsToAlias.get(ColumnHint.LogLevel);
    selectParts.push(getColumnIdentifier(logLevel, known));
  }

  const traceId = getColumnByHint(options, ColumnHint.TraceId);
  if (traceId !== undefined) {
    traceId.alias = logColumnHintsToAlias.get(ColumnHint.TraceId);
    selectParts.push(getColumnIdentifier(traceId, known));
  }

  const resourceAttributes = getColumnByHint(options, ColumnHint.ResourceAttributes);
  if (resourceAttributes !== undefined) {
    resourceAttributes.alias = logColumnHintsToAlias.get(ColumnHint.ResourceAttributes);
    selectParts.push(getColumnIdentifier(resourceAttributes, known));
  }

  const scopeAttributes = getColumnByHint(options, ColumnHint.ScopeAttributes);
  if (scopeAttributes !== undefined) {
    scopeAttributes.alias = logColumnHintsToAlias.get(ColumnHint.ScopeAttributes);
    selectParts.push(getColumnIdentifier(scopeAttributes, known));
  }

  const logAttributes = getColumnByHint(options, ColumnHint.LogAttributes);
  if (logAttributes !== undefined) {
    logAttributes.alias = logColumnHintsToAlias.get(ColumnHint.LogAttributes);
    selectParts.push(getColumnIdentifier(logAttributes, known));
  }

  options.columns
    ?.filter((c) => c.hint === undefined) // remove specialized columns
    .forEach((c) => selectParts.push(getColumnIdentifier(c, known)));

  const selectPartsSql = selectParts.join(', ');

  // A logs query with no selected columns would generate `SELECT  FROM table`, which
  // ClickHouse rejects with a syntax error. This happens transiently in the compact
  // editor on a cold load: a non-OTel table has no columns until the schema fetch
  // resolves and the default-column hooks populate the roles / include-all set. Emit
  // no query in that window so Grafana skips it rather than issuing an invalid one; a
  // valid query is generated on the next render once the columns arrive.
  if (selectParts.length === 0) {
    return '';
  }

  queryParts.push('SELECT');
  queryParts.push(selectPartsSql);
  queryParts.push('FROM');
  queryParts.push(getTableIdentifier(database, table));

  // Logs pages are fetched by moving the end of the time range to the oldest loaded row, so the range
  // must keep millisecond precision. The seconds-precision $__fromTime/$__toTime macros would re-cover the
  // whole boundary second on every page and stall infinite scrolling when one second holds more than LIMIT rows.
  const filterParts = [
    getFilters(options, { millisecondTimeRange: true, knownColumns: known }),
    getLogsMillisecondTimeBound(options),
  ]
    .filter(Boolean)
    .join(' AND ');
  const hasLogMessageFilter = logMessage && options.meta?.logMessageLike;

  if (filterParts || hasLogMessageFilter) {
    queryParts.push('WHERE');
  }

  if (filterParts) {
    queryParts.push(filterParts);
  }

  if (hasLogMessageFilter) {
    if (filterParts) {
      queryParts.push('AND');
    }

    queryParts.push(`(${logMessage.alias || logMessage.name} LIKE '%${options.meta!.logMessageLike}%')`);
  }

  const hintsToGroup = new Set([ColumnHint.FilterTime, ColumnHint.Time]);
  const orderBy = getOrderBy(options, hintsToGroup, known);
  if (orderBy) {
    queryParts.push('ORDER BY');
    queryParts.push(orderBy);
  }

  const limit = getLimit(options.limit);
  if (limit !== '') {
    queryParts.push(limit);
  }

  return concatQueryParts(queryParts);
};

/**
 * Generates a simple time series query. Includes user selected columns.
 */
const generateSimpleTimeSeriesQuery = (_options: QueryBuilderOptions, known?: ReadonlySet<string>): string => {
  // Copy columns so column aliases can be safely mutated
  const options = { ..._options, columns: _options.columns?.map((c) => ({ ...c })) };
  const { database, table } = options;

  const queryParts: string[] = [];

  const selectParts: string[] = [];
  const selectNames = new Set<string>();
  const timeColumn = getColumnByHint(options, ColumnHint.Time) || getColumnByHint(options, ColumnHint.FilterTime);
  if (timeColumn !== undefined) {
    timeColumn.alias = 'time';
    selectParts.push(getColumnIdentifier(timeColumn, known));
    selectNames.add(timeColumn.alias);
  }

  const columnsExcludingTimeColumn = options.columns?.filter(
    (c) => c.hint !== ColumnHint.Time && c.hint !== ColumnHint.FilterTime
  );
  columnsExcludingTimeColumn?.forEach((c) => {
    selectParts.push(getColumnIdentifier(c, known));
    selectNames.add(c.alias || c.name);
  });

  const aggregateSelectParts: string[] = [];
  options.aggregates?.forEach((agg) => {
    const alias = getAggregateAlias(agg.alias);
    const name = getAggregateExpression(agg, known);
    aggregateSelectParts.push(`${name}${alias ? ` as ${alias}` : ''}`);
    selectNames.add(alias || name);
  });

  options.groupBy?.forEach((g) => {
    if (selectNames.has(g)) {
      // don't add if already selected
      return;
    }

    selectParts.push(quoteColumnName(g, known));
  });

  // (v3) aggregate selections go AFTER group by
  aggregateSelectParts.forEach((a) => selectParts.push(a));

  const selectPartsSql = selectParts.join(', ');

  queryParts.push('SELECT');
  queryParts.push(selectPartsSql);
  queryParts.push('FROM');
  queryParts.push(getTableIdentifier(database, table));

  const filterParts = getFilters(options, { knownColumns: known });
  if (filterParts) {
    queryParts.push('WHERE');
    queryParts.push(filterParts);
  }

  const hasAggregates = options.aggregates?.length || 0 > 0;
  const hasGroupBy = options.groupBy?.length || 0 > 0;
  if (hasAggregates || hasGroupBy) {
    queryParts.push('GROUP BY');
  }

  if ((options.groupBy?.length || 0) > 0) {
    const groupByTime = timeColumn !== undefined ? `, ${timeColumn.alias}` : '';
    queryParts.push(`${options.groupBy!.map((g) => quoteColumnName(g, known)).join(', ')}${groupByTime}`);
  } else if (hasAggregates && timeColumn) {
    queryParts.push(timeColumn.alias!);
  }

  const orderBy = getOrderBy(options, undefined, known);
  if (orderBy) {
    queryParts.push('ORDER BY');
    queryParts.push(orderBy);
  }

  const limit = getLimit(options.limit);
  if (limit !== '') {
    queryParts.push(limit);
  }

  return concatQueryParts(queryParts);
};

const isDateTime64Type = (type?: string): boolean => stripTypeModifiers(type || '').startsWith('datetime64');

/**
 * Generates an aggregate time series query.
 */
const generateAggregateTimeSeriesQuery = (_options: QueryBuilderOptions, known?: ReadonlySet<string>): string => {
  // Copy columns so column aliases can be safely mutated
  const options = { ..._options, columns: _options.columns?.map((c) => ({ ...c })) };
  const { database, table } = options;

  const queryParts: string[] = [];
  const selectParts: string[] = [];

  const timeColumn = getColumnByHint(options, ColumnHint.Time) || getColumnByHint(options, ColumnHint.FilterTime);
  if (timeColumn !== undefined) {
    // DateTime64 columns can carry sub-second data, which $__timeInterval would floor to whole seconds
    const macro = isDateTime64Type(timeColumn.type) ? '$__timeInterval_ms' : '$__timeInterval';
    timeColumn.name = `${macro}(${timeColumn.name})`;
    timeColumn.alias = 'time';
    selectParts.push(getColumnIdentifier(timeColumn, known));
  }

  options.groupBy?.forEach((g) => selectParts.push(quoteColumnName(g, known)));

  options.aggregates?.forEach((agg) => {
    const alias = getAggregateAlias(agg.alias);
    const name = getAggregateExpression(agg, known);
    selectParts.push(`${name}${alias ? ` as ${alias}` : ''}`);
  });

  const selectPartsSql = selectParts.join(', ');

  queryParts.push('SELECT');
  queryParts.push(selectPartsSql);
  queryParts.push('FROM');
  queryParts.push(getTableIdentifier(database, table));

  const filterParts = getFilters(options, { knownColumns: known });
  if (filterParts) {
    queryParts.push('WHERE');
    queryParts.push(filterParts);
  }

  queryParts.push('GROUP BY');
  if ((options.groupBy?.length || 0) > 0) {
    const groupByTime = timeColumn !== undefined ? `, ${timeColumn.alias}` : '';
    queryParts.push(`${options.groupBy!.map((g) => quoteColumnName(g, known)).join(', ')}${groupByTime}`);
  } else if (timeColumn) {
    queryParts.push(timeColumn.alias!);
  }

  const orderBy = getOrderBy(options, undefined, known);
  if (orderBy) {
    queryParts.push('ORDER BY');
    queryParts.push(orderBy);
  }

  const limit = getLimit(options.limit);
  if (limit !== '') {
    queryParts.push(limit);
  }

  return concatQueryParts(queryParts);
};

/**
 * Generates a table query.
 */
const generateTableQuery = (options: QueryBuilderOptions, known?: ReadonlySet<string>): string => {
  const { database, table } = options;
  const isAggregateMode = options.mode === BuilderMode.Aggregate;

  const queryParts: string[] = [];
  const selectParts: string[] = [];
  const selectNames = new Set<string>();

  options.columns?.forEach((c) => {
    selectParts.push(getColumnIdentifier(c, known));
    selectNames.add(c.alias || c.name);
  });

  if (isAggregateMode) {
    options.aggregates?.forEach((agg) => {
      const alias = getAggregateAlias(agg.alias);
      const name = getAggregateExpression(agg, known);
      selectParts.push(`${name}${alias ? ` as ${alias}` : ''}`);
      selectNames.add(alias || name);
    });

    options.groupBy?.forEach((g) => {
      if (selectNames.has(g)) {
        // don't add if already selected
        return;
      }

      // user must manually select groupBys, for flexibility
      // selectParts.push(g)
    });
  }

  const selectPartsSql = selectParts.join(', ');

  queryParts.push('SELECT');
  queryParts.push(selectPartsSql);
  queryParts.push('FROM');
  queryParts.push(getTableIdentifier(database, table));

  const filterParts = getFilters(options, { knownColumns: known });
  if (filterParts) {
    queryParts.push('WHERE');
    queryParts.push(filterParts);
  }

  if (isAggregateMode && (options.groupBy?.length || 0) > 0) {
    queryParts.push('GROUP BY');
    queryParts.push(options.groupBy!.map((g) => quoteColumnName(g, known)).join(', '));
  }

  const orderBy = getOrderBy(options, undefined, known);
  if (orderBy) {
    queryParts.push('ORDER BY');
    queryParts.push(orderBy);
  }

  const limit = getLimit(options.limit);
  if (limit !== '') {
    queryParts.push(limit);
  }

  return concatQueryParts(queryParts);
};

export const isAggregateQuery = (builder: QueryBuilderOptions): boolean => (builder.aggregates?.length || 0) > 0;
export const getColumnByHint = (options: QueryBuilderOptions, hint: ColumnHint): SelectedColumn | undefined =>
  options.columns?.find((c) => c.hint === hint);
export const getColumnIndexByHint = (options: QueryBuilderOptions, hint: ColumnHint): number =>
  (options.columns || []).findIndex((c) => c.hint === hint);
export const getColumnsByHints = (
  options: QueryBuilderOptions,
  hints: readonly ColumnHint[]
): readonly SelectedColumn[] => {
  const columns = [];

  for (let hint of hints) {
    const col = getColumnByHint(options, hint);
    if (col !== undefined) {
      columns.push(col);
    }
  }

  return columns;
};

const getColumnIdentifier = (col: SelectedColumn, known?: ReadonlySet<string>): string => {
  const colName = quoteColumnName(col.name, known);

  if (col.alias && col.alias !== col.name && escapeIdentifier(col.alias) !== colName) {
    return `${colName} as "${col.alias}"`;
  }

  return colName;
};

/**
 * The names the generators may quote: the table's columns when the caller knows them, plus the aliases the
 * column list writes as quoted identifiers (GROUP BY and ORDER BY refer to those). Undefined when no column
 * list is available, which keeps quoteColumnName on its character rules.
 */
const getKnownNames = (
  options: QueryBuilderOptions,
  columnNames?: ReadonlySet<string>
): ReadonlySet<string> | undefined => {
  if (!columnNames || columnNames.size === 0) {
    return undefined;
  }

  const names = new Set(columnNames);
  options.columns?.forEach((c) => c.alias && names.add(c.alias));
  return names;
};

/**
 * Quotes a column name so ClickHouse reads it as one identifier. This is the one rule for every place a column is
 * written: the column list, aggregates, WHERE, GROUP BY and ORDER BY.
 *
 * With the table's column names (`known`), the rule is exact: a name that is a column is quoted when it is not a
 * plain identifier (`Revenue - USD`, `Customer's Name`, `Price [USD]`), and anything else is a typed expression
 * (`bytes / 1024`, `Timestamp::Date`, `x IS NULL`) and is left as written.
 *
 * Without it, characters decide, and the rule is conservative: a function call, a quoted name, a map access such
 * as a['k'], a list, a cast (`::`), an operator between spaces such as `bytes / 1024`, DISTINCT and an `as` alias
 * are left as written, and a name with whitespace or a colon is quoted.
 */
const quoteColumnName = (name: string, known?: ReadonlySet<string>): string => {
  if (known) {
    return known.has(name) && !/^[A-Za-z_][\w.]*$/.test(name) ? escapeIdentifier(name) : name;
  }

  if (
    /[()"'`[\],]/.test(name) ||
    name.includes('::') ||
    /\sas\s/i.test(name) ||
    /\s[-+*/%=<>|!&^]+\s/.test(name) ||
    /^distinct\s/i.test(name)
  ) {
    return name;
  }
  return /[\s:]/.test(name) ? escapeIdentifier(name) : name;
};

const getAggregateExpression = (agg: AggregateColumn, known?: ReadonlySet<string>): string =>
  `${agg.aggregateType}(${quoteColumnName(agg.column, known)})`;

export const getTableIdentifier = (database: string, table: string): string => {
  const sep = !database || !table ? '' : '.';
  return `${escapeIdentifier(database)}${sep}${escapeIdentifier(table)}`;
};

/**
 * Escapes a string for a single-quoted ClickHouse string literal: backslash and single quote are
 * the only characters that need escaping.
 */
export const escapeCHStringLiteral = (s: string): string => s.replace(/\\/g, '\\\\').replace(/'/g, "\\'");

export const escapeIdentifier = (id: string): string => {
  return id ? `"${id.replace(/"/g, '""')}"` : '';
};

/**
 * Sentinel Map key used to carry a raw JSON blob through the typed
 * Array(Map(String,String)) tuple cast in events/links SQL. Chosen to be
 * distinct from any valid OTel attribute key (OTel keys follow the pattern
 * [a-z_][0-9a-z_\-.*]* and never start with double-underscores).
 * Client-side expandJsonSentinel in utils.ts recognizes this key and
 * replaces the entry with the flattened key-value pairs from the JSON blob.
 */
export const JSON_SENTINEL_KEY = '__ch_json__';

/** Whether getFilters renders the value as the same quoted literal in every value position, with nothing for template interpolation to expand. */
export const isPlainStringValue = (value: string): boolean => value === value.trim() && !/[$()'"\\]|\[\[/.test(value);

const escapeValue = (value: string | number | boolean): string => {
  // Filter values are typed as strings, but JSON-typed attribute columns can
  // carry numeric/boolean values at runtime. Render those unquoted instead of
  // throwing on the string methods below.
  if (typeof value !== 'string') {
    return String(value);
  }

  if (value.includes('$') || value.includes('(') || value.includes(')') || value.includes("'") || value.includes('"')) {
    return value;
  }

  return `'${value}'`;
};

/**
 * Returns the SELECT column for trace duration.
 * Time unit is used to convert the value to milliseconds, as is required by Grafana's Trace panel.
 */
const getTraceDurationSelectSql = (columnIdentifier: string, timeUnit?: TimeUnit): string => {
  const alias = 'duration';
  switch (timeUnit) {
    case TimeUnit.Seconds:
      return `multiply(${columnIdentifier}, 1000) as ${alias}`;
    case TimeUnit.Milliseconds:
      return `${columnIdentifier} as ${alias}`;
    case TimeUnit.Microseconds:
      return `multiply(${columnIdentifier}, 0.001) as ${alias}`;
    case TimeUnit.Nanoseconds:
      return `multiply(${columnIdentifier}, 0.000001) as ${alias}`;
    default:
      return `${columnIdentifier} as ${alias}`;
  }
};

/** Returns the input time field converted to a Unix timestamp in nanoseconds and then adjusted to milliseconds. */
const convertTimeFieldToMilliseconds = (columnIdentifier: string) =>
  `multiply(toUnixTimestamp64Nano(${columnIdentifier}), 0.000001)`;

/**
 * Concatenates query parts with no empty spaces.
 */
/**
 * Returns the alias for an aggregate, with spaces replaced by underscores. An alias that is still not a plain
 * identifier (it has a hyphen or a dot, or starts with a digit) is quoted, since ClickHouse rejects it bare.
 */
const getAggregateAlias = (alias?: string): string => {
  const normalized = alias?.replace(/ /g, '_');
  if (!normalized) {
    return '';
  }
  return /^[A-Za-z_][A-Za-z0-9_]*$/.test(normalized) ? normalized : escapeIdentifier(normalized);
};

const concatQueryParts = (parts: readonly string[]): string => {
  let query = '';
  for (let i = 0; i < parts.length; i++) {
    const p = parts[i];
    if (!p) {
      continue;
    }

    query += p;

    if (i !== parts.length - 1) {
      query += ' ';
    }
  }

  return query;
};

/**
 * Writes an ORDER BY name the way the SELECT list writes it: an aggregate alias through getAggregateAlias, an
 * aggregate without an alias as its expression, and anything else through quoteColumnName.
 */
const getOrderByIdentifier = (options: QueryBuilderOptions, name: string, known?: ReadonlySet<string>): string => {
  const aggregates = options.aggregates || [];
  const byAlias = aggregates.find((a) => a.alias && a.alias === name);
  if (byAlias) {
    return getAggregateAlias(byAlias.alias);
  }

  const byExpression = aggregates.find((a) => `${a.aggregateType}(${a.column})` === name);
  if (byExpression) {
    return getAggregateExpression(byExpression, known);
  }

  return quoteColumnName(name, known);
};

/**
 * Returns the order by list, excluding the "ORDER BY" keyword.
 * If `hintsToGroup` is specified, orderBy columns with hints found in the Set will be grouped together.
 * e.g. when `hintsToGroup` equals Set([ColumnHint.FilterTime, ColumnHint.Time]),
 * result will be: "(TimestampTime, Timestamp) DESC, SeverityText ASC",
 * instead of: "TimestampTime DESC, Timestamp DESC, SeverityText ASC"
 */
const getOrderBy = (
  options: QueryBuilderOptions,
  hintsToGroup?: Set<ColumnHint>,
  known?: ReadonlySet<string>
): string => {
  const orderByParts: string[] = [];

  const hintGroup: { columns: string[]; dir?: OrderByDirection; insertIndex?: number } = { columns: [] };

  if ((options.orderBy?.length || 0) > 0) {
    options.orderBy?.forEach((o) => {
      let colName = o.name;

      const hintedColumn = o.hint && getColumnByHint(options, o.hint);

      if (hintedColumn) {
        colName = hintedColumn.alias || hintedColumn.name;
      }

      if (!colName) {
        return;
      }

      colName = getOrderByIdentifier(options, colName, known);

      const inHintGroup = o.hint && hintsToGroup?.has(o.hint);

      if (inHintGroup) {
        if (hintGroup.insertIndex === undefined) {
          // remember index of first column to be grouped, use that index for the whole group
          hintGroup.insertIndex = orderByParts.length;
        }

        hintGroup.columns.push(colName);

        if (!hintGroup.dir) {
          // use the direction of first grouped item for the whole group
          hintGroup.dir = o.dir;
        }
      } else {
        orderByParts.push(`${colName} ${o.dir}`);
      }
    });
  }

  if (hintGroup.columns.length > 0 && hintGroup.dir && hintGroup.insertIndex !== undefined) {
    let hintGroupColumnsJoined = hintGroup.columns.join(', ');

    if (hintGroup.columns.length > 1) {
      // only wrap in () if there's more than one column in the group
      hintGroupColumnsJoined = `(${hintGroupColumnsJoined})`;
    }

    orderByParts.splice(hintGroup.insertIndex, 0, `${hintGroupColumnsJoined} ${hintGroup.dir}`);
  }

  return orderByParts.join(', ');
};

/**
 * Returns the limit clause including the "LIMIT" keyword
 */
const getLimit = (limit?: number | undefined): string => {
  // ClickHouse only accepts an integer LIMIT, so a fractional value from the Limit input is rounded down.
  limit = Math.max(0, Math.floor(limit || 0));
  if (limit > 0) {
    return 'LIMIT ' + limit;
  }

  return '';
};

/**
 * Returns the filters in the WHERE clause, excluding the "WHERE" keyword
 */
export const getFilters = (
  options: QueryBuilderOptions,
  flags: { millisecondTimeRange?: boolean; knownColumns?: ReadonlySet<string> } = {}
): string => {
  const filters = options.filters || [];
  const builtFilters: string[] = [];

  for (const filter of filters) {
    if (filter.operator === FilterOperator.IsAnything) {
      continue;
    }

    const filterParts: string[] = [];

    const resolved = resolveFilterColumn(options, filter);
    let column = resolved.column;
    let type = resolved.type;

    if (!column) {
      continue;
    }

    if (filter.mapKey && type.startsWith('Map')) {
      column = `${quoteColumnName(column, flags.knownColumns)}['${filter.mapKey}']`;
      // Extract the value type from Map(KeyType, ValueType)
      const valueType = type.match(/Map\(\s*.+\s*,\s*(.+)\s*\)/)?.[1]?.trim() || 'String';
      type = valueType;
    } else if (filter.mapKey && type.startsWith('JSON')) {
      // JSON path extraction returns Dynamic, which ClickHouse's `IN` / `NOT IN` reject
      // with ILLEGAL_TYPE_OF_ARGUMENT. buildJSONPathAccess casts to Nullable(String) so
      // every filter operator works — `IS NULL` still detects missing keys (a plain
      // ::String cast would swallow that signal), and `=` / `!=` / `LIKE` are unaffected.
      column = buildJSONPathAccess(column, filter.mapKey);
      // Update type so filter value generation routes through the string-aware branches.
      type = 'String';
    } else {
      column = quoteColumnName(column, flags.knownColumns);
    }

    filterParts.push(column);

    let operator: string = filter.operator;
    let negate = false;
    if (filter.operator === FilterOperator.IsEmpty || filter.operator === FilterOperator.IsNotEmpty) {
      operator = '';
    } else if (filter.operator === FilterOperator.NotLike) {
      operator = 'LIKE';
      negate = true;
    } else if (filter.operator === FilterOperator.NotILike) {
      operator = 'ILIKE';
      negate = true;
    } else if (filter.operator === FilterOperator.OutsideGrafanaTimeRange) {
      operator = '';
      negate = true;
    } else if (filter.operator === FilterOperator.WithInGrafanaTimeRange) {
      operator = '';
    }

    if (operator) {
      filterParts.push(operator);
    }

    if (isNullFilter(filter.operator)) {
      // empty
    } else if (filter.operator === FilterOperator.IsEmpty) {
      filterParts.push(`= ''`);
    } else if (filter.operator === FilterOperator.IsNotEmpty) {
      filterParts.push(`!= ''`);
    } else if (isBooleanFilter(type)) {
      filterParts.push(String((filter as BooleanFilter).value));
    } else if (isNumberFilter(type)) {
      filterParts.push(String((filter as NumberFilter).value || '0'));
    } else if (isDateFilter(type)) {
      if (isDateFilterWithoutValue(type, filter.operator)) {
        if (isDateType(type)) {
          if (flags.millisecondTimeRange && isDateTime64Type(type)) {
            // The upper bound includes the whole boundary millisecond, so a page boundary can repeat a row
            // but never skips one.
            filterParts.push('>=', '$__fromTime_ms', 'AND', column, '<', '$__toTime_ms + INTERVAL 1 MILLISECOND');
          } else {
            filterParts.push('>=', '$__fromTime', 'AND', column, '<=', '$__toTime');
          }
        }
      } else {
        switch ((filter as DateFilterWithValue).value) {
          case 'GRAFANA_START_TIME':
            if (isDateType(type)) {
              filterParts.push('$__fromTime');
            }
            break;
          case 'GRAFANA_END_TIME':
            if (isDateType(type)) {
              filterParts.push('$__toTime');
            }
            break;
          default:
            filterParts.push(escapeValue(String((filter as DateFilterWithValue).value || 'TODAY')));
        }
      }
    } else if (isStringFilter(type, filter.operator)) {
      if (
        filter.operator === FilterOperator.Like ||
        filter.operator === FilterOperator.NotLike ||
        filter.operator === FilterOperator.ILike ||
        filter.operator === FilterOperator.NotILike
      ) {
        filterParts.push(`'%${filter.value || ''}%'`);
      } else {
        filterParts.push(escapeValue((filter as StringFilter).value || ''));
      }
    } else if (isMultiFilter(type, filter.operator, (filter as MultiFilter).value)) {
      filterParts.push(`(${(filter as MultiFilter).value?.map((v) => escapeValue(v.trim())).join(', ')})`);
    } else {
      filterParts.push(escapeValue((filter as StringFilter).value || ''));
    }

    if (negate) {
      filterParts.unshift('NOT', '(');
      filterParts.push(')');
    }

    filterParts.unshift('(');
    if (builtFilters.length > 0) {
      filterParts.unshift(filter.condition);
    }
    filterParts.push(')');

    const builtFilter = concatQueryParts(filterParts);
    builtFilters.push(builtFilter);
  }

  return concatQueryParts(builtFilters);
};

/**
 * Resolves the column name and type a filter applies to, preferring the hinted column when one is mapped.
 */
const resolveFilterColumn = (options: QueryBuilderOptions, filter: Filter): { column: string; type: string } => {
  let column = filter.key;
  let type = filter.type || '';
  let hintedColumn = filter.hint && getColumnByHint(options, filter.hint);

  // Fall back to Time/FilterTime if column not found
  if (filter.hint === ColumnHint.Time && !hintedColumn) {
    hintedColumn = getColumnByHint(options, ColumnHint.FilterTime);
  } else if (filter.hint === ColumnHint.FilterTime && !hintedColumn) {
    hintedColumn = getColumnByHint(options, ColumnHint.Time);
  }

  if (hintedColumn) {
    column = hintedColumn.alias || hintedColumn.name;
    type = hintedColumn.type || type;
  }

  return { column, type };
};

/**
 * When the "within dashboard time range" filter is on a coarse column (for example the seconds-precision
 * `TimestampTime` of the OTel logs schema), the filter still prunes data but cannot bound a logs page exactly.
 * Add a millisecond bound on the log time column so a page that starts inside a busy second makes progress.
 * Returns an empty string when no extra bound is needed.
 */
const getLogsMillisecondTimeBound = (options: QueryBuilderOptions): string => {
  const timeColumn = getColumnByHint(options, ColumnHint.Time);
  if (!timeColumn || !isDateTime64Type(timeColumn.type || '')) {
    return '';
  }

  const timeColumnName = timeColumn.alias || timeColumn.name;
  const hasCoarseRangeFilter = (options.filters || []).some((filter) => {
    if (filter.operator !== FilterOperator.WithInGrafanaTimeRange) {
      return false;
    }
    const { column, type } = resolveFilterColumn(options, filter);
    return column !== '' && column !== timeColumnName && isDateType(type) && !isDateTime64Type(type);
  });

  if (!hasCoarseRangeFilter) {
    return '';
  }

  return `( ${timeColumnName} >= $__fromTime_ms AND ${timeColumnName} < $__toTime_ms + INTERVAL 1 MILLISECOND )`;
};

const stripTypeModifiers = (type: string): string => {
  return type
    .toLowerCase()
    .replace(/\(/g, '')
    .replace(/\)/g, '')
    .replace(/nullable/g, '')
    .replace(/lowcardinality/g, '');
};
const isBooleanType = (type: string): boolean => type?.toLowerCase().startsWith('boolean');
const numberTypes = ['int', 'float', 'decimal'];
const isNumberType = (type: string): boolean => numberTypes.some((t) => type?.toLowerCase().includes(t));
const isDateType = (type: string): boolean =>
  type?.toLowerCase().startsWith('date') || type?.toLowerCase().startsWith('nullable(date');
// const isDateTimeType = (type: string): boolean => type?.toLowerCase().startsWith('datetime') || type?.toLowerCase().startsWith('nullable(datetime');
export const isStringType = (type: string): boolean => {
  type = stripTypeModifiers(type.toLowerCase());
  return (
    (type === 'string' || type.startsWith('fixedstring')) &&
    !(isBooleanType(type) || isNumberType(type) || isDateType(type))
  );
};
const isNullFilter = (operator: FilterOperator): boolean =>
  operator === FilterOperator.IsNull || operator === FilterOperator.IsNotNull;
const isBooleanFilter = (type: string): boolean => isBooleanType(type);
const isNumberFilter = (type: string): boolean => isNumberType(type);
const isDateFilterWithoutValue = (type: string, operator: FilterOperator): boolean =>
  isDateType(type) &&
  (operator === FilterOperator.WithInGrafanaTimeRange || operator === FilterOperator.OutsideGrafanaTimeRange);
const isDateFilter = (type: string): boolean => isDateType(type);
const isStringFilter = (type: string, operator: FilterOperator): boolean =>
  isStringType(type) && !(operator === FilterOperator.In || operator === FilterOperator.NotIn);
// The editor stores IN and NOT IN values as an array for every column type that is not boolean,
// number or date (see isMultiFilter in components/queryBuilder/utils.ts), but isStringType only
// covers String and FixedString. Treat an array as a list too, so Enum, UUID, IPv4, IPv6 and Bool
// columns get one literal per value instead of all values in one string (#2225).
const isMultiFilter = (type: string, operator: FilterOperator, value?: unknown): boolean =>
  (operator === FilterOperator.In || operator === FilterOperator.NotIn) && (isStringType(type) || Array.isArray(value));

/**
 * When filtering in the logs panel in explore view, we need a way to
 * map from the SQL generator's aliases back to the original column hints
 * so that filters can be added properly.
 */
const logAliasToColumnHintsEntries: ReadonlyArray<[string, ColumnHint]> = [
  ['timestamp', ColumnHint.FilterTime],
  ['timestamp', ColumnHint.Time], // duplicate key, last value is kept
  ['body', ColumnHint.LogMessage],
  ['level', ColumnHint.LogLevel],
  ['traceID', ColumnHint.TraceId],
];
export const logAliasToColumnHints: Map<string, ColumnHint> = new Map(logAliasToColumnHintsEntries);
export const logColumnHintsToAlias: Map<ColumnHint, string> = new Map(
  logAliasToColumnHintsEntries.map((e) => [e[1], e[0]])
);

export const _testExports = {
  getColumnIdentifier,
  getTableIdentifier,
  escapeIdentifier,
  escapeValue,
  concatQueryParts,
  getOrderBy,
  getLimit,
  getFilters,
  isStringType,
};
