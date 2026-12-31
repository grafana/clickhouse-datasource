import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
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
  convertCarriedOverQuery,
  isCompactQueryTypeMismatch,
  isMetricsEditorQuery,
  isSameQueryOptions,
  shouldBuildCompactQueryDefaults,
  shouldConvertCarriedOverQuery,
  withDatasourceUid,
} from './compactQueryDefaults';
import { useDefaultLogColumnsByName, useDefaultTimeColumn } from './views/logsQueryBuilderHooks';
import { generateSql, getColumnByHint } from 'data/sqlGenerator';
import { SignalType } from 'types/config';
import useColumns from 'hooks/useColumns';
import { sourceKey } from 'hooks/useFitQueryToTable';
import { CompactModeBar, getDefaultCompactMode } from './CompactModeBar';
import { CompactFilterBar } from './CompactFilterBar';
import { CompactAdvanced } from './CompactAdvanced';
import { MinIntervalEditor } from 'components/MinIntervalEditor';
import { MetricsQueryEditor } from './metrics/MetricsQueryEditor';

/**
 * The last run of a panel or Explore pane, as the editor of one of its queries sees it: `waiting` while
 * nothing has tried to run, so the next run takes the query as it is then; `started` while a run has not
 * reported the queries it ran, or once it ran none; `ran` with the SQL it ran for the query, or none when
 * it did not run the query.
 */
export type LastRun = { status: 'waiting' } | { status: 'started' } | { status: 'ran'; sql?: string };

interface QueryBuilderProps {
  app: CoreApp | undefined;
  builderOptions: QueryBuilderOptions;
  builderOptionsDispatch: React.Dispatch<BuilderOptionsReducerAction>;
  datasource: Datasource;
  generatedSql: string;
  minInterval?: string;
  range?: TimeRange;
  /** The last run of the panel or Explore pane, once one has reported. */
  lastRun?: LastRun;
  onQueryChange?: (builderOptions: QueryBuilderOptions) => void;
  onEditAsSql?: (builderOptions: QueryBuilderOptions) => void;
  onMinIntervalChange?: (minInterval: string) => void;
  onRunQuery?: () => void;
}

export const QueryBuilder = (props: QueryBuilderProps) => {
  const {
    app,
    datasource,
    builderOptions,
    builderOptionsDispatch,
    generatedSql,
    minInterval,
    range,
    lastRun,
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

  // Metrics use their own editor: a metric picker over all metric tables instead of one table's
  // columns. Classic queries authored before the switch to the metrics signal stay in the classic
  // builder, like logs and traces queries do. A metrics query always opens in the metrics editor,
  // also on a data source in classic mode (carried over in Explore, or after a mode change), since
  // the classic builder cannot edit what its SQL does.
  const isMetricsSource = singleTableMode && signalType === 'metrics';
  if (builderOptions.metric || (isMetricsSource && isMetricsEditorQuery(builderOptions))) {
    return (
      <MetricsQueryEditor
        app={app}
        datasource={datasource}
        builderOptions={builderOptions}
        builderOptionsDispatch={builderOptionsDispatch}
        generatedSql={generatedSql}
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
    // Switching data sources in Explore keeps the query when both use this plugin, so a query
    // built for another data source lands here. Explore queries are not saved, so convert it
    // for this data source instead of showing it in the classic builder.
    const isCarriedOver = shouldConvertCarriedOverQuery(builderOptions, datasource, signalType, app);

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
          isExplore={app === CoreApp.Explore}
          lastRun={lastRun}
          onQueryChange={onQueryChange}
          onEditAsSql={onEditAsSql}
          onMinIntervalChange={onMinIntervalChange}
          onRunQuery={onRunQuery}
        />
      );
    }
  }

  return (
    <div data-testid="query-editor-section-builder">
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
  isExplore: boolean;
  /** The last run of the panel or Explore pane, once one has reported. */
  lastRun?: LastRun;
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
    isExplore,
    lastRun,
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
  const lastRunRef = useRef(lastRun);
  const locationOptions = needsInitialization ? baseDefaults : builderOptions;
  const allColumns = useColumns(datasource, locationOptions.database, locationOptions.table);
  const tableColumnNames = useMemo(() => allColumns.map((column) => column.name), [allColumns]);

  useEffect(() => {
    onQueryChangeRef.current = onQueryChange;
    onRunQueryRef.current = onRunQuery;
    lastRunRef.current = lastRun;
  }, [onQueryChange, onRunQuery, lastRun]);

  // Converting a carried-over query checks its filters against this table's columns. They are
  // fetched here rather than read from useColumns, which swallows a failed fetch and never
  // settles. A failed fetch converts with no columns, so only fitting role filters are kept.
  const { database: targetDatabase, table: targetTable } = baseDefaults;
  useEffect(() => {
    if (!isCarriedOver) {
      return;
    }

    let cancelled = false;
    const convert = (columns: readonly TableColumn[]) => {
      if (cancelled) {
        return;
      }
      const defaults = buildCompactQueryDefaults(datasource, signalType, '', columns);
      // The converted query belongs to this data source now.
      const nextOptions = withDatasourceUid(convertCarriedOverQuery(builderOptions, defaults, columns), datasource.uid);
      builderOptionsDispatch(setAllOptions(nextOptions));
      onQueryChangeRef.current?.(nextOptions);
      // Grafana already ran the carried-over query against this data source when the user
      // switched, so the results below belong to the other data source's table. Run again.
      onRunQueryRef.current?.();
    };

    const columnsRequest = targetTable
      ? datasource.getColumnsCached(targetDatabase, targetTable)
      : Promise.resolve<TableColumn[]>([]);
    columnsRequest.then(convert, () => convert([]));
    return () => {
      cancelled = true;
    };
  }, [builderOptions, builderOptionsDispatch, datasource, isCarriedOver, signalType, targetDatabase, targetTable]);

  // A fresh Explore pane runs the defaults built before the table's columns arrive, and those cannot
  // use the columns yet: the "auto (latest)" OTel schema falls back to the newest one, which filters
  // on the wrong time column of an older table, and without configured roles a non-OTel table has no
  // Time, Message or Level column until the name heuristics below fill them. The SQL of that early
  // query is kept while the columns are missing. When the column-based defaults change the query in
  // Explore, the query runs again once they are applied if the pane may have run the early SQL: its
  // last run ran it, or has not reported what it ran. Otherwise the query waits for the user.
  const sqlBeforeColumns = useRef<string>();
  const rerunUnlessSql = useRef<string>();
  // Declared before the Effects that dispatch the column-based defaults, so it reads builderOptions
  // in the render after they are applied, never in the commit that dispatches them.
  useEffect(() => {
    const sqlBefore = rerunUnlessSql.current;
    if (sqlBefore === undefined) {
      return;
    }
    rerunUnlessSql.current = undefined;
    const lastRun = lastRunRef.current;
    const mayHaveRunEarlySql =
      lastRun?.status === 'started' || (lastRun?.status === 'ran' && lastRun.sql === sqlBefore);
    if (isExplore && mayHaveRunEarlySql && generateSql(builderOptions) !== sqlBefore) {
      onQueryChangeRef.current?.(builderOptions);
      onRunQueryRef.current?.();
    }
  }, [builderOptions, isExplore]);
  useEffect(() => {
    if (!needsInitialization || isCarriedOver) {
      sqlBeforeColumns.current = undefined;
    } else if (tableColumnNames.length === 0) {
      sqlBeforeColumns.current = generateSql(builderOptions);
    }
  }, [builderOptions, isCarriedOver, needsInitialization, tableColumnNames.length]);
  // The name heuristics below fill roles only once the columns are known, so a fill made while the
  // early query's SQL is kept is one of the column-based defaults.
  const dispatchColumnDefaults = useCallback(
    (action: BuilderOptionsReducerAction) => {
      if (sqlBeforeColumns.current !== undefined) {
        rerunUnlessSql.current = sqlBeforeColumns.current;
      }
      builderOptionsDispatch(action);
    },
    [builderOptionsDispatch]
  );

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
      if (tableColumnNames.length > 0 && sqlBeforeColumns.current !== undefined) {
        rerunUnlessSql.current = sqlBeforeColumns.current;
      }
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
    dispatchColumnDefaults
  );
  useDefaultLogColumnsByName(
    signalType === 'logs' ? allColumns : [],
    activeOptions.table,
    needsInitialization,
    getColumnByHint(activeOptions, ColumnHint.LogMessage),
    getColumnByHint(activeOptions, ColumnHint.LogLevel),
    activeOptions.meta?.otelEnabled || false,
    dispatchColumnDefaults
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
