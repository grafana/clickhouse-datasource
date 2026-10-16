import {
  BuilderMode,
  ColumnHint,
  FilterOperator,
  QueryBuilderOptions,
  QueryType,
  TableColumn,
  TimeUnit,
} from 'types/queryBuilder';
import {
  applyTraceSearchFieldConfig,
  bindTimeRangeMacros,
  columnLabelToPlaceholder,
  dataFrameHasLogLabelWithName,
  foldDiscoveredLogFieldsIntoLabels,
  foldSqlLogFieldsIntoLabels,
  getBuilderOptions,
  isBuilderOptionsRunnable,
  labelsFieldName,
  transformQueryResponseWithTraceAndLogLinks,
  transformTraceTagFields,
  tryApplyColumnHints,
  withEscapedTraceId,
} from './utils';
import { newMockDatasource } from '__mocks__/datasource';
import {
  CoreApp,
  DataFrame,
  DataQueryRequest,
  DataQueryResponse,
  DataSourceInstanceSettings,
  dateTime,
  Field,
  FieldType,
  PreferredVisualisationType,
} from '@grafana/data';
import { DataSourceSrv, setDataSourceSrv } from '@grafana/runtime';
import { CHBuilderQuery, CHQuery, EditorType } from 'types/sql';
import { Datasource } from './CHDatasource';
import otel from 'otel';
import { generateSql } from './sqlGenerator';

const mockTemplateSrv = { replace: jest.fn((value: string) => value), getVariables: jest.fn(() => []) };
jest.mock('@grafana/runtime', () => ({
  ...(jest.requireActual('@grafana/runtime') as object),
  getTemplateSrv: () => mockTemplateSrv,
}));

describe('isBuilderOptionsRunnable', () => {
  it('should return false for empty builder options', () => {
    const opts: QueryBuilderOptions = {
      database: 'default',
      table: 'test',
      queryType: QueryType.Table,
    };

    const runnable = isBuilderOptionsRunnable(opts);
    expect(runnable).toBe(false);
  });

  it('should return true for valid builder options', () => {
    const opts: QueryBuilderOptions = {
      database: 'default',
      table: 'test',
      queryType: QueryType.Table,
      columns: [{ name: 'valid_column' }],
    };

    const runnable = isBuilderOptionsRunnable(opts);
    expect(runnable).toBe(true);
  });
});

describe('getBuilderOptions', () => {
  const builderOptions: QueryBuilderOptions = {
    database: 'default',
    table: 'test',
    queryType: QueryType.Table,
  };

  it('returns top-level builderOptions for a builder query', () => {
    const query: CHQuery = {
      refId: 'A',
      editorType: EditorType.Builder,
      rawSql: '',
      pluginVersion: '',
      builderOptions,
    };
    expect(getBuilderOptions(query)).toBe(builderOptions);
  });

  it('returns the stashed meta.builderOptions for a raw-SQL query', () => {
    const query: CHQuery = {
      refId: 'A',
      editorType: EditorType.SQL,
      rawSql: 'SELECT 1',
      pluginVersion: '',
      meta: { builderOptions },
    };
    expect(getBuilderOptions(query)).toBe(builderOptions);
  });

  it('returns undefined for a raw-SQL query with no builderOptions', () => {
    const query: CHQuery = {
      refId: 'A',
      editorType: EditorType.SQL,
      rawSql: 'SELECT 1',
      pluginVersion: '',
    };
    expect(getBuilderOptions(query)).toBeUndefined();
  });

  it('returns undefined when the query is undefined', () => {
    expect(getBuilderOptions(undefined)).toBeUndefined();
  });
});

describe('tryApplyColumnHints', () => {
  it('does not apply hints when queryType and hint map are not provided', () => {
    const columns = [
      { name: 'a', alias: undefined, hint: undefined },
      { name: 'b', alias: undefined, hint: undefined },
    ];

    tryApplyColumnHints(columns);

    expect(columns[0].hint).toBeUndefined();
    expect(columns[1].hint).toBeUndefined();
  });

  it('applies time hint to columns that contain "time"', () => {
    const columns = [
      { name: 'Timestamp', alias: undefined, hint: undefined },
      { name: 'log_timestamp', alias: undefined, hint: undefined },
    ];

    tryApplyColumnHints(columns);

    expect(columns[0].hint).toEqual(ColumnHint.Time);
    expect(columns[1].hint).toEqual(ColumnHint.Time);
  });

  it('does not apply hints to column with existing hint', () => {
    const columns = [{ name: 'time', alias: undefined, hint: ColumnHint.TraceServiceName }];

    tryApplyColumnHints(columns);

    expect(columns[0].hint).toEqual(ColumnHint.TraceServiceName);
  });

  it('applies hints by column name according to hint map, ignoring case', () => {
    const columns = [
      { name: 'Super_Custom_Timestamp', alias: undefined, hint: undefined },
      { name: 'LogLevel', alias: undefined, hint: undefined },
    ];
    const hintMap: Map<ColumnHint, string> = new Map([
      [ColumnHint.Time, 'super_custom_timestamp'],
      [ColumnHint.LogLevel, 'LogLevel'],
    ]);

    tryApplyColumnHints(columns, hintMap);

    expect(columns[0].hint).toEqual(ColumnHint.Time);
    expect(columns[1].hint).toEqual(ColumnHint.LogLevel);
  });

  it('applies hints by column alias according to hint map, ignoring case', () => {
    const columns = [
      { name: 'other name', alias: 'Super_Custom_Timestamp', hint: undefined },
      { name: 'other name', alias: 'LogLevel', hint: undefined },
    ];
    const hintMap: Map<ColumnHint, string> = new Map([
      [ColumnHint.Time, 'super_custom_timestamp'],
      [ColumnHint.LogLevel, 'LogLevel'],
    ]);

    tryApplyColumnHints(columns, hintMap);

    expect(columns[0].hint).toEqual(ColumnHint.Time);
    expect(columns[1].hint).toEqual(ColumnHint.LogLevel);
  });
});

describe('columnLabelToPlaceholder', () => {
  it('converts to lowercase and removes multiple spaces', () => {
    const expected = 'expected_test_output';
    const actual = columnLabelToPlaceholder('Expected TEST output');
    expect(actual).toEqual(expected);
  });
});

describe('applyTraceSearchFieldConfig', () => {
  const buildTraceSearchRequestResponse = (
    fields: Field[],
    builderOptions: Partial<QueryBuilderOptions> = {}
  ): [DataQueryRequest<CHQuery>, DataQueryResponse] => {
    const inputQuery: CHBuilderQuery = {
      refId: 'A',
      editorType: EditorType.Builder,
      builderOptions: {
        database: 'default',
        table: 'otel_traces',
        queryType: QueryType.Traces,
        ...builderOptions,
      },
      pluginVersion: '',
      rawSql: '',
    };

    const request: DataQueryRequest<CHQuery> = {
      requestId: '',
      interval: '',
      intervalMs: 0,
      range: {} as any,
      scopedVars: {} as any,
      targets: [inputQuery],
      timezone: '',
      app: CoreApp.Explore,
      startTime: 0,
    };

    const data: DataFrame[] = [
      {
        fields,
        length: 1,
        refId: 'A',
      },
    ];
    const response: DataQueryResponse = { data };

    return [request, response];
  };

  it('applies field configs to trace search result fields', () => {
    const fields: Field[] = [
      { name: 'traceID', type: FieldType.string, config: {}, values: [] },
      { name: 'serviceName', type: FieldType.string, config: {}, values: [] },
      { name: 'operationName', type: FieldType.string, config: {}, values: [] },
      { name: 'startTime', type: FieldType.time, config: {}, values: [] },
      { name: 'duration', type: FieldType.number, config: {}, values: [] },
    ];

    const [request, response] = buildTraceSearchRequestResponse(fields);
    applyTraceSearchFieldConfig(request, response);

    expect(response.data[0].fields[4].config.unit).toBe('ms');
    expect(response.data[0].fields[4].config.displayName).toBe('Duration');
    expect(response.data[0].fields[0].config.displayName).toBe('Trace ID');
    expect(response.data[0].fields[1].config.displayName).toBe('Service Name');
    expect(response.data[0].fields[2].config.displayName).toBe('Operation Name');
    expect(response.data[0].fields[3].config.displayName).toBe('Start Time');
  });

  it('does not apply field configs to trace ID mode queries', () => {
    const fields: Field[] = [{ name: 'duration', type: FieldType.number, config: {}, values: [] }];

    const [request, response] = buildTraceSearchRequestResponse(fields, {
      meta: { isTraceIdMode: true, traceId: 'abc123' },
    });
    applyTraceSearchFieldConfig(request, response);

    expect(response.data[0].fields[0].config.unit).toBeUndefined();
  });

  it('does not apply field configs to non-trace queries', () => {
    const fields: Field[] = [{ name: 'duration', type: FieldType.number, config: {}, values: [] }];

    const [request, response] = buildTraceSearchRequestResponse(fields, {
      queryType: QueryType.Table,
    });
    applyTraceSearchFieldConfig(request, response);

    expect(response.data[0].fields[0].config.unit).toBeUndefined();
  });

  it('preserves existing field config properties', () => {
    const fields: Field[] = [{ name: 'duration', type: FieldType.number, config: { decimals: 2 }, values: [] }];

    const [request, response] = buildTraceSearchRequestResponse(fields);
    applyTraceSearchFieldConfig(request, response);

    expect(response.data[0].fields[0].config.unit).toBe('ms');
    expect(response.data[0].fields[0].config.decimals).toBe(2);
  });

  it('does not modify fields that have no matching config', () => {
    const fields: Field[] = [{ name: 'customColumn', type: FieldType.string, config: {}, values: [] }];

    const [request, response] = buildTraceSearchRequestResponse(fields);
    applyTraceSearchFieldConfig(request, response);

    expect(response.data[0].fields[0].config).toEqual({});
  });
});

describe('transformQueryResponseWithTraceAndLogLinks', () => {
  const configureOtelLogs = (datasource: Datasource) => {
    datasource.settings.jsonData.logs = {
      defaultDatabase: 'otel',
      defaultTable: 'otel_logs',
      otelEnabled: true,
      otelVersion: 'latest',
    };
  };

  const configureOtelTraces = (datasource: Datasource) => {
    datasource.settings.jsonData.traces = {
      defaultDatabase: 'otel',
      defaultTable: 'otel_traces',
      otelEnabled: true,
      otelVersion: 'latest',
      durationUnit: TimeUnit.Nanoseconds,
    };
  };

  const buildTestRequestResponse = (
    builderOptions: Partial<QueryBuilderOptions>
  ): [DataQueryRequest<CHQuery>, DataQueryResponse] => {
    const inputQuery: CHBuilderQuery = {
      refId: 'A',
      editorType: EditorType.Builder,
      builderOptions: {
        database: '',
        table: '',
        queryType: QueryType.Traces,
        ...builderOptions,
      },
      pluginVersion: '',
      rawSql: '',
    };

    const request: DataQueryRequest<CHQuery> = {
      requestId: '',
      interval: '',
      intervalMs: 0,
      range: {
        from: dateTime(1735689600000), // 2025-01-01T00:00:00Z
        to: dateTime(1735693200000), // 2025-01-01T01:00:00Z
        raw: { from: 'now-1h', to: 'now' },
      },
      scopedVars: {} as any,
      targets: [inputQuery],
      timezone: '',
      app: CoreApp.Explore,
      startTime: 0,
    };

    const field: Field = {
      name: 'traceID',
      type: FieldType.string,
      config: {},
      values: [],
    };
    const data: DataFrame[] = [
      {
        fields: [field],
        length: 1,
        refId: 'A',
      },
    ];
    const response: DataQueryResponse = { data };

    return [request, response];
  };

  it('inserts links into trace query. Copy trace columns, default log columns.', async () => {
    const mockDatasource = newMockDatasource();
    configureOtelLogs(mockDatasource);
    const getDefaultTraceDatabase = jest.spyOn(mockDatasource, 'getDefaultTraceDatabase');
    const getDefaultTraceTable = jest.spyOn(mockDatasource, 'getDefaultTraceTable');
    const getDefaultTraceColumns = jest.spyOn(mockDatasource, 'getDefaultTraceColumns');
    const getDefaultLogsDatabase = jest.spyOn(mockDatasource, 'getDefaultLogsDatabase');
    const getDefaultLogsTable = jest.spyOn(mockDatasource, 'getDefaultLogsTable');
    const getDefaultLogsColumns = jest.spyOn(mockDatasource, 'getDefaultLogsColumns');

    const builderOptions: Partial<QueryBuilderOptions> = {
      queryType: QueryType.Traces,
      columns: [{ name: 'a' }],
    };

    const [request, response] = buildTestRequestResponse(builderOptions);
    const out = await transformQueryResponseWithTraceAndLogLinks(mockDatasource, request, response);

    const links = out?.data[0]?.fields[0]?.config?.links;
    expect(links).not.toBeUndefined();
    expect(links).toHaveLength(2);
    expect(getDefaultTraceDatabase).not.toHaveBeenCalled();
    expect(getDefaultTraceTable).not.toHaveBeenCalled();
    expect(getDefaultTraceColumns).not.toHaveBeenCalled();
    expect(getDefaultLogsDatabase).toHaveBeenCalled();
    expect(getDefaultLogsTable).toHaveBeenCalled();
    expect(getDefaultLogsColumns).toHaveBeenCalled();
  });

  it('inserts links into logs query. Copy logs columns, default trace columns.', async () => {
    const mockDatasource = newMockDatasource();
    configureOtelTraces(mockDatasource);
    jest.spyOn(mockDatasource, 'fetchColumns').mockResolvedValue([]);
    const getDefaultTraceDatabase = jest.spyOn(mockDatasource, 'getDefaultTraceDatabase');
    const getDefaultTraceTable = jest.spyOn(mockDatasource, 'getDefaultTraceTable');
    const getDefaultTraceColumns = jest.spyOn(mockDatasource, 'getDefaultTraceColumns');
    const getDefaultLogsDatabase = jest.spyOn(mockDatasource, 'getDefaultLogsDatabase');
    const getDefaultLogsTable = jest.spyOn(mockDatasource, 'getDefaultLogsTable');
    const getDefaultLogsColumns = jest.spyOn(mockDatasource, 'getDefaultLogsColumns');
    const getDefaultTraceEventsColumnPrefix = jest.spyOn(mockDatasource, 'getDefaultTraceEventsColumnPrefix');
    const getDefaultTraceLinksColumnPrefix = jest.spyOn(mockDatasource, 'getDefaultTraceLinksColumnPrefix');

    const builderOptions: Partial<QueryBuilderOptions> = {
      queryType: QueryType.Logs,
    };

    const [request, response] = buildTestRequestResponse(builderOptions);
    const out = await transformQueryResponseWithTraceAndLogLinks(mockDatasource, request, response);

    const links = out?.data[0]?.fields[0]?.config?.links;
    expect(links).not.toBeUndefined();
    expect(links).toHaveLength(2);
    expect(getDefaultTraceDatabase).toHaveBeenCalled();
    expect(getDefaultTraceTable).toHaveBeenCalled();
    expect(getDefaultTraceColumns).toHaveBeenCalled();
    expect(getDefaultLogsDatabase).not.toHaveBeenCalled();
    expect(getDefaultLogsTable).not.toHaveBeenCalled();
    // getDefaultLogsColumns is now called to get traceIdColumnName for correlation
    expect(getDefaultLogsColumns).toHaveBeenCalled();
    expect(getDefaultTraceEventsColumnPrefix).toHaveBeenCalled();
    expect(getDefaultTraceLinksColumnPrefix).toHaveBeenCalled();
  });

  it('leaves events and links out of the View trace query when no prefix is configured (#1715)', async () => {
    const mockDatasource = newMockDatasource();
    mockDatasource.settings.jsonData.traces = {
      defaultDatabase: 'app',
      defaultTable: 'spans',
      otelEnabled: false,
      traceIdColumn: 'trace_id',
      spanIdColumn: 'span_id',
      startTimeColumn: 'started_at',
      durationColumn: 'duration',
    };
    jest.spyOn(mockDatasource, 'fetchColumns').mockResolvedValue([]);

    const [request, response] = buildTestRequestResponse({ queryType: QueryType.Logs });
    const out = await transformQueryResponseWithTraceAndLogLinks(mockDatasource, request, response);

    const links = out?.data[0]?.fields[0]?.config?.links;
    const traceQuery = links?.find((link: any) => link.title === 'View trace')?.internal?.query as CHBuilderQuery;
    expect(traceQuery.builderOptions.meta?.traceEventsColumnPrefix).toBe('');
    expect(traceQuery.builderOptions.meta?.traceLinksColumnPrefix).toBe('');
    expect(traceQuery.rawSql).toContain('"app"."spans"');
    expect(traceQuery.rawSql).not.toContain('Events');
    expect(traceQuery.rawSql).not.toContain('Links');
  });

  it('includes TraceId filter in View logs link query using configured column', async () => {
    const mockDatasource = newMockDatasource();
    // Mock that TraceId is configured
    jest.spyOn(mockDatasource, 'getDefaultLogsTable').mockReturnValue('logs');
    jest.spyOn(mockDatasource, 'getDefaultLogsColumns').mockReturnValue(new Map([[ColumnHint.TraceId, 'TraceId']]));

    const builderOptions: Partial<QueryBuilderOptions> = {
      queryType: QueryType.Traces,
      columns: [{ name: 'a' }],
    };

    const [request, response] = buildTestRequestResponse(builderOptions);
    const out = await transformQueryResponseWithTraceAndLogLinks(mockDatasource, request, response);

    const links = out?.data[0]?.fields[0]?.config?.links;
    const viewLogsLink = links?.find((link: any) => link.title === 'View logs');

    const logsQuery = viewLogsLink?.internal?.query as CHBuilderQuery;
    expect(logsQuery.builderOptions.columns).toBeDefined();

    // TraceId column should be in the columns array
    const traceIdColumn = logsQuery.builderOptions.columns?.find((c) => c.hint === ColumnHint.TraceId);
    expect(traceIdColumn).toBeDefined();
    expect(traceIdColumn?.name).toBe('TraceId');

    // Filter should have the TraceId hint and column name as key
    const traceIdFilter = logsQuery.builderOptions.filters?.find((f) => (f as any).hint === ColumnHint.TraceId) as any;
    expect(traceIdFilter).toBeDefined();
    expect(traceIdFilter.key).toBe('TraceId');
  });

  it('does not crash on a raw-SQL query with a trace_id column and no trace/table defaults (issue repro)', async () => {
    const mockDatasource = newMockDatasource();
    // Reproduce the customer environment: raw SQL, no trace defaults, and no default table,
    // so the trace-link transform takes the "create from defaults" branch with empty db/table.
    jest.spyOn(mockDatasource, 'getDefaultTraceDatabase').mockReturnValue('');
    jest.spyOn(mockDatasource, 'getDefaultTraceTable').mockReturnValue('');
    jest.spyOn(mockDatasource, 'getDefaultDatabase').mockReturnValue('');
    jest.spyOn(mockDatasource, 'getDefaultTable').mockReturnValue('');

    const sqlQuery: CHQuery = {
      refId: 'A',
      editorType: EditorType.SQL,
      rawSql: 'SELECT trace_id FROM some_table',
      pluginVersion: '',
    };

    const request: DataQueryRequest<CHQuery> = {
      requestId: '',
      interval: '',
      intervalMs: 0,
      range: {} as any,
      scopedVars: {} as any,
      targets: [sqlQuery],
      timezone: '',
      app: CoreApp.Explore,
      startTime: 0,
    };

    const response: DataQueryResponse = {
      data: [
        {
          refId: 'A',
          length: 1,
          fields: [{ name: 'trace_id', type: FieldType.string, config: {}, values: ['abc123'] }],
        } as DataFrame,
      ],
    };

    const out = await transformQueryResponseWithTraceAndLogLinks(mockDatasource, request, response);
    expect(out.data[0].fields[0].config.links ?? []).toHaveLength(0);
  });

  it('embeds a serializable datasource ref (not the live instance) in trace/log link queries', async () => {
    // The live Datasource instance contains a circular reference (datasource.variables.datasource
    // === datasource, added with CustomVariableSupport). Embedding the instance in a data link's
    // internal query makes Grafana's link scanner (getStringsFromObject) recurse infinitely on
    // older Grafana, throwing "Maximum call stack size exceeded". The link must carry a plain
    // { uid, type } ref instead.
    const mockDatasource = newMockDatasource();
    configureOtelLogs(mockDatasource);
    configureOtelTraces(mockDatasource);
    jest.spyOn(mockDatasource, 'fetchColumns').mockResolvedValue([]);

    const [request, response] = buildTestRequestResponse({
      queryType: QueryType.Traces,
      columns: [{ name: 'a' }],
    });
    const out = await transformQueryResponseWithTraceAndLogLinks(mockDatasource, request, response);

    const frame = out.data[0] as DataFrame;
    const links = frame.fields[0].config.links ?? [];
    const viewTrace = links.find((l) => l.title === 'View trace');
    const viewLogs = links.find((l) => l.title === 'View logs');
    expect(viewTrace).toBeDefined();
    expect(viewLogs).toBeDefined();

    for (const link of [viewTrace!, viewLogs!]) {
      const embedded = (link.internal!.query as CHBuilderQuery).datasource;
      // Must be a plain ref, not the live instance (which is circular).
      expect(embedded).not.toBe(mockDatasource);
      expect(embedded).toEqual({ uid: 'clickhouse_ds', type: 'grafana-clickhouse-datasource' });
      // The whole internal query must be JSON-serializable (no circular references reach Grafana).
      expect(() => JSON.stringify(link.internal!.query)).not.toThrow();
    }
  });

  describe('trace ID link rawSql pre-generation', () => {
    const newOtelMockDatasource = (): Datasource => {
      const ds = newMockDatasource();
      (ds as any).settings = {
        ...((ds as any).settings || {}),
        jsonData: {
          ...(((ds as any).settings || {}).jsonData || {}),
          defaultDatabase: 'otel',
          traces: {
            defaultDatabase: 'otel',
            defaultTable: 'otel_traces',
            otelEnabled: true,
            otelVersion: 'latest',
            durationUnit: TimeUnit.Nanoseconds,
          },
        },
      };
      return ds;
    };

    it('trace→trace link queries the datasource for companion existence (not the stale meta value)', async () => {
      // The original query has hasTraceTimestampTable: false in its meta, but
      // the datasource cache resolves true — the link should use the fresh value.
      const mockDatasource = newOtelMockDatasource();
      jest.spyOn(mockDatasource, 'fetchColumns').mockResolvedValue([]);
      jest.spyOn(mockDatasource, 'hasTraceTimestampTable').mockResolvedValue(true);
      const otelConfig = otel.getVersion('latest')!;
      const columns = Array.from(otelConfig.traceColumnMap, ([hint, name]) => ({ name, hint }));

      const builderOptions: Partial<QueryBuilderOptions> = {
        database: 'otel',
        table: 'otel_traces',
        queryType: QueryType.Traces,
        columns,
        meta: {
          otelEnabled: true,
          otelVersion: 'latest',
          traceDurationUnit: TimeUnit.Nanoseconds,
          hasTraceTimestampTable: false, // stale / not yet set by editor
        },
      };

      const [request, response] = buildTestRequestResponse(builderOptions);
      const out = await transformQueryResponseWithTraceAndLogLinks(mockDatasource, request, response);

      const links = out?.data[0]?.fields[0]?.config?.links;
      const viewTraceLink = links?.find((link: any) => link.title === 'View trace');
      const traceQuery = viewTraceLink?.internal?.query as CHBuilderQuery;

      expect(traceQuery.rawSql).toContain('otel_traces_trace_id_ts');
      expect(traceQuery.rawSql).toContain('__gf_trace_start');
      expect(traceQuery.rawSql).toContain('__gf_trace_end');
      expect(traceQuery.builderOptions.meta?.hasTraceTimestampTable).toBe(true);
    });

    it('trace→trace link probes the companion named by the saved query suffix, not the config suffix', async () => {
      // A saved query baked with meta.traceTimestampTableSuffix: '_saved_ts'
      // generates SQL against otel_traces_saved_ts. The existence check must
      // probe that same table: probing the config-suffix companion
      // (otel_traces_trace_id_ts here, which does not exist) would drop the
      // optimization, or in the reverse case pass the check and ship SQL
      // referencing a missing table (UNKNOWN_TABLE).
      const mockDatasource = newOtelMockDatasource();
      jest.spyOn(mockDatasource, 'fetchTables').mockResolvedValue(['otel_traces', 'otel_traces_saved_ts']);
      const companionColumns: TableColumn[] = [
        { name: 'TraceId', type: 'String', label: 'TraceId', picklistValues: [] },
        { name: 'Start', type: 'DateTime64(9)', label: 'Start', picklistValues: [] },
        { name: 'End', type: 'DateTime64(9)', label: 'End', picklistValues: [] },
      ];
      jest
        .spyOn(mockDatasource, 'fetchColumns')
        .mockImplementation((_database, table) =>
          Promise.resolve(table === 'otel_traces_saved_ts' ? companionColumns : [])
        );
      const otelConfig = otel.getVersion('latest')!;
      const columns = Array.from(otelConfig.traceColumnMap, ([hint, name]) => ({ name, hint }));

      const builderOptions: Partial<QueryBuilderOptions> = {
        database: 'otel',
        table: 'otel_traces',
        queryType: QueryType.Traces,
        columns,
        meta: {
          otelEnabled: true,
          otelVersion: 'latest',
          traceDurationUnit: TimeUnit.Nanoseconds,
          traceTimestampTableSuffix: '_saved_ts',
        },
      };

      const [request, response] = buildTestRequestResponse(builderOptions);
      const out = await transformQueryResponseWithTraceAndLogLinks(mockDatasource, request, response);

      const links = out?.data[0]?.fields[0]?.config?.links;
      const viewTraceLink = links?.find((link: any) => link.title === 'View trace');
      const traceQuery = viewTraceLink?.internal?.query as CHBuilderQuery;

      expect(traceQuery.builderOptions.meta?.hasTraceTimestampTable).toBe(true);
      expect(traceQuery.builderOptions.meta?.traceTimestampTableSuffix).toBe('_saved_ts');
      expect(traceQuery.rawSql).toContain('otel_traces_saved_ts');
    });

    it('trace→trace link auto-detects JSON tag columns via fetchColumns', async () => {
      const mockDatasource = newOtelMockDatasource();
      // fetchColumns reports SpanAttributes and ResourceAttributes as JSON type
      jest.spyOn(mockDatasource, 'fetchColumns').mockResolvedValue([
        { name: 'SpanAttributes', type: 'JSON', hint: ColumnHint.TraceTags },
        { name: 'ResourceAttributes', type: 'JSON', hint: ColumnHint.TraceServiceTags },
      ] as any);
      const otelConfig = otel.getVersion('latest')!;
      // columns do NOT have type:'JSON' pre-set (simulating saved query / OTel already enabled on mount)
      const columns = Array.from(otelConfig.traceColumnMap, ([hint, name]) => ({ name, hint }));

      const builderOptions: Partial<QueryBuilderOptions> = {
        database: 'otel',
        table: 'otel_traces',
        queryType: QueryType.Traces,
        columns,
        meta: { otelEnabled: true, otelVersion: 'latest' },
      };

      const [request, response] = buildTestRequestResponse(builderOptions);
      const out = await transformQueryResponseWithTraceAndLogLinks(mockDatasource, request, response);

      const traceQuery = out?.data[0]?.fields[0]?.config?.links?.find((link: any) => link.title === 'View trace')
        ?.internal?.query as CHBuilderQuery;

      expect(traceQuery.rawSql).toContain('"SpanAttributes" as tags');
      expect(traceQuery.rawSql).not.toContain('JSONAllPaths("SpanAttributes")');
      expect(traceQuery.rawSql).not.toContain('mapKeys("SpanAttributes")');
      expect(traceQuery.builderOptions.meta?.tagsAreJSON).toBe(true);
    });

    it('live fetchColumns result overrides stale meta.tagsAreJSON when schema is Map-typed', async () => {
      // Regression guard for the stale meta fallback bug:
      // If fetchColumns returns Map-typed columns but meta.tagsAreJSON is saved as true
      // (from a prior JSON-schema table), effectiveTagsAreJSON must be false so the
      // SQL generator uses mapKeys() rather than JSON-path SQL.
      const mockDatasource = newOtelMockDatasource();
      // fetchColumns returns Map-typed columns (no JSON)
      jest.spyOn(mockDatasource, 'fetchColumns').mockResolvedValue([
        { name: 'SpanAttributes', type: 'Map(String,String)', label: 'SpanAttributes', picklistValues: [] },
        { name: 'ResourceAttributes', type: 'Map(String,String)', label: 'ResourceAttributes', picklistValues: [] },
      ]);
      const otelConfig = otel.getVersion('latest')!;
      const columns = Array.from(otelConfig.traceColumnMap, ([hint, name]) => ({ name, hint }));

      const builderOptions: Partial<QueryBuilderOptions> = {
        database: 'otel',
        table: 'otel_traces',
        queryType: QueryType.Traces,
        columns,
        // Stale saved meta: was true from when the table used JSON columns
        meta: { otelEnabled: true, otelVersion: 'latest', tagsAreJSON: true },
      };

      const [request, response] = buildTestRequestResponse(builderOptions);
      const out = await transformQueryResponseWithTraceAndLogLinks(mockDatasource, request, response);

      const traceQuery = out?.data[0]?.fields[0]?.config?.links?.find((link: any) => link.title === 'View trace')
        ?.internal?.query as CHBuilderQuery;

      // Live schema wins: Map SQL, not JSON-path SQL
      expect(traceQuery.builderOptions.meta?.tagsAreJSON).toBe(false);
      expect(traceQuery.rawSql).toContain('mapKeys');
      expect(traceQuery.rawSql).not.toContain('"SpanAttributes" as tags');
    });

    it('logs→trace link with OTel ships optimized rawSql on first click when the companion table exists', async () => {
      // Confirms the #1705 behavior is preserved: the very first View Trace
      // click after a fresh page load uses the _trace_id_ts optimization,
      // because hasTraceTimestampTable is awaited before rawSql is generated.
      const mockDatasource = newOtelMockDatasource();
      jest.spyOn(mockDatasource, 'fetchColumns').mockResolvedValue([]);
      jest.spyOn(mockDatasource, 'hasTraceTimestampTable').mockResolvedValue(true);

      const builderOptions: Partial<QueryBuilderOptions> = {
        queryType: QueryType.Logs,
      };

      const [request, response] = buildTestRequestResponse(builderOptions);
      const out = await transformQueryResponseWithTraceAndLogLinks(mockDatasource, request, response);

      const links = out?.data[0]?.fields[0]?.config?.links;
      const viewTraceLink = links?.find((link: any) => link.title === 'View trace');
      const traceQuery = viewTraceLink?.internal?.query as CHBuilderQuery;

      expect(traceQuery.builderOptions.meta?.otelEnabled).toBe(true);
      expect(traceQuery.builderOptions.meta?.hasTraceTimestampTable).toBe(true);
      expect(traceQuery.rawSql).toContain('otel_traces_trace_id_ts');
      expect(traceQuery.rawSql).toContain('__gf_trace_start');
      expect(traceQuery.rawSql).toContain('__gf_trace_end');
    });

    it('sets format on the trace ID link query so Grafana picks the trace panel', async () => {
      // Without `format: 3` the sqlds backend tags the response as TimeSeries and
      // Grafana shows "Data is missing a time field" on first click, because the
      // editor's setAllOptions hasn't run yet to set format.
      const mockDatasource = newOtelMockDatasource();
      jest.spyOn(mockDatasource, 'hasTraceTimestampTable').mockResolvedValue(false);

      const [request, response] = buildTestRequestResponse({ queryType: QueryType.Logs });
      const out = await transformQueryResponseWithTraceAndLogLinks(mockDatasource, request, response);

      const links = out?.data[0]?.fields[0]?.config?.links;
      const viewTraceLink = links?.find((link: any) => link.title === 'View trace');
      const viewLogsLink = links?.find((link: any) => link.title === 'View logs');
      const traceQuery = viewTraceLink?.internal?.query as CHBuilderQuery;
      const logsQuery = viewLogsLink?.internal?.query as CHBuilderQuery;

      expect(traceQuery.format).toBe(3); // Trace
      expect(logsQuery.format).toBe(2); // Logs
    });

    it('logs→trace link with OTel ships unoptimized rawSql when the companion table is missing (#1842)', async () => {
      // Regression guard for grafana/clickhouse-datasource#1842: when OTel is
      // configured but the companion `_trace_id_ts` table does not exist, the
      // optimistic pre-#1842 code shipped the optimized SQL and the query
      // failed on first click with "Unknown table expression identifier".
      const mockDatasource = newOtelMockDatasource();
      jest.spyOn(mockDatasource, 'hasTraceTimestampTable').mockResolvedValue(false);

      const builderOptions: Partial<QueryBuilderOptions> = {
        queryType: QueryType.Logs,
      };

      const [request, response] = buildTestRequestResponse(builderOptions);
      const out = await transformQueryResponseWithTraceAndLogLinks(mockDatasource, request, response);

      const links = out?.data[0]?.fields[0]?.config?.links;
      const viewTraceLink = links?.find((link: any) => link.title === 'View trace');
      const traceQuery = viewTraceLink?.internal?.query as CHBuilderQuery;

      expect(traceQuery.builderOptions.meta?.otelEnabled).toBe(true);
      expect(traceQuery.builderOptions.meta?.hasTraceTimestampTable).toBe(false);
      expect(traceQuery.rawSql).not.toBe('');
      expect(traceQuery.rawSql).not.toContain('trace_id_ts');
    });

    it('table→trace link with OTel ships unoptimized rawSql when the companion table is missing (#1842 reproduction)', async () => {
      const mockDatasource = newOtelMockDatasource();
      jest.spyOn(mockDatasource, 'hasTraceTimestampTable').mockResolvedValue(false);

      const builderOptions: Partial<QueryBuilderOptions> = {
        queryType: QueryType.Table,
      };

      const [request, response] = buildTestRequestResponse(builderOptions);
      const out = await transformQueryResponseWithTraceAndLogLinks(mockDatasource, request, response);

      const links = out?.data[0]?.fields[0]?.config?.links;
      const viewTraceLink = links?.find((link: any) => link.title === 'View trace');
      const traceQuery = viewTraceLink?.internal?.query as CHBuilderQuery;

      expect(traceQuery.builderOptions.meta?.hasTraceTimestampTable).toBe(false);
      expect(traceQuery.rawSql).not.toBe('');
      expect(traceQuery.rawSql).not.toContain('trace_id_ts');
    });

    it('logs→trace link without OTel generates rawSql without _trace_id_ts optimization', async () => {
      const mockDatasource = newMockDatasource();
      mockDatasource.settings.jsonData.traces = {
        defaultDatabase: 'otel',
        defaultTable: 'otel_traces',
        traceIdColumn: 'TraceId',
        startTimeColumn: 'Timestamp',
        durationColumn: 'Duration',
        durationUnit: TimeUnit.Nanoseconds,
      };
      jest.spyOn(mockDatasource, 'fetchColumns').mockResolvedValue([]);

      const builderOptions: Partial<QueryBuilderOptions> = {
        queryType: QueryType.Logs,
      };

      const [request, response] = buildTestRequestResponse(builderOptions);
      const out = await transformQueryResponseWithTraceAndLogLinks(mockDatasource, request, response);

      const links = out?.data[0]?.fields[0]?.config?.links;
      const viewTraceLink = links?.find((link: any) => link.title === 'View trace');
      const traceQuery = viewTraceLink?.internal?.query as CHBuilderQuery;

      expect(traceQuery.rawSql).not.toBe('');
      expect(traceQuery.rawSql).not.toContain('trace_id_ts');
      expect(traceQuery.builderOptions.meta?.hasTraceTimestampTable).toBeFalsy();
    });

    it('trace→trace link generates unoptimized rawSql when companion does not exist', async () => {
      const mockDatasource = newOtelMockDatasource();
      jest.spyOn(mockDatasource, 'fetchColumns').mockResolvedValue([]);
      jest.spyOn(mockDatasource, 'hasTraceTimestampTable').mockResolvedValue(false);
      const otelConfig = otel.getVersion('latest')!;
      const columns = Array.from(otelConfig.traceColumnMap, ([hint, name]) => ({ name, hint }));

      const builderOptions: Partial<QueryBuilderOptions> = {
        database: 'otel',
        table: 'otel_traces',
        queryType: QueryType.Traces,
        columns,
        meta: {
          otelEnabled: true,
          otelVersion: 'latest',
          traceDurationUnit: TimeUnit.Nanoseconds,
          hasTraceTimestampTable: true, // stale meta — should be overridden by datasource
        },
      };

      const [request, response] = buildTestRequestResponse(builderOptions);
      const out = await transformQueryResponseWithTraceAndLogLinks(mockDatasource, request, response);

      const links = out?.data[0]?.fields[0]?.config?.links;
      const viewTraceLink = links?.find((link: any) => link.title === 'View trace');
      const traceQuery = viewTraceLink?.internal?.query as CHBuilderQuery;

      expect(traceQuery.rawSql).not.toBe('');
      expect(traceQuery.rawSql).not.toContain('trace_id_ts');
      expect(traceQuery.builderOptions.meta?.hasTraceTimestampTable).toBe(false);
    });
  });

  describe('trace logs link time range', () => {
    // Concrete bounds baked from the request range (see buildTestRequestResponse)
    const expectedFrom = 'toDateTime(1735689600)';
    const expectedTo = 'toDateTime(1735693200)';

    const getViewLogsQuery = (out: DataQueryResponse): CHBuilderQuery =>
      out?.data[0]?.fields[0]?.config?.links?.find((link: any) => link.title === 'View logs')?.internal
        ?.query as CHBuilderQuery;

    it('trace→logs link seeds default filters including the time-range bound', async () => {
      const mockDatasource = newMockDatasource();
      configureOtelLogs(mockDatasource);

      const [request, response] = buildTestRequestResponse({
        queryType: QueryType.Traces,
        columns: [{ name: 'a' }],
      });
      const out = await transformQueryResponseWithTraceAndLogLinks(mockDatasource, request, response);

      const logsQuery = getViewLogsQuery(out);
      const filters: any[] = logsQuery.builderOptions.filters || [];

      const timeFilter = filters.find((f) => f.operator === FilterOperator.WithInGrafanaTimeRange);
      expect(timeFilter).toBeDefined();
      expect(timeFilter.hint).toBe(ColumnHint.FilterTime);
      const traceIdFilter = filters.find((f) => f.hint === ColumnHint.TraceId);
      expect(traceIdFilter).toBeDefined();
      expect(traceIdFilter.value).toBe('${__value.raw}');
    });

    it('logs→logs link preserves the origin time-range filter, drops other filters', async () => {
      const mockDatasource = newMockDatasource();
      configureOtelLogs(mockDatasource);
      configureOtelTraces(mockDatasource);
      jest.spyOn(mockDatasource, 'fetchColumns').mockResolvedValue([]);

      const [request, response] = buildTestRequestResponse({
        queryType: QueryType.Logs,
        database: 'otel',
        table: 'otel_logs',
        columns: [
          { name: 'Timestamp', hint: ColumnHint.Time },
          { name: 'TraceId', hint: ColumnHint.TraceId },
        ],
        filters: [
          {
            type: 'datetime',
            operator: FilterOperator.WithInGrafanaTimeRange,
            filterType: 'custom',
            key: 'CustomTime',
            condition: 'AND',
          },
          {
            type: 'string',
            operator: FilterOperator.Equals,
            filterType: 'custom',
            key: 'ServiceName',
            condition: 'AND',
            value: 'checkout',
          },
          {
            type: 'string',
            operator: FilterOperator.Equals,
            filterType: 'custom',
            key: 'TraceId',
            hint: ColumnHint.TraceId,
            condition: 'AND',
            value: 'old-trace-id',
          },
        ] as any[],
      });
      const out = await transformQueryResponseWithTraceAndLogLinks(mockDatasource, request, response);

      const logsQuery = getViewLogsQuery(out);
      const filters: any[] = logsQuery.builderOptions.filters || [];

      expect(filters).toHaveLength(2);
      // The origin's own time bound is kept (preserves custom keys/columns)
      expect(filters[0].operator).toBe(FilterOperator.WithInGrafanaTimeRange);
      expect(filters[0].key).toBe('CustomTime');
      // The stale TraceId filter is replaced with the clicked value, other filters dropped
      expect(filters[1].hint).toBe(ColumnHint.TraceId);
      expect(filters[1].value).toBe('${__value.raw}');
      expect(filters.some((f) => f.key === 'ServiceName')).toBe(false);
      expect(logsQuery.builderOptions.mode).toBe(BuilderMode.List);
    });

    it('trace→logs link query supports the logs volume supplementary query', async () => {
      const mockDatasource = newMockDatasource();
      configureOtelLogs(mockDatasource);

      const [request, response] = buildTestRequestResponse({
        queryType: QueryType.Traces,
        columns: [{ name: 'a' }],
      });
      const out = await transformQueryResponseWithTraceAndLogLinks(mockDatasource, request, response);

      const logsQuery = getViewLogsQuery(out);

      // getSupplementaryLogsVolumeQuery requires list mode, a database/table, and a
      // resolvable time column; a link query missing any of them silently loses the
      // logs volume histogram until the editor merges query defaults on a re-run
      expect(logsQuery.builderOptions.mode).toBe(BuilderMode.List);
      const volumeQuery = mockDatasource.getSupplementaryLogsVolumeQuery(request, logsQuery);
      expect(volumeQuery).toBeDefined();
      expect(volumeQuery?.rawSql).toContain('toStartOfInterval');
      expect(volumeQuery?.rawSql).toContain('GROUP BY');
    });

    it('logs→logs link falls back to the default time filter when the origin has none', async () => {
      const mockDatasource = newMockDatasource();
      configureOtelLogs(mockDatasource);
      configureOtelTraces(mockDatasource);
      jest.spyOn(mockDatasource, 'fetchColumns').mockResolvedValue([]);

      const [request, response] = buildTestRequestResponse({
        queryType: QueryType.Logs,
        database: 'otel',
        table: 'otel_logs',
        columns: [{ name: 'Timestamp', hint: ColumnHint.Time }],
        filters: [],
      });
      const out = await transformQueryResponseWithTraceAndLogLinks(mockDatasource, request, response);

      const logsQuery = getViewLogsQuery(out);
      const filters: any[] = logsQuery.builderOptions.filters || [];

      const timeFilter = filters.find((f) => f.operator === FilterOperator.WithInGrafanaTimeRange);
      expect(timeFilter).toBeDefined();
      expect(timeFilter.hint).toBe(ColumnHint.FilterTime);
      expect(filters.find((f) => f.hint === ColumnHint.TraceId)).toBeDefined();
    });

    it.each([CoreApp.Explore, CoreApp.Dashboard])(
      'binds concrete time bounds into rawSql with no macro tokens (%s)',
      async (app) => {
        const mockDatasource = newMockDatasource();
        configureOtelLogs(mockDatasource);

        const [request, response] = buildTestRequestResponse({
          queryType: QueryType.Traces,
          columns: [{ name: 'a' }],
        });
        request.app = app;
        const out = await transformQueryResponseWithTraceAndLogLinks(mockDatasource, request, response);

        const logsQuery = getViewLogsQuery(out);

        // Non-empty so the pane's first auto-run executes instead of failing with
        // ClickHouse "Empty query" (code 62) on Grafana versions that run before
        // the editor regenerates SQL from builderOptions
        expect(logsQuery.rawSql).not.toBe('');
        expect(logsQuery.rawSql).toContain(expectedFrom);
        expect(logsQuery.rawSql).toContain(expectedTo);
        // No macro tokens: Grafana hides data links whose serialized query contains
        // $-variables it cannot resolve, and these macros are backend-only
        expect(logsQuery.rawSql).not.toContain('$__fromTime');
        expect(logsQuery.rawSql).not.toContain('$__toTime');
        // The trace id token must be quoted in rawSql: escapeValue leaves $-values
        // unquoted, but Grafana substitutes a bare hex id at click time and Grafana
        // ≤12 executes this SQL verbatim on first run
        expect(logsQuery.rawSql).toContain("= '${__value.raw}'");
        expect(logsQuery.rawSql).not.toMatch(/= \$\{__value\.raw\}/);
      }
    );
  });

  it('does not inject "View trace" link when showTraceLinks is false', async () => {
    const mockDatasource = newMockDatasource();
    configureOtelLogs(mockDatasource);
    mockDatasource.settings.jsonData.traces = { showTraceLinks: false };

    const builderOptions: Partial<QueryBuilderOptions> = {
      queryType: QueryType.Traces,
      columns: [{ name: 'a' }],
    };

    const [request, response] = buildTestRequestResponse(builderOptions);
    const out = await transformQueryResponseWithTraceAndLogLinks(mockDatasource, request, response);

    const links = out?.data[0]?.fields[0]?.config?.links;
    expect(links).toBeDefined();
    expect(links?.find((link: any) => link.title === 'View trace')).toBeUndefined();
    expect(links?.find((link: any) => link.title === 'View logs')).toBeDefined();
  });

  it('does not inject "View logs" link when showLogLinks is false', async () => {
    const mockDatasource = newMockDatasource();
    mockDatasource.settings.jsonData.logs = { showLogLinks: false };

    const builderOptions: Partial<QueryBuilderOptions> = {
      queryType: QueryType.Traces,
      columns: [{ name: 'a' }],
    };

    const [request, response] = buildTestRequestResponse(builderOptions);
    const out = await transformQueryResponseWithTraceAndLogLinks(mockDatasource, request, response);

    const links = out?.data[0]?.fields[0]?.config?.links;
    expect(links).toBeDefined();
    expect(links?.find((link: any) => link.title === 'View trace')).toBeDefined();
    expect(links?.find((link: any) => link.title === 'View logs')).toBeUndefined();
  });

  it('does not inject "View trace" for a logs-only single-table datasource', async () => {
    const mockDatasource = newMockDatasource();
    mockDatasource.settings.jsonData.configMode = 'single-table';
    mockDatasource.settings.jsonData.signalType = 'logs';
    configureOtelLogs(mockDatasource);

    const builderOptions: Partial<QueryBuilderOptions> = {
      queryType: QueryType.Logs,
    };

    const [request, response] = buildTestRequestResponse(builderOptions);
    const out = await transformQueryResponseWithTraceAndLogLinks(mockDatasource, request, response);

    const links = out?.data[0]?.fields[0]?.config?.links;
    expect(links?.find((link: any) => link.title === 'View trace')).toBeUndefined();
    expect(links?.find((link: any) => link.title === 'View logs')).toBeDefined();
  });

  it('does not inject "View logs" for a traces-only single-table datasource', async () => {
    const mockDatasource = newMockDatasource();
    mockDatasource.settings.jsonData.configMode = 'single-table';
    mockDatasource.settings.jsonData.signalType = 'traces';
    configureOtelTraces(mockDatasource);

    const builderOptions: Partial<QueryBuilderOptions> = {
      queryType: QueryType.Traces,
      columns: [{ name: 'TraceId', hint: ColumnHint.TraceId }],
    };

    const [request, response] = buildTestRequestResponse(builderOptions);
    const out = await transformQueryResponseWithTraceAndLogLinks(mockDatasource, request, response);

    const links = out?.data[0]?.fields[0]?.config?.links;
    expect(links?.find((link: any) => link.title === 'View trace')).toBeDefined();
    expect(links?.find((link: any) => link.title === 'View logs')).toBeUndefined();
  });

  describe('trace ID cell values with apostrophes and backslashes', () => {
    // Grafana puts the cell value into every string of the link query when the link is clicked.
    const clickLink = (query: CHBuilderQuery, cellValue: string): CHBuilderQuery =>
      JSON.parse(JSON.stringify(query), (_key, value) =>
        typeof value === 'string' ? value.replaceAll('${__value.raw}', cellValue) : value
      );

    const getLinkQuery = async (
      title: 'View trace' | 'View logs',
      sourceQueryType: QueryType,
      hasTraceTimestampTable: boolean
    ): Promise<[Datasource, CHBuilderQuery]> => {
      const datasource = newMockDatasource();
      configureOtelLogs(datasource);
      configureOtelTraces(datasource);
      jest.spyOn(datasource, 'getColumnsCached').mockResolvedValue([]);
      jest.spyOn(datasource, 'hasTraceTimestampTable').mockResolvedValue(hasTraceTimestampTable);
      const [request, response] = buildTestRequestResponse({
        database: 'otel',
        table: sourceQueryType === QueryType.Logs ? 'otel_logs' : 'otel_traces',
        queryType: sourceQueryType,
        columns: [
          { name: 'TraceId', hint: ColumnHint.TraceId },
          { name: 'Timestamp', type: 'DateTime64(9)', hint: ColumnHint.Time },
        ],
      });
      const out = await transformQueryResponseWithTraceAndLogLinks(datasource, request, response);
      const link = out.data[0].fields[0].config.links.find((l: any) => l.title === title);
      return [datasource, link.internal.query];
    };

    const cases = [
      { title: 'View trace', source: QueryType.Traces, timestampTable: false },
      { title: 'View trace', source: QueryType.Traces, timestampTable: true },
      { title: 'View trace', source: QueryType.Logs, timestampTable: false },
      { title: 'View logs', source: QueryType.Traces, timestampTable: false },
      { title: 'View logs', source: QueryType.Logs, timestampTable: false },
    ] as const;

    it.each(cases)(
      '$title from a $source query finds a trace ID with an apostrophe (timestamp table: $timestampTable)',
      async ({ title, source, timestampTable }) => {
        const [datasource, linkQuery] = await getLinkQuery(title, source, timestampTable);
        const clicked = clickLink(linkQuery, "O'Brien");
        const fromEditor = { ...clicked, rawSql: generateSql(clicked.builderOptions) };

        for (const query of [clicked, fromEditor]) {
          const sql = datasource.applyTemplateVariables(query, {}).rawSql;
          expect(sql).toContain("'O\\'Brien'");
          expect(sql).not.toContain("'O'Brien'");
        }
      }
    );

    it.each(cases)(
      '$title from a $source query finds a trace ID with backslashes (timestamp table: $timestampTable)',
      async ({ title, source, timestampTable }) => {
        const [datasource, linkQuery] = await getLinkQuery(title, source, timestampTable);
        const clicked = clickLink(linkQuery, 'C:\\temp\\');

        expect(datasource.applyTemplateVariables(clicked, {}).rawSql).toContain("'C:\\\\temp\\\\'");
      }
    );

    it.each(cases)(
      '$title from a $source query runs the link SQL unchanged for a hex trace ID (timestamp table: $timestampTable)',
      async ({ title, source, timestampTable }) => {
        const [datasource, linkQuery] = await getLinkQuery(title, source, timestampTable);
        const clicked = clickLink(linkQuery, '4ea6a6e0d0525ed05ecc350d3cdd66b6');

        expect(datasource.applyTemplateVariables(clicked, {}).rawSql).toBe(clicked.rawSql);
      }
    );

    const volumeSql = (datasource: Datasource, query: CHBuilderQuery): string | undefined => {
      const [request] = buildTestRequestResponse({});
      return datasource.getSupplementaryLogsVolumeQuery(request, query)?.rawSql;
    };

    it.each([QueryType.Traces, QueryType.Logs])(
      'View logs from a %s query gives a logs volume query that finds a trace ID with an apostrophe',
      async (source) => {
        const [datasource, linkQuery] = await getLinkQuery('View logs', source, false);
        const sql = volumeSql(datasource, clickLink(linkQuery, "O'Brien"));

        expect(sql).toContain("'O\\'Brien'");
        expect(sql).not.toContain("O'Brien");
      }
    );

    it.each([QueryType.Traces, QueryType.Logs])(
      'View logs from a %s query gives the same logs volume SQL as before for a hex trace ID',
      async (source) => {
        const [datasource, linkQuery] = await getLinkQuery('View logs', source, false);
        const clicked = clickLink(linkQuery, '4ea6a6e0d0525ed05ecc350d3cdd66b6');
        const { traceId, ...metaWithoutTraceId } = clicked.builderOptions.meta ?? {};
        const withoutCarriedTraceId = {
          ...clicked,
          builderOptions: { ...clicked.builderOptions, meta: metaWithoutTraceId },
        };

        expect(traceId).toBe('4ea6a6e0d0525ed05ecc350d3cdd66b6');
        expect(volumeSql(datasource, clicked)).toContain("'4ea6a6e0d0525ed05ecc350d3cdd66b6'");
        expect(volumeSql(datasource, clicked)).toBe(volumeSql(datasource, withoutCarriedTraceId));
      }
    );

    const savedQuery = (options: Partial<QueryBuilderOptions>): CHBuilderQuery => ({
      refId: 'A',
      pluginVersion: '',
      editorType: EditorType.Builder,
      rawSql: 'SELECT 1 AS saved',
      builderOptions: { database: 'otel', table: 'otel_traces', queryType: QueryType.Traces, ...options },
    });

    it.each([
      ['a trace ID query with a plain trace ID', { meta: { isTraceIdMode: true, traceId: 'abcdefg' } }],
      ['a trace ID query with a variable trace ID', { meta: { isTraceIdMode: true, traceId: '$traceId' } }],
      [
        'a logs query with a quoted trace ID filter of its own',
        {
          queryType: QueryType.Logs,
          filters: [
            {
              type: 'string',
              operator: FilterOperator.Equals,
              filterType: 'custom',
              key: 'TraceId',
              hint: ColumnHint.TraceId,
              condition: 'AND',
              value: "'abc'",
            },
          ],
        },
      ],
    ] as Array<[string, Partial<QueryBuilderOptions>]>)('keeps the saved SQL of %s', (_name, options) => {
      const query = savedQuery(options);
      expect(withEscapedTraceId(query)).toBe(query);
    });
  });

  describe('"View trace" data source', () => {
    const datasources: Record<string, Partial<DataSourceInstanceSettings>> = {
      'tempo-uid': { uid: 'tempo-uid', type: 'tempo', name: 'Tempo' },
      'jaeger-uid': { uid: 'jaeger-uid', type: 'jaeger', name: 'Jaeger' },
      'clickhouse-uid': { uid: 'clickhouse-uid', type: 'grafana-clickhouse-datasource', name: 'Other ClickHouse' },
    };

    beforeEach(() => {
      setDataSourceSrv({
        getInstanceSettings: (uid: string) => datasources[uid],
      } as unknown as DataSourceSrv);
    });

    const logsDatasource = (traceLinkDatasourceUid: string) => {
      const datasource = newMockDatasource();
      configureOtelLogs(datasource);
      datasource.settings.jsonData.logs = { ...datasource.settings.jsonData.logs, traceLinkDatasourceUid };
      return datasource;
    };

    const logsAndTracesDatasource = (traceLinkDatasourceUid: string) => {
      const datasource = logsDatasource(traceLinkDatasourceUid);
      configureOtelTraces(datasource);
      jest.spyOn(datasource, 'fetchColumns').mockResolvedValue([]);
      return datasource;
    };

    const sqlRequestResponse = (
      rawSql: string,
      queryType?: QueryType
    ): [DataQueryRequest<CHQuery>, DataQueryResponse] => {
      const [request, response] = buildTestRequestResponse({});
      request.targets = [{ refId: 'A', editorType: EditorType.SQL, pluginVersion: '', rawSql, queryType }];
      return [request, response];
    };

    const viewTrace = (out: DataQueryResponse) =>
      (out.data[0] as DataFrame).fields[0].config.links?.find((link) => link.title === 'View trace');

    it('opens a logs query trace ID in Tempo without a ClickHouse traces table', async () => {
      const [request, response] = buildTestRequestResponse({ queryType: QueryType.Logs });
      const out = await transformQueryResponseWithTraceAndLogLinks(logsDatasource('tempo-uid'), request, response);

      expect(viewTrace(out)).toEqual({
        title: 'View trace',
        url: '',
        targetBlank: false,
        internal: {
          datasourceUid: 'tempo-uid',
          datasourceName: 'Tempo',
          query: {
            refId: 'Trace ID',
            datasource: { uid: 'tempo-uid', type: 'tempo' },
            queryType: 'traceql',
            query: '${__value.raw}',
          },
        },
      });
      const viewLogs = (out.data[0] as DataFrame).fields[0].config.links?.find((link) => link.title === 'View logs');
      expect(viewLogs?.internal?.datasourceUid).toBe('clickhouse_ds');
    });

    it('opens Tempo in a new tab from a dashboard SQL editor panel', async () => {
      const [request, response] = sqlRequestResponse('SELECT TraceId FROM otel.otel_logs');
      request.app = CoreApp.Dashboard;
      const out = await transformQueryResponseWithTraceAndLogLinks(
        logsAndTracesDatasource('tempo-uid'),
        request,
        response
      );

      expect(viewTrace(out)?.targetBlank).toBe(true);
      expect(viewTrace(out)?.internal?.datasourceUid).toBe('tempo-uid');
    });

    it.each<[string, () => [DataQueryRequest<CHQuery>, DataQueryResponse]]>([
      ['a traces builder search', () => buildTestRequestResponse({ queryType: QueryType.Traces })],
      [
        'a traces builder trace ID lookup',
        () => buildTestRequestResponse({ queryType: QueryType.Traces, meta: { isTraceIdMode: true, traceId: 'abc' } }),
      ],
      [
        'a table builder query on the traces table',
        () => buildTestRequestResponse({ queryType: QueryType.Table, database: 'otel', table: 'otel_traces' }),
      ],
      ['an SQL query with the traces query type', () => sqlRequestResponse('SELECT 1 AS traceID', QueryType.Traces)],
      ['an SQL query on the traces table', () => sqlRequestResponse('SELECT TraceId FROM otel.otel_traces')],
      [
        'an SQL query on the traces table in a database variable',
        () => sqlRequestResponse('SELECT TraceId FROM ${database}.otel_traces'),
      ],
    ])('keeps the ClickHouse link for %s', async (_label, build) => {
      const [request, response] = build();
      const out = await transformQueryResponseWithTraceAndLogLinks(
        logsAndTracesDatasource('tempo-uid'),
        request,
        response
      );

      expect(viewTrace(out)?.internal?.datasourceUid).toBe('clickhouse_ds');
    });

    it.each([
      ['is not found', 'deleted-uid'],
      ['is a ClickHouse data source', 'clickhouse-uid'],
      ['is not a Tempo data source', 'jaeger-uid'],
    ])('falls back to the ClickHouse link when the data source %s', async (_label, uid) => {
      const [request, response] = buildTestRequestResponse({ queryType: QueryType.Logs });
      const out = await transformQueryResponseWithTraceAndLogLinks(logsAndTracesDatasource(uid), request, response);

      expect(viewTrace(out)?.internal?.datasourceUid).toBe('clickhouse_ds');
    });

    it('adds no "View trace" link when the data source is not found and no traces table is configured', async () => {
      const [request, response] = buildTestRequestResponse({ queryType: QueryType.Logs });
      const out = await transformQueryResponseWithTraceAndLogLinks(logsDatasource('deleted-uid'), request, response);

      expect(viewTrace(out)).toBeUndefined();
    });

    it('adds no "View trace" link when showTraceLinks is false', async () => {
      const datasource = logsDatasource('tempo-uid');
      datasource.settings.jsonData.traces = { showTraceLinks: false };
      const [request, response] = buildTestRequestResponse({ queryType: QueryType.Logs });
      const out = await transformQueryResponseWithTraceAndLogLinks(datasource, request, response);

      expect(viewTrace(out)).toBeUndefined();
    });
  });
});

describe('bindTimeRangeMacros', () => {
  const range = {
    from: dateTime(1735689600123),
    to: dateTime(1735693200456),
    raw: { from: 'now-1h', to: 'now' },
  };

  it('binds the seconds macros to toDateTime, flooring from and ceiling to', () => {
    expect(bindTimeRangeMacros('t >= $__fromTime AND t <= $__toTime', range)).toBe(
      't >= toDateTime(1735689600) AND t <= toDateTime(1735693201)'
    );
  });

  it('binds the millisecond macros to fromUnixTimestamp64Milli without mangling them', () => {
    expect(bindTimeRangeMacros('t >= $__fromTime_ms AND t < $__toTime_ms + INTERVAL 1 MILLISECOND', range)).toBe(
      't >= fromUnixTimestamp64Milli(1735689600123) AND t < fromUnixTimestamp64Milli(1735693200456) + INTERVAL 1 MILLISECOND'
    );
  });

  it('binds both macro families in one query', () => {
    const sql = bindTimeRangeMacros('a >= $__fromTime AND a <= $__toTime AND b >= $__fromTime_ms', range);
    expect(sql).toBe(
      'a >= toDateTime(1735689600) AND a <= toDateTime(1735693201) AND b >= fromUnixTimestamp64Milli(1735689600123)'
    );
    expect(sql).not.toContain('$__');
    expect(sql).not.toContain(')_ms');
  });

  it('leaves the sql untouched without a range', () => {
    expect(bindTimeRangeMacros('t >= $__fromTime_ms', undefined)).toBe('t >= $__fromTime_ms');
  });
});

describe('transformTraceTagFields', () => {
  const makeRawSqlRequest = (): DataQueryRequest<CHQuery> => ({
    requestId: '',
    interval: '',
    intervalMs: 0,
    range: {} as any,
    scopedVars: {} as any,
    targets: [
      {
        refId: 'A',
        editorType: EditorType.SQL,
        pluginVersion: '',
        rawSql: '',
      } as CHQuery,
    ],
    timezone: '',
    app: CoreApp.Explore,
    startTime: 0,
  });

  const makeBuilderTraceRequest = (): DataQueryRequest<CHQuery> => ({
    requestId: '',
    interval: '',
    intervalMs: 0,
    range: {} as any,
    scopedVars: {} as any,
    targets: [
      {
        refId: 'A',
        editorType: EditorType.Builder,
        builderOptions: { database: '', table: '', queryType: QueryType.Traces, meta: { tagsAreJSON: true } },
        pluginVersion: '',
        rawSql: '',
      } as CHBuilderQuery,
    ],
    timezone: '',
    app: CoreApp.Explore,
    startTime: 0,
  });

  const makeResponse = (tagsValue: unknown, serviceTagsValue: unknown): DataQueryResponse => ({
    data: [
      {
        refId: 'A',
        fields: [
          { name: 'tags', values: [tagsValue], type: FieldType.other, config: {} } as Field,
          { name: 'serviceTags', values: [serviceTagsValue], type: FieldType.other, config: {} } as Field,
          { name: 'traceID', values: ['abc'], type: FieldType.string, config: {} } as Field,
        ],
        length: 1,
      } as DataFrame,
    ],
  });

  it('converts a plain JSON object to [{key,value}] array (raw SQL)', () => {
    const res = makeResponse({ 'http.method': 'GET', 'db.system': 'redis' }, { 'service.name': 'api' });
    transformTraceTagFields(makeRawSqlRequest(), res);
    expect(res.data[0].fields[0].values).toEqual([
      [
        { key: 'http.method', value: 'GET' },
        { key: 'db.system', value: 'redis' },
      ],
    ]);
    expect(res.data[0].fields[1].values).toEqual([[{ key: 'service.name', value: 'api' }]]);
  });

  it('leaves an already-correct [{key,value}] array untouched (raw SQL)', () => {
    const existing = [{ key: 'http.method', value: 'GET' }];
    const res = makeResponse(existing, []);
    transformTraceTagFields(makeRawSqlRequest(), res);
    expect(res.data[0].fields[0].values).toEqual([existing]);
  });

  it('leaves null values untouched (raw SQL)', () => {
    const res = makeResponse(null, null);
    transformTraceTagFields(makeRawSqlRequest(), res);
    expect(res.data[0].fields[0].values).toEqual([null]);
  });

  it('does not touch unrelated fields (raw SQL)', () => {
    const res = makeResponse({}, {});
    transformTraceTagFields(makeRawSqlRequest(), res);
    const traceField = res.data[0].fields.find((f: Field) => f.name === 'traceID');
    expect(traceField?.values).toEqual(['abc']);
  });

  it('stringifies non-string values (raw SQL)', () => {
    const res = makeResponse({ count: 42 }, {});
    transformTraceTagFields(makeRawSqlRequest(), res);
    expect(res.data[0].fields[0].values).toEqual([[{ key: 'count', value: '42' }]]);
  });

  it('flattens nested objects returned by ClickHouse JSON type (raw SQL)', () => {
    // ClickHouse JSON type interprets "http.method" as a nested path and returns
    // {"http":{"method":"GET","status_code":"200"}} instead of {"http.method":"GET"}.
    const nested = {
      http: { method: 'GET', status_code: '200' },
      service: { name: 'api' },
    };
    const res = makeResponse(nested, { deployment: { environment: 'prod' } });
    transformTraceTagFields(makeRawSqlRequest(), res);
    expect(res.data[0].fields[0].values).toEqual([
      [
        { key: 'http.method', value: 'GET' },
        { key: 'http.status_code', value: '200' },
        { key: 'service.name', value: 'api' },
      ],
    ]);
    expect(res.data[0].fields[1].values).toEqual([[{ key: 'deployment.environment', value: 'prod' }]]);
  });

  it('transforms plain objects from Map columns the same as JSON columns (auto-detects from values)', () => {
    const res = makeResponse({ 'http.method': 'GET' }, {});
    transformTraceTagFields(makeRawSqlRequest(), res);
    expect(res.data[0].fields[0].values).toEqual([[{ key: 'http.method', value: 'GET' }]]);
  });

  it('transforms builder query frames when tags are raw JSON objects (JSON-type columns)', () => {
    // JSON-type tag columns now return the raw column; the transform handles the conversion
    // for both builder and raw SQL queries. Already-correct [{key,value}] arrays (from
    // Map-type columns) are left untouched by the Array.isArray check inside the transform.
    const nested = { http: { method: 'GET' } };
    const res = makeResponse(nested, {});
    transformTraceTagFields(makeBuilderTraceRequest(), res);
    expect(res.data[0].fields[0].values).toEqual([[{ key: 'http.method', value: 'GET' }]]);
  });

  it('leaves already-correct [{key,value}] arrays untouched for builder queries (Map-type columns)', () => {
    const existing = [{ key: 'http.method', value: 'GET' }];
    const res = makeResponse(existing, []);
    transformTraceTagFields(makeBuilderTraceRequest(), res);
    expect(res.data[0].fields[0].values).toEqual([existing]);
  });
});

describe('dataFrameHasLogLabelWithName', () => {
  it('should return false for undefined dataframe', () => {
    expect(dataFrameHasLogLabelWithName(undefined, 'testLabel')).toBe(false);
  });

  it('should return false for dataframe with no fields', () => {
    const frame: DataFrame = { fields: [] } as any as DataFrame;
    expect(dataFrameHasLogLabelWithName(frame, 'testLabel')).toBe(false);
  });

  it('should return false when log labels field is not present', () => {
    const frame: DataFrame = {
      fields: [{ name: 'otherField', values: [{}] }],
    } as any as DataFrame;
    expect(dataFrameHasLogLabelWithName(frame, 'testLabel')).toBe(false);
  });

  it('should return false when log labels field has no values', () => {
    const frame: DataFrame = {
      fields: [{ name: labelsFieldName, values: [] }],
    } as any as DataFrame;
    expect(dataFrameHasLogLabelWithName(frame, 'testLabel')).toBe(false);
  });

  it('should return false when log labels field value is null', () => {
    const frame: DataFrame = {
      fields: [{ name: labelsFieldName, values: [null] }],
    } as any as DataFrame;
    expect(dataFrameHasLogLabelWithName(frame, 'testLabel')).toBe(false);
  });

  it('should return true when log label with given name exists', () => {
    const frame: DataFrame = {
      fields: [
        {
          name: labelsFieldName,
          values: [{ testLabel: 'value', otherLabel: 'otherValue' }],
        },
      ],
    } as any as DataFrame;
    expect(dataFrameHasLogLabelWithName(frame, 'testLabel')).toBe(true);
  });

  it('should return false when log label with given name does not exist', () => {
    const frame: DataFrame = {
      fields: [
        {
          name: labelsFieldName,
          values: [{ otherLabel: 'value' }],
        },
      ],
    } as any as DataFrame;
    expect(dataFrameHasLogLabelWithName(frame, 'testLabel')).toBe(false);
  });
});

describe('foldDiscoveredLogFieldsIntoLabels', () => {
  const buildLogsRequestResponse = (
    columns: Array<{ name: string; hint?: ColumnHint; type?: string; alias?: string }>,
    frameFields: Field[]
  ): [DataQueryRequest<CHQuery>, DataQueryResponse] => {
    const inputQuery: CHBuilderQuery = {
      refId: 'A',
      editorType: EditorType.Builder,
      builderOptions: { database: 'otel', table: 'otel_logs', queryType: QueryType.Logs, columns },
      pluginVersion: '',
      rawSql: '',
    };
    const request = { targets: [inputQuery] } as any as DataQueryRequest<CHQuery>;
    const data: DataFrame[] = [{ fields: frameFields, length: frameFields[0]?.values.length ?? 0, refId: 'A' }];
    return [request, { data }];
  };

  // Folding is driven by the datasource's configured Columns setting
  // (additionalColumns): only those columns fold. Context columns and columns
  // picked by hand in the query builder are intentionally left standalone.
  const withFeature = (additional: string[] = [], contextColumns: string[] = []) => {
    const ds = newMockDatasource();
    ds.settings.jsonData.logs = {
      defaultDatabase: 'otel',
      defaultTable: 'otel_logs',
      otelEnabled: true,
      otelVersion: 'latest',
      additionalColumns: additional,
      contextColumns,
    };
    return ds;
  };

  const field = (name: string, values: any[], type = FieldType.string): Field => ({ name, type, config: {}, values });

  it('folds configured scalar columns into an existing labels field and removes them as columns', () => {
    const ds = withFeature(['ServiceName', 'SpanId']);
    const [req, res] = buildLogsRequestResponse(
      [
        { name: 'Timestamp', hint: ColumnHint.Time },
        { name: 'Body', hint: ColumnHint.LogMessage },
        { name: 'ServiceName', type: 'LowCardinality(String)' },
        { name: 'SpanId', type: 'String' },
      ],
      [
        field('Timestamp', [1]),
        field('Body', ['hello']),
        field('ServiceName', ['cart']),
        field('SpanId', ['abc']),
        field(labelsFieldName, [{ 'ResourceAttributes.k8s.pod.name': 'pod-1' }], FieldType.other),
      ]
    );

    foldDiscoveredLogFieldsIntoLabels(ds, req, res);
    const frame = res.data[0] as DataFrame;
    const names = frame.fields.map((f) => f.name);

    // configured columns removed as standalone fields, role columns + labels kept
    expect(names).toEqual(['Timestamp', 'Body', labelsFieldName]);
    // configured values folded into labels under their plain names, next to the attribute keys
    const labels = frame.fields.find((f) => f.name === labelsFieldName)!.values[0];
    expect(labels).toEqual({ 'ResourceAttributes.k8s.pod.name': 'pod-1', ServiceName: 'cart', SpanId: 'abc' });
  });

  it('parses and rewrites a JSON-string labels value (backend-serialized shape)', () => {
    const ds = withFeature(['ServiceName']);
    const [req, res] = buildLogsRequestResponse(
      [
        { name: 'Body', hint: ColumnHint.LogMessage },
        { name: 'ServiceName', type: 'String' },
      ],
      [
        field('Body', ['hi']),
        field('ServiceName', ['cart']),
        field(labelsFieldName, ['{"LogAttributes.http.method":"GET"}'], FieldType.other),
      ]
    );

    foldDiscoveredLogFieldsIntoLabels(ds, req, res);
    const labels = (res.data[0] as DataFrame).fields.find((f) => f.name === labelsFieldName)!.values[0];
    // written back as a JSON string, in the same shape it arrived in
    expect(JSON.parse(labels)).toEqual({ 'LogAttributes.http.method': 'GET', ServiceName: 'cart' });
  });

  it('creates a labels field when the frame has none (non-OTel table) and stringifies non-string values', () => {
    const ds = withFeature(['method', 'status']);
    const [req, res] = buildLogsRequestResponse(
      [
        { name: 'event_time', hint: ColumnHint.Time },
        { name: 'method', type: 'String' },
        { name: 'status', type: 'UInt16' },
      ],
      // status arrives as a real number, so this exercises the String(v) coercion path.
      [field('event_time', [1]), field('method', ['GET']), field('status', [200], FieldType.number)]
    );

    foldDiscoveredLogFieldsIntoLabels(ds, req, res);
    const frame = res.data[0] as DataFrame;
    expect(frame.fields.map((f) => f.name)).toEqual(['event_time', labelsFieldName]);
    expect(frame.fields.find((f) => f.name === labelsFieldName)!.values[0]).toEqual({ method: 'GET', status: '200' });
  });

  it('does not fold a hint-less column that is not in the Columns setting', () => {
    // ServiceName is selected in the builder but not configured, so it stays a standalone field
    // (a Table panel on a logs builder query keeps its columns).
    const ds = withFeature([]);
    const [req, res] = buildLogsRequestResponse(
      [
        { name: 'Body', hint: ColumnHint.LogMessage },
        { name: 'ServiceName', type: 'String' },
      ],
      [field('Body', ['hi']), field('ServiceName', ['cart'])]
    );

    foldDiscoveredLogFieldsIntoLabels(ds, req, res);
    expect((res.data[0] as DataFrame).fields.map((f) => f.name)).toEqual(['Body', 'ServiceName']);
  });

  it('is a no-op when no columns are configured (roles only)', () => {
    const ds = withFeature([]);
    const [req, res] = buildLogsRequestResponse(
      [{ name: 'Body', hint: ColumnHint.LogMessage }],
      [field('Body', ['hi'])]
    );

    foldDiscoveredLogFieldsIntoLabels(ds, req, res);
    expect((res.data[0] as DataFrame).fields.map((f) => f.name)).toEqual(['Body']);
  });

  it('does not fold a configured column that is also a context column (Show-context needs it)', () => {
    // service is configured AND a context column: it must stay a standalone field so
    // getLogContextColumnsFromLogRow can still match it by name.
    const ds = withFeature(['service'], ['service']);
    const [req, res] = buildLogsRequestResponse(
      [
        { name: 'Body', hint: ColumnHint.LogMessage },
        { name: 'service', type: 'String' },
      ],
      [field('Body', ['hi']), field('service', ['cart'])]
    );

    foldDiscoveredLogFieldsIntoLabels(ds, req, res);
    expect((res.data[0] as DataFrame).fields.map((f) => f.name)).toEqual(['Body', 'service']);
  });

  it('skips a configured date/time column (would serialize to a raw epoch)', () => {
    const ds = withFeature(['created']);
    const [req, res] = buildLogsRequestResponse(
      [
        { name: 'Body', hint: ColumnHint.LogMessage },
        { name: 'created', type: 'DateTime64(3)' },
      ],
      [field('Body', ['hi']), field('created', [1710495000000], FieldType.time)]
    );

    foldDiscoveredLogFieldsIntoLabels(ds, req, res);
    // created stays a standalone field; Grafana renders it with its own time processor.
    expect((res.data[0] as DataFrame).fields.map((f) => f.name)).toEqual(['Body', 'created']);
  });

  it('does not clobber a real table column named labels', () => {
    // A non-attribute-map `labels` column (plain string values) must be left intact.
    const ds = withFeature(['ServiceName']);
    const [req, res] = buildLogsRequestResponse(
      [
        { name: 'Body', hint: ColumnHint.LogMessage },
        { name: 'ServiceName', type: 'String' },
      ],
      [field('Body', ['hi']), field('ServiceName', ['cart']), field(labelsFieldName, ['prod'])]
    );

    foldDiscoveredLogFieldsIntoLabels(ds, req, res);
    const frame = res.data[0] as DataFrame;
    // fold skipped: ServiceName stays standalone and the real labels value is preserved.
    expect(frame.fields.map((f) => f.name)).toEqual(['Body', 'ServiceName', labelsFieldName]);
    expect(frame.fields.find((f) => f.name === labelsFieldName)!.values[0]).toBe('prod');
  });

  it('does not clobber a selected labels column even when its value parses as a JSON object', () => {
    // A real `labels` column selected in the query, whose value happens to be a JSON-object string,
    // must be left intact. The structural check (labels is a selected column, never the synthesized
    // backend attribute map) catches this even though the value parses as an object.
    const ds = withFeature(['service', 'labels']);
    const [req, res] = buildLogsRequestResponse(
      [
        { name: 'Body', hint: ColumnHint.LogMessage },
        { name: 'service', type: 'String' },
        { name: 'labels', type: 'String' },
      ],
      [field('Body', ['hi']), field('service', ['cart']), field(labelsFieldName, ['{"real":"value"}'])]
    );

    foldDiscoveredLogFieldsIntoLabels(ds, req, res);
    const frame = res.data[0] as DataFrame;
    expect(frame.fields.map((f) => f.name)).toEqual(['Body', 'service', labelsFieldName]);
    expect(frame.fields.find((f) => f.name === labelsFieldName)!.values[0]).toBe('{"real":"value"}');
  });

  it('skips a configured column by its frame type when the schema type is unresolved', () => {
    // No `type` on the builder columns (the classic builder's new-query path before the schema loads).
    // The frame field type is the reliable signal, so a time field folds to nothing (would be a raw
    // epoch) and an object/Map field folds to nothing (would be [object Object]); only the scalar folds.
    const ds = withFeature(['created', 'attrs', 'service']);
    const [req, res] = buildLogsRequestResponse(
      [{ name: 'Body', hint: ColumnHint.LogMessage }, { name: 'created' }, { name: 'attrs' }, { name: 'service' }],
      [
        field('Body', ['hi']),
        field('created', [1710495000000], FieldType.time),
        field('attrs', [{ k: 'v' }], FieldType.other),
        field('service', ['cart']),
      ]
    );

    foldDiscoveredLogFieldsIntoLabels(ds, req, res);
    const frame = res.data[0] as DataFrame;
    // created (time) and attrs (object) stay standalone; only service folds.
    expect(frame.fields.map((f) => f.name)).toEqual(['Body', 'created', 'attrs', labelsFieldName]);
    expect(frame.fields.find((f) => f.name === labelsFieldName)!.values[0]).toEqual({ service: 'cart' });
  });

  it('folds every row across a multi-row frame', () => {
    const ds = withFeature(['service']);
    const [req, res] = buildLogsRequestResponse(
      [
        { name: 'Body', hint: ColumnHint.LogMessage },
        { name: 'service', type: 'String' },
      ],
      [field('Body', ['a', 'b', 'c']), field('service', ['api', 'worker', 'db'])]
    );

    foldDiscoveredLogFieldsIntoLabels(ds, req, res);
    // the per-row loop folds every row, not just the first
    const labels = (res.data[0] as DataFrame).fields.find((f) => f.name === labelsFieldName)!;
    expect(labels.values).toEqual([{ service: 'api' }, { service: 'worker' }, { service: 'db' }]);
  });

  it('skips frames that share the query columns but carry none of them (logs-volume)', () => {
    const ds = withFeature(['ServiceName']);
    const [req, res] = buildLogsRequestResponse(
      [
        { name: 'Body', hint: ColumnHint.LogMessage },
        { name: 'ServiceName', type: 'String' },
      ],
      [field('Time', [1], FieldType.time), field('count', [5], FieldType.number)]
    );

    foldDiscoveredLogFieldsIntoLabels(ds, req, res);
    // no configured field present to fold, so no labels field is added to the volume frame
    expect((res.data[0] as DataFrame).fields.map((f) => f.name)).toEqual(['Time', 'count']);
  });

  it('folds a column aliased to its own name but not one aliased to a different name', () => {
    // alias === name is how the query builder tags a plain column pick, so it folds like an unaliased
    // column. A column aliased to a *different* name is skipped: a filter-for click keys on the alias,
    // which the logs-volume query cannot resolve, so it stays a standalone field.
    const ds = withFeature(['ServiceName', 'Namespace']);
    const [req, res] = buildLogsRequestResponse(
      [
        { name: 'Body', hint: ColumnHint.LogMessage },
        { name: 'ServiceName', type: 'String', alias: 'ServiceName' },
        { name: 'Namespace', type: 'String', alias: 'svc' },
      ],
      [
        field('Body', ['hi']),
        field('ServiceName', ['cart']),
        field('svc', ['ns-1']),
        field(labelsFieldName, [{ 'LogAttributes.x': 'y' }], FieldType.other),
      ]
    );

    foldDiscoveredLogFieldsIntoLabels(ds, req, res);
    const frame = res.data[0] as DataFrame;
    // ServiceName (alias === name) is folded and removed; the alias-mismatched column (field 'svc')
    // stays standalone. Body (a role) and labels are kept.
    expect(frame.fields.map((f) => f.name)).toEqual(['Body', 'svc', labelsFieldName]);
    expect(frame.fields.find((f) => f.name === labelsFieldName)!.values[0]).toEqual({
      'LogAttributes.x': 'y',
      ServiceName: 'cart',
    });
  });

  it('leaves an aliased column as a standalone field so its filter keys on the real column', () => {
    const ds = withFeature(['ServiceName', 'SpanId']);
    const [req, res] = buildLogsRequestResponse(
      [
        { name: 'Body', hint: ColumnHint.LogMessage },
        { name: 'ServiceName', type: 'String', alias: 'svc' },
        { name: 'SpanId', type: 'String' },
      ],
      [
        field('Body', ['hi']),
        field('svc', ['cart']),
        field('SpanId', ['abc']),
        field(labelsFieldName, [{ 'LogAttributes.x': 'y' }], FieldType.other),
      ]
    );

    foldDiscoveredLogFieldsIntoLabels(ds, req, res);
    const frame = res.data[0] as DataFrame;
    // aliased svc stays a standalone field (not folded); only SpanId, which has no alias, is folded in
    expect(frame.fields.map((f) => f.name)).toEqual(['Body', 'svc', labelsFieldName]);
    expect(frame.fields.find((f) => f.name === labelsFieldName)!.values[0]).toEqual({
      'LogAttributes.x': 'y',
      SpanId: 'abc',
    });
  });
});

describe('foldSqlLogFieldsIntoLabels', () => {
  const buildSqlLogsRequestResponse = (
    frameFields: Field[],
    editorType = EditorType.SQL,
    preferredVisualisationType: PreferredVisualisationType = 'logs'
  ): [DataQueryRequest<CHQuery>, DataQueryResponse] => {
    const query = { refId: 'A', editorType, rawSql: 'SELECT 1', pluginVersion: '' } as CHQuery;
    const request = { targets: [query] } as any as DataQueryRequest<CHQuery>;
    const data: DataFrame[] = [
      {
        refId: 'A',
        fields: frameFields,
        length: frameFields[0]?.values.length ?? 0,
        meta: { preferredVisualisationType },
      },
    ];
    return [request, { data }];
  };

  const field = (name: string, values: any[], type = FieldType.string, config: Field['config'] = {}): Field => ({
    name,
    type,
    config,
    values,
  });
  const fieldNames = (res: DataQueryResponse) => (res.data[0] as DataFrame).fields.map((f) => f.name);
  const labelValues = (res: DataQueryResponse) =>
    (res.data[0] as DataFrame).fields.find((f) => f.name === labelsFieldName)!.values;

  // Keys the backend merges into `labels` from the ResourceAttributes and LogAttributes Map columns.
  const attributes = { 'ResourceAttributes.k8s.pod.name': 'pod-1', 'LogAttributes.event.name': 'proxy.access' };

  it('folds plain columns into labels next to the OTel attributes and keeps the role fields', () => {
    // SELECT Timestamp AS timestamp, Body AS body, SeverityText AS level, ServiceName,
    //   ResourceAttributes['k8s.pod.name'] AS pod, LogAttributes, ResourceAttributes
    const ds = newMockDatasource();
    const [req, res] = buildSqlLogsRequestResponse([
      field('timestamp', [1], FieldType.time),
      field('body', ['GET /cart']),
      field('level', ['info']),
      field('ServiceName', ['cart']),
      field('pod', ['pod-1']),
      field(labelsFieldName, [{ ...attributes }], FieldType.other),
    ]);

    foldSqlLogFieldsIntoLabels(ds, req, res);

    expect(fieldNames(res)).toEqual(['timestamp', 'body', 'level', labelsFieldName]);
    const labels = labelValues(res)[0];
    expect(labels).toEqual({ ...attributes, ServiceName: 'cart', pod: 'pod-1' });
    // The folded keys are the ungrouped labels next to which Grafana renders the plain fields (level).
    const frame = res.data[0] as DataFrame;
    expect(Object.keys(labels).filter((key) => ds.getLabelDisplayTypeFromFrame(key, frame, 0) === null)).toEqual([
      'ServiceName',
      'pod',
    ]);
  });

  it('keeps role, trace ID, linked, time, object and context fields standalone', () => {
    const ds = newMockDatasource();
    ds.settings.jsonData.logs = { contextColumns: ['host'] };
    const [req, res] = buildSqlLogsRequestResponse([
      field('timestamp', [1], FieldType.time),
      field('body', ['hi']),
      field('level', ['warn']),
      field('detected_level', ['warn']),
      field('id', ['row-1']),
      field('tsNs', ['1000000']),
      field('TraceId', ['abc']),
      field('trace_id', ['abc']),
      field('span', ['def'], FieldType.string, { links: [{ title: 'Open span', url: 'https://example.com' }] }),
      field('ObservedTimestamp', [2], FieldType.time),
      field('Events', [[{ name: 'retry' }]], FieldType.other),
      field('host', ['node-1']),
      field('ServiceName', ['cart']),
      field(labelsFieldName, [{ ...attributes }], FieldType.other),
    ]);

    foldSqlLogFieldsIntoLabels(ds, req, res);

    expect(fieldNames(res)).toEqual([
      'timestamp',
      'body',
      'level',
      'detected_level',
      'id',
      'tsNs',
      'TraceId',
      'trace_id',
      'span',
      'ObservedTimestamp',
      'Events',
      'host',
      labelsFieldName,
    ]);
    expect(labelValues(res)[0]).toEqual({ ...attributes, ServiceName: 'cart' });
  });

  it('keeps the first string field, which Grafana shows as the log line, when the query has no body alias', () => {
    const ds = newMockDatasource();
    const [req, res] = buildSqlLogsRequestResponse([
      field('Timestamp', [1], FieldType.time),
      field('Body', ['hi']),
      field('ServiceName', ['cart']),
      field(labelsFieldName, [{ ...attributes }], FieldType.other),
    ]);

    foldSqlLogFieldsIntoLabels(ds, req, res);

    expect(fieldNames(res)).toEqual(['Timestamp', 'Body', labelsFieldName]);
    expect(labelValues(res)[0]).toEqual({ ...attributes, ServiceName: 'cart' });
  });

  it('keeps the log line when a column is selected twice', () => {
    // SELECT Body, Timestamp, * returns Body twice; only the second copy folds.
    const ds = newMockDatasource();
    const [req, res] = buildSqlLogsRequestResponse([
      field('Body', ['hi']),
      field('Timestamp', [1], FieldType.time),
      field('Body', ['hi']),
      field(labelsFieldName, [{ ...attributes }], FieldType.other),
    ]);

    foldSqlLogFieldsIntoLabels(ds, req, res);

    expect(fieldNames(res)).toEqual(['Body', 'Timestamp', labelsFieldName]);
    expect(labelValues(res)[0]).toEqual({ ...attributes, Body: 'hi' });
  });

  it('folds every row, stores numbers and booleans as strings, and skips empty values', () => {
    const ds = newMockDatasource();
    const [req, res] = buildSqlLogsRequestResponse([
      field('timestamp', [1, 2, 3], FieldType.time),
      field('body', ['a', 'b', 'c']),
      field('SeverityNumber', [9, 13, null], FieldType.number),
      field('sampled', [true, false, true], FieldType.boolean),
      field('pod', ['pod-1', '', null]),
      field(labelsFieldName, [{ ...attributes }, { ...attributes }, {}], FieldType.other),
    ]);

    foldSqlLogFieldsIntoLabels(ds, req, res);

    expect(fieldNames(res)).toEqual(['timestamp', 'body', labelsFieldName]);
    expect(labelValues(res)).toEqual([
      { ...attributes, SeverityNumber: '9', sampled: 'true', pod: 'pod-1' },
      { ...attributes, SeverityNumber: '13', sampled: 'false' },
      { sampled: 'true' },
    ]);
  });

  it('parses and rewrites a JSON-string labels value', () => {
    const ds = newMockDatasource();
    const [req, res] = buildSqlLogsRequestResponse([
      field('timestamp', [1], FieldType.time),
      field('body', ['hi']),
      field('ServiceName', ['cart']),
      field(labelsFieldName, [JSON.stringify(attributes)], FieldType.other),
    ]);

    foldSqlLogFieldsIntoLabels(ds, req, res);

    expect(JSON.parse(labelValues(res)[0])).toEqual({ ...attributes, ServiceName: 'cart' });
  });

  it.each([
    ['a Map aliased AS labels', [{ region: 'eu' }]],
    ['empty attribute maps', [{}]],
  ])('leaves the frame as is when its labels hold no OTel attribute: %s', (_, labels) => {
    const ds = newMockDatasource();
    const [req, res] = buildSqlLogsRequestResponse([
      field('timestamp', [1], FieldType.time),
      field('body', ['hi']),
      field('ServiceName', ['cart']),
      field(labelsFieldName, labels, FieldType.other),
    ]);

    foldSqlLogFieldsIntoLabels(ds, req, res);

    expect(fieldNames(res)).toEqual(['timestamp', 'body', 'ServiceName', labelsFieldName]);
    expect(labelValues(res)).toEqual(labels);
  });

  it('leaves a frame without a labels field as is', () => {
    const ds = newMockDatasource();
    const [req, res] = buildSqlLogsRequestResponse([
      field('timestamp', [1], FieldType.time),
      field('body', ['hi']),
      field('ServiceName', ['cart']),
    ]);

    foldSqlLogFieldsIntoLabels(ds, req, res);

    expect(fieldNames(res)).toEqual(['timestamp', 'body', 'ServiceName']);
  });

  it.each([
    ['a query builder frame', EditorType.Builder, 'logs'],
    ['a SQL table frame', EditorType.SQL, 'table'],
  ] as Array<[string, EditorType, PreferredVisualisationType]>)(
    'leaves %s as is',
    (_, editorType, preferredVisualisationType) => {
      const ds = newMockDatasource();
      const [req, res] = buildSqlLogsRequestResponse(
        [
          field('timestamp', [1], FieldType.time),
          field('body', ['hi']),
          field('ServiceName', ['cart']),
          field(labelsFieldName, [{ ...attributes }], FieldType.other),
        ],
        editorType,
        preferredVisualisationType
      );

      foldSqlLogFieldsIntoLabels(ds, req, res);

      expect(fieldNames(res)).toEqual(['timestamp', 'body', 'ServiceName', labelsFieldName]);
      expect(labelValues(res)).toEqual([attributes]);
    }
  );
});

describe('transformQueryResponseWithTraceAndLogLinks link table variables', () => {
  const linkTables = {
    traces: { database: 'obs_staging', table: 'otel_traces' },
    logs: { database: 'obs_staging', table: 'otel_logs' },
  };

  const setup = (query: CHQuery) => {
    const ds = newMockDatasource();
    ds.settings.jsonData.traces = { otelEnabled: true, otelVersion: 'latest', durationUnit: TimeUnit.Nanoseconds };
    ds.settings.jsonData.logs = { otelEnabled: true, otelVersion: 'latest' };
    jest.spyOn(ds, 'getColumnsCached').mockResolvedValue([]);
    jest.spyOn(ds, 'hasTraceTimestampTable').mockResolvedValue(false);
    const request = {
      requestId: '',
      interval: '',
      intervalMs: 0,
      range: {} as any,
      scopedVars: {} as any,
      targets: [query],
      timezone: '',
      app: CoreApp.Dashboard,
      startTime: 0,
    } as DataQueryRequest<CHQuery>;
    const response: DataQueryResponse = {
      data: [
        { refId: 'A', length: 1, fields: [{ name: 'TraceId', type: FieldType.string, config: {}, values: ['abc'] }] },
      ],
    };
    return { ds, request, response };
  };

  const sqlQuery: CHQuery = {
    refId: 'A',
    editorType: EditorType.SQL,
    rawSql: 'SELECT TraceId FROM x',
    pluginVersion: '',
  };

  const linkQuery = (out: DataQueryResponse, title: string) =>
    out.data[0].fields[0].config.links?.find((l: any) => l.title === title)?.internal?.query as
      CHBuilderQuery | undefined;

  it('points both links at the variable tables and shows them without datasource defaults', async () => {
    const { ds, request, response } = setup(sqlQuery);
    jest.spyOn(ds, 'resolveLinkTable').mockImplementation((signal) => linkTables[signal]);

    const out = await transformQueryResponseWithTraceAndLogLinks(ds, request, response);

    const trace = linkQuery(out, 'View trace');
    const logs = linkQuery(out, 'View logs');
    expect(trace?.builderOptions).toMatchObject({ database: 'obs_staging', table: 'otel_traces' });
    expect(logs?.builderOptions).toMatchObject({ database: 'obs_staging', table: 'otel_logs' });
    expect(trace?.rawSql).toContain('"obs_staging"."otel_traces"');
    expect(logs?.rawSql).toContain('"obs_staging"."otel_logs"');
    expect(trace?.builderOptions.meta?.linkTables).toEqual(linkTables);
    expect(logs?.builderOptions.meta?.linkTables).toEqual(linkTables);
  });

  it('passes the request scoped vars to the variable lookup', async () => {
    const { ds, request, response } = setup(sqlQuery);
    const resolve = jest.spyOn(ds, 'resolveLinkTable').mockReturnValue(undefined);

    await transformQueryResponseWithTraceAndLogLinks(ds, request, response);

    expect(resolve).toHaveBeenCalledWith('traces', request.scopedVars);
    expect(resolve).toHaveBeenCalledWith('logs', request.scopedVars);
  });

  it('keeps copying a builder trace query over the variable', async () => {
    const { ds, request, response } = setup({
      refId: 'A',
      editorType: EditorType.Builder,
      rawSql: '',
      pluginVersion: '',
      builderOptions: {
        database: 'obs_production',
        table: 'spans',
        queryType: QueryType.Traces,
        columns: [{ name: 'a' }],
      },
    });
    jest.spyOn(ds, 'resolveLinkTable').mockImplementation((signal) => linkTables[signal]);

    const out = await transformQueryResponseWithTraceAndLogLinks(ds, request, response);

    expect(linkQuery(out, 'View trace')?.builderOptions).toMatchObject({ database: 'obs_production', table: 'spans' });
    expect(linkQuery(out, 'View logs')?.builderOptions).toMatchObject({ database: 'obs_staging', table: 'otel_logs' });
  });

  it('uses the tables carried on a link query when the variables are not defined', async () => {
    const { ds, request, response } = setup({
      refId: 'A',
      editorType: EditorType.Builder,
      rawSql: '',
      pluginVersion: '',
      builderOptions: {
        database: 'obs_staging',
        table: 'otel_traces',
        queryType: QueryType.Traces,
        columns: [{ name: 'a' }],
        meta: { isTraceIdMode: true, traceId: 'abc', linkTables },
      },
    });
    jest.spyOn(ds, 'resolveLinkTable').mockReturnValue(undefined);

    const out = await transformQueryResponseWithTraceAndLogLinks(ds, request, response);

    expect(linkQuery(out, 'View logs')?.builderOptions).toMatchObject({ database: 'obs_staging', table: 'otel_logs' });
  });

  const carriedTraceQuery = (database: string): CHQuery => ({
    refId: 'A',
    editorType: EditorType.Builder,
    rawSql: '',
    pluginVersion: '',
    builderOptions: {
      database,
      table: 'otel_traces',
      queryType: QueryType.Traces,
      columns: [{ name: 'a' }],
      meta: { isTraceIdMode: true, traceId: 'abc', linkTables },
    },
  });

  it('drops carried tables once the query targets another table', async () => {
    const { ds, request, response } = setup(carriedTraceQuery('obs_production'));
    ds.settings.jsonData.logs!.defaultDatabase = 'otel';
    ds.settings.jsonData.logs!.defaultTable = 'otel_logs';
    jest.spyOn(ds, 'resolveLinkTable').mockReturnValue(undefined);

    const out = await transformQueryResponseWithTraceAndLogLinks(ds, request, response);

    expect(linkQuery(out, 'View logs')?.builderOptions).toMatchObject({ database: 'otel', table: 'otel_logs' });
  });

  it('prefers the dashboard variable over carried tables', async () => {
    const { ds, request, response } = setup(carriedTraceQuery('obs_staging'));
    jest
      .spyOn(ds, 'resolveLinkTable')
      .mockImplementation((signal) => (signal === 'logs' ? { database: 'obs_dev', table: 'otel_logs' } : undefined));

    const out = await transformQueryResponseWithTraceAndLogLinks(ds, request, response);

    expect(linkQuery(out, 'View logs')?.builderOptions).toMatchObject({ database: 'obs_dev', table: 'otel_logs' });
  });

  it('records the copied builder table, not the variable, for later links', async () => {
    const { ds, request, response } = setup({
      refId: 'A',
      editorType: EditorType.Builder,
      rawSql: '',
      pluginVersion: '',
      builderOptions: {
        database: 'obs_production',
        table: 'spans',
        queryType: QueryType.Traces,
        columns: [{ name: 'a' }],
      },
    });
    jest.spyOn(ds, 'resolveLinkTable').mockImplementation((signal) => linkTables[signal]);

    const out = await transformQueryResponseWithTraceAndLogLinks(ds, request, response);

    expect(linkQuery(out, 'View trace')?.builderOptions.meta?.linkTables).toEqual({
      traces: { database: 'obs_production', table: 'spans' },
      logs: linkTables.logs,
    });
  });

  it('records the default table too when a dashboard sets only one variable', async () => {
    const { ds, request, response } = setup(sqlQuery);
    ds.settings.jsonData.logs!.defaultDatabase = 'otel';
    ds.settings.jsonData.logs!.defaultTable = 'otel_logs';
    jest
      .spyOn(ds, 'resolveLinkTable')
      .mockImplementation((signal) => (signal === 'traces' ? linkTables.traces : undefined));

    const out = await transformQueryResponseWithTraceAndLogLinks(ds, request, response);

    expect(linkQuery(out, 'View logs')?.builderOptions).toMatchObject({ database: 'otel', table: 'otel_logs' });
    expect(linkQuery(out, 'View trace')?.builderOptions.meta?.linkTables).toEqual({
      traces: linkTables.traces,
      logs: { database: 'otel', table: 'otel_logs' },
    });
  });

  it('keeps the variable table of the other signal on the query a link opened, with one variable set', async () => {
    // Dashboard: only clickhouse_link_traces_table is set, so View logs opens the default logs table.
    const { ds, request, response } = setup(sqlQuery);
    ds.settings.jsonData.traces!.defaultDatabase = 'otel';
    ds.settings.jsonData.traces!.defaultTable = 'otel_traces';
    ds.settings.jsonData.logs!.defaultDatabase = 'otel';
    ds.settings.jsonData.logs!.defaultTable = 'otel_logs';
    const resolve = jest
      .spyOn(ds, 'resolveLinkTable')
      .mockImplementation((signal) => (signal === 'traces' ? linkTables.traces : undefined));
    const logsQuery = linkQuery(await transformQueryResponseWithTraceAndLogLinks(ds, request, response), 'View logs')!;

    // In Explore the variables do not exist; View trace from the opened logs query.
    resolve.mockReturnValue(undefined);
    const explore = setup({ ...logsQuery, refId: 'A' });
    const out = await transformQueryResponseWithTraceAndLogLinks(ds, explore.request, explore.response);

    expect(linkQuery(out, 'View trace')?.builderOptions).toMatchObject(linkTables.traces);
  });

  it('resolves the dashboard variables through the template service', async () => {
    const { ds, request, response } = setup(sqlQuery);
    mockTemplateSrv.replace.mockImplementation((value: string) =>
      value === '$clickhouse_link_logs_table' ? 'obs_dev.otel_logs' : value
    );

    try {
      const out = await transformQueryResponseWithTraceAndLogLinks(ds, request, response);
      expect(linkQuery(out, 'View logs')?.builderOptions).toMatchObject({ database: 'obs_dev', table: 'otel_logs' });
    } finally {
      mockTemplateSrv.replace.mockImplementation((value: string) => value);
    }
  });

  it('falls back to the datasource defaults when no variable or carried table exists', async () => {
    const { ds, request, response } = setup(sqlQuery);
    ds.settings.jsonData.traces!.defaultDatabase = 'otel';
    ds.settings.jsonData.traces!.defaultTable = 'otel_traces';
    jest.spyOn(ds, 'resolveLinkTable').mockReturnValue(undefined);

    const out = await transformQueryResponseWithTraceAndLogLinks(ds, request, response);

    const trace = linkQuery(out, 'View trace');
    expect(trace?.builderOptions).toMatchObject({ database: 'otel', table: 'otel_traces' });
    expect(trace?.builderOptions.meta?.linkTables).toBeUndefined();
    expect(linkQuery(out, 'View logs')).toBeUndefined();
  });
});
