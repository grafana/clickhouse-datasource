import { DataSourceJsonData, KeyValue } from '@grafana/data';
import otel, { defaultLogsTable, defaultMetricsTables, defaultTraceTable } from 'otel';
import { TimeUnit } from './queryBuilder';

export type SignalType = 'logs' | 'traces' | 'metrics';

/**
 * Configuration mode controls the datasource UI layout:
 * - 'classic': Full access to all databases/tables.
 * - 'single-table': Focused on one table. The user picks a signal type
 *   and configures the schema inline.
 */
export type ConfigMode = 'classic' | 'single-table';

export interface CHConfig extends DataSourceJsonData {
  /**
   * The version of the plugin this config was saved with
   */
  version: string;

  host: string;
  port: number;
  protocol: Protocol;
  secure?: boolean;
  path?: string;

  tlsSkipVerify?: boolean;
  tlsAuth?: boolean;
  tlsAuthWithCACert?: boolean;

  username: string;

  defaultDatabase?: string;
  defaultTable?: string;

  connMaxLifetime?: string;
  dialTimeout?: string;
  maxIdleConns?: string;
  maxOpenConns?: string;
  queryTimeout?: string;
  validateSql?: boolean;

  logs?: CHLogsConfig;
  traces?: CHTracesConfig;
  metrics?: CHMetricsConfig;

  aliasTables?: AliasTableEntry[];

  httpHeaders?: CHHttpHeader[];
  forwardGrafanaHeaders?: boolean;
  oauthPassThru?: boolean;
  oauthPassThruAllowFallback?: boolean;

  customSettings?: CHCustomSetting[];
  enableSecureSocksProxy?: boolean;
  enableRowLimit?: boolean;

  /**
   * Optional expected row count passed to sqlds as DriverSettings.RowCapacityHint.
   * sqlds pre-allocates each frame's fields to this value before scanning, avoiding
   * per-column slice growth on large results. Applied to every query, so leave
   * unset (0, disabled) unless queries reliably return a similar, large number
   * of rows. A value larger than the typical result wastes memory.
   */
  rowCapacityHint?: string;

  hideTableNameInAdhocFilters?: boolean;

  /**
   * Enables the Map key and JSON path discovery probes behind the filter
   * editor's key suggestions and the SQL editor's column suggestions. Each
   * probe is bounded by a row sample or, for the configured logs and traces
   * tables, by the recent time window, and can still be costly on very large
   * tables. Defaults to true. See issues #1843 and #2193.
   */
  enableMapKeysDiscovery?: boolean;

  /**
   * Makes the time macros render a relative time range, such as Last 6 hours,
   * with now() instead of the timestamps Grafana resolved it to, so that a
   * query reads the same at every refresh. The backend does the rendering, from
   * the range of the time picker that `getRangeRaw` attaches to a query.
   * Defaults to true.
   */
  useServerTimeForRelativeRanges?: boolean;

  pdcInjected?: boolean;

  /**
   * Configuration mode: 'classic' (all databases) or 'single-table' (focused).
   * Defaults to 'classic' when unset.
   */
  configMode?: ConfigMode;

  /**
   * Signal type for single-table mode. Declares what the configured table contains.
   */
  signalType?: SignalType;
}

interface CHSecureConfigProperties {
  password?: string;

  tlsCACert?: string;
  tlsClientCert?: string;
  tlsClientKey?: string;
}
export type CHSecureConfig = CHSecureConfigProperties | KeyValue<string>;

export interface CHHttpHeader {
  name: string;
  value: string;
  secure: boolean;
}

export interface CHCustomSetting {
  setting: string;
  value: string;
}

export interface CHLogsConfig {
  defaultDatabase?: string;
  defaultTable?: string;

  otelEnabled?: boolean;
  otelVersion?: string;

  filterTimeColumn?: string;
  timeColumn?: string;
  levelColumn?: string;
  messageColumn?: string;

  selectContextColumns?: boolean;
  contextColumns?: string[];
  showLogLinks?: boolean;

  // Extra top-level columns to select into log queries so they surface as
  // first-class fields (Fields sidebar, flyout, filters). Independent of the
  // Show-context feature. `additionalColumns` is an explicit list; defaults to
  // empty, so existing datasources keep their current behavior.
  additionalColumns?: string[];

  // JSON/Map columns whose keys are flattened into log labels (like the OTel
  // LogAttributes column) so their paths surface as fields in Explore. These
  // columns are also selected into log queries. Empty by default.
  attributeColumns?: string[];

  // Flattened label paths to drop, matched by subtree: "JsonBody.content.vendor"
  // also removes "JsonBody.content.vendor.email" and any leaf under it. Applied
  // after flattening (covers the OTel columns too). Use it to keep sensitive
  // paths out of the Fields list. Empty by default.
  attributeColumnExclusions?: string[];
}

export interface CHTracesConfig {
  defaultDatabase?: string;
  defaultTable?: string;

  otelEnabled?: boolean;
  otelVersion?: string;

  traceIdColumn?: string;
  spanIdColumn?: string;
  operationNameColumn?: string;
  parentSpanIdColumn?: string;
  serviceNameColumn?: string;
  durationColumn?: string;
  durationUnit?: string;
  startTimeColumn?: string;
  tagsColumn?: string;
  serviceTagsColumn?: string;
  kindColumn?: string;
  statusCodeColumn?: string;
  statusMessageColumn?: string;
  stateColumn?: string;
  instrumentationLibraryNameColumn?: string;
  instrumentationLibraryVersionColumn?: string;

  flattenNested?: boolean;
  traceEventsColumnPrefix?: string;
  traceLinksColumnPrefix?: string;
  showTraceLinks?: boolean;

  /**
   * Suffix appended to the traces table name to locate a companion trace-timestamp
   * index table (e.g. `<table>_trace_id_ts`). When such a table exists, trace ID
   * queries run a two-step lookup that narrows the main query's time range,
   * avoiding a full scan. Defaults to `_trace_id_ts` (the OTel convention).
   */
  traceTimestampTableSuffix?: string;
}

/**
 * Settings for OTel metrics, stored the way the opentelemetry-collector-contrib ClickHouse
 * exporter writes them: one table per data point type. The table names mirror the exporter's
 * `metrics_tables` option, so a non-default exporter setup is configured by copying its names.
 */
export interface CHMetricsConfig {
  defaultDatabase?: string;

  gaugeTable?: string;
  sumTable?: string;
  histogramTable?: string;
  exponentialHistogramTable?: string;
  summaryTable?: string;
}

export interface AliasTableEntry {
  targetDatabase: string;
  targetTable: string;
  aliasDatabase: string;
  aliasTable: string;
}

export enum Protocol {
  Native = 'native',
  Http = 'http',
}

export const defaultCHAdditionalSettingsConfig: Partial<CHConfig> = {
  logs: {
    defaultTable: defaultLogsTable,
    otelVersion: otel.getLatestVersion().version,
    selectContextColumns: true,
    contextColumns: [],
  },
  traces: {
    defaultTable: defaultTraceTable,
    otelVersion: otel.getLatestVersion().version,
    durationUnit: TimeUnit.Nanoseconds,
  },
  metrics: {
    ...defaultMetricsTables,
  },
};
