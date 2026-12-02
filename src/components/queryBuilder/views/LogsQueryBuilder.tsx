import React, { useMemo, useState } from 'react';
import { ColumnsEditor } from '../ColumnsEditor';
import { Filter, OrderBy, QueryBuilderOptions, SelectedColumn, ColumnHint } from 'types/queryBuilder';
import { NoLogColumnsNotice, hasNoLogColumns } from '../NoLogColumnsNotice';
import { ColumnRolesHelp } from '../ColumnRolesHelp';
import { ColumnSelect } from '../ColumnSelect';
import { OtelVersionSelect } from '../OtelVersionSelect';
import { OrderByEditor, getOrderByOptions } from '../OrderByEditor';
import { LimitEditor } from '../LimitEditor';
import { FiltersEditor } from '../FilterEditor';
import allLabels from 'labels';
import { getColumnByHint } from 'data/sqlGenerator';
import { columnFilterDateTime, columnFilterString } from 'data/columnFilters';
import { Datasource } from 'data/CHDatasource';
import { useBuilderOptionChanges } from 'hooks/useBuilderOptionChanges';
import { Alert, Button, InlineField, InlineFieldRow, InlineFormLabel, Input, Stack } from '@grafana/ui';
import useColumns from 'hooks/useColumns';
import useFitQueryToTable from 'hooks/useFitQueryToTable';
import {
  BuilderOptionsReducerAction,
  mergeColumns,
  setOptions,
  setOtelEnabled,
  setOtelVersion,
} from 'hooks/useBuilderOptionsState';
import useIsNewQuery from 'hooks/useIsNewQuery';
import {
  useDefaultFilters,
  useDefaultLogColumnsByName,
  useBackfillLogColumnTypes,
  useDefaultTimeColumn,
  useLogDefaultsOnMount,
  useOtelColumns,
} from './logsQueryBuilderHooks';
import { styles } from 'styles';
import { Components as allSelectors } from 'selectors';

interface LogsQueryBuilderProps {
  datasource: Datasource;
  builderOptions: QueryBuilderOptions;
  builderOptionsDispatch: React.Dispatch<BuilderOptionsReducerAction>;
  /** The `sourceKey` of the last database or table picked in the dropdowns (see `useFitQueryToTable`). */
  pickedSource?: string;
}

interface LogsQueryBuilderState {
  otelEnabled: boolean;
  otelVersion: string;
  selectedColumns: SelectedColumn[];
  timeColumn?: SelectedColumn;
  logLevelColumn?: SelectedColumn;
  messageColumn?: SelectedColumn;
  orderBy: OrderBy[];
  limit: number;
  filters: Filter[];
  logMessageLike: string;
}

export const LogsQueryBuilder = (props: LogsQueryBuilderProps) => {
  const { datasource, builderOptions, builderOptionsDispatch } = props;
  const labels = allLabels.components.LogsQueryBuilder;
  const allColumns = useColumns(datasource, builderOptions.database, builderOptions.table);
  useFitQueryToTable(
    allColumns,
    builderOptions.database,
    builderOptions.table,
    props.pickedSource,
    builderOptionsDispatch
  );
  const isNewQuery = useIsNewQuery(builderOptions);
  const builderState: LogsQueryBuilderState = useMemo(
    () => ({
      otelEnabled: builderOptions.meta?.otelEnabled || false,
      otelVersion: builderOptions.meta?.otelVersion || '',
      timeColumn: getColumnByHint(builderOptions, ColumnHint.Time),
      logLevelColumn: getColumnByHint(builderOptions, ColumnHint.LogLevel),
      messageColumn: getColumnByHint(builderOptions, ColumnHint.LogMessage),
      selectedColumns:
        builderOptions.columns?.filter(
          (c) =>
            // Only select columns that don't have their own box
            c.hint !== ColumnHint.Time && c.hint !== ColumnHint.LogLevel && c.hint !== ColumnHint.LogMessage
        ) || [],
      // liveView: builderOptions.meta?.liveView || false,
      filters: builderOptions.filters || [],
      orderBy: builderOptions.orderBy || [],
      limit: builderOptions.limit || 0,
      logMessageLike: builderOptions.meta?.logMessageLike || '',
    }),
    [builderOptions]
  );
  const [showConfigWarning, setConfigWarningOpen] = useState(
    datasource.getDefaultLogsColumns().size === 0 && builderOptions.columns?.length === 0
  );

  const onOptionChange = useBuilderOptionChanges<LogsQueryBuilderState>((next) => {
    const nextColumns = next.selectedColumns.slice();
    if (next.timeColumn) {
      nextColumns.push(next.timeColumn);
    }
    if (next.logLevelColumn) {
      nextColumns.push(next.logLevelColumn);
    }
    if (next.messageColumn) {
      nextColumns.push(next.messageColumn);
    }

    builderOptionsDispatch(
      setOptions({
        columns: nextColumns,
        filters: next.filters,
        orderBy: next.orderBy,
        limit: next.limit,
        meta: {
          logMessageLike: next.logMessageLike,
        },
      })
    );
  }, builderState);

  useLogDefaultsOnMount(datasource, isNewQuery, builderOptions, builderOptionsDispatch, allColumns);
  useOtelColumns(
    datasource,
    allColumns,
    builderState.otelEnabled,
    builderState.otelVersion,
    builderOptionsDispatch,
    builderOptions.database,
    builderOptions.table
  );
  useBackfillLogColumnTypes(allColumns, builderOptions.columns, builderOptionsDispatch);
  useDefaultTimeColumn(
    datasource,
    allColumns,
    builderOptions.table,
    builderState.timeColumn,
    builderState.otelEnabled,
    builderOptionsDispatch
  );
  useDefaultLogColumnsByName(
    allColumns,
    builderOptions.table,
    isNewQuery,
    builderState.messageColumn,
    builderState.logLevelColumn,
    builderState.otelEnabled,
    builderOptionsDispatch
  );
  useDefaultFilters(builderOptions.table, isNewQuery, builderOptionsDispatch);

  const configWarning = showConfigWarning && (
    <Alert title="" severity="warning" buttonContent="Close" onRemove={() => setConfigWarningOpen(false)}>
      <Stack direction="column">
        <div>
          {'To speed up your query building, enter your default logs configuration in your '}
          <a
            style={{ textDecoration: 'underline' }}
            href={`/connections/datasources/edit/${encodeURIComponent(datasource.uid)}#logs-config`}
          >
            ClickHouse Data Source settings
          </a>
        </div>
      </Stack>
    </Alert>
  );

  return (
    <div>
      {configWarning}
      {hasNoLogColumns(builderOptions, allColumns) && (
        <NoLogColumnsNotice datasourceUid={datasource.uid} table={builderOptions.table} />
      )}
      <OtelVersionSelect
        enabled={builderState.otelEnabled}
        onEnabledChange={(e) => builderOptionsDispatch(setOtelEnabled(e))}
        selectedVersion={builderState.otelVersion}
        onVersionChange={(v) => builderOptionsDispatch(setOtelVersion(v))}
      />
      <ColumnRolesHelp
        text={labels.columnsHelp.text}
        linkText={labels.columnsHelp.linkText}
        href={labels.columnsHelp.href}
        testIdWrapper={allSelectors.QueryBuilder.LogsQueryBuilder.columnRolesHelp}
        testIdLink={allSelectors.QueryBuilder.LogsQueryBuilder.columnRolesHelpLink}
      />
      <ColumnsEditor
        allColumns={allColumns}
        selectedColumns={builderState.selectedColumns}
        onSelectedColumnsChange={onOptionChange('selectedColumns')}
        showAddAllOption
        onAddAllColumns={(toAdd) => builderOptionsDispatch(mergeColumns(toAdd))}
      />
      <InlineFieldRow>
        <ColumnSelect
          disabled={builderState.otelEnabled}
          allColumns={allColumns}
          selectedColumn={builderState.timeColumn}
          invalid={!builderState.timeColumn}
          onColumnChange={onOptionChange('timeColumn')}
          columnFilterFn={columnFilterDateTime}
          columnHint={ColumnHint.Time}
          label={labels.logTimeColumn.label}
          tooltip={labels.logTimeColumn.tooltip}
        />
        <ColumnSelect
          disabled={builderState.otelEnabled}
          allColumns={allColumns}
          selectedColumn={builderState.logLevelColumn}
          invalid={!builderState.logLevelColumn}
          onColumnChange={onOptionChange('logLevelColumn')}
          columnFilterFn={columnFilterString}
          columnHint={ColumnHint.LogLevel}
          label={labels.logLevelColumn.label}
          tooltip={labels.logLevelColumn.tooltip}
          inline
        />
      </InlineFieldRow>
      <InlineFieldRow>
        <ColumnSelect
          disabled={builderState.otelEnabled}
          allColumns={allColumns}
          selectedColumn={builderState.messageColumn}
          invalid={!builderState.messageColumn}
          onColumnChange={onOptionChange('messageColumn')}
          columnFilterFn={columnFilterString}
          columnHint={ColumnHint.LogMessage}
          label={labels.logMessageColumn.label}
          tooltip={labels.logMessageColumn.tooltip}
        />
      </InlineFieldRow>
      <OrderByEditor
        orderByOptions={getOrderByOptions(builderOptions, allColumns)}
        orderBy={builderState.orderBy}
        onOrderByChange={onOptionChange('orderBy')}
      />
      <LimitEditor limit={builderState.limit} onLimitChange={onOptionChange('limit')} />
      <FiltersEditor
        filters={builderState.filters}
        onFiltersChange={onOptionChange('filters')}
        allColumns={allColumns}
        datasource={datasource}
        database={builderOptions.database}
        table={builderOptions.table}
        columns={builderOptions.columns}
      />
      <LogMessageLikeInput logMessageLike={builderState.logMessageLike} onChange={onOptionChange('logMessageLike')} />
    </div>
  );
};

interface LogMessageLikeInputProps {
  logMessageLike: string;
  onChange: (logMessageLike: string) => void;
}

const LogMessageLikeInput = (props: LogMessageLikeInputProps) => {
  const { logMessageLike, onChange } = props;
  const [input, setInput] = useState<string>(logMessageLike);
  const [prevLogMessageLike, setPrevLogMessageLike] = useState(logMessageLike);
  if (logMessageLike !== prevLogMessageLike) {
    setPrevLogMessageLike(logMessageLike);
    setInput(logMessageLike);
  }
  const { label, tooltip, clearButton } = allLabels.components.LogsQueryBuilder.logMessageFilter;

  return (
    <InlineFieldRow>
      <InlineField
        label={
          <InlineFormLabel width={8} className="query-keyword" tooltip={tooltip}>
            {label}
          </InlineFormLabel>
        }
        shrink
      >
        <Input
          width={200}
          value={input}
          type="string"
          onChange={(e) => setInput(e.currentTarget.value)}
          onBlur={() => onChange(input)}
        />
      </InlineField>
      {logMessageLike && (
        <Button
          data-testid={allSelectors.QueryBuilder.LogsQueryBuilder.LogMessageLikeInput.input}
          variant="secondary"
          size="md"
          onClick={() => onChange('')}
          className={styles.Common.smallBtn}
          tooltip={allLabels.components.expandBuilderButton.tooltip}
        >
          {clearButton}
        </Button>
      )}
    </InlineFieldRow>
  );
};
