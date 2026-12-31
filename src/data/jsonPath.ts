// Shared construction of ClickHouse JSON sub-path access expressions, so the
// query builder (sqlGenerator), the adhoc filter builder (adHocFilter) and
// adhoc tag-value fetching (CHDatasource) don't drift on quoting/escaping/cast.

// Backslash-escape backslashes and backticks so a segment can't close the
// backtick identifier early (invalid SQL, and an injection vector when the
// segment comes from data or user input).
export function escapeJSONPathSegment(segment: string): string {
  return segment.replace(/\\/g, '\\\\').replace(/`/g, '\\`');
}

// Emit a column identifier as-is when it's a plain (optionally dotted)
// identifier; otherwise backtick-quote it (escaping backticks/backslashes). Most
// callers pass a schema column name and see no change, but an ad-hoc filter key
// can be typed/unusual — quoting keeps the generated SQL well-formed instead of
// splicing arbitrary text into the expression.
export function quoteColumnIfUnsafe(column: string): string {
  if (/^[A-Za-z_][A-Za-z0-9_]*(\.[A-Za-z_][A-Za-z0-9_]*)*$/.test(column)) {
    return column;
  }
  return '`' + column.replace(/\\/g, '\\\\').replace(/`/g, '\\`') + '`';
}

/**
 * Build a JSON sub-path access expression, e.g.
 * `buildJSONPathAccess('attrs', 'a.b')` → ``attrs.`a`.`b`::Nullable(String)``.
 *
 * The `Nullable(String)` cast is required: JSON sub-paths are `Dynamic`, which
 * `IN` / `NOT IN` reject with ILLEGAL_TYPE_OF_ARGUMENT, and an uncast sub-path
 * also reads all-null over Grafana's native protocol. The cast still preserves
 * the `IS NULL` signal for missing paths. Path segments are backtick-escaped and
 * the column is quoted unless it's a plain (optionally dotted) identifier, so an
 * unusual/typed key still yields valid SQL.
 */
export function buildJSONPathAccess(column: string, path: string): string {
  const segments = path
    .split('.')
    .map((segment) => '`' + escapeJSONPathSegment(segment) + '`')
    .join('.');
  return `${quoteColumnIfUnsafe(column)}.${segments}${JSON_PATH_CAST}`;
}

/** The cast that ends every expression buildJSONPathAccess builds. */
export const JSON_PATH_CAST = '::Nullable(String)';

// Inverse of escapeJSONPathSegment: `\X` → `X`.
export function unescapeJSONPathSegment(segment: string): string {
  return segment.replace(/\\(.)/g, '$1');
}

/**
 * Mint a self-describing ad-hoc filter key for a JSON sub-path, e.g.
 * `('ResourceAttributes', 'k8s.pod.name')` → ``ResourceAttributes.`k8s`.`pod`.`name` ``.
 *
 * The backtick form is what makes JSON keys stateless (like #2079's Map
 * bracket form): `escapeKey` and the tag-value path recognize it via
 * `parseJSONAdhocKey` and render it with no Map/JSON column cache, so a saved
 * filter applies on a fresh dashboard load. The cast is applied at render time
 * by `buildJSONPathAccess`, not baked into the stored key (it would show in the
 * dropdown).
 */
export function mintJSONAdhocKey(baseText: string, path: string): string {
  const segments = path
    .split('.')
    .map((segment) => '`' + escapeJSONPathSegment(segment) + '`')
    .join('.');
  return `${baseText}.${segments}`;
}

// Optional `table.` prefix, the JSON column, then one or more backtick-quoted
// path segments. Every dot between the table prefix and the first backtick
// segment belongs to the column name. The segment body allows escaped chars so
// a `\`` can't end the match early.
const JSON_ADHOC_KEY = /^(?:([^.`]+)\.)?([^`]+?)((?:\.`(?:[^`\\]|\\.)*`)+)$/;
// The same key without a table prefix: every dot before the first backtick
// segment belongs to the column name.
const UNQUALIFIED_JSON_ADHOC_KEY = /^([^`]+?)((?:\.`(?:[^`\\]|\\.)*`)+)$/;

/**
 * Parse a key minted by `mintJSONAdhocKey` back into `{ table, column, path }`.
 * Returns `undefined` for keys not in the backtick JSON form (Map bracket, bare
 * column, legacy dotted), so callers can fall through to the existing handling.
 * Without `tableQualified`, the key has no table prefix and the column name may
 * have dots.
 */
export function parseJSONAdhocKey(
  s: string,
  tableQualified = true
): { table?: string; column: string; path: string } | undefined {
  const m = s.match(tableQualified ? JSON_ADHOC_KEY : UNQUALIFIED_JSON_ADHOC_KEY);
  if (!m) {
    return undefined;
  }
  const table = tableQualified ? m[1] : undefined;
  const [column, pathSegments] = m.slice(-2);
  const segments = [...pathSegments.matchAll(/`((?:[^`\\]|\\.)*)`/g)].map((seg) => unescapeJSONPathSegment(seg[1]));
  return { table, column, path: segments.join('.') };
}
