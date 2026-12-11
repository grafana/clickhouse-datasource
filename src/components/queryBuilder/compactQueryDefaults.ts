import { CoreApp } from '@grafana/data';
import { isEqual } from 'lodash';
import { Datasource } from 'data/CHDatasource';
import {
  BuilderMode,
  ColumnHint,
  MetricFunction,
  MetricSeriesAggregation,
  MetricType,
  QueryBuilderOptions,
  QueryType,
  SelectedColumn,
  TableColumn,
} from 'types/queryBuilder';
import { SignalType } from 'types/config';
import { isBuilderOptionsRunnable } from 'data/utils';
import { getColumnByHint } from 'data/sqlGenerator';
import otel from 'otel';
import {
  getDefaultLogsFilters,
  getDefaultLogsOrderBy,
  getDefaultTraceFilters,
  getDefaultTraceOrderBy,
} from './defaultQueryOptions';
import { isBooleanType, isDateType, isNumberType } from './utils';
import { isCollectionColumnType } from './views/columnNameHeuristics';

/**
 * Appends the datasource's configured extra log columns (`additionalColumns`, an explicit list) so
 * they surface as first-class fields, then its `attributeColumns`, which a query must select for the
 * backend to flatten their keys into log labels. Mutates `columns` / `includedColumns` in place.
 */
export const appendAdditionalLogColumns = (
  datasource: Datasource,
  allColumns: readonly TableColumn[],
  columns: SelectedColumn[],
  includedColumns: Set<string>
): void => {
  for (const columnName of [...datasource.getAdditionalLogColumns(), ...datasource.getLogAttributeColumns()]) {
    const baseName = columnName.split('[')[0];
    if (includedColumns.has(columnName) || includedColumns.has(baseName)) {
      continue;
    }
    // Carry the schema type so downstream consumers (e.g. the labels fold's
    // collection/date checks) can reason about the column. `allColumns` is the
    // fetched table schema; it is empty on a cold load before the schema
    // resolves, in which case the type stays undefined (best effort).
    const type = allColumns.find((c) => c.name === columnName || c.name === baseName)?.type;
    columns.push(type ? { name: columnName, type } : { name: columnName });
    includedColumns.add(columnName);
  }
};

export const getCompactQueryType = (signalType: SignalType): QueryType => {
  switch (signalType) {
    case 'logs':
      return QueryType.Logs;
    case 'metrics':
      return QueryType.TimeSeries;
    default:
      return QueryType.Traces;
  }
};

export const isDefaultCompactQuery = (builderOptions: QueryBuilderOptions): boolean => {
  return (
    builderOptions.queryType === QueryType.Table &&
    !builderOptions.database &&
    !builderOptions.table &&
    (!builderOptions.columns || builderOptions.columns.length === 0) &&
    (!builderOptions.filters || builderOptions.filters.length === 0) &&
    (!builderOptions.aggregates || builderOptions.aggregates.length === 0)
  );
};

export const isCompactQueryTypeMismatch = (builderOptions: QueryBuilderOptions, signalType: SignalType): boolean => {
  return builderOptions.queryType !== getCompactQueryType(signalType);
};

/**
 * The database and table a single-table data source is configured to query for its signal type.
 * Either value is empty when the configuration leaves it unset.
 */
export const getSingleTableLocation = (
  datasource: Datasource,
  signalType: SignalType
): { database: string; table: string } => {
  if (signalType === 'metrics') {
    // Metrics span one table per data point type; the picked metric decides which one is read.
    return {
      database: datasource.getDefaultMetricsDatabase(),
      table: '',
    };
  }

  if (signalType === 'logs') {
    return {
      database: datasource.getDefaultLogsDatabase() || datasource.getDefaultDatabase(),
      table: datasource.getDefaultLogsTable() || datasource.getDefaultTable() || '',
    };
  }

  return {
    database: datasource.getDefaultTraceDatabase() || datasource.getDefaultDatabase(),
    table: datasource.getDefaultTraceTable() || datasource.getDefaultTable() || '',
  };
};

/** Records `datasourceUid` as the data source the query belongs to. */
export const withDatasourceUid = (options: QueryBuilderOptions, datasourceUid: string): QueryBuilderOptions => ({
  ...options,
  meta: { ...options.meta, datasourceUid },
});

/**
 * True when two sets of options match apart from the recorded owning data source. Explore records
 * the owner on queries the editor builds, so comparing a query against freshly built defaults must
 * not count it.
 */
export const isSameQueryOptions = (a: QueryBuilderOptions, b: QueryBuilderOptions): boolean => {
  const withoutOwner = (options: QueryBuilderOptions): QueryBuilderOptions => {
    if (options.meta?.datasourceUid === undefined) {
      return options;
    }
    const { datasourceUid: discardedDatasourceUid, ...meta } = options.meta;
    void discardedDatasourceUid;
    // A meta that only held the owner compares like no meta at all.
    if (Object.keys(meta).length === 0) {
      const { meta: discardedMeta, ...rest } = options;
      void discardedMeta;
      return rest;
    }
    return { ...options, meta };
  };
  return isEqual(withoutOwner(a), withoutOwner(b));
};

/** True when the query's location differs from the one this data source is configured for. */
const isOnOtherLocation = (
  builderOptions: QueryBuilderOptions,
  location: { database: string; table: string }
): boolean =>
  builderOptions.table !== location.table ||
  Boolean(location.database && builderOptions.database !== location.database);

/**
 * True when a compact query reads a table other than the one this data source is configured for.
 * A query with no table of its own reads the configured one, and a metrics data source holds one
 * table per data point type, so a metric names its own. Such a query may have been kept from
 * another data source or authored on purpose, which cannot be told apart outside Explore.
 */
export const isQueryOnOtherTable = (
  builderOptions: QueryBuilderOptions,
  datasource: Datasource,
  signalType: SignalType
): boolean => {
  if (signalType === 'metrics' || !builderOptions.table) {
    return false;
  }

  const location = getSingleTableLocation(datasource, signalType);
  return Boolean(location.table) && isOnOtherLocation(builderOptions, location);
};

/**
 * True when a builder query was carried over from another data source and does not fit this
 * single-table data source: its query type does not match the signal, or it reads a table other
 * than the configured one.
 *
 * Grafana keeps the query as-is when the user switches between two data sources of the same
 * plugin type, so a carried-over query still records the other data source in
 * `meta.datasourceUid`. A query without that record, or with this data source's, belongs here
 * (a panel opened in Explore, a history entry, a shared link) and is kept.
 *
 * A metrics data source builds time series queries that carry a metric, so a logs or traces query
 * never fits it, and a query that carries a metric fits any metrics data source: the metric it
 * names sets the table to read.
 *
 * Table queries are never treated as carried over, since a single-table data source does not
 * build them; they were authored and are kept. Neither are queries opened from a trace or log
 * link, which carry `meta.minimized` (even once expanded).
 */
export const isQueryFromOtherSingleTableSource = (
  builderOptions: QueryBuilderOptions,
  datasource: Datasource,
  signalType: SignalType
): boolean => {
  const isCompactShaped =
    builderOptions.queryType === QueryType.Logs ||
    builderOptions.queryType === QueryType.Traces ||
    Boolean(builderOptions.metric);
  const owner = builderOptions.meta?.datasourceUid;
  if (!isCompactShaped || builderOptions.meta?.minimized !== undefined || !owner || owner === datasource.uid) {
    return false;
  }

  if (signalType === 'metrics') {
    return !builderOptions.metric;
  }

  const location = getSingleTableLocation(datasource, signalType);
  if (!location.table) {
    return false;
  }

  return isCompactQueryTypeMismatch(builderOptions, signalType) || isOnOtherLocation(builderOptions, location);
};

/**
 * True when the compact editor converts a carried-over query for this data source. Only
 * Explore does this, since its queries are not saved. In a dashboard the same query may have
 * been authored before the data source switched to single-table mode, so it is kept.
 */
export const shouldConvertCarriedOverQuery = (
  builderOptions: QueryBuilderOptions,
  datasource: Datasource,
  signalType: SignalType,
  app: CoreApp | undefined
): boolean => {
  return app === CoreApp.Explore && isQueryFromOtherSingleTableSource(builderOptions, datasource, signalType);
};

/**
 * Coarse kind of a ClickHouse column type, for matching a filter to a same-named column in
 * another table. Nullable and LowCardinality wrappers do not change the kind.
 */
const getColumnTypeKind = (type: string): string => {
  let inner = type.trim();
  while (/^(Nullable|LowCardinality)\(/.test(inner) && inner.endsWith(')')) {
    inner = inner.slice(inner.indexOf('(') + 1, -1).trim();
  }

  if (isCollectionColumnType(inner)) {
    return inner.split('(')[0];
  }
  if (isDateType(inner)) {
    return 'date';
  }
  if (isNumberType(inner)) {
    return 'number';
  }
  if (isBooleanType(inner)) {
    return 'boolean';
  }
  return 'string';
};

/**
 * Rebuilds a query carried over from another data source: this data source's compact defaults,
 * plus the carried filters that still fit. A filter on a column fits when this table has the
 * column with the same kind of type. A filter on a role fits when both queries have the same
 * signal, or when it is a trace ID filter and the defaults have a trace ID column. Search text
 * carries over only between data sources of the same signal.
 *
 * Filters are joined in order with no grouping, so dropping one side of an OR would change what
 * the rest selects. When some filters do not fit and any filter uses OR, none are carried.
 */
export const convertCarriedOverQuery = (
  carried: QueryBuilderOptions,
  defaults: QueryBuilderOptions,
  tableColumns: readonly TableColumn[]
): QueryBuilderOptions => {
  const sameSignal = carried.queryType === defaults.queryType;
  const columnKinds = new Map(tableColumns.map((column) => [column.name, getColumnTypeKind(column.type)]));
  const hasTraceIdColumn = Boolean(getColumnByHint(defaults, ColumnHint.TraceId));
  const carriedFilters = carried.filters || [];
  const fittingFilters = carriedFilters.filter((filter) =>
    filter.key
      ? columnKinds.get(filter.key) === getColumnTypeKind(filter.type)
      : sameSignal || (filter.hint === ColumnHint.TraceId && hasTraceIdColumn)
  );

  let filters = defaults.filters || [];
  if (sameSignal && fittingFilters.length === carriedFilters.length) {
    filters = carriedFilters;
  } else if (!carriedFilters.some((filter) => filter.condition === 'OR')) {
    // Roles the carried filters do not set keep their defaults, so the time range still applies.
    const carriedRoles = new Set(fittingFilters.filter((filter) => !filter.key).map((filter) => filter.hint));
    filters = [...filters.filter((filter) => filter.key || !carriedRoles.has(filter.hint)), ...fittingFilters];
  }

  const logMessageLike = sameSignal ? carried.meta?.logMessageLike : undefined;
  return {
    ...defaults,
    filters,
    meta: logMessageLike ? { ...defaults.meta, logMessageLike } : defaults.meta,
  };
};

/**
 * The options this data source builds for its signal, keeping what still fits from
 * `builderOptions`. This is what a notice offers when a query from another data source, or one
 * authored before this data source switched to single-table mode, cannot be shown here. The
 * target table's columns are fetched because fitting filters needs them.
 */
export const convertToSignalDefaults = async (
  datasource: Datasource,
  signalType: SignalType,
  builderOptions: QueryBuilderOptions
): Promise<QueryBuilderOptions> => {
  if (signalType === 'metrics') {
    // Metrics defaults pick no metric yet: the metric picked next sets the table to read.
    return withDatasourceUid(buildCompactQueryDefaults(datasource, signalType), datasource.uid);
  }

  const { database, table } = getSingleTableLocation(datasource, signalType);
  // A failed fetch converts with no columns, so only fitting role filters are kept.
  const columns = table
    ? await datasource.getColumnsCached(database, table).catch((ex: unknown) => {
        console.error(ex);
        return [];
      })
    : [];
  const defaults = buildCompactQueryDefaults(datasource, signalType, '', columns);
  return withDatasourceUid(convertCarriedOverQuery(builderOptions, defaults, columns), datasource.uid);
};

/**
 * True when the compact editor should replace the saved options with generated defaults.
 * A mismatched query type alone is not enough: a query with meaningful user content
 * (columns, filters, aggregates, group by, or order by) must be preserved, never
 * silently replaced.
 */
export const shouldBuildCompactQueryDefaults = (
  builderOptions: QueryBuilderOptions,
  signalType: SignalType
): boolean => {
  if (isDefaultCompactQuery(builderOptions)) {
    return true;
  }

  return isCompactQueryTypeMismatch(builderOptions, signalType) && !isBuilderOptionsRunnable(builderOptions);
};

export function buildCompactQueryDefaults(
  datasource: Datasource,
  signalType: SignalType,
  fallbackTable = '',
  allColumns: readonly TableColumn[] = []
): QueryBuilderOptions {
  switch (signalType) {
    case 'logs':
      return buildCompactLogsDefaults(datasource, fallbackTable, allColumns);
    case 'metrics':
      return buildCompactMetricsDefaults(datasource);
    default:
      return buildCompactTracesDefaults(datasource, fallbackTable);
  }
}

/**
 * A metrics query with no metric picked yet. It generates no SQL until the metrics editor picks a
 * metric, which also sets the table holding it.
 */
export const buildCompactMetricsDefaults = (datasource: Datasource): QueryBuilderOptions => ({
  database: datasource.getDefaultMetricsDatabase(),
  table: '',
  queryType: QueryType.TimeSeries,
  metric: {
    name: '',
    type: MetricType.Gauge,
    fn: MetricFunction.Avg,
    aggregation: MetricSeriesAggregation.Avg,
    groupBy: [],
  },
  filters: [],
});

/**
 * True when the metrics editor should show a query: one it built (it has a metric), or a new or
 * empty one it can take over. Classic time series or table queries authored before the data
 * source switched to the metrics signal are kept in the classic builder.
 */
export const isMetricsEditorQuery = (builderOptions: QueryBuilderOptions): boolean =>
  Boolean(builderOptions.metric) || isDefaultCompactQuery(builderOptions) || !isBuilderOptionsRunnable(builderOptions);

const buildCompactLogsDefaults = (
  datasource: Datasource,
  fallbackTable: string,
  allColumns: readonly TableColumn[]
): QueryBuilderOptions => {
  const location = getSingleTableLocation(datasource, 'logs');
  const otelVersion = datasource.getLogsOtelVersion();
  const columns = getLogsDefaultColumns(datasource, allColumns);

  return {
    database: location.database,
    table: location.table || fallbackTable,
    queryType: QueryType.Logs,
    mode: BuilderMode.List,
    columns,
    filters: getDefaultLogsFilters(),
    orderBy: getDefaultLogsOrderBy(),
    limit: 1000,
    meta: {
      otelEnabled: Boolean(otelVersion),
      otelVersion,
    },
  };
};

const buildCompactTracesDefaults = (datasource: Datasource, fallbackTable: string): QueryBuilderOptions => {
  const location = getSingleTableLocation(datasource, 'traces');
  const otelVersion = datasource.getTraceOtelVersion();

  return {
    database: location.database,
    table: location.table || fallbackTable,
    queryType: QueryType.Traces,
    columns: getDefaultColumns(datasource.getDefaultTraceColumns()),
    filters: getDefaultTraceFilters(),
    orderBy: getDefaultTraceOrderBy(),
    limit: 1000,
    meta: {
      otelEnabled: Boolean(otelVersion),
      otelVersion,
      traceDurationUnit: datasource.getDefaultTraceDurationUnit(),
      flattenNested: datasource.getDefaultTraceFlattenNested(),
      traceEventsColumnPrefix: datasource.getDefaultTraceEventsColumnPrefix(),
      traceLinksColumnPrefix: datasource.getDefaultTraceLinksColumnPrefix(),
      traceTimestampTableSuffix: datasource.getTraceTimestampTableSuffix(),
    },
  };
};

// The 'latest' OTel alias resolves the log schema against the actual table
// rather than a fixed version: pre-v0.151.0 collector tables keep their
// TimestampTime column, newer ones don't, and both exist in the wild (see
// #1900). This mirrors useOtelColumns in logsQueryBuilderHooks. Pinned
// versions are honoured as-is, and without fetched columns the static latest
// map from the datasource remains the fallback.
const getLogsDefaultColumnMap = (
  datasource: Datasource,
  tableColumnNames: readonly string[]
): Map<ColumnHint, string> => {
  const otelConfig = otel.getVersion(datasource.getLogsOtelVersion());
  if (otelConfig?.version === 'latest' && tableColumnNames.length > 0) {
    return otel.detectLogsVersion(tableColumnNames).logColumnMap;
  }

  return datasource.getDefaultLogsColumns();
};

const getLogsDefaultColumns = (datasource: Datasource, allColumns: readonly TableColumn[]): SelectedColumn[] => {
  const nextColumns = getDefaultColumns(
    getLogsDefaultColumnMap(
      datasource,
      allColumns.map((column) => column.name)
    )
  );
  const includedColumns = new Set(nextColumns.map((c) => c.name));

  if (datasource.shouldSelectLogContextColumns()) {
    const contextColumnNames = datasource.getLogContextColumnNames();

    for (let columnName of contextColumnNames) {
      if (includedColumns.has(columnName) || includedColumns.has(columnName.split('[')[0])) {
        continue;
      }

      nextColumns.push({ name: columnName });
      includedColumns.add(columnName);
    }
  }

  appendAdditionalLogColumns(datasource, allColumns, nextColumns, includedColumns);

  return nextColumns;
};

const getDefaultColumns = (columns: Map<ColumnHint, string>): SelectedColumn[] => {
  const nextColumns: SelectedColumn[] = [];
  for (let [hint, name] of columns) {
    nextColumns.push({ name, hint });
  }
  return nextColumns;
};
