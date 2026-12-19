import { ScopedVars } from '@grafana/data';
import { normalizeSearchFilterMacro, SEARCH_FILTER_VAR, splitSearchFilter, withSearchFilter } from './searchFilter';

describe('withSearchFilter', () => {
  it('adds the typed text as the __searchFilter scoped variable', () => {
    expect(withSearchFilter({ a: { text: '1', value: '1' } }, 'web')).toEqual({
      a: { text: '1', value: '1' },
      [SEARCH_FILTER_VAR]: { text: 'web', value: 'web' },
    });
  });

  it('creates the scoped vars when there are none', () => {
    expect(withSearchFilter(undefined, 'web')).toEqual({ [SEARCH_FILTER_VAR]: { text: 'web', value: 'web' } });
  });

  it('does not change the scoped vars it was given', () => {
    const scoped = { a: { text: '1', value: '1' } };
    withSearchFilter(scoped, 'web');
    expect(scoped).toEqual({ a: { text: '1', value: '1' } });
  });

  it('keeps a __searchFilter that is already there', () => {
    const scoped = { [SEARCH_FILTER_VAR]: { text: 'old', value: 'old' } };
    expect(withSearchFilter(scoped, 'new')).toBe(scoped);
  });

  it.each([undefined, null, '', 5, ['a']])('leaves the scoped vars alone for %p', (typed) => {
    const scoped = { a: { text: '1', value: '1' } };
    expect(withSearchFilter(scoped, typed)).toBe(scoped);
  });
});

describe('splitSearchFilter', () => {
  it('takes the typed text out of the scoped vars', () => {
    const scoped = { a: { text: '1', value: '1' }, [SEARCH_FILTER_VAR]: { text: 'web', value: 'web' } };
    expect(splitSearchFilter(scoped)).toEqual({ scopedVars: { a: { text: '1', value: '1' } }, searchFilter: 'web' });
  });

  it('keeps the text exactly as typed', () => {
    const typed = "  it's a \\ test  ";
    const { searchFilter } = splitSearchFilter({ [SEARCH_FILTER_VAR]: { text: typed, value: typed } });
    expect(searchFilter).toBe(typed);
  });

  it('does not change the scoped vars it was given', () => {
    const scoped = { [SEARCH_FILTER_VAR]: { text: 'web', value: 'web' } };
    splitSearchFilter(scoped);
    expect(scoped).toEqual({ [SEARCH_FILTER_VAR]: { text: 'web', value: 'web' } });
  });

  it('returns no text when nothing was typed', () => {
    expect(splitSearchFilter({ a: { text: '1', value: '1' } })).toEqual({
      scopedVars: { a: { text: '1', value: '1' } },
      searchFilter: undefined,
    });
    expect(splitSearchFilter(undefined as unknown as ScopedVars)).toEqual({
      scopedVars: undefined,
      searchFilter: undefined,
    });
  });

  it.each([[''], [5], [null], [['a']]])('treats the value %p as no text and still removes it', (value) => {
    expect(splitSearchFilter({ [SEARCH_FILTER_VAR]: { text: '', value } })).toEqual({
      scopedVars: {},
      searchFilter: undefined,
    });
  });
});

describe('normalizeSearchFilterMacro', () => {
  it.each([
    ["a LIKE '${__searchFilter}'", "a LIKE '$__searchFilter'"],
    ["a LIKE '[[__searchFilter]]'", "a LIKE '$__searchFilter'"],
    ["a LIKE '${__searchFilter:raw}'", "a LIKE '$__searchFilter'"],
    ["a LIKE '[[__searchFilter:sqlstring]]'", "a LIKE '$__searchFilter'"],
    [
      "a LIKE '${__searchFilter}' OR b LIKE '[[__searchFilter]]'",
      "a LIKE '$__searchFilter' OR b LIKE '$__searchFilter'",
    ],
    ["a LIKE '${__searchFilter}_x'", "a LIKE '$__searchFilter()_x'"],
    ["a LIKE '${__searchFilter}%'", "a LIKE '$__searchFilter%'"],
    ["match(a, '^${__searchFilter}(x|y)')", "match(a, '^$__searchFilter()(x|y)')"],
    ["a LIKE '[[__searchFilter]](x)'", "a LIKE '$__searchFilter()(x)'"],
  ])('rewrites %s', (from, to) => {
    expect(normalizeSearchFilterMacro(from)).toBe(to);
  });

  it.each(["a LIKE '$__searchFilter'", 'a = ${other}', "a = '${__searchFilterX}'", 'SELECT 1'])(
    'leaves %s alone',
    (sql) => {
      expect(normalizeSearchFilterMacro(sql)).toBe(sql);
    }
  );
});
