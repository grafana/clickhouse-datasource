import { AdHocVariableFilter } from '@grafana/data';
import { AdHocFilter, aliasFilterNotice, leftOutFiltersNotice } from './adHocFilter';

describe('AdHocManager', () => {
  it('apply ad hoc filter with no inner query and existing WHERE', () => {
    const ahm = new AdHocFilter();
    ahm.setTargetTableFromQuery('SELECT * FROM foo');
    const val = ahm.apply('SELECT stuff FROM foo WHERE col = test', [
      { key: 'key', operator: '=', value: 'val' },
      { key: 'keyNum', operator: '=', value: '123' },
    ] as AdHocVariableFilter[]);
    expect(val).toEqual(
      `SELECT stuff FROM foo WHERE col = test\nsettings additional_table_filters={'foo' : ' key = \\'val\\' AND keyNum = \\'123\\' '}`
    );
  });
  it('apply ad hoc filter with no inner query and no existing WHERE', () => {
    const ahm = new AdHocFilter();
    ahm.setTargetTableFromQuery('SELECT * FROM foo');
    const val = ahm.apply('SELECT stuff FROM foo', [
      { key: 'key', operator: '=', value: 'val' },
      { key: 'keyNum', operator: '=', value: '123' },
    ] as AdHocVariableFilter[]);
    expect(val).toEqual(
      `SELECT stuff FROM foo\nsettings additional_table_filters={'foo' : ' key = \\'val\\' AND keyNum = \\'123\\' '}`
    );
  });
  it('apply ad hoc filter with an inner query without existing WHERE', () => {
    const ahm = new AdHocFilter();
    ahm.setTargetTableFromQuery('SELECT * FROM foo');
    const val = ahm.apply(`SELECT stuff FROM (SELECT * FROM foo) as r , bar GROUP BY s ORDER BY s`, [
      { key: 'key', operator: '=', value: 'val' },
      { key: 'keyNum', operator: '=', value: '123' },
    ] as AdHocVariableFilter[]);
    expect(val).toEqual(
      `SELECT stuff FROM (SELECT * FROM foo) as r , bar GROUP BY s ORDER BY s\nsettings additional_table_filters={'foo' : ' key = \\'val\\' AND keyNum = \\'123\\' '}`
    );
  });
  it('apply ad hoc filter with an inner from query with existing WHERE', () => {
    const ahm = new AdHocFilter();
    ahm.setTargetTableFromQuery('SELECT * FROM foo');
    const val = ahm.apply(`SELECT stuff FROM (SELECT * FROM foo WHERE col = test) as r GROUP BY s ORDER BY s`, [
      { key: 'key', operator: '=', value: 'val' },
      { key: 'keyNum', operator: '=', value: '123' },
    ] as AdHocVariableFilter[]);
    expect(val).toEqual(
      `SELECT stuff FROM (SELECT * FROM foo WHERE col = test) as r GROUP BY s ORDER BY s\nsettings additional_table_filters={'foo' : ' key = \\'val\\' AND keyNum = \\'123\\' '}`
    );
  });
  it('apply ad hoc filter with an inner where query with existing WHERE', () => {
    const ahm = new AdHocFilter();
    ahm.setTargetTableFromQuery('SELECT * FROM foo');
    const val = ahm.apply(
      `SELECT * FROM foo WHERE (name = stuff) AND (name IN ( SELECT * FROM foo WHERE (field = 'hello') GROUP BY name ORDER BY count() DESC LIMIT 10 )) GROUP BY name , time ORDER BY time`,
      [{ key: 'key', operator: '=', value: 'val' }] as AdHocVariableFilter[]
    );
    expect(val).toEqual(
      `SELECT * FROM foo WHERE (name = stuff) AND (name IN ( SELECT * FROM foo WHERE (field = 'hello') GROUP BY name ORDER BY count() DESC LIMIT 10 )) GROUP BY name , time ORDER BY time\nsettings additional_table_filters={'foo' : ' key = \\'val\\' '}`
    );
  });
  it('does not apply ad hoc filter when the target table is not in the query', () => {
    const ahm = new AdHocFilter();
    ahm.setTargetTableFromQuery('SELECT * FROM bar');
    const val = ahm.apply('select stuff FROM foo', [
      { key: 'key', operator: '=', value: 'val' },
    ] as AdHocVariableFilter[]);
    expect(val).toEqual('select stuff FROM foo');
  });
  it('applies ad hoc filter to a query using ClickHouse SAMPLE syntax', () => {
    const ahm = new AdHocFilter();
    // Previously threw in setTargetTableFromQuery because getTable returned ''.
    ahm.setTargetTableFromQuery('SELECT * FROM otel_logs SAMPLE 0.1');
    const val = ahm.apply('SELECT * FROM otel_logs SAMPLE 0.1', [
      { key: 'ServiceName', operator: '=', value: 'cart' },
    ] as AdHocVariableFilter[]);
    expect(val).toEqual(
      `SELECT * FROM otel_logs SAMPLE 0.1\nsettings additional_table_filters={'otel_logs' : ' ServiceName = \\'cart\\' '}`
    );
  });
  it('applies ad hoc filter to a backtick-quoted table name', () => {
    const ahm = new AdHocFilter();
    ahm.setTargetTableFromQuery('SELECT * FROM `my-db`.`my-table`');
    const val = ahm.apply('SELECT * FROM `my-db`.`my-table`', [
      { key: 'key', operator: '=', value: 'val' },
    ] as AdHocVariableFilter[]);
    expect(val).toEqual(
      "SELECT * FROM `my-db`.`my-table`\nsettings additional_table_filters={'my-db.my-table' : ' key = \\'val\\' '}"
    );
  });
  it('applies to a target table name containing regex metacharacters', () => {
    const ahm = new AdHocFilter();
    ahm.setTargetTableFromQuery('SELECT * FROM `a[b`');
    const val = ahm.apply('SELECT * FROM `a[b`', [
      { key: 'key', operator: '=', value: 'val' },
    ] as AdHocVariableFilter[]);
    expect(val).toContain("additional_table_filters={'a[b' :");
  });
  it('apply ad hoc filter when the ad hoc options are from a query with a from inline query', () => {
    const ahm = new AdHocFilter();
    ahm.setTargetTableFromQuery('SELECT * FROM (select * FROM foo) bar');
    const val = ahm.apply('select stuff FROM foo', [
      { key: 'key', operator: '=', value: 'val' },
    ] as AdHocVariableFilter[]);
    expect(val).toEqual(`select stuff FROM foo\nsettings additional_table_filters={'foo' : ' key = \\'val\\' '}`);
  });
  it('apply ad hoc filter when the ad hoc options are from a query with a where inline query', () => {
    const ahm = new AdHocFilter();
    ahm.setTargetTableFromQuery(
      'SELECT * FROM foo where stuff = stuff and (repo in (select * FROM foo)) order by stuff'
    );
    const val = ahm.apply('select stuff FROM foo', [
      { key: 'key', operator: '=', value: 'val' },
    ] as AdHocVariableFilter[]);
    expect(val).toEqual(`select stuff FROM foo\nsettings additional_table_filters={'foo' : ' key = \\'val\\' '}`);
  });
  it('apply ad hoc filter to complex join statement', () => {
    const ahm = new AdHocFilter();
    ahm.setTargetTableFromQuery(
      'SELECT * FROM foo where stuff = stuff and (repo in (select * FROM foo)) order by stuff'
    );
    const val = ahm.apply(
      `SELECT number, letter FROM foo AS x INNER JOIN (SELECT number FROM system.numbers LIMIT 5) AS inner_numbers ON inner_numbers.number = x.number ARRAY JOIN ['a', 'b'] AS letter LIMIT 5`,
      [{ key: 'key', operator: '=', value: 'val' }] as AdHocVariableFilter[]
    );
    expect(val).toEqual(
      `SELECT number, letter FROM foo AS x INNER JOIN (SELECT number FROM system.numbers LIMIT 5) AS inner_numbers ON inner_numbers.number = x.number ARRAY JOIN ['a', 'b'] AS letter LIMIT 5\nsettings additional_table_filters={'foo' : ' key = \\'val\\' '}`
    );
  });
  it('throws an error when the adhoc filter select cannot be parsed', () => {
    const ahm = new AdHocFilter();
    expect(function () {
      ahm.setTargetTableFromQuery('select not sql');
    }).toThrow(new Error('Failed to get table from adhoc query.'));
  });
  it('apply ad hoc filter with same table casing', () => {
    const ahm = new AdHocFilter();
    ahm.setTargetTableFromQuery('SELECT * FROM fooTable');
    const val = ahm.apply('SELECT stuff FROM fooTable', [
      { key: 'key', operator: '=', value: 'val' },
    ] as AdHocVariableFilter[]);
    expect(val).toEqual(
      `SELECT stuff FROM fooTable\nsettings additional_table_filters={'fooTable' : ' key = \\'val\\' '}`
    );
  });
  it('apply ad hoc filter with default schema', () => {
    const ahm = new AdHocFilter();
    ahm.setTargetTableFromQuery('SELECT * FROM default.foo');
    const val = ahm.apply('SELECT stuff FROM default.foo', [
      { key: 'key', operator: '=', value: 'val' },
    ] as AdHocVariableFilter[]);
    expect(val).toEqual(
      `SELECT stuff FROM default.foo\nsettings additional_table_filters={'default.foo' : ' key = \\'val\\' '}`
    );
  });
  it('apply ad hoc filter and does not include the table reference in the selected fields of the function', () => {
    const ahm = new AdHocFilter();
    ahm.setTargetTableFromQuery('SELECT * FROM foo');
    const val = ahm.apply('SELECT foo.stuff FROM foo', [
      { key: 'foo.key', operator: '=', value: 'val' },
    ] as AdHocVariableFilter[]);
    expect(val).toEqual(`SELECT foo.stuff FROM foo\nsettings additional_table_filters={'foo' : ' key = \\'val\\' '}`);
  });

  it('does not let a crafted ad-hoc filter key inject SQL (fails closed)', () => {
    // Ad-hoc keys are attacker-influenceable (URL-settable). A key carrying raw
    // SQL must be emitted as a single (invalid) backtick identifier, not injected
    // into the additional_table_filters predicate — otherwise `OR 1=1 --` would
    // bypass the filter and expose the whole table.
    const ahm = new AdHocFilter();
    const result = ahm.buildFilterString([
      { key: "ServiceName = 'nginx' OR 1=1 --", operator: '=', value: 'x' },
    ] as AdHocVariableFilter[]);
    // The whole crafted key is backtick-quoted (and quote-escaped for the outer
    // string), so ClickHouse reads it as one nonexistent column name.
    expect(result).toContain("`ServiceName = \\'nginx\\' OR 1=1 --`");
    // The pre-fix, un-quoted injection form must not appear.
    expect(result).not.toContain(" ServiceName = 'nginx' OR 1=1");
  });

  it('does not let a crafted ad-hoc filter operator inject SQL', () => {
    // The operator is URL-settable too (`var-filter=key|<op>|value`) and is
    // emitted verbatim, so an operator outside the supported set drops the filter.
    const ahm = new AdHocFilter();
    const result = ahm.buildFilterString([
      { key: 'ServiceName', operator: "= 'x' OR 1=1 OR ServiceName =", value: 'x' },
      { key: 'host', operator: '=', value: 'a' },
    ] as AdHocVariableFilter[]);
    expect(result).toBe(" host = \\'a\\' ");
  });

  it('keeps every supported operator', () => {
    const ahm = new AdHocFilter();
    for (const operator of ['=', '!=', '<', '<=', '>', '>=', '=~', '!~', '=|', '!=|', 'IN', 'NOT IN']) {
      const result = ahm.buildFilterString([{ key: 'col', operator, value: 'x' }] as AdHocVariableFilter[]);
      expect(result).not.toBe('');
    }
  });

  it('does not let a crafted ad-hoc filter condition inject SQL', () => {
    const ahm = new AdHocFilter();
    const result = ahm.buildFilterString([
      { key: 'a', operator: '=', value: 'x', condition: '1=1 OR' },
      { key: 'b', operator: '=', value: 'y', condition: 'or' },
      { key: 'c', operator: '=', value: 'z' },
    ] as AdHocVariableFilter[]);
    expect(result).toBe(" a = \\'x\\' AND b = \\'y\\' OR c = \\'z\\' ");
  });

  it('leaves a plain column key unchanged (no backtick churn)', () => {
    const ahm = new AdHocFilter();
    const result = ahm.buildFilterString([{ key: 'ServiceName', operator: '=', value: 'x' }] as AdHocVariableFilter[]);
    expect(result).toBe(" ServiceName = \\'x\\' ");
  });

  it('quotes a crafted Map column and a crafted key separately', () => {
    // The Map branch emits the column as an identifier and the key as a nested
    // string literal, so both layers have to hold.
    const ahm = new AdHocFilter();
    ahm.setMapColumns(new Set(["labels']) OR 1=1 --"]));
    const result = ahm.buildFilterString([
      { key: "labels']) OR 1=1 --.k", operator: '=', value: 'x' },
    ] as AdHocVariableFilter[]);
    expect(result).toContain('`labels');
    expect(result).not.toMatch(/\)\s*OR 1=1 --\[/);
  });

  it('apply ad hoc filter converts "=~" to "REGEXP"', () => {
    const ahm = new AdHocFilter();
    ahm.setTargetTableFromQuery('SELECT * FROM foo');
    const val = ahm.apply('SELECT stuff FROM foo WHERE col = test', [
      { key: 'key', operator: '=~', value: 'val' },
    ] as AdHocVariableFilter[]);
    expect(val).toEqual(
      `SELECT stuff FROM foo WHERE col = test\nsettings additional_table_filters={'foo' : ' key REGEXP \\'val\\' '}`
    );
  });

  it('apply ad hoc filter converts "!~" to "NOT REGEXP"', () => {
    const ahm = new AdHocFilter();
    ahm.setTargetTableFromQuery('SELECT * FROM foo');
    const val = ahm.apply('SELECT stuff FROM foo WHERE col = test', [
      { key: 'key', operator: '!~', value: 'val' },
    ] as AdHocVariableFilter[]);
    expect(val).toEqual(
      `SELECT stuff FROM foo WHERE col = test\nsettings additional_table_filters={'foo' : ' key NOT REGEXP \\'val\\' '}`
    );
  });

  it('apply ad hoc filter IN operator with string values', () => {
    const ahm = new AdHocFilter();
    ahm.setTargetTableFromQuery('SELECT * FROM foo');
    const val = ahm.apply('SELECT stuff FROM foo WHERE col = test', [
      { key: 'key', operator: 'IN', value: "('val1', 'val2')" },
    ] as AdHocVariableFilter[]);
    expect(val).toEqual(
      `SELECT stuff FROM foo WHERE col = test\nsettings additional_table_filters={'foo' : ' key IN (\\'val1\\', \\'val2\\') '}`
    );
  });

  it('apply ad hoc filter IN operator without parentheses', () => {
    const ahm = new AdHocFilter();
    ahm.setTargetTableFromQuery('SELECT * FROM foo');
    const val = ahm.apply('SELECT stuff FROM foo WHERE col = test', [
      { key: 'key', operator: 'IN', value: "'val1', 'val2'" },
    ] as AdHocVariableFilter[]);
    expect(val).toEqual(
      `SELECT stuff FROM foo WHERE col = test\nsettings additional_table_filters={'foo' : ' key IN (\\'val1\\', \\'val2\\') '}`
    );
  });

  it('apply ad hoc filter IN operator with integer values', () => {
    const ahm = new AdHocFilter();
    ahm.setTargetTableFromQuery('SELECT * FROM foo');
    const val = ahm.apply('SELECT stuff FROM foo WHERE col = test', [
      { key: 'key', operator: 'IN', value: '(1, 2, 3)' },
    ] as AdHocVariableFilter[]);
    // Elements are quoted for safety; ClickHouse coerces quoted numerics.
    expect(val).toEqual(
      `SELECT stuff FROM foo WHERE col = test\nsettings additional_table_filters={'foo' : ' key IN (\\'1\\', \\'2\\', \\'3\\') '}`
    );
  });

  it('apply ad hoc filter to a query using ClickHouse INTERVAL syntax', () => {
    const ahm = new AdHocFilter();
    // The previous pgsql-based parser threw on the unquoted INTERVAL and dropped the filter.
    const sql =
      'SELECT ServiceName, count() c FROM otel.otel_logs WHERE Timestamp >= now() - INTERVAL 1 HOUR GROUP BY ServiceName';
    ahm.setTargetTableFromQuery(sql);
    const val = ahm.apply(sql, [{ key: 'ServiceName', operator: '=', value: 'frontend' }] as AdHocVariableFilter[]);
    expect(val).toEqual(
      `${sql}\nsettings additional_table_filters={'otel.otel_logs' : ' ServiceName = \\'frontend\\' '}`
    );
  });

  it('apply ad hoc filter to a query using a ClickHouse lambda', () => {
    const ahm = new AdHocFilter();
    const sql = 'SELECT count() c FROM events WHERE arrayExists(x -> x > 1, spans)';
    ahm.setTargetTableFromQuery(sql);
    const val = ahm.apply(sql, [{ key: 'kind', operator: '=', value: 'server' }] as AdHocVariableFilter[]);
    expect(val).toEqual(`${sql}\nsettings additional_table_filters={'events' : ' kind = \\'server\\' '}`);
  });

  it('resolves the table per apply() call instead of caching the first panel', () => {
    // One AdHocFilter is shared across a dashboard's panels; each apply() must
    // resolve its own query rather than reuse the first panel's table.
    const ahm = new AdHocFilter();
    const p1 = ahm.apply('SELECT count() FROM default.tbl_a', [
      { key: 'k', operator: '=', value: 'v' },
    ] as AdHocVariableFilter[]);
    const p2 = ahm.apply('SELECT count() FROM default.tbl_b', [
      { key: 'k', operator: '=', value: 'v' },
    ] as AdHocVariableFilter[]);
    expect(p1).toContain("additional_table_filters={'default.tbl_a'");
    expect(p2).toContain("additional_table_filters={'default.tbl_b'");
  });

  it('strips a trailing semicolon but not one inside a string literal', () => {
    const ahm = new AdHocFilter();
    const inLiteral = ahm.apply("SELECT splitByChar(';', col) FROM default.tbl", [
      { key: 'k', operator: '=', value: 'v' },
    ] as AdHocVariableFilter[]);
    expect(inLiteral).toContain("splitByChar(';', col)");
    expect(inLiteral).toContain("additional_table_filters={'default.tbl'");

    const trailing = ahm.apply('SELECT * FROM default.tbl;', [
      { key: 'k', operator: '=', value: 'v' },
    ] as AdHocVariableFilter[]);
    expect(trailing).toContain("default.tbl\nsettings additional_table_filters={'default.tbl'");
    expect(trailing).not.toContain(';\nsettings');
  });

  it('appends the settings clause on a new line after a trailing comment', () => {
    const ahm = new AdHocFilter();
    const val = ahm.apply('SELECT * FROM foo -- note', [
      { key: 'k', operator: '=', value: 'v' },
    ] as AdHocVariableFilter[]);
    expect(val).toContain('-- note\nsettings additional_table_filters=');
  });

  // The `;` and whatever follows it are removed, so the settings clause is not a
  // second statement, which ClickHouse rejects as "Multi-statements".
  it.each([
    ['a line comment', 'SELECT count() FROM default.tbl; -- note'],
    ['a block comment', 'SELECT count() FROM default.tbl; /* note */'],
    ['several line comments', 'SELECT count() FROM default.tbl;\n-- a\n-- b'],
    ['a # comment', 'SELECT count() FROM default.tbl; # note'],
    ['a second semicolon', 'SELECT count() FROM default.tbl;;'],
    ['a byte order mark', 'SELECT count() FROM default.tbl;\uFEFF'],
  ])('strips a trailing semicolon followed by %s', (_label, sql) => {
    const ahm = new AdHocFilter();
    const val = ahm.apply(sql, [{ key: 'k', operator: '=', value: 'v' }] as AdHocVariableFilter[]);
    expect(val).toEqual(
      `SELECT count() FROM default.tbl\nsettings additional_table_filters={'default.tbl' : ' k = \\'v\\' '}`
    );
  });

  it.each([
    ['inside a string literal', "SELECT '; -- x' AS a FROM default.tbl"],
    ['inside a line comment', 'SELECT count() FROM default.tbl -- note;'],
    [
      'followed by a dash-ruler comment and another statement',
      `SELECT count() FROM default.tbl;\n${'-'.repeat(40)}\nSELECT 1`,
    ],
  ])('keeps a semicolon %s', (_label, sql) => {
    const ahm = new AdHocFilter();
    const val = ahm.apply(sql, [{ key: 'k', operator: '=', value: 'v' }] as AdHocVariableFilter[]);
    expect(val).toEqual(`${sql}\nsettings additional_table_filters={'default.tbl' : ' k = \\'v\\' '}`);
  });

  it('applies to a query that selects from a CTE, keyed on the underlying table', () => {
    const ahm = new AdHocFilter();
    const sql = 'WITH lookup AS (SELECT id, name FROM dim_services) SELECT * FROM lookup';
    const val = ahm.apply(sql, [{ key: 'name', operator: '=', value: 'cart' }] as AdHocVariableFilter[]);
    expect(val).toContain("additional_table_filters={'dim_services' : ' name = \\'cart\\' '}");
  });

  it('applies to a spaced-dot table name (a parsed target is not re-checked)', () => {
    const ahm = new AdHocFilter();
    const val = ahm.apply('SELECT count() FROM default . otel_logs', [
      { key: 'k', operator: '=', value: 'v' },
    ] as AdHocVariableFilter[]);
    expect(val).toContain("additional_table_filters={'default.otel_logs' :");
  });

  it('escapes each IN element so a crafted value cannot break out of the filter', () => {
    const ahm = new AdHocFilter();
    const result = ahm.buildFilterString([
      { key: 'k', operator: 'IN', value: '1) OR 1=1 OR ServiceName IN (1' },
    ] as AdHocVariableFilter[]);
    // The whole payload becomes a single quoted literal element, not injected SQL.
    expect(result).toContain("k IN (\\'1) OR 1=1 OR ServiceName IN (1\\')");
    // The unquoted injected form (which the old single-layer escaping produced) is gone.
    expect(result).not.toContain('IN (1) OR 1=1');
  });

  it('builds the IN list from the structured values array and escapes each element', () => {
    const ahm = new AdHocFilter();
    const result = ahm.buildFilterString([
      { key: 'k', operator: 'IN', value: 'ignored', values: ["a'b", 'c'] },
    ] as AdHocVariableFilter[]);
    expect(result).toBe(" k IN (\\'a\\\\\\'b\\', \\'c\\') ");
  });

  it('renders an empty IN list as (NULL) so the SQL stays valid', () => {
    // ClickHouse rejects `IN ()`, and nothing else pins this spelling.
    const ahm = new AdHocFilter();
    expect(ahm.buildFilterString([{ key: 'k', operator: 'IN', value: '', values: [] }] as AdHocVariableFilter[])).toBe(
      ' k IN (NULL) '
    );
    expect(
      ahm.buildFilterString([{ key: 'k', operator: 'NOT IN', value: '', values: [] }] as AdHocVariableFilter[])
    ).toBe(' k NOT IN (NULL) ');
  });

  it('handles NOT IN with per-element escaping', () => {
    const ahm = new AdHocFilter();
    const result = ahm.buildFilterString([
      { key: 'k', operator: 'NOT IN', value: 'ignored', values: ['x', 'y'] },
    ] as AdHocVariableFilter[]);
    expect(result).toBe(" k NOT IN (\\'x\\', \\'y\\') ");
  });

  it('maps "=|" (equals any of multiple values) to IN, same as the IN operator', () => {
    // grafana/scenes' multi-value ad-hoc operator sends this literal symbol
    // with a `values` array, not the string 'IN'.
    const ahm = new AdHocFilter();
    const result = ahm.buildFilterString([
      { key: 'k', operator: '=|', value: 'ignored', values: ['a', 'b'] },
    ] as AdHocVariableFilter[]);
    expect(result).toBe(" k IN (\\'a\\', \\'b\\') ");
  });

  it('maps "!=|" (not equal any of multiple values) to NOT IN, same as the NOT IN operator', () => {
    const ahm = new AdHocFilter();
    const result = ahm.buildFilterString([
      { key: 'k', operator: '!=|', value: 'ignored', values: ['a', 'b'] },
    ] as AdHocVariableFilter[]);
    expect(result).toBe(" k NOT IN (\\'a\\', \\'b\\') ");
  });

  it('renders an empty "=|" / "!=|" list as (NULL) so the SQL stays valid', () => {
    const ahm = new AdHocFilter();
    expect(ahm.buildFilterString([{ key: 'k', operator: '=|', value: '', values: [] }] as AdHocVariableFilter[])).toBe(
      ' k IN (NULL) '
    );
    expect(ahm.buildFilterString([{ key: 'k', operator: '!=|', value: '', values: [] }] as AdHocVariableFilter[])).toBe(
      ' k NOT IN (NULL) '
    );
  });

  it('escapes each "=|" element so a crafted value cannot break out of the filter', () => {
    const ahm = new AdHocFilter();
    const result = ahm.buildFilterString([
      { key: 'k', operator: '=|', value: 'ignored', values: ["a'b", 'c'] },
    ] as AdHocVariableFilter[]);
    expect(result).toBe(" k IN (\\'a\\\\\\'b\\', \\'c\\') ");
  });

  it('splits an IN value string on commas outside quotes (comma inside a value stays intact)', () => {
    // grafana/scenes leaves `values` undefined for IN, so real IN filters take
    // the string-parsing path; a value containing a comma must not be torn apart.
    const ahm = new AdHocFilter();
    const result = ahm.buildFilterString([
      { key: 'k', operator: 'IN', value: "'gzip, deflate','identity'" },
    ] as AdHocVariableFilter[]);
    expect(result).toBe(" k IN (\\'gzip, deflate\\', \\'identity\\') ");
  });

  it('escapes quotes in IN elements taken from the value string (no values array)', () => {
    // Pins the escaping on the parseInListItems path — a mutant that escapes
    // only the `values` array elements would leave this quote un-escaped.
    const ahm = new AdHocFilter();
    const result = ahm.buildFilterString([{ key: 'k', operator: 'IN', value: "a'b" }] as AdHocVariableFilter[]);
    expect(result).toBe(" k IN (\\'a\\\\\\'b\\') ");
    expect(result).not.toContain("a'b");
  });

  it('does not apply an adhoc filter without "operator"', () => {
    const ahm = new AdHocFilter();
    ahm.setTargetTableFromQuery('SELECT * FROM foo');
    const val = ahm.apply('SELECT foo.stuff FROM foo', [
      // @ts-expect-error
      { key: 'foo.key', operator: undefined, value: 'val' },
    ]);
    expect(val).toEqual(`SELECT foo.stuff FROM foo`);
  });

  it('does not apply an adhoc filter without "value"', () => {
    const ahm = new AdHocFilter();
    ahm.setTargetTableFromQuery('SELECT * FROM foo');
    const val = ahm.apply('SELECT foo.stuff FROM foo', [
      // @ts-expect-error
      { key: 'foo.key', operator: '=', value: undefined },
    ]);
    expect(val).toEqual(`SELECT foo.stuff FROM foo`);
  });

  it('does not apply an adhoc filter without "key"', () => {
    const ahm = new AdHocFilter();
    ahm.setTargetTableFromQuery('SELECT * FROM foo');
    const val = ahm.apply('SELECT foo.stuff FROM foo', [
      // @ts-expect-error
      { key: undefined, operator: '=', value: 'val' },
    ]);
    expect(val).toEqual(`SELECT foo.stuff FROM foo`);
  });

  it('log a malformed filter', () => {
    const warn = jest.spyOn(console, 'warn');
    const value = { key: 'foo.key', operator: '=', value: undefined };
    const ahm = new AdHocFilter();
    ahm.setTargetTableFromQuery('SELECT * FROM foo');
    ahm.apply('SELECT foo.stuff FROM foo', [
      // @ts-expect-error
      value,
    ]);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledWith('Invalid adhoc filter will be ignored:', value);
  });

  it('apply ad hoc filter with no set table', () => {
    const ahm = new AdHocFilter();
    const val = ahm.apply('SELECT stuff FROM foo', [
      { key: 'key', operator: '=', value: 'val' },
    ] as AdHocVariableFilter[]);
    expect(val).toEqual(`SELECT stuff FROM foo\nsettings additional_table_filters={'foo' : ' key = \\'val\\' '}`);
  });

  it('converts arrayElement with single quotes', () => {
    const ahm = new AdHocFilter();
    const result = ahm.apply('SELECT * FROM foo', [
      { key: "arrayElement(ResourceAttributes, 'cloud.region')", operator: '=', value: 'test' },
    ] as AdHocVariableFilter[]);
    expect(result).toContain("ResourceAttributes[\\'cloud.region\\']");
  });

  it('converts Map column filter to proper filter syntax', () => {
    const ahm = new AdHocFilter();
    const result = ahm.apply(
      'SELECT * FROM foo',
      [{ key: 'ResourceAttributes.cloud.region', operator: '=', value: 'test' }] as AdHocVariableFilter[],
      false
    );
    expect(result).toContain("ResourceAttributes[\\\'cloud.region\\\']");
  });
  it('converts JSON column filter to proper filter syntax', () => {
    const ahm = new AdHocFilter();
    const result = ahm.apply(
      'SELECT * FROM foo',
      [{ key: 'ResourceAttributes.cloud.region', operator: '=', value: 'test' }] as AdHocVariableFilter[],
      true
    );
    // useJSON forces JSON dot-access on the default OTel column, cast to
    // Nullable(String) — an uncast Dynamic sub-path reads back all-null.
    expect(result).toContain('ResourceAttributes.`cloud`.`region`::Nullable(String)');
  });

  describe('buildFilterString', () => {
    it('builds filter string with single filter', () => {
      const ahm = new AdHocFilter();
      const result = ahm.buildFilterString([{ key: 'key', operator: '=', value: 'val' }] as AdHocVariableFilter[]);
      expect(result).toEqual(" key = \\'val\\' ");
    });

    it('builds filter string with multiple filters', () => {
      const ahm = new AdHocFilter();
      const result = ahm.buildFilterString([
        { key: 'key', operator: '=', value: 'val' },
        { key: 'keyNum', operator: '=', value: '123' },
      ] as AdHocVariableFilter[]);
      expect(result).toEqual(" key = \\'val\\' AND keyNum = \\'123\\' ");
    });

    it('returns empty string with no filters', () => {
      const ahm = new AdHocFilter();
      const result = ahm.buildFilterString([]);
      expect(result).toEqual('');
    });

    it('builds filter string with regex operators', () => {
      const ahm = new AdHocFilter();
      const result = ahm.buildFilterString([{ key: 'key', operator: '=~', value: 'val' }] as AdHocVariableFilter[]);
      expect(result).toEqual(" key REGEXP \\'val\\' ");
    });

    it('builds filter string with negated regex operator', () => {
      const ahm = new AdHocFilter();
      const result = ahm.buildFilterString([{ key: 'key', operator: '!~', value: 'val' }] as AdHocVariableFilter[]);
      expect(result).toEqual(" key NOT REGEXP \\'val\\' ");
    });

    it('two-layer escapes a backslash in a regex value so the pattern reaches ClickHouse literally', () => {
      // `=~` rides the scalar value branch; a `\d+` pattern must survive both the
      // outer additional_table_filters string and the inner literal so the regex
      // engine receives `\d+`. Verified live: this form matches the same rows as
      // an inline `REGEXP '\d+'`.
      const ahm = new AdHocFilter();
      const result = ahm.buildFilterString([{ key: 'k', operator: '=~', value: '\\d+' }] as AdHocVariableFilter[]);
      expect(result).toBe(" k REGEXP \\'\\\\\\\\d+\\' ");
    });

    it('escapes backslashes in scalar filter values', () => {
      const ahm = new AdHocFilter();
      const result = ahm.buildFilterString([{ key: 'k', operator: '=', value: 'a\\b' }] as AdHocVariableFilter[]);
      expect(result).toBe(" k = \\'a\\\\\\\\b\\' ");
    });

    it('escapes single quotes in filter values so they cannot break out of the filter string', () => {
      const ahm = new AdHocFilter();
      const result = ahm.buildFilterString([{ key: 'k', operator: '=', value: "x'" }] as AdHocVariableFilter[]);
      expect(result).toBe(" k = \\'x\\\\\\'\\' ");
    });

    it('builds filter string with IN operator', () => {
      const ahm = new AdHocFilter();
      const result = ahm.buildFilterString([
        { key: 'key', operator: 'IN', value: "'val1', 'val2'" },
      ] as AdHocVariableFilter[]);
      expect(result).toEqual(" key IN (\\'val1\\', \\'val2\\') ");
    });

    it('ignores invalid filters', () => {
      const ahm = new AdHocFilter();
      const result = ahm.buildFilterString([
        { key: 'key', operator: '=', value: 'val' },
        { key: '', operator: '=', value: 'val' } as any,
        { key: 'key2', operator: '=', value: 'val2' },
      ] as AdHocVariableFilter[]);
      expect(result).toEqual(" key = \\'val\\' AND key2 = \\'val2\\' ");
    });
  });
  it('should apply ad hoc filter with . in column name', () => {
    const ahm = new AdHocFilter();
    const val = ahm.apply('SELECT stuff FROM foo', [
      { key: 'foo.key.key2', operator: '=', value: 'val' },
    ] as AdHocVariableFilter[]);
    expect(val).toEqual(`SELECT stuff FROM foo\nsettings additional_table_filters={'foo' : ' key.key2 = \\'val\\' '}`);
  });

  describe('schema-driven Map column detection (#1434)', () => {
    it('rewrites dotted key access for user-registered Map columns (hideTableName)', () => {
      // Mirrors the hideTableNameInAdhocFilters=true path: UI emits `col.key`
      // with no table prefix. Without schema info, the default allowlist only
      // covers OTel names; the setter extends it.
      const ahm = new AdHocFilter();
      ahm.setMapColumns(new Set(['custom_tags']));
      const val = ahm.apply('SELECT * FROM foo', [
        { key: 'custom_tags.region', operator: '=', value: 'eu' },
      ] as AdHocVariableFilter[]);
      expect(val).toContain("custom_tags[\\'region\\']");
    });

    it('rewrites dotted key access for user-registered Map columns (table-prefixed)', () => {
      const ahm = new AdHocFilter();
      ahm.setMapColumns(new Set(['custom_tags']));
      const val = ahm.apply('SELECT * FROM foo', [
        { key: 'foo.custom_tags.region', operator: '=', value: 'eu' },
      ] as AdHocVariableFilter[]);
      expect(val).toContain("custom_tags[\\'region\\']");
    });

    it('leaves non-Map dotted keys alone (strip table prefix only)', () => {
      const ahm = new AdHocFilter();
      ahm.setMapColumns(new Set(['custom_tags']));
      const val = ahm.apply('SELECT * FROM foo', [
        { key: 'foo.plain_col', operator: '=', value: 'x' },
      ] as AdHocVariableFilter[]);
      // plain_col is not a Map → fall through to the existing table-prefix
      // strip behavior.
      expect(val).toContain(" plain_col = \\'x\\' ");
    });

    it('back-compat: OTel map columns still work without an explicit setMapColumns call', () => {
      const ahm = new AdHocFilter();
      // No setMapColumns — the default set ships with the OTel names so
      // behavior does not regress for existing users.
      const val = ahm.apply('SELECT * FROM foo', [
        { key: 'ResourceAttributes.http.method', operator: '=', value: 'GET' },
      ] as AdHocVariableFilter[]);
      expect(val).toContain("ResourceAttributes[\\'http.method\\']");
    });

    it('setMapColumns preserves the OTel defaults (additive, not replacing)', () => {
      const ahm = new AdHocFilter();
      ahm.setMapColumns(new Set(['custom_tags']));
      expect(ahm.getMapColumns().has('custom_tags')).toBe(true);
      expect(ahm.getMapColumns().has('LogAttributes')).toBe(true);
      expect(ahm.getMapColumns().has('ResourceAttributes')).toBe(true);
    });

    it('escapes single quotes and backslashes in Map keys (two-layer SQL embedding)', () => {
      // A Map key containing `'` must survive both the inner bracket-access
      // string literal and the outer additional_table_filters string. Without
      // escaping, `'` would close the outer string early and produce invalid
      // SQL (or worse, allow injection through a crafted key).
      const ahm = new AdHocFilter();
      ahm.setMapColumns(new Set(['labels']));
      const val = ahm.apply('SELECT * FROM foo', [
        { key: "labels.a'b", operator: '=', value: 'x' },
      ] as AdHocVariableFilter[]);
      // Outer-string bytes for `a'b` are `a\\\'b` (raw `\\\'` is the
      // two-level escape of `'`). The surrounding `\\\\'` brackets remain
      // the existing outer-escaped quote.
      expect(val).toContain("labels[\\'a\\\\\\'b\\']");
    });

    it('escapes backslashes in Map keys', () => {
      const ahm = new AdHocFilter();
      ahm.setMapColumns(new Set(['labels']));
      const val = ahm.apply('SELECT * FROM foo', [
        { key: 'labels.a\\b', operator: '=', value: 'x' },
      ] as AdHocVariableFilter[]);
      expect(val).toContain("labels[\\'a\\\\\\\\b\\']");
    });
  });

  describe('self-describing bracketed Map keys (#2043)', () => {
    it('renders a bracketed key without any setMapColumns call (table-prefixed)', () => {
      // Saved filters must apply on a fresh dashboard load, before
      // getTagKeys has run, because the key itself carries the Map access.
      const ahm = new AdHocFilter();
      const val = ahm.apply('SELECT * FROM events', [
        { key: "events.metadata['region']", operator: '=', value: 'eu' },
      ] as AdHocVariableFilter[]);
      expect(val).toContain("metadata[\\'region\\'] = \\'eu\\'");
    });

    it('renders a bracketed key without any setMapColumns call (hideTableName)', () => {
      const ahm = new AdHocFilter();
      const val = ahm.apply('SELECT * FROM events', [
        { key: "metadata['region']", operator: '=', value: 'eu' },
      ] as AdHocVariableFilter[]);
      expect(val).toContain("metadata[\\'region\\'] = \\'eu\\'");
    });

    it('renders a bracketed key whose map key contains dots', () => {
      const ahm = new AdHocFilter();
      const val = ahm.apply('SELECT * FROM events', [
        { key: "events.labels['http.method']", operator: '=', value: 'GET' },
      ] as AdHocVariableFilter[]);
      expect(val).toContain("labels[\\'http.method\\'] = \\'GET\\'");
    });

    it('re-escapes quotes from the minted string-literal body for the outer filter string', () => {
      // getTagKeys mints `labels['weird\'key']` for the raw map key
      // `weird'key`. The outer additional_table_filters embedding needs the
      // same two-layer escape as the legacy dotted form.
      const ahm = new AdHocFilter();
      const val = ahm.apply('SELECT * FROM events', [
        { key: "events.labels['weird\\'key']", operator: '=', value: 'x' },
      ] as AdHocVariableFilter[]);
      expect(val).toContain("labels[\\'weird\\\\\\'key\\']");
    });

    it('renders a bracketed key as dot access when useJSON is set', () => {
      const ahm = new AdHocFilter();
      const val = ahm.apply(
        'SELECT * FROM events',
        [{ key: "events.metadata['region']", operator: '=', value: 'eu' }] as AdHocVariableFilter[],
        true
      );
      expect(val).toContain("metadata.`region`::Nullable(String) = \\'eu\\'");
    });

    it('legacy dotted keys still render via the registered Map-column set', () => {
      // Already-saved dashboards persist the dotted form; it must keep
      // working when getTagKeys has populated the column set.
      const ahm = new AdHocFilter();
      ahm.setMapColumns(new Set(['metadata']));
      const val = ahm.apply('SELECT * FROM events', [
        { key: 'events.metadata.region', operator: '=', value: 'eu' },
      ] as AdHocVariableFilter[]);
      expect(val).toContain("metadata[\\'region\\'] = \\'eu\\'");
    });
  });

  describe('self-describing JSON keys (#2094)', () => {
    // getTagKeys mints JSON sub-paths in a backtick form (`col.`seg`.`seg``).
    // escapeKey renders them cast to Nullable(String) with NO column cache, so
    // a saved JSON filter applies correctly on a fresh dashboard load.
    it('renders a minted JSON key statelessly (no setMapColumns/setJSONColumns)', () => {
      const ahm = new AdHocFilter();
      const val = ahm.apply('SELECT * FROM otel_logs', [
        { key: 'otel_logs.ResourceAttributes.`k8s`.`pod`.`name`', operator: '=', value: 'api' },
      ] as AdHocVariableFilter[]);
      expect(val).toContain("ResourceAttributes.`k8s`.`pod`.`name`::Nullable(String) = \\'api\\'");
    });

    it('renders a single-segment minted JSON key with hideTableName-style key', () => {
      const ahm = new AdHocFilter();
      const val = ahm.apply('SELECT * FROM otel_logs', [
        { key: 'ResourceAttributes.`level`', operator: '=', value: 'error' },
      ] as AdHocVariableFilter[]);
      expect(val).toContain("ResourceAttributes.`level`::Nullable(String) = \\'error\\'");
    });

    it('escapes a quote in a JSON path segment for the outer filter string', () => {
      // The rendered access is embedded inside the single-quoted
      // additional_table_filters string, so a `'` in a path segment must be
      // escaped over the whole expression — otherwise it breaks the string.
      // Pins the outer-escape layer (buildJSONAccessForOuterFilter); an empty
      // implementation would emit the un-escaped `` `a'b` `` form and fail here.
      const ahm = new AdHocFilter();
      const val = ahm.apply('SELECT * FROM otel_logs', [
        { key: "otel_logs.ResourceAttributes.`a'b`", operator: '=', value: 'v' },
      ] as AdHocVariableFilter[]);
      expect(val).toContain("ResourceAttributes.`a\\'b`::Nullable(String)");
      expect(val).not.toContain("`a'b`");
    });
  });
  describe('keys that are aliases, and columns a table does not have', () => {
    // The panels a dashboard "Filter for value" click reaches: a SQL logs panel that aliases
    // columns the way the docs recommend, and a traces panel on another table.
    const LOGS_SQL =
      "SELECT Timestamp AS timestamp, Body AS body, SeverityText AS level, ServiceName, ResourceAttributes['k8s.pod.name'] AS pod, LogAttributes FROM otel.otel_logs WHERE ServiceName = 'cart'";
    const TRACES_SQL = 'SELECT ServiceName, count() AS spans FROM otel.otel_traces GROUP BY ServiceName';
    const LOGS_COLUMNS = [
      'Timestamp',
      'TraceId',
      'SeverityText',
      'ServiceName',
      'Body',
      'ResourceAttributes',
      'LogAttributes',
    ];
    const TRACES_COLUMNS = [
      'Timestamp',
      'TraceId',
      'ServiceName',
      'Duration',
      'ResourceAttributes',
      'SpanAttributes',
      'Events.Name',
    ];
    const level = { key: 'level', operator: '=', value: 'info' } as AdHocVariableFilter;
    const eventName = { key: 'LogAttributes.event.name', operator: '=', value: 'proxy.access' } as AdHocVariableFilter;
    const service = { key: 'ServiceName', operator: '=', value: 'cart' } as AdHocVariableFilter;

    const withColumns = () => {
      const ahm = new AdHocFilter();
      ahm.setTableColumns('otel.otel_logs', LOGS_COLUMNS);
      ahm.setTableColumns('otel.otel_traces', TRACES_COLUMNS);
      return ahm;
    };

    it('leaves out the filters whose column the table does not have', () => {
      const ahm = withColumns();
      const bracketed = {
        key: "LogAttributes['event.name']",
        operator: '=',
        value: 'proxy.access',
      } as AdHocVariableFilter;
      expect(ahm.apply(TRACES_SQL, [level, eventName, bracketed])).toEqual(TRACES_SQL);
      expect(ahm.apply(TRACES_SQL, [level, service, eventName])).toEqual(
        `${TRACES_SQL}\nsettings additional_table_filters={'otel.otel_traces' : ' ServiceName = \\'cart\\' '}`
      );
    });

    it('filters the aliased column for a key that is an alias in the SELECT', () => {
      expect(withColumns().apply(LOGS_SQL, [level, service, eventName])).toEqual(
        `${LOGS_SQL}\nsettings additional_table_filters={'otel.otel_logs' : ' SeverityText = \\'info\\' AND ServiceName = \\'cart\\' AND LogAttributes[\\'event.name\\'] = \\'proxy.access\\' '}`
      );
      expect(new AdHocFilter().apply(LOGS_SQL, [level])).toEqual(
        `${LOGS_SQL}\nsettings additional_table_filters={'otel.otel_logs' : ' SeverityText = \\'info\\' '}`
      );
    });

    it('filters the aliased Map value', () => {
      const val = new AdHocFilter().apply(LOGS_SQL, [
        { key: 'pod', operator: '=', value: 'cart-1' },
      ] as AdHocVariableFilter[]);
      expect(val).toContain(
        "additional_table_filters={'otel.otel_logs' : ' ResourceAttributes[\\'k8s.pod.name\\'] = \\'cart-1\\' '}"
      );
    });

    it('wraps an aliased expression in parentheses and escapes its quotes', () => {
      const sql =
        "SELECT lower(SeverityText) AS level, if(SeverityNumber > 16, 'error', 'other') AS kind FROM otel_logs";
      const val = new AdHocFilter().apply(sql, [
        level,
        { key: 'kind', operator: '!=', value: 'error' },
      ] as AdHocVariableFilter[]);
      expect(val).toContain(
        "' (lower(SeverityText)) = \\'info\\' AND (if(SeverityNumber > 16, \\'error\\', \\'other\\')) != \\'error\\' '"
      );
    });

    it('drops the FROM alias from the aliased expression', () => {
      const val = new AdHocFilter().apply('SELECT l.SeverityText AS level FROM otel.otel_logs AS l', [level]);
      expect(val).toContain("additional_table_filters={'otel.otel_logs' : ' SeverityText = \\'info\\' '}");
    });

    it('keeps filtering the column for a key that aliases an aggregate', () => {
      // The Traces Explorer's Trace Search Results selects max(Duration) AS Duration.
      const sql = 'SELECT TraceId, max(Duration) AS Duration FROM otel_traces GROUP BY TraceId';
      const val = new AdHocFilter().apply(sql, [
        { key: 'Duration', operator: '>', value: '1000' },
      ] as AdHocVariableFilter[]);
      expect(val).toContain("additional_table_filters={'otel_traces' : ' Duration > \\'1000\\' '}");
    });

    it('reads aliases only from a SELECT that reads the table itself', () => {
      // The outer SELECT reads a subquery, so its `level` is not a column of otel_logs.
      const sql = 'SELECT level FROM (SELECT SeverityText AS level FROM otel.otel_logs)';
      expect(new AdHocFilter().apply(sql, [level])).toContain("' level = \\'info\\' '");
      expect(withColumns().apply(sql, [level])).toEqual(sql);
    });

    it('keeps a filter on a Map key, a Nested column or a path into a column the table has', () => {
      const val = withColumns().apply(TRACES_SQL, [
        { key: 'ResourceAttributes.k8s.pod.name', operator: '=', value: 'cart-1' },
        { key: 'otel_traces.Events.Name', operator: '=', value: 'exception' },
        { key: 'otel_traces.SpanAttributes.http.method', operator: '=', value: 'GET' },
      ] as AdHocVariableFilter[]);
      expect(val).toContain(
        "' ResourceAttributes[\\'k8s.pod.name\\'] = \\'cart-1\\' AND Events.Name = \\'exception\\' AND SpanAttributes.http.method = \\'GET\\' '"
      );
    });

    it('applies every filter to a table whose columns are not known', () => {
      expect(new AdHocFilter().apply(TRACES_SQL, [level, eventName])).toContain(
        "additional_table_filters={'otel.otel_traces' : ' level = \\'info\\' AND LogAttributes[\\'event.name\\'] = \\'proxy.access\\' '}"
      );
    });

    it('checks the columns of the table under a CTE', () => {
      const sql = 'WITH spans AS (SELECT * FROM otel.otel_traces) SELECT ServiceName FROM spans';
      expect(withColumns().apply(sql, [level, service])).toEqual(
        `${sql}\nsettings additional_table_filters={'otel.otel_traces' : ' ServiceName = \\'cart\\' '}`
      );
    });

    it('still scopes a table-qualified key to the table it names', () => {
      const qualified = { key: 'otel_logs.ServiceName', operator: '=', value: 'cart' } as AdHocVariableFilter;
      const ahm = withColumns();
      expect(ahm.apply(TRACES_SQL, [qualified])).toEqual(TRACES_SQL);
      expect(ahm.apply(LOGS_SQL, [qualified])).toContain("' ServiceName = \\'cart\\' '");
    });

    it('checks the columns of an explicit tag-source target', () => {
      const ahm = withColumns();
      ahm.setTargetTableFromQuery('SELECT * FROM otel.otel_traces');
      const sql = 'SELECT * FROM otel.otel_traces WHERE Duration > 0';
      expect(ahm.apply(sql, [level, service])).toEqual(
        `${sql}\nsettings additional_table_filters={'otel.otel_traces' : ' ServiceName = \\'cart\\' '}`
      );
    });

    it('buildFilterString leaves out a column the target table does not have', () => {
      expect(withColumns().buildFilterString([level, service], false, 'otel.otel_traces')).toEqual(
        " ServiceName = \\'cart\\' "
      );
      expect(withColumns().buildFilterString([level, service])).toEqual(
        " level = \\'info\\' AND ServiceName = \\'cart\\' "
      );
    });

    it('reads a dotted column name whole when keys carry no table name', () => {
      const ahm = new AdHocFilter();
      ahm.setTableColumns('otel_logs', ['Timestamp', '__otel_materialized_k8s.cluster.name', 'ResourceAttributes']);
      const cluster = {
        key: '__otel_materialized_k8s.cluster.name',
        operator: '=',
        value: 'prod',
      } as AdHocVariableFilter;
      const zone = { key: 'k8s.cluster.zone', operator: '=', value: 'a' } as AdHocVariableFilter;

      expect(ahm.applicability('SELECT * FROM otel_logs', [cluster, zone], false, false)).toEqual([
        { applies: true },
        { applies: false, reason: 'otel_logs has no column k8s.cluster.zone.' },
      ]);
      expect(ahm.apply('SELECT * FROM otel_logs', [cluster, zone], false, false)).toContain(
        "additional_table_filters={'otel_logs' : ' __otel_materialized_k8s.cluster.name = \\'prod\\' '}"
      );
    });

    it('reads a dotted Map or JSON column name whole when keys carry no table name', () => {
      const ahm = new AdHocFilter();
      ahm.setTableColumns('logs', ['Timestamp', 'pod.attrs', 'k8s.attrs']);
      const mapKey = { key: "pod.attrs['app']", operator: '=', value: 'cart' } as AdHocVariableFilter;
      const jsonKey = { key: 'k8s.attrs.`app`.`name`', operator: '=', value: 'cart' } as AdHocVariableFilter;

      expect(ahm.applicability('SELECT * FROM logs', [mapKey, jsonKey], false, false)).toEqual([
        { applies: true },
        { applies: true },
      ]);
    });

    describe('applicability', () => {
      it('tells which filters apply to a query and why the others do not', () => {
        const ahm = withColumns();
        const otherTable = { key: 'otel_logs.Body', operator: '=', value: 'x' } as AdHocVariableFilter;
        const incomplete = { key: 'ServiceName', operator: '=' } as AdHocVariableFilter;
        expect(ahm.applicability(TRACES_SQL, [level, service, eventName, otherTable, incomplete])).toEqual([
          { applies: false, reason: 'otel.otel_traces has no column level.' },
          { applies: true },
          { applies: false, reason: 'otel.otel_traces has no column LogAttributes.' },
          { applies: false, reason: 'The filter is for table otel_logs, and the query reads otel.otel_traces.' },
          { applies: false, reason: 'The filter is incomplete or uses an unsupported operator.' },
        ]);
        expect(ahm.applicability(LOGS_SQL, [level, eventName])).toEqual([{ applies: true }, { applies: true }]);
      });

      it('explains an aggregate alias that is not a column', () => {
        const sql = 'SELECT ServiceName, count() AS spans FROM otel.otel_traces GROUP BY ServiceName';
        expect(
          withColumns().applicability(sql, [{ key: 'spans', operator: '>', value: '1' } as AdHocVariableFilter])
        ).toEqual([
          {
            applies: false,
            reason:
              'In the query spans is an aggregate or another expression a table filter cannot test, and otel.otel_traces has no column spans.',
          },
        ]);
      });

      it('leaves every filter out of a query without a single table', () => {
        const sql = 'SELECT ServiceName FROM otel.otel_logs UNION ALL SELECT ServiceName FROM otel.otel_traces';
        expect(withColumns().applicability(sql, [service])).toEqual([
          { applies: false, reason: 'The query does not read a single table, so ad hoc filters are not added to it.' },
        ]);
      });
    });

    describe('leftOutFiltersNotice', () => {
      it('names the filter left out and why', () => {
        expect(leftOutFiltersNotice([level, service], withColumns().applicability(TRACES_SQL, [level, service]))).toBe(
          'Filter "level = info" isn\'t applied here: otel.otel_traces has no column level.'
        );
      });

      it('gives each reason its own sentence', () => {
        const filters = [level, service, eventName];
        expect(leftOutFiltersNotice(filters, withColumns().applicability(TRACES_SQL, filters))).toBe(
          'Filter "level = info" isn\'t applied here: otel.otel_traces has no column level. Filter "LogAttributes.event.name = proxy.access" isn\'t applied here: otel.otel_traces has no column LogAttributes.'
        );
      });

      it('lists the filters that share a reason together', () => {
        const sql = 'SELECT ServiceName FROM otel.otel_logs UNION ALL SELECT ServiceName FROM otel.otel_traces';
        const multi = { key: 'level', operator: '=|', value: '', values: ['info', 'warn'] } as AdHocVariableFilter;
        const filters = [multi, service, eventName];
        expect(leftOutFiltersNotice(filters, withColumns().applicability(sql, filters))).toBe(
          'Filters "level =| info, warn", "ServiceName = cart" and "LogAttributes.event.name = proxy.access" aren\'t applied here: the query does not read a single table, so ad hoc filters are not added to it.'
        );
      });

      it('has no notice for a query that takes every filter', () => {
        expect(leftOutFiltersNotice([service], withColumns().applicability(TRACES_SQL, [service]))).toBeUndefined();
      });
    });

    describe('an alias whose expression a filter on the table cannot use', () => {
      // `sev` is another alias of the SELECT, which a filter on the table can't see.
      const ALIAS_OF_ALIAS = 'SELECT SeverityText AS sev, lower(sev) AS level FROM otel.otel_logs';

      it('leaves the filter out when the table has no column of that name', () => {
        const ahm = withColumns();
        expect(ahm.apply(ALIAS_OF_ALIAS, [level])).toEqual(ALIAS_OF_ALIAS);
        expect(ahm.applicability(ALIAS_OF_ALIAS, [level])).toEqual([
          { applies: false, reason: 'In the query level is lower(sev), which reads the alias sev.' },
        ]);
      });

      it('leaves out an alias that reads a name the table does not have', () => {
        const sql = "WITH 'x' AS suffix SELECT concat(Body, suffix) AS text FROM otel.otel_logs";
        const text = { key: 'text', operator: '=', value: 'a' } as AdHocVariableFilter;
        expect(withColumns().applicability(sql, [text])).toEqual([
          {
            applies: false,
            reason: 'In the query text is concat(Body, suffix), and otel.otel_logs has no column suffix.',
          },
        ]);
      });

      it('keeps filtering the column of that name, and says why', () => {
        const sql = 'SELECT SeverityText AS sev, lower(sev) AS ServiceName FROM otel.otel_logs';
        const ahm = withColumns();
        expect(ahm.apply(sql, [service])).toContain(
          "additional_table_filters={'otel.otel_logs' : ' ServiceName = \\'cart\\' '}"
        );
        expect(ahm.applicability(sql, [service])).toEqual([
          {
            applies: true,
            note: 'tests the column ServiceName, because in the query ServiceName is lower(sev), which reads the alias sev.',
          },
        ]);
      });

      it('applies the filter as before when the table columns are unknown', () => {
        expect(new AdHocFilter().apply(ALIAS_OF_ALIAS, [level])).toContain(
          "additional_table_filters={'otel.otel_logs' : ' level = \\'info\\' '}"
        );
      });

      it('reads no aliases from a comma join', () => {
        const sql = 'SELECT b.name AS level FROM otel.otel_logs a, otel.services b';
        expect(withColumns().applicability(sql, [level])).toEqual([
          { applies: false, reason: 'otel.otel_logs has no column level.' },
        ]);
      });
    });

    it.each([
      [
        'a sampled table',
        'SELECT upper(SeverityText) AS level, Body FROM otel.otel_logs SAMPLE 0.1',
        level,
        " (upper(SeverityText)) = \\'info\\' ",
      ],
      [
        'EXTRACT',
        'SELECT EXTRACT(HOUR FROM Timestamp) AS hr FROM otel.otel_logs',
        { key: 'hr', operator: '=', value: '10' } as AdHocVariableFilter,
        " (EXTRACT(HOUR FROM Timestamp)) = \\'10\\' ",
      ],
      [
        'trim',
        "SELECT trim(BOTH ' ' FROM ServiceName) AS svc FROM otel.otel_logs",
        { key: 'svc', operator: '=', value: 'cart' } as AdHocVariableFilter,
        " (trim(BOTH \\' \\' FROM ServiceName)) = \\'cart\\' ",
      ],
    ])('filters through an alias over %s', (_label, sql, filter, condition) => {
      expect(withColumns().apply(sql, [filter])).toContain(
        `additional_table_filters={'otel.otel_logs' : '${condition}'}`
      );
    });

    describe('an alias that hides a column of the same name', () => {
      const SHORT_SERVICE = 'SELECT substring(ServiceName, 1, 2) AS ServiceName, Body FROM otel.otel_logs';
      const ca = { key: 'ServiceName', operator: '=', value: 'ca' } as AdHocVariableFilter;

      it('tests the expression, as the query does, and says so', () => {
        const ahm = withColumns();
        expect(ahm.apply(SHORT_SERVICE, [ca])).toContain(
          "additional_table_filters={'otel.otel_logs' : ' (substring(ServiceName, 1, 2)) = \\'ca\\' '}"
        );
        expect(ahm.applicability(SHORT_SERVICE, [ca])).toEqual([
          {
            applies: true,
            note: "tests the query's ServiceName, substring(ServiceName, 1, 2), rather than the column, so a value listed for the column can match nothing.",
          },
        ]);
      });

      it('tests the expression without a note when the table columns are unknown', () => {
        const ahm = new AdHocFilter();
        expect(ahm.apply(SHORT_SERVICE, [ca])).toContain("' (substring(ServiceName, 1, 2)) = \\'ca\\' '");
        expect(ahm.applicability(SHORT_SERVICE, [ca])).toEqual([{ applies: true }]);
      });

      it('filters the column for a key with the table name in front', () => {
        const qualified = { key: 'otel_logs.ServiceName', operator: '=', value: 'cart' } as AdHocVariableFilter;
        const ahm = withColumns();
        expect(ahm.apply(SHORT_SERVICE, [qualified])).toContain(
          "additional_table_filters={'otel.otel_logs' : ' ServiceName = \\'cart\\' '}"
        );
        expect(ahm.applicability(SHORT_SERVICE, [qualified])).toEqual([{ applies: true }]);
      });

      it.each([
        ['the column itself', 'SELECT ServiceName AS ServiceName FROM otel.otel_logs'],
        ['the column with the FROM alias', 'SELECT l.ServiceName AS ServiceName FROM otel.otel_logs AS l'],
        ['the column with the table name', 'SELECT otel_logs.ServiceName AS ServiceName FROM otel.otel_logs'],
      ])('leaves the filter as it was for an alias that is %s', (_label, sql) => {
        const ahm = withColumns();
        expect(ahm.apply(sql, [service])).toContain(
          "additional_table_filters={'otel.otel_logs' : ' ServiceName = \\'cart\\' '}"
        );
        expect(ahm.applicability(sql, [service])).toEqual([{ applies: true }]);
      });
    });

    it('has one notice sentence for each filter with a note', () => {
      const filters = [service, level];
      expect(aliasFilterNotice(filters, [{ applies: true, note: 'tests x.' }, { applies: true }])).toBe(
        'Filter "ServiceName = cart" tests x.'
      );
      expect(aliasFilterNotice(filters, [{ applies: true }, { applies: false, reason: 'r' }])).toBeUndefined();
    });
  });
  describe('table-qualified keys apply only to the named table (#2207)', () => {
    const asnFilter = { key: 'web.client_asn', operator: '>', value: '0' } as AdHocVariableFilter;

    it('leaves a query on another table unfiltered', () => {
      const sql = 'SELECT country, sum(hits) FROM logs.web_by_useragent GROUP BY country';
      expect(new AdHocFilter().apply(sql, [asnFilter])).toEqual(sql);
    });

    it('filters a database-qualified query on the named table', () => {
      const val = new AdHocFilter().apply('SELECT * FROM logs.web', [asnFilter]);
      expect(val).toEqual(
        `SELECT * FROM logs.web\nsettings additional_table_filters={'logs.web' : ' client_asn > \\'0\\' '}`
      );
    });

    it('keeps keys without a table prefix for every table', () => {
      const val = new AdHocFilter().apply('SELECT * FROM logs.web_by_useragent', [
        asnFilter,
        { key: 'host', operator: '=', value: 'example.com' },
      ] as AdHocVariableFilter[]);
      expect(val).toEqual(
        `SELECT * FROM logs.web_by_useragent\nsettings additional_table_filters={'logs.web_by_useragent' : ' host = \\'example.com\\' '}`
      );
    });

    it('matches the table name case-sensitively', () => {
      const sql = 'SELECT * FROM Web';
      expect(new AdHocFilter().apply(sql, [asnFilter])).toEqual(sql);
    });

    it('scopes a table-prefixed legacy Map key', () => {
      const ahm = new AdHocFilter();
      ahm.setMapColumns(new Set(['labels']));
      const filter = { key: 'web.labels.region', operator: '=', value: 'eu' } as AdHocVariableFilter;
      expect(ahm.apply('SELECT * FROM web_by_useragent', [filter])).toEqual('SELECT * FROM web_by_useragent');
      expect(ahm.apply('SELECT * FROM web', [filter])).toContain("labels[\\'region\\'] = \\'eu\\'");
    });

    it('scopes a table-prefixed bracketed Map key', () => {
      const filter = { key: "web.labels['region']", operator: '=', value: 'eu' } as AdHocVariableFilter;
      expect(new AdHocFilter().apply('SELECT * FROM web_by_useragent', [filter])).toEqual(
        'SELECT * FROM web_by_useragent'
      );
      expect(new AdHocFilter().apply('SELECT * FROM web', [filter])).toContain("labels[\\'region\\'] = \\'eu\\'");
    });

    it('scopes a table-prefixed minted JSON key', () => {
      const filter = { key: 'web.ResourceAttributes.`k8s`', operator: '=', value: 'api' } as AdHocVariableFilter;
      expect(new AdHocFilter().apply('SELECT * FROM web_by_useragent', [filter])).toEqual(
        'SELECT * FROM web_by_useragent'
      );
      expect(new AdHocFilter().apply('SELECT * FROM web', [filter])).toContain(
        "ResourceAttributes.`k8s`::Nullable(String) = \\'api\\'"
      );
    });

    it('does not read a leading Map column as a table name', () => {
      const val = new AdHocFilter().apply('SELECT * FROM web_by_useragent', [
        { key: 'LogAttributes.level', operator: '=', value: 'error' },
      ] as AdHocVariableFilter[]);
      expect(val).toContain("LogAttributes[\\'level\\'] = \\'error\\'");
    });

    it('scopes against an explicit tag-source target', () => {
      const other = new AdHocFilter();
      other.setTargetTableFromQuery('SELECT * FROM logs.web_by_useragent');
      expect(other.apply('SELECT * FROM logs.web_by_useragent', [asnFilter])).toEqual(
        'SELECT * FROM logs.web_by_useragent'
      );

      const named = new AdHocFilter();
      named.setTargetTableFromQuery('SELECT * FROM logs.web');
      expect(named.apply('SELECT * FROM logs.web', [asnFilter])).toContain(
        "additional_table_filters={'logs.web' : ' client_asn > \\'0\\' '}"
      );
    });

    it('drops a scoped-out key in last position without leaving a dangling AND', () => {
      const val = new AdHocFilter().apply('SELECT * FROM logs.web_by_useragent', [
        { key: 'host', operator: '=', value: 'example.com' },
        asnFilter,
      ] as AdHocVariableFilter[]);
      expect(val).toEqual(
        `SELECT * FROM logs.web_by_useragent\nsettings additional_table_filters={'logs.web_by_useragent' : ' host = \\'example.com\\' '}`
      );
    });

    it('applies every key when keys carry no table name', () => {
      const val = new AdHocFilter().apply('SELECT * FROM web_by_useragent', [asnFilter], false, false);
      expect(val).toContain("additional_table_filters={'web_by_useragent' : ' web.client_asn > \\'0\\' '}");
    });

    it('keeps a dotted column name whole when keys carry no table name (#2096)', () => {
      const filters = [
        { key: '__otel_materialized_k8s.cluster.name', operator: '=', value: 'prod' },
      ] as AdHocVariableFilter[];
      const ahm = new AdHocFilter();
      expect(ahm.apply('SELECT * FROM otel_logs', filters, false, false)).toContain(
        "additional_table_filters={'otel_logs' : ' __otel_materialized_k8s.cluster.name = \\'prod\\' '}"
      );
      expect(ahm.buildFilterString(filters, false, undefined, false)).toEqual(
        " __otel_materialized_k8s.cluster.name = \\'prod\\' "
      );
    });

    it('keeps a dotted column name whole when its second part names a Map column', () => {
      const ahm = new AdHocFilter();
      ahm.setMapColumns(['labels']);
      const filters = [{ key: 'k8s.labels.app', operator: '=', value: 'web' }] as AdHocVariableFilter[];
      expect(ahm.buildFilterString(filters, false, undefined, false)).toEqual(" k8s.labels.app = \\'web\\' ");
      expect(ahm.buildFilterString(filters, false)).toEqual(" labels[\\'app\\'] = \\'web\\' ");
    });

    it('keeps the dots of a Map column name in a bracketed key (#2398)', () => {
      const ahm = new AdHocFilter();
      const filters = [{ key: "k8s.pod.attrs['app.name']", operator: '=', value: 'cart' }] as AdHocVariableFilter[];
      expect(ahm.apply('SELECT * FROM logs', filters, false, false)).toContain(
        "additional_table_filters={'logs' : ' k8s.pod.attrs[\\'app.name\\'] = \\'cart\\' '}"
      );
      expect(ahm.buildFilterString(filters, false, undefined, false)).toEqual(
        " k8s.pod.attrs[\\'app.name\\'] = \\'cart\\' "
      );
      expect(ahm.buildFilterString(filters, true, undefined, false)).toEqual(
        " k8s.pod.attrs.`app`.`name`::Nullable(String) = \\'cart\\' "
      );
    });

    it('keeps the dots of a JSON column name in a minted JSON key (#2398)', () => {
      const filters = [{ key: 'k8s.attrs.`app`.`name`', operator: '=', value: 'cart' }] as AdHocVariableFilter[];
      expect(new AdHocFilter().apply('SELECT * FROM logs', filters, false, false)).toContain(
        "additional_table_filters={'logs' : ' k8s.attrs.`app`.`name`::Nullable(String) = \\'cart\\' '}"
      );
    });

    it('keeps the dots of a JSON column name after the table name in a minted JSON key (#2431)', () => {
      const filters = [{ key: 'events.k8s.attrs.`app`', operator: '=', value: 'api' }] as AdHocVariableFilter[];
      expect(new AdHocFilter().apply('SELECT count() FROM default.events', filters)).toContain(
        "additional_table_filters={'default.events' : ' k8s.attrs.`app`::Nullable(String) = \\'api\\' '}"
      );
    });

    it('still reads the first part of a bracketed or JSON key as the table when keys are table-qualified', () => {
      const filters = [
        { key: "logs.attrs['app']", operator: '=', value: 'cart' },
        { key: 'logs.body.`level`', operator: '=', value: 'error' },
      ] as AdHocVariableFilter[];
      expect(new AdHocFilter().buildFilterString(filters)).toEqual(
        " attrs[\\'app\\'] = \\'cart\\' AND body.`level`::Nullable(String) = \\'error\\' "
      );
    });

    it('still reads a dotted key as a Map key when keys carry no table name', () => {
      const val = new AdHocFilter().apply(
        'SELECT * FROM otel_logs',
        [{ key: 'ResourceAttributes.k8s.cluster.name', operator: '=', value: 'prod' }] as AdHocVariableFilter[],
        false,
        false
      );
      expect(val).toContain(" ResourceAttributes[\\'k8s.cluster.name\\'] = \\'prod\\' ");
    });

    it('buildFilterString scopes to the given target table', () => {
      const ahm = new AdHocFilter();
      const filters = [asnFilter, { key: 'host', operator: '=', value: 'x' }] as AdHocVariableFilter[];
      expect(ahm.buildFilterString(filters, false, 'web_by_useragent')).toEqual(" host = \\'x\\' ");
      expect(ahm.buildFilterString(filters, false, 'logs.web')).toEqual(" client_asn > \\'0\\' AND host = \\'x\\' ");
      expect(ahm.buildFilterString(filters)).toEqual(" client_asn > \\'0\\' AND host = \\'x\\' ");
    });
  });

  it('keys the filter to the table under a chain of CTEs', () => {
    const sql =
      'WITH per_series AS (SELECT t, v FROM otel_metrics_histogram), lagged AS (SELECT t, v FROM per_series) SELECT t FROM lagged';
    const val = new AdHocFilter().apply(sql, [
      { key: 'ServiceName', operator: '=', value: 'api' },
    ] as AdHocVariableFilter[]);
    expect(val).toContain("additional_table_filters={'otel_metrics_histogram' : ' ServiceName = \\'api\\' '}");
  });
});
