import { DataQueryRequest, DataQueryResponse, getDefaultTimeRange, LoadingState } from '@grafana/data';
import { NEVER, Observable, of } from 'rxjs';
import { Datasource } from 'data/CHDatasource';
import { CHQuery } from 'types/sql';
import {
  classify,
  createSqlServerCheck,
  hasScalarSubquery,
  readsDataToResolve,
  toEditorCoordinates,
} from './sqlServerCheck';

const missingComma =
  "SELECT toStartOfInterval(Timestamp, INTERVAL 1 HOUR) AS t\n  concat(ServiceName, ' ', SeverityText) AS s, count() AS n\nFROM otel.otel_logs";
// What ClickHouse 26.11 answers for that query with `EXPLAIN QUERY TREE` on a line above it.
const syntaxError =
  "code: 62, message: Syntax error: failed at position 80 (concat) (line 3, col 3): concat(ServiceName, ' ', SeverityText) AS s, count() AS n FROM otel.otel_logs. Expected one of: token, Comma, FROM, PREWHERE, WHERE, GROUP BY, WITH, HAVING, WINDOW, QUALIFY, ORDER BY, LIMIT, end of query";

const failed = (message: string): DataQueryResponse => ({ data: [], state: LoadingState.Error, errors: [{ message }] });
const done: DataQueryResponse = { data: [], state: LoadingState.Done };

let uid = 0;
function fakeDatasource(answer: () => Observable<DataQueryResponse>) {
  const query = jest.fn((_request: DataQueryRequest<CHQuery>) => answer());
  uid += 1;
  return { datasource: { uid: `ds-${uid}`, query } as unknown as Datasource, query };
}
const sent = (query: jest.Mock): string[] => query.mock.calls.map((call) => call[0].targets[0].rawSql);

describe('hasScalarSubquery', () => {
  it('finds subqueries that resolving names would execute', () => {
    expect(hasScalarSubquery('SELECT (SELECT count() FROM otel.otel_logs)')).toBe(true);
    expect(hasScalarSubquery('SELECT a FROM t WHERE b > (SELECT avg(b) FROM t)')).toBe(true);
    expect(hasScalarSubquery('WITH (SELECT max(x) FROM t) AS m SELECT m')).toBe(true);
    expect(hasScalarSubquery('SELECT DISTINCT (SELECT max(number) FROM numbers(400000000)) AS m')).toBe(true);
    expect(hasScalarSubquery('SELECT ALL (SELECT 1) AS one')).toBe(true);
  });

  it('leaves tables, CTEs, IN lists and set operations alone', () => {
    expect(hasScalarSubquery('SELECT * FROM (SELECT 1)')).toBe(false);
    expect(hasScalarSubquery('WITH a AS (SELECT 1) SELECT * FROM a')).toBe(false);
    expect(hasScalarSubquery('SELECT * FROM t WHERE x IN (SELECT y FROM u)')).toBe(false);
    expect(hasScalarSubquery('SELECT * FROM t LEFT JOIN (SELECT 1 AS k) USING k')).toBe(false);
    expect(hasScalarSubquery('(SELECT 1) UNION ALL (SELECT 2)')).toBe(false);
    expect(hasScalarSubquery('(SELECT 1) UNION DISTINCT (SELECT 2)')).toBe(false);
  });
});

describe('readsDataToResolve', () => {
  it.each([
    ['a table function', "SELECT * FROM url('http://grafana:3000/api/health', 'JSONEachRow')"],
    ['a joined table function', "SELECT * FROM t JOIN s3('https://bucket/x.parquet') AS s ON t.k = s.k"],
    ['a table function in a CTE', "WITH x AS (SELECT * FROM remote('host', db.t)) SELECT * FROM x"],
    ['a dictionary function', "SELECT dictGet('services', 'name', ServiceId) FROM t"],
    ['another dictionary function', "SELECT dictGetOrDefault('services', 'name', ServiceId, '') FROM t"],
    ['file()', "SELECT file('report.csv')"],
  ])('finds %s', (_label, sql) => {
    expect(readsDataToResolve(sql)).toBe(true);
  });

  it.each([
    [
      'tables and functions',
      'SELECT count(), lower(ServiceName) FROM otel.otel_logs JOIN otel.otel_traces USING (TraceId)',
    ],
    ['a column named like a dictionary', 'SELECT dictionary FROM t'],
    ['a subquery after FROM', 'SELECT * FROM (SELECT 1)'],
  ])('leaves alone %s', (_label, sql) => {
    expect(readsDataToResolve(sql)).toBe(false);
  });
});

describe('classify', () => {
  it('moves the position back to the editor text', () => {
    expect(toEditorCoordinates(syntaxError, 'tree')).toContain('failed at position 61 (concat) (line 2, col 3)');
  });

  it('turns a syntax error into a marker on the token', () => {
    expect(classify(failed(syntaxError), missingComma, 'tree')).toEqual({
      kind: 'syntax',
      atEnd: false,
      marker: {
        startLineNumber: 2,
        startColumn: 3,
        endLineNumber: 2,
        endColumn: 9,
        // The wording of the expected tokens is the marker's own concern (sqlErrorMarker.test.ts).
        message: expect.stringMatching(/^Syntax error at "concat"\. Expected one of: /),
      },
    });
  });

  it('tells an error at the end of the query apart', () => {
    const message =
      'code: 62, message: Syntax error: failed at position 61 (end of query) (line 2, col 42): . Expected one of: expression with optional alias';
    expect(classify(failed(message), 'SELECT count() FROM otel.otel_logs WHERE ', 'tree')).toMatchObject({
      kind: 'syntax',
      atEnd: true,
    });
  });

  it('marks every use of an unknown column', () => {
    const message =
      "code: 47, message: Unknown expression identifier `ServiceNme`. Maybe you meant: ['ServiceName']. In scope SELECT ServiceNme FROM otel_logs";
    const outcome = classify(failed(message), 'SELECT ServiceNme FROM otel_logs GROUP BY ServiceNme', 'tree');
    expect(outcome).toMatchObject({ kind: 'names' });
    expect(outcome.kind === 'names' && outcome.markers.map((m) => m.startColumn)).toEqual([8, 43]);
  });

  it('marks the macro call the plugin could not expand, with its usage', () => {
    const sql = 'SELECT * FROM otel.otel_logs WHERE $__timeFilter()';
    const message =
      'Could not apply macros: macro $__timeFilter(): unexpected number of arguments: $__timeFilter expected 1 argument(s), received 0, usage: $__timeFilter(timeColumn)';
    expect(classify(failed(message), sql, 'tree')).toEqual({
      kind: 'names',
      markers: [
        {
          startLineNumber: 1,
          startColumn: 36,
          endLineNumber: 1,
          endColumn: 49,
          message: '$__timeFilter expected 1 argument(s), received 0. Usage: $__timeFilter(timeColumn)',
        },
      ],
    });
  });

  it('marks only the call whose arguments the plugin rejected', () => {
    const sql = 'SELECT $__timeInterval(Timestamp) AS t, $__timeInterval(Timestamp, 5) AS u FROM otel.otel_logs';
    const message =
      'Could not apply macros: macro $__timeInterval(Timestamp, 5): unexpected number of arguments: $__timeInterval expected 1 argument(s), received 2, usage: $__timeInterval(timeColumn)';
    const outcome = classify(failed(message), sql, 'ast');
    expect(outcome.kind === 'names' && outcome.markers.map((m) => m.startColumn)).toEqual([41]);
  });

  it.each([
    [
      'without a space',
      'SELECT $__timeInterval(Timestamp) AS t, $__timeInterval(Timestamp,5) AS u FROM otel.otel_logs',
      1,
      41,
    ],
    [
      'over lines',
      'SELECT $__timeInterval(Timestamp) AS t,\n  $__timeInterval(\n    Timestamp,\n    5\n  ) AS u\nFROM otel.otel_logs',
      2,
      3,
    ],
  ])('marks only the call whose arguments the plugin rejected, written %s', (_label, sql, line, column) => {
    // The plugin prints the arguments trimmed and joined with ", ", however they are written.
    const message =
      'Could not apply macros: macro $__timeInterval(Timestamp, 5): unexpected number of arguments: $__timeInterval expected 1 argument(s), received 2, usage: $__timeInterval(timeColumn), the bucket size comes from the dashboard interval';
    const outcome = classify(failed(message), sql, 'ast');
    expect(outcome.kind === 'names' && outcome.markers.map((m) => [m.startLineNumber, m.startColumn])).toEqual([
      [line, column],
    ]);
  });

  it('suggests the macro a misspelled one was meant to be', () => {
    const message = 'code: 46, message: Function with name `$__timeFilters` does not exist. In scope SELECT';
    const outcome = classify(failed(message), 'SELECT * FROM otel.otel_logs WHERE $__timeFilters(Timestamp)', 'tree');
    expect(outcome.kind === 'names' && outcome.markers.map((m) => m.message)).toEqual([
      'Unknown macro "$__timeFilters". Did you mean "$__timeFilter"?',
    ]);
  });

  it('says when a real macro reached ClickHouse unexpanded', () => {
    const message = 'code: 46, message: Function with name `$__conditionalAll` does not exist. In scope SELECT';
    const outcome = classify(failed(message), 'SELECT * FROM t WHERE $__conditionalAll(ServiceName = 1)', 'tree');
    expect(outcome.kind === 'names' && outcome.markers.map((m) => m.message)).toEqual([
      '"$__conditionalAll" was not expanded, so ClickHouse read it as a function. Check its arguments.',
    ]);
  });

  it('skips a variable this editor cannot resolve', () => {
    const message =
      'code: 62, message: Syntax error: failed at position 65 ($) (line 2, col 46): ${service}. Expected one of: CAST operator';
    expect(classify(failed(message), 'SELECT * FROM otel.otel_logs WHERE service = ${service}', 'tree')).toEqual({
      kind: 'skipped',
      reason: 'unresolved variable',
    });
  });

  it('keeps going on other ClickHouse and plugin errors, which Run reports', () => {
    for (const message of [
      "code: 181, message: Storage MergeTree doesn't support FINAL",
      'code: 43, message: Illegal type String of argument of function sum',
      'Could not apply macros: macro $__timeFilter(): unexpected number of arguments',
    ]) {
      expect(classify(failed(message), 'SELECT 1', 'tree')).toEqual({
        kind: 'skipped',
        reason: 'error without a position',
      });
    }
  });

  it('treats network, quota and authentication failures as the server being unavailable', () => {
    for (const message of [
      '[timeout] dial tcp 10.255.255.1:9440: i/o timeout',
      'code: 516, message: default: Authentication failed',
      'code: 202, message: Too many simultaneous queries',
      'Request failed with status 502',
    ]) {
      expect(classify(failed(message), 'SELECT 1', 'tree')).toMatchObject({ kind: 'unavailable' });
    }
    expect(classify(done, 'SELECT 1', 'tree')).toEqual({ kind: 'ok' });
  });

  it('treats a response that has only an error, such as a 502, as the server being unavailable', () => {
    const badGateway: DataQueryResponse = {
      data: [],
      state: LoadingState.Error,
      error: { message: 'Bad Gateway', status: 502 },
    };
    expect(classify(badGateway, 'SELECT 1', 'tree')).toMatchObject({ kind: 'unavailable' });
  });

  it('reads only the message of a server without query trees as one', () => {
    // As ClickHouse 23.8 answers EXPLAIN QUERY TREE, and a type error that names a column `analyzer_name`.
    const noQueryTree =
      'code: 48, message: EXPLAIN QUERY TREE is only supported with a new analyzer. Set allow_experimental_analyzer = 1.';
    const typeError =
      "code: 43, message: Illegal types String and UInt8 of arguments of function plus: In scope SELECT plus(analyzer_name, 1) FROM (SELECT 'a' AS analyzer_name)";
    expect(classify(failed(noQueryTree), 'SELECT 1', 'tree')).toEqual({
      kind: 'skipped',
      reason: 'no query tree on this server',
    });
    expect(classify(failed(typeError), 'SELECT 1', 'tree')).toEqual({
      kind: 'skipped',
      reason: 'error without a position',
    });
  });
});

describe('createSqlServerCheck', () => {
  let now = 1_000_000;
  beforeEach(() => {
    jest.spyOn(Date, 'now').mockImplementation(() => now);
  });
  afterEach(() => jest.restoreAllMocks());

  it('sends nothing for empty text, a lexer error, or text it already checked', async () => {
    const { datasource, query } = fakeDatasource(() => of(done));
    const check = createSqlServerCheck(datasource, 'A', getDefaultTimeRange);
    await expect(check.check('   ')).resolves.toEqual({ kind: 'skipped', reason: 'empty' });
    await expect(check.check("SELECT 'unclosed")).resolves.toEqual({ kind: 'skipped', reason: 'lexer error' });
    await expect(check.check('SELECT 1')).resolves.toEqual({ kind: 'ok' });
    await expect(check.check('SELECT 1')).resolves.toEqual({ kind: 'ok' });
    expect(sent(query)).toEqual(["EXPLAIN QUERY TREE\nSELECT 1\n/* grafana_check='true' */"]);
    expect(query.mock.calls[0][0].hideFromInspector).toBe(true);
  });

  it('sends nothing for a statement that is not a query', async () => {
    const { datasource, query } = fakeDatasource(() => of(done));
    await expect(createSqlServerCheck(datasource, 'A', getDefaultTimeRange).check('SHOW TABLES')).resolves.toEqual({
      kind: 'skipped',
      reason: 'not a query',
    });
    expect(query).not.toHaveBeenCalled();
  });

  it('only parses a query that would read data to resolve its names', async () => {
    const { datasource, query } = fakeDatasource(() => of(done));
    await createSqlServerCheck(datasource, 'A', getDefaultTimeRange).check(
      "SELECT * FROM url('http://grafana:3000/api/health', 'JSONEachRow')"
    );
    expect(sent(query)[0].startsWith('EXPLAIN AST\n')).toBe(true);
  });

  it('only parses a query with a scalar subquery', async () => {
    const { datasource, query } = fakeDatasource(() => of(done));
    await createSqlServerCheck(datasource, 'A', getDefaultTimeRange).check('SELECT (SELECT count() FROM t)');
    expect(sent(query)[0].startsWith('EXPLAIN AST\n')).toBe(true);
  });

  it('only parses from then on when the server has no query trees', async () => {
    let answer = failed('code: 48, message: EXPLAIN QUERY TREE is only supported with a new analyzer');
    const { datasource, query } = fakeDatasource(() => of(answer));
    const check = createSqlServerCheck(datasource, 'A', getDefaultTimeRange);
    await expect(check.check('SELECT 1')).resolves.toEqual({ kind: 'skipped', reason: 'no query tree on this server' });
    answer = done;
    await check.check('SELECT 2');
    expect(sent(query).map((sql) => sql.split('\n')[0])).toEqual(['EXPLAIN QUERY TREE', 'EXPLAIN AST']);
  });

  it('limits how often one data source is asked, across editors, and says when to ask again', async () => {
    const { datasource } = fakeDatasource(() => of(done));
    const a = createSqlServerCheck(datasource, 'A', getDefaultTimeRange);
    const b = createSqlServerCheck(datasource, 'B', getDefaultTimeRange);
    const outcomes = [
      await a.check('SELECT 1'),
      await b.check('SELECT 2'),
      await a.check('SELECT 3'),
      await b.check('SELECT 4'),
    ];
    expect(outcomes.map((o) => o.kind)).toEqual(['ok', 'ok', 'ok', 'skipped']);
    expect(outcomes[3]).toEqual({ kind: 'skipped', reason: 'rate limited', retryInMs: 3000 });
    now += 3000;
    await expect(b.check('SELECT 4')).resolves.toEqual({ kind: 'ok' });
  });

  it('pauses after three failures in a row, pauses longer after one more, then resumes', async () => {
    let answer = failed('[timeout] dial tcp 10.255.255.1:9440: i/o timeout');
    const { datasource, query } = fakeDatasource(() => of(answer));
    const check = createSqlServerCheck(datasource, 'A', getDefaultTimeRange);
    for (const sql of ['SELECT 1', 'SELECT 2', 'SELECT 3']) {
      await expect(check.check(sql)).resolves.toMatchObject({ kind: 'unavailable' });
      now += 3000;
    }
    await expect(check.check('SELECT 4')).resolves.toEqual({ kind: 'skipped', reason: 'paused after failures' });
    now += 30000;
    await expect(check.check('SELECT 4')).resolves.toMatchObject({ kind: 'unavailable' });
    now += 30000;
    await expect(check.check('SELECT 5')).resolves.toEqual({ kind: 'skipped', reason: 'paused after failures' });
    now += 30000;
    answer = done;
    await expect(check.check('SELECT 5')).resolves.toEqual({ kind: 'ok' });
    expect(query).toHaveBeenCalledTimes(5);
  });

  it('does not pause on errors that are the query, not the server', async () => {
    const { datasource, query } = fakeDatasource(() =>
      of(failed("code: 181, message: Storage MergeTree doesn't support FINAL"))
    );
    const check = createSqlServerCheck(datasource, 'A', getDefaultTimeRange);
    for (const sql of ['SELECT 1 FINAL', 'SELECT 2 FINAL', 'SELECT 3 FINAL', 'SELECT 4 FINAL']) {
      await check.check(sql);
      now += 3000;
    }
    expect(query).toHaveBeenCalledTimes(4);
  });

  it('gives up on a slow answer and cancels a check that newer text replaced', async () => {
    jest.useFakeTimers({ doNotFake: ['Date'] });
    const { datasource } = fakeDatasource(() => NEVER);
    const check = createSqlServerCheck(datasource, 'A', getDefaultTimeRange);
    const first = check.check('SELECT 1');
    const second = check.check('SELECT 2');
    await expect(first).resolves.toEqual({ kind: 'skipped', reason: 'superseded' });
    jest.advanceTimersByTime(4000);
    await expect(second).resolves.toEqual({ kind: 'unavailable', reason: 'timeout' });
    jest.useRealTimers();
  });
});
