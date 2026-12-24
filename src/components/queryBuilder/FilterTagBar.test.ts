import { getFilterDisplayName, getFilterDisplayValue } from './FilterTagBar';
import { ColumnHint, Filter, FilterOperator, SelectedColumn } from 'types/queryBuilder';
import { literalFilterValue } from 'data/sqlGenerator';

describe('getFilterDisplayName', () => {
  const selectedColumns: SelectedColumn[] = [
    { name: 'LogAttributes', hint: ColumnHint.LogAttributes },
    { name: 'SeverityText', hint: ColumnHint.LogLevel },
  ];

  const mapKeyFilter = (overrides: Partial<Filter>): Filter =>
    ({
      condition: 'AND',
      filterType: 'custom',
      type: 'Map(String, String)',
      operator: FilterOperator.Equals,
      value: 'proxy.access',
      mapKey: 'event.name',
      ...overrides,
    }) as Filter;

  it('renders the raw column name for a hinted map-key filter (the log-view "+" path)', () => {
    const filter = mapKeyFilter({ key: '', hint: ColumnHint.LogAttributes });
    expect(getFilterDisplayName(filter, selectedColumns)).toBe('LogAttributes.event.name');
  });

  it('renders the raw column name for a key-based map-key filter (the Add filter path)', () => {
    const filter = mapKeyFilter({ key: 'LogAttributes' });
    expect(getFilterDisplayName(filter, selectedColumns)).toBe('LogAttributes.event.name');
  });

  it('renders the log-view "+" and Add filter representations identically', () => {
    const hinted = mapKeyFilter({ key: '', hint: ColumnHint.LogAttributes });
    const keyed = mapKeyFilter({ key: 'LogAttributes' });
    expect(getFilterDisplayName(hinted, selectedColumns)).toBe(getFilterDisplayName(keyed, selectedColumns));
  });

  it('falls back to the hint label when no matching column is available', () => {
    const filter = mapKeyFilter({ key: '', hint: ColumnHint.LogAttributes });
    expect(getFilterDisplayName(filter, [])).toBe('log attributes.event.name');
  });

  it('resolves a non-map hinted filter to its column name', () => {
    const filter = {
      condition: 'AND',
      filterType: 'custom',
      key: '',
      hint: ColumnHint.LogLevel,
      type: 'string',
      operator: FilterOperator.Equals,
      value: 'info',
    } as Filter;
    expect(getFilterDisplayName(filter, selectedColumns)).toBe('SeverityText');
  });

  it('resolves trace attribute columns to their names (traces use TraceTags/TraceServiceTags hints)', () => {
    const traceColumns: SelectedColumn[] = [
      { name: 'SpanAttributes', hint: ColumnHint.TraceTags },
      { name: 'ResourceAttributes', hint: ColumnHint.TraceServiceTags },
    ];
    const spanFilter = mapKeyFilter({ key: '', hint: ColumnHint.TraceTags, mapKey: 'http.method' });
    const resourceFilter = mapKeyFilter({ key: '', hint: ColumnHint.TraceServiceTags, mapKey: 'service.name' });
    expect(getFilterDisplayName(spanFilter, traceColumns)).toBe('SpanAttributes.http.method');
    expect(getFilterDisplayName(resourceFilter, traceColumns)).toBe('ResourceAttributes.service.name');
  });
});

describe('getFilterDisplayValue', () => {
  const filterWith = (value: string) =>
    ({
      condition: 'AND',
      filterType: 'custom',
      key: 'agent',
      type: 'String',
      operator: FilterOperator.Equals,
      value,
    }) as Filter;

  // A value of a log line is stored as a string literal, which the chip shows as its text.
  it.each([
    ['checkout', 'checkout'],
    [literalFilterValue("it's cached"), "'it's cached'"],
    [literalFilterValue('sleep $__interval'), "'sleep $__interval'"],
    [literalFilterValue('C:\\temp'), "'C:\\temp'"],
  ])('shows %s as %s', (value, shown) => {
    expect(getFilterDisplayValue(filterWith(value))).toBe(shown);
  });
});
