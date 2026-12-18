import { ColumnHint, TableKeys, TimeUnit } from 'types/queryBuilder';
import { keyReferencesColumn } from 'data/tableKeys';

export const defaultLogsTable = 'otel_logs';
export const defaultTraceTable = 'otel_traces';

export const traceTimestampTableSuffix = '_trace_id_ts';

/**
 * Default metric table names of the opentelemetry-collector-contrib ClickHouse exporter
 * (its `metrics_tables` option). Older exporter versions used the same names, apart from
 * exponential histograms, see legacyExponentialHistogramTable.
 */
export const defaultMetricsTables = {
  gaugeTable: 'otel_metrics_gauge',
  sumTable: 'otel_metrics_sum',
  histogramTable: 'otel_metrics_histogram',
  exponentialHistogramTable: 'otel_metrics_exp_histogram',
  summaryTable: 'otel_metrics_summary',
} as const;

/** The exponential histogram table name used by exporter versions before `metrics_tables`. */
export const legacyExponentialHistogramTable = 'otel_metrics_exponential_histogram';

export interface OtelVersion {
  name: string;
  version: string;
  specUrl?: string;
  logsTable: string;
  logColumnMap: Map<ColumnHint, string>;
  logLevels: string[];
  traceTable: string;
  traceColumnMap: Map<ColumnHint, string>;
  traceDurationUnit: TimeUnit.Nanoseconds;
  flattenNested: boolean;
  traceEventsColumnPrefix: string;
  traceLinksColumnPrefix: string;
}

const otel129: OtelVersion = {
  name: '1.2.9',
  version: '1.29.0',
  specUrl: 'https://opentelemetry.io/docs/specs/otel',
  logsTable: defaultLogsTable,
  logColumnMap: new Map<ColumnHint, string>([
    [ColumnHint.FilterTime, 'TimestampTime'],
    [ColumnHint.Time, 'Timestamp'],
    [ColumnHint.LogMessage, 'Body'],
    [ColumnHint.LogLevel, 'SeverityText'],
    [ColumnHint.TraceId, 'TraceId'],
    [ColumnHint.ResourceAttributes, 'ResourceAttributes'],
    [ColumnHint.ScopeAttributes, 'ScopeAttributes'],
    [ColumnHint.LogAttributes, 'LogAttributes'],
  ]),
  logLevels: ['TRACE', 'DEBUG', 'INFO', 'WARN', 'ERROR', 'FATAL'],
  traceTable: defaultTraceTable,
  traceColumnMap: new Map<ColumnHint, string>([
    [ColumnHint.Time, 'Timestamp'],
    [ColumnHint.TraceId, 'TraceId'],
    [ColumnHint.TraceSpanId, 'SpanId'],
    [ColumnHint.TraceParentSpanId, 'ParentSpanId'],
    [ColumnHint.TraceServiceName, 'ServiceName'],
    [ColumnHint.TraceOperationName, 'SpanName'],
    [ColumnHint.TraceDurationTime, 'Duration'],
    [ColumnHint.TraceTags, 'SpanAttributes'],
    [ColumnHint.TraceServiceTags, 'ResourceAttributes'],
    [ColumnHint.TraceStatusCode, 'StatusCode'],
    [ColumnHint.TraceKind, 'SpanKind'],
    [ColumnHint.TraceStatusMessage, 'StatusMessage'],
    [ColumnHint.TraceState, 'TraceState'],
  ]),
  flattenNested: false,
  traceDurationUnit: TimeUnit.Nanoseconds,
  traceEventsColumnPrefix: 'Events',
  traceLinksColumnPrefix: 'Links',
};

// otel130 tracks the otel_logs schema produced by opentelemetry-collector-contrib's
// clickhouseexporter starting in v0.151.0, which dropped the TimestampTime column
// (the table now orders/partitions directly on Timestamp). FilterTime is intentionally
// omitted from logColumnMap — sqlGenerator's getFilters() falls back to ColumnHint.Time
// when FilterTime is unmapped, and getOrderBy() drops orderBy entries whose hint
// doesn't resolve. See:
//   https://github.com/open-telemetry/opentelemetry-collector-contrib/pull/47720
//   https://github.com/open-telemetry/opentelemetry-collector-contrib/issues/48770
// otel_traces and otel_traces_trace_id_ts schemas were not changed.
const otel130: OtelVersion = {
  ...otel129,
  name: '1.3.0',
  version: '1.30.0',
  logColumnMap: new Map<ColumnHint, string>([
    [ColumnHint.Time, 'Timestamp'],
    [ColumnHint.LogMessage, 'Body'],
    [ColumnHint.LogLevel, 'SeverityText'],
    [ColumnHint.TraceId, 'TraceId'],
    [ColumnHint.ResourceAttributes, 'ResourceAttributes'],
    [ColumnHint.ScopeAttributes, 'ScopeAttributes'],
    [ColumnHint.LogAttributes, 'LogAttributes'],
  ]),
};

export const versions: readonly OtelVersion[] = [
  // When selected, the log schema version is detected from the table's columns and keys
  // (see detectLogsVersion). The static map here is the fallback for paths that
  // can't inspect the table, and always tracks the newest schema.
  { ...otel130, name: 'auto (latest)', version: 'latest' },
  otel130,
  otel129,
];

export const getLatestVersion = (): OtelVersion => versions[0];

const isKeyedOnTimestampOnly = ({ sortingKey, partitionKey }: TableKeys): boolean =>
  [sortingKey, partitionKey].some((key) => keyReferencesColumn(key, 'Timestamp')) &&
  ![sortingKey, partitionKey].some((key) => keyReferencesColumn(key, 'TimestampTime'));

/**
 * Picks the log schema version that matches an actual table's columns and keys.
 * The collector's migration is non-destructive, so both schema generations
 * coexist in the wild: tables created before clickhouseexporter v0.151.0 keep
 * their TimestampTime column, tables created after don't have it.
 * TimestampTime is the only column that distinguishes the two. When the
 * table's keys reference Timestamp but not TimestampTime (see #2103), the
 * 1.3.0 map applies, so the time filter uses the column in the keys. Callers
 * that pin an explicit version bypass this entirely.
 */
export const detectLogsVersion = (columnNames: readonly string[], keys?: TableKeys): OtelVersion =>
  columnNames.includes('TimestampTime') && !(keys && isKeyedOnTimestampOnly(keys)) ? otel129 : otel130;
export const getVersion = (version: string | undefined): OtelVersion | undefined => {
  if (!version) {
    return;
  }

  return versions.find((v) => v.version === version);
};

export default {
  traceTimestampTableSuffix,
  versions,
  detectLogsVersion,
  getLatestVersion,
  getVersion,
};
