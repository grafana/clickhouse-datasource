import {
  arrayToDataFrame,
  CoreApp,
  DataFrame,
  DataQueryRequest,
  DataQueryResponse,
  dateTime,
  Field,
  FieldType,
  LoadingState,
  QueryResultMetaNotice,
  ScopedVars,
  SupplementaryQueryType,
  TimeRange,
  toDataFrame,
  TypedVariableModel,
} from '@grafana/data';
import { DataSourceWithBackend, HealthCheckError, HealthStatus } from '@grafana/runtime';
import { DataQuery } from '@grafana/schema';
import { mockDatasource } from '__mocks__/datasource';
import { cloneDeep } from 'lodash';
import { lastValueFrom, Observable, of, Subject, throwError } from 'rxjs';
import {
  BuilderMode,
  ColumnHint,
  Filter,
  FilterOperator,
  MetricFunction,
  MetricSeriesAggregation,
  MetricType,
  OrderByDirection,
  QueryBuilderOptions,
  QueryType,
  TableColumn,
} from 'types/queryBuilder';
import { CHBuilderQuery, CHQuery, CHSqlQuery, EditorType } from 'types/sql';
import { AdHocFilter } from './adHocFilter';
import { Datasource } from './CHDatasource';
import * as logs from './logs';
import { generateSql } from './sqlGenerator';

jest.mock('./logs', () => ({
  // Default to a plausible clause: the generator dereferences it, so a bare jest.fn()
  // returning undefined would make every volume query throw rather than build.
  getTimeFieldRoundingClause: jest.fn(() => 'toStartOfInterval("created_at", INTERVAL 1 DAY)'),
  getIntervalInfo: jest.fn(),
  getTimeFieldRoundingInterval: jest.requireActual('./logs').getTimeFieldRoundingInterval,
  queryLogsVolume: jest.fn(),
  TIME_FIELD_ALIAS: jest.requireActual('./logs').TIME_FIELD_ALIAS,
  DEFAULT_LOGS_ALIAS: jest.requireActual('./logs').DEFAULT_LOGS_ALIAS,
  LOG_LEVEL_TO_IN_CLAUSE: jest.requireActual('./logs').LOG_LEVEL_TO_IN_CLAUSE,
  buildLogLevelAggregateExpressions: jest.requireActual('./logs').buildLogLevelAggregateExpressions,
}));

interface InstanceConfig {
  queryResponse: {} | [];
}

const templateSrvMock: {
  replace: jest.Mock;
  getVariables: jest.Mock;
  getAdhocFilters: jest.Mock;
  /** The dashboard time range. */
  timeRange?: Pick<TimeRange, 'from' | 'to'>;
} = { replace: jest.fn(), getVariables: jest.fn(), getAdhocFilters: jest.fn() };
// noinspection JSUnusedGlobalSymbols
jest.mock('@grafana/runtime', () => ({
  ...(jest.requireActual('@grafana/runtime') as unknown as object),
  getTemplateSrv: () => templateSrvMock,
  reportInteraction: jest.fn(),
}));

const createInstance = ({ queryResponse }: Partial<InstanceConfig> = {}) => {
  const instance = cloneDeep(mockDatasource);
  jest.spyOn(instance, 'query').mockImplementation((_request) => of({ data: [toDataFrame(queryResponse ?? [])] }));
  return instance;
};

describe('ClickHouseDatasource', () => {
  describe('single-table configuration mode', () => {
    it('defaults to classic mode when configMode and signalType are unset', () => {
      const ds = createInstance({});

      expect(ds.getSignalType()).toBeUndefined();
      expect(ds.getConfigMode()).toBe('classic');
      expect(ds.isSingleTableMode()).toBe(false);
    });

    it('uses explicit configMode and signalType', () => {
      const ds = createInstance({});
      ds.settings.jsonData.configMode = 'single-table';
      ds.settings.jsonData.signalType = 'logs';

      expect(ds.getSignalType()).toBe('logs');
      expect(ds.getConfigMode()).toBe('single-table');
      expect(ds.isSingleTableMode()).toBe(true);
    });

    it('infers single-table mode from legacy signalType', () => {
      const ds = createInstance({});
      ds.settings.jsonData.signalType = 'traces';

      expect(ds.getSignalType()).toBe('traces');
      expect(ds.getConfigMode()).toBe('single-table');
      expect(ds.isSingleTableMode()).toBe(true);
    });

    it('does not enter single-table mode without a signal type', () => {
      const ds = createInstance({});
      ds.settings.jsonData.configMode = 'single-table';

      expect(ds.getConfigMode()).toBe('single-table');
      expect(ds.isSingleTableMode()).toBe(false);
    });
  });

  describe('resolveLinkTable', () => {
    const resolveWith = (values: Record<string, string>) =>
      jest.spyOn(templateSrvMock, 'replace').mockImplementation((v: string) => values[v] ?? v);

    it('returns undefined when the variable is not defined', () => {
      const ds = createInstance({});
      resolveWith({});
      expect(ds.resolveLinkTable('traces')).toBeUndefined();
    });

    it('splits a db.table value', () => {
      const ds = createInstance({});
      resolveWith({ $clickhouse_link_logs_table: 'obs_staging.otel_logs' });
      expect(ds.resolveLinkTable('logs')).toEqual({ database: 'obs_staging', table: 'otel_logs' });
    });

    it('keeps the configured default table for a bare database', () => {
      const ds = createInstance({});
      ds.settings.jsonData.traces = { defaultTable: 'otel_traces' };
      resolveWith({ $clickhouse_link_traces_table: 'obs_staging' });
      expect(ds.resolveLinkTable('traces')).toEqual({ database: 'obs_staging', table: 'otel_traces' });
    });

    it('returns undefined for a bare database without the signal default table', () => {
      const ds = createInstance({});
      ds.settings.jsonData.defaultTable = 'bar';
      ds.settings.jsonData.traces = {};
      resolveWith({ $clickhouse_link_traces_table: 'obs_staging' });
      expect(ds.resolveLinkTable('traces')).toBeUndefined();
    });

    it('expands variables nested in the value', () => {
      const ds = createInstance({});
      resolveWith({
        $clickhouse_link_traces_table: '${database}.otel_traces',
        '${database}.otel_traces': 'obs_dev.otel_traces',
      });
      expect(ds.resolveLinkTable('traces')).toEqual({ database: 'obs_dev', table: 'otel_traces' });
    });

    it('returns undefined when a nested variable is not defined', () => {
      const ds = createInstance({});
      resolveWith({ $clickhouse_link_traces_table: '${database}.otel_traces' });
      expect(ds.resolveLinkTable('traces')).toBeUndefined();
    });

    it('keeps the first value of a multi-value variable', () => {
      const ds = createInstance({});
      jest
        .spyOn(templateSrvMock, 'replace')
        .mockImplementation((v: string, _scoped: unknown, format: (value: unknown) => string) =>
          v === '$clickhouse_link_traces_table' ? format(['obs_dev', 'obs_prod']) : v
        );
      ds.settings.jsonData.traces = { defaultTable: 'otel_traces' };
      expect(ds.resolveLinkTable('traces')).toEqual({ database: 'obs_dev', table: 'otel_traces' });
    });

    it('resolves with the request scoped vars', () => {
      const ds = createInstance({});
      const replace = resolveWith({ $clickhouse_link_traces_table: 'db.t' });
      const scopedVars = { env: { text: 'db', value: 'db' } };
      ds.resolveLinkTable('traces', scopedVars);
      expect(replace).toHaveBeenCalledWith('$clickhouse_link_traces_table', scopedVars, expect.any(Function));
    });
  });

  describe('metricFindQuery', () => {
    it('fetches values', async () => {
      const mockedValues = [1, 100];
      const queryResponse = {
        fields: [{ name: 'field', type: 'number', values: mockedValues }],
      };
      const expectedValues = mockedValues.map((v) => ({ text: v, value: v }));
      const values = await createInstance({ queryResponse }).metricFindQuery('mock', {});
      expect(values).toEqual(expectedValues);
    });

    it('fetches name/value pairs', async () => {
      const mockedIds = [1, 2];
      const mockedValues = [100, 200];
      const queryResponse = {
        fields: [
          { name: 'id', type: 'number', values: mockedIds },
          { name: 'values', type: 'number', values: mockedValues },
        ],
      };
      const expectedValues = mockedValues.map((v, i) => ({ text: v, value: mockedIds[i] }));
      const values = await createInstance({ queryResponse }).metricFindQuery('mock', {});
      expect(values).toEqual(expectedValues);
    });

    it('forwards scopedVars from options to the query request', async () => {
      const queryResponse = {
        fields: [{ name: 'field', type: 'string', values: ['val1'] }],
      };
      const instance = createInstance({ queryResponse });
      const querySpy = jest.spyOn(instance, 'query');
      const scopedVars = { namespace: { text: 'prod', value: 'prod' } };

      await instance.metricFindQuery('SELECT 1', { scopedVars });

      expect(querySpy).toHaveBeenCalledWith(expect.objectContaining({ scopedVars }));
    });

    it('does not throw when SELECT version() returns no rows (#1061)', async () => {
      const instance = cloneDeep(mockDatasource);
      instance.adHocFiltersStatus = 0; // AdHocFilterStatus.none -> forces the CH version check
      const metricFrame = toDataFrame({ fields: [{ name: 'field', type: 'string', values: ['a'] }] });
      jest.spyOn(instance, 'query').mockImplementation((request) =>
        request.targets[0].rawSql === 'SELECT version()'
          ? of({ data: [toDataFrame([])] }) // empty version() response (transient / race)
          : of({ data: [metricFrame] })
      );

      await expect(instance.metricFindQuery('SELECT 1', {})).resolves.toEqual([{ text: 'a', value: 'a' }]);
    });
  });

  describe('applyTemplateVariables', () => {
    it('interpolates', async () => {
      const rawSql = 'foo';
      const spyOnReplace = jest.spyOn(templateSrvMock, 'replace').mockImplementation(() => rawSql);
      const query = { rawSql: 'select', editorType: EditorType.SQL } as CHQuery;
      const val = createInstance({}).applyTemplateVariables(query, {});
      expect(spyOnReplace).toHaveBeenCalled();
      expect(val).toEqual({ rawSql, editorType: EditorType.SQL });
    });
    it('raises $__interval to the per-query min interval', async () => {
      const spyOnReplace = jest.spyOn(templateSrvMock, 'replace').mockImplementation((x) => x);
      const query = { rawSql: 'select $__interval', editorType: EditorType.SQL, minInterval: '5m' } as CHQuery;
      const scoped = {
        __interval: { text: '30s', value: '30s' },
        __interval_ms: { text: '30000', value: 30000 },
      };

      createInstance({}).applyTemplateVariables(query, scoped);

      expect(spyOnReplace).toHaveBeenCalledWith(
        'select $__interval',
        {
          __interval: { text: '5m', value: '5m' },
          __interval_ms: { text: '300000', value: 300000 },
        },
        expect.any(Function)
      );
    });
    it('leaves $__interval alone without a per-query min interval', async () => {
      const spyOnReplace = jest.spyOn(templateSrvMock, 'replace').mockImplementation((x) => x);
      const query = { rawSql: 'select $__interval', editorType: EditorType.SQL } as CHQuery;
      const scoped = {
        __interval: { text: '30s', value: '30s' },
        __interval_ms: { text: '30000', value: 30000 },
      };

      createInstance({}).applyTemplateVariables(query, scoped);

      expect(spyOnReplace).toHaveBeenCalledWith('select $__interval', scoped, expect.any(Function));
    });
    it('should handle $__conditionalAll and not replace', async () => {
      const query = { rawSql: '$__conditionalAll(foo, $fieldVal)', editorType: EditorType.SQL } as CHQuery;
      const vars = [{ current: { value: `'val1', 'val2'` }, name: 'fieldVal' }] as TypedVariableModel[];
      const spyOnReplace = jest.spyOn(templateSrvMock, 'replace').mockImplementation((x) => x);
      const spyOnGetVars = jest.spyOn(templateSrvMock, 'getVariables').mockImplementation(() => vars);
      const val = createInstance({}).applyTemplateVariables(query, {});
      expect(spyOnReplace).toHaveBeenCalled();
      expect(spyOnGetVars).toHaveBeenCalled();
      expect(val).toEqual({ rawSql: `foo`, editorType: EditorType.SQL });
    });
    it('should handle $__conditionalAll and replace', async () => {
      const query = { rawSql: '$__conditionalAll(foo, $fieldVal)', editorType: EditorType.SQL } as CHQuery;
      const vars = [{ current: { value: '$__all' }, name: 'fieldVal' }] as TypedVariableModel[];
      const spyOnReplace = jest.spyOn(templateSrvMock, 'replace').mockImplementation((x) => x);
      const spyOnGetVars = jest.spyOn(templateSrvMock, 'getVariables').mockImplementation(() => vars);
      const val = createInstance({}).applyTemplateVariables(query, {});
      expect(spyOnReplace).toHaveBeenCalled();
      expect(spyOnGetVars).toHaveBeenCalled();
      expect(val).toEqual({ rawSql: `1=1`, editorType: EditorType.SQL });
    });

    it('should apply ad-hoc filters correctly with template variables for table names', async () => {
      // Setup the query with template variables for table names
      const query = {
        rawSql: 'SELECT * FROM ${database}.${table}',
        editorType: EditorType.SQL,
      } as CHQuery;

      // Mock the ad-hoc filter
      const adHocFilter = new AdHocFilter();

      // The resolved table name after template variable substitution
      const resolvedSql = 'SELECT * FROM test_db.test_table';

      // The expected final SQL with ad-hoc filters applied
      const sqlWithAdHocFilters = `SELECT * FROM test_db.test_table settings additional_table_filters={'test_db.test_table' : ' column = \\'value\\' '}`;

      // Mock the template variable resolution
      // The dashboard has no clickhouse_adhoc_query variable, so it stays unresolved.
      const spyOnReplace = jest
        .spyOn(templateSrvMock, 'replace')
        .mockImplementation((x) => (x === '$clickhouse_adhoc_query' ? x : resolvedSql));
      const spyOnGetVars = jest.spyOn(templateSrvMock, 'getVariables').mockImplementation(() => []);

      // Setup ad-hoc filters
      const adHocFilters = [
        { key: 'column', operator: '=', value: 'value' },
        { key: 'column.nested', operator: '=', value: 'value2' },
      ];

      // Mock getAdhocFilters to return our test filters
      jest.spyOn(templateSrvMock, 'getAdhocFilters').mockImplementation(() => adHocFilters);

      // Mock adHocFilter.apply to return our expected modified SQL
      const applyFilterSpy = jest.spyOn(adHocFilter, 'apply').mockImplementation(() => sqlWithAdHocFilters);

      // Create datasource instance with our mocked ad-hoc filter
      const ds = createInstance({});
      ds.adHocFilter = adHocFilter;

      // Resolve variables
      const result = ds.applyTemplateVariables(query, {}, adHocFilters);

      // Verify template variables were resolved before ad-hoc filters were applied
      expect(spyOnReplace).toHaveBeenCalled();
      expect(spyOnGetVars).toHaveBeenCalled();

      // Verify that apply was called with the resolved SQL
      expect(applyFilterSpy).toHaveBeenCalledWith(resolvedSql, adHocFilters, false, true);

      // Verify that the final query contains the ad-hoc filters
      expect(result.rawSql).toEqual(sqlWithAdHocFilters);
    });

    it('should apply ad-hoc filters correctly with JSON and template variables for table names', async () => {
      // Setup the query with template variables for table names
      const query = {
        rawSql: 'SELECT * FROM ${database}.${table}',
        editorType: EditorType.SQL,
      } as CHQuery;

      // Mock the ad-hoc filter
      const adHocFilter = new AdHocFilter();

      // The resolved table name after template variable substitution
      const resolvedSql = 'SELECT * FROM test_db.test_table';

      // The expected final SQL with ad-hoc filters applied
      const sqlWithAdHocFilters = `SELECT * FROM test_db.test_table settings additional_table_filters={'test_db.test_table' : ' column = \\'value\\' '}`;

      // Mock the template variable resolution
      // The dashboard has no clickhouse_adhoc_query variable, so it stays unresolved.
      const spyOnReplace = jest
        .spyOn(templateSrvMock, 'replace')
        .mockImplementation((x) => (x === '$clickhouse_adhoc_query' ? x : resolvedSql));
      const spyOnGetVars = jest
        .spyOn(templateSrvMock, 'getVariables')
        .mockImplementation(() => [{ name: 'clickhouse_adhoc_use_json' }]);

      // Setup ad-hoc filters
      const adHocFilters = [
        { key: 'column', operator: '=', value: 'value' },
        { key: 'column.nested', operator: '=', value: 'value2' },
      ];

      // Mock getAdhocFilters to return our test filters
      jest.spyOn(templateSrvMock, 'getAdhocFilters').mockImplementation(() => adHocFilters);

      // Mock adHocFilter.apply to return our expected modified SQL
      const applyFilterSpy = jest.spyOn(adHocFilter, 'apply').mockImplementation(() => sqlWithAdHocFilters);

      // Create datasource instance with our mocked ad-hoc filter
      const ds = createInstance({});
      ds.adHocFilter = adHocFilter;

      // Resolve variables
      const result = ds.applyTemplateVariables(query, {}, adHocFilters);

      // Verify template variables were resolved before ad-hoc filters were applied
      expect(spyOnReplace).toHaveBeenCalled();
      expect(spyOnGetVars).toHaveBeenCalled();

      // Verify that apply was called with the resolved SQL
      expect(applyFilterSpy).toHaveBeenCalledWith(resolvedSql, adHocFilters, true, true);

      // Verify that the final query contains the ad-hoc filters
      expect(result.rawSql).toEqual(sqlWithAdHocFilters);
    });

    it('should expand $__adHocFilters macro with single quotes', async () => {
      const query = {
        rawSql: "SELECT * FROM complex_table settings $__adHocFilters('my_table')",
        editorType: EditorType.SQL,
      } as CHQuery;

      const adHocFilters = [
        { key: 'key', operator: '=', value: 'val' },
        { key: 'keyNum', operator: '=', value: '123' },
      ];

      const spyOnReplace = jest.spyOn(templateSrvMock, 'replace').mockImplementation((x) => x);
      const spyOnGetVars = jest.spyOn(templateSrvMock, 'getVariables').mockImplementation(() => []);

      const result = createInstance({}).applyTemplateVariables(query, {}, adHocFilters);

      expect(spyOnReplace).toHaveBeenCalled();
      expect(spyOnGetVars).toHaveBeenCalled();
      expect(result.rawSql).toEqual(
        "SELECT * FROM complex_table settings additional_table_filters={'my_table': ' key = \\'val\\' AND keyNum = \\'123\\' '}"
      );
    });

    it('should expand $__adHocFilters macro with double quotes', async () => {
      const query = {
        rawSql: 'SELECT * FROM complex_table settings $__adHocFilters("my_table")',
        editorType: EditorType.SQL,
      } as CHQuery;

      const adHocFilters = [{ key: 'key', operator: '=', value: 'val' }];

      const spyOnReplace = jest.spyOn(templateSrvMock, 'replace').mockImplementation((x) => x);
      const spyOnGetVars = jest.spyOn(templateSrvMock, 'getVariables').mockImplementation(() => []);

      const result = createInstance({}).applyTemplateVariables(query, {}, adHocFilters);

      expect(spyOnReplace).toHaveBeenCalled();
      expect(spyOnGetVars).toHaveBeenCalled();
      expect(result.rawSql).toEqual(
        "SELECT * FROM complex_table settings additional_table_filters={'my_table': ' key = \\'val\\' '}"
      );
    });

    it('should expand $__adHocFilters macro to empty object when no filters are present', async () => {
      const query = {
        rawSql: "SELECT * FROM complex_table settings $__adHocFilters('my_table')",
        editorType: EditorType.SQL,
      } as CHQuery;

      const spyOnReplace = jest.spyOn(templateSrvMock, 'replace').mockImplementation((x) => x);
      const spyOnGetVars = jest.spyOn(templateSrvMock, 'getVariables').mockImplementation(() => []);

      const result = createInstance({}).applyTemplateVariables(query, {}, []);

      expect(spyOnReplace).toHaveBeenCalled();
      expect(spyOnGetVars).toHaveBeenCalled();
      expect(result.rawSql).toEqual('SELECT * FROM complex_table settings additional_table_filters={}');
    });

    it('should handle $__adHocFilters macro with spaces', async () => {
      const query = {
        rawSql: "SELECT * FROM complex_table settings $__adHocFilters(  'my_table'  )",
        editorType: EditorType.SQL,
      } as CHQuery;

      const adHocFilters = [{ key: 'key', operator: '=', value: 'val' }];

      const spyOnReplace = jest.spyOn(templateSrvMock, 'replace').mockImplementation((x) => x);
      const spyOnGetVars = jest.spyOn(templateSrvMock, 'getVariables').mockImplementation(() => []);

      const result = createInstance({}).applyTemplateVariables(query, {}, adHocFilters);

      expect(spyOnReplace).toHaveBeenCalled();
      expect(spyOnGetVars).toHaveBeenCalled();
      expect(result.rawSql).toEqual(
        "SELECT * FROM complex_table settings additional_table_filters={'my_table': ' key = \\'val\\' '}"
      );
    });

    it('should expand $__adHocFilters macro with multiple tables', async () => {
      const query = {
        rawSql: "SELECT * FROM complex_table settings $__adHocFilters('table1', 'table2')",
        editorType: EditorType.SQL,
      } as CHQuery;

      const adHocFilters = [
        { key: 'key', operator: '=', value: 'val' },
        { key: 'keyNum', operator: '=', value: '123' },
      ];

      const spyOnReplace = jest.spyOn(templateSrvMock, 'replace').mockImplementation((x) => x);
      const spyOnGetVars = jest.spyOn(templateSrvMock, 'getVariables').mockImplementation(() => []);

      const result = createInstance({}).applyTemplateVariables(query, {}, adHocFilters);

      expect(spyOnReplace).toHaveBeenCalled();
      expect(spyOnGetVars).toHaveBeenCalled();
      expect(result.rawSql).toEqual(
        "SELECT * FROM complex_table settings additional_table_filters={'table1': ' key = \\'val\\' AND keyNum = \\'123\\' ', 'table2': ' key = \\'val\\' AND keyNum = \\'123\\' '}"
      );
    });

    it('should expand $__adHocFilters macro with multiple tables using double quotes', async () => {
      const query = {
        rawSql: 'SELECT * FROM complex_table settings $__adHocFilters("table1", "table2", "table3")',
        editorType: EditorType.SQL,
      } as CHQuery;

      const adHocFilters = [{ key: 'key', operator: '=', value: 'val' }];

      const spyOnReplace = jest.spyOn(templateSrvMock, 'replace').mockImplementation((x) => x);
      const spyOnGetVars = jest.spyOn(templateSrvMock, 'getVariables').mockImplementation(() => []);

      const result = createInstance({}).applyTemplateVariables(query, {}, adHocFilters);

      expect(spyOnReplace).toHaveBeenCalled();
      expect(spyOnGetVars).toHaveBeenCalled();
      expect(result.rawSql).toEqual(
        "SELECT * FROM complex_table settings additional_table_filters={'table1': ' key = \\'val\\' ', 'table2': ' key = \\'val\\' ', 'table3': ' key = \\'val\\' '}"
      );
    });

    it('applies every filter to the $__adHocFilters tables whatever table the key names', async () => {
      const query = {
        rawSql: "SELECT * FROM complex_table settings $__adHocFilters('web_by_useragent')",
        editorType: EditorType.SQL,
      } as CHQuery;

      jest.spyOn(templateSrvMock, 'replace').mockImplementation((x) => x);
      jest.spyOn(templateSrvMock, 'getVariables').mockImplementation(() => []);

      const result = createInstance({}).applyTemplateVariables(query, {}, [
        { key: 'web.client_asn', operator: '>', value: '0' },
      ]);

      expect(result.rawSql).toEqual(
        "SELECT * FROM complex_table settings additional_table_filters={'web_by_useragent': ' client_asn > \\'0\\' '}"
      );
    });

    it('leaves a query on another table unfiltered when keys carry the table name', async () => {
      const query = { rawSql: 'SELECT * FROM web_by_useragent', editorType: EditorType.SQL } as CHQuery;

      jest.spyOn(templateSrvMock, 'replace').mockImplementation((x) => x);
      jest.spyOn(templateSrvMock, 'getVariables').mockImplementation(() => []);

      const ds = createInstance({});
      ds.settings.jsonData.hideTableNameInAdhocFilters = false;
      const result = ds.applyTemplateVariables(query, {}, [{ key: 'web.client_asn', operator: '>', value: '0' }]);

      expect(result.rawSql).toEqual('SELECT * FROM web_by_useragent');
    });

    it('applies a key to every table, read as a column name, when the table name is hidden from keys', async () => {
      const query = { rawSql: 'SELECT * FROM web_by_useragent', editorType: EditorType.SQL } as CHQuery;

      jest.spyOn(templateSrvMock, 'replace').mockImplementation((x) => x);
      jest.spyOn(templateSrvMock, 'getVariables').mockImplementation(() => []);

      const ds = createInstance({});
      ds.settings.jsonData.hideTableNameInAdhocFilters = true;
      const result = ds.applyTemplateVariables(query, {}, [{ key: 'web.client_asn', operator: '>', value: '0' }]);

      expect(result.rawSql).toEqual(
        "SELECT * FROM web_by_useragent\nsettings additional_table_filters={'web_by_useragent' : ' web.client_asn > \\'0\\' '}"
      );
    });

    it('keeps a dotted column name whole when the table name is hidden from keys (#2096)', async () => {
      jest.spyOn(templateSrvMock, 'replace').mockImplementation((x) => x);
      jest.spyOn(templateSrvMock, 'getVariables').mockImplementation(() => []);

      const ds = createInstance({});
      ds.settings.jsonData.hideTableNameInAdhocFilters = true;
      const filters = [{ key: '__otel_materialized_k8s.cluster.name', operator: '=', value: 'prod' }];

      const automatic = ds.applyTemplateVariables(
        { rawSql: 'SELECT * FROM otel_logs', editorType: EditorType.SQL } as CHQuery,
        {},
        filters
      );
      expect(automatic.rawSql).toEqual(
        "SELECT * FROM otel_logs\nsettings additional_table_filters={'otel_logs' : ' __otel_materialized_k8s.cluster.name = \\'prod\\' '}"
      );

      const macro = ds.applyTemplateVariables(
        {
          rawSql: "SELECT * FROM logs_view settings $__adHocFilters('otel_logs')",
          editorType: EditorType.SQL,
        } as CHQuery,
        {},
        filters
      );
      expect(macro.rawSql).toEqual(
        "SELECT * FROM logs_view settings additional_table_filters={'otel_logs': ' __otel_materialized_k8s.cluster.name = \\'prod\\' '}"
      );
    });

    it('reads a key from a query source as a column name, dots included (#2399)', async () => {
      jest
        .spyOn(templateSrvMock, 'replace')
        .mockImplementation((x) => (x === '$clickhouse_adhoc_query' ? 'SELECT "http.status", level FROM logs' : x));
      jest.spyOn(templateSrvMock, 'getVariables').mockImplementation(() => []);

      const ds = createInstance({});
      ds.settings.jsonData.hideTableNameInAdhocFilters = false;
      const filters = [{ key: 'http.status', operator: '=', value: '500' }];

      const automatic = ds.applyTemplateVariables(
        { rawSql: 'SELECT * FROM logs', editorType: EditorType.SQL } as CHQuery,
        {},
        filters
      );
      expect(automatic.rawSql).toEqual(
        "SELECT * FROM logs\nsettings additional_table_filters={'logs' : ' http.status = \\'500\\' '}"
      );

      const macro = ds.applyTemplateVariables(
        { rawSql: "SELECT * FROM logs_view settings $__adHocFilters('logs')", editorType: EditorType.SQL } as CHQuery,
        {},
        filters
      );
      expect(macro.rawSql).toEqual(
        "SELECT * FROM logs_view settings additional_table_filters={'logs': ' http.status = \\'500\\' '}"
      );
    });

    it('still reads a key as table.column when the query source uses $__adhoc_column', async () => {
      jest
        .spyOn(templateSrvMock, 'replace')
        .mockImplementation((x) => (x === '$clickhouse_adhoc_query' ? 'SELECT DISTINCT $__adhoc_column FROM logs' : x));
      jest.spyOn(templateSrvMock, 'getVariables').mockImplementation(() => []);

      const ds = createInstance({});
      ds.settings.jsonData.hideTableNameInAdhocFilters = false;
      const result = ds.applyTemplateVariables(
        { rawSql: 'SELECT * FROM logs', editorType: EditorType.SQL } as CHQuery,
        {},
        [{ key: 'logs.level', operator: '=', value: 'error' }]
      );

      expect(result.rawSql).toEqual(
        "SELECT * FROM logs\nsettings additional_table_filters={'logs' : ' level = \\'error\\' '}"
      );
    });

    describe('variable values with apostrophes and backslashes', () => {
      // Grafana's variable syntax, its field paths, and its raw, csv, sqlstring and singlequote formats.
      const variableSyntax = /\$(\w+)|\[\[(\w+?)(?::(\w+))?\]\]|\${(\w+)(?:\.([^:^}]+))?(?::([^}]+))?}/g;
      const grafanaFormats: Record<string, (value: unknown) => string> = {
        raw: (value) => String(value),
        csv: (value) => [value].flat().join(','),
        sqlstring: (value) =>
          [value]
            .flat()
            .map((v) => `'${String(v).replace(/'|"/g, (c) => (c === "'" ? "''" : '\\"'))}'`)
            .join(','),
        singlequote: (value) =>
          [value]
            .flat()
            .map((v) => `'${String(v).replace(/'/g, "\\'")}'`)
            .join(','),
      };
      const variables: Record<string, unknown> = {
        name: "O'Brien",
        names: ["O'Brien", 'Smith'],
        path: 'C:\\temp\\',
        trailing: 'a value that ends with a backslash\\',
        plain: 'Smith',
        plains: ['Smith', 'Jones'],
        quoted: 'say "hi"',
        percent: '50%',
        count: 50,
        ref: '$other',
        other: 'Smith',
      };
      const person: ScopedVars = {
        person: { text: '', value: { name: "O'Brien", path: 'C:\\temp\\', plain: 'Smith', ref: '$other' } },
      };
      const fieldValue = (value: unknown, key: string): unknown =>
        typeof value === 'object' && value !== null ? (value as Record<string, unknown>)[key] : undefined;
      const grafanaReplace = (text: string, scoped?: ScopedVars, format?: string | ((value: unknown) => unknown)) =>
        text.replace(variableSyntax, (match, v1, v2, f2, v3, fieldPath, f3) => {
          const name = v1 || v2 || v3;
          const variable = scoped?.[name]?.value ?? variables[name];
          const value = fieldPath ? fieldPath.split('.').reduce(fieldValue, variable) : variable;
          if (value === undefined) {
            return match;
          }
          const fmt = f2 || f3 || format;
          if (typeof fmt === 'function') {
            return String(fmt(value));
          }
          return fmt ? grafanaFormats[fmt](value) : String(value);
        });

      beforeEach(() => {
        jest.spyOn(templateSrvMock, 'replace').mockImplementation(grafanaReplace);
        jest.spyOn(templateSrvMock, 'getVariables').mockImplementation(() => []);
      });

      const interpolate = (rawSql: string, scoped: ScopedVars = {}) =>
        createInstance({}).applyTemplateVariables({ rawSql, editorType: EditorType.SQL } as CHQuery, scoped).rawSql;

      it.each([
        ["s = '$name'", "s = 'O\\'Brien'"],
        ["s = '${name}'", "s = 'O\\'Brien'"],
        ["s = '[[name]]'", "s = 'O\\'Brien'"],
        ["s = 'about $name'", "s = 'about O\\'Brien'"],
        ['s IN ($names)', "s IN ('O\\'Brien','Smith')"],
        ['s = ${name:sqlstring}', "s = 'O\\'Brien'"],
        ['s = ${name:singlequote}', "s = 'O\\'Brien'"],
        ['s IN (${names:sqlstring})', "s IN ('O\\'Brien','Smith')"],
        ['s IN (${names:singlequote})', "s IN ('O\\'Brien','Smith')"],
        ['s = [[name:sqlstring]]', "s = 'O\\'Brien'"],
        ['s = [[name:singlequote]]', "s = 'O\\'Brien'"],
        ['s IN ([[names:sqlstring]])', "s IN ('O\\'Brien','Smith')"],
        ['s IN ([[names:singlequote]])', "s IN ('O\\'Brien','Smith')"],
        ["p = '$path'", "p = 'C:\\\\temp\\\\'"],
        ['p = ${path:sqlstring}', "p = 'C:\\\\temp\\\\'"],
        ['p = ${path:singlequote}', "p = 'C:\\\\temp\\\\'"],
        ['p = [[path:sqlstring]]', "p = 'C:\\\\temp\\\\'"],
        ['p = [[path:singlequote]]', "p = 'C:\\\\temp\\\\'"],
        ["p = '$trailing'", "p = 'a value that ends with a backslash\\\\'"],
        ['p = ${trailing:sqlstring}', "p = 'a value that ends with a backslash\\\\'"],
        ['s = ${name:raw}', "s = O'Brien"],
        ['s = [[name:raw]]', "s = O'Brien"],
        ['p = ${path:raw}', 'p = C:\\temp\\'],
        ['s IN (${names:csv})', "s IN (O'Brien,Smith)"],
        ['s IN ([[names:csv]])', "s IN (O'Brien,Smith)"],
      ])('keeps the text of the value in %s', (rawSql, expected) => {
        expect(interpolate(rawSql)).toBe(expected);
      });

      it.each([
        ['s = ${person.name:sqlstring}', "s = 'O\\'Brien'"],
        ['s = ${person.name:singlequote}', "s = 'O\\'Brien'"],
        ['p = ${person.path:sqlstring}', "p = 'C:\\\\temp\\\\'"],
        ['p = ${person.path:singlequote}', "p = 'C:\\\\temp\\\\'"],
        ['s = ${person.name:raw}', "s = O'Brien"],
        ['s = ${person.plain:sqlstring}', "s = 'Smith'"],
        ['s = ${person.plain:singlequote}', "s = 'Smith'"],
        ['s = ${person.missing:sqlstring}', 's = ${person.missing:sqlstring}'],
        ['s = ${nobody.name:singlequote}', 's = ${nobody.name:singlequote}'],
        ['s = ${person.ref:sqlstring}', "s = '$other'"],
      ])('keeps the text of a field path value in %s', (rawSql, expected) => {
        expect(interpolate(rawSql, person)).toBe(expected);
      });

      it.each([
        ["s = '$plain'", "s = 'Smith'"],
        ['s = $plain', 's = Smith'],
        ['s IN ($plains)', "s IN ('Smith','Jones')"],
        ['s = ${plain:sqlstring}', "s = 'Smith'"],
        ['s = ${plain:singlequote}', "s = 'Smith'"],
        ['s IN (${plains:sqlstring})', "s IN ('Smith','Jones')"],
        ['s IN (${plains:singlequote})', "s IN ('Smith','Jones')"],
        ['s = [[plain:sqlstring]]', "s = 'Smith'"],
        ['s = [[plain:singlequote]]', "s = 'Smith'"],
        ['s IN ([[plains:sqlstring]])', "s IN ('Smith','Jones')"],
        ['s IN ([[plains:singlequote]])', "s IN ('Smith','Jones')"],
        ['s = ${quoted:sqlstring}', 's = \'say \\"hi\\"\''],
        ['s = ${quoted:singlequote}', 's = \'say "hi"\''],
        ['s = [[quoted:sqlstring]]', 's = \'say \\"hi\\"\''],
        ["s LIKE '$percent'", "s LIKE '50%'"],
        ['n = $count', 'n = 50'],
        ['n = ${count:sqlstring}', "n = '50'"],
        ['s = ${missing:sqlstring} AND t = $missing', 's = ${missing:sqlstring} AND t = $missing'],
        [
          's = [[missing:sqlstring]] AND t = [[missing:singlequote]]',
          's = [[missing:sqlstring]] AND t = [[missing:singlequote]]',
        ],
        ['s = ${missing.name:sqlstring}', 's = ${missing.name:sqlstring}'],
        ['SELECT * FROM ${plain:raw}', 'SELECT * FROM Smith'],
      ])('gives the same SQL as before for %s', (rawSql, expected) => {
        expect(interpolate(rawSql)).toBe(expected);
      });

      it.each([
        ["s = '$ref'", "s = '$other'"],
        ['s = ${ref:sqlstring}', "s = '$other'"],
        ['s = ${ref:singlequote} AND t = $other', "s = '$other' AND t = Smith"],
        ['s = [[ref:sqlstring]]', "s = '$other'"],
        ['s = [[ref:singlequote]] AND t = [[other]]', "s = '$other' AND t = Smith"],
      ])('interpolates %s in one pass', (rawSql, expected) => {
        expect(interpolate(rawSql)).toBe(expected);
      });

      it.each([
        ['$name', "traceID = 'O\\'Brien'"],
        ['${path}', "traceID = 'C:\\\\temp\\\\'"],
        ['$plain', "traceID = 'Smith'"],
      ])('keeps the text of a trace ID variable %s', (traceId, expected) => {
        const builderOptions: QueryBuilderOptions = {
          database: 'otel',
          table: 'otel_traces',
          queryType: QueryType.Traces,
          columns: [{ name: 'TraceId', type: 'String', hint: ColumnHint.TraceId }],
          filters: [],
          meta: { isTraceIdMode: true, traceId },
        };

        expect(interpolate(generateSql(builderOptions))).toContain(expected);
      });

      it.each([
        ['$name', "IN ('O\\'Brien')"],
        ['$names', "IN ('O\\'Brien','Smith')"],
        ['$path', "IN ('C:\\\\temp\\\\')"],
        ['$plains', "IN ('Smith','Jones')"],
      ])('keeps the text of a metrics label variable %s', (value, expected) => {
        const builderOptions: QueryBuilderOptions = {
          database: 'otel',
          table: 'otel_metrics_gauge',
          queryType: QueryType.TimeSeries,
          metric: {
            name: 'http.server.request.duration',
            type: MetricType.Gauge,
            fn: MetricFunction.Avg,
            aggregation: MetricSeriesAggregation.Avg,
            groupBy: [],
          },
          filters: [
            {
              filterType: 'custom',
              key: 'Attributes',
              mapKey: 'os.description',
              type: 'Map(String, String)',
              condition: 'AND',
              operator: FilterOperator.Equals,
              value,
            } as Filter,
          ],
        };

        expect(interpolate(generateSql(builderOptions))).toContain(`Attributes['os.description'] ${expected}`);
      });
    });

    describe('span link trace retarget (#1889)', () => {
      const originalTraceId = 'a55d8be622a816047a902c60adedd776';
      const linkedTraceId = '4ea6a6e0d0525ed05ecc350d3cdd66b6';

      const traceIdBuilderQuery = (traceId: string, extra: Record<string, unknown> = {}): CHQuery =>
        ({
          pluginVersion: '',
          editorType: EditorType.Builder,
          rawSql: `SELECT "TraceId" as traceID FROM "otel"."otel_traces" WHERE traceID = '${traceId}'`,
          builderOptions: {
            database: 'otel',
            table: 'otel_traces',
            queryType: QueryType.Traces,
            columns: [{ name: 'TraceId', hint: ColumnHint.TraceId }],
            meta: { isTraceIdMode: true, traceId },
          },
          ...extra,
        }) as unknown as CHQuery;

      beforeEach(() => {
        jest.spyOn(templateSrvMock, 'replace').mockImplementation((x) => x);
        jest.spyOn(templateSrvMock, 'getVariables').mockImplementation(() => []);
      });

      it('retargets rawSql to the linked trace id when core injects a top-level query', () => {
        // Grafana core builds the span-link navigation target as { ...currentQuery, query: linkedTraceId }.
        const query = traceIdBuilderQuery(originalTraceId, { query: linkedTraceId });

        const result = createInstance({}).applyTemplateVariables(query, {}) as CHBuilderQuery;

        expect(result.rawSql).toContain(linkedTraceId);
        expect(result.rawSql).not.toContain(originalTraceId);
        expect(result.builderOptions.meta?.traceId).toEqual(linkedTraceId);
      });

      it('leaves the normal trace view untouched when there is no injected query', () => {
        const query = traceIdBuilderQuery(originalTraceId);

        const result = createInstance({}).applyTemplateVariables(query, {});

        expect(result.rawSql).toContain(originalTraceId);
        expect(result.rawSql).not.toContain(linkedTraceId);
      });

      it('does not retarget when the injected query matches the current trace id', () => {
        const query = traceIdBuilderQuery(originalTraceId, { query: originalTraceId });

        const result = createInstance({}).applyTemplateVariables(query, {});

        expect(result.rawSql).toContain(originalTraceId);
      });

      it('ignores a non-trace-id injected query value', () => {
        const query = traceIdBuilderQuery(originalTraceId, { query: 'not-a-trace-id' });

        const result = createInstance({}).applyTemplateVariables(query, {});

        expect(result.rawSql).toContain(originalTraceId);
        expect(result.rawSql).not.toContain('not-a-trace-id');
      });
    });
  });

  describe('Tag Keys', () => {
    it('should Fetch Default Tags When No Second AdHoc Variable', async () => {
      const spyOnReplace = jest.spyOn(templateSrvMock, 'replace').mockImplementation(() => '$clickhouse_adhoc_query');
      const ds = cloneDeep(mockDatasource);
      const frame = arrayToDataFrame([{ name: 'foo', type: 'string', table: 'table' }]);
      jest.spyOn(ds, 'getDefaultDatabase').mockImplementation(() => undefined!); // Disable default DB
      const spyOnQuery = jest.spyOn(ds, 'query').mockImplementation((_request) => of({ data: [frame] }));

      const keys = await ds.getTagKeys();
      expect(spyOnReplace).toHaveBeenCalled();
      const expected = { rawSql: 'SELECT name, type, table FROM system.columns' };

      expect(spyOnQuery).toHaveBeenCalledWith(
        expect.objectContaining({ targets: expect.arrayContaining([expect.objectContaining(expected)]) })
      );

      expect(keys).toEqual([{ text: 'table.foo' }]);
    });

    it('should Fetch Tags With Default Database', async () => {
      const spyOnReplace = jest.spyOn(templateSrvMock, 'replace').mockImplementation(() => '$clickhouse_adhoc_query');
      const frame = arrayToDataFrame([{ name: 'foo', type: 'string', table: 'table' }]);
      const ds = cloneDeep(mockDatasource);
      const spyOnQuery = jest.spyOn(ds, 'query').mockImplementation((_request) => of({ data: [frame] }));

      const keys = await ds.getTagKeys();
      expect(spyOnReplace).toHaveBeenCalled();
      const expected = { rawSql: "SELECT name, type, table FROM system.columns WHERE database IN ('foo')" };

      expect(spyOnQuery).toHaveBeenCalledWith(
        expect.objectContaining({ targets: expect.arrayContaining([expect.objectContaining(expected)]) })
      );

      expect(keys).toEqual([{ text: 'table.foo' }]);
    });

    it('coerces an unset default database to the literal default on a classic datasource', async () => {
      jest.spyOn(templateSrvMock, 'replace').mockImplementation(() => '$clickhouse_adhoc_query');
      const frame = arrayToDataFrame([{ name: 'foo', type: 'string', table: 'table' }]);
      const ds = cloneDeep(mockDatasource);
      ds.settings.jsonData.defaultDatabase = undefined;
      ds.settings.jsonData.defaultTable = undefined;
      const spyOnQuery = jest.spyOn(ds, 'query').mockImplementation((_request) => of({ data: [frame] }));

      await ds.getTagKeys();
      const expected = { rawSql: "SELECT name, type, table FROM system.columns WHERE database IN ('default')" };

      expect(spyOnQuery).toHaveBeenCalledWith(
        expect.objectContaining({ targets: expect.arrayContaining([expect.objectContaining(expected)]) })
      );
    });

    it('should Fetch Tags From the single-table logs source when no default database is set', async () => {
      jest.spyOn(templateSrvMock, 'replace').mockImplementation(() => '$clickhouse_adhoc_query');
      const frame = arrayToDataFrame([{ name: 'foo', type: 'string', table: 'otel_logs' }]);
      const ds = cloneDeep(mockDatasource);
      ds.settings.jsonData.defaultDatabase = undefined;
      ds.settings.jsonData.defaultTable = undefined;
      ds.settings.jsonData.configMode = 'single-table';
      ds.settings.jsonData.signalType = 'logs';
      ds.settings.jsonData.logs = { defaultDatabase: 'otel', defaultTable: 'otel_logs' };
      const spyOnQuery = jest.spyOn(ds, 'query').mockImplementation((_request) => of({ data: [frame] }));

      const keys = await ds.getTagKeys();
      const expected = {
        rawSql: "SELECT name, type, table FROM system.columns WHERE database IN ('otel') AND table = 'otel_logs'",
      };

      expect(spyOnQuery).toHaveBeenCalledWith(
        expect.objectContaining({ targets: expect.arrayContaining([expect.objectContaining(expected)]) })
      );

      expect(keys).toEqual([{ text: 'otel_logs.foo' }]);
    });

    it('should Fetch Tags From the single-table traces source when no default database is set', async () => {
      jest.spyOn(templateSrvMock, 'replace').mockImplementation(() => '$clickhouse_adhoc_query');
      const frame = arrayToDataFrame([{ name: 'foo', type: 'string', table: 'otel_traces' }]);
      const ds = cloneDeep(mockDatasource);
      ds.settings.jsonData.defaultDatabase = undefined;
      ds.settings.jsonData.defaultTable = undefined;
      ds.settings.jsonData.configMode = 'single-table';
      ds.settings.jsonData.signalType = 'traces';
      ds.settings.jsonData.traces = { defaultDatabase: 'otel', defaultTable: 'otel_traces' };
      const spyOnQuery = jest.spyOn(ds, 'query').mockImplementation((_request) => of({ data: [frame] }));

      await ds.getTagKeys();
      const expected = {
        rawSql: "SELECT name, type, table FROM system.columns WHERE database IN ('otel') AND table = 'otel_traces'",
      };

      expect(spyOnQuery).toHaveBeenCalledWith(
        expect.objectContaining({ targets: expect.arrayContaining([expect.objectContaining(expected)]) })
      );
    });

    it('coerces an unset single-table logs database to the literal default', async () => {
      jest.spyOn(templateSrvMock, 'replace').mockImplementation(() => '$clickhouse_adhoc_query');
      const frame = arrayToDataFrame([{ name: 'foo', type: 'string', table: 'otel_logs' }]);
      const ds = cloneDeep(mockDatasource);
      ds.settings.jsonData.defaultDatabase = undefined;
      ds.settings.jsonData.defaultTable = undefined;
      ds.settings.jsonData.configMode = 'single-table';
      ds.settings.jsonData.signalType = 'logs';
      ds.settings.jsonData.logs = { defaultTable: 'otel_logs' };
      const spyOnQuery = jest.spyOn(ds, 'query').mockImplementation((_request) => of({ data: [frame] }));

      await ds.getTagKeys();
      const expected = {
        rawSql: "SELECT name, type, table FROM system.columns WHERE database IN ('default') AND table = 'otel_logs'",
      };

      expect(spyOnQuery).toHaveBeenCalledWith(
        expect.objectContaining({ targets: expect.arrayContaining([expect.objectContaining(expected)]) })
      );
    });

    it('prefers an explicit default database over the single-table source', async () => {
      jest.spyOn(templateSrvMock, 'replace').mockImplementation(() => '$clickhouse_adhoc_query');
      const frame = arrayToDataFrame([{ name: 'foo', type: 'string', table: 'table' }]);
      const ds = cloneDeep(mockDatasource);
      ds.settings.jsonData.defaultDatabase = 'foo';
      ds.settings.jsonData.configMode = 'single-table';
      ds.settings.jsonData.signalType = 'logs';
      ds.settings.jsonData.logs = { defaultDatabase: 'otel', defaultTable: 'otel_logs' };
      const spyOnQuery = jest.spyOn(ds, 'query').mockImplementation((_request) => of({ data: [frame] }));

      await ds.getTagKeys();
      const expected = { rawSql: "SELECT name, type, table FROM system.columns WHERE database IN ('foo')" };

      expect(spyOnQuery).toHaveBeenCalledWith(
        expect.objectContaining({ targets: expect.arrayContaining([expect.objectContaining(expected)]) })
      );
    });

    it('should Fetch Tags From Query', async () => {
      const spyOnReplace = jest.spyOn(templateSrvMock, 'replace').mockImplementation(() => 'select name from foo');
      const frame = arrayToDataFrame([{ name: 'foo' }]);
      const ds = cloneDeep(mockDatasource);
      const spyOnQuery = jest.spyOn(ds, 'query').mockImplementation((_request) => of({ data: [frame] }));

      const keys = await ds.getTagKeys();
      expect(spyOnReplace).toHaveBeenCalled();
      const expected = { rawSql: 'select name from foo' };

      expect(spyOnQuery).toHaveBeenCalledWith(
        expect.objectContaining({ targets: expect.arrayContaining([expect.objectContaining(expected)]) })
      );

      expect(keys).toEqual([{ text: 'name' }]);
    });
    it('returns no tags when CH version is less than 22.7 ', async () => {
      const spyOnReplace = jest.spyOn(templateSrvMock, 'replace').mockImplementation(() => 'select name from foo');
      const frame = arrayToDataFrame([{ version: '21.9.342' }]);
      const ds = cloneDeep(mockDatasource);
      ds.adHocFiltersStatus = 2;
      const spyOnQuery = jest.spyOn(ds, 'query').mockImplementation((_request) => of({ data: [frame] }));

      const keys = await ds.getTagKeys();
      expect(spyOnReplace).toHaveBeenCalled();

      expect(spyOnQuery).toHaveBeenCalled();

      expect(keys).toEqual({});
    });

    it('returns tags when CH version is greater than 22.7 ', async () => {
      const spyOnReplace = jest.spyOn(templateSrvMock, 'replace').mockImplementation(() => 'select name from foo');
      const frameVer = arrayToDataFrame([{ version: '23.2.212' }]);
      const frameData = arrayToDataFrame([{ name: 'foo' }]);
      const ds = cloneDeep(mockDatasource);
      ds.adHocFiltersStatus = 2;
      const spyOnQuery = jest.spyOn(ds, 'query').mockImplementation((request) => {
        return request.targets[0].rawSql === 'SELECT version()' ? of({ data: [frameVer] }) : of({ data: [frameData] });
      });

      const keys = await ds.getTagKeys();
      expect(spyOnReplace).toHaveBeenCalled();

      expect(spyOnQuery).toHaveBeenCalled();

      expect(keys).toEqual([{ text: 'name' }]);
    });
  });

  describe('Tag Values', () => {
    it('should Fetch Tag Values from Schema', async () => {
      const spyOnReplace = jest.spyOn(templateSrvMock, 'replace').mockImplementation(() => '$clickhouse_adhoc_query');
      const ds = cloneDeep(mockDatasource);
      ds.settings.jsonData.defaultDatabase = undefined;
      const frame = arrayToDataFrame([{ bar: 'foo' }]);
      const spyOnQuery = jest.spyOn(ds, 'query').mockImplementation((_request) => of({ data: [frame] }));
      const values = await ds.getTagValues({ key: 'foo.bar' });
      expect(spyOnReplace).toHaveBeenCalled();
      const expected = { rawSql: 'select distinct bar from foo limit 1000' };

      expect(spyOnQuery).toHaveBeenCalledWith(
        expect.objectContaining({ targets: expect.arrayContaining([expect.objectContaining(expected)]) })
      );

      expect(values).toEqual([{ text: 'foo' }]);
    });

    it('should Fetch Tag Values from Query', async () => {
      const spyOnReplace = jest.spyOn(templateSrvMock, 'replace').mockImplementation(() => 'select name from bar');
      const ds = cloneDeep(mockDatasource);
      const frame = arrayToDataFrame([{ name: 'foo' }]);
      const spyOnQuery = jest.spyOn(ds, 'query').mockImplementation((_request) => of({ data: [frame] }));
      const values = await ds.getTagValues({ key: 'name' });
      expect(spyOnReplace).toHaveBeenCalled();
      const expected = { rawSql: 'select name from bar' };

      expect(spyOnQuery).toHaveBeenCalledWith(
        expect.objectContaining({ targets: expect.arrayContaining([expect.objectContaining(expected)]) })
      );

      expect(values).toEqual([{ text: 'foo' }]);
    });

    it('should Fetch Tag Values from Schema with . in column name', async () => {
      const spyOnReplace = jest.spyOn(templateSrvMock, 'replace').mockImplementation(() => '$clickhouse_adhoc_query');
      const ds = cloneDeep(mockDatasource);
      ds.settings.jsonData.defaultDatabase = undefined;
      const frame = arrayToDataFrame([{ ['bar.fizz']: 'foo' }]);
      const spyOnQuery = jest.spyOn(ds, 'query').mockImplementation((_request) => of({ data: [frame] }));
      const values = await ds.getTagValues({ key: 'foo.bar.fizz' });
      expect(spyOnReplace).toHaveBeenCalled();
      const expected = { rawSql: 'select distinct bar.fizz from foo limit 1000' };

      expect(spyOnQuery).toHaveBeenCalledWith(
        expect.objectContaining({ targets: expect.arrayContaining([expect.objectContaining(expected)]) })
      );

      expect(values).toEqual([{ text: 'foo' }]);
    });
  });

  describe('Hide Table Name In AdHoc Filters', () => {
    it('should return only column names when hideTableNameInAdhocFilters is true', async () => {
      jest.spyOn(templateSrvMock, 'replace').mockImplementation(() => 'foo');
      const ds = cloneDeep(mockDatasource);
      ds.settings.jsonData.hideTableNameInAdhocFilters = true;
      const frame = arrayToDataFrame([{ name: 'foo', type: 'String', table: 'table' }]);
      jest.spyOn(ds, 'query').mockImplementation((_request) => of({ data: [frame] }));

      const keys = await ds.getTagKeys();
      expect(keys).toEqual([{ text: 'foo' }]);
    });

    it('should return table.column when hideTableNameInAdhocFilters is false', async () => {
      jest.spyOn(templateSrvMock, 'replace').mockImplementation(() => 'foo');
      const ds = cloneDeep(mockDatasource);
      ds.settings.jsonData.hideTableNameInAdhocFilters = false;
      const frame = arrayToDataFrame([{ name: 'foo', type: 'String', table: 'table' }]);
      jest.spyOn(ds, 'query').mockImplementation((_request) => of({ data: [frame] }));

      const keys = await ds.getTagKeys();
      expect(keys).toEqual([{ text: 'table.foo' }]);
    });

    it('should return table.column when hideTableNameInAdhocFilters is undefined (default)', async () => {
      jest.spyOn(templateSrvMock, 'replace').mockImplementation(() => 'foo');
      const ds = cloneDeep(mockDatasource);
      ds.settings.jsonData.hideTableNameInAdhocFilters = undefined;
      const frame = arrayToDataFrame([{ name: 'foo', type: 'String', table: 'table' }]);
      jest.spyOn(ds, 'query').mockImplementation((_request) => of({ data: [frame] }));

      const keys = await ds.getTagKeys();
      expect(keys).toEqual([{ text: 'table.foo' }]);
    });

    it('should fetch tag values with column name when hideTableNameInAdhocFilters is true', async () => {
      const spyOnReplace = jest.spyOn(templateSrvMock, 'replace').mockImplementation(() => 'foo');
      const ds = cloneDeep(mockDatasource);
      ds.settings.jsonData.hideTableNameInAdhocFilters = true;
      const frame = arrayToDataFrame([{ bar: 'value1' }, { bar: 'value2' }]);
      const spyOnQuery = jest.spyOn(ds, 'query').mockImplementation((_request) => of({ data: [frame] }));

      const values = await ds.getTagValues({ key: 'bar' });
      expect(spyOnReplace).toHaveBeenCalled();
      const expected = { rawSql: 'select distinct bar from foo limit 1000' };

      expect(spyOnQuery).toHaveBeenCalledWith(
        expect.objectContaining({ targets: expect.arrayContaining([expect.objectContaining(expected)]) })
      );

      expect(values).toEqual([{ text: 'value1' }, { text: 'value2' }]);
    });

    it('should fetch tag values with table.column format when hideTableNameInAdhocFilters is false', async () => {
      const spyOnReplace = jest.spyOn(templateSrvMock, 'replace').mockImplementation(() => '$clickhouse_adhoc_query');
      const ds = cloneDeep(mockDatasource);
      ds.settings.jsonData.defaultDatabase = undefined;
      ds.settings.jsonData.hideTableNameInAdhocFilters = false;
      const frame = arrayToDataFrame([{ bar: 'value1' }, { bar: 'value2' }]);
      const spyOnQuery = jest.spyOn(ds, 'query').mockImplementation((_request) => of({ data: [frame] }));

      const values = await ds.getTagValues({ key: 'foo.bar' });
      expect(spyOnReplace).toHaveBeenCalled();
      const expected = { rawSql: 'select distinct bar from foo limit 1000' };

      expect(spyOnQuery).toHaveBeenCalledWith(
        expect.objectContaining({ targets: expect.arrayContaining([expect.objectContaining(expected)]) })
      );

      expect(values).toEqual([{ text: 'value1' }, { text: 'value2' }]);
    });

    it('should handle nested column names with dots when hideTableNameInAdhocFilters is true', async () => {
      const spyOnReplace = jest.spyOn(templateSrvMock, 'replace').mockImplementation(() => 'foo');
      const ds = cloneDeep(mockDatasource);
      ds.settings.jsonData.hideTableNameInAdhocFilters = true;
      const frame = arrayToDataFrame([{ 'nested.field': 'value1' }, { 'nested.field': 'value2' }]);
      const spyOnQuery = jest.spyOn(ds, 'query').mockImplementation((_request) => of({ data: [frame] }));

      const values = await ds.getTagValues({ key: 'nested.field' });
      expect(spyOnReplace).toHaveBeenCalled();
      const expected = { rawSql: 'select distinct nested.field from foo limit 1000' };

      expect(spyOnQuery).toHaveBeenCalledWith(
        expect.objectContaining({ targets: expect.arrayContaining([expect.objectContaining(expected)]) })
      );

      expect(values).toEqual([{ text: 'value1' }, { text: 'value2' }]);
    });

    it('should handle nested column names with dots when hideTableNameInAdhocFilters is false', async () => {
      const spyOnReplace = jest.spyOn(templateSrvMock, 'replace').mockImplementation(() => '$clickhouse_adhoc_query');
      const ds = cloneDeep(mockDatasource);
      ds.settings.jsonData.defaultDatabase = undefined;
      ds.settings.jsonData.hideTableNameInAdhocFilters = false;
      const frame = arrayToDataFrame([{ 'nested.field': 'value1' }, { 'nested.field': 'value2' }]);
      const spyOnQuery = jest.spyOn(ds, 'query').mockImplementation((_request) => of({ data: [frame] }));

      const values = await ds.getTagValues({ key: 'foo.nested.field' });
      expect(spyOnReplace).toHaveBeenCalled();
      const expected = { rawSql: 'select distinct nested.field from foo limit 1000' };

      expect(spyOnQuery).toHaveBeenCalledWith(
        expect.objectContaining({ targets: expect.arrayContaining([expect.objectContaining(expected)]) })
      );

      expect(values).toEqual([{ text: 'value1' }, { text: 'value2' }]);
    });
  });

  describe('Map type ad-hoc filters (#1434)', () => {
    it('expands Map-typed columns into one tag key per discovered map key', async () => {
      jest.spyOn(templateSrvMock, 'replace').mockImplementation(() => 'db.events');
      const ds = cloneDeep(mockDatasource);
      ds.settings.jsonData.defaultDatabase = 'db';
      ds.settings.jsonData.defaultTable = 'events';
      // system.columns → two columns, one Map-typed.
      const columnsFrame = arrayToDataFrame([
        { name: 'level', type: 'String', table: 'events' },
        { name: 'labels', type: 'Map(String, String)', table: 'events' },
      ]);
      // fetchUniqueMapKeys → distinct map keys for `labels`.
      const mapKeysFrame = arrayToDataFrame([{ keys: 'http.method' }, { keys: 'http.status' }]);
      jest.spyOn(ds, 'query').mockImplementation((request) => {
        const sql = request.targets[0].rawSql ?? '';
        if (sql.includes('arrayJoin(mapKeys("labels"))')) {
          return of({ data: [mapKeysFrame] });
        }
        return of({ data: [columnsFrame] });
      });

      const keys = await ds.getTagKeys();
      // Bracket form is self-describing: applying the saved filter must not
      // depend on the Map-column caches populated by this method (#2043).
      expect(keys).toEqual([
        { text: 'events.level' },
        { text: "events.labels['http.method']" },
        { text: "events.labels['http.status']" },
      ]);
    });

    it('mints bracketed keys with the map key escaped as a ClickHouse string literal', async () => {
      jest.spyOn(templateSrvMock, 'replace').mockImplementation(() => 'db.events');
      const ds = cloneDeep(mockDatasource);
      ds.settings.jsonData.defaultDatabase = 'db';
      ds.settings.jsonData.defaultTable = 'events';
      const columnsFrame = arrayToDataFrame([{ name: 'labels', type: 'Map(String, String)', table: 'events' }]);
      const mapKeysFrame = arrayToDataFrame([{ keys: "weird'key" }]);
      jest.spyOn(ds, 'query').mockImplementation((request) => {
        const sql = request.targets[0].rawSql ?? '';
        if (sql.includes('arrayJoin(mapKeys("labels"))')) {
          return of({ data: [mapKeysFrame] });
        }
        return of({ data: [columnsFrame] });
      });

      const keys = await ds.getTagKeys();
      expect(keys).toEqual([{ text: "events.labels['weird\\'key']" }]);
    });

    it('falls back to a flat Map column entry when no table context is available', async () => {
      jest.spyOn(templateSrvMock, 'replace').mockImplementation(() => 'db');
      const ds = cloneDeep(mockDatasource);
      ds.settings.jsonData.defaultDatabase = 'db';
      const columnsFrame = arrayToDataFrame([{ name: 'labels', type: 'Map(String, String)', table: 'events' }]);
      jest.spyOn(ds, 'query').mockImplementation(() => of({ data: [columnsFrame] }));

      const keys = await ds.getTagKeys();
      // No `db.table` context → we don't fan out mapKeys probes; show the
      // raw Map column entry instead of crashing or emitting `[object Object]`.
      expect(keys).toEqual([{ text: 'events.labels' }]);
    });

    it('rewrites dotted Map keys into bracket access in fetchTagValuesFromSchema', async () => {
      jest.spyOn(templateSrvMock, 'replace').mockImplementation(() => 'db.events');
      const ds = cloneDeep(mockDatasource);
      ds.settings.jsonData.defaultDatabase = 'db';
      const columnsFrame = arrayToDataFrame([{ name: 'labels', type: 'Map(String, String)', table: 'events' }]);
      const mapKeysFrame = arrayToDataFrame([{ keys: 'http.method' }]);
      const valuesFrame = arrayToDataFrame([{ val: 'GET' }, { val: 'POST' }]);

      const spyOnQuery = jest.spyOn(ds, 'query').mockImplementation((request) => {
        const sql = request.targets[0].rawSql ?? '';
        if (sql.includes('arrayJoin(mapKeys("labels"))')) {
          return of({ data: [mapKeysFrame] });
        }
        if (sql.includes("labels['http.method']")) {
          return of({ data: [valuesFrame] });
        }
        return of({ data: [columnsFrame] });
      });

      await ds.getTagKeys(); // populates the mapColumnsByTable cache
      const values = await ds.getTagValues({ key: 'events.labels.http.method' });
      expect(values).toEqual([{ text: 'GET' }, { text: 'POST' }]);
      expect(spyOnQuery).toHaveBeenCalledWith(
        expect.objectContaining({
          targets: expect.arrayContaining([
            expect.objectContaining({
              rawSql: "select distinct labels['http.method'] from db.events limit 1000",
            }),
          ]),
        })
      );
    });

    it('fetches values for a bracketed Map key without a prior getTagKeys call', async () => {
      // Round-trip of a key minted by getTagKeys: the bracketed form must
      // produce the same values SELECT with no stored state, i.e. on a
      // fresh dashboard load where the Map-column caches are still empty
      // (#2043).
      jest.spyOn(templateSrvMock, 'replace').mockImplementation(() => 'db.events');
      const ds = cloneDeep(mockDatasource);
      ds.settings.jsonData.defaultDatabase = 'db';
      const valuesFrame = arrayToDataFrame([{ val: 'GET' }, { val: 'POST' }]);
      const spyOnQuery = jest.spyOn(ds, 'query').mockImplementation(() => of({ data: [valuesFrame] }));

      const values = await ds.getTagValues({ key: "events.labels['http.method']" });
      expect(values).toEqual([{ text: 'GET' }, { text: 'POST' }]);
      expect(spyOnQuery).toHaveBeenCalledWith(
        expect.objectContaining({
          targets: expect.arrayContaining([
            expect.objectContaining({
              rawSql: "select distinct labels['http.method'] from db.events limit 1000",
            }),
          ]),
        })
      );
    });

    it('looks up per-table Map columns using the bare table name even when source is db.table', async () => {
      // Regression: mapColumnsByTable is populated from system.columns
      // (keyed by bare table name), but fetchTagValuesFromSchema passes
      // `db.table` as the source. The lookup must normalize the prefix so
      // the per-table set is hit — without this the code falls back to a
      // flattened union, which can mis-detect Map columns when two tables
      // share a column name (one Map, one scalar).
      jest.spyOn(templateSrvMock, 'replace').mockImplementation(() => 'db.events');
      const ds = cloneDeep(mockDatasource);
      ds.settings.jsonData.defaultDatabase = 'db';
      const columnsFrame = arrayToDataFrame([
        // `labels` is Map in `events` but a String in `other` — the lookup
        // must scope by table.
        { name: 'labels', type: 'Map(String, String)', table: 'events' },
        { name: 'labels', type: 'String', table: 'other' },
      ]);
      const mapKeysFrame = arrayToDataFrame([{ keys: 'region' }]);
      const valuesFrame = arrayToDataFrame([{ val: 'eu' }]);

      jest.spyOn(ds, 'query').mockImplementation((request) => {
        const sql = request.targets[0].rawSql ?? '';
        if (sql.includes('arrayJoin(mapKeys("labels"))')) {
          return of({ data: [mapKeysFrame] });
        }
        if (sql.includes("labels['region']")) {
          return of({ data: [valuesFrame] });
        }
        return of({ data: [columnsFrame] });
      });

      await ds.getTagKeys();
      const values = await ds.getTagValues({ key: 'events.labels.region' });
      expect(values).toEqual([{ text: 'eu' }]);
    });

    it('escapes single quotes in Map keys when building the values SELECT', async () => {
      // A Map key containing `'` must be escaped for ClickHouse string-
      // literal embedding (`'` → `\'`) — otherwise the SELECT is invalid
      // SQL and could allow injection via a crafted key.
      jest.spyOn(templateSrvMock, 'replace').mockImplementation(() => 'db.events');
      const ds = cloneDeep(mockDatasource);
      ds.settings.jsonData.defaultDatabase = 'db';
      const columnsFrame = arrayToDataFrame([{ name: 'labels', type: 'Map(String, String)', table: 'events' }]);
      const mapKeysFrame = arrayToDataFrame([{ keys: "weird'key" }]);
      const valuesFrame = arrayToDataFrame([{ val: 'v' }]);

      const spyOnQuery = jest.spyOn(ds, 'query').mockImplementation((request) => {
        const sql = request.targets[0].rawSql ?? '';
        if (sql.includes('arrayJoin(mapKeys("labels"))')) {
          return of({ data: [mapKeysFrame] });
        }
        if (sql.includes("labels['weird\\'key']")) {
          return of({ data: [valuesFrame] });
        }
        return of({ data: [columnsFrame] });
      });

      await ds.getTagKeys();
      const values = await ds.getTagValues({ key: "events.labels.weird'key" });
      expect(values).toEqual([{ text: 'v' }]);
      expect(spyOnQuery).toHaveBeenCalledWith(
        expect.objectContaining({
          targets: expect.arrayContaining([
            expect.objectContaining({
              rawSql: "select distinct labels['weird\\'key'] from db.events limit 1000",
            }),
          ]),
        })
      );
    });

    it('publishes the Map-column set to the AdHocFilter for escapeKey rewriting', async () => {
      jest.spyOn(templateSrvMock, 'replace').mockImplementation(() => 'db.events');
      const ds = cloneDeep(mockDatasource);
      ds.settings.jsonData.defaultDatabase = 'db';
      const columnsFrame = arrayToDataFrame([
        { name: 'labels', type: 'Map(String, String)', table: 'events' },
        { name: 'other_map', type: 'Nullable(Map(String, String))', table: 'events' },
      ]);
      const mapKeysFrame = arrayToDataFrame([{ keys: 'a' }]);
      jest.spyOn(ds, 'query').mockImplementation((request) => {
        const sql = request.targets[0].rawSql ?? '';
        if (sql.includes('mapKeys(')) {
          return of({ data: [mapKeysFrame] });
        }
        return of({ data: [columnsFrame] });
      });

      await ds.getTagKeys();
      const published = ds.adHocFilter.getMapColumns();
      expect(published.has('labels')).toBe(true);
      expect(published.has('other_map')).toBe(true);
      // OTel fallback names remain in the set for back-compat.
      expect(published.has('LogAttributes')).toBe(true);
    });
  });

  describe('JSON type ad-hoc filters (#2094)', () => {
    it('expands JSON-typed columns into self-describing backtick path keys', async () => {
      jest.spyOn(templateSrvMock, 'replace').mockImplementation(() => 'db.events');
      const ds = cloneDeep(mockDatasource);
      ds.settings.jsonData.defaultDatabase = 'db';
      ds.settings.jsonData.defaultTable = 'events';
      const columnsFrame = arrayToDataFrame([
        { name: 'level', type: 'String', table: 'events' },
        { name: 'ResourceAttributes', type: 'JSON', table: 'events' },
      ]);
      // fetchUniqueJSONPathsForAdhoc → distinct JSON paths for ResourceAttributes.
      const pathsFrame = arrayToDataFrame([{ path: 'k8s.pod' }, { path: 'level' }]);
      jest.spyOn(ds, 'query').mockImplementation((request) => {
        const sql = request.targets[0].rawSql ?? '';
        if (sql.includes('JSONAllPaths("ResourceAttributes")')) {
          return of({ data: [pathsFrame] });
        }
        return of({ data: [columnsFrame] });
      });

      const keys = await ds.getTagKeys();
      // Each level backtick-quoted: the key is self-describing, so escapeKey
      // renders cast JSON access with no JSON-column cache.
      expect(keys).toEqual([
        { text: 'events.level' },
        { text: 'events.ResourceAttributes.`k8s`.`pod`' },
        { text: 'events.ResourceAttributes.`level`' },
      ]);
    });

    it('reads a companion <col>Keys array column instead of JSONAllPaths when present', async () => {
      jest.spyOn(templateSrvMock, 'replace').mockImplementation(() => 'db.events');
      const ds = cloneDeep(mockDatasource);
      ds.settings.jsonData.defaultDatabase = 'db';
      ds.settings.jsonData.defaultTable = 'events';
      const columnsFrame = arrayToDataFrame([
        { name: 'ResourceAttributes', type: 'JSON', table: 'events' },
        { name: 'ResourceAttributesKeys', type: 'Array(String)', table: 'events' },
      ]);
      const pathsFrame = arrayToDataFrame([{ path: 'service.name' }]);
      const spyOnQuery = jest.spyOn(ds, 'query').mockImplementation((request) => {
        const sql = request.targets[0].rawSql ?? '';
        if (sql.includes('arrayJoin("ResourceAttributesKeys")')) {
          return of({ data: [pathsFrame] });
        }
        return of({ data: [columnsFrame] });
      });

      const keys = await ds.getTagKeys();
      expect(keys).toContainEqual({ text: 'events.ResourceAttributes.`service`.`name`' });
      // Discovery read the companion array column, not JSONAllPaths.
      const probedSql = spyOnQuery.mock.calls
        .map((c) => (c[0] as any).targets[0].rawSql as string)
        .find((s) => s.includes('arrayJoin('));
      expect(probedSql).toContain('arrayJoin("ResourceAttributesKeys")');
      expect(probedSql).not.toContain('JSONAllPaths');
    });

    // Answers the schema and table keys lookups of the table, and the value lookup with `values`.
    const mockLookups = (
      ds: Datasource,
      columns: Array<{ name: string; type: string }>,
      keys: { partition_key: string; sorting_key: string },
      values: Array<Record<string, string>>
    ) =>
      jest.spyOn(ds, 'query').mockImplementation((request) => {
        const sql = request.targets[0].rawSql ?? '';
        if (sql.includes('FROM system.tables')) {
          return of({ data: [arrayToDataFrame([keys])] });
        }
        if (sql.startsWith('DESC TABLE') || sql.includes('FROM system.columns')) {
          return of({ data: [arrayToDataFrame(columns)] });
        }
        return of({ data: [arrayToDataFrame(values)] });
      });
    const sentSql = (spy: ReturnType<typeof mockLookups>) =>
      spy.mock.calls.map(([request]) => request.targets[0].rawSql ?? '');
    const isTableLookup = (sql: string) => sql.startsWith('DESC TABLE') || sql.includes('FROM system.tables');
    const noTimeKeys = { partition_key: '', sorting_key: '' };

    // The value lookup of a JSON path on a table that is not the configured logs or traces table, when
    // the table keys use no time column.
    const sampledJSONValuesSql = (expr: string, table: string) =>
      `SELECT DISTINCT __suggested FROM (SELECT ${expr} AS __suggested FROM ${table} WHERE ${expr} IS NOT NULL LIMIT 100000) WHERE 1 LIMIT 1000 SETTINGS max_execution_time=5`;

    it('fetches values for a minted JSON key with the cast, no prior getTagKeys call', async () => {
      // Stateless round-trip: on a fresh dashboard load (caches empty) the
      // value SELECT must still cast the JSON sub-path — an uncast Dynamic path
      // reads back all-null over the native protocol.
      jest.spyOn(templateSrvMock, 'replace').mockImplementation(() => 'db.events');
      const ds = cloneDeep(mockDatasource);
      ds.settings.jsonData.defaultDatabase = 'db';
      const spyOnQuery = mockLookups(ds, [{ name: 'ResourceAttributes', type: 'JSON' }], noTimeKeys, [{ val: 'api' }]);

      const values = await ds.getTagValues({ key: 'events.ResourceAttributes.`k8s`.`pod`' });
      expect(values).toEqual([{ text: 'api' }]);
      expect(spyOnQuery).toHaveBeenCalledWith(
        expect.objectContaining({
          targets: expect.arrayContaining([
            expect.objectContaining({
              rawSql: sampledJSONValuesSql('ResourceAttributes.`k8s`.`pod`::Nullable(String)', '"db"."events"'),
            }),
          ]),
        })
      );
    });

    it.each([
      { hideTableName: true, key: 'k8s.attrs.`app`' },
      { hideTableName: false, key: 'events.k8s.attrs.`app`' },
    ])(
      'reads values of a JSON column with a dotted name (hideTableNameInAdhocFilters: $hideTableName)',
      async ({ hideTableName, key }) => {
        jest.spyOn(templateSrvMock, 'replace').mockImplementation(() => 'db.events');
        const ds = cloneDeep(mockDatasource);
        ds.settings.jsonData.hideTableNameInAdhocFilters = hideTableName;
        const spyOnQuery = mockLookups(ds, [{ name: 'k8s.attrs', type: 'JSON' }], noTimeKeys, [{ val: 'api' }]);

        const values = await ds.getTagValues({ key });
        expect(values).toEqual([{ text: 'api' }]);
        expect(spyOnQuery).toHaveBeenCalledWith(
          expect.objectContaining({
            targets: expect.arrayContaining([
              expect.objectContaining({
                rawSql: sampledJSONValuesSql('k8s.attrs.`app`::Nullable(String)', '"db"."events"'),
              }),
            ]),
          })
        );
      }
    );

    it('reads values of a JSON column with a dotted name through $__adhoc_column', async () => {
      jest
        .spyOn(templateSrvMock, 'replace')
        .mockImplementation((x) =>
          x === '$clickhouse_adhoc_query' ? 'SELECT DISTINCT $__adhoc_column FROM events' : x
        );
      const ds = cloneDeep(mockDatasource);
      ds.settings.jsonData.hideTableNameInAdhocFilters = true;
      const columnsFrame = arrayToDataFrame([{ name: 'k8s.attrs', type: 'JSON', table: 'events' }]);
      const valuesFrame = arrayToDataFrame([{ val: 'api' }]);
      const spyOnQuery = jest.spyOn(ds, 'query').mockImplementation((request) => {
        const sql = request.targets[0].rawSql ?? '';
        if (sql.includes('::Nullable(String)')) {
          return of({ data: [valuesFrame] });
        }
        return of({ data: [columnsFrame] });
      });

      const values = await ds.getTagValues({ key: 'k8s.attrs.`app`' });
      expect(values).toEqual([{ text: 'api' }]);
      expect(spyOnQuery).toHaveBeenCalledWith(
        expect.objectContaining({
          targets: expect.arrayContaining([
            expect.objectContaining({ rawSql: 'SELECT DISTINCT k8s.attrs.`app`::Nullable(String) FROM events' }),
          ]),
        })
      );
    });

    it('casts a LEGACY dotted JSON key on a cold cache (pins ensureAttributeColumnCache)', async () => {
      // A minted backtick key self-describes and casts with no cache, so it
      // can't catch a broken warm-up. A legacy dotted key (`col.path`, from an
      // already-saved dashboard) resolves JSON-ness only via the column cache,
      // which getTagKeys hasn't populated on a fresh load — ensureAttributeColumnCache
      // must warm it, else the sub-path is emitted uncast (Dynamic → all-null).
      jest.spyOn(templateSrvMock, 'replace').mockImplementation(() => 'db.events');
      const ds = cloneDeep(mockDatasource);
      ds.settings.jsonData.defaultDatabase = 'db';
      const spyOnQuery = mockLookups(ds, [{ name: 'ResourceAttributes', type: 'JSON' }], noTimeKeys, [{ val: 'api' }]);

      const values = await ds.getTagValues({ key: 'events.ResourceAttributes.k8s.pod' });
      expect(values).toEqual([{ text: 'api' }]);
      expect(spyOnQuery).toHaveBeenCalledWith(
        expect.objectContaining({
          targets: expect.arrayContaining([
            expect.objectContaining({
              rawSql: sampledJSONValuesSql('ResourceAttributes.`k8s`.`pod`::Nullable(String)', '"db"."events"'),
            }),
          ]),
        })
      );
    });

    it('bounds the value SELECT to a time window for the configured logs table', async () => {
      // The distinct-value scan behind the filter-value dropdown is bounded to a
      // 6h window when the target is the configured OTel logs/traces table (same
      // partition-pruning heuristic as the key-discovery probe). Without it,
      // `select distinct <expr>` scans the whole column — worse for JSON paths.
      jest.spyOn(templateSrvMock, 'replace').mockImplementation(() => 'otel.otel_logs');
      const ds = cloneDeep(mockDatasource);
      ds.settings.jsonData.defaultDatabase = 'otel';
      ds.settings.jsonData.logs = {
        defaultDatabase: 'otel',
        defaultTable: 'otel_logs',
        otelEnabled: false,
        timeColumn: 'Timestamp',
      };
      const columnsFrame = arrayToDataFrame([{ name: 'ResourceAttributes', type: 'JSON', table: 'otel_logs' }]);
      const valuesFrame = arrayToDataFrame([{ v: 'pod-a' }]);
      const spyOnQuery = jest.spyOn(ds, 'query').mockImplementation((request) => {
        const sql = request.targets[0].rawSql ?? '';
        if (sql.includes('::Nullable(String)')) {
          return of({ data: [valuesFrame] });
        }
        return of({ data: [columnsFrame] });
      });

      await ds.getTagValues({ key: 'otel_logs.ResourceAttributes.`k8s`.`pod`' });
      const valueSql = spyOnQuery.mock.calls
        .map((c) => (c[0] as any).targets[0].rawSql ?? '')
        .find((s: string) => s.includes('select distinct'));
      // Pin clause ordering: the WHERE must sit before LIMIT (a WHERE placed
      // after LIMIT is a live syntax error but would still satisfy `toContain`).
      expect(valueSql).toContain('where "Timestamp" >= now() - INTERVAL 6 HOUR limit 1000');
      expect(valueSql).toContain('ResourceAttributes.`k8s`.`pod`::Nullable(String)');
    });

    it('bounds the value SELECT to the dashboard time range when supplied', async () => {
      // The dropdown should reflect values within the dashboard's own range, not
      // a fixed recent window. When a timeRange is passed it wins over the 6h fallback.
      jest.spyOn(templateSrvMock, 'replace').mockImplementation(() => 'otel.otel_logs');
      const ds = cloneDeep(mockDatasource);
      ds.settings.jsonData.defaultDatabase = 'otel';
      ds.settings.jsonData.logs = {
        defaultDatabase: 'otel',
        defaultTable: 'otel_logs',
        otelEnabled: false,
        timeColumn: 'Timestamp',
      };
      const columnsFrame = arrayToDataFrame([{ name: 'ResourceAttributes', type: 'JSON', table: 'otel_logs' }]);
      const valuesFrame = arrayToDataFrame([{ v: 'pod-a' }]);
      const spyOnQuery = jest.spyOn(ds, 'query').mockImplementation((request) => {
        const sql = request.targets[0].rawSql ?? '';
        if (sql.includes('::Nullable(String)')) {
          return of({ data: [valuesFrame] });
        }
        return of({ data: [columnsFrame] });
      });

      const timeRange = { from: { valueOf: () => 1_600_000_000_000 }, to: { valueOf: () => 1_600_086_400_000 } };
      await ds.getTagValues({ key: 'otel_logs.ResourceAttributes.`k8s`.`pod`', timeRange } as any);
      const valueSql = spyOnQuery.mock.calls
        .map((c) => (c[0] as any).targets[0].rawSql ?? '')
        .find((s: string) => s.includes('select distinct'));
      expect(valueSql).toContain(
        'where "Timestamp" >= fromUnixTimestamp(1600000000) and "Timestamp" <= fromUnixTimestamp(1600086400) limit 1000'
      );
      expect(valueSql).not.toContain('INTERVAL 6 HOUR');
    });

    describe('on a table that is not the configured logs or traces table', () => {
      const range = { from: dateTime(1_600_000_000_000), to: dateTime(1_600_086_400_000) };
      const timeKeyColumns = [
        { name: 'timestamp', type: 'DateTime' },
        { name: 'attributes', type: 'JSON' },
      ];

      beforeEach(() => {
        jest.spyOn(templateSrvMock, 'replace').mockImplementation(() => 'db.events');
      });

      afterEach(() => {
        delete templateSrvMock.timeRange;
      });

      it('bounds the values of a JSON path by the time range Grafana passes, on a time column of the table keys', async () => {
        const ds = cloneDeep(mockDatasource);
        ds.settings.jsonData.defaultDatabase = 'db';
        const spy = mockLookups(
          ds,
          [
            { name: 'service', type: 'LowCardinality(String)' },
            { name: 'timestamp', type: 'DateTime' },
            { name: 'attributes', type: 'JSON' },
          ],
          { partition_key: '', sorting_key: 'service, timestamp' },
          [{ v: 'error' }]
        );
        // The dashboard range of the template service is not the one passed with the lookup.
        templateSrvMock.timeRange = { from: dateTime(1_500_000_000_000), to: dateTime(1_500_003_600_000) };

        const values = await ds.getTagValues({ key: 'events.attributes.`level`', timeRange: range });

        expect(values).toEqual([{ text: 'error' }]);
        expect(sentSql(spy)).toContain(
          'SELECT DISTINCT attributes.`level`::Nullable(String) FROM "db"."events" WHERE attributes.`level`::Nullable(String) IS NOT NULL AND "timestamp" >= fromUnixTimestamp(1600000000) AND "timestamp" <= fromUnixTimestamp(1600086400) LIMIT 1000 SETTINGS max_execution_time=5'
        );
      });

      it('reads a sample for the values of a JSON path when the table keys use no time column, even with one in the table', async () => {
        const ds = cloneDeep(mockDatasource);
        ds.settings.jsonData.defaultDatabase = 'db';
        const spy = mockLookups(
          ds,
          [
            { name: 'id', type: 'UInt64' },
            { name: 'timestamp', type: 'DateTime' },
            { name: 'attributes', type: 'JSON' },
          ],
          { partition_key: '', sorting_key: 'id' },
          [{ v: 'info' }]
        );

        const values = await ds.getTagValues({ key: 'events.attributes.`level`', timeRange: range });

        expect(values).toEqual([{ text: 'info' }]);
        // A time column outside the keys would still be read whole, so it does not bound the lookup.
        expect(sentSql(spy)).toContain(sampledJSONValuesSql('attributes.`level`::Nullable(String)', '"db"."events"'));
        expect(sentSql(spy).filter((sql) => sql.includes('fromUnixTimestamp'))).toEqual([]);
      });

      it('bounds the values of a JSON path by the dashboard time range when Grafana passes no range', async () => {
        const ds = cloneDeep(mockDatasource);
        ds.settings.jsonData.defaultDatabase = 'db';
        const spy = mockLookups(ds, timeKeyColumns, { partition_key: '', sorting_key: 'timestamp' }, [{ v: 'info' }]);
        templateSrvMock.timeRange = { from: dateTime(1_500_000_000_000), to: dateTime(1_500_003_600_000) };

        await ds.getTagValues({ key: 'events.attributes.`level`' });

        expect(sentSql(spy)).toContainEqual(
          expect.stringContaining(
            '"timestamp" >= fromUnixTimestamp(1500000000) AND "timestamp" <= fromUnixTimestamp(1500003600)'
          )
        );
      });

      it('bounds the values of a whole JSON column like those of a path inside it', async () => {
        const ds = cloneDeep(mockDatasource);
        ds.settings.jsonData.defaultDatabase = 'db';
        const spy = mockLookups(ds, timeKeyColumns, { partition_key: '', sorting_key: 'timestamp' }, [
          { v: '{"level":"info"}' },
        ]);

        await ds.getTagValues({ key: 'events.attributes', timeRange: range });

        expect(sentSql(spy)).toContain(
          'SELECT DISTINCT attributes FROM "db"."events" WHERE attributes IS NOT NULL AND "timestamp" >= fromUnixTimestamp(1600000000) AND "timestamp" <= fromUnixTimestamp(1600086400) LIMIT 1000 SETTINGS max_execution_time=5'
        );
      });

      it('looks the columns of a table up again after a failed lookup', async () => {
        const ds = cloneDeep(mockDatasource);
        ds.settings.jsonData.defaultDatabase = 'db';
        // Every lookup fails at first: Grafana reports a failed query as a response without fields.
        jest.spyOn(ds, 'query').mockImplementation(() => of({ data: [], error: { message: 'timeout' } }));
        await ds.getTagValues({ key: 'events.attributes.`level`', timeRange: range });

        const spy = mockLookups(ds, timeKeyColumns, { partition_key: '', sorting_key: 'timestamp' }, [{ v: 'info' }]);
        await ds.getTagValues({ key: 'events.attributes.`level`', timeRange: range });

        expect(sentSql(spy).filter((sql) => sql.startsWith('DESC TABLE'))).toEqual([
          'DESC TABLE "db"."events"',
          'DESC TABLE "db"."events"',
        ]);
        expect(sentSql(spy)).toContainEqual(
          expect.stringContaining(
            '"timestamp" >= fromUnixTimestamp(1600000000) AND "timestamp" <= fromUnixTimestamp(1600086400)'
          )
        );
      });

      it('looks up the columns and keys of a table once for the values of its JSON paths', async () => {
        const ds = cloneDeep(mockDatasource);
        ds.settings.jsonData.defaultDatabase = 'db';
        const spy = mockLookups(ds, timeKeyColumns, { partition_key: '', sorting_key: 'timestamp' }, [{ v: 'info' }]);

        await ds.getTagValues({ key: 'events.attributes.`level`', timeRange: range });
        await ds.getTagValues({ key: 'events.attributes.`region`', timeRange: range });

        expect(sentSql(spy).filter(isTableLookup)).toEqual([
          'DESC TABLE "db"."events"',
          "SELECT partition_key, sorting_key FROM system.tables WHERE database = 'db' AND name = 'events'",
        ]);
        const boundedLookups = sentSql(spy).filter((sql) =>
          sql.includes('"timestamp" >= fromUnixTimestamp(1600000000)')
        );
        expect(boundedLookups).toHaveLength(2);
      });

      it('keeps the time window of the configured logs table for a JSON path, without looking up the table', async () => {
        jest.spyOn(templateSrvMock, 'replace').mockImplementation(() => 'otel.otel_logs');
        const ds = cloneDeep(mockDatasource);
        ds.settings.jsonData.defaultDatabase = 'otel';
        ds.settings.jsonData.logs = {
          defaultDatabase: 'otel',
          defaultTable: 'otel_logs',
          otelEnabled: false,
          timeColumn: 'Timestamp',
        };
        const spy = mockLookups(
          ds,
          [
            { name: 'Timestamp', type: 'DateTime64(9)' },
            { name: 'ResourceAttributes', type: 'JSON' },
          ],
          { partition_key: 'toDate(Timestamp)', sorting_key: 'Timestamp' },
          [{ v: 'pod-a' }]
        );

        await ds.getTagValues({ key: 'otel_logs.ResourceAttributes.`k8s`.`pod`' });

        expect(sentSql(spy)).toContain(
          'select distinct ResourceAttributes.`k8s`.`pod`::Nullable(String) from otel.otel_logs where "Timestamp" >= now() - INTERVAL 6 HOUR limit 1000'
        );
        expect(sentSql(spy).filter(isTableLookup)).toEqual([]);
      });

      it('leaves the value lookups of a plain column and a Map key as they were, without looking up the table', async () => {
        const ds = cloneDeep(mockDatasource);
        ds.settings.jsonData.defaultDatabase = 'db';
        const spy = mockLookups(
          ds,
          [
            { name: 'timestamp', type: 'DateTime' },
            { name: 'level', type: 'String' },
            { name: 'labels', type: 'Map(String, String)' },
          ],
          { partition_key: '', sorting_key: 'timestamp' },
          [{ v: 'GET' }]
        );

        await ds.getTagValues({ key: 'events.level', timeRange: range });
        await ds.getTagValues({ key: "events.labels['http.method']", timeRange: range });

        expect(sentSql(spy)).toContain('select distinct level from db.events limit 1000');
        expect(sentSql(spy)).toContain("select distinct labels['http.method'] from db.events limit 1000");
        expect(sentSql(spy).filter(isTableLookup)).toEqual([]);
      });
    });
  });

  describe('fetchUniqueMapKeys probe (#1843)', () => {
    it('bounds the probe to a row-sampled subquery for free-form tables (no time column known)', async () => {
      // Without a known time column the probe can't prune by partition, so it
      // reads the map column from a bounded row sample. A bare LIMIT 1000 on
      // DISTINCT + arrayJoin does NOT bound the scan when the map has fewer than
      // 1000 distinct keys (the common case) — DISTINCT must read every row
      // before LIMIT applies, i.e. a full-column scan on huge tables (#5).
      const ds = cloneDeep(mockDatasource);
      const frame = arrayToDataFrame([{ keys: 'a' }, { keys: 'b' }]);
      const spy = jest.spyOn(ds, 'query').mockImplementation(() => of({ data: [frame] }));

      const result = await ds.fetchUniqueMapKeys('labels', 'db', 'events');
      expect(result).toEqual(['a', 'b']);
      const sql = spy.mock.calls[0][0].targets[0].rawSql!;
      expect(sql).toBe(
        'SELECT DISTINCT arrayJoin(mapKeys("labels")) as keys FROM (SELECT "labels" FROM "db"."events" LIMIT 100000) LIMIT 1000'
      );
    });

    it('uses the mapKeys() function rather than the .keys sub-column so the old analyzer can resolve it', async () => {
      // ClickHouse's old analyzer (the default before 24.3, or with
      // allow_experimental_analyzer=0) cannot resolve `.keys` sub-columns on
      // subquery results and fails with UNKNOWN_IDENTIFIER (code 47). Every
      // call site swallows the error, so Map-key ad-hoc filters silently
      // vanish on 22.7-24.2 unless the probe uses the mapKeys() function.
      const ds = cloneDeep(mockDatasource);
      ds.settings.jsonData.logs = {
        defaultDatabase: 'otel',
        defaultTable: 'otel_logs',
        otelEnabled: false,
        timeColumn: 'Timestamp',
      };
      const frame = arrayToDataFrame([{ keys: 'a' }]);
      const spy = jest.spyOn(ds, 'query').mockImplementation(() => of({ data: [frame] }));

      // Subquery-sampled path (free-form table) and time-bounded path (OTel
      // logs table) must both avoid the sub-column syntax.
      await ds.fetchUniqueMapKeys('labels', 'db', 'events');
      await ds.fetchUniqueMapKeys('LogAttributes', 'otel', 'otel_logs');
      for (const call of spy.mock.calls) {
        const sql = call[0].targets[0].rawSql!;
        expect(sql).not.toContain('.keys');
        expect(sql).toContain('arrayJoin(mapKeys(');
      }
    });

    it('bounds the probe to the configured logs time column when target matches OTel logs table', async () => {
      const ds = cloneDeep(mockDatasource);
      ds.settings.jsonData.logs = {
        defaultDatabase: 'otel',
        defaultTable: 'otel_logs',
        otelEnabled: false,
        timeColumn: 'Timestamp',
      };
      const frame = arrayToDataFrame([{ keys: 'http.method' }]);
      const spy = jest.spyOn(ds, 'query').mockImplementation(() => of({ data: [frame] }));

      await ds.fetchUniqueMapKeys('LogAttributes', 'otel', 'otel_logs');
      const sql = spy.mock.calls[0][0].targets[0].rawSql!;
      expect(sql).toContain(' WHERE "Timestamp" >= now() - INTERVAL 6 HOUR');
      expect(sql).toContain('LIMIT 1000');
    });

    it('bounds the probe via the OTel canon column map when otelEnabled is true', async () => {
      // When otelEnabled flips on, getDefaultLogsColumns() returns the OTel
      // version's logColumnMap instead of the manually configured columns.
      // The probe must prefer FilterTime (TimestampTime in OTel 1.2.9) over
      // Time, since that's what the rest of the logs pipeline uses for the
      // hot path. This test would have missed the OTel path entirely if it
      // weren't covered explicitly.
      const ds = cloneDeep(mockDatasource);
      ds.settings.jsonData.logs = {
        defaultDatabase: 'otel',
        defaultTable: 'otel_logs',
        otelEnabled: true,
        otelVersion: '1.29.0',
      };
      const frame = arrayToDataFrame([{ keys: 'http.method' }]);
      const spy = jest.spyOn(ds, 'query').mockImplementation(() => of({ data: [frame] }));

      await ds.fetchUniqueMapKeys('LogAttributes', 'otel', 'otel_logs');
      const sql = spy.mock.calls[0][0].targets[0].rawSql!;
      expect(sql).toContain(' WHERE "TimestampTime" >= now() - INTERVAL 6 HOUR');
    });

    it('bounds the probe to the configured trace start-time column when target matches OTel traces table', async () => {
      const ds = cloneDeep(mockDatasource);
      ds.settings.jsonData.traces = {
        defaultDatabase: 'otel',
        defaultTable: 'otel_traces',
        otelEnabled: false,
        startTimeColumn: 'Timestamp',
      };
      const frame = arrayToDataFrame([{ keys: 'k1' }]);
      const spy = jest.spyOn(ds, 'query').mockImplementation(() => of({ data: [frame] }));

      await ds.fetchUniqueMapKeys('SpanAttributes', 'otel', 'otel_traces');
      const sql = spy.mock.calls[0][0].targets[0].rawSql!;
      expect(sql).toContain(' WHERE "Timestamp" >= now() - INTERVAL 6 HOUR');
    });

    it('omits the predicate when the target db/table does not match either OTel config', async () => {
      const ds = cloneDeep(mockDatasource);
      ds.settings.jsonData.logs = {
        defaultDatabase: 'otel',
        defaultTable: 'otel_logs',
        otelEnabled: false,
        timeColumn: 'Timestamp',
      };
      const frame = arrayToDataFrame([{ keys: 'k' }]);
      const spy = jest.spyOn(ds, 'query').mockImplementation(() => of({ data: [frame] }));

      await ds.fetchUniqueMapKeys('labels', 'analytics', 'events');
      const sql = spy.mock.calls[0][0].targets[0].rawSql!;
      expect(sql).not.toContain('WHERE');
    });

    it('short-circuits to empty when discovery is disabled, without issuing a query', async () => {
      const ds = cloneDeep(mockDatasource);
      ds.settings.jsonData.enableMapKeysDiscovery = false;
      const spy = jest.spyOn(ds, 'query');

      const result = await ds.fetchUniqueMapKeys('labels', 'db', 'events');
      expect(result).toEqual([]);
      expect(spy).not.toHaveBeenCalled();
    });

    it('skips the getTagKeys fan-out when discovery is disabled', async () => {
      jest.spyOn(templateSrvMock, 'replace').mockImplementation(() => 'db.events');
      const ds = cloneDeep(mockDatasource);
      ds.settings.jsonData.defaultDatabase = 'db';
      ds.settings.jsonData.defaultTable = 'events';
      ds.settings.jsonData.enableMapKeysDiscovery = false;
      const columnsFrame = arrayToDataFrame([{ name: 'labels', type: 'Map(String, String)', table: 'events' }]);
      const spy = jest.spyOn(ds, 'query').mockImplementation(() => of({ data: [columnsFrame] }));

      const keys = await ds.getTagKeys();
      // No expansion, no fan-out — flat entry only.
      expect(keys).toEqual([{ text: 'events.labels' }]);
      // system.columns lookup is the single query — no per-column map-key probes.
      const probeCalls = spy.mock.calls.filter((c) => (c[0].targets[0].rawSql ?? '').includes('arrayJoin'));
      expect(probeCalls).toHaveLength(0);
    });
  });

  describe('metrics metadata lookups', () => {
    const tablesFrame = arrayToDataFrame([
      { name: 'otel_metrics_gauge' },
      { name: 'otel_metrics_sum' },
      { name: 'otel_metrics_histogram' },
      { name: 'otel_metrics_exp_histogram' },
      { name: 'otel_metrics_summary' },
    ]);
    const catalogFrame = arrayToDataFrame([{ name: 'cpu', type: 'gauge', unit: '1', description: '', monotonic: 0 }]);

    const instance = () => {
      const ds = cloneDeep(mockDatasource);
      const spy = jest.spyOn(ds, 'query').mockImplementation((request) =>
        of({
          data: [String(request.targets[0].rawSql).startsWith('SHOW TABLES') ? tablesFrame : catalogFrame],
        })
      );
      return { ds, spy };
    };

    // A new alert rule has no dashboard time range, and without one the lookups read from 1970.
    it('falls back to the last 6 hours when the page has no time range', async () => {
      const { ds, spy } = instance();
      delete (templateSrvMock as any).timeRange;

      await ds.fetchMetricCatalog();

      const range = spy.mock.calls[1][0].range as TimeRange;
      expect(range.from).toBeDefined();
      expect(range.to.valueOf() - range.from.valueOf()).toBe(6 * 60 * 60 * 1000);
      expect(range.to.valueOf()).toBeLessThanOrEqual(Date.now());
    });

    it('uses the page time range when there is one', async () => {
      const { ds, spy } = instance();
      const range = { from: dateTime(1735689600000), to: dateTime(1735693200000) };
      (templateSrvMock as any).timeRange = range;

      try {
        await ds.fetchMetricCatalog();
      } finally {
        delete (templateSrvMock as any).timeRange;
      }

      expect(spy.mock.calls[1][0].range).toBe(range);
    });

    it('does not cache a database without metric tables', async () => {
      const ds = cloneDeep(mockDatasource);
      const spy = jest.spyOn(ds, 'query').mockImplementation(() => of({ data: [arrayToDataFrame([])] }));
      const tableQueries = () =>
        spy.mock.calls.filter((call) => String(call[0].targets[0].rawSql).startsWith('SHOW TABLES')).length;

      expect(await ds.resolveMetricTables()).toEqual({});
      expect(await ds.resolveMetricTables()).toEqual({});
      // A page opened before the exporter creates its tables retries instead of staying empty.
      expect(tableQueries()).toBe(2);

      spy.mockImplementation((request) =>
        of({
          data: [String(request.targets[0].rawSql).startsWith('SHOW TABLES') ? tablesFrame : catalogFrame],
        })
      );
      const tables = await ds.resolveMetricTables();
      expect(tables[MetricType.Gauge]).toBe('otel_metrics_gauge');
      expect(tables[MetricType.Summary]).toBe('otel_metrics_summary');
      await ds.resolveMetricTables();
      expect(tableQueries()).toBe(3);
    });
  });

  describe('distinct value suggestions', () => {
    it('escapes identifiers for distinct column values, read from a sample without a time column', async () => {
      const ds = cloneDeep(mockDatasource);
      const frame = arrayToDataFrame([{ value: 1 }, { value: 2 }]);
      const spy = jest.spyOn(ds, 'query').mockImplementation(() => of({ data: [frame] }));

      const result = await ds.fetchDistinctValues('some"col', 'db"name', 'events');

      expect(result).toEqual([1, 2]);
      const sql = spy.mock.calls[0][0].targets[0].rawSql!;
      expect(sql).toBe(
        'SELECT DISTINCT __suggested FROM (SELECT "some""col" AS __suggested FROM "db""name"."events" WHERE "some""col" IS NOT NULL LIMIT 100000) WHERE 1 LIMIT 1000 SETTINGS max_execution_time=5'
      );
    });

    const settings = ` SETTINGS max_execution_time=5`;

    it('bounds distinct values by the dashboard time range on the time column', async () => {
      const ds = cloneDeep(mockDatasource);
      const spy = jest.spyOn(ds, 'query').mockImplementation(() => of({ data: [arrayToDataFrame([])] }));
      (templateSrvMock as any).timeRange = { from: dateTime(1735689600000), to: dateTime(1735693200500) };

      try {
        await ds.fetchDistinctValues('svc', 'db', 'events', { timeColumn: 'ts', timeColumnType: 'DateTime64(9)' });
      } finally {
        delete (templateSrvMock as any).timeRange;
      }

      expect(spy.mock.calls[0][0].targets[0].rawSql).toBe(
        'SELECT DISTINCT "svc" FROM "db"."events" WHERE "svc" IS NOT NULL AND "ts" >= fromUnixTimestamp(1735689600) AND "ts" <= fromUnixTimestamp(1735693201) LIMIT 1000' +
          settings
      );
    });

    it('bounds a Date time column by day, falling back to a recent window', async () => {
      const ds = cloneDeep(mockDatasource);
      const spy = jest.spyOn(ds, 'query').mockImplementation(() => of({ data: [arrayToDataFrame([])] }));

      await ds.fetchDistinctMapValues('attrs', 'k', 'db', 'events', { timeColumn: 'd', timeColumnType: 'Date' });

      expect(spy.mock.calls[0][0].targets[0].rawSql).toContain(`AND "d" >= toDate(now() - INTERVAL 6 HOUR) LIMIT 1000`);
    });

    it('reads the values of a JSON path through the cast the filter uses, bounded by the time range', async () => {
      const ds = cloneDeep(mockDatasource);
      const spy = jest.spyOn(ds, 'query').mockImplementation(() => of({ data: [arrayToDataFrame([])] }));
      (templateSrvMock as any).timeRange = { from: dateTime(1735689600000), to: dateTime(1735693200500) };

      try {
        await ds.fetchDistinctJSONPathValues('attributes', 'http.method', 'db', 'events', {
          timeColumn: 'ts',
          timeColumnType: 'DateTime',
        });
      } finally {
        delete (templateSrvMock as any).timeRange;
      }

      const path = 'attributes.`http`.`method`::Nullable(String)';
      expect(spy.mock.calls[0][0].targets[0].rawSql).toBe(
        `SELECT DISTINCT ${path} FROM "db"."events" WHERE ${path} IS NOT NULL AND "ts" >= fromUnixTimestamp(1735689600) AND "ts" <= fromUnixTimestamp(1735693201) LIMIT 1000` +
          settings
      );
    });

    it('reads a sample for the values of a JSON path when no time column bounds it', async () => {
      const ds = cloneDeep(mockDatasource);
      const spy = jest.spyOn(ds, 'query').mockImplementation(() => of({ data: [arrayToDataFrame([])] }));

      await ds.fetchDistinctJSONPathValues('attributes', 'level', 'db', 'events');

      const path = 'attributes.`level`::Nullable(String)';
      expect(spy.mock.calls[0][0].targets[0].rawSql).toBe(
        `SELECT DISTINCT __suggested FROM (SELECT ${path} AS __suggested FROM "db"."events" WHERE ${path} IS NOT NULL LIMIT 100000) WHERE 1 LIMIT 1000` +
          settings
      );
    });

    it("narrows suggestions by the query's other filters", async () => {
      const ds = cloneDeep(mockDatasource);
      const spy = jest.spyOn(ds, 'query').mockImplementation(() => of({ data: [arrayToDataFrame([])] }));

      await ds.fetchDistinctValues('SpanName', 'db', 'spans', { timeColumn: 'ts', where: "ServiceName = 'api'" });

      expect(spy.mock.calls[0][0].targets[0].rawSql).toContain(
        `WHERE "SpanName" IS NOT NULL AND (ServiceName = 'api') AND "ts" >= `
      );
    });

    it('searches the typed text case-insensitively', async () => {
      const ds = cloneDeep(mockDatasource);
      const spy = jest.spyOn(ds, 'query').mockImplementation(() => of({ data: [arrayToDataFrame([])] }));

      await ds.fetchDistinctValues('svc', 'db', 'events', { timeColumn: 'ts', search: "o'k" });

      expect(spy.mock.calls[0][0].targets[0].rawSql).toContain(
        `AND positionCaseInsensitiveUTF8(toString("svc"), 'o\\'k') > 0 LIMIT 1000` + settings
      );
    });

    it('reads a sample of the table when no time column bounds the scan', async () => {
      const ds = cloneDeep(mockDatasource);
      const spy = jest.spyOn(ds, 'query').mockImplementation(() => of({ data: [arrayToDataFrame([])] }));

      await ds.fetchDistinctValues('svc', 'db', 'events', { search: "o'k", where: "level = 'error'" });

      // The filters narrow the sample; the search runs over the sampled values only.
      expect(spy.mock.calls[0][0].targets[0].rawSql).toBe(
        `SELECT DISTINCT __suggested FROM (SELECT "svc" AS __suggested FROM "db"."events" WHERE "svc" IS NOT NULL AND (level = 'error') LIMIT 100000) WHERE 1 AND positionCaseInsensitiveUTF8(toString(__suggested), 'o\\'k') > 0 LIMIT 1000` +
          settings
      );
    });

    it('cancels a value lookup when its signal aborts', async () => {
      const ds = cloneDeep(mockDatasource);
      const unsubscribed = jest.fn();
      jest.spyOn(ds, 'query').mockImplementation(() => new Observable(() => unsubscribed));
      const lookup = new AbortController();

      const values = ds.fetchDistinctValues('svc', 'db', 'events', { timeColumn: 'ts', signal: lookup.signal });
      lookup.abort();

      await expect(values).rejects.toMatchObject({ name: 'AbortError' });
      expect(unsubscribed).toHaveBeenCalled();
    });

    it('finds the time column of the table keys, the partition key first', async () => {
      const ds = cloneDeep(mockDatasource);
      const keys = arrayToDataFrame([
        { partition_key: 'toDate(TimestampTime)', sorting_key: 'ServiceName, toUnixTimestamp(Timestamp)' },
      ]);
      const spy = jest.spyOn(ds, 'query').mockImplementation(() => of({ data: [keys] }));
      const columns = [
        { name: 'ServiceName', type: 'LowCardinality(String)', picklistValues: [] },
        { name: 'Timestamp', type: 'DateTime64(9)', picklistValues: [] },
        { name: 'TimestampTime', type: 'DateTime', picklistValues: [] },
      ];

      expect(await ds.fetchTimeKeyColumn("o'db", 'logs', columns)).toEqual(columns[2]);
      expect(spy.mock.calls[0][0].targets[0].rawSql).toBe(
        `SELECT partition_key, sorting_key FROM system.tables WHERE database = 'o\\'db' AND name = 'logs'`
      );
      // Looked up once per table.
      await ds.fetchTimeKeyColumn("o'db", 'logs', columns);
      expect(spy).toHaveBeenCalledTimes(1);
    });

    it('finds no time column when the table keys use none', async () => {
      const ds = cloneDeep(mockDatasource);
      const keys = arrayToDataFrame([{ partition_key: '', sorting_key: 'service, created_at' }]);
      jest.spyOn(ds, 'query').mockImplementation(() => of({ data: [keys] }));

      // created_at is a String here, so it does not count.
      const found = await ds.fetchTimeKeyColumn('db', 'events', [
        { name: 'service', type: 'String', picklistValues: [] },
        { name: 'created_at', type: 'String', picklistValues: [] },
        { name: 'ts', type: 'DateTime', picklistValues: [] },
      ]);

      expect(found).toBeUndefined();
    });

    it('prefers the time column of the query when the table keys use it', async () => {
      const ds = cloneDeep(mockDatasource);
      const keys = arrayToDataFrame([
        { partition_key: 'toDate(TimestampTime)', sorting_key: 'toUnixTimestamp(Timestamp)' },
      ]);
      jest.spyOn(ds, 'query').mockImplementation(() => of({ data: [keys] }));
      const timestampTime = { name: 'TimestampTime', type: 'DateTime', picklistValues: [] };
      const timestamp = { name: 'Timestamp', type: 'DateTime64(9)', picklistValues: [] };
      const createdAt = { name: 'CreatedAt', type: 'DateTime', picklistValues: [] };

      expect(await ds.fetchTimeKeyColumn('db', 'logs', [timestampTime, timestamp], timestamp)).toEqual(timestamp);
      // A time column outside the keys bounds nothing, so a key column stands in for it.
      expect(await ds.fetchTimeKeyColumn('db', 'logs', [timestampTime, createdAt], createdAt)).toEqual(timestampTime);
    });

    it('remembers a table whose keys use no time column, and matches columns loaded later', async () => {
      const ds = cloneDeep(mockDatasource);
      const keys = arrayToDataFrame([{ partition_key: '', sorting_key: 'service, ts' }]);
      const spy = jest.spyOn(ds, 'query').mockImplementation(() => of({ data: [keys] }));

      expect(await ds.fetchTimeKeyColumn('db', 'events', [])).toBeUndefined();
      expect(await ds.fetchTimeKeyColumn('db', 'events', [])).toBeUndefined();
      const ts = { name: 'ts', type: 'DateTime', picklistValues: [] };
      expect(await ds.fetchTimeKeyColumn('db', 'events', [ts])).toEqual(ts);

      expect(spy).toHaveBeenCalledTimes(1);
    });

    it('looks the table keys up again after a failed lookup', async () => {
      const ds = cloneDeep(mockDatasource);
      const keys = arrayToDataFrame([{ partition_key: 'toDate(ts)', sorting_key: '' }]);
      const spy = jest
        .spyOn(ds, 'query')
        // Grafana reports a failed query as a response without fields.
        .mockImplementationOnce(() => of({ data: [], error: { message: 'timeout' } }))
        .mockImplementation(() => of({ data: [keys] }));
      const ts = { name: 'ts', type: 'DateTime', picklistValues: [] };

      expect(await ds.fetchTimeKeyColumn('db', 'events', [ts])).toBeUndefined();
      expect(await ds.fetchTimeKeyColumn('db', 'events', [ts])).toEqual(ts);

      expect(spy).toHaveBeenCalledTimes(2);
    });

    it('escapes map identifiers and map key literals for distinct map values, read from a sample without a time column', async () => {
      const ds = cloneDeep(mockDatasource);
      const frame = arrayToDataFrame([{ value: 'alice' }]);
      const spy = jest.spyOn(ds, 'query').mockImplementation(() => of({ data: [frame] }));

      const result = await ds.fetchDistinctMapValues('labels"map', "user's key", 'db', 'events');

      expect(result).toEqual(['alice']);
      const sql = spy.mock.calls[0][0].targets[0].rawSql!;
      expect(sql).toBe(
        'SELECT DISTINCT __suggested FROM (SELECT "labels""map"[\'user\\\'s key\'] AS __suggested FROM "db"."events" WHERE mapContains("labels""map", \'user\\\'s key\') LIMIT 100000) WHERE 1 LIMIT 1000 SETTINGS max_execution_time=5'
      );
    });
  });

  describe('Conditional All', () => {
    it('should replace $__conditionalAll with 1=1 when all is selected', async () => {
      const rawSql = 'select stuff from table where $__conditionalAll(fieldVal in ($fieldVal), $fieldVal);';
      const val = createInstance({}).applyConditionalAll(rawSql, [
        { name: 'fieldVal', current: { value: '$__all' } } as any,
      ]);
      expect(val).toEqual('select stuff from table where 1=1;');
    });
    it('should replace $__conditionalAll with arg when anything else is selected', async () => {
      const rawSql = 'select stuff from table where $__conditionalAll(fieldVal in ($fieldVal), $fieldVal);';
      const val = createInstance({}).applyConditionalAll(rawSql, [
        { name: 'fieldVal', current: { value: `'val1', 'val2'` } } as any,
      ]);
      expect(val).toEqual(`select stuff from table where fieldVal in ($fieldVal);`);
    });
    it('should replace all $__conditionalAll', async () => {
      const rawSql =
        'select stuff from table where $__conditionalAll(fieldVal in ($fieldVal), $fieldVal) and $__conditionalAll(fieldVal in ($fieldVal2), $fieldVal2);';
      const val = createInstance({}).applyConditionalAll(rawSql, [
        { name: 'fieldVal', current: { value: `'val1', 'val2'` } } as any,
        { name: 'fieldVal2', current: { value: '$__all' } } as any,
      ]);
      expect(val).toEqual(`select stuff from table where fieldVal in ($fieldVal) and 1=1;`);
    });
    it('should keep dollar signs in the condition literal', async () => {
      const rawSql = `select stuff from table where $__conditionalAll(match(name, '^$name$') AND note != '$$', $name) and other = 1;`;
      const val = createInstance({}).applyConditionalAll(rawSql, [{ name: 'name', current: { value: 'val1' } } as any]);
      expect(val).toEqual(`select stuff from table where match(name, '^$name$') AND note != '$$' and other = 1;`);
    });
  });

  describe('fetchPathsForJSONColumns', () => {
    const pathsSql = (source: string) =>
      `SELECT tupleElement(pt, 1) AS path, if(length(tupleElement(pt, 2)) = 1, tupleElement(pt, 2)[1], 'Dynamic') AS type FROM (SELECT arrayJoin(distinctJSONPathsAndTypes("jsonCol")) AS pt FROM ${source}) LIMIT 5000`;
    const configureOtelLogs = (ds: Datasource) => {
      ds.settings.jsonData.logs = {
        defaultDatabase: 'otel',
        defaultTable: 'otel_logs',
        otelEnabled: false,
        timeColumn: 'Timestamp',
      };
    };

    const cases: Array<{
      name: string;
      database: string;
      table: string;
      configure?: (ds: Datasource) => void;
      source: string;
    }> = [
      {
        name: 'reads a row sample of the qualified table',
        database: 'db_name',
        table: 'table_name',
        source: '(SELECT "jsonCol" FROM "db_name"."table_name" LIMIT 100000)',
      },
      {
        name: 'reads a row sample of the unqualified table when no database is given',
        database: '',
        table: 'table.name',
        source: '(SELECT "jsonCol" FROM "table.name" LIMIT 100000)',
      },
      {
        name: 'reads a row sample from the recent time window of the configured logs table',
        database: 'otel',
        table: 'otel_logs',
        configure: configureOtelLogs,
        source: '(SELECT "jsonCol" FROM "otel"."otel_logs" WHERE "Timestamp" >= now() - INTERVAL 6 HOUR LIMIT 100000)',
      },
    ];

    it.each(cases)('$name', async ({ database, table, configure, source }) => {
      const ds = cloneDeep(mockDatasource);
      configure?.(ds);
      const spyOnQuery = jest.spyOn(ds, 'query').mockImplementation(() => of({ data: [arrayToDataFrame([])] }));

      await ds.fetchPathsForJSONColumns(database, table, 'jsonCol');

      expect(spyOnQuery).toHaveBeenCalledWith(
        expect.objectContaining({
          targets: expect.arrayContaining([expect.objectContaining({ rawSql: pathsSql(source) })]),
        })
      );
    });

    it('maps each path to a typed column', async () => {
      const ds = cloneDeep(mockDatasource);
      const frame = arrayToDataFrame([
        { path: 'a.b.c', type: 'Int64' },
        { path: 'a.b.d', type: 'String' },
        { path: 'a.b.e', type: 'Dynamic' },
        { path: 'a..f', type: 'String' },
      ]);
      jest.spyOn(ds, 'query').mockImplementation(() => of({ data: [frame] }));

      const jsonColumns = await ds.fetchPathsForJSONColumns('db_name', 'table_name', 'jsonCol');

      expect(jsonColumns).toEqual([
        { name: 'jsonCol.a.b.c', label: 'jsonCol.a.b.c', type: 'Int64', picklistValues: [] },
        { name: 'jsonCol.a.b.d', label: 'jsonCol.a.b.d', type: 'String', picklistValues: [] },
        { name: 'jsonCol.a.b.e', label: 'jsonCol.a.b.e', type: 'Dynamic', picklistValues: [] },
      ]);
    });

    it('returns no columns for an empty table', async () => {
      const ds = cloneDeep(mockDatasource);
      jest.spyOn(ds, 'query').mockImplementation(() => of({ data: [arrayToDataFrame([])] }));

      expect(await ds.fetchPathsForJSONColumns('db_name', 'table_name', 'jsonCol')).toEqual([]);
    });

    it('short-circuits to empty when discovery is disabled, without issuing a query', async () => {
      const ds = cloneDeep(mockDatasource);
      ds.settings.jsonData.enableMapKeysDiscovery = false;
      const spyOnQuery = jest.spyOn(ds, 'query');

      expect(await ds.fetchPathsForJSONColumns('db_name', 'table_name', 'jsonCol')).toEqual([]);
      expect(spyOnQuery).not.toHaveBeenCalled();
    });
  });

  describe('fetchColumnsFromTable', () => {
    it('sends a correct query when database and table names are provided', async () => {
      const ds = cloneDeep(mockDatasource);
      const frame = arrayToDataFrame([{ name: 'foo', type: 'string', table: 'table' }]);
      const spyOnQuery = jest.spyOn(ds, 'query').mockImplementation((_request) => of({ data: [frame] }));
      await ds.fetchColumnsFromTable('db_name', 'table_name');
      const expected = { rawSql: 'DESC TABLE "db_name"."table_name"' };

      expect(spyOnQuery).toHaveBeenCalledWith(
        expect.objectContaining({ targets: expect.arrayContaining([expect.objectContaining(expected)]) })
      );
    });

    it('sends a correct query when only table name is provided', async () => {
      const ds = cloneDeep(mockDatasource);
      const frame = arrayToDataFrame([{ name: 'foo', type: 'string', table: 'table' }]);
      const spyOnQuery = jest.spyOn(ds, 'query').mockImplementation((_request) => of({ data: [frame] }));
      await ds.fetchColumnsFromTable('', 'table_name');
      const expected = { rawSql: 'DESC TABLE "table_name"' };

      expect(spyOnQuery).toHaveBeenCalledWith(
        expect.objectContaining({ targets: expect.arrayContaining([expect.objectContaining(expected)]) })
      );
    });

    it('sends a correct query when table name contains a dot', async () => {
      const ds = cloneDeep(mockDatasource);
      const frame = arrayToDataFrame([{ name: 'foo', type: 'string', table: 'table' }]);
      const spyOnQuery = jest.spyOn(ds, 'query').mockImplementation((_) => of({ data: [frame] }));

      await ds.fetchColumnsFromTable('', 'table.name');
      const expected = { rawSql: 'DESC TABLE "table.name"' };

      expect(spyOnQuery).toHaveBeenCalledWith(
        expect.objectContaining({ targets: expect.arrayContaining([expect.objectContaining(expected)]) })
      );
    });

    it('reads only the schema, never the JSON path probe', async () => {
      const ds = cloneDeep(mockDatasource);
      const frame = arrayToDataFrame([{ name: 'payload', type: 'JSON' }]);
      const spyOnQuery = jest.spyOn(ds, 'query').mockImplementation(() => of({ data: [frame] }));

      const columns = await ds.fetchColumnsFromTable('db_name', 'table_name');

      expect(spyOnQuery).toHaveBeenCalledTimes(1);
      expect(columns).toEqual([{ name: 'payload', type: 'JSON', label: 'payload', picklistValues: [] }]);
    });
  });

  describe('fetchSqlFunctions', () => {
    const countIf = {
      name: 'countIf',
      is_aggregate: 1,
      case_insensitive: 0,
      alias_to: '',
      origin: 'System',
      description: 'Counts the rows that match.',
      syntax: 'countIf(cond)',
      arguments: '- `cond`: The condition.',
      returned_value: 'The number of rows.',
      examples: 'SELECT countIf(x > 1)',
      categories: 'Aggregate Functions',
    };

    it('selects only the columns of system.functions that the server has', async () => {
      const ds = cloneDeep(mockDatasource);
      const frame = arrayToDataFrame([countIf]);
      const spyOnQuery = jest.spyOn(ds, 'query').mockImplementation(() => of({ data: [frame] }));

      await ds.fetchSqlFunctions();

      const sql = spyOnQuery.mock.calls[0][0].targets[0].rawSql.replace(/\s+/g, ' ').trim();
      expect(sql).toBe(
        "SELECT COLUMNS('^(name|is_aggregate|case_insensitive|alias_to|origin|description|syntax|arguments|returned_value|examples|categories)$') FROM system.functions LIMIT 10000"
      );
    });

    it('reads every column by its name', async () => {
      const ds = cloneDeep(mockDatasource);
      const { categories, ...rest } = countIf;
      // The same columns in another order than the query names them.
      const frame = arrayToDataFrame([{ categories, ...rest }]);
      jest.spyOn(ds, 'query').mockImplementation(() => of({ data: [frame] }));

      expect(await ds.fetchSqlFunctions()).toEqual([
        {
          name: 'countIf',
          isAggregate: true,
          caseInsensitive: false,
          aliasTo: '',
          origin: 'System',
          description: 'Counts the rows that match.',
          syntax: 'countIf(cond)',
          arguments: '- `cond`: The condition.',
          returnedValue: 'The number of rows.',
          examples: 'SELECT countIf(x > 1)',
          categories: 'Aggregate Functions',
        },
      ]);
    });

    it('leaves the documentation empty on a server without its columns', async () => {
      const ds = cloneDeep(mockDatasource);
      // The columns of system.functions on ClickHouse 23.3.
      const frame = arrayToDataFrame([
        { name: 'plus', is_aggregate: 0, case_insensitive: 0, alias_to: '', origin: 'System', description: 'Adds.' },
      ]);
      jest.spyOn(ds, 'query').mockImplementation(() => of({ data: [frame] }));

      expect(await ds.fetchSqlFunctions()).toEqual([
        {
          name: 'plus',
          isAggregate: false,
          caseInsensitive: false,
          aliasTo: '',
          origin: 'System',
          description: 'Adds.',
          syntax: '',
          arguments: '',
          returnedValue: '',
          examples: '',
          categories: '',
        },
      ]);
    });

    it('takes every function for a system function on a server without the origin column', async () => {
      const ds = cloneDeep(mockDatasource);
      // The columns of system.functions on ClickHouse 21.8.
      const frame = arrayToDataFrame([{ name: '__getScalar', is_aggregate: 0, case_insensitive: 0, alias_to: '' }]);
      jest.spyOn(ds, 'query').mockImplementation(() => of({ data: [frame] }));

      const [fn] = await ds.fetchSqlFunctions();

      expect(fn.origin).toBe('System');
      expect(fn.description).toBe('');
    });

    it('returns no functions when the query fails', async () => {
      const ds = cloneDeep(mockDatasource);
      jest.spyOn(ds, 'query').mockImplementation(() => of({ data: [arrayToDataFrame([])] }));

      expect(await ds.fetchSqlFunctions()).toEqual([]);
    });
  });

  describe('getMetricTableFeatures', () => {
    it('reports a failed DESC TABLE instead of guessing the attribute layout, and reads again next time', async () => {
      const ds = cloneDeep(mockDatasource);
      const fetchColumns = jest.spyOn(ds, 'fetchColumns').mockResolvedValueOnce([]);

      await expect(ds.getMetricTableFeatures('db_name', 'otel_metrics_gauge')).rejects.toThrow('otel_metrics_gauge');

      // The empty list was not kept, so asking again reads the schema instead of the failure.
      fetchColumns.mockResolvedValueOnce([
        { name: 'Attributes', type: 'JSON', label: 'Attributes', picklistValues: [] },
      ]);
      await expect(ds.getMetricTableFeatures('db_name', 'otel_metrics_gauge')).resolves.toEqual({
        jsonAttributes: true,
      });
      expect(fetchColumns).toHaveBeenCalledTimes(2);
    });
  });

  describe('fetchJSONPathColumns', () => {
    const schema: TableColumn[] = [
      { name: 'ts', type: 'DateTime', label: 'ts', picklistValues: [] },
      { name: 'payload', type: 'JSON', label: 'payload', picklistValues: [] },
      { name: 'extra', type: 'Nullable(JSON)', label: 'extra', picklistValues: [] },
    ];
    const probedColumn = (sql: string) => sql.match(/distinctJSONPathsAndTypes\("(\w+)"\)/)?.[1];

    it('returns the paths of each JSON column, in schema order', async () => {
      const ds = cloneDeep(mockDatasource);
      const spyOnQuery = jest.spyOn(ds, 'query').mockImplementation((request) => {
        const column = probedColumn(request.targets[0].rawSql ?? '');
        return of({ data: [arrayToDataFrame([{ path: `${column}_path`, type: 'String' }])] });
      });

      const paths = await ds.fetchJSONPathColumns('db_name', 'table_name', schema);

      expect(paths.map((c) => c.name)).toEqual(['payload.payload_path', 'extra.extra_path']);
      expect(spyOnQuery).toHaveBeenCalledTimes(2);
    });

    it('issues no query for a table without JSON columns', async () => {
      const ds = cloneDeep(mockDatasource);
      const spyOnQuery = jest.spyOn(ds, 'query');

      expect(await ds.fetchJSONPathColumns('db_name', 'table_name', [schema[0]])).toEqual([]);
      expect(spyOnQuery).not.toHaveBeenCalled();
    });

    it('issues no query when key and path discovery is disabled', async () => {
      const ds = cloneDeep(mockDatasource);
      ds.settings.jsonData.enableMapKeysDiscovery = false;
      const spyOnQuery = jest.spyOn(ds, 'query');

      expect(await ds.fetchJSONPathColumns('db_name', 'table_name', schema)).toEqual([]);
      expect(spyOnQuery).not.toHaveBeenCalled();
    });

    it('returns no paths for a column whose probe fails', async () => {
      const ds = cloneDeep(mockDatasource);
      const error = { message: 'Code: 497. DB::Exception: Not enough privileges. (ACCESS_DENIED)' };
      jest
        .spyOn(ds, 'query')
        .mockImplementation(() => of({ data: [], state: LoadingState.Error, error, errors: [error] }));

      expect(await ds.fetchJSONPathColumns('db_name', 'table_name', schema)).toEqual([]);
    });

    it('probes one column at a time', async () => {
      const ds = cloneDeep(mockDatasource);
      const first = new Subject<DataQueryResponse>();
      const spyOnQuery = jest
        .spyOn(ds, 'query')
        .mockImplementation((request) =>
          probedColumn(request.targets[0].rawSql ?? '') === 'payload' ? first : of({ data: [arrayToDataFrame([])] })
        );

      const pending = ds.fetchJSONPathColumns('db_name', 'table_name', schema);
      expect(spyOnQuery).toHaveBeenCalledTimes(1);

      first.next({ data: [arrayToDataFrame([{ path: 'p', type: 'String' }])] });
      first.complete();

      expect((await pending).map((c) => c.name)).toEqual(['payload.p']);
      expect(spyOnQuery).toHaveBeenCalledTimes(2);
    });
  });

  describe('getEditorColumnsCached', () => {
    const schemaFrame = () => arrayToDataFrame([{ name: 'payload', type: 'JSON' }]);
    const pathsFrame = () => arrayToDataFrame([{ path: 'http.status', type: 'Int64' }]);
    const mockQueries = (ds: Datasource) =>
      jest.spyOn(ds, 'query').mockImplementation((request) => {
        const sql = request.targets[0].rawSql ?? '';
        return of({ data: [sql.includes('distinctJSONPathsAndTypes') ? pathsFrame() : schemaFrame()] });
      });

    it('returns the schema columns followed by the JSON paths', async () => {
      const ds = cloneDeep(mockDatasource);
      mockQueries(ds);

      const columns = await ds.getEditorColumnsCached('db_name', 'table_name');

      expect(columns.map((c) => c.name)).toEqual(['payload', 'payload.http.status']);
    });

    it('shares one fetch between concurrent and later requests for the same table', async () => {
      const ds = cloneDeep(mockDatasource);
      const spyOnQuery = mockQueries(ds);

      await Promise.all([
        ds.getEditorColumnsCached('db_name', 'table_name'),
        ds.getEditorColumnsCached('db_name', 'table_name'),
      ]);
      await ds.getEditorColumnsCached('db_name', 'table_name');

      expect(spyOnQuery).toHaveBeenCalledTimes(2);
    });

    it('fetches each table once', async () => {
      const ds = cloneDeep(mockDatasource);
      const spyOnQuery = mockQueries(ds);

      await ds.getEditorColumnsCached('db_name', 'table_name');
      await ds.getEditorColumnsCached('db_name', 'other_table');

      expect(spyOnQuery).toHaveBeenCalledTimes(4);
    });
  });

  describe('fetchColumnsFromAliasTable', () => {
    it('sends a correct query when full table name is provided', async () => {
      const ds = cloneDeep(mockDatasource);
      const frame = arrayToDataFrame([{ name: 'foo', type: 'string', table: 'table' }]);
      const spyOnQuery = jest.spyOn(ds, 'query').mockImplementation((_request) => of({ data: [frame] }));
      await ds.fetchColumnsFromAliasTable('"db_name"."table_name"');
      const expected = { rawSql: 'SELECT alias, select, "type" FROM "db_name"."table_name"' };

      expect(spyOnQuery).toHaveBeenCalledWith(
        expect.objectContaining({ targets: expect.arrayContaining([expect.objectContaining(expected)]) })
      );
    });
  });

  describe('getAliasTable', () => {
    it('returns the matching table alias', async () => {
      const ds = cloneDeep(mockDatasource);
      ds.settings.jsonData.aliasTables = [
        {
          targetDatabase: 'db_name',
          targetTable: 'table_name',
          aliasDatabase: 'alias_db',
          aliasTable: 'alias_table',
        },
      ];
      const result = ds.getAliasTable('db_name', 'table_name');
      const expected = '"alias_db"."alias_table"';

      expect(result).toBe(expected);
    });

    it('returns null when no alias matches found', async () => {
      const ds = cloneDeep(mockDatasource);
      ds.settings.jsonData.aliasTables = [
        {
          targetDatabase: 'db_name',
          targetTable: 'table_name',
          aliasDatabase: 'alias_db',
          aliasTable: 'alias_table',
        },
      ];
      const result = ds.getAliasTable('other_db', 'other_table');
      expect(result).toBeNull();
    });
  });

  describe('filterQuery', () => {
    it('returns true for a non-hidden query with SQL', () => {
      expect(mockDatasource.filterQuery({ refId: '1', rawSql: 'SELECT 1' } as CHQuery)).toBe(true);
    });

    it('returns true when hide is false and SQL is present', () => {
      expect(mockDatasource.filterQuery({ refId: '1', hide: false, rawSql: 'SELECT 1' } as CHQuery)).toBe(true);
    });

    it('returns false when hide is true', () => {
      expect(mockDatasource.filterQuery({ refId: '1', hide: true, rawSql: 'SELECT 1' } as CHQuery)).toBe(false);
    });

    it('skips only an empty-rawSql logs builder query (its transient pre-schema state)', () => {
      // A logs builder query has an empty rawSql until its columns resolve (e.g. a non-OTel table
      // in the compact editor before the schema fetch returns). Running it would 400 at the backend.
      const emptyLogsBuilder = {
        refId: '1',
        rawSql: '',
        editorType: EditorType.Builder,
        builderOptions: { queryType: QueryType.Logs },
      } as CHQuery;
      const blankLogsBuilder = {
        refId: '1',
        rawSql: '   ',
        editorType: EditorType.Builder,
        builderOptions: { queryType: QueryType.Logs },
      } as CHQuery;
      expect(mockDatasource.filterQuery(emptyLogsBuilder)).toBe(false);
      expect(mockDatasource.filterQuery(blankLogsBuilder)).toBe(false);
    });

    it('runs an empty-rawSql query that is not a logs builder query, so its error still surfaces', () => {
      // The guard is narrowed to the transient logs-builder case only. An empty SQL-editor query (or
      // any other type) runs as before, so a broken query errors visibly instead of failing silently.
      expect(mockDatasource.filterQuery({ refId: '1', rawSql: '', editorType: EditorType.SQL } as CHQuery)).toBe(true);
      expect(mockDatasource.filterQuery({ refId: '1' } as CHQuery)).toBe(true);
    });
  });

  describe('query', () => {
    it('attaches timezone metadata to targets', async () => {
      const instance = cloneDeep(mockDatasource);
      const spy = jest
        .spyOn(DataSourceWithBackend.prototype, 'query')
        .mockImplementation((_request) => of({ data: [toDataFrame([])] }));
      instance.query({
        targets: [{ refId: '1' }, { refId: '2', hide: false }] as DataQuery[],
        timezone: 'UTC',
      } as any);

      expect(spy).toHaveBeenCalledWith({
        targets: [
          { refId: '1', meta: { timezone: 'UTC' } },
          { refId: '2', hide: false, meta: { timezone: 'UTC' } },
        ],
        timezone: 'UTC',
      });
    });

    // Regression guards for #1931: a crash during frontend response
    // processing must produce a visible error response, not an unshaped
    // throw that leaves the panel spinning forever.
    it('emits an error response when response transformation throws', async () => {
      const instance = cloneDeep(mockDatasource);
      const consoleSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
      // A frame with no `fields` makes the trace/log link transforms throw,
      // same crash class as the TypeError fixed by #1920.
      jest
        .spyOn(DataSourceWithBackend.prototype, 'query')
        .mockImplementation((_request) => of({ data: [{ refId: '1' }] } as any));

      const response = await lastValueFrom(
        instance.query({
          targets: [{ refId: '1' }] as DataQuery[],
          timezone: 'UTC',
        } as any)
      );

      expect(response.state).toBe(LoadingState.Error);
      expect(response.data).toEqual([]);
      expect(response.errors?.[0]?.message).toBeTruthy();
      consoleSpy.mockRestore();
    });

    it('emits an error response when the backend query observable errors', async () => {
      const instance = cloneDeep(mockDatasource);
      const consoleSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
      jest
        .spyOn(DataSourceWithBackend.prototype, 'query')
        .mockImplementation((_request) => throwError(() => ({ data: { message: 'connection refused' } })));

      const response = await lastValueFrom(
        instance.query({
          targets: [{ refId: '1' }] as DataQuery[],
          timezone: 'UTC',
        } as any)
      );

      expect(response.state).toBe(LoadingState.Error);
      expect(response.data).toEqual([]);
      expect(response.errors?.[0]?.message).toBe('connection refused');
      consoleSpy.mockRestore();
    });

    // End-to-end guard for the discovered-fields fold: query() runs foldDiscoveredLogFieldsIntoLabels
    // on the backend response, so a logs Builder query whose datasource configures a column via the
    // Columns setting must come back with that column folded into `labels` and dropped as a standalone
    // frame field. This mirrors the pure-fold assertion in utils.test.ts, but through the real query()
    // pipeline.
    it('folds a configured column into labels through the query() pipeline', async () => {
      const instance = cloneDeep(mockDatasource);
      // The fold is gated on the datasource's configured Columns setting (additionalColumns).
      instance.settings.jsonData.logs = { ...instance.settings.jsonData.logs, additionalColumns: ['ServiceName'] };

      const logsQuery: CHBuilderQuery = {
        refId: 'A',
        editorType: EditorType.Builder,
        rawSql: '',
        pluginVersion: '',
        builderOptions: {
          database: 'otel',
          table: 'otel_logs',
          queryType: QueryType.Logs,
          columns: [
            { name: 'Timestamp', hint: ColumnHint.Time },
            { name: 'Body', hint: ColumnHint.LogMessage },
            { name: 'ServiceName', type: 'String' }, // configured via the Columns setting -> folds into labels
          ],
        },
      };

      // Backend frame carries the role fields, the scalar ServiceName field, and an existing labels
      // field (JSON string, the backend-serialized shape). The trace/log-link transform is a no-op
      // here since there is no traceID field, so the fold is the only thing that mutates the frame.
      const backendFrame: DataFrame = {
        refId: 'A',
        length: 1,
        fields: [
          { name: 'Timestamp', type: FieldType.time, config: {}, values: [1] } as Field,
          { name: 'Body', type: FieldType.string, config: {}, values: ['hello'] } as Field,
          { name: 'ServiceName', type: FieldType.string, config: {}, values: ['cart'] } as Field,
          {
            name: 'labels',
            type: FieldType.other,
            config: {},
            values: ['{"LogAttributes.http.method":"GET"}'],
          } as Field,
        ],
      };

      jest
        .spyOn(DataSourceWithBackend.prototype, 'query')
        .mockImplementation((_request) => of({ data: [backendFrame] }));

      const response: DataQueryResponse = await lastValueFrom(
        instance.query({
          targets: [logsQuery] as CHQuery[],
          timezone: 'UTC',
        } as DataQueryRequest<CHQuery>)
      );

      const frame = response.data[0] as DataFrame;
      // ServiceName removed as a standalone field; role fields + labels kept.
      expect(frame.fields.map((f) => f.name)).toEqual(['Timestamp', 'Body', 'labels']);
      // ServiceName folded into labels next to the existing attribute key, written back as a JSON
      // string in the same shape it arrived in.
      const labels = frame.fields.find((f) => f.name === 'labels')!.values[0];
      expect(JSON.parse(labels)).toEqual({ 'LogAttributes.http.method': 'GET', ServiceName: 'cart' });
    });

    // On Grafana 12.4 and later, log details drop plain fields when every label of a row is in a named
    // group. A SQL logs query that selects the OTel attribute maps gets only grouped labels, so query()
    // folds its plain columns into `labels` (foldSqlLogFieldsIntoLabels) to keep them in log details.
    it('folds the plain columns of a SQL logs query with OTel attribute maps into labels', async () => {
      const instance = cloneDeep(mockDatasource);
      const sqlQuery: CHSqlQuery = {
        refId: 'A',
        editorType: EditorType.SQL,
        pluginVersion: '',
        format: 2,
        rawSql:
          "SELECT Timestamp AS timestamp, Body AS body, SeverityText AS level, ServiceName, ResourceAttributes['k8s.pod.name'] AS pod, LogAttributes, ResourceAttributes FROM otel.otel_logs",
      };
      const backendFrame: DataFrame = {
        refId: 'A',
        length: 1,
        meta: { preferredVisualisationType: 'logs' },
        fields: [
          { name: 'timestamp', type: FieldType.time, config: {}, values: [1] } as Field,
          { name: 'body', type: FieldType.string, config: {}, values: ['GET /cart'] } as Field,
          { name: 'level', type: FieldType.string, config: {}, values: ['info'] } as Field,
          { name: 'ServiceName', type: FieldType.string, config: {}, values: ['cart'] } as Field,
          { name: 'pod', type: FieldType.string, config: {}, values: ['cart-7d9f'] } as Field,
          {
            name: 'labels',
            type: FieldType.other,
            config: {},
            values: [{ 'ResourceAttributes.k8s.pod.name': 'cart-7d9f', 'LogAttributes.event.name': 'proxy.access' }],
          } as Field,
        ],
      };

      jest
        .spyOn(DataSourceWithBackend.prototype, 'query')
        .mockImplementation((_request) => of({ data: [backendFrame] }));

      const response: DataQueryResponse = await lastValueFrom(
        instance.query({
          targets: [sqlQuery] as CHQuery[],
          timezone: 'UTC',
        } as DataQueryRequest<CHQuery>)
      );

      const frame = response.data[0] as DataFrame;
      expect(frame.fields.map((f) => f.name)).toEqual(['timestamp', 'body', 'level', 'labels']);
      expect(frame.fields.find((f) => f.name === 'labels')!.values[0]).toEqual({
        'ResourceAttributes.k8s.pod.name': 'cart-7d9f',
        'LogAttributes.event.name': 'proxy.access',
        ServiceName: 'cart',
        pod: 'cart-7d9f',
      });
    });

    it('leaves a SQL logs query without OTel attribute maps as is', async () => {
      const instance = cloneDeep(mockDatasource);
      const sqlQuery: CHSqlQuery = {
        refId: 'A',
        editorType: EditorType.SQL,
        pluginVersion: '',
        format: 2,
        rawSql: 'SELECT Timestamp AS timestamp, Body AS body, SeverityText AS level, ServiceName FROM otel.otel_logs',
      };
      const backendFrame: DataFrame = {
        refId: 'A',
        length: 1,
        meta: { preferredVisualisationType: 'logs' },
        fields: [
          { name: 'timestamp', type: FieldType.time, config: {}, values: [1] } as Field,
          { name: 'body', type: FieldType.string, config: {}, values: ['GET /cart'] } as Field,
          { name: 'level', type: FieldType.string, config: {}, values: ['info'] } as Field,
          { name: 'ServiceName', type: FieldType.string, config: {}, values: ['cart'] } as Field,
        ],
      };

      jest
        .spyOn(DataSourceWithBackend.prototype, 'query')
        .mockImplementation((_request) => of({ data: [backendFrame] }));

      const response: DataQueryResponse = await lastValueFrom(
        instance.query({
          targets: [sqlQuery] as CHQuery[],
          timezone: 'UTC',
        } as DataQueryRequest<CHQuery>)
      );

      expect((response.data[0] as DataFrame).fields.map((f) => f.name)).toEqual([
        'timestamp',
        'body',
        'level',
        'ServiceName',
      ]);
    });
  });

  describe('SupplementaryQueriesSupport', () => {
    const query: CHBuilderQuery = {
      pluginVersion: '',
      refId: '42',
      editorType: EditorType.Builder,
      rawSql: 'SELECT * FROM system.numbers LIMIT 1',
      builderOptions: {
        database: 'default',
        table: 'logs',
        queryType: QueryType.Logs,
        mode: BuilderMode.List,
        columns: [
          { name: 'created_at', hint: ColumnHint.Time },
          { name: 'level', hint: ColumnHint.LogLevel },
        ],
      },
    };
    const request: DataQueryRequest<CHQuery> = {
      app: CoreApp.Explore,
      interval: '1s',
      intervalMs: 1000,
      range: {} as TimeRange,
      requestId: '',
      scopedVars: {
        __interval_ms: {
          text: '',
          value: 60001,
        },
      },
      startTime: 0,
      targets: [],
      timezone: '',
    };

    let datasource: Datasource;
    beforeEach(() => {
      datasource = cloneDeep(mockDatasource);
    });

    /** A SQL editor logs target carrying the given raw SQL. */
    const sqlLogsTarget = (rawSql: string): CHQuery =>
      ({
        pluginVersion: '',
        refId: 'A',
        editorType: EditorType.SQL,
        queryType: QueryType.Logs,
        rawSql,
      }) as CHQuery;

    const mockDefaultLogColumns = () =>
      jest.spyOn(datasource, 'getDefaultLogsColumns').mockReturnValue(
        new Map<ColumnHint, string>([
          [ColumnHint.Time, 'created_at'],
          [ColumnHint.LogLevel, 'level'],
        ])
      );

    describe('getSupportedSupplementaryQueryTypes', () => {
      it('should offer nothing when no target is a logs query', async () => {
        // There is nothing to draw for a non-logs pane, and advertising a type without emitting
        // a target would replace Grafana's fallback with an empty state.
        const dsRequest = { targets: [{ editorType: EditorType.Builder }] } as DataQueryRequest<CHQuery>;
        const result = datasource.getSupportedSupplementaryQueryTypes(dsRequest);
        expect(result).toEqual([]);
      });

      it('should return LogsVolume and LogsSample when all targets use Builder editor', async () => {
        jest.spyOn(datasource, 'getDefaultLogsTable').mockReturnValue('logs');
        const dsRequest: DataQueryRequest<CHQuery> = {
          ...request,
          targets: [
            {
              ...query,
              editorType: EditorType.Builder,
            },
          ],
        };
        const result = datasource.getSupportedSupplementaryQueryTypes(dsRequest);
        expect(result).toEqual([SupplementaryQueryType.LogsVolume, SupplementaryQueryType.LogsSample]);
      });

      it('should return empty array when a SQL editor target cannot be aggregated', async () => {
        // No default log columns configured, so there is no column to bucket on.
        jest.spyOn(datasource, 'getDefaultLogsColumns').mockReturnValue(new Map<ColumnHint, string>());
        const dsRequest: DataQueryRequest<CHQuery> = {
          ...request,
          targets: [sqlLogsTarget('SELECT Timestamp, Body FROM otel_logs LIMIT 100')],
        };
        const result = datasource.getSupportedSupplementaryQueryTypes(dsRequest);
        expect(result).toEqual([]);
      });

      it('should return LogsVolume (but not LogsSample) for an aggregatable SQL editor target', async () => {
        mockDefaultLogColumns();
        const dsRequest: DataQueryRequest<CHQuery> = {
          ...request,
          targets: [sqlLogsTarget('SELECT created_at, level FROM logs ORDER BY created_at DESC LIMIT 100')],
        };
        const result = datasource.getSupportedSupplementaryQueryTypes(dsRequest);
        expect(result).toEqual([SupplementaryQueryType.LogsVolume]);
      });

      it('should decline for the whole request when one SQL target is not aggregatable', async () => {
        mockDefaultLogColumns();
        // All or nothing: Grafana renders one stacked histogram for the pane, so emitting
        // volume for a subset of targets would show a silent under-count.
        const dsRequest: DataQueryRequest<CHQuery> = {
          ...request,
          targets: [
            { ...query, editorType: EditorType.Builder },
            sqlLogsTarget('SELECT created_at FROM logs SETTINGS max_threads = 4'),
          ],
        };
        expect(datasource.getSupportedSupplementaryQueryTypes(dsRequest)).toEqual([]);
      });

      it('should ignore hidden targets when deciding', async () => {
        mockDefaultLogColumns();
        jest.spyOn(datasource, 'getDefaultLogsTable').mockReturnValue('logs');
        const dsRequest: DataQueryRequest<CHQuery> = {
          ...request,
          targets: [
            { ...query, editorType: EditorType.Builder },
            { ...sqlLogsTarget('SELECT anything FROM nowhere SETTINGS x = 1'), hide: true },
          ],
        };
        expect(datasource.getSupportedSupplementaryQueryTypes(dsRequest)).toEqual([
          SupplementaryQueryType.LogsVolume,
          SupplementaryQueryType.LogsSample,
        ]);
      });

      it('should offer LogsVolume for a hand-typed SQL query that declares no query type', async () => {
        mockDefaultLogColumns();
        const dsRequest: DataQueryRequest<CHQuery> = {
          ...request,
          targets: [
            {
              pluginVersion: '',
              refId: 'A',
              editorType: EditorType.SQL,
              format: 1,
              rawSql: 'SELECT created_at, level FROM logs ORDER BY created_at DESC LIMIT 10',
            } as CHQuery,
          ],
        };
        expect(datasource.getSupportedSupplementaryQueryTypes(dsRequest)).toEqual([SupplementaryQueryType.LogsVolume]);
      });

      it('should offer nothing for a SQL query that neither declares logs nor aggregates', async () => {
        mockDefaultLogColumns();
        const dsRequest: DataQueryRequest<CHQuery> = {
          ...request,
          targets: [
            {
              pluginVersion: '',
              refId: 'A',
              editorType: EditorType.SQL,
              format: 1,
              rawSql: 'SELECT count() FROM logs',
            } as CHQuery,
          ],
        };
        expect(datasource.getSupportedSupplementaryQueryTypes(dsRequest)).toEqual([]);
      });

      it('should offer nothing for a single SQL target that explicitly declares Table', async () => {
        mockDefaultLogColumns();
        const dsRequest: DataQueryRequest<CHQuery> = {
          ...request,
          targets: [{ ...sqlLogsTarget('SELECT created_at, level FROM logs LIMIT 10'), queryType: QueryType.Table }],
        };
        expect(datasource.getSupportedSupplementaryQueryTypes(dsRequest)).toEqual([]);
      });

      it('should not let an explicit Table target inflate a sibling logs histogram', async () => {
        mockDefaultLogColumns();
        jest.spyOn(datasource, 'getDefaultLogsTable').mockReturnValue('logs');
        jest.spyOn(logs, 'getIntervalInfo').mockReturnValue({ interval: '1d' });
        const dsRequest: DataQueryRequest<CHQuery> = {
          ...request,
          targets: [
            { ...query, refId: 'A', editorType: EditorType.Builder },
            {
              ...sqlLogsTarget('SELECT created_at, level FROM logs ORDER BY created_at DESC LIMIT 10'),
              refId: 'B',
              queryType: QueryType.Table,
              format: 1,
            },
          ],
        };

        expect(datasource.getSupportedSupplementaryQueryTypes(dsRequest)).toContain(SupplementaryQueryType.LogsVolume);
        const emitted = datasource.getSupplementaryRequest(SupplementaryQueryType.LogsVolume, dsRequest);
        expect(emitted?.targets.map((t) => t.refId)).toEqual(['log-volume-A']);
      });

      it('should return [] rather than propagate when a target throws', async () => {
        jest.spyOn(datasource, 'getSupplementaryLogsVolumeQuery').mockImplementation(() => {
          throw new Error('boom');
        });
        const consoleSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});
        const dsRequest: DataQueryRequest<CHQuery> = {
          ...request,
          targets: [{ ...query, editorType: EditorType.Builder }],
        };

        expect(datasource.getSupportedSupplementaryQueryTypes(dsRequest)).not.toContain(
          SupplementaryQueryType.LogsVolume
        );
        expect(consoleSpy).toHaveBeenCalled();
        consoleSpy.mockRestore();
      });

      it('should offer LogsSample for a builder Table query on the default logs table', async () => {
        jest.spyOn(datasource, 'getDefaultLogsTable').mockReturnValue('logs');
        const dsRequest: DataQueryRequest<CHQuery> = {
          ...request,
          targets: [
            {
              ...query,
              editorType: EditorType.Builder,
              builderOptions: { ...query.builderOptions, queryType: QueryType.Table },
            },
          ],
        };
        expect(datasource.getSupportedSupplementaryQueryTypes(dsRequest)).toContain(SupplementaryQueryType.LogsSample);
      });

      it('should return both types when called without a request', async () => {
        expect(datasource.getSupportedSupplementaryQueryTypes()).toEqual([
          SupplementaryQueryType.LogsVolume,
          SupplementaryQueryType.LogsSample,
        ]);
      });
    });

    describe('getSupplementaryLogsVolumeQuery', () => {
      it('should return undefined if any of the conditions are not met', async () => {
        [QueryType.Table, QueryType.TimeSeries, QueryType.Traces].forEach((queryType) => {
          expect(
            datasource.getSupplementaryLogsVolumeQuery(request, {
              ...query,
              builderOptions: {
                ...query.builderOptions,
                queryType,
              },
            })
          ).toBeUndefined();
        });
        [BuilderMode.Aggregate, BuilderMode.Trend].forEach((mode) => {
          expect(
            datasource.getSupplementaryLogsVolumeQuery(request, {
              ...query,
              builderOptions: {
                ...query.builderOptions,
                mode,
              },
            })
          ).toBeUndefined();
        });
        expect(
          datasource.getSupplementaryLogsVolumeQuery(request, {
            ...query,
            editorType: EditorType.SQL,
            queryType: undefined,
          })
        ).toBeUndefined();
        expect(
          datasource.getSupplementaryLogsVolumeQuery(request, {
            ...query,
            builderOptions: {
              ...query.builderOptions,
              database: '',
            },
          })
        ).toBeUndefined();
        expect(
          datasource.getSupplementaryLogsVolumeQuery(request, {
            ...query,
            builderOptions: {
              ...query.builderOptions,
              table: '',
            },
          })
        ).toBeUndefined();
        expect(
          datasource.getSupplementaryLogsVolumeQuery(request, {
            ...query,
            builderOptions: {
              ...query.builderOptions,
              columns: query.builderOptions.columns?.filter((c) => c.hint !== ColumnHint.Time),
            } as QueryBuilderOptions,
          })
        ).toBeUndefined();
      });

      it('should render a basic query if we have no log level field set', async () => {
        jest
          .spyOn(logs, 'getTimeFieldRoundingClause')
          .mockReturnValue('toStartOfInterval("created_at", INTERVAL 1 DAY)');
        const result = datasource.getSupplementaryLogsVolumeQuery(request, {
          ...query,
          builderOptions: {
            ...query.builderOptions,
            columns: query.builderOptions.columns?.filter((c) => c.hint !== ColumnHint.LogLevel),
          } as QueryBuilderOptions,
        });
        expect(result?.rawSql).toEqual(
          'SELECT toStartOfInterval("created_at", INTERVAL 1 DAY) as "time", count(*) as logs ' +
            'FROM "default"."logs" ' +
            'GROUP BY time ' +
            'ORDER BY time ASC'
        );
      });

      it('should render a sophisticated log volume query when log level field is set', async () => {
        jest
          .spyOn(logs, 'getTimeFieldRoundingClause')
          .mockReturnValue('toStartOfInterval("created_at", INTERVAL 1 DAY)');
        const result = datasource.getSupplementaryLogsVolumeQuery(request, query);
        // Levels match exactly, `unknown` is their complement, and ifNull keeps a Nullable
        // column in the partition, so the stacked total equals count().
        expect(result?.rawSql).toEqual(
          `SELECT toStartOfInterval("created_at", INTERVAL 1 DAY) as "time", ` +
            `sum(ifNull(toString("level"), '') IN ('critical','fatal','crit','alert','emerg','emergency','CRITICAL','FATAL','CRIT','ALERT','EMERG','EMERGENCY','Critical','Fatal','Crit','Alert','Emerg','Emergency')) as critical, ` +
            `sum(ifNull(toString("level"), '') IN ('error','err','eror','ERROR','ERR','EROR','Error','Err','Eror')) as error, ` +
            `sum(ifNull(toString("level"), '') IN ('warn','warning','WARN','WARNING','Warn','Warning')) as warn, ` +
            `sum(ifNull(toString("level"), '') IN ('info','information','informational','notice','INFO','INFORMATION','INFORMATIONAL','NOTICE','Info','Information','Informational','Notice')) as info, ` +
            `sum(ifNull(toString("level"), '') IN ('debug','dbug','DEBUG','DBUG','Debug','Dbug')) as debug, ` +
            `sum(ifNull(toString("level"), '') IN ('trace','TRACE','Trace')) as trace, ` +
            `sum(ifNull(toString("level"), '') NOT IN ('critical','fatal','crit','alert','emerg','emergency','CRITICAL','FATAL','CRIT','ALERT','EMERG','EMERGENCY','Critical','Fatal','Crit','Alert','Emerg','Emergency','error','err','eror','ERROR','ERR','EROR','Error','Err','Eror','warn','warning','WARN','WARNING','Warn','Warning','info','information','informational','notice','INFO','INFORMATION','INFORMATIONAL','NOTICE','Info','Information','Informational','Notice','debug','dbug','DEBUG','DBUG','Debug','Dbug','trace','TRACE','Trace')) as unknown ` +
            `FROM "default"."logs" ` +
            `GROUP BY time ` +
            `ORDER BY time ASC`
        );
      });

      it('should apply the log message search using the real column name', () => {
        jest
          .spyOn(logs, 'getTimeFieldRoundingClause')
          .mockReturnValue('toStartOfInterval("created_at", INTERVAL 1 DAY)');
        const result = datasource.getSupplementaryLogsVolumeQuery(request, {
          ...query,
          builderOptions: {
            ...query.builderOptions,
            columns: [
              { name: 'created_at', hint: ColumnHint.Time },
              { name: 'Body', hint: ColumnHint.LogMessage },
            ],
            meta: { logMessageLike: 'found' },
          },
        });
        expect(result?.rawSql).toEqual(
          'SELECT toStartOfInterval("created_at", INTERVAL 1 DAY) as "time", count(*) as logs ' +
            'FROM "default"."logs" ' +
            "WHERE ( Body LIKE '%found%' ) " +
            'GROUP BY time ' +
            'ORDER BY time ASC'
        );
        // real column name, not the "body" alias that the volume query never projects
        expect(result?.rawSql).not.toContain('body LIKE');
      });

      it('should not apply a message filter when meta.logMessageLike is unset', () => {
        jest
          .spyOn(logs, 'getTimeFieldRoundingClause')
          .mockReturnValue('toStartOfInterval("created_at", INTERVAL 1 DAY)');
        const result = datasource.getSupplementaryLogsVolumeQuery(request, {
          ...query,
          builderOptions: {
            ...query.builderOptions,
            columns: [
              { name: 'created_at', hint: ColumnHint.Time },
              { name: 'Body', hint: ColumnHint.LogMessage },
            ],
          },
        });
        expect(result?.rawSql).not.toContain('LIKE');
      });

      it('should not apply a message filter when there is no log message column', () => {
        jest
          .spyOn(logs, 'getTimeFieldRoundingClause')
          .mockReturnValue('toStartOfInterval("created_at", INTERVAL 1 DAY)');
        const result = datasource.getSupplementaryLogsVolumeQuery(request, {
          ...query,
          builderOptions: {
            ...query.builderOptions,
            columns: [{ name: 'created_at', hint: ColumnHint.Time }],
            meta: { logMessageLike: 'found' },
          },
        });
        expect(result).toBeDefined();
        expect(result?.rawSql).not.toContain('LIKE');
      });

      const withinTimeRange = (hint: ColumnHint): Filter => ({
        type: 'datetime',
        operator: FilterOperator.WithInGrafanaTimeRange,
        filterType: 'custom',
        key: '',
        hint,
        condition: 'AND',
      });

      it.each([
        {
          name: 'a FilterTime filter falling back to the Time column',
          columns: [{ name: 'created_at', type: 'DateTime64(9)', hint: ColumnHint.Time }],
          filterHint: ColumnHint.FilterTime,
          filteredColumn: '"default"."logs"."created_at"',
        },
        {
          name: 'a Time filter falling back to the FilterTime column',
          columns: [{ name: 'created_date', type: 'DateTime', hint: ColumnHint.FilterTime }],
          filterHint: ColumnHint.Time,
          filteredColumn: '"default"."logs"."created_date"',
        },
        {
          name: 'a FilterTime filter with both time columns',
          columns: [
            { name: 'created_date', type: 'DateTime', hint: ColumnHint.FilterTime },
            { name: 'created_at', type: 'DateTime64(9)', hint: ColumnHint.Time },
          ],
          filterHint: ColumnHint.FilterTime,
          filteredColumn: '"default"."logs"."created_date"',
        },
        {
          name: 'a Time filter with both time columns',
          columns: [
            { name: 'created_date', type: 'DateTime', hint: ColumnHint.FilterTime },
            { name: 'created_at', type: 'DateTime64(9)', hint: ColumnHint.Time },
          ],
          filterHint: ColumnHint.Time,
          filteredColumn: '"default"."logs"."created_at"',
        },
        {
          name: 'a time column that shares the bucket alias name',
          columns: [{ name: 'time', type: 'DateTime64(3)', hint: ColumnHint.Time }],
          filterHint: ColumnHint.FilterTime,
          filteredColumn: '"default"."logs"."time"',
        },
      ])(
        'should filter the time range on the raw column, not the bucket, for $name',
        ({ columns, filterHint, filteredColumn }) => {
          const result = datasource.getSupplementaryLogsVolumeQuery(request, {
            ...query,
            builderOptions: { ...query.builderOptions, columns, filters: [withinTimeRange(filterHint)] },
          });

          expect(result?.rawSql).toContain(
            `WHERE ( ${filteredColumn} >= $__fromTime AND ${filteredColumn} <= $__toTime ) GROUP BY time`
          );
          expect(result?.rawSql).not.toContain('time >= $__fromTime');
        }
      );

      it('should take the time range filter type from the time column, as the logs query does', () => {
        const result = datasource.getSupplementaryLogsVolumeQuery(request, {
          ...query,
          builderOptions: {
            ...query.builderOptions,
            columns: [{ name: 'created_at', type: 'DateTime64(9)', hint: ColumnHint.Time }],
            filters: [{ ...withinTimeRange(ColumnHint.Time), type: '' } as Filter],
          },
        });

        expect(result?.rawSql).toContain(
          'WHERE ( "default"."logs"."created_at" >= $__fromTime AND "default"."logs"."created_at" <= $__toTime ) GROUP BY time'
        );
      });

      it('should filter the time range on the raw column when the min interval bucket is longer than the range', () => {
        const actualLogs = jest.requireActual<typeof logs>('./logs');
        const from = dateTime('2024-03-15T10:02:30Z');
        const to = dateTime('2024-03-15T10:17:30Z');
        let rawSql: string | undefined;
        jest.mocked(logs.getIntervalInfo).withImplementation(actualLogs.getIntervalInfo, () =>
          jest.mocked(logs.getTimeFieldRoundingClause).withImplementation(actualLogs.getTimeFieldRoundingClause, () => {
            rawSql = datasource.getSupplementaryRequest(SupplementaryQueryType.LogsVolume, {
              ...request,
              range: { from, to, raw: { from, to } },
              scopedVars: { __interval_ms: { text: '1000', value: 1000 } },
              targets: [
                {
                  ...query,
                  minInterval: '1h',
                  builderOptions: { ...query.builderOptions, filters: [withinTimeRange(ColumnHint.FilterTime)] },
                },
              ],
            })?.targets[0]?.rawSql;
          })
        );

        expect(rawSql).toContain('toStartOfInterval(toDateTime("created_at"), INTERVAL 1 HOUR) as "time"');
        expect(rawSql).toContain(
          'WHERE ( "default"."logs"."created_at" >= $__fromTime AND "default"."logs"."created_at" <= $__toTime ) GROUP BY time'
        );
        expect(rawSql).not.toContain('time >= $__fromTime');
      });
    });

    describe('getSupplementaryLogsVolumeQuery for SQL editor queries', () => {
      beforeEach(() => {
        mockDefaultLogColumns();
      });

      it('should wrap the user SQL as a derived table and drop the trailing ORDER BY and LIMIT', () => {
        const result = datasource.getSupplementaryLogsVolumeQuery(
          request,
          sqlLogsTarget("SELECT created_at, level FROM logs WHERE level = 'ERROR' ORDER BY created_at DESC LIMIT 100")
        );

        expect(result).toBeDefined();
        expect(result?.editorType).toBe(EditorType.SQL);
        // format 0 is what shapes the response into the stacked series Explore draws.
        expect(result?.format).toBe(0);
        expect(result?.queryType).toBe(QueryType.TimeSeries);
        expect(result?.refId).toBe('');
        // The row limit and ordering are what cap Grafana's own histogram, so they must go.
        expect(result?.rawSql).not.toContain('LIMIT');
        expect(result?.rawSql).not.toContain('ORDER BY created_at');
        // The user's filter rides along verbatim inside the subquery.
        expect(result?.rawSql).toContain("WHERE level = 'ERROR'");
        expect(result?.rawSql).toContain('FROM (');
        expect(result?.rawSql).toContain('GROUP BY "time"');
      });

      it('should bucket on the projected alias rather than the physical column', () => {
        const result = datasource.getSupplementaryLogsVolumeQuery(
          request,
          sqlLogsTarget('SELECT created_at AS ts, level AS lvl FROM logs LIMIT 10')
        );

        expect(result?.rawSql).toContain(
          'WHERE toDateTime(src."ts") >= $__fromTime AND toDateTime(src."ts") <= $__toTime'
        );
        expect(result?.rawSql).toContain('toString(src."lvl")');
      });

      it('should fall back to a single count series when the level column is not projected', () => {
        const result = datasource.getSupplementaryLogsVolumeQuery(
          request,
          sqlLogsTarget('SELECT created_at, message FROM logs LIMIT 10')
        );

        expect(result?.rawSql).toContain('count(*) AS "logs"');
        expect(result?.rawSql).not.toContain('toString(');
      });

      it('should return undefined for a hidden target', () => {
        expect(
          datasource.getSupplementaryLogsVolumeQuery(request, {
            ...sqlLogsTarget('SELECT created_at FROM logs'),
            hide: true,
          })
        ).toBeUndefined();
      });

      it('should build a volume query whatever query type the target declares', () => {
        // The SQL editor defaults queryType to Table, so a hand-written logs query usually does
        // not declare itself as logs. Whether to offer a histogram is the gate's decision.
        expect(
          datasource.getSupplementaryLogsVolumeQuery(request, {
            ...sqlLogsTarget('SELECT created_at, level FROM logs'),
            queryType: QueryType.Table,
          })
        ).toBeDefined();
      });

      it('should return undefined when the SQL cannot be safely aggregated', () => {
        // A subquery LIMIT must not be mistaken for a trailing one, but SETTINGS, LIMIT BY and
        // WITH FILL all change which rows exist and so must decline outright.
        [
          'SELECT created_at FROM logs SETTINGS max_threads = 4',
          'SELECT created_at FROM logs ORDER BY created_at LIMIT 2 BY level',
          'SELECT created_at FROM logs ORDER BY created_at WITH FILL STEP 1',
          'SELECT created_at FROM a UNION ALL SELECT created_at FROM b',
          'SELECT message, created_at FROM logs',
          'SELECT created_at - INTERVAL 5 HOUR AS created_at FROM logs',
        ].forEach((rawSql) => {
          expect(datasource.getSupplementaryLogsVolumeQuery(request, sqlLogsTarget(rawSql))).toBeUndefined();
        });
      });
    });

    describe('hidden targets', () => {
      it('should not build a volume query for a hidden builder target', () => {
        expect(datasource.getSupplementaryLogsVolumeQuery(request, { ...query, hide: true })).toBeUndefined();
      });

      it('should not build a sample query for a hidden builder target', () => {
        jest.spyOn(datasource, 'getDefaultLogsTable').mockReturnValue('logs');
        expect(datasource.getSupplementaryLogsSampleQuery({ ...query, hide: true })).toBeUndefined();
      });
    });

    describe('getSupplementaryLogsSampleQuery', () => {
      beforeEach(() => {
        jest.spyOn(datasource, 'getDefaultLogsTable').mockReturnValue('logs');
        jest.spyOn(datasource, 'getDefaultLogsColumns').mockReturnValue(
          new Map<ColumnHint, string>([
            [ColumnHint.Time, 'created_at'],
            [ColumnHint.LogLevel, 'level'],
          ])
        );
      });

      it('should return undefined if editorType is not Builder', () => {
        expect(
          datasource.getSupplementaryLogsSampleQuery({
            ...query,
            editorType: EditorType.SQL,
            queryType: undefined,
          } as any)
        ).toBeUndefined();
      });

      it('should return undefined if database is empty', () => {
        expect(
          datasource.getSupplementaryLogsSampleQuery({
            ...query,
            builderOptions: { ...query.builderOptions, database: '' },
          })
        ).toBeUndefined();
      });

      it('should return undefined if table does not match default logs table', () => {
        expect(
          datasource.getSupplementaryLogsSampleQuery({
            ...query,
            builderOptions: { ...query.builderOptions, table: 'other_table' },
          })
        ).toBeUndefined();
      });

      it('should return undefined if no time column is found', () => {
        expect(
          datasource.getSupplementaryLogsSampleQuery({
            ...query,
            builderOptions: { ...query.builderOptions, columns: [] },
          })
        ).toBeUndefined();
      });

      it('should return a Logs/List query with format 2, limit 100, ordered DESC by time', () => {
        const result = datasource.getSupplementaryLogsSampleQuery(query);
        expect(result).toBeDefined();
        expect(result?.format).toBe(2);
        expect(result?.editorType).toBe(EditorType.Builder);
        const bo = (result as CHBuilderQuery).builderOptions;
        expect(bo.queryType).toBe(QueryType.Logs);
        expect(bo.mode).toBe(BuilderMode.List);
        expect(bo.limit).toBe(100);
        expect(bo.database).toBe(query.builderOptions.database);
        expect(bo.table).toBe(query.builderOptions.table);
        // columns come from getDefaultLogsColumns()
        expect(bo.columns).toEqual([
          { hint: ColumnHint.Time, name: 'created_at' },
          { hint: ColumnHint.LogLevel, name: 'level' },
        ]);
        expect(bo.orderBy).toEqual([{ name: '', hint: ColumnHint.Time, dir: OrderByDirection.DESC }]);
      });

      it('should copy and resolve hint-based filters from the original query', () => {
        const hintedQuery: CHBuilderQuery = {
          ...query,
          builderOptions: {
            ...query.builderOptions,
            filters: [
              {
                hint: ColumnHint.LogLevel,
                key: '',
                operator: FilterOperator.Equals,
                value: 'error',
                type: 'string',
                filterType: 'custom',
                condition: 'AND',
              },
            ],
          },
        };
        const result = datasource.getSupplementaryLogsSampleQuery(hintedQuery) as CHBuilderQuery;
        expect(result).toBeDefined();
        // hint-based filter key should be resolved to the actual column name
        expect(result.builderOptions.filters![0].key).toBe('level');
      });

      it('should work for any Builder query type, not just Logs', () => {
        const timeSeriesQuery: CHBuilderQuery = {
          ...query,
          builderOptions: {
            ...query.builderOptions,
            queryType: QueryType.TimeSeries,
          },
        };
        const result = datasource.getSupplementaryLogsSampleQuery(timeSeriesQuery);
        expect(result).toBeDefined();
        expect((result as CHBuilderQuery).builderOptions.queryType).toBe(QueryType.Logs);
      });

      it('should apply the log message search using the real column name', () => {
        const result = datasource.getSupplementaryLogsSampleQuery({
          ...query,
          builderOptions: {
            ...query.builderOptions,
            columns: [
              { name: 'created_at', hint: ColumnHint.Time },
              { name: 'level', hint: ColumnHint.LogLevel },
              { name: 'Body', hint: ColumnHint.LogMessage },
            ],
            meta: { logMessageLike: 'found' },
          },
        }) as CHBuilderQuery;
        expect(result).toBeDefined();
        expect(result.rawSql).toContain("( Body LIKE '%found%' )");
        // real column name, not the "body" alias
        expect(result.rawSql).not.toContain('body LIKE');
        const appended = result.builderOptions.filters?.find((f) => f.key === 'Body');
        expect(appended).toMatchObject({
          key: 'Body',
          operator: FilterOperator.Like,
          value: 'found',
          type: 'string',
          filterType: 'custom',
          condition: 'AND',
        });
      });

      it('should not apply a message filter when meta.logMessageLike is unset', () => {
        const result = datasource.getSupplementaryLogsSampleQuery({
          ...query,
          builderOptions: {
            ...query.builderOptions,
            columns: [
              { name: 'created_at', hint: ColumnHint.Time },
              { name: 'Body', hint: ColumnHint.LogMessage },
            ],
          },
        }) as CHBuilderQuery;
        expect(result).toBeDefined();
        expect(result.rawSql).not.toContain('LIKE');
      });

      it('should not apply a message filter when there is no log message column', () => {
        const result = datasource.getSupplementaryLogsSampleQuery({
          ...query,
          builderOptions: {
            ...query.builderOptions,
            columns: [{ name: 'created_at', hint: ColumnHint.Time }],
            meta: { logMessageLike: 'found' },
          },
        }) as CHBuilderQuery;
        expect(result).toBeDefined();
        expect(result.rawSql).not.toContain('LIKE');
      });
    });

    describe('getSupplementaryRequest', () => {
      it('should return undefined for LogsSample if no targets produce a supplementary query', () => {
        jest.spyOn(Datasource.prototype, 'getSupplementaryLogsSampleQuery').mockReturnValue(undefined);
        expect(
          datasource.getSupplementaryRequest(SupplementaryQueryType.LogsSample, {
            targets: [{ refId: 'A', editorType: EditorType.Builder }],
          } as any)
        ).toBeUndefined();
      });

      it('should return a modified request with logs-sample targets', () => {
        const supplementaryQuery = { rawSql: 'SELECT * FROM logs', refId: '', format: 2 } as CHSqlQuery;
        jest.spyOn(Datasource.prototype, 'getSupplementaryLogsSampleQuery').mockReturnValue(supplementaryQuery);
        const result = datasource.getSupplementaryRequest(SupplementaryQueryType.LogsSample, {
          targets: [{ refId: 'A', editorType: EditorType.Builder, builderOptions: { queryType: QueryType.Logs } }],
        } as any);
        expect(result).toMatchObject({
          hideFromInspector: true,
          targets: [{ ...supplementaryQuery, refId: 'logs-sample-A' }],
        });
      });

      it('should return undefined if there are no supplementary queries for targets', async () => {
        jest.spyOn(Datasource.prototype, 'getSupplementaryLogsVolumeQuery').mockReturnValue(undefined);
        jest.spyOn(logs, 'getIntervalInfo').mockReturnValue({ interval: '1d' });
        expect(
          datasource.getSupplementaryRequest(SupplementaryQueryType.LogsVolume, {
            scopedVars: {
              __interval: {},
            },
            targets: ['foo', 'bar'],
          } as any)
        ).toBeUndefined();
      });

      it('applies the min interval of each target to its own volume query', async () => {
        // The histogram buckets from scopedVars.__interval_ms, which is shared by the whole
        // request, so a per-query floor only reaches it if it is folded in per target.
        const seen: Array<number | undefined> = [];
        jest.spyOn(Datasource.prototype, 'getSupplementaryLogsVolumeQuery').mockImplementation((volumeRequest: any) => {
          seen.push(volumeRequest.scopedVars.__interval_ms?.value);
          return { rawSql: 'supplementaryQuery', refId: '' } as CHSqlQuery;
        });
        jest.spyOn(logs, 'getIntervalInfo').mockReturnValue({ interval: '1m', intervalMs: 60000 });

        datasource.getSupplementaryRequest(SupplementaryQueryType.LogsVolume, {
          scopedVars: { __interval: {} },
          targets: [
            { refId: 'A', editorType: EditorType.Builder, builderOptions: { queryType: QueryType.Logs } },
            {
              refId: 'B',
              minInterval: '1h',
              editorType: EditorType.Builder,
              builderOptions: { queryType: QueryType.Logs },
            },
            {
              refId: 'C',
              minInterval: '1s',
              editorType: EditorType.Builder,
              builderOptions: { queryType: QueryType.Logs },
            },
          ],
          range: ['from', 'to'],
        } as any);

        // getSupportedSupplementaryQueryTypes probes each target first, so only the last three
        // calls are the real volume queries. A: no floor, B: raised to 1h, C: floor below the
        // derived interval, so unchanged.
        expect(seen.slice(-3)).toEqual([60000, 60 * 60 * 1000, 60000]);
      });

      it('should return a modified request with log-volume targets', async () => {
        const range = ['from', 'to'];
        const supplementaryQuery = {
          rawSql: 'supplementaryQuery',
          refId: '',
        } as CHSqlQuery;
        jest.spyOn(Datasource.prototype, 'getSupplementaryLogsVolumeQuery').mockReturnValue(supplementaryQuery);
        jest.spyOn(logs, 'getIntervalInfo').mockReturnValue({ interval: '1d' });
        const result = datasource.getSupplementaryRequest(SupplementaryQueryType.LogsVolume, {
          scopedVars: {
            __interval: {},
          },
          targets: [{ refId: 'A', editorType: EditorType.Builder, builderOptions: { queryType: QueryType.Logs } }],
          range,
        } as any);
        expect(result).toMatchObject({
          hideFromInspector: true,
          interval: '1d',
          scopedVars: {
            __interval: { text: '1d', value: '1d' },
          },
          targets: [{ ...supplementaryQuery, refId: 'log-volume-A' }],
          range,
        });
      });
    });
  });

  describe('modifyQuery', () => {
    const query: CHBuilderQuery = {
      pluginVersion: '',
      refId: 'A',
      editorType: EditorType.Builder,
      rawSql: '',
      builderOptions: {
        database: 'default',
        table: 'logs',
        queryType: QueryType.Logs,
        mode: BuilderMode.List,
        columns: [{ name: 'LogAttributes', hint: ColumnHint.LogAttributes, type: 'Map(String, String)' }],
      },
    };

    let datasource: Datasource;
    beforeEach(() => {
      datasource = cloneDeep(mockDatasource);
    });

    it('should correctly find merged value in log labels field', () => {
      const frame = {
        fields: [{ name: 'labels', values: { get: () => ({ ['LogAttributes.service_name']: 'value' }), length: 1 } }],
      } as any;

      const result = datasource.modifyQuery(query, {
        type: 'ADD_FILTER',
        options: { key: 'LogAttributes.service_name', value: 'value' },
        frame,
      } as any);

      expect((result as CHBuilderQuery).builderOptions.filters![0].mapKey).toBe('service_name');
    });

    describe('map-key attribute filter type resolution', () => {
      // Default OTel columns are stored without a type; a query loaded from the
      // Explore URL keeps them untyped. The attribute filter must still resolve
      // to Map bracket access, not the JSON dot path (which crashes ClickHouse).
      const untypedQuery: CHBuilderQuery = {
        pluginVersion: '',
        refId: 'A',
        editorType: EditorType.Builder,
        rawSql: '',
        builderOptions: {
          database: 'default',
          table: 'otel_logs',
          queryType: QueryType.Logs,
          mode: BuilderMode.List,
          columns: [{ name: 'LogAttributes', hint: ColumnHint.LogAttributes }],
        },
      };

      it('ADD_FILTER on an untyped log attribute uses Map bracket access', () => {
        const result = datasource.modifyQuery(untypedQuery, {
          type: 'ADD_FILTER',
          options: { key: 'LogAttributes.method', value: 'F' },
        } as any) as CHBuilderQuery;

        const filter = result.builderOptions.filters![0] as any;
        expect(filter.mapKey).toBe('method');
        expect(filter.type).toBe('Map(String, String)');
        expect(result.rawSql).toContain("LogAttributes['method']");
        expect(result.rawSql).not.toContain('LogAttributes.`method`');
      });

      it('toggleQueryFilter FILTER_FOR on an untyped log attribute uses Map bracket access', () => {
        const result = datasource.toggleQueryFilter(untypedQuery, {
          type: 'FILTER_FOR',
          options: { key: 'LogAttributes.method', value: 'F' },
        } as any) as CHBuilderQuery;

        const filter = result.builderOptions.filters![0] as any;
        expect(filter.mapKey).toBe('method');
        expect(filter.type).toBe('Map(String, String)');
      });

      it('preserves JSON dot access when the attribute column is a JSON type', () => {
        const jsonQuery: CHBuilderQuery = {
          ...untypedQuery,
          builderOptions: {
            ...untypedQuery.builderOptions,
            columns: [{ name: 'LogAttributes', hint: ColumnHint.LogAttributes, type: 'JSON' }],
          },
        };

        const result = datasource.modifyQuery(jsonQuery, {
          type: 'ADD_FILTER',
          options: { key: 'LogAttributes.method', value: 'F' },
        } as any) as CHBuilderQuery;

        const filter = result.builderOptions.filters![0] as any;
        expect(filter.type).toBe('JSON');
        expect(result.rawSql).toContain('LogAttributes.`method`');
      });

      it('splits and types a non-selected Map attribute column from the fetched schema cache', async () => {
        const traceQuery: CHBuilderQuery = {
          ...untypedQuery,
          builderOptions: {
            ...untypedQuery.builderOptions,
            table: 'otel_traces',
            columns: [{ name: 'Timestamp', hint: ColumnHint.Time }],
          },
        };
        // Prime the cache through the public path (getColumnsCached -> fetchColumns).
        jest
          .spyOn(datasource, 'fetchColumns')
          .mockResolvedValue([{ name: 'SpanAttributes', type: 'Map(String, String)' }] as any);
        await datasource.getColumnsCached('default', 'otel_traces');

        const result = datasource.modifyQuery(traceQuery, {
          type: 'ADD_FILTER',
          options: { key: 'SpanAttributes.http.method', value: 'GET' },
        } as any) as CHBuilderQuery;

        const filter = result.builderOptions.filters![0] as any;
        expect(filter.mapKey).toBe('http.method');
        expect(filter.type).toBe('Map(String, String)');
        expect(result.rawSql).toContain("SpanAttributes['http.method']");
      });

      it('types an aliased attribute column from the schema by its real name, not the alias', async () => {
        const aliasQuery: CHBuilderQuery = {
          ...untypedQuery,
          builderOptions: {
            ...untypedQuery.builderOptions,
            columns: [{ name: 'LogAttributes', alias: 'attrs', hint: ColumnHint.LogAttributes }],
          },
        };
        // Selected column is aliased and untyped; the live schema reports it as JSON.
        jest.spyOn(datasource, 'fetchColumns').mockResolvedValue([{ name: 'LogAttributes', type: 'JSON' }] as any);
        await datasource.getColumnsCached('default', 'otel_logs');

        const result = datasource.modifyQuery(aliasQuery, {
          type: 'ADD_FILTER',
          options: { key: 'attrs.method', value: 'F' },
        } as any) as CHBuilderQuery;

        const filter = result.builderOptions.filters![0] as any;
        // Resolved via the real name (LogAttributes) to JSON, so dot access, not the Map default.
        expect(filter.type).toBe('JSON');
        expect(result.rawSql).toContain('::Nullable(String)');
      });
    });

    describe('ADD_FILTER', () => {
      it('adds an Equals filter for the given field', () => {
        const result = datasource.modifyQuery(query, {
          type: 'ADD_FILTER',
          options: { key: 'level', value: 'info' },
        } as any) as CHBuilderQuery;

        expect(result.builderOptions.filters).toHaveLength(1);
        expect(result.builderOptions.filters![0]).toMatchObject({
          key: 'level',
          operator: FilterOperator.Equals,
          value: 'info',
        });
      });

      it('replaces an existing Equals filter for the same field', () => {
        const queryWithFilter: CHBuilderQuery = {
          ...query,
          builderOptions: {
            ...query.builderOptions,
            filters: [
              {
                condition: 'AND',
                key: 'level',
                type: 'string',
                filterType: 'custom',
                operator: FilterOperator.Equals,
                value: 'debug',
              },
            ],
          },
        };

        const result = datasource.modifyQuery(queryWithFilter, {
          type: 'ADD_FILTER',
          options: { key: 'level', value: 'info' },
        } as any) as CHBuilderQuery;

        expect(result.builderOptions.filters).toHaveLength(1);
        // @ts-expect-error not expecting `NullFilter`
        expect(result.builderOptions.filters![0].value).toBe('info');
      });

      it('returns query unchanged when key is missing', () => {
        const result = datasource.modifyQuery(query, {
          type: 'ADD_FILTER',
          options: { value: 'info' },
        } as any);

        expect(result).toBe(query);
      });
    });

    describe('ADD_FILTER_OUT', () => {
      it('adds a NotEquals filter for the given field', () => {
        const result = datasource.modifyQuery(query, {
          type: 'ADD_FILTER_OUT',
          options: { key: 'level', value: 'error' },
        } as any) as CHBuilderQuery;

        expect(result.builderOptions.filters).toHaveLength(1);
        expect(result.builderOptions.filters![0]).toMatchObject({
          key: 'level',
          operator: FilterOperator.NotEquals,
          value: 'error',
        });
      });

      it('removes an existing Equals filter for the same field', () => {
        const queryWithFilter: CHBuilderQuery = {
          ...query,
          builderOptions: {
            ...query.builderOptions,
            filters: [
              {
                condition: 'AND',
                key: 'level',
                type: 'string',
                filterType: 'custom',
                operator: FilterOperator.Equals,
                value: 'info',
              },
            ],
          },
        };

        const result = datasource.modifyQuery(queryWithFilter, {
          type: 'ADD_FILTER_OUT',
          options: { key: 'level', value: 'error' },
        } as any) as CHBuilderQuery;

        expect(result.builderOptions.filters).toHaveLength(1);
        expect(result.builderOptions.filters![0].operator).toBe(FilterOperator.NotEquals);
      });

      it('returns query unchanged when key is missing', () => {
        const result = datasource.modifyQuery(query, {
          type: 'ADD_FILTER_OUT',
          options: { value: 'error' },
        } as any);

        expect(result).toBe(query);
      });

      it('accumulates multiple NotEquals filters for different values', () => {
        const queryWithFilter: CHBuilderQuery = {
          ...query,
          builderOptions: {
            ...query.builderOptions,
            filters: [
              {
                condition: 'AND',
                key: 'level',
                type: 'string',
                filterType: 'custom',
                operator: FilterOperator.NotEquals,
                value: 'info',
              },
            ],
          },
        };

        const result = datasource.modifyQuery(queryWithFilter, {
          type: 'ADD_FILTER_OUT',
          options: { key: 'level', value: 'error' },
        } as any) as CHBuilderQuery;

        expect(result.builderOptions.filters).toHaveLength(2);
        expect(result.builderOptions.filters!.map((f) => ('value' in f ? f.value : null))).toEqual(
          expect.arrayContaining(['info', 'error'])
        );
      });

      it('replaces a NotEquals filter with the exact same value', () => {
        const queryWithFilter: CHBuilderQuery = {
          ...query,
          builderOptions: {
            ...query.builderOptions,
            filters: [
              {
                condition: 'AND',
                key: 'level',
                type: 'string',
                filterType: 'custom',
                operator: FilterOperator.NotEquals,
                value: 'error',
              },
            ],
          },
        };

        const result = datasource.modifyQuery(queryWithFilter, {
          type: 'ADD_FILTER_OUT',
          options: { key: 'level', value: 'error' },
        } as any) as CHBuilderQuery;

        expect(result.builderOptions.filters).toHaveLength(1);
        expect(result.builderOptions.filters![0].operator).toBe(FilterOperator.NotEquals);
        // @ts-expect-error not expecting `NullFilter`
        expect(result.builderOptions.filters![0].value).toBe('error');
      });
    });

    describe('ADD_STRING_FILTER', () => {
      it('adds an ILike filter using the provided key', () => {
        const result = datasource.modifyQuery(query, {
          type: 'ADD_STRING_FILTER',
          options: { key: 'Body', value: 'error' },
        } as any) as CHBuilderQuery;

        expect(result.builderOptions.filters).toHaveLength(1);
        expect(result.builderOptions.filters![0]).toMatchObject({
          key: 'Body',
          operator: FilterOperator.ILike,
          value: 'error',
        });
      });

      it('resolves column from LogMessage hint when key is absent', () => {
        const queryWithLogMessage: CHBuilderQuery = {
          ...query,
          builderOptions: {
            ...query.builderOptions,
            columns: [{ name: 'Body', hint: ColumnHint.LogMessage }],
          },
        };

        const result = datasource.modifyQuery(queryWithLogMessage, {
          type: 'ADD_STRING_FILTER',
          options: { value: 'error' },
        } as any) as CHBuilderQuery;

        expect(result.builderOptions.filters).toHaveLength(1);
        expect(result.builderOptions.filters![0]).toMatchObject({
          key: 'Body',
          operator: FilterOperator.ILike,
          value: 'error',
        });
      });

      it('returns query unchanged when key is absent and no LogMessage column is configured', () => {
        const result = datasource.modifyQuery(query, {
          type: 'ADD_STRING_FILTER',
          options: { value: 'error' },
        } as any);

        expect(result).toBe(query);
      });
    });

    describe('ADD_STRING_FILTER_OUT', () => {
      it('adds a NotILike filter using the provided key', () => {
        const result = datasource.modifyQuery(query, {
          type: 'ADD_STRING_FILTER_OUT',
          options: { key: 'Body', value: 'error' },
        } as any) as CHBuilderQuery;

        expect(result.builderOptions.filters).toHaveLength(1);
        expect(result.builderOptions.filters![0]).toMatchObject({
          key: 'Body',
          operator: FilterOperator.NotILike,
          value: 'error',
        });
      });

      it('resolves column from LogMessage hint when key is absent', () => {
        const queryWithLogMessage: CHBuilderQuery = {
          ...query,
          builderOptions: {
            ...query.builderOptions,
            columns: [{ name: 'Body', hint: ColumnHint.LogMessage }],
          },
        };

        const result = datasource.modifyQuery(queryWithLogMessage, {
          type: 'ADD_STRING_FILTER_OUT',
          options: { value: 'error' },
        } as any) as CHBuilderQuery;

        expect(result.builderOptions.filters).toHaveLength(1);
        expect(result.builderOptions.filters![0]).toMatchObject({
          key: 'Body',
          operator: FilterOperator.NotILike,
          value: 'error',
        });
      });

      it('returns query unchanged when key is absent and no LogMessage column is configured', () => {
        const result = datasource.modifyQuery(query, {
          type: 'ADD_STRING_FILTER_OUT',
          options: { value: 'error' },
        } as any);

        expect(result).toBe(query);
      });
    });

    describe('hint-matched columns via logAliasToColumnHints', () => {
      it('ADD_FILTER uses hint and empty key when column is resolved via log alias', () => {
        const queryWithLevel: CHBuilderQuery = {
          ...query,
          builderOptions: {
            ...query.builderOptions,
            columns: [{ name: 'SeverityText', hint: ColumnHint.LogLevel, type: 'string' }],
          },
        };

        const result = datasource.modifyQuery(queryWithLevel, {
          type: 'ADD_FILTER',
          options: { key: 'level', value: 'info' },
        } as any) as CHBuilderQuery;

        expect(result.builderOptions.filters).toHaveLength(1);
        expect(result.builderOptions.filters![0]).toMatchObject({
          key: '',
          hint: ColumnHint.LogLevel,
          operator: FilterOperator.Equals,
          value: 'info',
        });
      });

      it('ADD_FILTER replaces existing hint-matched filter', () => {
        const queryWithLevel: CHBuilderQuery = {
          ...query,
          builderOptions: {
            ...query.builderOptions,
            columns: [{ name: 'SeverityText', hint: ColumnHint.LogLevel, type: 'string' }],
            filters: [
              {
                condition: 'AND',
                key: '',
                hint: ColumnHint.LogLevel,
                type: 'string',
                filterType: 'custom',
                operator: FilterOperator.Equals,
                value: 'debug',
              },
            ],
          },
        };

        const result = datasource.modifyQuery(queryWithLevel, {
          type: 'ADD_FILTER',
          options: { key: 'level', value: 'info' },
        } as any) as CHBuilderQuery;

        expect(result.builderOptions.filters).toHaveLength(1);
        // @ts-expect-error not expecting `NullFilter`
        expect(result.builderOptions.filters![0].value).toBe('info');
      });
    });

    describe('OTel map key splitting', () => {
      it('splits ResourceAttributes key into column + mapKey', () => {
        const queryWithResource: CHBuilderQuery = {
          ...query,
          builderOptions: {
            ...query.builderOptions,
            columns: [{ name: 'ResourceAttributes', type: 'Map(String, String)' }],
          },
        };

        const result = datasource.modifyQuery(queryWithResource, {
          type: 'ADD_FILTER',
          options: { key: 'ResourceAttributes.service.name', value: 'my-service' },
        } as any) as CHBuilderQuery;

        expect(result.builderOptions.filters![0]).toMatchObject({
          mapKey: 'service.name',
          type: 'Map(String, String)',
          operator: FilterOperator.Equals,
          value: 'my-service',
        });
      });

      it('splits ScopeAttributes key into column + mapKey', () => {
        const queryWithScope: CHBuilderQuery = {
          ...query,
          builderOptions: {
            ...query.builderOptions,
            columns: [{ name: 'ScopeAttributes', type: 'Map(String, String)' }],
          },
        };

        const result = datasource.modifyQuery(queryWithScope, {
          type: 'ADD_FILTER',
          options: { key: 'ScopeAttributes.version', value: '1.0' },
        } as any) as CHBuilderQuery;

        expect(result.builderOptions.filters![0]).toMatchObject({
          mapKey: 'version',
          type: 'Map(String, String)',
          operator: FilterOperator.Equals,
          value: '1.0',
        });
      });

      it('sets type to JSON for JSON-typed map column', () => {
        const queryWithJson: CHBuilderQuery = {
          ...query,
          builderOptions: {
            ...query.builderOptions,
            columns: [{ name: 'LogAttributes', type: 'JSON' }],
          },
        };

        const result = datasource.modifyQuery(queryWithJson, {
          type: 'ADD_FILTER',
          options: { key: 'LogAttributes.request_id', value: 'abc123' },
        } as any) as CHBuilderQuery;

        expect(result.builderOptions.filters![0]).toMatchObject({
          mapKey: 'request_id',
          type: 'JSON',
          operator: FilterOperator.Equals,
          value: 'abc123',
        });
      });

      it('splits legacy LogAttributes key even when the column is not selected', () => {
        const queryWithoutLogAttributes: CHBuilderQuery = {
          ...query,
          builderOptions: {
            ...query.builderOptions,
            columns: [{ name: 'Body', hint: ColumnHint.LogMessage }],
          },
        };

        const result = datasource.modifyQuery(queryWithoutLogAttributes, {
          type: 'ADD_FILTER',
          options: { key: 'LogAttributes.foo.bar', value: 'baz' },
        } as any) as CHBuilderQuery;

        expect(result.builderOptions.filters![0]).toMatchObject({
          key: 'LogAttributes',
          mapKey: 'foo.bar',
          // LogAttributes is a Map column; an untyped/unselected attribute filter
          // must resolve to Map bracket access, not the JSON dot path (which crashes).
          type: 'Map(String, String)',
          operator: FilterOperator.Equals,
          value: 'baz',
        });
      });

      it('resolves normalized log attribute field names through column hints', () => {
        const queryWithLogAttributes: CHBuilderQuery = {
          ...query,
          builderOptions: {
            ...query.builderOptions,
            columns: [{ name: 'LogAttributes', hint: ColumnHint.LogAttributes }],
          },
        };

        const result = datasource.modifyQuery(queryWithLogAttributes, {
          type: 'ADD_FILTER',
          options: { key: 'log_attributes.log.file.path', value: '/var/log/pod.log' },
        } as any) as CHBuilderQuery;

        expect(result.builderOptions.filters![0]).toMatchObject({
          key: '',
          hint: ColumnHint.LogAttributes,
          mapKey: 'log.file.path',
          type: 'Map(String, String)',
          operator: FilterOperator.Equals,
          value: '/var/log/pod.log',
        });
      });
    });

    describe('ADD_STRING_FILTER with LogMessage column alias', () => {
      it('resolves LogMessage column by alias when name differs', () => {
        const queryWithAlias: CHBuilderQuery = {
          ...query,
          builderOptions: {
            ...query.builderOptions,
            columns: [{ name: 'log_body', alias: 'Body', hint: ColumnHint.LogMessage }],
          },
        };

        const result = datasource.modifyQuery(queryWithAlias, {
          type: 'ADD_STRING_FILTER',
          options: { value: 'error' },
        } as any) as CHBuilderQuery;

        expect(result.builderOptions.filters).toHaveLength(1);
        expect(result.builderOptions.filters![0]).toMatchObject({
          key: 'Body',
          operator: FilterOperator.ILike,
          value: 'error',
        });
      });
    });

    it('returns query unchanged for non-Builder editorType', () => {
      const sqlQuery: CHSqlQuery = { pluginVersion: '', refId: 'A', editorType: EditorType.SQL, rawSql: 'SELECT 1' };
      const result = datasource.modifyQuery(sqlQuery, {
        type: 'ADD_FILTER',
        options: { key: 'level', value: 'info' },
      } as any);
      expect(result).toBe(sqlQuery);
    });

    it('returns query unchanged when value is missing', () => {
      const result = datasource.modifyQuery(query, { type: 'ADD_FILTER', options: { key: 'level' } } as any);
      expect(result).toBe(query);
    });
  });

  describe('LogsLabelTypesSupport', () => {
    let datasource: Datasource;
    beforeEach(() => {
      datasource = cloneDeep(mockDatasource);
    });

    describe('getLabelDisplayTypeFromFrame', () => {
      it('returns "Resource attributes" for a ResourceAttributes-prefixed key', () => {
        expect(datasource.getLabelDisplayTypeFromFrame('ResourceAttributes.service.name', undefined, null)).toBe(
          'Resource attributes'
        );
      });

      it('returns "Scope attributes" for a ScopeAttributes-prefixed key', () => {
        expect(datasource.getLabelDisplayTypeFromFrame('ScopeAttributes.otelcol.name', undefined, null)).toBe(
          'Scope attributes'
        );
      });

      it('returns "Log attributes" for a LogAttributes-prefixed key', () => {
        expect(datasource.getLabelDisplayTypeFromFrame('LogAttributes.http.status_code', undefined, null)).toBe(
          'Log attributes'
        );
      });

      it('returns null for an unprefixed key (a folded top-level column)', () => {
        expect(datasource.getLabelDisplayTypeFromFrame('ServiceName', undefined, null)).toBeNull();
        expect(datasource.getLabelDisplayTypeFromFrame('service_name', undefined, null)).toBeNull();
        expect(datasource.getLabelDisplayTypeFromFrame('SpanId', undefined, null)).toBeNull();
      });

      // Grafana >=12.4 log details show plain fields (level, other columns) only in the null group, or with no labels.
      it.each([
        ['a folded column next to OTel attributes', ['ResourceAttributes.service.name', 'ServiceName']],
        ["a table's own labels map", ['pod', 'region']],
      ])('leaves a null label group for %s', (_, labelKeys) => {
        const groups = labelKeys.map((key) => datasource.getLabelDisplayTypeFromFrame(key, undefined, null));
        expect(groups).toContain(null);
      });
    });

    describe('round-trip with modifyQuery', () => {
      // Each grouped key, when fed back through modifyQuery, must split the
      // prefix into a Map column + mapKey so the Filter for value action
      // hits the right Map(String, String) column. This keeps the Log Details
      // grouping and the filter routing aligned.
      const cases = [
        { prefix: 'ResourceAttributes', mapKey: 'service.name', value: 'my-service' },
        { prefix: 'ScopeAttributes', mapKey: 'version', value: '1.0' },
        { prefix: 'LogAttributes', mapKey: 'http.status_code', value: '200' },
      ];

      cases.forEach(({ prefix, mapKey, value }) => {
        it(`${prefix}: classifies the key and routes the filter to the Map column`, () => {
          const labelKey = `${prefix}.${mapKey}`;

          // 1. The grouping classifies it into a non-null section.
          expect(datasource.getLabelDisplayTypeFromFrame(labelKey, undefined, null)).not.toBeNull();

          // 2. modifyQuery splits the same prefix back into column + mapKey.
          const queryForPrefix: CHBuilderQuery = {
            pluginVersion: '',
            refId: 'A',
            editorType: EditorType.Builder,
            rawSql: '',
            builderOptions: {
              database: 'default',
              table: 'logs',
              queryType: QueryType.Logs,
              mode: BuilderMode.List,
              columns: [{ name: prefix, type: 'Map(String, String)' }],
            },
          };

          const result = datasource.modifyQuery(queryForPrefix, {
            type: 'ADD_FILTER',
            options: { key: labelKey, value },
          } as any) as CHBuilderQuery;

          expect(result.builderOptions.filters![0]).toMatchObject({
            mapKey,
            type: 'Map(String, String)',
            operator: FilterOperator.Equals,
            value,
          });
        });
      });
    });
  });

  describe('getLogRowContext', () => {
    const baseBuilderOptions: QueryBuilderOptions = {
      database: 'default',
      table: 'logs',
      queryType: QueryType.Logs,
      mode: BuilderMode.List,
      columns: [
        { name: 'timestamp', type: 'DateTime64(9)', hint: ColumnHint.Time },
        { name: 'body', type: 'String', hint: ColumnHint.LogMessage },
      ],
      filters: [],
      orderBy: [
        { name: 'timestamp', hint: ColumnHint.Time, dir: OrderByDirection.DESC },
        { name: 'offset', dir: OrderByDirection.ASC },
      ],
    };

    const baseQuery: CHBuilderQuery = {
      pluginVersion: '',
      refId: 'A',
      editorType: EditorType.Builder,
      rawSql: '',
      builderOptions: baseBuilderOptions,
    };

    const makeRow = () => {
      const frame = toDataFrame({ fields: [{ name: 'timestamp', values: [1700000000000] }] });
      return {
        entryFieldIndex: 0,
        rowIndex: 0,
        dataFrame: frame,
        timeEpochNs: '1700000000000000000',
        entry: '',
        hasAnsi: false,
        hasUnescapedContent: false,
        labels: {},
        logLevel: 'info',
        raw: '',
        timeFromNow: '',
        timeEpochMs: 1700000000000,
        timeLocal: '',
        timeUtc: '',
        uid: '',
      } as any;
    };

    const contextOptions = {
      direction: 'BACKWARD' as any,
      limit: 10,
    };

    it('preserves secondary ORDER BY entries (e.g. `offset ASC`) as tiebreakers', async () => {
      const ds = cloneDeep(mockDatasource);
      // Force a single context column so we don't hit the "no columns" guard.
      jest.spyOn(ds, 'getLogContextColumnsFromLogRow').mockReturnValue([{ name: 'service', value: 'web' }]);
      const querySpy = jest.spyOn(ds, 'query').mockImplementation((_req) => of({ data: [toDataFrame([])] }));

      const query = cloneDeep(baseQuery);
      await ds.getLogRowContext(makeRow(), contextOptions, query);

      expect(querySpy).toHaveBeenCalledTimes(1);
      const request = querySpy.mock.calls[0][0] as DataQueryRequest<CHQuery>;
      const sent = request.targets[0] as CHBuilderQuery;
      const orderBy = sent.builderOptions.orderBy ?? [];

      // Primary entry is the time column (inserted by getLogRowContext).
      expect(orderBy[0]).toMatchObject({ hint: ColumnHint.Time });
      // User's secondary entry survives as a tiebreaker.
      expect(orderBy).toContainEqual(expect.objectContaining({ name: 'offset', dir: OrderByDirection.ASC }));
      // Original time-column entry is not duplicated.
      const timeEntries = orderBy.filter((e) => e.hint === ColumnHint.Time || e.name === 'timestamp');
      expect(timeEntries).toHaveLength(1);
    });

    it('surfaces the underlying ClickHouse error text instead of swallowing it', async () => {
      const ds = cloneDeep(mockDatasource);
      jest.spyOn(ds, 'getLogContextColumnsFromLogRow').mockReturnValue([{ name: 'service', value: 'web' }]);
      jest.spyOn(ds, 'query').mockImplementation((_req) => {
        // Observable that errors with a ClickHouse-shaped error payload.
        return new (require('rxjs').Observable)((subscriber: any) => {
          subscriber.error({ data: { message: 'Code: 47. DB::Exception: Unknown identifier: offset' } });
        });
      });

      await expect(ds.getLogRowContext(makeRow(), contextOptions, cloneDeep(baseQuery))).rejects.toThrow(
        /Unknown identifier: offset/
      );
    });

    it('surfaces errors reported on DataQueryResponse.errors[]', async () => {
      const ds = cloneDeep(mockDatasource);
      jest.spyOn(ds, 'getLogContextColumnsFromLogRow').mockReturnValue([{ name: 'service', value: 'web' }]);
      jest.spyOn(ds, 'query').mockImplementation((_req) =>
        of({
          data: [],
          errors: [{ message: 'Code: 62. DB::Exception: Syntax error' } as any],
        })
      );

      await expect(ds.getLogRowContext(makeRow(), contextOptions, cloneDeep(baseQuery))).rejects.toThrow(
        /Syntax error/
      );
    });

    describe('context columns on attribute map columns', () => {
      // Row whose LogAttributes field carries object values, as returned for
      // both Map- and JSON-typed attribute columns.
      const makeAttributesRow = (attributes: Record<string, unknown>) => {
        const frame = toDataFrame({
          fields: [
            { name: 'timestamp', values: [1700000000000] },
            { name: 'LogAttributes', type: FieldType.other, values: [attributes] },
          ],
        });
        return { ...makeRow(), dataFrame: frame };
      };

      const setup = (contextColumn: string, attributesColumnType: string | undefined) => {
        const ds = cloneDeep(mockDatasource);
        ds.settings.jsonData.logs = { contextColumns: [contextColumn] };
        const querySpy = jest.spyOn(ds, 'query').mockImplementation((_req) => of({ data: [toDataFrame([])] }));

        const query = cloneDeep(baseQuery);
        query.builderOptions.columns = [
          ...(query.builderOptions.columns ?? []),
          { name: 'LogAttributes', type: attributesColumnType },
        ];

        return { ds, querySpy, query };
      };

      const sentQuery = (querySpy: jest.SpyInstance): CHBuilderQuery => {
        const request = querySpy.mock.calls[0][0] as DataQueryRequest<CHQuery>;
        return request.targets[0] as CHBuilderQuery;
      };

      it('builds a JSON accessor filter when the attributes column is JSON-typed', async () => {
        const { ds, querySpy, query } = setup("LogAttributes['host.name']", 'JSON');

        await ds.getLogRowContext(makeAttributesRow({ 'host.name': 'web-01' }), contextOptions, query);

        const sent = sentQuery(querySpy);
        expect(sent.builderOptions.filters).toContainEqual(
          expect.objectContaining({ key: 'LogAttributes', mapKey: 'host.name', type: 'JSON', value: 'web-01' })
        );
        expect(sent.rawSql).toContain("LogAttributes.`host`.`name`::Nullable(String) = 'web-01'");
        expect(sent.rawSql).not.toContain("LogAttributes['host.name']");
      });

      it('does not throw when a JSON-typed attribute value is numeric', async () => {
        const { ds, querySpy, query } = setup("LogAttributes['bytes']", 'JSON');

        await ds.getLogRowContext(makeAttributesRow({ bytes: 42 }), contextOptions, query);

        const sent = sentQuery(querySpy);
        expect(sent.rawSql).toContain("LogAttributes.`bytes`::Nullable(String) = '42'");
      });

      it('keeps the raw subscript filter for Map-typed attribute columns', async () => {
        const { ds, querySpy, query } = setup("LogAttributes['host']", 'Map(String, String)');

        await ds.getLogRowContext(makeAttributesRow({ host: 'web' }), contextOptions, query);

        const sent = sentQuery(querySpy);
        expect(sent.builderOptions.filters).toContainEqual(
          expect.objectContaining({ key: "LogAttributes['host']", value: 'web', type: 'string' })
        );
        expect(sent.rawSql).toContain("LogAttributes['host'] = 'web'");
      });

      it('does not throw on a numeric value when the attributes column type is unknown', async () => {
        const { ds, querySpy, query } = setup("LogAttributes['bytes']", undefined);

        await ds.getLogRowContext(makeAttributesRow({ bytes: 42 }), contextOptions, query);

        const sent = sentQuery(querySpy);
        expect(sent.rawSql).toContain("LogAttributes['bytes'] = 42");
      });
    });
  });

  // Companion `<table>_trace_id_ts` columns the trace-ID optimization requires.
  const timestampColumns = () =>
    [
      { name: 'TraceId', type: 'String', label: 'TraceId', picklistValues: [] },
      { name: 'Start', type: 'DateTime64(9)', label: 'Start', picklistValues: [] },
      { name: 'End', type: 'DateTime64(9)', label: 'End', picklistValues: [] },
    ] as TableColumn[];

  describe('trace events and links column prefix defaults', () => {
    const withTraces = (traces: object) => {
      const ds = cloneDeep(mockDatasource);
      ds.settings.jsonData.traces = traces;
      return ds;
    };

    it('uses the OTel prefixes when OTel is enabled', () => {
      const ds = withTraces({ otelEnabled: true, otelVersion: 'latest' });
      expect(ds.getDefaultTraceEventsColumnPrefix()).toBe('Events');
      expect(ds.getDefaultTraceLinksColumnPrefix()).toBe('Links');
    });

    it('prefers the OTel prefixes over configured ones when OTel is enabled', () => {
      const ds = withTraces({ otelEnabled: true, otelVersion: 'latest', traceEventsColumnPrefix: 'Ev' });
      expect(ds.getDefaultTraceEventsColumnPrefix()).toBe('Events');
    });

    it('uses the configured prefixes when OTel is disabled', () => {
      const ds = withTraces({ otelEnabled: false, traceEventsColumnPrefix: 'Ev', traceLinksColumnPrefix: 'Ln' });
      expect(ds.getDefaultTraceEventsColumnPrefix()).toBe('Ev');
      expect(ds.getDefaultTraceLinksColumnPrefix()).toBe('Ln');
    });

    it('returns no prefix when OTel is disabled and none is configured (#1715)', () => {
      const ds = withTraces({ otelEnabled: false, traceIdColumn: 'trace_id' });
      expect(ds.getDefaultTraceEventsColumnPrefix()).toBe('');
      expect(ds.getDefaultTraceLinksColumnPrefix()).toBe('');
    });
  });

  describe('hasTraceTimestampTable', () => {
    it('resolves false when database or table is empty', async () => {
      const ds = cloneDeep(mockDatasource);
      await expect(ds.hasTraceTimestampTable('', 'otel_traces')).resolves.toBe(false);
      await expect(ds.hasTraceTimestampTable('otel', '')).resolves.toBe(false);
    });

    it('resolves true when the companion table exists with Start/End/TraceId columns', async () => {
      const ds = cloneDeep(mockDatasource);
      jest.spyOn(ds, 'fetchTables').mockResolvedValue(['otel_traces', 'otel_traces_trace_id_ts']);
      jest.spyOn(ds, 'fetchColumns').mockResolvedValue(timestampColumns());

      await expect(ds.hasTraceTimestampTable('otel', 'otel_traces')).resolves.toBe(true);
    });

    it('resolves false when the companion table does not exist (#1842)', async () => {
      const ds = cloneDeep(mockDatasource);
      jest.spyOn(ds, 'fetchTables').mockResolvedValue(['otel_traces']);

      await expect(ds.hasTraceTimestampTable('otel', 'otel_traces')).resolves.toBe(false);
    });

    it('resolves false when the companion exists but lacks the Start/End/TraceId columns (#6)', async () => {
      // A non-OTel table can have a companion matching the default suffix whose
      // columns are named differently (e.g. trace_id/start_time/end_time). The
      // optimization's WITH clause hardcodes min(Start)/max(End)/TraceId, so
      // enabling it there produces UNKNOWN_IDENTIFIER instead of loading the
      // trace. The gate must reject a companion that lacks those columns.
      const ds = cloneDeep(mockDatasource);
      jest.spyOn(ds, 'fetchTables').mockResolvedValue(['custom_traces', 'custom_traces_trace_id_ts']);
      jest.spyOn(ds, 'fetchColumns').mockResolvedValue([
        { name: 'trace_id', type: 'String', label: 'trace_id', picklistValues: [] },
        { name: 'start_time', type: 'DateTime64(9)', label: 'start_time', picklistValues: [] },
        { name: 'end_time', type: 'DateTime64(9)', label: 'end_time', picklistValues: [] },
      ] as TableColumn[]);

      await expect(ds.hasTraceTimestampTable('default', 'custom_traces')).resolves.toBe(false);
    });

    it('does not call fetchTables again once a result is cached', async () => {
      const ds = cloneDeep(mockDatasource);
      const fetchSpy = jest.spyOn(ds, 'fetchTables').mockResolvedValue(['otel_traces']);

      await ds.hasTraceTimestampTable('otel', 'otel_traces');
      await ds.hasTraceTimestampTable('otel', 'otel_traces');

      expect(fetchSpy).toHaveBeenCalledTimes(1);
    });

    it('dedupes concurrent calls to a single fetchTables', async () => {
      const ds = cloneDeep(mockDatasource);
      const fetchSpy = jest.spyOn(ds, 'fetchTables').mockResolvedValue(['otel_traces', 'otel_traces_trace_id_ts']);
      jest.spyOn(ds, 'fetchColumns').mockResolvedValue(timestampColumns());

      const [a, b] = await Promise.all([
        ds.hasTraceTimestampTable('otel', 'otel_traces'),
        ds.hasTraceTimestampTable('otel', 'otel_traces'),
      ]);

      expect(a).toBe(true);
      expect(b).toBe(true);
      expect(fetchSpy).toHaveBeenCalledTimes(1);
    });

    it('resolves false on fetch failure and evicts the cache so the next call retries', async () => {
      const ds = cloneDeep(mockDatasource);
      const fetchSpy = jest
        .spyOn(ds, 'fetchTables')
        .mockRejectedValueOnce(new Error('connection refused'))
        .mockResolvedValueOnce(['otel_traces', 'otel_traces_trace_id_ts']);
      jest.spyOn(ds, 'fetchColumns').mockResolvedValue(timestampColumns());

      await expect(ds.hasTraceTimestampTable('otel', 'otel_traces')).resolves.toBe(false);
      await expect(ds.hasTraceTimestampTable('otel', 'otel_traces')).resolves.toBe(true);
      expect(fetchSpy).toHaveBeenCalledTimes(2);
    });

    it('re-checks once the TTL expires', async () => {
      const ds = cloneDeep(mockDatasource);
      const fetchSpy = jest.spyOn(ds, 'fetchTables').mockResolvedValue(['otel_traces']);
      const nowSpy = jest.spyOn(Date, 'now').mockReturnValue(0);

      await ds.hasTraceTimestampTable('otel', 'otel_traces');
      await ds.hasTraceTimestampTable('otel', 'otel_traces');
      expect(fetchSpy).toHaveBeenCalledTimes(1); // cached within TTL

      nowSpy.mockReturnValue(30 * 1000 + 1); // advance past the 30s TTL
      await ds.hasTraceTimestampTable('otel', 'otel_traces');
      expect(fetchSpy).toHaveBeenCalledTimes(2); // re-fetched after expiry

      nowSpy.mockRestore();
    });

    it('honours a configured custom suffix', async () => {
      const ds = cloneDeep(mockDatasource);
      ds.settings = {
        ...ds.settings,
        jsonData: {
          ...ds.settings.jsonData,
          traces: { ...(ds.settings.jsonData.traces || {}), traceTimestampTableSuffix: '_idx_ts' },
        },
      };
      jest.spyOn(ds, 'fetchTables').mockResolvedValue(['traces', 'traces_idx_ts']);
      jest.spyOn(ds, 'fetchColumns').mockResolvedValue(timestampColumns());

      await expect(ds.hasTraceTimestampTable('default', 'traces')).resolves.toBe(true);
    });

    it('prefers an explicit suffix argument over the configured one', async () => {
      // A saved query can bake a meta.traceTimestampTableSuffix that differs
      // from the current datasource config. The check must probe the companion
      // the generated SQL will reference (the query's suffix), and the two
      // suffixes must not share a cache entry.
      const ds = cloneDeep(mockDatasource);
      ds.settings = {
        ...ds.settings,
        jsonData: {
          ...ds.settings.jsonData,
          traces: { ...(ds.settings.jsonData.traces || {}), traceTimestampTableSuffix: '_idx_ts' },
        },
      };
      jest.spyOn(ds, 'fetchTables').mockResolvedValue(['traces', 'traces_saved_ts']);
      const columnsSpy = jest.spyOn(ds, 'fetchColumns').mockResolvedValue(timestampColumns());

      await expect(ds.hasTraceTimestampTable('default', 'traces', '_saved_ts')).resolves.toBe(true);
      expect(columnsSpy).toHaveBeenCalledWith('default', 'traces_saved_ts');

      // The config-suffix companion does not exist, and the cached result for
      // the explicit suffix must not leak into this separate check.
      await expect(ds.hasTraceTimestampTable('default', 'traces')).resolves.toBe(false);
    });
  });

  describe('peekTraceTimestampTable', () => {
    it('returns undefined when database or table is empty', () => {
      const ds = cloneDeep(mockDatasource);
      expect(ds.peekTraceTimestampTable('', 'otel_traces')).toBeUndefined();
      expect(ds.peekTraceTimestampTable('otel', '')).toBeUndefined();
    });

    it('returns undefined when nothing is cached', () => {
      const ds = cloneDeep(mockDatasource);
      expect(ds.peekTraceTimestampTable('otel', 'otel_traces')).toBeUndefined();
    });

    it('returns undefined while the check is still pending', () => {
      const ds = cloneDeep(mockDatasource);
      jest.spyOn(ds, 'fetchTables').mockResolvedValue(['otel_traces', 'otel_traces_trace_id_ts']);

      // Kick off the async check but do not await it — the promise has not settled yet.
      void ds.hasTraceTimestampTable('otel', 'otel_traces');
      expect(ds.peekTraceTimestampTable('otel', 'otel_traces')).toBeUndefined();
    });

    it('returns true once the check resolves true', async () => {
      const ds = cloneDeep(mockDatasource);
      jest.spyOn(ds, 'fetchTables').mockResolvedValue(['otel_traces', 'otel_traces_trace_id_ts']);
      jest.spyOn(ds, 'fetchColumns').mockResolvedValue(timestampColumns());

      await ds.hasTraceTimestampTable('otel', 'otel_traces');
      expect(ds.peekTraceTimestampTable('otel', 'otel_traces')).toBe(true);
    });

    it('returns false once the check resolves false', async () => {
      const ds = cloneDeep(mockDatasource);
      jest.spyOn(ds, 'fetchTables').mockResolvedValue(['otel_traces']);

      await ds.hasTraceTimestampTable('otel', 'otel_traces');
      expect(ds.peekTraceTimestampTable('otel', 'otel_traces')).toBe(false);
    });

    it('returns undefined once the TTL has expired', async () => {
      const ds = cloneDeep(mockDatasource);
      jest.spyOn(ds, 'fetchTables').mockResolvedValue(['otel_traces', 'otel_traces_trace_id_ts']);
      jest.spyOn(ds, 'fetchColumns').mockResolvedValue(timestampColumns());
      const nowSpy = jest.spyOn(Date, 'now').mockReturnValue(0);

      await ds.hasTraceTimestampTable('otel', 'otel_traces');
      expect(ds.peekTraceTimestampTable('otel', 'otel_traces')).toBe(true);

      nowSpy.mockReturnValue(30 * 1000 + 1); // advance past the 30s TTL
      expect(ds.peekTraceTimestampTable('otel', 'otel_traces')).toBeUndefined();

      nowSpy.mockRestore();
    });

    it('keys cached results by the resolved suffix', async () => {
      const ds = cloneDeep(mockDatasource);
      jest.spyOn(ds, 'fetchTables').mockResolvedValue(['otel_traces', 'otel_traces_saved_ts']);
      jest.spyOn(ds, 'fetchColumns').mockResolvedValue(timestampColumns());

      await ds.hasTraceTimestampTable('otel', 'otel_traces', '_saved_ts');
      expect(ds.peekTraceTimestampTable('otel', 'otel_traces', '_saved_ts')).toBe(true);
      // The config-suffix check has not run, so it must still read as unknown.
      expect(ds.peekTraceTimestampTable('otel', 'otel_traces')).toBeUndefined();
    });
  });

  describe('queryHasFilter', () => {
    const query: CHBuilderQuery = {
      pluginVersion: '',
      refId: 'A',
      editorType: EditorType.Builder,
      rawSql: '',
      builderOptions: {
        database: 'default',
        table: 'logs',
        queryType: QueryType.Logs,
        mode: BuilderMode.List,
        columns: [{ name: 'LogAttributes', hint: ColumnHint.LogAttributes, type: 'Map(String, String)' }],
      },
    };

    let datasource: Datasource;
    beforeEach(() => {
      datasource = cloneDeep(mockDatasource);
    });

    it('returns false for SQL mode queries', () => {
      const sqlQuery: CHSqlQuery = { pluginVersion: '', refId: 'A', editorType: EditorType.SQL, rawSql: 'SELECT 1' };
      expect(datasource.queryHasFilter(sqlQuery, { key: 'level', value: 'info' })).toBe(false);
    });

    it('returns false when no filters exist', () => {
      expect(datasource.queryHasFilter(query, { key: 'level', value: 'info' })).toBe(false);
    });

    it('returns true when an Equals filter matches key and value', () => {
      const queryWithFilter: CHBuilderQuery = {
        ...query,
        builderOptions: {
          ...query.builderOptions,
          filters: [
            {
              condition: 'AND',
              key: 'level',
              type: 'string',
              filterType: 'custom',
              operator: FilterOperator.Equals,
              value: 'info',
            },
          ],
        },
      };

      expect(datasource.queryHasFilter(queryWithFilter, { key: 'level', value: 'info' })).toBe(true);
    });

    it('returns true for an Equals filter whose value is an empty string', () => {
      const queryWithFilter: CHBuilderQuery = {
        ...query,
        builderOptions: {
          ...query.builderOptions,
          filters: [
            {
              condition: 'AND',
              key: 'level',
              type: 'string',
              filterType: 'custom',
              operator: FilterOperator.Equals,
              value: '',
            },
          ],
        },
      };

      expect(datasource.queryHasFilter(queryWithFilter, { key: 'level', value: '' })).toBe(true);
    });

    it('returns false when value does not match', () => {
      const queryWithFilter: CHBuilderQuery = {
        ...query,
        builderOptions: {
          ...query.builderOptions,
          filters: [
            {
              condition: 'AND',
              key: 'level',
              type: 'string',
              filterType: 'custom',
              operator: FilterOperator.Equals,
              value: 'debug',
            },
          ],
        },
      };

      expect(datasource.queryHasFilter(queryWithFilter, { key: 'level', value: 'info' })).toBe(false);
    });

    it('returns false for NotEquals filter (only Equals counts)', () => {
      const queryWithFilter: CHBuilderQuery = {
        ...query,
        builderOptions: {
          ...query.builderOptions,
          filters: [
            {
              condition: 'AND',
              key: 'level',
              type: 'string',
              filterType: 'custom',
              operator: FilterOperator.NotEquals,
              value: 'info',
            },
          ],
        },
      };

      expect(datasource.queryHasFilter(queryWithFilter, { key: 'level', value: 'info' })).toBe(false);
    });

    it('returns true for hint-matched column via log alias', () => {
      const queryWithLevel: CHBuilderQuery = {
        ...query,
        builderOptions: {
          ...query.builderOptions,
          columns: [{ name: 'SeverityText', hint: ColumnHint.LogLevel, type: 'string' }],
          filters: [
            {
              condition: 'AND',
              key: '',
              hint: ColumnHint.LogLevel,
              type: 'string',
              filterType: 'custom',
              operator: FilterOperator.Equals,
              value: 'info',
            },
          ],
        },
      };

      expect(datasource.queryHasFilter(queryWithLevel, { key: 'level', value: 'info' })).toBe(true);
    });

    it('returns true for an editor-created filter that stores the real column type', () => {
      // The compact FilterPopover and the classic FilterEditor store the real
      // ClickHouse column type, not the 'string' sentinel the log-view toggles
      // use, so the same column's filters must still be found.
      const queryWithFilter: CHBuilderQuery = {
        ...query,
        builderOptions: {
          ...query.builderOptions,
          columns: [{ name: 'SeverityText', type: 'LowCardinality(String)' }],
          filters: [
            {
              condition: 'AND',
              key: 'SeverityText',
              type: 'LowCardinality(String)',
              filterType: 'custom',
              operator: FilterOperator.Equals,
              value: 'Error',
            },
          ],
        },
      };

      expect(datasource.queryHasFilter(queryWithFilter, { key: 'SeverityText', value: 'Error' })).toBe(true);
    });

    it('returns true for OTel map key match', () => {
      const queryWithMap: CHBuilderQuery = {
        ...query,
        builderOptions: {
          ...query.builderOptions,
          columns: [{ name: 'ResourceAttributes', type: 'Map(String, String)' }],
          filters: [
            {
              condition: 'AND',
              key: 'ResourceAttributes',
              mapKey: 'service.name',
              type: 'Map(String, String)',
              filterType: 'custom',
              operator: FilterOperator.Equals,
              value: 'my-service',
            },
          ],
        },
      };

      expect(
        datasource.queryHasFilter(queryWithMap, { key: 'ResourceAttributes.service.name', value: 'my-service' })
      ).toBe(true);
    });

    it('does not match a map-key filter stored against a different attribute column with the same key', () => {
      // Two attribute columns share the map key "service.name". A filter stored
      // against LogAttributes must NOT be reported as present for the sibling
      // ResourceAttributes.service.name row, otherwise the Log Details "filter
      // for" button lights up on the wrong column and toggling it drops the
      // LogAttributes filter.
      const queryWithTwoMaps: CHBuilderQuery = {
        ...query,
        builderOptions: {
          ...query.builderOptions,
          columns: [
            { name: 'ResourceAttributes', hint: ColumnHint.ResourceAttributes, type: 'Map(String, String)' },
            { name: 'LogAttributes', hint: ColumnHint.LogAttributes, type: 'Map(String, String)' },
          ],
          filters: [
            {
              condition: 'AND',
              key: '',
              hint: ColumnHint.LogAttributes,
              mapKey: 'service.name',
              type: 'Map(String, String)',
              filterType: 'custom',
              operator: FilterOperator.Equals,
              value: 'my-service',
            },
          ],
        },
      };

      // Sibling column with the same key/value: must be reported as NOT filtered.
      expect(
        datasource.queryHasFilter(queryWithTwoMaps, { key: 'ResourceAttributes.service.name', value: 'my-service' })
      ).toBe(false);
      // The column the filter is actually stored against still matches.
      expect(
        datasource.queryHasFilter(queryWithTwoMaps, { key: 'LogAttributes.service.name', value: 'my-service' })
      ).toBe(true);
    });

    it('returns false when key is missing', () => {
      expect(datasource.queryHasFilter(query, { value: 'info' } as any)).toBe(false);
    });
  });

  describe('toggleQueryFilter', () => {
    const query: CHBuilderQuery = {
      pluginVersion: '',
      refId: 'A',
      editorType: EditorType.Builder,
      rawSql: '',
      builderOptions: {
        database: 'default',
        table: 'logs',
        queryType: QueryType.Logs,
        mode: BuilderMode.List,
        columns: [{ name: 'LogAttributes', hint: ColumnHint.LogAttributes, type: 'Map(String, String)' }],
      },
    };

    let datasource: Datasource;
    beforeEach(() => {
      datasource = cloneDeep(mockDatasource);
    });

    it('returns query unchanged for SQL mode', () => {
      const sqlQuery: CHSqlQuery = { pluginVersion: '', refId: 'A', editorType: EditorType.SQL, rawSql: 'SELECT 1' };
      const result = datasource.toggleQueryFilter(sqlQuery, {
        type: 'FILTER_FOR',
        options: { key: 'level', value: 'info' },
      });
      expect(result).toBe(sqlQuery);
    });

    it('returns query unchanged when key is missing', () => {
      const result = datasource.toggleQueryFilter(query, { type: 'FILTER_FOR', options: { value: 'info' } as any });
      expect(result).toBe(query);
    });

    it('FILTER_FOR adds an Equals filter when none exists', () => {
      const result = datasource.toggleQueryFilter(query, {
        type: 'FILTER_FOR',
        options: { key: 'level', value: 'info' },
      }) as CHBuilderQuery;

      expect(result.builderOptions.filters).toHaveLength(1);
      expect(result.builderOptions.filters![0]).toMatchObject({
        key: 'level',
        operator: FilterOperator.Equals,
        value: 'info',
      });
    });

    it('FILTER_FOR removes existing Equals filter with same key+value (toggle off)', () => {
      const queryWithFilter: CHBuilderQuery = {
        ...query,
        builderOptions: {
          ...query.builderOptions,
          filters: [
            {
              condition: 'AND',
              key: 'level',
              type: 'string',
              filterType: 'custom',
              operator: FilterOperator.Equals,
              value: 'info',
            },
          ],
        },
      };

      const result = datasource.toggleQueryFilter(queryWithFilter, {
        type: 'FILTER_FOR',
        options: { key: 'level', value: 'info' },
      }) as CHBuilderQuery;

      expect(result.builderOptions.filters).toHaveLength(0);
    });

    it('FILTER_FOR replaces existing NotEquals filter with Equals', () => {
      const queryWithFilter: CHBuilderQuery = {
        ...query,
        builderOptions: {
          ...query.builderOptions,
          filters: [
            {
              condition: 'AND',
              key: 'level',
              type: 'string',
              filterType: 'custom',
              operator: FilterOperator.NotEquals,
              value: 'info',
            },
          ],
        },
      };

      const result = datasource.toggleQueryFilter(queryWithFilter, {
        type: 'FILTER_FOR',
        options: { key: 'level', value: 'info' },
      }) as CHBuilderQuery;

      expect(result.builderOptions.filters).toHaveLength(1);
      expect(result.builderOptions.filters![0]).toMatchObject({
        operator: FilterOperator.Equals,
        value: 'info',
      });
    });

    it('FILTER_FOR replaces existing Equals filter with a different value (no AND-ing)', () => {
      const queryWithFilter: CHBuilderQuery = {
        ...query,
        builderOptions: {
          ...query.builderOptions,
          filters: [
            {
              condition: 'AND',
              key: 'level',
              type: 'string',
              filterType: 'custom',
              operator: FilterOperator.Equals,
              value: 'info',
            },
          ],
        },
      };

      const result = datasource.toggleQueryFilter(queryWithFilter, {
        type: 'FILTER_FOR',
        options: { key: 'level', value: 'error' },
      }) as CHBuilderQuery;

      // Must NOT produce `level = 'info' AND level = 'error'` (zero rows); the old Equals is replaced.
      expect(result.builderOptions.filters).toHaveLength(1);
      expect(result.builderOptions.filters![0]).toMatchObject({
        key: 'level',
        operator: FilterOperator.Equals,
        value: 'error',
      });
    });

    it('FILTER_FOR with empty-string value adds an Equals filter (not a no-op)', () => {
      const result = datasource.toggleQueryFilter(query, {
        type: 'FILTER_FOR',
        options: { key: 'level', value: '' },
      }) as CHBuilderQuery;

      expect(result.builderOptions.filters).toHaveLength(1);
      expect(result.builderOptions.filters![0]).toMatchObject({
        key: 'level',
        operator: FilterOperator.Equals,
        value: '',
      });
    });

    it('FILTER_OUT adds a NotEquals filter when none exists', () => {
      const result = datasource.toggleQueryFilter(query, {
        type: 'FILTER_OUT',
        options: { key: 'level', value: 'error' },
      }) as CHBuilderQuery;

      expect(result.builderOptions.filters).toHaveLength(1);
      expect(result.builderOptions.filters![0]).toMatchObject({
        key: 'level',
        operator: FilterOperator.NotEquals,
        value: 'error',
      });
    });

    it('FILTER_OUT accumulates multiple NotEquals filters with different values', () => {
      const queryWithFilter: CHBuilderQuery = {
        ...query,
        builderOptions: {
          ...query.builderOptions,
          filters: [
            {
              condition: 'AND',
              key: 'level',
              type: 'string',
              filterType: 'custom',
              operator: FilterOperator.NotEquals,
              value: 'a',
            },
          ],
        },
      };

      const result = datasource.toggleQueryFilter(queryWithFilter, {
        type: 'FILTER_OUT',
        options: { key: 'level', value: 'b' },
      }) as CHBuilderQuery;

      // `!= a AND != b` is valid and must be preserved.
      expect(result.builderOptions.filters).toHaveLength(2);
      expect(result.builderOptions.filters).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ operator: FilterOperator.NotEquals, value: 'a' }),
          expect.objectContaining({ operator: FilterOperator.NotEquals, value: 'b' }),
        ])
      );
    });

    it('FILTER_OUT removes existing NotEquals filter with same key+value (toggle off)', () => {
      const queryWithFilter: CHBuilderQuery = {
        ...query,
        builderOptions: {
          ...query.builderOptions,
          filters: [
            {
              condition: 'AND',
              key: 'level',
              type: 'string',
              filterType: 'custom',
              operator: FilterOperator.NotEquals,
              value: 'error',
            },
          ],
        },
      };

      const result = datasource.toggleQueryFilter(queryWithFilter, {
        type: 'FILTER_OUT',
        options: { key: 'level', value: 'error' },
      }) as CHBuilderQuery;

      expect(result.builderOptions.filters).toHaveLength(0);
    });

    it('FILTER_OUT replaces existing Equals filter with NotEquals', () => {
      const queryWithFilter: CHBuilderQuery = {
        ...query,
        builderOptions: {
          ...query.builderOptions,
          filters: [
            {
              condition: 'AND',
              key: 'level',
              type: 'string',
              filterType: 'custom',
              operator: FilterOperator.Equals,
              value: 'error',
            },
          ],
        },
      };

      const result = datasource.toggleQueryFilter(queryWithFilter, {
        type: 'FILTER_OUT',
        options: { key: 'level', value: 'error' },
      }) as CHBuilderQuery;

      expect(result.builderOptions.filters).toHaveLength(1);
      expect(result.builderOptions.filters![0]).toMatchObject({
        operator: FilterOperator.NotEquals,
        value: 'error',
      });
    });

    it('FILTER_FOR toggles off an editor-created filter that stores the real column type', () => {
      const queryWithFilter: CHBuilderQuery = {
        ...query,
        builderOptions: {
          ...query.builderOptions,
          columns: [{ name: 'SeverityText', type: 'LowCardinality(String)' }],
          filters: [
            {
              condition: 'AND',
              key: 'SeverityText',
              type: 'LowCardinality(String)',
              filterType: 'custom',
              operator: FilterOperator.Equals,
              value: 'Error',
            },
          ],
        },
      };

      const result = datasource.toggleQueryFilter(queryWithFilter, {
        type: 'FILTER_FOR',
        options: { key: 'SeverityText', value: 'Error' },
      }) as CHBuilderQuery;

      expect(result.builderOptions.filters).toHaveLength(0);
    });

    it('FILTER_FOR replaces an editor-created Equals filter with a different value (no AND-ing)', () => {
      const queryWithFilter: CHBuilderQuery = {
        ...query,
        builderOptions: {
          ...query.builderOptions,
          columns: [{ name: 'SeverityText', type: 'LowCardinality(String)' }],
          filters: [
            {
              condition: 'AND',
              key: 'SeverityText',
              type: 'LowCardinality(String)',
              filterType: 'custom',
              operator: FilterOperator.Equals,
              value: 'Error',
            },
          ],
        },
      };

      const result = datasource.toggleQueryFilter(queryWithFilter, {
        type: 'FILTER_FOR',
        options: { key: 'SeverityText', value: 'Info' },
      }) as CHBuilderQuery;

      // Must NOT produce `SeverityText = 'Error' AND SeverityText = 'Info'` (zero rows).
      expect(result.builderOptions.filters).toHaveLength(1);
      expect(result.builderOptions.filters![0]).toMatchObject({
        key: 'SeverityText',
        operator: FilterOperator.Equals,
        value: 'Info',
      });
    });

    it('works with hint-based columns via log alias', () => {
      const queryWithLevel: CHBuilderQuery = {
        ...query,
        builderOptions: {
          ...query.builderOptions,
          columns: [{ name: 'SeverityText', hint: ColumnHint.LogLevel, type: 'string' }],
        },
      };

      const result = datasource.toggleQueryFilter(queryWithLevel, {
        type: 'FILTER_FOR',
        options: { key: 'level', value: 'info' },
      }) as CHBuilderQuery;

      expect(result.builderOptions.filters).toHaveLength(1);
      expect(result.builderOptions.filters![0]).toMatchObject({
        key: '',
        hint: ColumnHint.LogLevel,
        operator: FilterOperator.Equals,
        value: 'info',
      });
    });

    it('works with OTel map keys', () => {
      const queryWithResource: CHBuilderQuery = {
        ...query,
        builderOptions: {
          ...query.builderOptions,
          columns: [{ name: 'ResourceAttributes', type: 'Map(String, String)' }],
        },
      };

      const result = datasource.toggleQueryFilter(queryWithResource, {
        type: 'FILTER_FOR',
        options: { key: 'ResourceAttributes.service.name', value: 'my-service' },
      }) as CHBuilderQuery;

      expect(result.builderOptions.filters).toHaveLength(1);
      expect(result.builderOptions.filters![0]).toMatchObject({
        mapKey: 'service.name',
        type: 'Map(String, String)',
        operator: FilterOperator.Equals,
        value: 'my-service',
      });
    });

    it('toggles off OTel map key filter when it already exists', () => {
      const queryWithMapFilter: CHBuilderQuery = {
        ...query,
        builderOptions: {
          ...query.builderOptions,
          columns: [{ name: 'ResourceAttributes', type: 'Map(String, String)' }],
          filters: [
            {
              condition: 'AND',
              key: 'ResourceAttributes',
              mapKey: 'service.name',
              type: 'Map(String, String)',
              filterType: 'custom',
              operator: FilterOperator.Equals,
              value: 'my-service',
            },
          ],
        },
      };

      const result = datasource.toggleQueryFilter(queryWithMapFilter, {
        type: 'FILTER_FOR',
        options: { key: 'ResourceAttributes.service.name', value: 'my-service' },
      }) as CHBuilderQuery;

      expect(result.builderOptions.filters).toHaveLength(0);
    });
  });

  describe('testDatasource', () => {
    it('resolves with success when the health check passes', async () => {
      const ds = cloneDeep(mockDatasource);
      jest.spyOn(ds, 'callHealthCheck').mockResolvedValue({ status: HealthStatus.OK, message: 'ok', details: {} });

      await expect(ds.testDatasource()).resolves.toEqual({ status: 'success', message: 'ok' });
    });

    // Grafana core records the test_datasource_clicked success flag from
    // whether testDatasource rejects. A returned error-status object counts
    // as success, so a failed health check MUST reject (see PR #1776 fallout).
    it('rejects when the health check fails so core records success=false', async () => {
      const ds = cloneDeep(mockDatasource);
      jest.spyOn(ds, 'callHealthCheck').mockResolvedValue({
        status: HealthStatus.Error,
        message: '[auth] code: 516, authentication failed',
        details: {},
      });

      await expect(ds.testDatasource()).rejects.toMatchObject({
        status: 'error',
        message: expect.stringContaining('Auth error'),
        error: expect.any(HealthCheckError),
      });
    });

    it('points to the logs or traces settings when the configured table does not exist', async () => {
      const ds = cloneDeep(mockDatasource);
      jest.spyOn(ds, 'callHealthCheck').mockResolvedValue({
        status: HealthStatus.Error,
        message: '[table] Table otel.otel_logz does not exist. Maybe you meant otel.otel_logs?',
        details: {},
      });

      await expect(ds.testDatasource()).rejects.toMatchObject({
        status: 'error',
        message:
          'Table error [Table otel.otel_logz does not exist. Maybe you meant otel.otel_logs?]: Check the database and table names in the logs or traces settings of this data source.',
      });
    });
  });

  // A dashboard "Filter for value" click adds a filter for every panel: here a SQL logs panel
  // that aliases `SeverityText AS level`, and a traces panel whose table has neither `level`
  // nor LogAttributes.
  describe('ad-hoc filters on the columns of each table', () => {
    const LOGS_SQL =
      "SELECT Timestamp AS timestamp, Body AS body, SeverityText AS level, LogAttributes FROM otel.otel_logs WHERE ServiceName = 'cart'";
    const TRACES_SQL = 'SELECT ServiceName, count() AS spans FROM otel.otel_traces GROUP BY ServiceName';
    const DESCRIBED: Record<string, string[]> = {
      'DESC TABLE "otel"."otel_logs"': ['Timestamp', 'SeverityText', 'ServiceName', 'Body', 'LogAttributes'],
      'DESC TABLE "otel"."otel_traces"': ['Timestamp', 'ServiceName', 'Duration', 'SpanAttributes'],
      'DESC TABLE "otel"."otel_http"': ['Timestamp', 'http.status'],
    };
    const filters = [
      { key: 'level', operator: '=', value: 'info' },
      { key: 'LogAttributes.event.name', operator: '=', value: 'proxy.access' },
      { key: 'ServiceName', operator: '=', value: 'frontend-proxy' },
    ];

    let described: string[];
    let sent: string[];
    let backend: jest.SpyInstance;

    beforeEach(() => {
      described = [];
      sent = [];
      jest.spyOn(templateSrvMock, 'replace').mockImplementation((x) => x);
      jest.spyOn(templateSrvMock, 'getVariables').mockImplementation(() => []);
      // Stands in for DataSourceWithBackend.query: renders each target through applyTemplateVariables,
      // answers DESC TABLE with the table's columns, or with no frame for an unknown table, and any
      // other query with one empty frame per target.
      backend = jest.spyOn(DataSourceWithBackend.prototype, 'query').mockImplementation(function (
        this: Datasource,
        request: DataQueryRequest<CHQuery>
      ) {
        const rendered = request.targets.map((t) =>
          this.applyTemplateVariables(t, request.scopedVars, request.filters)
        );
        if (rendered[0].rawSql.startsWith('DESC TABLE')) {
          described.push(rendered[0].rawSql);
          const columns = DESCRIBED[rendered[0].rawSql];
          return of({ data: columns ? [toDataFrame({ fields: [{ name: 'name', values: columns }] })] : [] });
        }
        sent.push(...rendered.map((q) => q.rawSql));
        return of({ data: request.targets.map((t) => toDataFrame({ refId: t.refId, fields: [] })) });
      });
    });

    afterEach(() => backend.mockRestore());

    const panelRequest = (...statements: string[]) =>
      ({
        targets: statements.map((rawSql, i) => ({ refId: `Q${i}`, rawSql, editorType: EditorType.SQL })),
        filters,
        scopedVars: {},
        timezone: 'UTC',
      }) as unknown as DataQueryRequest<CHQuery>;

    it('describes each table once, then leaves out the filters a table has no column for', async () => {
      const ds = cloneDeep(mockDatasource);

      await lastValueFrom(ds.query(panelRequest(LOGS_SQL, TRACES_SQL)));

      expect(described.sort()).toEqual(['DESC TABLE "otel"."otel_logs"', 'DESC TABLE "otel"."otel_traces"']);
      expect(sent).toEqual([
        `${LOGS_SQL}\nsettings additional_table_filters={'otel.otel_logs' : ' LogAttributes[\\'event.name\\'] = \\'proxy.access\\' AND ServiceName = \\'frontend-proxy\\' '}`,
        `${TRACES_SQL}\nsettings additional_table_filters={'otel.otel_traces' : ' ServiceName = \\'frontend-proxy\\' '}`,
      ]);

      await lastValueFrom(ds.query(panelRequest(TRACES_SQL)));
      expect(described).toHaveLength(2);
    });

    it('shares one DESC TABLE between panels that read the same table', async () => {
      const ds = cloneDeep(mockDatasource);

      await Promise.all([
        lastValueFrom(ds.query(panelRequest(TRACES_SQL))),
        lastValueFrom(ds.query(panelRequest(TRACES_SQL))),
      ]);

      expect(described).toEqual(['DESC TABLE "otel"."otel_traces"']);
      expect(sent).toHaveLength(2);
    });

    it('keeps every filter on a table it could not describe, and describes it again next time', async () => {
      const ds = cloneDeep(mockDatasource);
      const sql = 'SELECT ServiceName FROM otel.otel_unknown';

      await lastValueFrom(ds.query(panelRequest(sql)));
      await lastValueFrom(ds.query(panelRequest(sql)));

      expect(described).toEqual(['DESC TABLE "otel"."otel_unknown"', 'DESC TABLE "otel"."otel_unknown"']);
      expect(sent[1]).toContain(
        "' level = \\'info\\' AND LogAttributes[\\'event.name\\'] = \\'proxy.access\\' AND ServiceName = \\'frontend-proxy\\' '"
      );
    });

    it('does not describe tables for a request without ad-hoc filters', async () => {
      await lastValueFrom(cloneDeep(mockDatasource).query({ ...panelRequest(TRACES_SQL), filters: [] }));

      expect(described).toEqual([]);
      expect(sent).toEqual([TRACES_SQL]);
    });

    describe('notices', () => {
      const noticesByRefId = (response: DataQueryResponse): Record<string, QueryResultMetaNotice[] | undefined> =>
        Object.fromEntries((response.data as DataFrame[]).map((frame) => [frame.refId ?? '', frame.meta?.notices]));

      it('adds one notice to the frames of each query that leaves filters out', async () => {
        const response = await lastValueFrom(cloneDeep(mockDatasource).query(panelRequest(LOGS_SQL, TRACES_SQL)));

        expect(noticesByRefId(response)).toEqual({
          Q0: [
            {
              severity: 'info',
              text: 'Filter "level = info" isn\'t applied here: otel.otel_logs has no column level.',
            },
          ],
          Q1: [
            {
              severity: 'info',
              text: 'Filter "level = info" isn\'t applied here: otel.otel_traces has no column level. Filter "LogAttributes.event.name = proxy.access" isn\'t applied here: otel.otel_traces has no column LogAttributes.',
            },
          ],
        });
      });

      it('reads a key from a query source as a column name, as the query does', async () => {
        jest
          .spyOn(templateSrvMock, 'replace')
          .mockImplementation((x) =>
            x === '$clickhouse_adhoc_query' ? 'SELECT "http.status" FROM otel.otel_http' : x
          );
        const sql = 'SELECT Timestamp, `http.status` FROM otel.otel_http';

        const response = await lastValueFrom(
          cloneDeep(mockDatasource).query({
            ...panelRequest(sql),
            filters: [{ key: 'http.status', operator: '=', value: '500' }],
          })
        );

        expect(sent).toEqual([
          `${sql}\nsettings additional_table_filters={'otel.otel_http' : ' http.status = \\'500\\' '}`,
        ]);
        expect(noticesByRefId(response)).toEqual({ Q0: undefined });
      });

      it('keeps the notices a frame already has', async () => {
        backend.mockImplementation((request: DataQueryRequest<CHQuery>) =>
          of({
            data: request.targets.map((t) =>
              t.rawSql?.startsWith('DESC TABLE')
                ? toDataFrame({ fields: [{ name: 'name', values: DESCRIBED[t.rawSql] }] })
                : {
                    ...toDataFrame({ refId: t.refId, fields: [] }),
                    meta: { notices: [{ severity: 'warning', text: 'x' }] },
                  }
            ),
          })
        );

        const response = await lastValueFrom(cloneDeep(mockDatasource).query(panelRequest(TRACES_SQL)));

        expect(noticesByRefId(response).Q0?.map((n) => n.severity)).toEqual(['warning', 'info']);
      });

      it('adds no notice when the query takes every filter or there are no filters', async () => {
        const ds = cloneDeep(mockDatasource);
        const service = [{ key: 'ServiceName', operator: '=', value: 'cart' }];

        const filtered = await lastValueFrom(ds.query({ ...panelRequest(LOGS_SQL, TRACES_SQL), filters: service }));
        const unfiltered = await lastValueFrom(ds.query({ ...panelRequest(LOGS_SQL, TRACES_SQL), filters: [] }));

        expect(noticesByRefId(filtered)).toEqual({ Q0: undefined, Q1: undefined });
        expect(noticesByRefId(unfiltered)).toEqual({ Q0: undefined, Q1: undefined });
      });

      it('adds no notice to a query that places the filters with $__adHocFilters', async () => {
        const sql = "SELECT * FROM otel.otel_traces SETTINGS $__adHocFilters('otel.otel_traces')";

        const response = await lastValueFrom(cloneDeep(mockDatasource).query(panelRequest(sql)));

        expect(noticesByRefId(response)).toEqual({ Q0: undefined });
      });
    });

    describe('getDrilldownsApplicability', () => {
      const query = (rawSql: string, extra: Partial<CHQuery> = {}) =>
        ({ refId: 'A', rawSql, editorType: EditorType.SQL, ...extra }) as CHQuery;

      it('reports the filters a panel leaves out, with the reason', async () => {
        const result = await cloneDeep(mockDatasource).getDrilldownsApplicability({
          filters,
          queries: [query(TRACES_SQL)],
        });

        expect(result).toEqual([
          { key: 'level', applicable: false, reason: 'otel.otel_traces has no column level.' },
          {
            key: 'LogAttributes.event.name',
            applicable: false,
            reason: 'otel.otel_traces has no column LogAttributes.',
          },
          { key: 'ServiceName', applicable: true },
        ]);
      });

      it('counts a filter as applicable when one of the queries takes it', async () => {
        const result = await cloneDeep(mockDatasource).getDrilldownsApplicability({
          filters,
          queries: [query(LOGS_SQL), query(TRACES_SQL)],
        });

        expect(result).toEqual([
          {
            key: 'level',
            applicable: false,
            reason: 'otel.otel_logs has no column level. otel.otel_traces has no column level.',
          },
          { key: 'LogAttributes.event.name', applicable: true },
          { key: 'ServiceName', applicable: true },
        ]);
      });

      it('keeps the origin of each filter, and skips hidden queries', async () => {
        const result = await cloneDeep(mockDatasource).getDrilldownsApplicability({
          filters: [{ key: 'level', operator: '=', value: 'info', origin: 'dashboard' }],
          queries: [query(LOGS_SQL, { hide: true }), query(TRACES_SQL)],
        });

        expect(result).toEqual([
          { key: 'level', origin: 'dashboard', applicable: false, reason: 'otel.otel_traces has no column level.' },
        ]);
      });

      it('takes every filter for a query that places them with $__adHocFilters', async () => {
        const result = await cloneDeep(mockDatasource).getDrilldownsApplicability({
          filters,
          queries: [query("SELECT * FROM otel.otel_traces SETTINGS $__adHocFilters('otel.otel_traces')")],
        });

        expect(result.map((r) => r.applicable)).toEqual([true, true, true]);
        expect(described).toEqual([]);
      });

      it('has nothing to report without filters or queries', async () => {
        const ds = cloneDeep(mockDatasource);

        expect(await ds.getDrilldownsApplicability({ filters: [], queries: [query(TRACES_SQL)] })).toEqual([]);
        expect(await ds.getDrilldownsApplicability({ filters, queries: [] })).toEqual([]);
        expect(await ds.getDrilldownsApplicability()).toEqual([]);
      });
    });
  });
});
