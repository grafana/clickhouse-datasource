import React, { useCallback, useMemo } from 'react';
import {
  CustomVariableSupport,
  DataQueryRequest,
  DataQueryResponse,
  FieldType,
  MetricFindValue,
  QueryEditorProps,
  toDataFrame,
} from '@grafana/data';
import { InlineField, InlineFormLabel, Select, TextArea } from '@grafana/ui';
import { Observable, from, of } from 'rxjs';
import { SchemaPicker, SchemaPickerLevel, SchemaPickerValue } from 'components/queryBuilder/SchemaPicker';
import { CHConfig } from 'types/config';
import { CHQuery } from 'types/sql';
import { escapeIdentifier } from './sqlGenerator';
import { Datasource, escapeCHStringLiteral } from './CHDatasource';
import { getMetricLabelValuesVariableSql, getMetricNamesVariableSql } from './metrics';
import { MetricVariableEditor, MetricVariableFields } from 'components/queryBuilder/metrics/MetricVariableEditor';

/**
 * Variable query types. Each one renders a different combination of pickers and
 * generates a default SQL query that the user can edit before saving.
 */
export type CHVariableQueryType =
  'sql' | 'databases' | 'tables' | 'columns' | 'columnValues' | 'metricNames' | 'metricLabelValues';

/** Variable query model. Persisted as part of the dashboard JSON. */
export interface CHVariableQuery {
  refId: string;
  queryType: CHVariableQueryType;
  rawSql?: string;
  database?: string;
  table?: string;
  column?: string;
  /** Key inside a `Map(...)` column. Only meaningful when `columnIsMap` is true. */
  mapKey?: string;
  /** Captured at pick time so the runtime path doesn't need to refetch the column type. */
  columnIsMap?: boolean;
  /** Fields of the metric variable types, see MetricVariableFields. */
  metricName?: MetricVariableFields['metricName'];
  metricType?: MetricVariableFields['metricType'];
  metricLabel?: MetricVariableFields['metricLabel'];
  metricFilters?: MetricVariableFields['metricFilters'];
  metricTables?: MetricVariableFields['metricTables'];
  jsonAttributes?: MetricVariableFields['jsonAttributes'];
}

const VARIABLE_TYPE_OPTIONS: Array<{ label: string; value: CHVariableQueryType; description?: string }> = [
  { label: 'Custom SQL', value: 'sql', description: 'Write any SQL query, same as before' },
  { label: 'List databases', value: 'databases', description: 'All databases on the server' },
  { label: 'List tables', value: 'tables', description: 'Tables inside a database' },
  { label: 'List columns', value: 'columns', description: 'Columns inside a table' },
  { label: 'Column values', value: 'columnValues', description: 'Distinct values of a column or Map key' },
];

/** Variable types of data sources in single source mode for metrics. */
const METRIC_VARIABLE_TYPE_OPTIONS: Array<{ label: string; value: CHVariableQueryType; description?: string }> = [
  { label: 'Label values', value: 'metricLabelValues', description: 'Values of a metric label, like label_values()' },
  { label: 'Metric names', value: 'metricNames', description: 'Names of the OTel metrics' },
];

const isMetricVariableType = (queryType: CHVariableQueryType): queryType is MetricVariableFields['queryType'] =>
  queryType === 'metricNames' || queryType === 'metricLabelValues';

/** Returns the SchemaPicker depth for a query type, or null when no picker is needed. */
export function pickerLevelFor(queryType: CHVariableQueryType): SchemaPickerLevel | null {
  switch (queryType) {
    case 'tables':
      return 'database';
    case 'columns':
      return 'table';
    case 'columnValues':
      return 'mapKey';
    default:
      return null;
  }
}

/**
 * Generate the default SQL for a variable query. Pure function so the editor
 * preview and the unit tests use the same source of truth. At run time the
 * variable resolver only reads `rawSql`, so any manual edits to the SQL field
 * always win.
 */
export function generateVariableSql(query: CHVariableQuery, defaultDatabase: string): string {
  const db = query.database || defaultDatabase || '';
  switch (query.queryType) {
    case 'databases':
      return 'SELECT name FROM system.databases ORDER BY name';
    case 'tables':
      return db
        ? `SELECT name FROM system.tables WHERE database = '${escapeCHStringLiteral(db)}' ORDER BY name`
        : 'SELECT name FROM system.tables ORDER BY name';
    case 'columns':
      if (!db || !query.table) {
        return '';
      }
      return `SELECT name FROM system.columns WHERE database = '${escapeCHStringLiteral(db)}' AND table = '${escapeCHStringLiteral(query.table)}' ORDER BY name`;
    case 'columnValues': {
      if (!db || !query.table || !query.column) {
        return '';
      }
      const column = escapeIdentifier(query.column);
      if (query.columnIsMap && query.mapKey) {
        // Map subscript on a missing key returns the value type's default
        // (e.g. '' for String), never NULL, so an IS NOT NULL guard would be a
        // no-op and add a spurious empty entry. Guard with mapContains instead.
        const mapKey = `'${escapeCHStringLiteral(query.mapKey)}'`;
        return `SELECT DISTINCT ${column}[${mapKey}] AS value FROM ${escapeIdentifier(db)}.${escapeIdentifier(query.table)} WHERE mapContains(${column}, ${mapKey}) ORDER BY value LIMIT 1000`;
      }
      return `SELECT DISTINCT ${column} AS value FROM ${escapeIdentifier(db)}.${escapeIdentifier(query.table)} WHERE ${column} IS NOT NULL ORDER BY value LIMIT 1000`;
    }
    case 'metricNames':
      return getMetricNamesVariableSql(db, query.metricTables || []);
    case 'metricLabelValues':
      return query.metricLabel
        ? getMetricLabelValuesVariableSql(db, query.metricTables || [], query.metricLabel, {
            metricName: query.metricName,
            filters: query.metricFilters,
            jsonAttributes: query.jsonAttributes,
          })
        : '';
    case 'sql':
    default:
      return query.rawSql || '';
  }
}

type EditorProps = QueryEditorProps<Datasource, CHQuery, CHConfig, CHVariableQuery>;

export const VariableQueryEditor = (props: EditorProps) => {
  const { query, onChange, datasource } = props;
  // A saved variable query can be a legacy plain string instead of a
  // CHVariableQuery object; treat that as the raw SQL.
  const legacyRawSql = typeof query === 'string' ? query : undefined;
  const safeQuery: CHVariableQuery = useMemo(
    () => ({
      refId: query?.refId || 'var',
      queryType: query?.queryType || 'sql',
      rawSql: legacyRawSql ?? query?.rawSql,
      database: query?.database,
      table: query?.table,
      column: query?.column,
      mapKey: query?.mapKey,
      columnIsMap: query?.columnIsMap,
      metricName: query?.metricName,
      metricType: query?.metricType,
      metricLabel: query?.metricLabel,
      metricFilters: query?.metricFilters,
      metricTables: query?.metricTables,
      jsonAttributes: query?.jsonAttributes,
    }),
    [
      legacyRawSql,
      query?.refId,
      query?.queryType,
      query?.rawSql,
      query?.database,
      query?.table,
      query?.column,
      query?.mapKey,
      query?.columnIsMap,
      query?.metricName,
      query?.metricType,
      query?.metricLabel,
      query?.metricFilters,
      query?.metricTables,
      query?.jsonAttributes,
    ]
  );

  const isMetricsSource = datasource.isSingleTableMode() && datasource.getSignalType() === 'metrics';
  const defaultDatabase =
    (isMetricsSource ? datasource.getDefaultMetricsDatabase() : datasource.getDefaultDatabase()) || '';
  const pickerLevel = pickerLevelFor(safeQuery.queryType);
  const typeOptions = isMetricsSource
    ? [...METRIC_VARIABLE_TYPE_OPTIONS, ...VARIABLE_TYPE_OPTIONS]
    : VARIABLE_TYPE_OPTIONS;

  const onMetricChange = useCallback(
    (changes: Partial<MetricVariableFields>) => {
      const next: CHVariableQuery = { ...safeQuery, ...changes };
      next.rawSql = generateVariableSql(next, defaultDatabase);
      onChange(next);
    },
    [defaultDatabase, onChange, safeQuery]
  );

  const onTypeChange = useCallback(
    (queryType: CHVariableQueryType) => {
      const next: CHVariableQuery = { ...safeQuery, queryType };
      next.rawSql = generateVariableSql(next, defaultDatabase);
      onChange(next);
    },
    [defaultDatabase, onChange, safeQuery]
  );

  const onPickerChange = useCallback(
    (picked: SchemaPickerValue) => {
      const next: CHVariableQuery = {
        ...safeQuery,
        database: picked.database || '',
        table: picked.table || '',
        column: picked.column || '',
        mapKey: picked.mapKey || '',
        // SchemaPicker already knows the column type from the data it fetched
        // for the column dropdown, so reuse its flag instead of refetching the
        // column metadata here.
        columnIsMap: picked.isMapColumn ?? false,
      };
      next.rawSql = generateVariableSql(next, defaultDatabase);
      onChange(next);
    },
    [defaultDatabase, onChange, safeQuery]
  );

  const onSqlChange = useCallback(
    (rawSql: string) => {
      onChange({ ...safeQuery, rawSql });
    },
    [onChange, safeQuery]
  );

  const pickerValue: SchemaPickerValue = useMemo(
    () => ({
      database: safeQuery.database || '',
      table: safeQuery.table || '',
      column: safeQuery.column || '',
      mapKey: safeQuery.mapKey || '',
    }),
    [safeQuery.database, safeQuery.table, safeQuery.column, safeQuery.mapKey]
  );

  return (
    <div>
      <InlineField
        label={
          <InlineFormLabel
            width={10}
            className="query-keyword"
            tooltip="Pick a guided variable type, or keep Custom SQL to write your own query."
          >
            Variable type
          </InlineFormLabel>
        }
      >
        <Select
          width={40}
          options={typeOptions}
          value={safeQuery.queryType}
          onChange={(v) => onTypeChange((v.value as CHVariableQueryType) || 'sql')}
          aria-label="Variable type"
        />
      </InlineField>

      {isMetricVariableType(safeQuery.queryType) && (
        <MetricVariableEditor
          datasource={datasource}
          query={{ ...safeQuery, queryType: safeQuery.queryType }}
          onChange={onMetricChange}
        />
      )}

      {pickerLevel && (
        <SchemaPicker datasource={datasource} value={pickerValue} onChange={onPickerChange} level={pickerLevel} />
      )}

      <InlineField
        label={
          <InlineFormLabel
            width={10}
            className="query-keyword"
            tooltip="Generated SQL. You can edit it; the runtime variable resolver uses this exact query."
          >
            SQL Query
          </InlineFormLabel>
        }
        grow
        shrink
      >
        <TextArea
          rows={3}
          value={safeQuery.rawSql || ''}
          onChange={(e) => onSqlChange(e.currentTarget.value)}
          placeholder="SELECT DISTINCT column FROM database.table"
          aria-label="SQL Query"
        />
      </InlineField>
    </div>
  );
};

/**
 * Coerce a metric-find value into a string for a template variable option,
 * preserving null/undefined as null (not the literal string "null"). Variable
 * options are always strings, so this keeps the emitted DataFrame fields
 * string-typed whether the query returned numbers or numeric-looking strings.
 */
function toVariableString(value: unknown): string | null {
  return value == null ? null : String(value);
}

/**
 * CustomVariableSupport binding. Registers the guided editor and runs the
 * resolved `rawSql` through the existing `metricFindQuery` path so all the
 * macro expansion (template variables, time filter, ad-hoc filters) stays in
 * one place.
 */
export class CHVariableSupport extends CustomVariableSupport<Datasource, CHVariableQuery> {
  constructor(private readonly datasource: Datasource) {
    super();
  }

  editor = VariableQueryEditor;

  query(request: DataQueryRequest<CHVariableQuery>): Observable<DataQueryResponse> {
    const target = request.targets[0];
    // A saved variable query can be a legacy plain string instead of a
    // CHVariableQuery object, so accept both shapes.
    const rawSql = typeof target === 'string' ? target : target?.rawSql;
    if (!rawSql) {
      return of({ data: [] });
    }
    // Pass rawSql as a string. metricFindQuery accepts (CHQuery | string) and
    // wraps a string into a minimal SQL-mode CHQuery internally; that keeps
    // pluginVersion / refId concerns where they already live. Forward
    // scopedVars so scoped variables and __searchFilter resolve inside
    // variable queries (they reach applyTemplateVariables via runQuery).
    // __searchFilter is only set once the user types in the dropdown, so
    // default it to an empty string; otherwise the macro would stay in the
    // SQL as literal text. The value is escaped for a string literal by
    // formatVariableValue when the query is interpolated, so it is not
    // escaped here.
    const typed = request.scopedVars?.__searchFilter?.value;
    const searchFilter = typeof typed === 'string' ? typed : '';
    const scopedVars = { ...request.scopedVars, __searchFilter: { text: searchFilter, value: searchFilter } };
    const promise = this.datasource
      .metricFindQuery(rawSql, { range: request.range, scopedVars })
      .then((values: MetricFindValue[]) => ({
        // Emit text and value separately so a `SELECT value, label` query
        // substitutes the value while displaying the label. Fall back to text
        // when the query returns a single column. Force string typing:
        // metricFindQuery yields raw column values (numbers, or numeric-looking
        // strings like toString(toUnixTimestamp(...))), and an untyped
        // toDataFrame would guess FieldType.number, which makes Grafana's
        // toMetricFindValues fail to resolve the variable.
        data: [
          toDataFrame({
            fields: [
              { name: 'text', type: FieldType.string, values: values.map((v) => toVariableString(v.text)) },
              { name: 'value', type: FieldType.string, values: values.map((v) => toVariableString(v.value ?? v.text)) },
            ],
          }),
        ],
      }));
    return from(promise);
  }
}
