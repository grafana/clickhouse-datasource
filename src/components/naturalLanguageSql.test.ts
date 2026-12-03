import { getDefaultTimeRange } from '@grafana/data';
import { TableColumn } from 'types/queryBuilder';
import { describeSchema, extractSql, generateSql } from './naturalLanguageSql';

const mockPost = jest.fn();

jest.mock('@grafana/runtime', () => ({
  ...jest.requireActual('@grafana/runtime'),
  getBackendSrv: () => ({ post: mockPost }),
}));

const columns = (count: number): TableColumn[] =>
  Array.from({ length: count }, (_, i) => ({ name: `c${i}`, type: 'String', picklistValues: [] }));

const schemaSource = (tables: string[], defaultTable?: string) => ({
  getDefaultDatabase: () => 'default',
  getDefaultTable: () => defaultTable,
  fetchTables: jest.fn(async () => tables),
  getEditorColumnsCached: jest.fn(async () => columns(120)),
});

describe('describeSchema', () => {
  it('lists at most 50 tables and describes at most 3 tables of at most 100 columns', async () => {
    const tables = Array.from({ length: 60 }, (_, i) => `table_${i}`);
    const source = schemaSource(tables, 'table_0');

    const { text: schema, knownTables } = await describeSchema('compare table_1, table_2 and table_3', '', source);

    expect(schema).toContain('Tables (first 50 of 60): table_0, ');
    expect(schema).not.toContain('table_50');
    expect(source.getEditorColumnsCached.mock.calls).toEqual([
      ['default', 'table_0'],
      ['default', 'table_1'],
      ['default', 'table_2'],
    ]);
    expect(schema.match(/^- c/gm)).toHaveLength(300);
    expect(knownTables).toHaveLength(50);
  });

  it('describes only tables the question names as whole words', async () => {
    const source = schemaSource(['v', 'events', 'users']);

    await describeSchema('requests per service from events', '', source);

    expect(source.getEditorColumnsCached.mock.calls).toEqual([['default', 'events']]);
  });

  it('uses the database and table of the current query', async () => {
    const source = schemaSource(['events'], 'other');

    const { text: schema } = await describeSchema('count rows', 'SELECT * FROM logs.events', source);

    expect(source.fetchTables).toHaveBeenCalledWith('logs');
    expect(schema).toContain('Selected table: logs.events');
  });
});

describe('extractSql', () => {
  it.each([
    ['SELECT 1', 'SELECT 1'],
    ['SELECT 1;', 'SELECT 1'],
    ['Here it is:\n```sql\nSELECT 1;\n```', 'SELECT 1'],
    ['```\nSELECT 1\n```', 'SELECT 1'],
  ])('extracts the query from %j', (content, expected) => {
    expect(extractSql(content)).toBe(expected);
  });
});

describe('generateSql', () => {
  it('sends the dialect, macros, schema, current query and question', async () => {
    mockPost.mockResolvedValue({ choices: [{ message: { content: 'SELECT 2' } }] });
    const datasource = {
      ...schemaSource(['events'], 'events'),
      explainError: jest.fn(async () => undefined),
      fetchTableFunctions: jest.fn(async () => []),
    };

    await generateSql({
      question: 'how many events',
      currentSql: 'SELECT 1 FROM events',
      datasource,
      range: getDefaultTimeRange(),
    });

    const [system, user] = mockPost.mock.calls[0][1].messages;
    expect(system.content).toContain('ClickHouse SELECT query');
    expect(system.content).toContain('$__timeFilter');
    expect(system.content).toContain('$__timeInterval');
    expect(user.content).toContain('Columns of default.events:');
    expect(user.content).toContain('Current query:\nSELECT 1 FROM events');
    expect(user.content).toContain('Question: how many events');
  });
});
