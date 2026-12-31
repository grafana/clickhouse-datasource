import {
  AdHocVariableFilter,
  DataFrame,
  DataFrameView,
  DataQueryError,
  DataQueryRequest,
  DataQueryResponse,
  DataSourceGetDrilldownsApplicabilityOptions,
  DataSourceInstanceSettings,
  DataSourceWithLogsContextSupport,
  DataSourceWithLogsLabelTypesSupport,
  DataSourceWithQueryModificationSupport,
  DataSourceWithSupplementaryQueriesSupport,
  DataSourceWithToggleableQueryFiltersSupport,
  dateTime,
  DrilldownsApplicability,
  Field,
  getTimeZone,
  getTimeZoneInfo,
  LoadingState,
  LogRowContextOptions,
  LogRowContextQueryDirection,
  LogRowModel,
  MetricFindValue,
  QueryFilterOptions,
  QueryFixAction,
  ScopedVars,
  SupplementaryQueryOptions,
  SupplementaryQueryType,
  TimeRange,
  ToggleFilterAction,
  TypedVariableModel,
} from '@grafana/data';
import { DataSourceWithBackend, getTemplateSrv, HealthCheckError } from '@grafana/runtime';
import { trackClickhouseHealthCheckFailed } from 'tracking';
import LogsContextPanel from 'components/LogsContextPanel';
import { cloneDeep, isString } from 'lodash';
import otel from 'otel';
import { createElement as createReactElement, ReactNode } from 'react';
import { catchError, concatMap, firstValueFrom, from, mergeMap, Observable, of } from 'rxjs';
import { CHConfig, ConfigMode, SignalType } from 'types/config';
import {
  AggregateColumn,
  AggregateType,
  BuilderMode,
  ColumnHint,
  Filter,
  FilterOperator,
  LinkTable,
  MetricLabel,
  MetricLabelSource,
  MetricType,
  OrderByDirection,
  QueryBuilderOptions,
  StringFilter,
  QueryType,
  SelectedColumn,
  SqlFunction,
  TableColumn,
  TimeUnit,
} from 'types/queryBuilder';
import { CHBuilderQuery, CHQuery, EditorType } from 'types/sql';
import { pluginVersion } from 'utils/version';
import {
  getConfiguredMetricTables,
  getMetricCatalogSql,
  getMetricHealthSql,
  getMetricLabelKeysSql,
  getMetricTableFeatures,
  getMetricLabelValuesSql,
  getSummaryQuantilesSql,
  MetricCatalogEntry,
  MetricHealth,
  MetricTableFeatures,
  MetricTables,
  resolveMetricTables,
} from './metrics';
import { AdHocFilter, FilterApplicability, leftOutFiltersNotice } from './adHocFilter';
import {
  buildLogLevelAggregateExpressions,
  DEFAULT_LOGS_ALIAS,
  getIntervalInfo,
  getTimeFieldRoundingClause,
  splitLogsVolumeFrames,
  TIME_FIELD_ALIAS,
} from './logs';
import { applyMinIntervalToScopedVars } from './queryInterval';
import {
  escapeIdentifier,
  generateSql,
  getColumnByHint,
  getTableIdentifier,
  isStringType,
  logAliasToColumnHints,
  escapeCHStringLiteral,
} from './sqlGenerator';

// Re-exported for existing imports; the implementation lives with the other SQL escaping helpers.
export { escapeCHStringLiteral };
import { buildJSONPathAccess, mintJSONAdhocKey, parseJSONAdhocKey } from './jsonPath';
import { planSqlLogsVolume } from './logsVolumeSql';
import {
  foldDiscoveredLogFieldsIntoLabels,
  foldSqlLogFieldsIntoLabels,
  labelsFieldName,
  mapGrafanaFormatToQueryType,
  transformQueryResponseWithTraceAndLogLinks,
  withEscapedTraceId,
  withEscapedTraceIdFilter,
} from './utils';
import { transformMetricHeatmapFrames } from './metricsHeatmap';
import { transformMetricSeriesNames } from './metricsSeriesNames';
import { CHVariableSupport } from './CHVariableSupport';
import { createAnnotationSupport } from './CHAnnotationSupport';
import { interpolateVariables } from './variableValues';

interface ResolvedColumn {
  columnName: string;
  mapKey: string;
  column: SelectedColumn | undefined;
  columnType: string;
  hasMapKey: boolean;
}

const attributeColumnHints = new Set([
  ColumnHint.ResourceAttributes,
  ColumnHint.ScopeAttributes,
  ColumnHint.LogAttributes,
]);
const legacyAttributeColumns = new Set(['ResourceAttributes', 'ScopeAttributes', 'LogAttributes']);

// A Map or JSON column can hold OTel attribute map keys; both are treated as attribute
// columns for map-key splitting and value typing. Shared so the checks stay in sync.
const isAttributeColumnType = (type?: string): boolean => Boolean(type?.startsWith('Map') || type?.startsWith('JSON'));

// Columns the trace-ID optimization's WITH clause reads from the
// `<table><suffix>` companion table. The optimization is only safe when the
// companion actually exposes all of them.
const TRACE_TIMESTAMP_TABLE_REQUIRED_COLUMNS = ['Start', 'End', 'TraceId'];

// The columns of system.functions that the SQL editor reads.
const SQL_FUNCTION_COLUMNS = [
  'name',
  'is_aggregate',
  'case_insensitive',
  'alias_to',
  'origin',
  'description',
  'syntax',
  'arguments',
  'returned_value',
  'examples',
  'categories',
] as const;
type SqlFunctionColumn = (typeof SQL_FUNCTION_COLUMNS)[number];

// Row cap for the Map-key discovery probe on free-form tables (no known time
// column to prune by). Bounds the scan to a sample instead of the whole column.
const MAP_KEY_PROBE_ROW_SAMPLE = 100000;
// Recent-data window used to bound attribute-discovery/value probes on a table
// with a known time column, so they prune instead of scanning the full column.
const ADHOC_PROBE_TIME_WINDOW = 'INTERVAL 6 HOUR';
const JSON_PATH_SUGGESTION_LIMIT = 5000;
const VALUE_SUGGESTION_TIMEOUT_S = 5;
// A query that places ad-hoc filters itself with the $__adHocFilters macro; the
// same test applyTemplateVariables makes.
const ADHOC_FILTERS_MACRO = /\$__adHocFilters\s*\(\s*['"](.+?)['"]\s*\)/;

/** Options for the filter value suggestions of the query builder, and of ad-hoc filters on JSON columns. */
export interface DistinctValueOptions {
  /**
   * A time column that bounds the scan to `timeRange`, best one in the table keys (see
   * fetchTimeKeyColumn). Without one the scan reads a sample of the table instead.
   */
  timeColumn?: string;
  timeColumnType?: string;
  /**
   * The time range that bounds the scan, such as the one Grafana passes to ad-hoc filter lookups.
   * Defaults to the dashboard time range.
   */
  timeRange?: TimeRange;
  search?: string;
  /** SQL condition of the other filters of the query, so suggestions match what the query would return. */
  where?: string;
  /** Aborts the lookup: Grafana then cancels the query, so a superseded search stops running. */
  signal?: AbortSignal;
}

const DATE_COLUMN_TYPE = /^(Nullable\()?(Date|Date32|DateTime|DateTime64)\b/;

function getAttributeColumnByDisplayPrefix(
  builderOptions: QueryBuilderOptions,
  columnPrefix: string
): SelectedColumn | undefined {
  const normalizedPrefix = normalizeLogFieldName(columnPrefix);

  return builderOptions.columns?.find((column) => {
    const isAttributeHint = column.hint ? attributeColumnHints.has(column.hint) : false;
    const isAttributeType = isAttributeColumnType(column.type);
    if (!isAttributeHint && !isAttributeType) {
      return false;
    }

    const candidates = isAttributeHint ? [column.name, column.alias, column.hint] : [column.name, column.alias];
    return candidates.filter(isString).some((candidate) => normalizeLogFieldName(candidate) === normalizedPrefix);
  });
}

/**
 * Resolve a filter key to a column in the builder options, handling OTel map key
 * splitting and alias/hint lookup. `knownColumns` (the live table schema, when
 * available) lets us split and type any Map/JSON attribute column, including ones
 * the selected-column list stores without a type.
 */
function resolveFilterColumn(
  builderOptions: QueryBuilderOptions,
  key: string,
  knownColumns?: readonly TableColumn[]
): ResolvedColumn {
  let columnName = key;
  let mapKey = '';

  // Convert flattened/merged OTel attributes into a column+path pair.
  const prefixIndex = columnName.indexOf('.');
  if (prefixIndex > -1) {
    const columnPrefix = columnName.substring(0, prefixIndex);
    const attributeColumn = getAttributeColumnByDisplayPrefix(builderOptions, columnPrefix);
    if (attributeColumn) {
      mapKey = columnName.substring(prefixIndex + 1);
      columnName = attributeColumn.alias || attributeColumn.name;
    } else if (legacyAttributeColumns.has(columnPrefix)) {
      mapKey = columnName.substring(prefixIndex + 1);
      columnName = columnPrefix;
    } else if (knownColumns?.some((c) => c.name === columnPrefix && isAttributeColumnType(c.type))) {
      // Split any Map/JSON attribute column detected from the live schema (e.g.
      // traces' SpanAttributes or a non-OTel Map column), even when the selected
      // column carries no type.
      mapKey = columnName.substring(prefixIndex + 1);
      columnName = columnPrefix;
    }
  }

  // Find selected column by alias/name
  const lookupByAlias = builderOptions.columns?.find((c) => c.alias === columnName);
  const lookupByName = builderOptions.columns?.find((c) => c.name === columnName);
  const lookupByLogsAlias = logAliasToColumnHints.has(columnName)
    ? getColumnByHint(builderOptions, logAliasToColumnHints.get(columnName)!)
    : undefined;
  const column = lookupByAlias || lookupByName || lookupByLogsAlias;

  // Prefer the selected column's type, but fall back to the live schema type so map-key
  // filters resolve Map vs JSON authoritatively even when the selected column is stored
  // without a type (the default OTel columns are). Look up by the real column name, not
  // `columnName`, which may be an alias and would miss the schema.
  const schemaLookupName = column?.name ?? columnName;
  const columnType = column?.type || knownColumns?.find((c) => c.name === schemaLookupName)?.type || '';

  return {
    columnName,
    mapKey,
    column,
    columnType,
    hasMapKey: mapKey !== '',
  };
}

/** Build a filter object from resolved column info. */
function buildFilter(resolved: ResolvedColumn, operator: StringFilter['operator'], value: string): Filter {
  return {
    condition: 'AND',
    key: resolved.column?.hint ? '' : resolved.columnName,
    hint: resolved.column?.hint || undefined,
    mapKey: resolved.hasMapKey ? resolved.mapKey : undefined,
    // Map columns use bracket access (`col['key']`); only genuine JSON columns use
    // the dot-path branch. Default an unknown-type attribute filter to Map, which
    // matches the standard OTel schema and avoids emitting invalid `col.key` SQL.
    type: resolved.hasMapKey ? (resolved.columnType.startsWith('JSON') ? 'JSON' : 'Map(String, String)') : 'string',
    filterType: 'custom',
    operator,
    value,
  };
}

/** Check whether a filter targets the same column as a resolved column reference. */
function filterMatchesColumn(f: Filter, resolved: ResolvedColumn): boolean {
  // Compare the owning column the same way in both branches: by hint when both
  // sides carry one, otherwise by key/name. Without this, a map-key filter
  // matches on key + type family alone, so a filter stored against one
  // attribute column (e.g. LogAttributes) collides with a different attribute
  // column that happens to share the same map key (e.g. ResourceAttributes).
  const sameColumn = resolved.column?.hint && f.hint ? f.hint === resolved.column.hint : f.key === resolved.columnName;
  if (resolved.hasMapKey) {
    return (f.type.startsWith('Map') || f.type.startsWith('JSON')) && f.mapKey === resolved.mapKey && sameColumn;
  }
  // Log-view toggles store the 'string' sentinel type, but the filter editors store the
  // real column type ('String', 'LowCardinality(String)', ...). Accept any string-like
  // type so editor-created filters toggle off instead of gaining a contradictory duplicate.
  return isStringType(f.type) && sameColumn;
}

export class Datasource
  extends DataSourceWithBackend<CHQuery, CHConfig>
  implements
    DataSourceWithSupplementaryQueriesSupport<CHQuery>,
    DataSourceWithLogsContextSupport<CHQuery>,
    DataSourceWithLogsLabelTypesSupport,
    DataSourceWithQueryModificationSupport<CHQuery>,
    DataSourceWithToggleableQueryFiltersSupport<CHQuery>
{
  settings: DataSourceInstanceSettings<CHConfig>;
  adHocFilter: AdHocFilter;
  skipAdHocFilter = false; // don't apply adhoc filters to the query
  adHocFiltersStatus = AdHocFilterStatus.none; // ad hoc filters only work with CH 22.7+
  adHocCHVerReq = { major: 22, minor: 7 };

  // Keyed by the bare table name (the `table` column of `system.columns`,
  // which has no database qualifier). Populated each time getTagKeys() reads
  // from system.columns; consumed by fetchTagValuesFromSchema() — via
  // asMapAccess() — to detect Map-column access patterns (e.g.
  // `LogAttributes.http.method`) and rewrite the SELECT accordingly.
  // `asMapAccess()` strips any `db.` prefix from the lookup source so callers
  // can pass either form.
  private mapColumnsByTable: Map<string, Set<string>> = new Map();
  // JSON-typed columns; same keying/lifecycle as `mapColumnsByTable`. Not
  // republished to AdHocFilter — JSON keys carry their type in the minted
  // backtick form, so escapeKey renders them statelessly.
  private jsonColumnsByTable: Map<string, Set<string>> = new Map();
  // Identifiers in the partition and sorting keys of each table, for bounding value suggestions
  // (see fetchTimeKeyColumn).
  private tableKeyNames = new Map<string, Promise<string[]>>();
  // Bare table names whose Map/JSON column kinds are already resolved — avoids
  // redundant system.columns lookups.
  private attributeSchemaFetched: Set<string> = new Set();
  // Column fetches in flight for ad-hoc filters, keyed by table, so the panels
  // of a dashboard that read the same table share one DESC TABLE.
  private readonly adHocColumnFetches = new Map<string, Promise<void>>();
  private static readonly TRACE_TIMESTAMP_TABLE_CACHE_TTL_MS = 30 * 1000;
  // Caches the in-flight or resolved existence check for the `<table>_trace_id_ts`
  // companion, keyed by the qualified companion table name (`${database}.${table}${suffix}`)
  // so checks against different suffixes never share a result. Caching the Promise dedupes
  // concurrent callers and lets cache hits resolve in a microtask. Entries expire after
  // TRACE_TIMESTAMP_TABLE_CACHE_TTL_MS so a companion table created after the datasource
  // loaded is detected without a page reload.
  private traceTimestampTableCache = new Map<
    string,
    { pending: Promise<boolean>; resolved?: boolean; expiresAt: number }
  >();

  constructor(instanceSettings: DataSourceInstanceSettings<CHConfig>) {
    super(instanceSettings);
    this.settings = instanceSettings;
    this.adHocFilter = new AdHocFilter();
    this.variables = new CHVariableSupport(this);
    this.annotations = createAnnotationSupport(this);
  }

  private readonly declinedLogsVolumeSql = new Set<string>();

  static logVolumePrefix = 'log-volume-';
  static logsSamplePrefix = 'logs-sample-';

  getSupplementaryRequest(
    type: SupplementaryQueryType,
    request: DataQueryRequest<CHQuery>
  ): DataQueryRequest<CHQuery> | undefined {
    if (!this.getSupportedSupplementaryQueryTypes(request).includes(type)) {
      return undefined;
    }

    if (type === SupplementaryQueryType.LogsVolume) {
      const logsVolumeRequest = cloneDeep(request);

      const intervalInfo = getIntervalInfo(logsVolumeRequest.scopedVars);
      logsVolumeRequest.interval = intervalInfo.interval;
      logsVolumeRequest.scopedVars.__interval = { value: intervalInfo.interval, text: intervalInfo.interval };
      logsVolumeRequest.hideFromInspector = true;
      if (intervalInfo.intervalMs !== undefined) {
        logsVolumeRequest.intervalMs = intervalInfo.intervalMs;
        logsVolumeRequest.scopedVars.__interval_ms = {
          value: intervalInfo.intervalMs,
          text: intervalInfo.intervalMs,
        };
      }

      const targets: CHQuery[] = [];
      const visibleTargets = logsVolumeRequest.targets.filter((t) => !t.hide);
      logsVolumeRequest.targets.forEach((target) => {
        // Both volume builders take their bucket from scopedVars.__interval_ms, so the target's
        // own min interval has to be folded in here; the request-level value above is shared by
        // every target and knows nothing about per-query floors.
        const targetRequest = {
          ...logsVolumeRequest,
          scopedVars: applyMinIntervalToScopedVars(logsVolumeRequest.scopedVars, target.minInterval),
        };
        const supplementaryQuery = this.wantsLogsVolume(target, visibleTargets)
          ? this.getSupplementaryLogsVolumeQuery(targetRequest, target)
          : undefined;
        if (supplementaryQuery !== undefined) {
          targets.push({ ...supplementaryQuery, refId: `${Datasource.logVolumePrefix}${target.refId}` });
        }
      });

      if (!targets.length) {
        return undefined;
      }

      return { ...logsVolumeRequest, targets };
    }

    if (type === SupplementaryQueryType.LogsSample) {
      const logsSampleRequest = cloneDeep(request);
      logsSampleRequest.hideFromInspector = true;

      const targets: CHQuery[] = [];
      logsSampleRequest.targets.forEach((target) => {
        const supplementaryQuery = this.getSupplementaryLogsSampleQuery(target);
        if (supplementaryQuery !== undefined) {
          targets.push({ ...supplementaryQuery, refId: `${Datasource.logsSamplePrefix}${target.refId}` });
        }
      });

      if (!targets.length) {
        return undefined;
      }

      return { ...logsSampleRequest, targets };
    }

    return undefined;
  }

  /** Grafana only offers its row-based fallback when a type is absent here, so decline early. */
  getSupportedSupplementaryQueryTypes(dsRequest?: DataQueryRequest<CHQuery>): SupplementaryQueryType[] {
    if (!dsRequest) {
      return [SupplementaryQueryType.LogsVolume, SupplementaryQueryType.LogsSample];
    }

    const types: SupplementaryQueryType[] = [];
    // Hidden targets are not rendered, so they must not influence the decision or be counted.
    const visibleTargets = dsRequest.targets.filter((t) => !t.hide);

    const probed = visibleTargets.map((target) => {
      try {
        return { target, built: this.getSupplementaryLogsVolumeQuery(dsRequest, target) };
      } catch (error) {
        console.warn('[clickhouse] logs volume feasibility check failed, falling back', error);
        return { target, built: undefined };
      }
    });

    const wantsVolume = probed.filter(({ target }) => this.wantsLogsVolume(target, visibleTargets));
    if (wantsVolume.length > 0 && wantsVolume.every(({ built }) => built !== undefined)) {
      types.push(SupplementaryQueryType.LogsVolume);
    }

    // Explore renders the sample only when the pane has no logs result (Explore.tsx), so the
    // precondition is "can produce a sample", not "is a logs query".
    const canSample = visibleTargets.some((target) => {
      try {
        return this.getSupplementaryLogsSampleQuery(target) !== undefined;
      } catch (error) {
        console.warn('[clickhouse] logs sample feasibility check failed, falling back', error);
        return false;
      }
    });
    if (canSample) {
      types.push(SupplementaryQueryType.LogsSample);
    }

    return types;
  }

  /**
   * The SQL editor defaults queryType to Table, so an undeclared SQL target counts too, but only
   * alone in the pane: Grafana sums every emitted volume frame into one chart.
   */
  private wantsLogsVolume(query: CHQuery, visibleTargets: CHQuery[]): boolean {
    if (this.isDeclaredLogsQuery(query)) {
      return true;
    }

    return query.editorType === EditorType.SQL && query.queryType === undefined && visibleTargets.length === 1;
  }

  private isDeclaredLogsQuery(query: CHQuery): boolean {
    if (query.editorType === EditorType.Builder) {
      return query.builderOptions?.queryType === QueryType.Logs;
    }

    return (query.queryType ?? mapGrafanaFormatToQueryType(query.format)) === QueryType.Logs;
  }

  /**
   * Builds a message search filter from meta.logMessageLike so the supplementary logs volume and
   * sample queries apply the same message search as the main logs query.
   *
   * The filter uses an explicit key with the LogMessage column's real name, not a ColumnHint and
   * not the "body" alias. A hinted filter only resolves when its column is selected (see the
   * hint-to-key resolution in the callers), and the volume query does not project the LogMessage
   * column, so an explicit real-name key is what resolves in both supplementary queries.
   */
  private getLogMessageSearchFilter(builderOptions: QueryBuilderOptions): StringFilter | undefined {
    const logMessageLike = builderOptions.meta?.logMessageLike;
    if (!logMessageLike) {
      return undefined;
    }

    const logMessageColumn = getColumnByHint(builderOptions, ColumnHint.LogMessage);
    if (!logMessageColumn) {
      return undefined;
    }

    return {
      condition: 'AND',
      key: logMessageColumn.name,
      type: 'string',
      filterType: 'custom',
      operator: FilterOperator.Like,
      value: logMessageLike,
    };
  }

  getSupplementaryLogsVolumeQuery(logsVolumeRequest: DataQueryRequest<CHQuery>, query: CHQuery): CHQuery | undefined {
    if (query.hide) {
      return undefined;
    }

    if (query.editorType === EditorType.SQL) {
      return this.getSqlSupplementaryLogsVolumeQuery(logsVolumeRequest, query);
    }

    if (
      query.builderOptions?.queryType !== QueryType.Logs ||
      query.builderOptions?.mode !== BuilderMode.List ||
      !query.builderOptions?.database ||
      !query.builderOptions?.table
    ) {
      return undefined;
    }
    query = { ...query, builderOptions: withEscapedTraceIdFilter(query.builderOptions) };

    const timeColumn =
      getColumnByHint(query.builderOptions, ColumnHint.FilterTime) ||
      getColumnByHint(query.builderOptions, ColumnHint.Time);
    if (timeColumn === undefined) {
      return undefined;
    }

    const columns: SelectedColumn[] = [];
    const aggregates: AggregateColumn[] = [];
    columns.push({
      name: getTimeFieldRoundingClause(logsVolumeRequest.scopedVars, timeColumn.name),
      alias: TIME_FIELD_ALIAS,
      hint: timeColumn.hint!,
    });

    const logLevelColumn = getColumnByHint(query.builderOptions, ColumnHint.LogLevel);
    if (logLevelColumn) {
      // sum(ifNull(toString("log_level"), '') IN ('dbug','debug',...)) AS debug
      for (const { alias, expression } of buildLogLevelAggregateExpressions(escapeIdentifier(logLevelColumn.name))) {
        aggregates.push({
          aggregateType: AggregateType.Sum,
          column: expression,
          alias,
        });
      }
    } else {
      // Count all logs if level column isn't selected
      aggregates.push({
        aggregateType: AggregateType.Count,
        column: '*',
        alias: DEFAULT_LOGS_ALIAS,
      });
    }

    const { database, table } = query.builderOptions;
    const filters = (query.builderOptions.filters?.slice() || []).map((f) => {
      // Table-qualified so the `time` bucket alias cannot shadow the raw time column.
      if (f.hint === ColumnHint.Time || f.hint === ColumnHint.FilterTime) {
        const rawTimeColumn = getColumnByHint(query.builderOptions, f.hint) ?? timeColumn;
        const key = `${getTableIdentifier(database, table)}.${escapeIdentifier(rawTimeColumn.name)}`;
        return { ...f, hint: undefined, key, type: rawTimeColumn.type || f.type } as Filter;
      }

      // In order for a hinted filter to work, the hinted column must be SELECTed OR provide "key"
      // For this histogram query the "level" column isn't selected, so we must find the original column name
      // Clone so resolving the key does not write it back into the user's query filters.
      const next = { ...f };
      if (next.hint && !next.key) {
        const originalColumn = getColumnByHint(query.builderOptions, next.hint);
        next.key = originalColumn?.alias || originalColumn?.name || '';
      }

      return next;
    });

    const messageFilter = this.getLogMessageSearchFilter(query.builderOptions);
    if (messageFilter) {
      filters.push(messageFilter);
    }

    const logVolumeSqlBuilderOptions: QueryBuilderOptions = {
      database: query.builderOptions.database,
      table: query.builderOptions.table,
      queryType: QueryType.TimeSeries,
      filters,
      columns,
      aggregates,
      orderBy: [{ name: '', hint: timeColumn.hint!, dir: OrderByDirection.ASC }],
    };

    const logVolumeSupplementaryQuery = generateSql(logVolumeSqlBuilderOptions);
    return {
      pluginVersion,
      editorType: EditorType.Builder,
      builderOptions: logVolumeSqlBuilderOptions,
      rawSql: logVolumeSupplementaryQuery,
      refId: '',
    };
  }

  private getSqlSupplementaryLogsVolumeQuery(
    logsVolumeRequest: DataQueryRequest<CHQuery>,
    query: CHQuery
  ): CHQuery | undefined {
    const plan = planSqlLogsVolume(query.rawSql, logsVolumeRequest.scopedVars, this.getDefaultLogsColumns(), {
      database: this.getDefaultLogsDatabase(),
      table: this.getDefaultLogsTable(),
    });
    if (!plan.ok) {
      if (!this.declinedLogsVolumeSql.has(query.rawSql)) {
        if (this.declinedLogsVolumeSql.size > 100) {
          this.declinedLogsVolumeSql.clear();
        }
        this.declinedLogsVolumeSql.add(query.rawSql);
        console.warn('Aggregated logs volume will be skipped for this query:', plan.reason);
      }
      return undefined;
    }

    return {
      pluginVersion,
      editorType: EditorType.SQL,
      // Time series, so the backend shapes buckets as it does for the builder volume query.
      queryType: QueryType.TimeSeries,
      format: 0,
      rawSql: plan.sql,
      refId: '',
    };
  }

  getSupplementaryLogsSampleQuery(query: CHQuery): CHQuery | undefined {
    if (query.hide) {
      return undefined;
    }

    if (
      query.editorType !== EditorType.Builder ||
      !query.builderOptions?.database ||
      query.builderOptions?.table !== this.getDefaultLogsTable()
    ) {
      return undefined;
    }

    const timeColumn =
      getColumnByHint(query.builderOptions, ColumnHint.FilterTime) ||
      getColumnByHint(query.builderOptions, ColumnHint.Time);

    if (!timeColumn) {
      return undefined;
    }

    const timeHint = timeColumn.hint ?? ColumnHint.Time;

    const filters = (query.builderOptions.filters?.slice() || []).map((f) => {
      // Clone so resolving the key does not write back into the user's query.
      const next = { ...f };
      if (next.hint && !next.key) {
        const originalColumn = getColumnByHint(query.builderOptions, next.hint);
        next.key = originalColumn?.alias || originalColumn?.name || '';
      }
      return next;
    });

    const messageFilter = this.getLogMessageSearchFilter(query.builderOptions);
    if (messageFilter) {
      filters.push(messageFilter);
    }

    const defaultColumns = Array.from(this.getDefaultLogsColumns(), ([hint, name]) => ({ hint, name }));

    const columns = defaultColumns.length
      ? defaultColumns
      : (query.builderOptions.columns ?? [{ name: timeColumn.name, hint: timeHint }]);

    const logsSampleBuilderOptions: QueryBuilderOptions = {
      database: query.builderOptions.database,
      table: query.builderOptions.table,
      queryType: QueryType.Logs,
      mode: BuilderMode.List,
      filters,
      columns,
      orderBy: [{ name: '', hint: timeHint, dir: OrderByDirection.DESC }],
      limit: 100,
    };

    return {
      pluginVersion,
      editorType: EditorType.Builder,
      builderOptions: logsSampleBuilderOptions,
      rawSql: generateSql(logsSampleBuilderOptions),
      refId: '',
      format: 2, // Logs format
    };
  }

  getSupplementaryQuery(_options: SupplementaryQueryOptions, _originalQuery: CHQuery): CHQuery | undefined {
    return undefined;
  }

  async metricFindQuery(query: CHQuery | string, options: any) {
    if (this.adHocFiltersStatus === AdHocFilterStatus.none) {
      this.adHocFiltersStatus = await this.canUseAdhocFilters();
    }
    const chQuery = isString(query) ? { rawSql: query, editorType: EditorType.SQL } : query;

    if (!(chQuery.editorType === EditorType.SQL || chQuery.editorType === EditorType.Builder || !chQuery.editorType)) {
      return [];
    }

    if (!chQuery.rawSql) {
      return [];
    }
    const frame = await this.runQuery(chQuery, options);
    if (frame.fields?.length === 0) {
      return [];
    }
    if (frame?.fields?.length === 1) {
      return frame?.fields[0]?.values.map((text) => ({ text, value: text }));
    }
    // convention - assume the first field is an id field
    const ids = frame?.fields[0]?.values;
    return frame?.fields[1]?.values.map((text, i) => ({ text, value: ids[i] }));
  }

  applyTemplateVariables(query: CHQuery, scoped: ScopedVars, filters: AdHocVariableFilter[] = []): CHQuery {
    query = withEscapedTraceId(this.retargetSpanLinkTrace(query));

    let rawQuery = query.rawSql || '';
    const templateSrv = getTemplateSrv();
    const templateSrvVariables = templateSrv.getVariables() || [];

    // resolve template variables
    rawQuery = this.applyConditionalAll(rawQuery, templateSrvVariables);
    rawQuery = this.replace(rawQuery, applyMinIntervalToScopedVars(scoped, query.minInterval)) || '';

    if (!this.skipAdHocFilter) {
      if (this.adHocFiltersStatus === AdHocFilterStatus.disabled && filters.length > 0) {
        throw new Error(
          `Unable to apply ad hoc filters. Upgrade ClickHouse to >=${this.adHocCHVerReq.major}.${this.adHocCHVerReq.minor} or remove ad hoc filters for the dashboard.`
        );
      }

      const useJSON = Boolean(templateSrvVariables.find((v) => v.name === 'clickhouse_adhoc_use_json'));
      const tableQualifiedKeys = this.adHocKeysAreTableQualified();

      // Check if query contains $__adHocFilters macro
      const hasMacro = /\$__adHocFilters\s*\(\s*['"](.+?)['"]\s*\)/.test(rawQuery);

      // Apply $__adHocFilters macro before automatic filter application
      rawQuery = this.applyAdHocFiltersMacro(rawQuery, filters, useJSON, tableQualifiedKeys);

      // Only apply automatic filters if the macro was not used
      if (!hasMacro) {
        rawQuery = this.adHocFilter.apply(rawQuery, filters, useJSON, tableQualifiedKeys);
      }
    }
    this.skipAdHocFilter = false;

    return {
      ...query,
      rawSql: rawQuery,
    };
  }

  /**
   * When a user follows a span link ("View Linked Span") in the trace view, Grafana core
   * builds the navigation target by spreading the current trace query and overriding only the
   * top-level `query` field with the linked trace id (the convention Tempo uses). The ClickHouse
   * trace-id query executes off builderOptions.meta.traceId, which is baked into rawSql and still
   * points at the originating trace, so the same trace would re-open. Detect that case and
   * regenerate rawSql for the linked trace id so the link opens the linked span's trace.
   * See https://github.com/grafana/clickhouse-datasource/issues/1889.
   */
  retargetSpanLinkTrace(query: CHQuery): CHQuery {
    if (query.editorType !== EditorType.Builder) {
      return query;
    }

    // Hand-provisioned models can carry editorType 'builder' without builderOptions,
    // and the query editor now calls this on every render, so guard the access.
    const meta = query.builderOptions?.meta;
    if (!meta?.isTraceIdMode) {
      return query;
    }

    // `query` is not part of CHQuery; Grafana core sets it on the navigation target when a span
    // link is followed. Detect it with the `in` operator so the field can be read without a cast.
    if (!('query' in query)) {
      return query;
    }

    const linkedTraceId = query.query;
    if (typeof linkedTraceId !== 'string' || !/^[0-9a-fA-F]+$/.test(linkedTraceId) || linkedTraceId === meta.traceId) {
      return query;
    }

    const builderOptions: QueryBuilderOptions = {
      ...query.builderOptions,
      meta: { ...meta, traceId: linkedTraceId },
    };

    return {
      ...query,
      builderOptions,
      rawSql: generateSql(builderOptions),
    };
  }

  applyConditionalAll(rawQuery: string, templateVars: TypedVariableModel[]): string {
    if (!rawQuery) {
      return rawQuery;
    }
    const macro = '$__conditionalAll(';
    let macroIndex = rawQuery.lastIndexOf(macro);

    while (macroIndex !== -1) {
      const params = this.getMacroArgs(rawQuery, macroIndex + macro.length - 1);
      if (params.length !== 2) {
        return rawQuery;
      }
      const templateVarParam = params[1].trim();
      const varRegex = new RegExp(/(?<=\$\{)[\w\d]+(?=\})|(?<=\$)[\w\d]+/);
      const templateVar = varRegex.exec(templateVarParam);
      let phrase = params[0];
      if (templateVar) {
        const key = templateVars.find((x) => x.name === templateVar[0]) as any;
        let value = key?.current.value.toString();
        if (value === '' || value === '$__all') {
          phrase = '1=1';
        }
      }
      rawQuery = rawQuery.replace(`${macro}${params[0]},${params[1]})`, () => phrase);
      macroIndex = rawQuery.lastIndexOf(macro);
    }
    return rawQuery;
  }

  applyAdHocFiltersMacro(
    rawQuery: string,
    filters: AdHocVariableFilter[],
    useJSON = false,
    tableQualifiedKeys = true
  ): string {
    if (!rawQuery) {
      return rawQuery;
    }

    // Match $__adHocFilters('table_name') or $__adHocFilters("table_name") or multiple tables
    const regex = /\$__adHocFilters\s*\(([^)]+)\)/g;

    return rawQuery.replace(regex, (match, args) => {
      // Extract all table names from comma-separated quoted strings
      const tableNameRegex = /['"]([^'"]+)['"]/g;
      const tableNames: string[] = [];
      let tableMatch;

      while ((tableMatch = tableNameRegex.exec(args)) !== null) {
        tableNames.push(tableMatch[1]);
      }

      if (tableNames.length === 0) {
        return match; // Return original if no valid table names found
      }

      const filterStr = this.adHocFilter.buildFilterString(filters, useJSON, undefined, tableQualifiedKeys);
      if (filterStr === '') {
        return 'additional_table_filters={}';
      }

      // Build filter entries for all tables
      const tableFilters = tableNames.map((tableName) => `'${tableName}': '${filterStr}'`).join(', ');
      return `additional_table_filters={${tableFilters}}`;
    });
  }

  getSupportedQueryModifications() {
    return ['ADD_FILTER', 'ADD_FILTER_OUT', 'ADD_STRING_FILTER', 'ADD_STRING_FILTER_OUT'];
  }

  // Support filtering by field value in Explore
  modifyQuery(query: CHQuery, action: QueryFixAction): CHQuery {
    if (query.editorType !== EditorType.Builder || !action.options || !action.options.value) {
      return query;
    }

    let columnName = (() => {
      const isStringFilterAction = action.type === 'ADD_STRING_FILTER' || action.type === 'ADD_STRING_FILTER_OUT';

      if (isStringFilterAction) {
        // has no key; resolve the column name from the log message hint.
        const logMessageColumn = getColumnByHint(query.builderOptions, ColumnHint.LogMessage);
        return logMessageColumn?.alias || logMessageColumn?.name || action.options.key || '';
      }

      return action.options.key || '';
    })();

    if (!columnName) {
      return query;
    }

    const actionValue = action.options.value;
    const knownColumns = this.getCachedColumns(query.builderOptions.database, query.builderOptions.table);
    const resolved = resolveFilterColumn(query.builderOptions, columnName, knownColumns);

    let nextFilters: Filter[] = query.builderOptions.filters?.slice() || [];
    if (action.type === 'ADD_FILTER') {
      // we need to remove *any other EQ or NE* for the same field,
      // because we don't want to end up with two filters like `level=info` AND `level=error`
      nextFilters = nextFilters.filter(
        (f) =>
          !(
            filterMatchesColumn(f, resolved) &&
            (f.operator === FilterOperator.IsAnything ||
              f.operator === FilterOperator.Equals ||
              f.operator === FilterOperator.NotEquals)
          )
      );

      nextFilters.push(buildFilter(resolved, FilterOperator.Equals, actionValue));
    } else if (action.type === 'ADD_FILTER_OUT') {
      // with this we might want to add multiple values as NE filters
      // for example, `level != info` AND `level != debug`
      // thus, here we remove only exactly matching NE filters or an existing EQ filter for this field
      nextFilters = nextFilters.filter(
        (f) =>
          !(
            (filterMatchesColumn(f, resolved) &&
              'value' in f &&
              f.value === actionValue &&
              (f.operator === FilterOperator.IsAnything || f.operator === FilterOperator.NotEquals)) ||
            (filterMatchesColumn(f, resolved) &&
              (f.operator === FilterOperator.IsAnything || f.operator === FilterOperator.Equals))
          )
      );

      nextFilters.push(buildFilter(resolved, FilterOperator.NotEquals, actionValue));
    } else if (action.type === 'ADD_STRING_FILTER') {
      nextFilters.push({
        condition: 'AND',
        key: resolved.columnName,
        filterType: 'custom',
        type: 'string',
        operator: FilterOperator.ILike,
        value: actionValue,
      });
    } else if (action.type === 'ADD_STRING_FILTER_OUT') {
      nextFilters.push({
        condition: 'AND',
        key: resolved.columnName,
        filterType: 'custom',
        type: 'string',
        operator: FilterOperator.NotILike,
        value: actionValue,
      });
    }

    // the query is updated to trigger the URL update and propagation to the panels
    const nextOptions = { ...query.builderOptions, filters: nextFilters };
    return {
      ...query,
      rawSql: generateSql(nextOptions),
      builderOptions: nextOptions,
    };
  }

  queryHasFilter(query: CHQuery, filter: QueryFilterOptions): boolean {
    if (query.editorType !== EditorType.Builder) {
      return false;
    }

    const key = filter.key;
    const value = filter.value;
    // Guard on key only: an empty-string value is still a valid, filterable value.
    if (!key) {
      return false;
    }

    const resolved = resolveFilterColumn(query.builderOptions, key);
    const filters = query.builderOptions.filters || [];

    return filters.some(
      (f) =>
        filterMatchesColumn(f, resolved) &&
        f.operator === FilterOperator.Equals &&
        'value' in f &&
        String(f.value) === value
    );
  }

  toggleQueryFilter(query: CHQuery, filter: ToggleFilterAction): CHQuery {
    if (query.editorType !== EditorType.Builder) {
      return query;
    }

    const key = filter.options.key;
    const value = filter.options.value;
    // Guard on key only: an empty-string value is still a valid, filterable value.
    if (!key) {
      return query;
    }

    const knownColumns = this.getCachedColumns(query.builderOptions.database, query.builderOptions.table);
    const resolved = resolveFilterColumn(query.builderOptions, key, knownColumns);
    const targetOperator = filter.type === 'FILTER_FOR' ? FilterOperator.Equals : FilterOperator.NotEquals;
    const oppositeOperator = filter.type === 'FILTER_FOR' ? FilterOperator.NotEquals : FilterOperator.Equals;

    let nextFilters: Filter[] = query.builderOptions.filters?.slice() || [];

    // Check if the exact filter already exists (toggle off)
    const exactMatchIndex = nextFilters.findIndex(
      (f) =>
        filterMatchesColumn(f, resolved) && f.operator === targetOperator && 'value' in f && String(f.value) === value
    );

    if (exactMatchIndex !== -1) {
      // Toggle off: remove the existing filter
      nextFilters.splice(exactMatchIndex, 1);
    } else {
      if (filter.type === 'FILTER_FOR') {
        // Equals targets a single value, so remove any existing IsAnything/Equals/NotEquals
        // on this column (mirrors modifyQuery's ADD_FILTER). Otherwise filtering for a new
        // value while one is already set produces contradictory filters like
        // `level = 'info' AND level = 'error'`, which match zero rows.
        nextFilters = nextFilters.filter(
          (f) =>
            !(
              filterMatchesColumn(f, resolved) &&
              (f.operator === FilterOperator.IsAnything ||
                f.operator === FilterOperator.Equals ||
                f.operator === FilterOperator.NotEquals)
            )
        );
      } else {
        // NotEquals filters can accumulate (`!= a AND != b`), so only remove the opposite
        // Equals filter at the same value.
        nextFilters = nextFilters.filter(
          (f) =>
            !(
              filterMatchesColumn(f, resolved) &&
              f.operator === oppositeOperator &&
              'value' in f &&
              String(f.value) === value
            )
        );
      }

      // Add the new filter
      nextFilters.push(buildFilter(resolved, targetOperator, value));
    }

    const nextOptions = { ...query.builderOptions, filters: nextFilters };
    return {
      ...query,
      rawSql: generateSql(nextOptions),
      builderOptions: nextOptions,
    };
  }

  private getMacroArgs(query: string, argsIndex: number): string[] {
    const args = [] as string[];
    const re = /\(|\)|,/g;
    let bracketCount = 0;
    let lastArgEndIndex = 1;
    let regExpArray: RegExpExecArray | null;
    const argsSubstr = query.substring(argsIndex, query.length);
    while ((regExpArray = re.exec(argsSubstr)) !== null) {
      const foundNode = regExpArray[0];
      if (foundNode === '(') {
        bracketCount++;
      } else if (foundNode === ')') {
        bracketCount--;
      }
      if (foundNode === ',' && bracketCount === 1) {
        args.push(argsSubstr.substring(lastArgEndIndex, re.lastIndex - 1));
        lastArgEndIndex = re.lastIndex;
      }
      if (bracketCount === 0) {
        args.push(argsSubstr.substring(lastArgEndIndex, re.lastIndex - 1));
        return args;
      }
    }
    return [];
  }

  private replace(value?: string, scopedVars?: ScopedVars) {
    if (value !== undefined) {
      return interpolateVariables(getTemplateSrv(), value, scopedVars);
    }
    return value;
  }

  getDefaultDatabase(): string {
    return this.settings.jsonData.defaultDatabase || 'default';
  }

  getDefaultTable(): string | undefined {
    return this.settings.jsonData.defaultTable;
  }

  getSignalType(): SignalType | undefined {
    return this.settings.jsonData.signalType;
  }

  getConfigMode(): ConfigMode {
    if (this.settings.jsonData.configMode) {
      return this.settings.jsonData.configMode;
    }

    return this.getSignalType() ? 'single-table' : 'classic';
  }

  isSingleTableMode(): boolean {
    return this.getConfigMode() === 'single-table' && Boolean(this.getSignalType());
  }

  getDefaultLogsDatabase(): string | undefined {
    return this.settings.jsonData.logs?.defaultDatabase;
  }

  getDefaultLogsTable(): string | undefined {
    return this.settings.jsonData.logs?.defaultTable;
  }

  getDefaultLogsColumns(): Map<ColumnHint, string> {
    const result = new Map<ColumnHint, string>();
    const logsConfig = this.settings.jsonData.logs;
    if (!logsConfig) {
      return result;
    }

    const otelEnabled = logsConfig.otelEnabled;
    const otelVersion = logsConfig.otelVersion;

    const otelConfig = otel.getVersion(otelVersion);
    if (otelEnabled && otelConfig) {
      return otelConfig.logColumnMap;
    }

    logsConfig.filterTimeColumn && result.set(ColumnHint.FilterTime, logsConfig.filterTimeColumn);
    logsConfig.timeColumn && result.set(ColumnHint.Time, logsConfig.timeColumn);
    logsConfig.levelColumn && result.set(ColumnHint.LogLevel, logsConfig.levelColumn);
    logsConfig.messageColumn && result.set(ColumnHint.LogMessage, logsConfig.messageColumn);

    return result;
  }

  shouldSelectLogContextColumns(): boolean {
    return this.settings.jsonData.logs?.selectContextColumns || false;
  }

  // Explicit list of extra columns to surface as fields.
  getAdditionalLogColumns(): string[] {
    return this.settings.jsonData.logs?.additionalColumns?.length ? this.settings.jsonData.logs.additionalColumns : [];
  }

  getLogAttributeColumns(): string[] {
    return this.settings.jsonData.logs?.attributeColumns?.length ? this.settings.jsonData.logs.attributeColumns : [];
  }

  getLogContextColumnNames(): string[] {
    return this.settings.jsonData.logs?.contextColumns?.length ? this.settings.jsonData.logs?.contextColumns : [];
  }

  /**
   * Get configured OTEL version for logs. Returns undefined when versioning is disabled/unset.
   */
  getLogsOtelVersion(): string | undefined {
    const logConfig = this.settings.jsonData.logs;
    return logConfig?.otelEnabled ? logConfig.otelVersion || undefined : undefined;
  }

  /**
   * Resolves the `$clickhouse_link_traces_table` / `$clickhouse_link_logs_table` dashboard
   * variable to the table that trace and log data links query. The value is `db.table`, or a
   * bare database that keeps the configured default table of the signal. Returns undefined when the
   * variable is not defined or names no table.
   */
  resolveLinkTable(signal: 'traces' | 'logs', scopedVars?: ScopedVars): LinkTable | undefined {
    const variable = signal === 'traces' ? '$clickhouse_link_traces_table' : '$clickhouse_link_logs_table';
    const templateSrv = getTemplateSrv();
    // A table name cannot be a list, so a multi-value or All selection keeps its first value.
    const firstValue = (value: unknown) => String((Array.isArray(value) ? value[0] : value) ?? '');
    const raw = templateSrv.replace(variable, scopedVars, firstValue);
    if (!raw || raw === variable) {
      return undefined;
    }
    // Grafana does not expand variables nested in the value of a variable (a Constant set to
    // `${database}.otel_traces`), so expand the result once more. A nested variable the
    // dashboard does not define stays literal, and that names no table.
    const value = templateSrv.replace(raw, scopedVars, firstValue).trim();
    if (!value || value.includes('$')) {
      return undefined;
    }

    const dot = value.indexOf('.');
    if (dot !== -1) {
      const database = value.slice(0, dot);
      const table = value.slice(dot + 1);
      return database && table ? { database, table } : undefined;
    }

    // Only the own default table of the signal: the generic default table is not a trace or logs table.
    const table = signal === 'traces' ? this.getDefaultTraceTable() : this.getDefaultLogsTable();
    return table ? { database: value, table } : undefined;
  }

  getDefaultTraceDatabase(): string | undefined {
    return this.settings.jsonData.traces?.defaultDatabase;
  }

  getDefaultTraceTable(): string | undefined {
    return this.settings.jsonData.traces?.defaultTable;
  }

  getDefaultTraceColumns(): Map<ColumnHint, string> {
    const result = new Map<ColumnHint, string>();
    const traceConfig = this.settings.jsonData.traces;
    if (!traceConfig) {
      return result;
    }

    const otelEnabled = traceConfig.otelEnabled;
    const otelVersion = traceConfig.otelVersion;

    const otelConfig = otel.getVersion(otelVersion);
    if (otelEnabled && otelConfig) {
      return otelConfig.traceColumnMap;
    }

    traceConfig.traceIdColumn && result.set(ColumnHint.TraceId, traceConfig.traceIdColumn);
    traceConfig.spanIdColumn && result.set(ColumnHint.TraceSpanId, traceConfig.spanIdColumn);
    traceConfig.operationNameColumn && result.set(ColumnHint.TraceOperationName, traceConfig.operationNameColumn);
    traceConfig.parentSpanIdColumn && result.set(ColumnHint.TraceParentSpanId, traceConfig.parentSpanIdColumn);
    traceConfig.serviceNameColumn && result.set(ColumnHint.TraceServiceName, traceConfig.serviceNameColumn);
    traceConfig.durationColumn && result.set(ColumnHint.TraceDurationTime, traceConfig.durationColumn);
    traceConfig.startTimeColumn && result.set(ColumnHint.Time, traceConfig.startTimeColumn);
    traceConfig.tagsColumn && result.set(ColumnHint.TraceTags, traceConfig.tagsColumn);
    traceConfig.serviceTagsColumn && result.set(ColumnHint.TraceServiceTags, traceConfig.serviceTagsColumn);
    traceConfig.kindColumn && result.set(ColumnHint.TraceKind, traceConfig.kindColumn);
    traceConfig.statusCodeColumn && result.set(ColumnHint.TraceStatusCode, traceConfig.statusCodeColumn);
    traceConfig.statusMessageColumn && result.set(ColumnHint.TraceStatusMessage, traceConfig.statusMessageColumn);
    traceConfig.instrumentationLibraryNameColumn &&
      result.set(ColumnHint.TraceInstrumentationLibraryName, traceConfig.instrumentationLibraryNameColumn);
    traceConfig.instrumentationLibraryVersionColumn &&
      result.set(ColumnHint.TraceInstrumentationLibraryVersion, traceConfig.instrumentationLibraryVersionColumn);
    traceConfig.stateColumn && result.set(ColumnHint.TraceState, traceConfig.stateColumn);

    return result;
  }

  /**
   * Get configured OTEL version for traces. Returns undefined when versioning is disabled/unset.
   */
  getTraceOtelVersion(): string | undefined {
    const traceConfig = this.settings.jsonData.traces;
    return traceConfig?.otelEnabled ? traceConfig.otelVersion || undefined : undefined;
  }

  getDefaultTraceDurationUnit(): TimeUnit {
    return (this.settings.jsonData.traces?.durationUnit as TimeUnit) || TimeUnit.Nanoseconds;
  }

  getDefaultTraceFlattenNested(): boolean {
    return this.settings.jsonData.traces?.flattenNested || false;
  }

  // An empty events or links prefix leaves those columns out of the trace query: only OTel tables are known to have them.
  getDefaultTraceEventsColumnPrefix(): string {
    const traceConfig = this.settings.jsonData.traces;
    const otelConfig = traceConfig?.otelEnabled ? otel.getVersion(traceConfig.otelVersion) : undefined;
    return otelConfig?.traceEventsColumnPrefix ?? traceConfig?.traceEventsColumnPrefix ?? '';
  }

  getDefaultTraceLinksColumnPrefix(): string {
    const traceConfig = this.settings.jsonData.traces;
    const otelConfig = traceConfig?.otelEnabled ? otel.getVersion(traceConfig.otelVersion) : undefined;
    return otelConfig?.traceLinksColumnPrefix ?? traceConfig?.traceLinksColumnPrefix ?? '';
  }

  /**
   * Returns the suffix used to locate the companion trace-timestamp index table.
   * Defaults to the OTel convention (`_trace_id_ts`) when nothing is configured
   * so the two-step trace ID lookup works out of the box for OTel users and
   * can be opted into by non-OTel users that follow the same naming convention.
   */
  getTraceTimestampTableSuffix(): string {
    return this.settings.jsonData.traces?.traceTimestampTableSuffix || otel.traceTimestampTableSuffix;
  }

  /**
   * Resolves whether the `<table>_trace_id_ts` companion is usable for the
   * trace-ID lookup optimization: it must exist AND expose the Start/End/TraceId
   * columns that the generated WITH clause hardcodes. A companion that merely
   * matches the suffix but has differently named columns (e.g. a non-OTel schema
   * with trace_id/start_time/end_time) would produce an UNKNOWN_IDENTIFIER error,
   * so it is rejected here and the query falls back to the plain filter.
   *
   * The companion name is resolved from the per-query `suffix` when one is
   * given (saved queries bake it into `meta.traceTimestampTableSuffix`) so the
   * probe targets the same table the SQL generator will reference; without it
   * the datasource config suffix applies.
   *
   * Caches the Promise so concurrent and repeat callers share a single
   * round-trip; on failure, evicts so the next caller retries and meanwhile
   * returns `false` (the safe, unoptimized path).
   */
  async hasTraceTimestampTable(database: string, table: string, suffix?: string): Promise<boolean> {
    if (!database || !table) {
      return false;
    }

    const companionTable = table + (suffix || this.getTraceTimestampTableSuffix());
    const key = `${database}.${companionTable}`;
    const now = Date.now();

    let entry = this.traceTimestampTableCache.get(key);

    if (!entry || entry.expiresAt <= now) {
      const pending = (async () => {
        try {
          const tables = await this.fetchTables(database);
          if (!tables.includes(companionTable)) {
            return false;
          }
          const columns = await this.fetchColumns(database, companionTable);
          const columnNames = new Set(columns.map((c) => c.name));
          return TRACE_TIMESTAMP_TABLE_REQUIRED_COLUMNS.every((c) => columnNames.has(c));
        } catch {
          this.traceTimestampTableCache.delete(key);
          return false;
        }
      })();

      entry = { pending, expiresAt: now + Datasource.TRACE_TIMESTAMP_TABLE_CACHE_TTL_MS };
      this.traceTimestampTableCache.set(key, entry);

      // Record the settled value so peekTraceTimestampTable() can read it synchronously.
      const created = entry;
      pending.then((v) => {
        created.resolved = v;
      });
    }

    return entry.pending;
  }

  /**
   * Synchronously read the cached trace timestamp table result without awaiting.
   * Returns the resolved boolean when a non-expired cache entry has settled, or
   * undefined when there is no entry, it is still pending, or it has expired.
   * Lets the React hook seed its initial state from a warm cache and skip a
   * false→true render that would briefly clobber a known-good meta value.
   */
  peekTraceTimestampTable(database: string, table: string, suffix?: string): boolean | undefined {
    if (!database || !table) {
      return undefined;
    }
    const companionTable = table + (suffix || this.getTraceTimestampTableSuffix());
    const entry = this.traceTimestampTableCache.get(`${database}.${companionTable}`);
    if (!entry || entry.expiresAt <= Date.now()) {
      return undefined;
    }
    return entry.resolved;
  }

  /**
   * Get the TraceId column name from traces configuration
   * Used when creating logs filter to correlate with trace data
   */
  getTracesTraceIdColumn(): string | undefined {
    const traceConfig = this.settings.jsonData.traces;
    if (!traceConfig) {
      return undefined;
    }

    const otelEnabled = traceConfig.otelEnabled;
    const otelVersion = traceConfig.otelVersion;

    const otelConfig = otel.getVersion(otelVersion);
    if (otelEnabled && otelConfig) {
      return otelConfig.traceColumnMap.get(ColumnHint.TraceId);
    }

    return traceConfig.traceIdColumn;
  }

  getDefaultMetricsDatabase(): string {
    return this.settings.jsonData.metrics?.defaultDatabase || this.getDefaultDatabase();
  }

  /** The configured metric table names, with the exporter defaults for unset ones. */
  getConfiguredMetricTables(): Record<MetricType, string> {
    return getConfiguredMetricTables(this.settings.jsonData.metrics);
  }

  /**
   * Runs a metadata query of the metrics editor as a table. Unlike runQuery, a failed query rejects
   * instead of resolving with no rows, so the editor shows the error rather than an empty list, and
   * nothing empty gets cached.
   */
  private async fetchMetricsFrame(rawSql: string): Promise<DataFrame> {
    const response = await firstValueFrom(
      this.query({
        targets: [{ rawSql, format: 1, refId: 'metrics-metadata' }],
        range: this.metricsLookupRange(),
      } as DataQueryRequest<CHQuery>)
    );
    const error = response.errors?.[0];
    if (error) {
      throw new Error(error.message || 'Query failed');
    }
    return response.data[0] || { fields: [], length: 0 };
  }

  /**
   * The range of the metrics editor's metadata lookups. A page without a dashboard range, such as a
   * new alert rule, falls back to the last 6 hours, the window the discovery queries already read.
   */
  private metricsLookupRange(): TimeRange {
    const range = (getTemplateSrv() as any).timeRange as TimeRange | undefined;
    if (range?.from && range?.to) {
      return range;
    }
    const to = dateTime();
    const from = dateTime(to.valueOf() - 6 * 60 * 60 * 1000);
    return { from, to, raw: { from: from.toISOString(), to: to.toISOString() } };
  }

  /** The values of a metadata query's column, by name. */
  private async fetchMetricsColumns(rawSql: string): Promise<(name: string) => unknown[]> {
    const frame = await this.fetchMetricsFrame(rawSql);
    return (name) => frame.fields.find((f) => f.name === name)?.values ?? [];
  }

  /** Memoized metadata lookups; a failed lookup is dropped so the next call retries it. */
  private metricsCache = new Map<string, Promise<unknown>>();
  private cachedMetricsLookup<T>(key: string, load: () => Promise<T>): Promise<T> {
    let promise = this.metricsCache.get(key) as Promise<T> | undefined;
    if (!promise) {
      promise = load();
      promise.catch(() => this.metricsCache.delete(key));
      this.metricsCache.set(key, promise);
    }
    return promise;
  }

  /**
   * The metric tables that exist, by type. Looked up once per data source instance, since the
   * exporter creates its tables up front. A database without a single metric table is not cached:
   * a dashboard opened before the exporter created them would otherwise stay empty for the life of
   * the data source, reload button included.
   */
  resolveMetricTables(): Promise<MetricTables> {
    const database = this.getDefaultMetricsDatabase();
    const key = `tables:${database}`;
    return this.cachedMetricsLookup(key, async () => {
      const column = await this.fetchMetricsColumns(`SHOW TABLES FROM ${escapeIdentifier(database)}`);
      const tables = column('name').map(String);
      const resolved = resolveMetricTables(this.getConfiguredMetricTables(), tables);
      if (Object.keys(resolved).length === 0) {
        this.metricsCache.delete(key);
      }
      return resolved;
    });
  }

  /** The metrics with data in the last 6 hours of the dashboard time range, across every metric table. */
  async fetchMetricCatalog(): Promise<MetricCatalogEntry[]> {
    const rawSql = getMetricCatalogSql(this.getDefaultMetricsDatabase(), await this.resolveMetricTables());
    if (!rawSql) {
      return [];
    }
    const column = await this.fetchMetricsColumns(rawSql);
    const [types, units, descriptions, monotonic] = ['type', 'unit', 'description', 'monotonic'].map(column);
    return column('name').map((name, i) => ({
      name: String(name),
      type: types[i] as MetricType,
      unit: String(units[i] ?? ''),
      description: String(descriptions[i] ?? ''),
      isMonotonic: Boolean(Number(monotonic[i])),
    }));
  }

  /** The optional features of a metric table, such as JSON attribute columns. */
  async getMetricTableFeatures(database: string, table: string): Promise<MetricTableFeatures> {
    const columns = await this.getColumnsCached(database, table);
    // A failed DESC TABLE resolves with no columns, which reads as a table without an attribute
    // column, so it is reported instead. The empty list is not kept, so the next pick reads again.
    if (columns.length === 0) {
      this._columnCache.delete(this.columnCacheKey(database, table));
      throw new Error(
        `Could not read the columns of ${table}. Check that the table exists and that the account can read it.`
      );
    }
    return getMetricTableFeatures(columns);
  }

  /** The attribute keys a metric has, by source. Empty when key discovery is turned off. */
  async fetchMetricLabelKeys(
    database: string,
    table: string,
    metricName: string,
    jsonAttributes?: boolean
  ): Promise<MetricLabel[]> {
    if (!this.isMapKeysDiscoveryEnabled()) {
      return [];
    }
    const column = await this.fetchMetricsColumns(getMetricLabelKeysSql(database, table, metricName, jsonAttributes));
    const sources = column('source');
    return column('key').map((key, i) => ({ source: sources[i] as MetricLabelSource, key: String(key) }));
  }

  async fetchMetricLabelValues(
    database: string,
    table: string,
    metricName: string,
    label: MetricLabel,
    jsonAttributes?: boolean
  ): Promise<string[]> {
    const column = await this.fetchMetricsColumns(
      getMetricLabelValuesSql(database, table, metricName, label, jsonAttributes)
    );
    return column('value').map(String);
  }

  async fetchSummaryQuantiles(database: string, table: string, metricName: string): Promise<number[]> {
    const column = await this.fetchMetricsColumns(getSummaryQuantilesSql(database, table, metricName));
    return column('quantile').map(Number).filter(Number.isFinite);
  }

  /**
   * Export interval and shared series of a metric over the last 15 minutes. Cached, since the
   * editor reads it when a metric is picked and again to show the warning.
   */
  fetchMetricHealth(
    database: string,
    table: string,
    metricName: string,
    type: MetricType,
    features: MetricTableFeatures = {}
  ): Promise<MetricHealth> {
    const key = `health:${database}.${table}:${type}:${metricName}:${JSON.stringify(features)}`;
    return this.cachedMetricsLookup(key, async () => {
      const column = await this.fetchMetricsColumns(getMetricHealthSql(database, table, metricName, type, features));
      const exportInterval = Number(column('export_interval')[0]);
      return {
        exportInterval: Number.isFinite(exportInterval) && exportInterval > 0 ? Math.round(exportInterval) : undefined,
        sharedSeries: Number(column('shared_series')[0] ?? 0),
        series: Number(column('series')[0] ?? 0),
      };
    });
  }

  async fetchDatabases(): Promise<string[]> {
    return this.fetchData('SHOW DATABASES');
  }

  async fetchTables(db?: string): Promise<string[]> {
    const rawSql = db ? `SHOW TABLES FROM ${escapeIdentifier(db)}` : 'SHOW TABLES';
    return this.fetchData(rawSql);
  }

  /**
   * Whether the Map-key discovery probe is enabled. Defaults to true.
   * When false, `fetchUniqueMapKeys` resolves to an empty list and adhoc
   * tag-key expansion skips the fan-out.
   */
  private isMapKeysDiscoveryEnabled(): boolean {
    return this.settings.jsonData.enableMapKeysDiscovery ?? true;
  }

  /**
   * When the (db, table) matches the configured OTel logs or traces table,
   * returns a time-column name suitable for bounding the Map-key probe.
   * Returns undefined for free-form tables where the plugin can't know which
   * column is the time column — those continue to use the bare LIMIT probe.
   */
  private getMapKeyProbeTimeColumn(db: string, table: string): string | undefined {
    const logsDb = this.getDefaultLogsDatabase();
    const logsTable = this.getDefaultLogsTable();
    if (logsDb === db && logsTable === table) {
      const cols = this.getDefaultLogsColumns();
      const t = cols.get(ColumnHint.FilterTime) || cols.get(ColumnHint.Time);
      if (t) {
        return t;
      }
    }
    const tracesDb = this.getDefaultTraceDatabase();
    const tracesTable = this.getDefaultTraceTable();
    if (tracesDb === db && tracesTable === table) {
      const cols = this.getDefaultTraceColumns();
      const t = cols.get(ColumnHint.Time);
      if (t) {
        return t;
      }
    }
    return undefined;
  }

  /**
   * Used to populate suggestions in the filter editor for Map columns.
   *
   * Samples rows to get a unique set of keys for the map. May not include ALL
   * keys for a given dataset.
   *
   * When the target matches the configured OTel logs/traces table, the probe
   * is bounded to the last 6 hours via the known time column — on a
   * partitioned-by-day MergeTree this prunes to a handful of parts and avoids
   * full-column scans (see #1843). For free-form tables the time column is
   * unknown, so the probe instead reads the map column from a bounded row
   * sample: a bare `LIMIT 1000` does NOT bound `DISTINCT arrayJoin(...)` when
   * the map has fewer than 1000 distinct keys (the common case for labels),
   * because DISTINCT must read every row before the limit applies — a
   * full-column scan on very large tables.
   */
  async fetchUniqueMapKeys(mapColumn: string, db: string, table: string): Promise<string[]> {
    if (!this.isMapKeysDiscoveryEnabled()) {
      return [];
    }
    const escapedColumn = escapeIdentifier(mapColumn);
    const tableIdentifier = `${escapeIdentifier(db)}.${escapeIdentifier(table)}`;
    const timeColumn = this.getMapKeyProbeTimeColumn(db, table);
    const source = timeColumn
      ? `${tableIdentifier} WHERE ${escapeIdentifier(timeColumn)} >= now() - ${ADHOC_PROBE_TIME_WINDOW}`
      : `(SELECT ${escapedColumn} FROM ${tableIdentifier} LIMIT ${MAP_KEY_PROBE_ROW_SAMPLE})`;
    // mapKeys() rather than the `.keys` sub-column: ClickHouse's old analyzer
    // (the default before 24.3) cannot resolve sub-columns on subquery results
    // and fails with UNKNOWN_IDENTIFIER, silently breaking key discovery.
    const rawSql = `SELECT DISTINCT arrayJoin(mapKeys(${escapedColumn})) as keys FROM ${source} LIMIT 1000`;
    return this.fetchData(rawSql);
  }

  async fetchUniqueJSONPaths(jsonColumn: string, db: string, table: string, keysColumn?: string): Promise<string[]> {
    const rawSql = keysColumn
      ? `SELECT DISTINCT arrayJoin(${escapeIdentifier(keysColumn)}) as path FROM ${escapeIdentifier(db)}.${escapeIdentifier(table)} LIMIT 1000`
      : `SELECT DISTINCT arrayJoin(JSONAllPaths(${escapeIdentifier(jsonColumn)})) as path FROM ${escapeIdentifier(db)}.${escapeIdentifier(table)} LIMIT 1000`;
    return this.fetchData(rawSql);
  }

  /**
   * JSON-path discovery for adhoc tag-key expansion. Twin of `fetchUniqueMapKeys`:
   * same discovery toggle and bounding (time-window on the known OTel table, else
   * a row sample) since `JSONAllPaths` over a full column is a scan. Reads a
   * companion `<col>Keys` array column directly when present.
   */
  async fetchUniqueJSONPathsForAdhoc(
    jsonColumn: string,
    db: string,
    table: string,
    keysColumn?: string
  ): Promise<string[]> {
    if (!this.isMapKeysDiscoveryEnabled()) {
      return [];
    }
    const tableIdentifier = `${escapeIdentifier(db)}.${escapeIdentifier(table)}`;
    const timeColumn = this.getMapKeyProbeTimeColumn(db, table);
    const pathExpr = keysColumn
      ? `arrayJoin(${escapeIdentifier(keysColumn)})`
      : `arrayJoin(JSONAllPaths(${escapeIdentifier(jsonColumn)}))`;
    const projected = keysColumn ? escapeIdentifier(keysColumn) : escapeIdentifier(jsonColumn);
    const source = timeColumn
      ? `${tableIdentifier} WHERE ${escapeIdentifier(timeColumn)} >= now() - ${ADHOC_PROBE_TIME_WINDOW}`
      : `(SELECT ${projected} FROM ${tableIdentifier} LIMIT ${MAP_KEY_PROBE_ROW_SAMPLE})`;
    const rawSql = `SELECT DISTINCT ${pathExpr} as path FROM ${source} LIMIT 1000`;
    return this.fetchData(rawSql);
  }

  /**
   * The SQL of a value-suggestion scan of `expr`, always bounded: by the time range on `timeColumn`
   * (falling back to a recent window), or, with no time column, by reading at most a sample of the
   * table. The other filters of the query and the typed `search` narrow it, and a time cap stops it.
   */
  private valueSuggestionSql(
    expr: string,
    present: string,
    db: string,
    table: string,
    options: DistinctValueOptions = {}
  ): string {
    const { timeColumn, timeColumnType, timeRange, search, where: otherFilters } = options;
    const source = `${escapeIdentifier(db)}.${escapeIdentifier(table)}`;
    const filters = otherFilters ? ` AND (${otherFilters})` : '';
    const matches = (value: string) =>
      search ? ` AND positionCaseInsensitiveUTF8(toString(${value}), '${escapeCHStringLiteral(search)}') > 0` : '';
    // Only max_execution_time: the recommended read-only user may change nothing else (docs/sources/configure.md).
    const settings = ` SETTINGS max_execution_time=${VALUE_SUGGESTION_TIMEOUT_S}`;

    if (!timeColumn) {
      // The alias names the sampled values only inside this query, apart from any column of the table.
      const sample = `SELECT ${expr} AS __suggested FROM ${source} WHERE ${present}${filters} LIMIT ${MAP_KEY_PROBE_ROW_SAMPLE}`;
      return `SELECT DISTINCT __suggested FROM (${sample}) WHERE 1${matches('__suggested')} LIMIT 1000${settings}`;
    }

    const tc = escapeIdentifier(timeColumn);
    // A Date column compares at midnight, so bound it by day.
    const bound = /^(Nullable\()?Date(32)?\)?$/.test(timeColumnType || '')
      ? (t: string) => `toDate(${t})`
      : (t: string) => t;
    const range = (getTemplateSrv() as any).timeRange;
    // A range passed with the lookup wins over the dashboard's.
    const fromMs = Number((timeRange ?? range)?.from?.valueOf?.());
    const toMs = Number((timeRange ?? range)?.to?.valueOf?.());
    const inRange =
      Number.isFinite(fromMs) && Number.isFinite(toMs)
        ? ` AND ${tc} >= ${bound(`fromUnixTimestamp(${Math.floor(fromMs / 1000)})`)} AND ${tc} <= ${bound(`fromUnixTimestamp(${Math.ceil(toMs / 1000)})`)}`
        : ` AND ${tc} >= ${bound(`now() - ${ADHOC_PROBE_TIME_WINDOW}`)}`;
    return `SELECT DISTINCT ${expr} FROM ${source} WHERE ${present}${filters}${inRange}${matches(expr)} LIMIT 1000${settings}`;
  }

  /** Distinct values of a column, bounded like every value suggestion (see valueSuggestionSql). */
  async fetchDistinctValues(
    column: string,
    db: string,
    table: string,
    options: DistinctValueOptions = {}
  ): Promise<Array<string | number | boolean>> {
    const escapedColumn = escapeIdentifier(column);
    const rawSql = this.valueSuggestionSql(escapedColumn, `${escapedColumn} IS NOT NULL`, db, table, options);
    return this.fetchData(rawSql, options.signal);
  }

  /** Distinct values of a key of a Map column, bounded like every value suggestion (see valueSuggestionSql). */
  async fetchDistinctMapValues(
    mapColumn: string,
    mapKey: string,
    db: string,
    table: string,
    options: DistinctValueOptions = {}
  ): Promise<Array<string | number | boolean>> {
    const escapedMapColumn = escapeIdentifier(mapColumn);
    const escapedMapKey = `'${escapeCHStringLiteral(mapKey)}'`;
    const expr = `${escapedMapColumn}[${escapedMapKey}]`;
    const present = `mapContains(${escapedMapColumn}, ${escapedMapKey})`;
    return this.fetchData(this.valueSuggestionSql(expr, present, db, table, options), options.signal);
  }

  /**
   * Distinct values of a path inside a JSON column, read through the cast the generated filter
   * uses, so a suggested value matches the filter it fills. Always bounded like the other value
   * suggestions: by the time range on `options.timeColumn`, else by a sample of the table.
   */
  async fetchDistinctJSONPathValues(
    jsonColumn: string,
    path: string,
    db: string,
    table: string,
    options: DistinctValueOptions = {}
  ): Promise<Array<string | number | boolean>> {
    const expr = buildJSONPathAccess(jsonColumn, path);
    return this.fetchData(this.valueSuggestionSql(expr, `${expr} IS NOT NULL`, db, table, options), options.signal);
  }

  /**
   * A Date or DateTime column of the table that its partition key or sorting key uses, for bounding a
   * scan by time so ClickHouse can skip parts: `preferred` (the time column of the query) when the keys
   * use it, else the first such column, the partition key first. Undefined when the keys use none: a
   * time column outside the keys would still be read whole, so it bounds nothing.
   */
  async fetchTimeKeyColumn(
    db: string,
    table: string,
    columns: readonly TableColumn[],
    preferred?: TableColumn
  ): Promise<TableColumn | undefined> {
    const cacheKey = `${db}.${table}`;
    // The key identifiers are remembered, not the matched column: the columns may not be loaded yet,
    // and a table whose keys use no time column is not looked up again.
    let names = this.tableKeyNames.get(cacheKey);
    if (!names) {
      const rawSql = `SELECT partition_key, sorting_key FROM system.tables WHERE database = '${escapeCHStringLiteral(db)}' AND name = '${escapeCHStringLiteral(table)}'`;
      names = this.runQuery({ rawSql })
        .then((frame) => {
          // A failed query returns no fields; a table without rows here still has both.
          if (!frame.fields?.length) {
            throw new Error('table keys lookup failed');
          }
          return frame.fields
            .map((f) => String(f.values[0] ?? ''))
            .flatMap((key) => key.match(/`[^`]+`|[A-Za-z_][A-Za-z0-9_.]*/g) || [])
            .map((name) => name.replace(/^`|`$/g, ''));
        })
        .catch(() => {
          // A failed lookup is not remembered.
          this.tableKeyNames.delete(cacheKey);
          return [];
        });
      this.tableKeyNames.set(cacheKey, names);
    }
    const keyNames = await names;
    if (preferred && keyNames.includes(preferred.name) && DATE_COLUMN_TYPE.test(preferred.type)) {
      return preferred;
    }
    return keyNames.map((name) => columns.find((c) => c.name === name && DATE_COLUMN_TYPE.test(c.type))).find(Boolean);
  }

  async fetchEntities() {
    return this.fetchTables();
  }

  async fetchFields(database: string, table: string): Promise<string[]> {
    return this.fetchData(`DESC TABLE "${database}"."${table}"`);
  }

  /**
   * FROM source for a JSON path probe over `column`: a row sample, taken from
   * the recent window when the table's time column is known.
   */
  private jsonPathProbeSource(database: string | undefined, table: string, column: string): string {
    const tableIdentifier = getTableIdentifier(database ?? '', table);
    const timeColumn = database ? this.getMapKeyProbeTimeColumn(database, table) : undefined;
    const window = timeColumn ? ` WHERE ${escapeIdentifier(timeColumn)} >= now() - ${ADHOC_PROBE_TIME_WINDOW}` : '';
    return `(SELECT ${column} FROM ${tableIdentifier}${window} LIMIT ${MAP_KEY_PROBE_ROW_SAMPLE})`;
  }

  /**
   * Fetches the paths inside a JSON column as column suggestions, from a bounded
   * sample of the table. A path seen with more than one type is `Dynamic`.
   */
  async fetchPathsForJSONColumns(
    database: string | undefined,
    table: string,
    jsonColumnName: string
  ): Promise<TableColumn[]> {
    if (!this.isMapKeysDiscoveryEnabled()) {
      return [];
    }
    const column = escapeIdentifier(jsonColumnName);
    const source = this.jsonPathProbeSource(database, table, column);
    // Scalar output columns only: schema probes run without a query format, and
    // the backend's time-series conversion nulls out an Array(String) column.
    const rawSql = `SELECT tupleElement(pt, 1) AS path, if(length(tupleElement(pt, 2)) = 1, tupleElement(pt, 2)[1], 'Dynamic') AS type FROM (SELECT arrayJoin(distinctJSONPathsAndTypes(${column})) AS pt FROM ${source}) LIMIT ${JSON_PATH_SUGGESTION_LIMIT}`;
    const frame = await this.runQuery({ rawSql });
    const paths: unknown[] = frame.fields.find((f) => f.name === 'path')?.values ?? [];
    const types: unknown[] = frame.fields.find((f) => f.name === 'type')?.values ?? [];
    return paths.flatMap((path, i) => {
      const type = types[i];
      // A path with an empty segment, such as `a..b`, has no dotted-access spelling.
      if (typeof path !== 'string' || path.split('.').includes('') || typeof type !== 'string' || !type) {
        return [];
      }
      const name = `${jsonColumnName}.${path}`;
      return [{ name, label: name, type, picklistValues: [] }];
    });
  }

  /**
   * Column suggestions for the paths inside each JSON column of `columns`, for
   * the SQL editor.
   */
  async fetchJSONPathColumns(
    database: string | undefined,
    table: string,
    columns: readonly TableColumn[]
  ): Promise<TableColumn[]> {
    const jsonColumns = columns.filter((c) => isJSONColumnType(c.type));
    if (jsonColumns.length === 0 || !this.isMapKeysDiscoveryEnabled()) {
      return [];
    }
    const paths: TableColumn[] = [];
    // One probe at a time: a probe's peak server memory scales with the JSON
    // width times the read threads, and parallel probes multiply it.
    for (const c of jsonColumns) {
      paths.push(...(await this.fetchPathsForJSONColumns(database, table, c.name)));
    }
    return paths;
  }

  /**
   * Fetches column suggestions from the table schema.
   */
  async fetchColumnsFromTable(database: string | undefined, table: string): Promise<TableColumn[]> {
    const prefix = database ? `${escapeIdentifier(database)}.` : '';
    const rawSql = `DESC TABLE ${prefix}${escapeIdentifier(table)}`;
    const frame = await this.runQuery({ rawSql });
    if (frame.fields?.length === 0) {
      return [];
    }
    const view = new DataFrameView(frame);
    return view.map((item) => ({
      name: item[0],
      type: item[1],
      label: item[0],
      picklistValues: [],
    }));
  }

  /**
   * Fetches SQL functions from server. The COLUMNS matcher reads only the columns of
   * system.functions that the server has: ClickHouse 22.8 has no description, syntax,
   * arguments, returned_value, examples or categories (23.3 has description, 23.8 all of
   * them), and naming a missing column fails the whole query, which left the editor without
   * function suggestions.
   */
  async fetchSqlFunctions(): Promise<SqlFunction[]> {
    const rawSql = `
      SELECT COLUMNS('^(${SQL_FUNCTION_COLUMNS.join('|')})$')
      FROM system.functions
      LIMIT 10000
    `;
    const frame = await this.runQuery({ rawSql });
    if (frame.fields?.length === 0) {
      return [];
    }
    const view = new DataFrameView<Partial<Record<SqlFunctionColumn, unknown>>>(frame);
    const text = (value: unknown) => (value === undefined || value === null ? '' : String(value));
    const sqlFunctions: SqlFunction[] = view.map((item) => ({
      name: text(item.name),
      isAggregate: Boolean(item.is_aggregate),
      caseInsensitive: Boolean(item.case_insensitive),
      aliasTo: text(item.alias_to),
      // A server without the column predates user-defined functions, so all of its functions are system ones.
      origin: item.origin === undefined ? 'System' : text(item.origin),
      description: text(item.description),
      syntax: text(item.syntax),
      arguments: text(item.arguments),
      returnedValue: text(item.returned_value),
      examples: text(item.examples),
      categories: text(item.categories),
    }));

    return sqlFunctions;
  }

  /**
   * Fetches column suggestions from an alias definition table.
   */
  async fetchColumnsFromAliasTable(fullTableName: string): Promise<TableColumn[]> {
    const rawSql = `SELECT alias, select, "type" FROM ${fullTableName}`;
    const frame = await this.runQuery({ rawSql });
    if (frame.fields?.length === 0) {
      return [];
    }
    const view = new DataFrameView(frame);
    return view.map((item) => ({
      name: item[1],
      type: item[2],
      label: item[0],
      picklistValues: [],
    }));
  }

  getAliasTable(targetDatabase: string | undefined, targetTable: string): string | null {
    const aliasEntries = this.settings?.jsonData?.aliasTables || [];
    const matchedEntry =
      aliasEntries.find((e) => {
        const matchDatabase = !e.targetDatabase || e.targetDatabase === targetDatabase;
        const matchTable = e.targetTable === targetTable;
        return matchDatabase && matchTable;
      }) || null;

    if (matchedEntry === null) {
      return null;
    }

    const aliasDatabase = matchedEntry.aliasDatabase || targetDatabase || null;
    const aliasTable = matchedEntry.aliasTable;
    const prefix = aliasDatabase ? `${escapeIdentifier(aliasDatabase)}.` : '';
    return `${prefix}${escapeIdentifier(aliasTable)}`;
  }

  async fetchColumns(database: string | undefined, table: string): Promise<TableColumn[]> {
    const fullAliasTableName = this.getAliasTable(database, table);
    if (fullAliasTableName !== null) {
      return this.fetchColumnsFromAliasTable(fullAliasTableName);
    }

    return this.fetchColumnsFromTable(database, table);
  }

  private readonly _columnCache = new Map<string, TableColumn[]>();

  /**
   * Returns columns for the given table, reusing a cached result when available.
   * The cache lives for the lifetime of the datasource instance, which is reset on
   * config save or page reload — short enough that stale schema is not a concern.
   */
  private columnCacheKey(database: string | undefined, table: string): string {
    return `${database ?? ''}\0${table}`;
  }

  /**
   * Synchronous read of the column cache populated by getColumnsCached. Returns
   * undefined when the schema for this table has not been fetched yet, so callers
   * must treat the result as best-effort.
   */
  private getCachedColumns(
    database: string | undefined,
    table: string | undefined
  ): readonly TableColumn[] | undefined {
    if (!table) {
      return undefined;
    }
    return this._columnCache.get(this.columnCacheKey(database, table));
  }

  async getColumnsCached(database: string | undefined, table: string): Promise<TableColumn[]> {
    const key = this.columnCacheKey(database, table);
    if (!this._columnCache.has(key)) {
      this._columnCache.set(key, await this.fetchColumns(database, table));
    }
    return this._columnCache.get(key)!;
  }

  private readonly _editorColumnCache = new Map<string, Promise<TableColumn[]>>();

  /**
   * Columns for the SQL editor's completions: the schema columns plus the paths
   * inside each JSON column. The pending fetch is cached per table for the
   * lifetime of the datasource instance, so Monaco's per-keystroke requests and
   * every mounted editor share one fetch.
   */
  getEditorColumnsCached(database: string | undefined, table: string): Promise<TableColumn[]> {
    const key = this.columnCacheKey(database, table);
    const pending = this._editorColumnCache.get(key);
    if (pending) {
      return pending;
    }
    const columns = this.fetchColumnsFromTable(database, table).then(async (schema) => [
      ...schema,
      ...(await this.fetchJSONPathColumns(database, table, schema)),
    ]);
    this._editorColumnCache.set(key, columns);
    return columns;
  }

  private async fetchData(rawSql: string, signal?: AbortSignal) {
    const frame = await this.runQuery({ rawSql }, undefined, signal);
    return this.values(frame);
  }

  private getTimezone(request: DataQueryRequest<CHQuery>): string | undefined {
    // timezone specified in the time picker
    if (request.timezone && request.timezone !== 'browser') {
      return request.timezone;
    }
    // fall back to the local timezone
    const localTimezoneInfo = getTimeZoneInfo(getTimeZone(), Date.now());
    return localTimezoneInfo?.ianaName;
  }

  filterQuery(query: CHQuery): boolean {
    if (query.hide) {
      return false;
    }

    // A logs builder query carries an empty rawSql until its columns resolve (for example a
    // non-OTel table in the compact editor before the schema fetch returns); running it would send
    // an empty statement that ClickHouse rejects with a 400. Skip only that transient case. Every
    // other query type runs as before, so an empty or invalid SQL-editor query still surfaces its
    // error to the user instead of being dropped silently.
    // A metrics builder query likewise has no SQL until a metric is picked.
    const builderOptions =
      query.editorType === EditorType.Builder ? (query as CHBuilderQuery).builderOptions : undefined;
    const isBuilderLogsQuery = builderOptions?.queryType === QueryType.Logs;
    const isBuilderMetricsQuery = builderOptions?.queryType === QueryType.TimeSeries && Boolean(builderOptions.metric);
    if ((isBuilderLogsQuery || isBuilderMetricsQuery) && !(query.rawSql && query.rawSql.trim().length > 0)) {
      return false;
    }

    return true;
  }

  query(request: DataQueryRequest<CHQuery>): Observable<DataQueryResponse> {
    // Ad-hoc filters leave out a column that a query's table does not have, so
    // the tables' columns have to be known before applyTemplateVariables renders
    // the filters. Only the first request for a table waits for them.
    const columnsLoaded = this.loadAdHocFilterColumns(request);
    if (columnsLoaded) {
      return from(columnsLoaded).pipe(mergeMap(() => this.runRequest(request)));
    }
    return this.runRequest(request);
  }

  private runRequest(request: DataQueryRequest<CHQuery>): Observable<DataQueryResponse> {
    const targets = request.targets.map((t) => ({
      ...t,
      meta: {
        ...t?.meta,
        timezone: this.getTimezone(request),
      },
    }));

    const hasLogsVolumeTargets = targets.some((t) => t.refId?.startsWith(Datasource.logVolumePrefix));

    return super
      .query({
        ...request,
        targets,
      })
      .pipe(
        concatMap(async (res: DataQueryResponse) => {
          let transformed = await transformQueryResponseWithTraceAndLogLinks(this, request, res);
          transformed = foldDiscoveredLogFieldsIntoLabels(this, request, transformed);
          transformed = foldSqlLogFieldsIntoLabels(this, request, transformed);
          transformed = transformMetricSeriesNames(request, transformed);
          transformed = transformMetricHeatmapFrames(request, transformed);
          this.addAdHocFilterNotices(request, transformed);
          if (hasLogsVolumeTargets) {
            return { ...transformed, data: splitLogsVolumeFrames(transformed.data, Datasource.logVolumePrefix) };
          }
          return transformed;
        }),
        // Without this, a throw during response transformation escapes the
        // observable unshaped and the panel spins forever instead of showing
        // an error (#1931).
        catchError((err) => {
          console.error('ClickHouse query failed:', err);
          const error: DataQueryError = {
            message: this.extractQueryErrorMessage(err) || 'Query failed. Check the browser console for details.',
          };
          return of<DataQueryResponse>({ data: [], state: LoadingState.Error, error, errors: [error] });
        })
      );
  }

  /**
   * Runs one query. Aborting `signal` unsubscribes from it, which cancels the request to Grafana and
   * with it the query, and rejects with an AbortError.
   */
  private runQuery(request: Partial<CHQuery>, options?: any, signal?: AbortSignal): Promise<DataFrame> {
    return new Promise((resolve, reject) => {
      const aborted = () => reject(new DOMException('The value lookup was superseded', 'AbortError'));
      if (signal?.aborted) {
        aborted();
        return;
      }
      const req = {
        targets: [{ ...request, refId: String(Math.random()) }],
        range: options ? options.range : (getTemplateSrv() as any).timeRange,
        scopedVars: options?.scopedVars,
      } as DataQueryRequest<CHQuery>;
      const subscription = this.query(req).subscribe((res: DataQueryResponse) => {
        signal?.removeEventListener('abort', onAbort);
        resolve(res.data[0] || { fields: [] });
      });
      const onAbort = () => {
        subscription.unsubscribe();
        aborted();
      };
      signal?.addEventListener('abort', onAbort, { once: true });
    });
  }

  private values(frame: DataFrame) {
    if (frame.fields?.length === 0) {
      return [];
    }
    return frame?.fields[0]?.values.map((text) => text);
  }

  /**
   * Tells Grafana which ad-hoc filters apply to `queries`, by the rules
   * applyTemplateVariables applies them with, so a dashboard can show the
   * filters a panel leaves out. Grafana also asks once with every query on the
   * dashboard and drops a filter reported as not applicable from all of them,
   * so a filter is applicable when it applies to at least one of the queries.
   */
  async getDrilldownsApplicability(
    options?: DataSourceGetDrilldownsApplicabilityOptions<CHQuery>
  ): Promise<DrilldownsApplicability[]> {
    const filters = options?.filters ?? [];
    const statements = (options?.queries ?? [])
      .filter((query) => this.filterQuery(query))
      .map((query) => this.interpolateForAdHocFilters(query))
      .filter((sql) => sql !== '');
    if (filters.length === 0 || statements.length === 0) {
      return [];
    }
    await this.loadTableColumns(statements);

    const perQuery = statements.map((sql) => this.adHocFilterApplicability(sql, filters));
    return filters.map((filter, i) => {
      const results = perQuery.map((applicability) => applicability[i]);
      if (results.some((result) => result.applies)) {
        return { key: filter.key, origin: filter.origin, applicable: true };
      }
      const reasons = [...new Set(results.map((result) => result.reason))];
      return { key: filter.key, origin: filter.origin, applicable: false, reason: reasons.join(' ') };
    });
  }

  // Whether each of `filters` applies to `sql`, by the rules applyTemplateVariables
  // applies them with. A query that places the filters itself with the
  // $__adHocFilters macro takes every one.
  private adHocFilterApplicability(sql: string, filters: AdHocVariableFilter[]): FilterApplicability[] {
    if (ADHOC_FILTERS_MACRO.test(sql)) {
      return filters.map(() => ({ applies: true }));
    }
    const templateSrvVariables = getTemplateSrv().getVariables() || [];
    const useJSON = Boolean(templateSrvVariables.find((v) => v.name === 'clickhouse_adhoc_use_json'));
    return this.adHocFilter.applicability(sql, filters, useJSON, this.adHocKeysAreTableQualified());
  }

  // Adds a notice to the frames of each query that leaves ad-hoc filters out, so
  // a panel that shows data without a filter says so. Grafana shows it in the
  // panel header and in the query editor row.
  private addAdHocFilterNotices(request: DataQueryRequest<CHQuery>, response: DataQueryResponse) {
    const filters = request.filters ?? [];
    if (filters.length === 0) {
      return;
    }
    const notices = new Map<string, string>();
    for (const target of request.targets) {
      const sql = this.filterQuery(target) ? this.interpolateForAdHocFilters(target, request.scopedVars) : '';
      const text = sql === '' ? undefined : leftOutFiltersNotice(filters, this.adHocFilterApplicability(sql, filters));
      if (text) {
        notices.set(target.refId, text);
      }
    }
    for (const frame of (response.data as DataFrame[]) || []) {
      const text = notices.get(frame.refId ?? '');
      if (text) {
        frame.meta = { ...frame.meta, notices: [...(frame.meta?.notices ?? []), { severity: 'info', text }] };
      }
    }
  }

  /**
   * Fetches the columns of the tables the queries of a request with ad-hoc
   * filters read, when they are not known yet. Undefined when there is nothing
   * to fetch.
   */
  private loadAdHocFilterColumns(request: DataQueryRequest<CHQuery>): Promise<void> | undefined {
    if (!request.filters?.length || this.adHocFiltersStatus === AdHocFilterStatus.disabled) {
      return undefined;
    }
    const statements = request.targets
      .filter((target) => this.filterQuery(target))
      .map((target) => this.interpolateForAdHocFilters(target, request.scopedVars));
    return this.loadTableColumns(statements);
  }

  private loadTableColumns(statements: string[]): Promise<void> | undefined {
    const tables = new Set(
      statements
        .filter((sql) => !ADHOC_FILTERS_MACRO.test(sql))
        .map((sql) => this.adHocFilter.resolveTargetTable(sql))
        // A table name still holding a variable cannot be described.
        .filter((table) => table !== '' && !table.includes('$') && !this.adHocFilter.hasTableColumns(table))
    );
    if (tables.size === 0) {
      return undefined;
    }
    return Promise.all([...tables].map((table) => this.fetchAdHocTableColumns(table))).then(() => undefined);
  }

  // Records the columns of `table` on the AdHocFilter. When DESC TABLE fails the
  // table stays unknown, so its queries keep every filter and the next request
  // tries again.
  private fetchAdHocTableColumns(table: string): Promise<void> {
    let pending = this.adHocColumnFetches.get(table);
    if (!pending) {
      const dot = table.indexOf('.');
      const database = dot === -1 ? undefined : table.slice(0, dot);
      pending = this.fetchColumnsFromTable(database, table.slice(dot + 1))
        .then((columns) => {
          // A failed query comes back as an empty frame, and a table always has columns.
          if (columns.length > 0) {
            this.adHocFilter.setTableColumns(
              table,
              columns.map((c) => c.name)
            );
          }
        })
        .catch((err) => console.warn(`Failed to fetch the columns of ${table} for ad hoc filters:`, err))
        .finally(() => this.adHocColumnFetches.delete(table));
      this.adHocColumnFetches.set(table, pending);
    }
    return pending;
  }

  // The SQL of `query` interpolated as applyTemplateVariables interpolates it
  // before adding ad-hoc filters, which is enough to tell the table it reads.
  private interpolateForAdHocFilters(query: CHQuery, scopedVars: ScopedVars = {}): string {
    const sql = this.applyConditionalAll(query.rawSql || '', getTemplateSrv().getVariables() || []);
    return this.replace(sql, scopedVars) || '';
  }

  async getTagKeys(): Promise<MetricFindValue[]> {
    if (this.adHocFiltersStatus === AdHocFilterStatus.disabled || this.adHocFiltersStatus === AdHocFilterStatus.none) {
      this.adHocFiltersStatus = await this.canUseAdhocFilters();
      if (this.adHocFiltersStatus === AdHocFilterStatus.disabled) {
        return {} as MetricFindValue[];
      }
    }
    const { type, frame } = await this.fetchTags();
    if (type === TagType.query) {
      return frame.fields.map((f) => ({ text: f.name }));
    }
    const view = new DataFrameView<{ 0: string; 1: string; 2: string }>(frame);
    const hideTableName = this.settings.jsonData.hideTableNameInAdhocFilters || false;

    // First pass: flat list of tag keys as before. Second pass (below)
    // expands Map-typed columns into one entry per discovered map key.
    const keys: MetricFindValue[] = view.map((item) => ({
      text: hideTableName ? item[0] : `${item[2]}.${item[0]}`,
    }));

    // Classify attribute columns per-table into the datasource caches (used by
    // fetchTagValuesFromSchema) and, below, the AdHocFilter caches (used by
    // escapeKey), even when expansion bails out. A column is at most one kind.
    this.mapColumnsByTable = new Map();
    this.jsonColumnsByTable = new Map();
    const mapCols: Array<{ name: string; table: string }> = [];
    const jsonCols: Array<{ name: string; table: string }> = [];
    const columnNamesByTable = new Map<string, Set<string>>();
    view.forEach((item) => {
      const name = item[0];
      const colType = item[1];
      const table = item[2];
      this.addColumnToTableCache(columnNamesByTable, table, name);
      if (isMapColumnType(colType)) {
        this.addColumnToTableCache(this.mapColumnsByTable, table, name);
        mapCols.push({ name, table });
      } else if (isJSONColumnType(colType)) {
        this.addColumnToTableCache(this.jsonColumnsByTable, table, name);
        jsonCols.push({ name, table });
      }
    });
    // Every table classified above is now "known" — the lazy value-fetch path
    // (ensureAttributeColumnCache) uses this to avoid re-querying their schema.
    this.attributeSchemaFetched = new Set(columnNamesByTable.keys());
    this.publishAttributeColumnsToFilter();

    // Key/path expansion only runs against a specific `db.table` — probing every
    // table in a database on each render is too expensive. The discovery opt-out
    // short-circuits this fan-out too.
    const db = this.resolveAdhocDatabase(frame);
    const singleTable = this.resolveAdhocSingleTable();
    if (!db || !singleTable || (mapCols.length === 0 && jsonCols.length === 0) || !this.isMapKeysDiscoveryEnabled()) {
      return keys;
    }

    // Only probe attribute columns that belong to the targeted table.
    const mapProbe = mapCols.filter((c) => c.table === singleTable);
    const jsonProbe = jsonCols.filter((c) => c.table === singleTable);
    if (mapProbe.length === 0 && jsonProbe.length === 0) {
      return keys;
    }

    const columnNames = columnNamesByTable.get(singleTable) ?? new Set<string>();
    const probed = await Promise.all([
      ...mapProbe.map(async (c) => {
        try {
          return { col: c, keys: await this.fetchUniqueMapKeys(c.name, db, c.table) };
        } catch (ex) {
          console.warn(`Failed to fetch map keys for ${db}.${c.table}.${c.name}:`, ex);
          return { col: c, keys: [] as string[] };
        }
      }),
      ...jsonProbe.map(async (c) => {
        // A companion `<col>Keys` array column, when present, is a cheaper
        // path source than introspecting the JSON via JSONAllPaths.
        const keysColumn = columnNames.has(`${c.name}Keys`) ? `${c.name}Keys` : undefined;
        try {
          return { col: c, keys: await this.fetchUniqueJSONPathsForAdhoc(c.name, db, c.table, keysColumn) };
        } catch (ex) {
          console.warn(`Failed to fetch JSON paths for ${db}.${c.table}.${c.name}:`, ex);
          return { col: c, keys: [] as string[] };
        }
      }),
    ]);

    // Replace each attribute-column entry with one per discovered key/path
    // (minted self-describing so filter application stays stateless); if probing
    // returned nothing, keep the original entry as a no-op fallback.
    const expandedKeyByCol = new Map<string, string[]>();
    for (const p of probed) {
      if (p.keys.length > 0) {
        expandedKeyByCol.set(p.col.name, p.keys);
      }
    }
    if (expandedKeyByCol.size === 0) {
      return keys;
    }

    const expanded: MetricFindValue[] = [];
    view.forEach((item) => {
      const col = item[0];
      const table = item[2];
      const baseText = hideTableName ? col : `${table}.${col}`;
      const subKeys = expandedKeyByCol.get(col);
      if (!subKeys || table !== singleTable) {
        expanded.push({ text: baseText });
        return;
      }
      // JSON columns mint the self-describing backtick path form; Map columns
      // keep #2079's stateless bracket form.
      const isJsonCol = this.jsonColumnsByTable.get(singleTable)?.has(col) ?? false;
      for (const k of subKeys) {
        expanded.push({
          text: isJsonCol ? mintJSONAdhocKey(baseText, k) : `${baseText}['${escapeCHStringLiteral(k)}']`,
        });
      }
    });
    return expanded;
  }

  /**
   * Default source for ad-hoc filter key/value discovery, used when the
   * dashboard does not define `$clickhouse_adhoc_query`. Returns a bare
   * database name or `db.table`. Single-table mode (#1832) hides the classic
   * Default database field in the config editor, so when that field is unset
   * the source is derived from the configured signal's database and table
   * (mirroring buildCompactQueryDefaults) rather than the literal 'default'
   * database that getDefaultDatabase coerces to.
   */
  private getDefaultAdhocSource(): string | undefined {
    if (!this.settings.jsonData.defaultDatabase && this.isSingleTableMode() && this.getSignalType() === 'metrics') {
      // Metrics span several tables, so ad hoc keys are discovered across the metrics database.
      return this.getDefaultMetricsDatabase();
    }
    if (!this.settings.jsonData.defaultDatabase && this.isSingleTableMode()) {
      const isTraces = this.getSignalType() === 'traces';
      const signalDb = isTraces ? this.getDefaultTraceDatabase() : this.getDefaultLogsDatabase();
      const signalTable = isTraces ? this.getDefaultTraceTable() : this.getDefaultLogsTable();
      const table = signalTable || this.getDefaultTable();
      if (table) {
        return `${signalDb || this.getDefaultDatabase()}.${table}`;
      }
    }
    return this.getDefaultDatabase();
  }

  /**
   * The `$clickhouse_adhoc_query` template variable may resolve to a bare
   * database name or `db.table`. This returns the database component, or
   * undefined when we can't derive one (free-form SELECT variable, etc.).
   */
  private resolveAdhocDatabase(_frame: DataFrame): string | undefined {
    const source = getTemplateSrv().replace('$clickhouse_adhoc_query');
    const defaultSource = this.getDefaultAdhocSource();
    const raw = source === '$clickhouse_adhoc_query' ? defaultSource : source;
    if (!raw) {
      return defaultSource?.split('.')[0];
    }
    if (raw.toLowerCase().startsWith('select')) {
      // Query-mode ($__adhoc_column): use the FROM-clause database (the same
      // table fetchTags queries), else the configured default.
      const table = this.extractTableNameFromQuery(raw);
      if (table && table.includes('.')) {
        return table.split('.')[0];
      }
      return defaultSource?.split('.')[0];
    }
    return raw.includes('.') ? raw.split('.')[0] : raw;
  }

  /**
   * Returns the table name when the adhoc source resolves to a specific
   * `db.table`. Returns undefined when the source is a bare database or a
   * free-form SELECT, since we can't safely probe Map keys across many
   * tables without a dramatic fan-out.
   */
  private resolveAdhocSingleTable(): string | undefined {
    const source = getTemplateSrv().replace('$clickhouse_adhoc_query');
    const raw = source === '$clickhouse_adhoc_query' ? this.getDefaultAdhocSource() : source;
    if (!raw) {
      return undefined;
    }
    if (raw.toLowerCase().startsWith('select')) {
      // Query-mode ($__adhoc_column): the FROM table (first one, best-effort for
      // joins — the same table fetchTags queries).
      const table = this.extractTableNameFromQuery(raw);
      if (!table) {
        return undefined;
      }
      return table.includes('.') ? table.split('.')[1] : table;
    }
    return raw.includes('.') ? raw.split('.')[1] : undefined;
  }

  async getTagValues({ key, timeRange }: any): Promise<MetricFindValue[]> {
    const { type } = this.getTagSource();
    this.skipAdHocFilter = true;
    if (type === TagType.query) {
      return this.fetchTagValuesFromQuery(key);
    }
    return this.fetchTagValuesFromSchema(key, timeRange);
  }

  private fieldValuesToMetricFindValues(field: Field): MetricFindValue[] {
    // Convert to string to avoid https://github.com/grafana/grafana/issues/12209
    return field.values
      .filter((value) => value !== null)
      .map((value) => {
        return { text: String(value) };
      });
  }

  private async fetchTagValuesFromSchema(key: string, timeRange?: TimeRange): Promise<MetricFindValue[]> {
    const { from } = this.getTagSource();
    const hideTableName = this.settings.jsonData.hideTableNameInAdhocFilters || false;

    let col: string;
    let source: string;

    if (hideTableName && from) {
      // When hideTableNameInAdhocFilters is true, key is just the column name (e.g., 'bar')
      col = key;
      source = from;
    } else {
      // When hideTableNameInAdhocFilters is false, key is 'table.column' format (e.g., 'foo.bar')
      const [table, ...colParts] = key.split('.');
      // A single-segment key (no `table.` prefix) leaves colParts empty; fall
      // back to the whole key so we never emit `select distinct  from …`.
      col = colParts.length ? colParts.join('.') : key;
      source = from?.includes('.') ? `${from.split('.')[0]}.${table}` : table;
    }

    // Warm the Map/JSON caches for this table in case getTagKeys hasn't run
    // (e.g. editing a saved filter value on a restored dashboard) so JSON paths
    // are cast rather than emitted uncast (Dynamic → all-null).
    await this.ensureAttributeColumnCache(source);
    const selectExpr = this.buildAdhocColumnExpr(col, source);
    // Bound the DISTINCT scan by time when the target is the configured OTel
    // logs/traces table. Otherwise `select distinct <expr>` scans the whole
    // column, except for a JSON column or a path inside one (below). Prefer the
    // dashboard's own range so values within view aren't hidden; fall back to a
    // recent window only when no range is supplied.
    const valueTable = source.includes('.') ? source.split('.')[1] : source;
    const valueDb = source.includes('.') ? source.split('.')[0] : this.getDefaultDatabase();
    const timeColumn = valueDb ? this.getMapKeyProbeTimeColumn(valueDb, valueTable) : undefined;
    let whereClause = '';
    if (timeColumn) {
      const tc = escapeIdentifier(timeColumn);
      // Number.isFinite rather than a typeof check: an invalid TimeRange yields
      // NaN, which is a number and would emit fromUnixTimestamp(NaN).
      const fromMs = Number(timeRange?.from?.valueOf?.());
      const toMs = Number(timeRange?.to?.valueOf?.());
      whereClause =
        Number.isFinite(fromMs) && Number.isFinite(toMs)
          ? ` where ${tc} >= fromUnixTimestamp(${Math.floor(fromMs / 1000)}) and ${tc} <= fromUnixTimestamp(${Math.floor(toMs / 1000)})`
          : ` where ${tc} >= now() - ${ADHOC_PROBE_TIME_WINDOW}`;
    }
    let rawSql = `select distinct ${selectExpr} from ${source}${whereClause} limit 1000`;
    if (!timeColumn && this.readsAdhocJSONColumn(col, source)) {
      // On another table, a lookup that reads a JSON column reads it for every row it scans, so bound
      // it like the query builder's value suggestions: by the time range on a time column of the
      // table keys, else to a sample, with a time cap.
      const columns = await this.getColumnsCached(valueDb, valueTable);
      if (columns.length === 0) {
        // A failed DESC TABLE resolves with no columns. The empty list is not kept, so the next
        // lookup reads the columns again instead of taking the sample until a reload.
        this._columnCache.delete(this.columnCacheKey(valueDb, valueTable));
      }
      const time = await this.fetchTimeKeyColumn(valueDb, valueTable, columns);
      rawSql = this.valueSuggestionSql(selectExpr, `${selectExpr} IS NOT NULL`, valueDb, valueTable, {
        timeColumn: time?.name,
        timeColumnType: time?.type,
        timeRange,
      });
    }
    const frame = await this.runQuery({ rawSql });
    if (frame.fields?.length === 0) {
      return [];
    }
    const field = frame.fields[0];
    return this.fieldValuesToMetricFindValues(field);
  }

  /**
   * Resolve a table's attribute-column set from the per-table cache. An ABSENT
   * entry for a known table means "no columns of this kind", not "unknown", so
   * return an empty set — the cross-table union would let a same-named column
   * from another table (e.g. `logs.attrs` JSON vs `events.attrs` Map)
   * misclassify. The union is used only when the table is entirely unknown.
   */
  private attributeColumnsForTable(cache: Map<string, Set<string>>, tableKey: string): ReadonlySet<string> {
    const set = cache.get(tableKey);
    if (set) {
      return set;
    }
    // "Known" means the table's schema was fetched — NOT that it has attribute
    // columns. A fetched table with no Map/JSON column is absent from both
    // caches, but must still return an empty set (not the cross-table union),
    // otherwise a same-named column from another table would misclassify it.
    if (this.attributeSchemaFetched.has(tableKey)) {
      return EMPTY_COLUMN_SET;
    }
    return cache === this.mapColumnsByTable ? this.getFlatMapColumnSet() : this.getFlatJSONColumnSet();
  }

  /**
   * The JSON column and path that an ad-hoc key (without its table name) reads, or undefined when
   * it names no path inside a JSON column of `source`.
   */
  private adhocJSONPath(col: string, source: string): { column: string; path: string } | undefined {
    // Self-describing JSON key minted by getTagKeys: the backtick form carries
    // its own type, so it resolves with no column cache. Callers strip the
    // table name, so every dot before the path belongs to the column name.
    // A legacy dotted JSON key (`col.path`) is resolved via the per-table cache.
    return parseJSONAdhocKey(col, false) ?? this.asJSONAccess(col, source);
  }

  /** Whether an ad-hoc key (without its table name) reads a JSON column of `source`, whole or a path inside it. */
  private readsAdhocJSONColumn(col: string, source: string): boolean {
    const tableKey = source.includes('.') ? source.split('.')[1] : source;
    return (
      this.adhocJSONPath(col, source) !== undefined ||
      this.attributeColumnsForTable(this.jsonColumnsByTable, tableKey).has(col)
    );
  }

  /**
   * Build the SQL column expression for an ad-hoc value lookup: JSON → cast
   * backtick access (an uncast `Dynamic` sub-path reads all-null over the native
   * protocol), Map → bracket access, else the column as-is. Shared by schema-mode
   * and query-mode ($__adhoc_column) so both emit identical, cast-correct access.
   */
  private buildAdhocColumnExpr(col: string, source: string): string {
    const jsonPath = this.adhocJSONPath(col, source);
    if (jsonPath) {
      return buildJSONPathAccess(jsonPath.column, jsonPath.path);
    }
    const mapAccess = this.asMapAccess(col, source);
    if (mapAccess) {
      return `${mapAccess.column}['${escapeCHStringLiteral(mapAccess.key)}']`;
    }
    return col;
  }

  private addColumnToTableCache(cache: Map<string, Set<string>>, table: string, name: string) {
    let set = cache.get(table);
    if (!set) {
      set = new Set<string>();
      cache.set(table, set);
    }
    set.add(name);
  }

  /**
   * Publish only the flattened Map-column set to the AdHocFilter, so escapeKey
   * can disambiguate a legacy dotted `col.key` Map reference (and honor the
   * `clickhouse_adhoc_use_json` opt-in). JSON keys carry their type in the
   * minted backtick form, so escapeKey renders them statelessly — nothing to
   * publish.
   */
  private publishAttributeColumnsToFilter() {
    this.adHocFilter.setMapColumns(this.getFlatMapColumnSet());
  }

  /**
   * Populate the Map/JSON column-kind caches for `source`'s table. getTagKeys
   * normally fills these, but Grafana can call getTagValues first (e.g. editing
   * a saved filter's value on a restored dashboard); on a cold cache the value
   * SELECT would emit an uncast JSON sub-path (`Dynamic` → all-null), so resolve
   * the table's column kinds lazily here.
   */
  private async ensureAttributeColumnCache(source: string): Promise<void> {
    const table = source.includes('.') ? source.split('.')[1] : source;
    if (!table || this.attributeSchemaFetched.has(table)) {
      return;
    }
    const db = source.includes('.') ? source.split('.')[0] : this.getDefaultDatabase();
    // Mark fetched up front so concurrent value lookups don't double-probe.
    this.attributeSchemaFetched.add(table);
    try {
      this.skipAdHocFilter = true;
      const rawSql = `SELECT name, type FROM system.columns WHERE database = '${escapeCHStringLiteral(db)}' AND table = '${escapeCHStringLiteral(table)}'`;
      const frame = await this.runQuery({ rawSql });
      const view = new DataFrameView<{ 0: string; 1: string }>(frame);
      view.forEach((item) => {
        const name = item[0];
        const colType = item[1];
        if (isMapColumnType(colType)) {
          this.addColumnToTableCache(this.mapColumnsByTable, table, name);
        } else if (isJSONColumnType(colType)) {
          this.addColumnToTableCache(this.jsonColumnsByTable, table, name);
        }
      });
      this.publishAttributeColumnsToFilter();
    } catch (ex) {
      // Allow a later retry rather than caching the failure.
      this.attributeSchemaFetched.delete(table);
      console.warn(`Failed to resolve attribute column kinds for ${db}.${table}:`, ex);
    }
  }

  /**
   * Parses a dotted tag key and returns `{column, key}` when the leading
   * segment refers to a Map-typed column in the given source. The source
   * may be either `db.table` or a bare table name — we strip the `db.`
   * prefix before lookup so the per-table cache (keyed by bare table name)
   * is hit, rather than always falling back to the flattened union.
   */
  private asMapAccess(col: string, source: string): { column: string; key: string } | undefined {
    if (!col.includes('.')) {
      return undefined;
    }
    const parts = col.split('.');
    const tableKey = source.includes('.') ? source.split('.')[1] : source;
    const mapCols = this.attributeColumnsForTable(this.mapColumnsByTable, tableKey);
    if (!mapCols.has(parts[0])) {
      return undefined;
    }
    return { column: parts[0], key: parts.slice(1).join('.') };
  }

  private getFlatMapColumnSet(): Set<string> {
    const flat = new Set<string>();
    for (const set of this.mapColumnsByTable.values()) {
      for (const c of set) {
        flat.add(c);
      }
    }
    return flat;
  }

  /**
   * JSON twin of `asMapAccess`: returns `{column, path}` when the leading
   * segment of a dotted tag key refers to a JSON-typed column in the given
   * source. The source may be `db.table` or a bare table name.
   */
  private asJSONAccess(col: string, source: string): { column: string; path: string } | undefined {
    if (!col.includes('.')) {
      return undefined;
    }
    const parts = col.split('.');
    const tableKey = source.includes('.') ? source.split('.')[1] : source;
    const jsonCols = this.attributeColumnsForTable(this.jsonColumnsByTable, tableKey);
    if (!jsonCols.has(parts[0])) {
      return undefined;
    }
    return { column: parts[0], path: parts.slice(1).join('.') };
  }

  private getFlatJSONColumnSet(): Set<string> {
    const flat = new Set<string>();
    for (const set of this.jsonColumnsByTable.values()) {
      for (const c of set) {
        flat.add(c);
      }
    }
    return flat;
  }

  private async fetchTagValuesFromQuery(key: string): Promise<MetricFindValue[]> {
    const tagSource = this.getTagSource();

    // Check if the query contains the $__adhoc_column macro
    if (tagSource.source && tagSource.source.includes('$__adhoc_column')) {
      // Substitute the selected key with a cast-correct column expression, not
      // the raw dotted key. A JSON sub-path (e.g. `ResourceAttributes.k8s.pod.name`)
      // is `Dynamic` and reads back as all-null over Grafana's native protocol
      // unless cast to Nullable(String); Map keys need bracket access. The table
      // comes from the query's own FROM clause (same one used for key discovery).
      const from = this.extractTableNameFromQuery(tagSource.source);
      let columnExpr = key;
      if (from) {
        // Warm the caches for the query's table so a JSON path is cast even when
        // getTagKeys hasn't populated them yet (cold-cache value fetch).
        await this.ensureAttributeColumnCache(from);
        const bareTable = from.includes('.') ? from.split('.')[1] : from;
        const parts = key.split('.');
        // Strip a leading `<table>.` prefix (present unless hideTableName) before
        // resolving the column against the per-table attribute caches.
        // Only strip a leading `<table>.` prefix; a single-segment key that
        // equals the table name must stay as the column (else the substitution
        // becomes empty and yields `SELECT  FROM <table>`).
        const col = parts.length > 1 && parts[0] === bareTable ? parts.slice(1).join('.') : key;
        columnExpr = this.buildAdhocColumnExpr(col, from);
      }
      // Use a function replacer so `$`-sequences in columnExpr (e.g. a Map key
      // like `a$&b`) are inserted literally rather than interpreted by
      // String.replace as `$&`/`$1`/`$'` replacement patterns.
      const queryWithColumn = tagSource.source.replace(/\$__adhoc_column/g, () => columnExpr);
      this.skipAdHocFilter = true;
      const frame = await this.runQuery({ rawSql: queryWithColumn });

      if (frame.fields?.length === 0) {
        return [];
      }

      const field = frame.fields[0];
      return this.fieldValuesToMetricFindValues(field);
    }

    // Fallback to the original behavior
    const { frame } = await this.fetchTags();
    const field = frame.fields.find((f) => f.name === key);
    if (field) {
      return this.fieldValuesToMetricFindValues(field);
    }
    return [];
  }

  private async fetchTags(): Promise<Tags> {
    const tagSource = this.getTagSource();
    this.skipAdHocFilter = true;

    if (tagSource.source === undefined) {
      const rawSql = 'SELECT name, type, table FROM system.columns';
      const results = await this.runQuery({ rawSql });
      return { type: TagType.schema, frame: results };
    }

    if (tagSource.type === TagType.query) {
      // Check if the query contains the $__adhoc_column macro
      if (tagSource.source.includes('$__adhoc_column')) {
        // Extract table name from the query and get column list from system.columns
        const tableName = this.extractTableNameFromQuery(tagSource.source);
        if (tableName) {
          try {
            this.adHocFilter.setTargetTableFromQuery(tagSource.source.replace(/\$__adhoc_column/g, '*'));
          } catch (ex) {
            // getTable() uses a pgsql AST parser that can't parse some valid
            // ClickHouse SQL (e.g. backtick-quoted identifiers). Don't let that
            // abort key discovery — apply() re-derives the target table from the
            // actual panel query when _targetTable is unset.
            console.warn('Could not derive adhoc target table from tag query:', ex);
          }

          // Parse database.table format
          const parts = tableName.split('.');
          let query: string;
          if (parts.length === 2) {
            const [db, table] = parts;
            query = `SELECT name, type, table FROM system.columns WHERE database = '${db}' AND table = '${table}'`;
          } else {
            query = `SELECT name, type, table FROM system.columns WHERE table = '${tableName}'`;
          }
          const results = await this.runQuery({ rawSql: query });
          return { type: TagType.schema, frame: results };
        }
      } else {
        this.adHocFilter.setTargetTableFromQuery(tagSource.source);
      }
    }

    const results = await this.runQuery({ rawSql: tagSource.source });
    return { type: tagSource.type, frame: results };
  }

  private extractTableNameFromQuery(query: string): string | null {
    // Best-effort table extraction from the first FROM clause. Supports bare,
    // double-quoted, and backtick-quoted identifiers, optionally
    // database-qualified: `FROM t`, `FROM db.t`, `FROM "db"."t"`, `` FROM `db`.`t` ``.
    // Quoted identifiers are common in ClickHouse; not matching them left the
    // table unresolved, which silently dropped the JSON `::Nullable(String)`
    // cast. Joins/subqueries/CTEs still resolve to the first FROM token only.
    const fromMatch = query.match(/FROM\s+(?:["`]?(\w+)["`]?\.)?["`]?(\w+)["`]?/i);
    if (fromMatch) {
      const database = fromMatch[1];
      const table = fromMatch[2];
      return database ? `${database}.${table}` : table;
    }
    return null;
  }

  // Whether ad hoc filter keys start with a table name, as in `logs.level`. Applying the filters and
  // telling which of them apply read the keys by this one rule.
  private adHocKeysAreTableQualified(): boolean {
    return !this.settings.jsonData.hideTableNameInAdhocFilters && !this.tagKeysAreFieldNames();
  }

  // getTagKeys offers the field names of a plain query source as keys, with no
  // table name in front, whatever hideTableNameInAdhocFilters says.
  private tagKeysAreFieldNames(): boolean {
    const { type, source } = this.getTagSource();
    return type === TagType.query && !source?.includes('$__adhoc_column');
  }

  private getTagSource() {
    // @todo https://github.com/grafana/grafana/issues/13109
    const ADHOC_VAR = '$clickhouse_adhoc_query';
    let source = getTemplateSrv().replace(ADHOC_VAR);
    if (source === ADHOC_VAR) {
      const defaultSource = this.getDefaultAdhocSource();
      if (!defaultSource) {
        return { type: TagType.schema, source: undefined };
      }
      source = defaultSource;
    }
    if (source.toLowerCase().startsWith('select')) {
      return { type: TagType.query, source };
    }
    if (!source.includes('.')) {
      const sql = `SELECT name, type, table FROM system.columns WHERE database IN ('${source}')`;
      return { type: TagType.schema, source: sql, from: source };
    }
    const [db, table] = source.split('.');
    const sql = `SELECT name, type, table FROM system.columns WHERE database IN ('${db}') AND table = '${table}'`;
    return { type: TagType.schema, source: sql, from: source };
  }

  // Returns true if ClickHouse's version is greater than or equal to 22.7
  // 22.7 added 'settings additional_table_filters' which is used for ad hoc filters
  private async canUseAdhocFilters(): Promise<AdHocFilterStatus> {
    this.skipAdHocFilter = true;
    const data = await this.fetchData(`SELECT version()`);
    const versionValue = data[0];
    if (typeof versionValue !== 'string') {
      // `SELECT version()` occasionally returns no rows (e.g. a transient
      // empty response right after Grafana loads). Leaving the status
      // unresolved lets it be re-checked on the next query instead of throwing
      // and breaking variable/template loading. See #1061.
      console.warn('Unable to determine ClickHouse version: empty version() response');
      return AdHocFilterStatus.none;
    }
    try {
      const verString = versionValue.split('.');
      const ver = { major: Number.parseInt(verString[0], 10), minor: Number.parseInt(verString[1], 10) };
      return ver.major > this.adHocCHVerReq.major ||
        (ver.major === this.adHocCHVerReq.major && ver.minor >= this.adHocCHVerReq.minor)
        ? AdHocFilterStatus.enabled
        : AdHocFilterStatus.disabled;
    } catch (err) {
      console.error(`Unable to parse ClickHouse version: ${err}`);
      return AdHocFilterStatus.none;
    }
  }

  // interface DataSourceWithLogsContextSupport
  getLogContextColumnsFromLogRow(row: LogRowModel): LogContextColumn[] {
    const contextColumnNames = this.getLogContextColumnNames();
    const contextColumns: LogContextColumn[] = [];

    for (let columnName of contextColumnNames) {
      const isMapKey = columnName.includes("['") && columnName.includes("']");
      let mapName = '';
      let keyName = '';
      if (isMapKey) {
        mapName = columnName.substring(0, columnName.indexOf('['));
        keyName = columnName.substring(columnName.indexOf("['") + 2, columnName.lastIndexOf("']"));
      }

      const field = row.dataFrame.fields.find(
        (f) =>
          // exact column name match
          f.name === columnName ||
          (isMapKey &&
            // entire map was selected
            (f.name === mapName ||
              // single key was selected from map
              f.name === `arrayElement(${mapName}, '${keyName}')` ||
              f.name === 'labels'))
      );
      if (!field) {
        continue;
      }

      let value = field.values[row.rowIndex];
      if (value && field.type === 'other' && isMapKey) {
        // Extract merged Resource/Log Attributes from "labels"
        if (field.name === labelsFieldName) {
          value = value[`${mapName}.${keyName}`];
        } else {
          value = value[keyName];
        }
      }

      if (!value) {
        continue;
      }

      let contextColumnName: string;
      if (isMapKey) {
        contextColumnName = `${mapName}['${keyName}']`;
      } else {
        contextColumnName = columnName;
      }

      contextColumns.push({
        name: contextColumnName,
        value,
      });
    }

    return contextColumns;
  }

  /**
   * Runs a query based on a single log row and a direction (forward/backward)
   *
   * Will remove all filters and ORDER BYs, and will re-add them based on the configured context columns.
   * Context columns are used to narrow down to a single logging unit as defined by your logging infrastructure.
   * Typically this will be a single service, or container/pod in docker/k8s.
   *
   * If no context columns can be matched from the selected data frame, then the query is not run.
   */
  async getLogRowContext(
    row: LogRowModel,
    options?: LogRowContextOptions,
    query?: CHQuery | undefined,
    cacheFilters?: boolean
  ): Promise<DataQueryResponse> {
    if (!query) {
      throw new Error('Missing query for log context');
    } else if (!options || !options.direction || options.limit === undefined) {
      throw new Error('Missing log context options for query');
    } else if (query.editorType === EditorType.SQL || !query.builderOptions) {
      throw new Error('Log context feature only works for builder queries');
    }

    const contextQuery = cloneDeep(query);
    contextQuery.refId = '';
    const builderOptions = contextQuery.builderOptions;
    builderOptions.limit = options.limit;

    const timeColumn =
      getColumnByHint(builderOptions, ColumnHint.FilterTime) || getColumnByHint(builderOptions, ColumnHint.Time);
    if (!timeColumn) {
      throw new Error('Missing time column for log context');
    }

    // Preserve the user's secondary ORDER BY (e.g. `offset ASC` alongside
    // `timestamp DESC`) so rows with identical timestamps keep their
    // stable order in the log-context view. The time column is forced to
    // the front because context pagination uses it; the user's remaining
    // ORDER BY entries ride along as tiebreakers. Drop any existing entry
    // that targets the same time column to avoid duplicating it. See #1293.
    const originalOrderBy = builderOptions.orderBy ?? [];
    builderOptions.orderBy = [];
    builderOptions.orderBy.push({
      name: '',
      hint: timeColumn.hint!,
      dir: options.direction === LogRowContextQueryDirection.Forward ? OrderByDirection.ASC : OrderByDirection.DESC,
    });
    for (const entry of originalOrderBy) {
      const targetsTimeColumn =
        entry.hint === ColumnHint.Time ||
        entry.hint === ColumnHint.FilterTime ||
        (!!entry.name && entry.name === timeColumn.name);
      if (targetsTimeColumn) {
        continue;
      }
      builderOptions.orderBy.push(entry);
    }

    builderOptions.filters = [];
    builderOptions.filters.push({
      operator:
        options.direction === LogRowContextQueryDirection.Forward
          ? FilterOperator.GreaterThanOrEqual
          : FilterOperator.LessThanOrEqual,
      filterType: 'custom',
      hint: timeColumn.hint!,
      key: '',
      value: `fromUnixTimestamp64Nano(${row.timeEpochNs})`,
      type: 'datetime',
      condition: 'AND',
    });

    const contextColumns = this.getLogContextColumnsFromLogRow(row);
    if (contextColumns.length < 1) {
      throw new Error('Unable to match any log context columns');
    }

    const contextColumnFilters: Filter[] = contextColumns.map((c) => {
      // Configured context columns can reference a map key, e.g. LogAttributes['host.name'].
      // When the underlying attributes column is JSON-typed, the Map subscript syntax is
      // invalid SQL, so resolve the real column type from the query and let the SQL
      // generator build the JSON accessor from the map key instead. The value is coerced
      // to a string because the generator compares JSON paths as Nullable(String), and
      // JSON attribute values can be numeric or boolean at runtime.
      const bracketIndex = c.name.indexOf("['");
      if (bracketIndex !== -1 && c.name.endsWith("']")) {
        const mapName = c.name.substring(0, bracketIndex);
        const keyName = c.name.substring(bracketIndex + 2, c.name.length - 2);
        const mapColumnType = builderOptions.columns?.find((col) => col.name === mapName)?.type;
        if (mapColumnType?.startsWith('JSON')) {
          return {
            operator: FilterOperator.Equals,
            filterType: 'custom',
            key: mapName,
            mapKey: keyName,
            value: String(c.value),
            type: mapColumnType,
            condition: 'AND',
          };
        }
      }

      return {
        operator: FilterOperator.Equals,
        filterType: 'custom',
        key: c.name,
        value: c.value,
        type: 'string',
        condition: 'AND',
      };
    });
    builderOptions.filters.push(...contextColumnFilters);

    contextQuery.rawSql = generateSql(builderOptions);
    const req = {
      targets: [contextQuery],
    } as DataQueryRequest<CHQuery>;

    // Surface the underlying ClickHouse error instead of letting Grafana
    // wrap it in the generic "Error loading more logs" banner. The observable
    // returned by `this.query(req)` can reject with a structured error or emit
    // a `DataQueryResponse` with a populated `errors`/`error` field. In both
    // cases we want the original server message to reach the user. See #1362.
    let response: DataQueryResponse;
    try {
      response = await firstValueFrom(this.query(req));
    } catch (err) {
      const detail = this.extractQueryErrorMessage(err);
      throw new Error(detail ? `Log context query failed: ${detail}` : 'Log context query failed');
    }

    const responseError = response?.errors?.find((e) => !!e?.message)?.message;
    if (responseError) {
      throw new Error(`Log context query failed: ${responseError}`);
    }

    return response;
  }

  private extractQueryErrorMessage(err: unknown): string | undefined {
    if (!err) {
      return undefined;
    }
    if (typeof err === 'string') {
      return err;
    }
    if (typeof err === 'object') {
      const anyErr = err as { data?: { message?: string }; message?: string; statusText?: string };
      return anyErr.data?.message || anyErr.message || anyErr.statusText;
    }
    return undefined;
  }

  /**
   * Unused + deprecated but required by interface, log context button is always visible now
   * https://github.com/grafana/grafana/issues/66819
   */
  showContextToggle(row?: LogRowModel): boolean {
    return true;
  }

  /**
   * Returns a React component that is displayed in the top portion of the log context panel
   */
  getLogRowContextUi(
    row: LogRowModel,
    runContextQuery?: (() => void) | undefined,
    query?: CHQuery | undefined
  ): ReactNode {
    const contextColumns = this.getLogContextColumnsFromLogRow(row);
    return createReactElement(LogsContextPanel, { columns: contextColumns, datasourceUid: this.uid });
  }

  // interface DataSourceWithLogsLabelTypesSupport
  /**
   * Groups log fields in the Logs Details panel by OTel attribute layer.
   * The Go backend (`mergeOpenTelemetryLabels` in pkg/plugin/driver.go)
   * flattens ResourceAttributes / ScopeAttributes / LogAttributes Map
   * columns into a single `labels` JSON field with prefixed keys
   * (e.g. "ResourceAttributes.service.name"). This method tells Grafana
   * how to bucket those keys into named, collapsible sections.
   *
   * Unprefixed keys (folded Columns, the folded plain columns of a SQL logs
   * query, or a table's own `labels` map) return null. On a row with labels,
   * Grafana renders plain fields such as the level only in the null group.
   *
   * Strings are plain English; the plugin codebase does not currently
   * use `@grafana/i18n`, so a future i18n pass would localize these
   * alongside the rest of the plugin's UI strings.
   */
  getLabelDisplayTypeFromFrame(labelKey: string, _frame: DataFrame | undefined, _index: number | null): string | null {
    if (labelKey.startsWith('ResourceAttributes.')) {
      return 'Resource attributes';
    }
    if (labelKey.startsWith('ScopeAttributes.')) {
      return 'Scope attributes';
    }
    if (labelKey.startsWith('LogAttributes.')) {
      return 'Log attributes';
    }
    return null;
  }

  async testDatasource(): Promise<{ status: string; message: string }> {
    const result = await this.callHealthCheck();
    if (result.status !== 'OK') {
      const category = parseConnectionErrorCategory(result.message);
      trackClickhouseHealthCheckFailed({
        error_category: category,
        protocol: this.settings.jsonData.protocol ?? 'native',
      });
      const detail = result.message.replace(/^\[\w+\]\s*/, '');
      const hint = getConnectionErrorHint(category, detail);
      const label = category === 'tls' ? 'TLS' : category.charAt(0).toUpperCase() + category.slice(1);
      const message = hint ? `${label} error [${detail}]: ${hint}` : result.message;
      // This must reject on failure. If we return the error instead,
      // Grafana treats the test as successful in its analytics.
      return Promise.reject({
        status: 'error',
        message,
        error: new HealthCheckError(message, result.details),
      });
    }
    return { status: 'success', message: result.message };
  }
}

// parseConnectionErrorCategory extracts the error category embedded by the backend in
// health check failure messages of the form "[category] original error message".
function parseConnectionErrorCategory(message: string): string {
  const match = message?.match(/^\[(\w+)\]/);
  return match ? match[1] : 'unknown';
}

const CONNECTION_ERROR_HINTS: Record<string, string> = {
  auth: 'Verify your credentials and that the user has the required permissions in ClickHouse.',
  network:
    'Check that the host and port are correct and that the ClickHouse server is reachable from the machine running Grafana.',
  tls: 'Verify your TLS certificate configuration. If using a self-signed certificate, ensure the CA certificate is configured.',
  timeout:
    'Check that the ClickHouse server is reachable and consider increasing the dial timeout in the connection settings.',
  config: 'Check that all required fields are correctly filled in.',
  table: 'Check the database and table names in the logs or traces settings of this data source.',
};

function getConnectionErrorHint(category: string, detail: string): string | undefined {
  if (category === 'tls' && detail.includes('first record does not look like a TLS handshake')) {
    return 'The server does not appear to be using TLS. Try disabling the secure connection toggle.';
  }
  return CONNECTION_ERROR_HINTS[category];
}

enum TagType {
  query,
  schema,
}

/**
 * Returns true when a ClickHouse type string describes a Map column
 * (including `Nullable(Map(...))` and `LowCardinality(Map(...))` wrappers
 * that callers may reasonably encounter).
 */
function isMapColumnType(type: string | undefined): boolean {
  if (!type) {
    return false;
  }
  return /^(?:Nullable\(|LowCardinality\()?Map\(/i.test(type);
}

/**
 * Returns true when a ClickHouse type string describes a JSON column. Matches
 * the modern `JSON` / `Nullable(JSON)` / `LowCardinality(JSON)` forms as well
 * as the legacy `Object('json')` type, case-insensitively.
 */
function isJSONColumnType(type: string | undefined): boolean {
  if (!type) {
    return false;
  }
  return /^(?:Nullable\(|LowCardinality\()?(?:JSON|Object\('json'\))/i.test(type);
}

// Shared empty set returned when a table is known to have no attribute columns
// of a given kind — avoids per-call allocation.
const EMPTY_COLUMN_SET: ReadonlySet<string> = new Set();

enum AdHocFilterStatus {
  none = 0,
  enabled,
  disabled,
}

const normalizeLogFieldName = (fieldName: string): string => fieldName.toLowerCase().replace(/[^a-z0-9]/g, '');

interface Tags {
  type?: TagType;
  frame: DataFrame;
}

export interface LogContextColumn {
  name: string;
  value: string;
}
