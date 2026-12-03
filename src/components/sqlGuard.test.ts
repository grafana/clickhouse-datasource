import { findBlockedReference, GuardContext } from './sqlGuard';

const context: GuardContext = {
  tableFunctions: ['numbers', 'remote', 's3', 'url', 'values'],
  database: 'default',
  knownTables: ['events', 'users'],
};

describe('findBlockedReference', () => {
  it.each([
    ["SELECT * FROM url('http://example.com/data', CSV)", 'url()'],
    ["SELECT * FROM URL ('http://example.com/data', CSV)", 'URL()'],
    ["SELECT count() FROM events WHERE id IN (SELECT id FROM remote('other:9000', db.t))", 'remote()'],
    ["SELECT (SELECT max(x) FROM s3('https://bucket/key')) AS m FROM events", 's3()'],
  ])('blocks the table function in %j', (sql, name) => {
    expect(findBlockedReference(sql, context)).toContain(`calls the table function ${name}`);
  });

  it.each([
    "SELECT * FROM `url`('http://example.com/data', CSV)",
    "SELECT * FROM `u\\x72l`('http://example.com/data', CSV)",
    'SELECT * FROM "url"(\'http://example.com/data\', CSV)',
  ])('blocks the quoted function name in %j', (sql) => {
    expect(findBlockedReference(sql, context)).toMatch(/^The generated query calls the (table|quoted) function /);
  });

  it('blocks a quoted name that hides the function behind an escape', () => {
    expect(findBlockedReference("SELECT * FROM `u\\x72l`('http://example.com/data', CSV)", context)).toContain(
      'calls the quoted function `u\\x72l`()'
    );
  });

  it('blocks url( in a string literal, as intended over-blocking by the raw text scan', () => {
    expect(findBlockedReference("SELECT 'url(' AS s FROM events -- remote(\n", context)).toContain(
      'calls the table function url()'
    );
  });

  it.each([
    ['SELECT * FROM events WHERE x = $var', '$var'],
    ['SELECT * FROM events WHERE x IN (${var:csv})', '${var:csv}'],
    ['SELECT * FROM events WHERE x = [[var]]', '[[var]]'],
    ['SELECT * FROM events WHERE $__timeFilter(ts) AND x > $__interval', '$__interval'],
  ])('blocks the dashboard variable in %j', (sql, name) => {
    expect(findBlockedReference(sql, context)).toBe(
      `The generated query uses the dashboard variable ${name}, so it was not checked or inserted.`
    );
  });

  it('falls back to a built-in list when system.table_functions could not be read', () => {
    expect(
      findBlockedReference("SELECT * FROM mysql('h:3306', 'db', 't', 'u', 'p')", { ...context, tableFunctions: [] })
    ).toContain('mysql()');
  });

  it.each([
    ['SELECT * FROM secrets', 'secrets'],
    ['SELECT * FROM other.events', 'other.events'],
    ['SELECT * FROM events JOIN audit ON events.id = audit.id', 'audit'],
    ['SELECT * FROM events, audit', 'audit'],
    ['SELECT count() FROM events WHERE id IN audit', 'audit'],
  ])('blocks the unknown table in %j', (sql, name) => {
    expect(findBlockedReference(sql, context)).toContain(`reads the table ${name},`);
  });

  it('blocks a SETTINGS clause, which would replace the EXPLAIN timeout', () => {
    expect(findBlockedReference('SELECT count() FROM events SETTINGS max_execution_time = 3600', context)).toContain(
      'sets ClickHouse settings'
    );
  });

  it.each([
    'SELECT $__timeInterval(ts) AS time, count() FROM events WHERE $__timeFilter(ts) GROUP BY time',
    'SELECT * FROM default.events JOIN `users` USING (id)',
    'WITH recent AS (SELECT * FROM events) SELECT count() FROM recent',
    "SELECT extract(DAY FROM ts), trim(BOTH ' ' FROM service) FROM events",
    'SELECT number FROM numbers(10)',
    'SELECT count() FROM events WHERE $__timeFilter(ts)',
    'SELECT [[1, 2], [3]] AS nested FROM events',
    'SELECT id FROM events WHERE id IN (1, 2)',
  ])('allows %j', (sql) => {
    expect(findBlockedReference(sql, context)).toBeUndefined();
  });
});
