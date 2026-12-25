import React from 'react';
import { fireEvent, render, waitFor } from '@testing-library/react';
import { firstValueFrom } from 'rxjs';
import { DataQueryRequest, DataQueryResponse, FieldType } from '@grafana/data';
import {
  CHVariableQuery,
  CHVariableQueryType,
  CHVariableSupport,
  VariableQueryEditor,
  generateVariableSql,
  pickerLevelFor,
} from './CHVariableSupport';
import { Datasource } from './CHDatasource';
import { interpolateVariables } from './variableValues';
import { TableColumn } from 'types/queryBuilder';

const baseQuery = (overrides: Partial<CHVariableQuery> = {}): CHVariableQuery => ({
  refId: 'v',
  queryType: 'sql',
  ...overrides,
});

describe('generateVariableSql', () => {
  it('lists databases via system.databases', () => {
    expect(generateVariableSql(baseQuery({ queryType: 'databases' }), 'default')).toBe(
      'SELECT name FROM system.databases ORDER BY name'
    );
  });

  it('lists tables in a specific database when one is selected', () => {
    const sql = generateVariableSql(baseQuery({ queryType: 'tables', database: 'otel' }), 'default');
    expect(sql).toBe("SELECT name FROM system.tables WHERE database = 'otel' ORDER BY name");
  });

  it('falls back to default database for tables when no database is selected', () => {
    const sql = generateVariableSql(baseQuery({ queryType: 'tables' }), 'default');
    expect(sql).toBe("SELECT name FROM system.tables WHERE database = 'default' ORDER BY name");
  });

  it('returns empty SQL for columns when database or table are missing', () => {
    expect(generateVariableSql(baseQuery({ queryType: 'columns' }), '')).toBe('');
    expect(generateVariableSql(baseQuery({ queryType: 'columns', database: 'otel' }), '')).toBe('');
  });

  it('lists columns for a fully-specified database and table', () => {
    const sql = generateVariableSql(baseQuery({ queryType: 'columns', database: 'otel', table: 'otel_logs' }), '');
    expect(sql).toBe("SELECT name FROM system.columns WHERE database = 'otel' AND table = 'otel_logs' ORDER BY name");
  });

  it('returns empty SQL for column values when required fields are missing', () => {
    expect(generateVariableSql(baseQuery({ queryType: 'columnValues' }), '')).toBe('');
    expect(generateVariableSql(baseQuery({ queryType: 'columnValues', database: 'otel', table: 't' }), '')).toBe('');
  });

  it('reads distinct values from a regular column', () => {
    const sql = generateVariableSql(
      baseQuery({
        queryType: 'columnValues',
        database: 'otel',
        table: 'otel_logs',
        column: 'ServiceName',
      }),
      ''
    );
    expect(sql).toBe(
      `SELECT DISTINCT "ServiceName" AS value FROM "otel"."otel_logs" WHERE "ServiceName" IS NOT NULL ORDER BY value LIMIT 1000`
    );
  });

  it('reads distinct values from a Map column key when columnIsMap is set', () => {
    const sql = generateVariableSql(
      baseQuery({
        queryType: 'columnValues',
        database: 'otel',
        table: 'otel_logs',
        column: 'ResourceAttributes',
        mapKey: 'service.version',
        columnIsMap: true,
      }),
      ''
    );
    // Map subscript on a missing key yields the value type's default, never
    // NULL, so the guard must be mapContains rather than IS NOT NULL.
    expect(sql).toBe(
      `SELECT DISTINCT "ResourceAttributes"['service.version'] AS value FROM "otel"."otel_logs" WHERE mapContains("ResourceAttributes", 'service.version') ORDER BY value LIMIT 1000`
    );
  });

  it('falls back to plain column access when columnIsMap is set but no mapKey is chosen', () => {
    const sql = generateVariableSql(
      baseQuery({
        queryType: 'columnValues',
        database: 'otel',
        table: 'otel_logs',
        column: 'ResourceAttributes',
        columnIsMap: true,
      }),
      ''
    );
    expect(sql).toBe(
      `SELECT DISTINCT "ResourceAttributes" AS value FROM "otel"."otel_logs" WHERE "ResourceAttributes" IS NOT NULL ORDER BY value LIMIT 1000`
    );
  });

  it('escapes string literals and identifiers so picked values cannot break out of the query', () => {
    // String-literal positions (system.tables / system.columns lookups): single
    // quotes and backslashes are escaped.
    expect(generateVariableSql(baseQuery({ queryType: 'tables', database: "o'; DROP TABLE x --" }), '')).toBe(
      "SELECT name FROM system.tables WHERE database = 'o\\'; DROP TABLE x --' ORDER BY name"
    );

    // Identifier positions (column values FROM/SELECT/WHERE): wrapped in double
    // quotes with internal double quotes doubled.
    const idSql = generateVariableSql(
      baseQuery({ queryType: 'columnValues', database: 'otel', table: 'otel_logs', column: 'Svc"Name' }),
      ''
    );
    expect(idSql).toBe(
      `SELECT DISTINCT "Svc""Name" AS value FROM "otel"."otel_logs" WHERE "Svc""Name" IS NOT NULL ORDER BY value LIMIT 1000`
    );

    // Map key is a string literal inside bracket access.
    const mapSql = generateVariableSql(
      baseQuery({
        queryType: 'columnValues',
        database: 'otel',
        table: 'otel_logs',
        column: 'ResourceAttributes',
        mapKey: "a'b",
        columnIsMap: true,
      }),
      ''
    );
    expect(mapSql).toBe(
      `SELECT DISTINCT "ResourceAttributes"['a\\'b'] AS value FROM "otel"."otel_logs" WHERE mapContains("ResourceAttributes", 'a\\'b') ORDER BY value LIMIT 1000`
    );
  });

  it('preserves the existing rawSql when the type is Custom SQL', () => {
    expect(generateVariableSql(baseQuery({ queryType: 'sql', rawSql: 'SELECT 1' }), 'default')).toBe('SELECT 1');
  });
});

describe('pickerLevelFor', () => {
  const cases: Array<[CHVariableQueryType, ReturnType<typeof pickerLevelFor>]> = [
    ['sql', null],
    ['databases', null],
    ['tables', 'database'],
    ['columns', 'table'],
    ['columnValues', 'mapKey'],
  ];
  cases.forEach(([type, expected]) => {
    it(`returns ${expected} for ${type}`, () => {
      expect(pickerLevelFor(type)).toBe(expected);
    });
  });
});

const buildDatasource = (overrides: Partial<Datasource> = {}): Datasource => {
  const ds = {} as Datasource;
  ds.getDefaultDatabase = jest.fn(() => 'default');
  ds.isSingleTableMode = jest.fn(() => false);
  ds.getSignalType = jest.fn(() => undefined);
  ds.fetchDatabases = jest.fn(() => Promise.resolve(['default', 'otel']));
  ds.fetchTables = jest.fn(() => Promise.resolve(['otel_logs', 'otel_traces']));
  const columns: TableColumn[] = [
    { name: 'ServiceName', type: 'String', picklistValues: [] },
    { name: 'ResourceAttributes', type: 'Map(String, String)', picklistValues: [] },
  ];
  ds.fetchColumns = jest.fn(() => Promise.resolve(columns));
  ds.fetchUniqueMapKeys = jest.fn(() => Promise.resolve(['service.name', 'service.version']));
  ds.metricFindQuery = jest.fn(() =>
    Promise.resolve([{ text: 'foo' }, { text: 'bar' }])
  ) as unknown as Datasource['metricFindQuery'];
  return Object.assign(ds, overrides);
};

describe('VariableQueryEditor', () => {
  it('starts in Custom SQL mode and shows the SQL textarea only', async () => {
    const datasource = buildDatasource();
    const onChange = jest.fn();
    const result = await waitFor(() =>
      render(
        <VariableQueryEditor datasource={datasource} query={baseQuery()} onChange={onChange} onRunQuery={() => {}} />
      )
    );
    expect(result.getByLabelText('Variable type')).toBeInTheDocument();
    expect(result.getByLabelText('SQL Query')).toBeInTheDocument();
    expect(result.queryByText('Database')).not.toBeInTheDocument();
  });

  it('emits a regenerated SQL when the user picks List databases', async () => {
    const datasource = buildDatasource();
    const onChange = jest.fn();
    const result = await waitFor(() =>
      render(
        <VariableQueryEditor datasource={datasource} query={baseQuery()} onChange={onChange} onRunQuery={() => {}} />
      )
    );
    const typeCombobox = result.getByLabelText('Variable type');
    fireEvent.keyDown(typeCombobox, { key: 'ArrowDown' });
    fireEvent.keyDown(typeCombobox, { key: 'ArrowDown' });
    fireEvent.keyDown(typeCombobox, { key: 'Enter' });
    expect(onChange).toHaveBeenCalledTimes(1);
    const next = onChange.mock.calls[0][0] as CHVariableQuery;
    expect(next.queryType).toBe('databases');
    expect(next.rawSql).toBe('SELECT name FROM system.databases ORDER BY name');
  });

  it('persists user edits to the SQL field without regenerating', async () => {
    const datasource = buildDatasource();
    const onChange = jest.fn();
    const result = await waitFor(() =>
      render(
        <VariableQueryEditor
          datasource={datasource}
          query={baseQuery({ queryType: 'sql', rawSql: 'SELECT 1' })}
          onChange={onChange}
          onRunQuery={() => {}}
        />
      )
    );
    const sqlArea = result.getByLabelText('SQL Query');
    fireEvent.change(sqlArea, { target: { value: 'SELECT name FROM system.databases LIMIT 5' } });
    expect(onChange).toHaveBeenCalledTimes(1);
    const next = onChange.mock.calls[0][0] as CHVariableQuery;
    expect(next.queryType).toBe('sql');
    expect(next.rawSql).toBe('SELECT name FROM system.databases LIMIT 5');
  });

  it('renders a SchemaPicker when the variable type needs it', async () => {
    const datasource = buildDatasource();
    const onChange = jest.fn();
    const result = await waitFor(() =>
      render(
        <VariableQueryEditor
          datasource={datasource}
          query={baseQuery({ queryType: 'tables', database: 'otel' })}
          onChange={onChange}
          onRunQuery={() => {}}
        />
      )
    );
    expect(result.getByText('Database')).toBeInTheDocument();
  });

  it('loads a legacy string query into the SQL field', async () => {
    const datasource = buildDatasource();
    const onChange = jest.fn();
    const result = await waitFor(() =>
      render(
        <VariableQueryEditor
          datasource={datasource}
          query={'SELECT name FROM system.databases' as unknown as CHVariableQuery}
          onChange={onChange}
          onRunQuery={() => {}}
        />
      )
    );
    expect(result.getByLabelText('SQL Query')).toHaveValue('SELECT name FROM system.databases');
  });
});

describe('VariableQueryEditor on a metrics data source', () => {
  const buildMetricsDatasource = () =>
    buildDatasource({
      isSingleTableMode: jest.fn(() => true),
      getSignalType: jest.fn(() => 'metrics' as const),
      getDefaultMetricsDatabase: jest.fn(() => 'otel'),
      resolveMetricTables: jest.fn(() => Promise.resolve({ gauge: 'otel_metrics_gauge', sum: 'otel_metrics_sum' })),
      fetchMetricCatalog: jest.fn(() => Promise.resolve([])),
      fetchMetricLabelKeys: jest.fn(() => Promise.resolve([])),
    });

  it('offers the metrics variable types', async () => {
    const result = render(
      <VariableQueryEditor
        datasource={buildMetricsDatasource()}
        query={baseQuery()}
        onChange={jest.fn()}
        onRunQuery={() => {}}
      />
    );
    fireEvent.keyDown(result.getByLabelText('Variable type'), { key: 'ArrowDown' });
    expect(await result.findByText('Label values')).toBeInTheDocument();
    expect(result.getByText('Metric names')).toBeInTheDocument();
  });

  it('resolves the metric tables and generates the label values SQL', async () => {
    const onChange = jest.fn();
    render(
      <VariableQueryEditor
        datasource={buildMetricsDatasource()}
        query={baseQuery({ queryType: 'metricLabelValues', metricLabel: { source: 'column', key: 'ServiceName' } })}
        onChange={onChange}
        onRunQuery={() => {}}
      />
    );
    await waitFor(() => expect(onChange).toHaveBeenCalled());
    const next = onChange.mock.calls[onChange.mock.calls.length - 1][0] as CHVariableQuery;
    expect(next.metricTables).toEqual(['otel_metrics_gauge', 'otel_metrics_sum']);
    expect(next.rawSql).toContain('SELECT DISTINCT toString("ServiceName") AS value FROM "otel"."otel_metrics_gauge"');
    expect(next.rawSql).toContain(
      'UNION ALL SELECT DISTINCT toString("ServiceName") AS value FROM "otel"."otel_metrics_sum"'
    );
  });
});

describe('CHVariableSupport', () => {
  type RawMetricValue = { text: unknown; value?: unknown };
  const runWith = async (values: RawMetricValue[]): Promise<DataQueryResponse> => {
    const datasource = buildDatasource({
      metricFindQuery: jest.fn(() => Promise.resolve(values)) as unknown as Datasource['metricFindQuery'],
    });
    const support = new CHVariableSupport(datasource);
    const request = {
      targets: [{ refId: 'v', queryType: 'sql' as CHVariableQueryType, rawSql: 'SELECT x' }],
      range: { from: new Date(), to: new Date() },
    };
    return (await firstValueFrom(
      support.query(request as unknown as DataQueryRequest<CHVariableQuery>)
    )) as DataQueryResponse;
  };

  it('returns an empty frame when no rawSql is present', async () => {
    const datasource = buildDatasource();
    const support = new CHVariableSupport(datasource);
    const request = {
      targets: [{ refId: 'v', queryType: 'sql' as CHVariableQueryType }],
      range: { from: new Date(), to: new Date() },
    };
    const response = (await firstValueFrom(
      support.query(request as unknown as DataQueryRequest<CHVariableQuery>)
    )) as DataQueryResponse;
    expect(response.data).toEqual([]);
  });

  it('wraps metricFindQuery output into a DataFrame with text and value fields', async () => {
    const datasource = buildDatasource();
    const support = new CHVariableSupport(datasource);
    const request = {
      targets: [
        {
          refId: 'v',
          queryType: 'databases' as CHVariableQueryType,
          rawSql: 'SELECT name FROM system.databases ORDER BY name',
        },
      ],
      range: { from: new Date(), to: new Date() },
    };
    const response = (await firstValueFrom(
      support.query(request as unknown as DataQueryRequest<CHVariableQuery>)
    )) as DataQueryResponse;
    expect(datasource.metricFindQuery).toHaveBeenCalledWith(
      'SELECT name FROM system.databases ORDER BY name',
      expect.objectContaining({ range: expect.any(Object) })
    );
    expect(response.data).toHaveLength(1);
    const frame = response.data[0];
    expect(frame.fields).toHaveLength(2);
    expect(frame.fields[0].name).toBe('text');
    expect(frame.fields[0].type).toBe(FieldType.string);
    expect(frame.fields[0].values).toEqual(['foo', 'bar']);
    expect(frame.fields[1].name).toBe('value');
    expect(frame.fields[1].type).toBe(FieldType.string);
    expect(frame.fields[1].values).toEqual(['foo', 'bar']);
  });

  it('keeps value distinct from text for value/text pairs', async () => {
    const datasource = buildDatasource({
      metricFindQuery: jest.fn(() =>
        Promise.resolve([
          { text: 'Label A', value: 'id-a' },
          { text: 'Label B', value: 'id-b' },
        ])
      ) as unknown as Datasource['metricFindQuery'],
    });
    const support = new CHVariableSupport(datasource);
    const request = {
      targets: [{ refId: 'v', queryType: 'sql' as CHVariableQueryType, rawSql: 'SELECT id, label FROM t' }],
      range: { from: new Date(), to: new Date() },
    };
    const response = (await firstValueFrom(
      support.query(request as unknown as DataQueryRequest<CHVariableQuery>)
    )) as DataQueryResponse;
    const frame = response.data[0];
    expect(frame.fields[0].values).toEqual(['Label A', 'Label B']);
    expect(frame.fields[1].name).toBe('value');
    expect(frame.fields[1].values).toEqual(['id-a', 'id-b']);
  });

  it('forwards scopedVars from the request into metricFindQuery so scoped variables resolve', async () => {
    const datasource = buildDatasource();
    const support = new CHVariableSupport(datasource);
    const scopedVars = {
      namespace: { text: 'prod', value: 'prod' },
      __searchFilter: { text: 'foo', value: 'foo' },
    };
    const request = {
      targets: [
        {
          refId: 'v',
          queryType: 'sql' as CHVariableQueryType,
          rawSql: 'SELECT name FROM t WHERE ns = ${namespace} AND name LIKE $__searchFilter',
        },
      ],
      range: { from: new Date(), to: new Date() },
      scopedVars,
    };
    await firstValueFrom(support.query(request as unknown as DataQueryRequest<CHVariableQuery>));
    expect(datasource.metricFindQuery).toHaveBeenCalledWith(
      'SELECT name FROM t WHERE ns = ${namespace} AND name LIKE $__searchFilter',
      expect.objectContaining({ scopedVars })
    );
  });

  it('forwards scopedVars for a legacy string target', async () => {
    const datasource = buildDatasource();
    const support = new CHVariableSupport(datasource);
    const scopedVars = { namespace: { text: 'prod', value: 'prod' } };
    const request = {
      targets: ['SELECT name FROM t WHERE ns = ${namespace}'],
      range: { from: new Date(), to: new Date() },
      scopedVars,
    };
    await firstValueFrom(support.query(request as unknown as DataQueryRequest<CHVariableQuery>));
    expect(datasource.metricFindQuery).toHaveBeenCalledWith(
      'SELECT name FROM t WHERE ns = ${namespace}',
      expect.objectContaining({ scopedVars: { ...scopedVars, __searchFilter: { text: '', value: '' } } })
    );
  });

  describe('__searchFilter', () => {
    const run = async (scopedVars?: Record<string, unknown>) => {
      const datasource = buildDatasource();
      const support = new CHVariableSupport(datasource);
      const request = {
        targets: [
          {
            refId: 'v',
            queryType: 'sql' as CHVariableQueryType,
            rawSql: "SELECT n FROM t WHERE n LIKE '$__searchFilter%'",
          },
        ],
        range: { from: new Date(), to: new Date() },
        scopedVars,
      };
      await firstValueFrom(support.query(request as unknown as DataQueryRequest<CHVariableQuery>));
      return (datasource.metricFindQuery as jest.Mock).mock.calls[0][1].scopedVars;
    };

    it('defaults to an empty string when nothing is typed', async () => {
      expect((await run(undefined)).__searchFilter).toEqual({ text: '', value: '' });
      expect((await run({})).__searchFilter).toEqual({ text: '', value: '' });
    });

    it('defaults to an empty string when the typed value is not a string', async () => {
      expect((await run({ __searchFilter: { text: 'x', value: undefined } })).__searchFilter).toEqual({
        text: '',
        value: '',
      });
    });

    it('passes typed text through unchanged and keeps other scoped vars', async () => {
      const scopedVars = await run({
        ns: { text: 'prod', value: 'prod' },
        __searchFilter: { text: 'web', value: 'web' },
      });
      expect(scopedVars.__searchFilter).toEqual({ text: 'web', value: 'web' });
      expect(scopedVars.ns).toEqual({ text: 'prod', value: 'prod' });
    });

    it('leaves quotes and backslashes to the normal escaping path', async () => {
      const typed = "o'brien \\ %";
      const scopedVars = await run({ __searchFilter: { text: typed, value: typed } });
      expect(scopedVars.__searchFilter.value).toBe(typed);
    });

    // Resolving $__searchFilter, ${__searchFilter} and [[__searchFilter]] is Grafana's
    // job. This only checks that the default reaches interpolateVariables and that
    // a typed value is escaped once.
    it('interpolates the default and escapes a typed value once', async () => {
      const templateSrv = {
        replace: (text: string, vars: any, format: (v: unknown) => string) =>
          text.replace('$__searchFilter', () => format(vars.__searchFilter.value)),
      };
      const sql = "SELECT n FROM t WHERE n LIKE '$__searchFilter%'";
      expect(interpolateVariables(templateSrv as any, sql, await run(undefined))).toBe(
        "SELECT n FROM t WHERE n LIKE '%'"
      );
      const typed = await run({ __searchFilter: { text: "q'\\x", value: "q'\\x" } });
      expect(interpolateVariables(templateSrv as any, sql, typed)).toBe("SELECT n FROM t WHERE n LIKE 'q\\'\\\\x%'");
    });
  });

  it('resolves a legacy string target', async () => {
    const datasource = buildDatasource();
    const support = new CHVariableSupport(datasource);
    const request = {
      targets: ['SELECT name FROM system.databases'],
      range: { from: new Date(), to: new Date() },
    };
    const response = (await firstValueFrom(
      support.query(request as unknown as DataQueryRequest<CHVariableQuery>)
    )) as DataQueryResponse;
    expect(datasource.metricFindQuery).toHaveBeenCalledWith(
      'SELECT name FROM system.databases',
      expect.objectContaining({ range: expect.any(Object) })
    );
    expect(response.data[0].fields[0].values).toEqual(['foo', 'bar']);
  });

  it('types numeric-looking string values as string so the variable resolves', async () => {
    const response = await runWith([{ text: '1783512125' }, { text: '1783511702' }]);
    const frame = response.data[0];
    expect(frame.fields[0].type).toBe(FieldType.string);
    expect(frame.fields[1].type).toBe(FieldType.string);
    expect(frame.fields[0].values).toEqual(['1783512125', '1783511702']);
    expect(frame.fields[1].values).toEqual(['1783512125', '1783511702']);
  });

  it('stringifies numeric values and types them as string', async () => {
    const response = await runWith([{ text: 200 }, { text: 404 }]);
    const frame = response.data[0];
    expect(frame.fields[0].type).toBe(FieldType.string);
    expect(frame.fields[1].type).toBe(FieldType.string);
    expect(frame.fields[0].values).toEqual(['200', '404']);
    expect(frame.fields[1].values).toEqual(['200', '404']);
  });

  it('keeps ordinary string values string-typed', async () => {
    const response = await runWith([{ text: 'foo' }, { text: 'bar' }]);
    const frame = response.data[0];
    expect(frame.fields[0].type).toBe(FieldType.string);
    expect(frame.fields[1].type).toBe(FieldType.string);
    expect(frame.fields[0].values).toEqual(['foo', 'bar']);
    expect(frame.fields[1].values).toEqual(['foo', 'bar']);
  });

  it('preserves an explicit value of 0 (nullish fallback, not falsy) and stringifies it', async () => {
    const response = await runWith([{ text: 'Zero', value: 0 }]);
    const frame = response.data[0];
    expect(frame.fields[0].values).toEqual(['Zero']);
    expect(frame.fields[1].values).toEqual(['0']);
  });

  it('passes null values through without turning them into the string "null"', async () => {
    const response = await runWith([{ text: null }]);
    const frame = response.data[0];
    expect(frame.fields[0].type).toBe(FieldType.string);
    expect(frame.fields[0].values).toEqual([null]);
    expect(frame.fields[1].values).toEqual([null]);
  });
});
