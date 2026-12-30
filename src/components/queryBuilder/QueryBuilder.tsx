import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Datasource } from 'data/CHDatasource';
import {
  Filter,
  OrderBy,
  QueryType,
  QueryBuilderOptions,
  ColumnHint,
  StringFilter,
  TableColumn,
} from 'types/queryBuilder';
import { CoreApp, TimeRange } from '@grafana/data';
import { LogsQueryBuilder } from './views/LogsQueryBuilder';
import { TimeSeriesQueryBuilder } from './views/TimeSeriesQueryBuilder';
import { TableQueryBuilder } from './views/TableQueryBuilder';
import { NoLogColumnsNotice, hasNoLogColumns } from './NoLogColumnsNotice';
import { SignalDefaultsNotice, queryTypeLabels } from './SignalDefaultsNotice';
import { SqlPreview } from './SqlPreview';
import { DatabaseTableSelect } from 'components/queryBuilder/DatabaseTableSelect';
import { QueryTypeSwitcher } from 'components/queryBuilder/QueryTypeSwitcher';
import { styles } from 'styles';
import { TraceQueryBuilder } from './views/TraceQueryBuilder';
import {
  BuilderOptionsReducerAction,
  fillMissingRoles,
  setAllOptions,
  setBuilderMinimized,
  setDatabase,
  setOptions,
  setQueryType,
  setTable,
} from 'hooks/useBuilderOptionsState';
import { getQueryTypeChangeDefaults } from './queryTypeDefaults';
import { guessMissingRoles, needsRoleGuess } from './roleColumns';
import TraceIdInput from './TraceIdInput';
import { Alert, Button, InlineFieldRow, Stack } from '@grafana/ui';
import { Components as allSelectors } from 'selectors';
import allLabels from 'labels';
import {
  buildCompactQueryDefaults,
  convertToSignalDefaults,
  getSingleTableLocation,
  isCompactQueryTypeMismatch,
  isMetricsEditorQuery,
  isQueryOnOtherTable,
  isSameQueryOptions,
  shouldBuildCompactQueryDefaults,
  shouldConvertCarriedOverQuery,
  withDatasourceUid,
} from './compactQueryDefaults';
import { useDefaultLogColumnsByName, useDefaultTimeColumn } from './views/logsQueryBuilderHooks';
import { getColumnByHint } from 'data/sqlGenerator';
import { SignalType } from 'types/config';
import useColumns from 'hooks/useColumns';
import { sourceKey } from 'hooks/useFitQueryToTable';
import { CompactModeBar, getDefaultCompactMode } from './CompactModeBar';
import { CompactFilterBar } from './CompactFilterBar';
import { CompactAdvanced } from './CompactAdvanced';
import { MinIntervalEditor } from 'components/MinIntervalEditor';
import { MetricsQueryEditor } from './metrics/MetricsQueryEditor';

interface QueryBuilderProps {
  app: CoreApp | undefined;
  builderOptions: QueryBuilderOptions;
  builderOptionsDispatch: React.Dispatch<BuilderOptionsReducerAction>;
  datasource: Datasource;
  generatedSql: string;
  minInterval?: string;
  range?: TimeRange;
  onQueryChange?: (builderOptions: QueryBuilderOptions) => void;
  onEditAsSql?: (builderOptions: QueryBuilderOptions) => void;
  onMinIntervalChange?: (minInterval: string) => void;
  onRunQuery?: () => void;
}

type SignalDefaultsProps = Pick<
  QueryBuilderProps,
  'builderOptions' | 'builderOptionsDispatch' | 'datasource' | 'onQueryChange' | 'onRunQuery'
> & {
  signalType: SignalType;
  shouldApply?: () => boolean;
};

/**
 * Replaces a query kept from another data source with the options this one builds for its signal,
 * the way Explore converts a carried-over query, and runs it: Grafana ran the previous query when
 * the data source changed, so the results shown belong to the other data source's table.
 */
const applySignalDefaults = (props: SignalDefaultsProps) => {
  const { datasource, builderOptions, builderOptionsDispatch, signalType, onQueryChange, onRunQuery, shouldApply } =
    props;
  convertToSignalDefaults(datasource, signalType, builderOptions).then((nextOptions) => {
    if (shouldApply && !shouldApply()) {
      return;
    }
    builderOptionsDispatch(setAllOptions(nextOptions));
    onQueryChange?.(nextOptions);
    onRunQuery?.();
  }, console.error);
};

export const QueryBuilder = (props: QueryBuilderProps) => {
  const {
    app,
    datasource,
    builderOptions,
    builderOptionsDispatch,
    generatedSql,
    minInterval,
    range,
    onQueryChange,
    onEditAsSql,
    onMinIntervalChange,
    onRunQuery,
  } = props;
  const signalType = datasource.getSignalType();
  const singleTableMode = datasource.isSingleTableMode();

  // The source last picked in the dropdowns: the views fit the query to it once its columns load.
  const [pickedSource, setPickedSource] = useState<string>();
  const onDatabaseChange = (database: string) => {
    setPickedSource(sourceKey(database, builderOptions.table));
    builderOptionsDispatch(setDatabase(database));
  };
  const onTableChange = (table: string) => {
    setPickedSource(sourceKey(builderOptions.database, table));
    builderOptionsDispatch(setTable(table));
  };
  const onQueryTypeChange = (queryType: QueryType) => {
    if (queryType === builderOptions.queryType) {
      return;
    }
    const defaults = getQueryTypeChangeDefaults(datasource, builderOptions, queryType);
    builderOptionsDispatch(setQueryType(queryType));
    builderOptionsDispatch(setOptions(defaults));

    // Roles still empty are guessed from the table's column names, once those are fetched. A query
    // moving to the default table has its configured roles, and a new one gets the builder defaults.
    const next = { ...builderOptions, ...defaults, queryType };
    if (Object.keys(defaults).length && !defaults.table && needsRoleGuess(next, queryType) && next.table) {
      datasource
        .getColumnsCached(next.database, next.table)
        .then((columns) =>
          builderOptionsDispatch(
            fillMissingRoles(queryType, next.database, next.table, guessMissingRoles(next, queryType, columns))
          )
        )
        .catch((ex: unknown) => console.error(ex));
    }
  };

  if (builderOptions.meta?.minimized) {
    return (
      <MinimizedQueryViewer
        builderOptions={builderOptions}
        builderOptionsDispatch={builderOptionsDispatch}
        datasource={datasource}
      />
    );
  }

  // Switching data sources in Explore keeps the query when both data sources use this plugin, so a
  // query built for another data source lands here. Explore queries are not saved, so the compact
  // editors convert it for this data source instead of showing it as it is.
  const isCarriedOver = Boolean(
    singleTableMode && signalType && shouldConvertCarriedOverQuery(builderOptions, datasource, signalType, app)
  );

  // Metrics use their own editor: a metric picker over all metric tables instead of one table's
  // columns. Classic queries authored before the switch to the metrics signal stay in the classic
  // builder, like logs and traces queries do. A metrics query always opens in the metrics editor,
  // also on a data source in classic mode (carried over in Explore, or after a mode change), since
  // the classic builder cannot edit what its SQL does. So does a logs or traces query carried over
  // in Explore: its options cannot be edited as a metric.
  const isMetricsSource = singleTableMode && signalType === 'metrics';
  if (builderOptions.metric || (isMetricsSource && (isMetricsEditorQuery(builderOptions) || isCarriedOver))) {
    return (
      <MetricsQueryEditor
        app={app}
        datasource={datasource}
        builderOptions={builderOptions}
        builderOptionsDispatch={builderOptionsDispatch}
        generatedSql={generatedSql}
        isCarriedOver={isCarriedOver}
        range={range}
        minInterval={minInterval}
        onQueryChange={onQueryChange}
        onEditAsSql={onEditAsSql}
        onMinIntervalChange={onMinIntervalChange}
        onRunQuery={onRunQuery}
      />
    );
  }

  if (singleTableMode && signalType && signalType !== 'metrics') {
    // An authored query whose type does not match the datasource signal falls through to
    // the classic builder, so switching a datasource to single-table mode never silently
    // replaces the saved options of pre-existing queries.
    const preserveAuthoredQuery =
      !isCarriedOver &&
      isCompactQueryTypeMismatch(builderOptions, signalType) &&
      !shouldBuildCompactQueryDefaults(builderOptions, signalType);

    if (!preserveAuthoredQuery) {
      return (
        <CompactQueryEditor
          datasource={datasource}
          builderOptions={builderOptions}
          builderOptionsDispatch={builderOptionsDispatch}
          generatedSql={generatedSql}
          signalType={signalType}
          isCarriedOver={isCarriedOver}
          minInterval={minInterval}
          onQueryChange={onQueryChange}
          onEditAsSql={onEditAsSql}
          onMinIntervalChange={onMinIntervalChange}
          onRunQuery={onRunQuery}
        />
      );
    }
  }

  /**
   * Outside Explore, a query whose type does not match the signal may be a saved query or one
   * carried over from another data source (Grafana keeps the query when both data sources use this
   * plugin), which cannot be told apart. The classic builder shows it as it is, and this offers to
   * replace it with the configured defaults, the way Explore converts a carried-over query.
   */
  const offerSignalDefaults = Boolean(
    singleTableMode && signalType && isCompactQueryTypeMismatch(builderOptions, signalType)
  );
  const useSignalDefaults = () => {
    if (signalType) {
      applySignalDefaults({
        datasource,
        builderOptions,
        builderOptionsDispatch,
        signalType,
        onQueryChange,
        onRunQuery,
      });
    }
  };

  const noticeLabels = allLabels.components.signalDefaultsNotice;

  return (
    <div data-testid="query-editor-section-builder">
      {offerSignalDefaults && (
        <SignalDefaultsNotice
          title={noticeLabels.title(signalType!)}
          text={noticeLabels.text(queryTypeLabels[builderOptions.queryType], signalType!)}
          onUseDefaults={useSignalDefaults}
        />
      )}
      <InlineFieldRow className={styles.QueryEditor.queryType}>
        <DatabaseTableSelect
          datasource={datasource}
          database={builderOptions.database}
          onDatabaseChange={onDatabaseChange}
          table={builderOptions.table}
          onTableChange={onTableChange}
        />
      </InlineFieldRow>
      <InlineFieldRow className={styles.QueryEditor.queryType}>
        <QueryTypeSwitcher queryType={builderOptions.queryType} onChange={onQueryTypeChange} />
      </InlineFieldRow>
      {onMinIntervalChange && (
        <InlineFieldRow className={styles.QueryEditor.queryType}>
          <MinIntervalEditor minInterval={minInterval} onMinIntervalChange={onMinIntervalChange} />
        </InlineFieldRow>
      )}

      {builderOptions.queryType === QueryType.Table && (
        <TableQueryBuilder
          datasource={datasource}
          builderOptions={builderOptions}
          builderOptionsDispatch={builderOptionsDispatch}
          pickedSource={pickedSource}
        />
      )}
      {builderOptions.queryType === QueryType.Logs && (
        <LogsQueryBuilder
          datasource={datasource}
          builderOptions={builderOptions}
          builderOptionsDispatch={builderOptionsDispatch}
          pickedSource={pickedSource}
        />
      )}
      {builderOptions.queryType === QueryType.TimeSeries && (
        <TimeSeriesQueryBuilder
          datasource={datasource}
          builderOptions={builderOptions}
          builderOptionsDispatch={builderOptionsDispatch}
          pickedSource={pickedSource}
        />
      )}
      {builderOptions.queryType === QueryType.Traces && (
        <TraceQueryBuilder
          datasource={datasource}
          builderOptions={builderOptions}
          builderOptionsDispatch={builderOptionsDispatch}
          pickedSource={pickedSource}
        />
      )}

      <SqlPreview sql={generatedSql} />
    </div>
  );
};

export const getCompactFilterColumns = (
  allColumns: readonly TableColumn[],
  builderOptions: QueryBuilderOptions
): readonly TableColumn[] => {
  const timeColumnNames = new Set(
    (builderOptions.columns || [])
      .filter((column) => column.hint === ColumnHint.Time || column.hint === ColumnHint.FilterTime)
      .map((column) => column.name)
  );

  return allColumns.filter((column) => !timeColumnNames.has(column.name));
};

interface CompactQueryEditorProps {
  datasource: Datasource;
  builderOptions: QueryBuilderOptions;
  builderOptionsDispatch: React.Dispatch<BuilderOptionsReducerAction>;
  generatedSql: string;
  signalType: SignalType;
  /** The query was carried over from another data source and is converted for this one. */
  isCarriedOver: boolean;
  minInterval?: string;
  onQueryChange?: (builderOptions: QueryBuilderOptions) => void;
  onEditAsSql?: (builderOptions: QueryBuilderOptions) => void;
  onMinIntervalChange?: (minInterval: string) => void;
  onRunQuery?: () => void;
}

const CompactQueryEditor = (props: CompactQueryEditorProps) => {
  const {
    datasource,
    builderOptions,
    builderOptionsDispatch,
    generatedSql,
    signalType,
    isCarriedOver,
    minInterval,
    onQueryChange,
    onEditAsSql,
    onMinIntervalChange,
    onRunQuery,
  } = props;
  // A carried-over query's table belongs to the other data source, so it must not stand in for
  // an unset table in the defaults.
  const fallbackTable = isCarriedOver ? '' : builderOptions.table;
  // Defaults are built in two passes: database and table never depend on the
  // table's columns, so a build without column names locates the table for the
  // columns fetch, and the fetched column names then feed the OTel logs schema
  // detection inside buildCompactQueryDefaults. Treating a query that still
  // equals the base defaults as needing initialization lets that detection
  // correct the defaults once the columns arrive, without clobbering edits:
  // authored queries differ from the generated defaults and are never replaced.
  const baseDefaults = buildCompactQueryDefaults(datasource, signalType, fallbackTable);
  const needsInitialization =
    isCarriedOver ||
    shouldBuildCompactQueryDefaults(builderOptions, signalType) ||
    isSameQueryOptions(builderOptions, baseDefaults);
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const lastInitializationKey = useRef<string>();
  const onQueryChangeRef = useRef(onQueryChange);
  const onRunQueryRef = useRef(onRunQuery);
  const locationOptions = needsInitialization ? baseDefaults : builderOptions;
  const allColumns = useColumns(datasource, locationOptions.database, locationOptions.table);
  const tableColumnNames = useMemo(() => allColumns.map((column) => column.name), [allColumns]);

  useEffect(() => {
    onQueryChangeRef.current = onQueryChange;
    onRunQueryRef.current = onRunQuery;
  }, [onQueryChange, onRunQuery]);

  // Converting a carried-over query checks its filters against this table's columns, which
  // convertToSignalDefaults fetches rather than reads from useColumns: that hook swallows a failed
  // fetch and never settles, while a failed fetch here converts with no columns, so only fitting
  // role filters are kept.
  useEffect(() => {
    if (!isCarriedOver) {
      return;
    }

    let cancelled = false;
    applySignalDefaults({
      datasource,
      builderOptions,
      builderOptionsDispatch,
      signalType,
      onQueryChange: (nextOptions) => onQueryChangeRef.current?.(nextOptions),
      onRunQuery: () => onRunQueryRef.current?.(),
      shouldApply: () => !cancelled,
    });

    return () => {
      cancelled = true;
    };
  }, [builderOptions, builderOptionsDispatch, datasource, isCarriedOver, signalType]);

  useEffect(() => {
    if (!needsInitialization || isCarriedOver) {
      return;
    }

    // The key flips once column names arrive (tableColumnNames.length > 0), so with
    // "Include all columns" on the editor initializes with base defaults and re-runs
    // with the full column set when the schema loads. Waiting for the schema here
    // instead would deadlock when the fetch fails or the table is empty, since
    // useColumns swallows errors and keeps returning [], and the gate would never lift.
    const initializationKey = `${datasource.uid}:${signalType}:${builderOptions.table}:${tableColumnNames.length > 0}`;
    if (lastInitializationKey.current === initializationKey) {
      return;
    }
    lastInitializationKey.current = initializationKey;

    const defaults = buildCompactQueryDefaults(datasource, signalType, fallbackTable, allColumns);
    if (!isSameQueryOptions(builderOptions, defaults)) {
      // Keep the recorded owner, so rebuilding the defaults does not drop it.
      const owner = builderOptions.meta?.datasourceUid;
      const nextOptions = owner ? withDatasourceUid(defaults, owner) : defaults;
      builderOptionsDispatch(setAllOptions(nextOptions));
      onQueryChangeRef.current?.(nextOptions);
    }
  }, [
    builderOptions,
    builderOptionsDispatch,
    datasource,
    fallbackTable,
    isCarriedOver,
    needsInitialization,
    signalType,
    tableColumnNames,
    allColumns,
  ]);

  const activeOptions = needsInitialization
    ? buildCompactQueryDefaults(datasource, signalType, fallbackTable, allColumns)
    : builderOptions;

  // A query may read a table other than the one this data source configures: Grafana keeps the
  // query as-is when switching between two data sources of this plugin, and a query saved against
  // another table looks the same, so nothing changes on its own. The user can ask for the
  // conversion Explore applies, since only they know which of the two the query is.
  const noticeLabels = allLabels.components.signalDefaultsNotice;
  const configuredTable = getSingleTableLocation(datasource, signalType).table;
  const offerTableDefaults = !isCarriedOver && isQueryOnOtherTable(builderOptions, datasource, signalType);
  const useTableDefaults = () =>
    applySignalDefaults({ datasource, builderOptions, builderOptionsDispatch, signalType, onQueryChange, onRunQuery });
  const filterColumns = useMemo(() => getCompactFilterColumns(allColumns, activeOptions), [allColumns, activeOptions]);

  // Compact defaults take columns from datasource config only, so a non-OTel
  // table without a configured Message column would leave the search box inert
  // (generateLogsQuery drops meta.logMessageLike unless a column carries the
  // LogMessage hint). Reuse the classic builder's conventional-name heuristic
  // to fill the empty Message and Level slots once table columns are fetched.
  // Configured columns already carry the hint, so they are never overridden.
  // A query whose defaults are still being built is the compact equivalent of
  // a new query: saved compact queries keep deliberately cleared slots.
  // A non-OTel table has no configured Time column, so the compact defaults leave the Time role
  // empty and the logs query has no time field to render. Fill it from the schema by convention,
  // the same hook the classic builder uses. No-op when OTel is on (the OTel map provides Time).
  useDefaultTimeColumn(
    datasource,
    signalType === 'logs' ? allColumns : [],
    activeOptions.table,
    getColumnByHint(activeOptions, ColumnHint.Time),
    activeOptions.meta?.otelEnabled || false,
    builderOptionsDispatch
  );
  useDefaultLogColumnsByName(
    signalType === 'logs' ? allColumns : [],
    activeOptions.table,
    needsInitialization,
    getColumnByHint(activeOptions, ColumnHint.LogMessage),
    getColumnByHint(activeOptions, ColumnHint.LogLevel),
    activeOptions.meta?.otelEnabled || false,
    builderOptionsDispatch
  );
  const onActiveOptionsChange = (nextOptions: QueryBuilderOptions, shouldRunQuery = false) => {
    builderOptionsDispatch(setAllOptions(nextOptions));
    onQueryChange?.(nextOptions);
    if (shouldRunQuery) {
      onRunQuery?.();
    }
  };

  const mergeActiveOptions = (nextOptions: Partial<QueryBuilderOptions>, shouldRunQuery = false) => {
    onActiveOptionsChange(
      {
        ...activeOptions,
        ...nextOptions,
        meta: {
          ...activeOptions.meta,
          ...nextOptions.meta,
        },
      },
      shouldRunQuery
    );
  };

  return (
    <div data-testid="query-editor-section-builder">
      {offerTableDefaults && (
        <SignalDefaultsNotice
          title={noticeLabels.otherTableTitle(configuredTable)}
          text={noticeLabels.otherTableText(
            [builderOptions.database, builderOptions.table].filter(Boolean).join('.'),
            configuredTable
          )}
          onUseDefaults={useTableDefaults}
        />
      )}
      {hasNoLogColumns(activeOptions, allColumns) && (
        <NoLogColumnsNotice datasourceUid={datasource.uid} table={activeOptions.table} />
      )}
      <CompactModeBar
        mode={getDefaultCompactMode(signalType)}
        searchText={activeOptions.meta?.logMessageLike || ''}
        onSearchChange={(logMessageLike) => mergeActiveOptions({ meta: { logMessageLike } }, true)}
      />
      <CompactFilterBar
        datasource={datasource}
        database={activeOptions.database}
        table={activeOptions.table}
        filters={activeOptions.filters || []}
        allColumns={filterColumns}
        tableColumns={allColumns}
        selectedColumns={activeOptions.columns || []}
        onFiltersChange={(filters: Filter[]) => mergeActiveOptions({ filters }, true)}
        onToggleAdvanced={() => setAdvancedOpen(!advancedOpen)}
        advancedOpen={advancedOpen}
      />
      {advancedOpen && (
        <CompactAdvanced
          builderOptions={activeOptions}
          allColumns={allColumns}
          minInterval={minInterval}
          onOrderByChange={(orderBy: OrderBy[]) => mergeActiveOptions({ orderBy }, true)}
          onLimitChange={(limit: number) => mergeActiveOptions({ limit }, true)}
          onMinIntervalChange={onMinIntervalChange}
        />
      )}

      <SqlPreview sql={generatedSql} compact onEditAsSql={() => onEditAsSql?.(activeOptions)} />
    </div>
  );
};

interface MinimizedQueryBuilder {
  builderOptions: QueryBuilderOptions;
  builderOptionsDispatch: React.Dispatch<BuilderOptionsReducerAction>;
  datasource: Datasource;
}

const MinimizedQueryViewer = (props: MinimizedQueryBuilder) => {
  const { builderOptions, builderOptionsDispatch, datasource } = props;
  const defaultColumns = useMemo<Map<ColumnHint, string> | undefined>(() => {
    if (builderOptions.queryType === QueryType.Logs) {
      return datasource.getDefaultLogsColumns();
    } else if (builderOptions.queryType === QueryType.Traces) {
      return datasource.getDefaultTraceColumns();
    }

    return undefined;
  }, [builderOptions.queryType, datasource]);
  const showConfigWarning = defaultColumns?.size === 0 && builderOptions.columns?.length === 0;
  const configQueryType =
    builderOptions.queryType === QueryType.Logs
      ? 'logs'
      : builderOptions.queryType === QueryType.Traces
        ? 'trace'
        : builderOptions.queryType;

  let traceId;
  if (
    builderOptions.queryType === QueryType.Traces &&
    builderOptions.meta?.isTraceIdMode &&
    builderOptions.meta.traceId
  ) {
    traceId = builderOptions.meta.traceId!;
  } else if (
    builderOptions.queryType === QueryType.Logs &&
    builderOptions.filters?.find((f) => f.hint === ColumnHint.TraceId && 'value' in f)
  ) {
    const traceIdFilter = builderOptions.filters?.find(
      (f) => f.hint === ColumnHint.TraceId && 'value' in f
    ) as StringFilter;
    traceId = traceIdFilter.value;
  }

  return (
    <div data-testid="query-editor-minimized-viewer">
      {showConfigWarning && (
        <Alert title="" severity="warning">
          <Stack direction="column">
            <div>
              {`To enable data linking, enter your default ${configQueryType} configuration in your `}
              <a
                style={{ textDecoration: 'underline' }}
                href={`/connections/datasources/edit/${encodeURIComponent(datasource.uid)}#${builderOptions.queryType}-config`}
              >
                ClickHouse Data Source settings
              </a>
            </div>
          </Stack>
        </Alert>
      )}
      {!traceId && (
        <Alert title="" severity="warning">
          <Stack direction="column">
            <div>Trace ID is empty</div>
          </Stack>
        </Alert>
      )}

      {traceId && <TraceIdInput traceId={traceId} onChange={() => {}} disabled />}

      <Button
        data-testid={allSelectors.QueryBuilder.expandBuilderButton}
        icon="plus"
        variant="secondary"
        size="md"
        onClick={() => builderOptionsDispatch(setBuilderMinimized(false))}
        className={styles.Common.smallBtn}
        tooltip={allLabels.components.expandBuilderButton.tooltip}
      >
        {allLabels.components.expandBuilderButton.label}
      </Button>
    </div>
  );
};
