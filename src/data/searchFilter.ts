import { ScopedVars } from '@grafana/data';

/**
 * Name of the scoped variable Grafana fills with the text a user types into a
 * query variable dropdown. It is also the name of the $__searchFilter macro.
 */
export const SEARCH_FILTER_VAR = '__searchFilter';

/**
 * Adds the typed search text to the scoped vars of a variable query. Grafana
 * reaches the data source two ways: a custom variable support request carries
 * the text as the __searchFilter scoped variable already, and a metricFindQuery
 * call carries it as options.searchFilter. This folds the second into the
 * first so the rest of the code reads one place. An empty or missing text
 * leaves the scoped vars as they were.
 */
export function withSearchFilter(scopedVars: ScopedVars | undefined, searchFilter: unknown): ScopedVars | undefined {
  if (typeof searchFilter !== 'string' || searchFilter === '' || scopedVars?.[SEARCH_FILTER_VAR] !== undefined) {
    return scopedVars;
  }
  return { ...scopedVars, [SEARCH_FILTER_VAR]: { text: searchFilter, value: searchFilter } };
}

/**
 * Splits the typed search text off the scoped vars.
 *
 * The text must not be left in the scoped vars: the template service would
 * paste it into the SQL as is, with no escaping. It is sent to the backend as
 * a field of the query instead, where $__searchFilter is expanded as an
 * escaped string literal.
 */
export function splitSearchFilter(scopedVars: ScopedVars): {
  scopedVars: ScopedVars;
  searchFilter: string | undefined;
} {
  const entry = scopedVars?.[SEARCH_FILTER_VAR];
  if (!scopedVars || entry === undefined) {
    return { scopedVars, searchFilter: undefined };
  }
  const { [SEARCH_FILTER_VAR]: _removed, ...rest } = scopedVars;
  const value = entry?.value;
  const searchFilter = typeof value === 'string' && value !== '' ? value : undefined;
  return { scopedVars: rest, searchFilter };
}

// ${__searchFilter}, ${__searchFilter:format} and [[__searchFilter]], and the character after them.
const BRACE_FORMS = /\$\{__searchFilter(?::[^}]*)?\}|\[\[__searchFilter(?::[^\]]*)?\]\]/g;

/**
 * Rewrites the brace forms of the macro, ${__searchFilter} and [[__searchFilter]], to
 * $__searchFilter.
 *
 * Before this macro had its own handling, the template service filled those forms in
 * with the typed text. The text now goes to the backend as its own field, so the forms
 * are rewritten to the plain macro, which keeps queries that used them working and gets
 * the same escaping and quoting check as the plain form. A format after the name
 * (${__searchFilter:raw}) is dropped: the backend does the escaping.
 *
 * When a name character or an opening parenthesis follows, the macro is written with
 * empty parentheses, so the backend does not read that text as part of the macro name
 * or as its arguments.
 */
export function normalizeSearchFilterMacro(sql: string): string {
  if (!sql.includes('__searchFilter')) {
    return sql;
  }
  return sql.replace(BRACE_FORMS, (match, offset: number) => {
    const next = sql.charAt(offset + match.length);
    return /[A-Za-z0-9_(]/.test(next) ? '$__searchFilter()' : '$__searchFilter';
  });
}
