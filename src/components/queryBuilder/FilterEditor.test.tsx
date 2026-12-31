import React from 'react';
import { fireEvent, render, renderHook, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { defaultNewFilter, FilterEditor, FiltersEditor, FilterValueEditor, useValueSuggester } from './FilterEditor';
import { selectors } from 'selectors';
import {
  BooleanFilter,
  ColumnHint,
  DateFilter,
  Filter,
  FilterOperator,
  MultiFilter,
  NumberFilter,
  QueryBuilderOptions,
  StringFilter,
} from 'types/queryBuilder';
import { getFilters } from 'data/sqlGenerator';
import { mockDatasource } from '__mocks__/datasource';

describe('FilterEditor', () => {
  describe('FiltersEditor', () => {
    it('renders correctly', async () => {
      const onFiltersChange = jest.fn();
      const result = render(
        <FiltersEditor
          allColumns={[]}
          filters={[]}
          onFiltersChange={onFiltersChange}
          datasource={mockDatasource}
          database=""
          table=""
        />
      );
      expect(result.container.firstChild).not.toBeNull();
      expect(result.getAllByText(selectors.components.QueryEditor.QueryBuilder.WHERE.label).length).toBe(1);
      expect(result.getByTestId('query-builder-filters-add-button')).toBeInTheDocument();
      expect(onFiltersChange).toHaveBeenCalledTimes(0);
      await userEvent.click(result.getByTestId('query-builder-filters-add-button'));
      expect(onFiltersChange).toHaveBeenCalledTimes(1);
      expect(onFiltersChange).toHaveBeenCalledWith([defaultNewFilter]);
    });
    it('should render buttons and labels correctly', async () => {
      const filters: Filter[] = [
        {
          filterType: 'custom',
          condition: 'AND',
          key: 'StageName',
          type: 'string',
          operator: FilterOperator.IsNotNull,
        },
        {
          filterType: 'custom',
          condition: 'AND',
          key: 'Type',
          type: 'string',
          operator: FilterOperator.IsNotNull,
        },
      ];
      const result = render(
        <FiltersEditor
          allColumns={[]}
          filters={filters}
          onFiltersChange={() => {}}
          datasource={mockDatasource}
          database=""
          table=""
        />
      );
      expect(result.container.firstChild).not.toBeNull();
      expect(result.getAllByText(selectors.components.QueryEditor.QueryBuilder.WHERE.label).length).toBe(1);
      expect(result.queryByTestId('query-builder-filters-add-button')).not.toBeInTheDocument();
      expect(result.getByTestId('query-builder-filters-inline-add-button')).toBeInTheDocument();
      expect(result.getAllByTestId('query-builder-filters-inline-add-button').length).toBe(1);
      expect(result.getAllByTestId('query-builder-filters-remove-button').length).toBe(filters.length);
    });
    it('should call the onFiltersChange with correct args', async () => {
      const filters: Filter[] = [
        {
          filterType: 'custom',
          condition: 'AND',
          key: 'StageName',
          type: 'string',
          operator: FilterOperator.IsNotNull,
        },
        {
          filterType: 'custom',
          condition: 'AND',
          key: 'Type',
          type: 'string',
          operator: FilterOperator.IsNotNull,
        },
      ];
      const onFiltersChange = jest.fn();
      const result = render(
        <FiltersEditor
          allColumns={[]}
          filters={filters}
          onFiltersChange={onFiltersChange}
          datasource={mockDatasource}
          database=""
          table=""
        />
      );
      expect(result.container.firstChild).not.toBeNull();
      expect(result.getAllByText(selectors.components.QueryEditor.QueryBuilder.WHERE.label).length).toBe(1);
      expect(result.queryByTestId('query-builder-filters-add-button')).not.toBeInTheDocument();
      expect(result.getByTestId('query-builder-filters-inline-add-button')).toBeInTheDocument();
      expect(result.getAllByTestId('query-builder-filters-inline-add-button').length).toBe(1);
      expect(result.getAllByTestId('query-builder-filters-remove-button').length).toBe(filters.length);
      await userEvent.click(result.getByTestId('query-builder-filters-inline-add-button'));
      expect(onFiltersChange).toHaveBeenCalledTimes(1);
      expect(onFiltersChange).toHaveBeenNthCalledWith(1, [...filters, defaultNewFilter]);
      await userEvent.click(result.getAllByTestId('query-builder-filters-remove-button')[0]);
      expect(onFiltersChange).toHaveBeenCalledTimes(2);
      expect(onFiltersChange).toHaveBeenNthCalledWith(2, [filters[1]]);
    });
  });

  describe('FilterEditor', () => {
    it('renders correctly', async () => {
      const result = render(
        <FilterEditor
          allColumns={[]}
          filter={{
            key: 'foo',
            operator: FilterOperator.IsNotNull,
            type: 'boolean',
            condition: 'AND',
            filterType: 'custom',
          }}
          index={0}
          onFilterChange={() => {}}
          removeFilter={() => {}}
          datasource={mockDatasource}
          database=""
          table=""
        />
      );
      expect(result.container.firstChild).not.toBeNull();
    });
    it('opens a filter without a type, as an earlier version saved one after switching from SQL', () => {
      // Read from JSON, as a saved query is.
      const filter = JSON.parse(
        '{"key":"SeverityText","operator":"IS NOT NULL","condition":"AND","filterType":"custom"}'
      );
      const result = render(
        <FilterEditor
          allColumns={[]}
          filter={filter}
          index={0}
          onFilterChange={() => {}}
          removeFilter={() => {}}
          datasource={mockDatasource}
          database=""
          table=""
        />
      );
      expect(result.getByDisplayValue('SeverityText')).toBeInTheDocument();
    });
    const serviceFilter = (overrides: Partial<Filter> = {}) =>
      ({
        key: '',
        hint: ColumnHint.TraceServiceName,
        operator: FilterOperator.Equals,
        type: 'string',
        condition: 'AND',
        filterType: 'custom',
        value: '',
        ...overrides,
      }) as Filter;
    const renderWithSuggestions = (filter: Filter, values: string[]) => {
      const onFilterChange = jest.fn();
      const ds = {
        ...mockDatasource,
        fetchDistinctValues: jest.fn(() => Promise.resolve(values)),
        // The table keys use the time column of the query unless a test says otherwise.
        fetchTimeKeyColumn: jest.fn((_d: string, _t: string, _c: unknown, preferred?: unknown) =>
          Promise.resolve(preferred)
        ),
      } as any;
      const result = render(
        <FilterEditor
          allColumns={[{ name: 'Timestamp', type: 'DateTime64(9)', picklistValues: [] }]}
          filter={filter}
          index={0}
          onFilterChange={onFilterChange}
          removeFilter={() => {}}
          datasource={ds}
          database="db"
          table="spans"
          columns={[
            { name: 'ServiceName', hint: ColumnHint.TraceServiceName },
            { name: 'Timestamp', hint: ColumnHint.Time },
          ]}
        />
      );
      return { result, ds, onFilterChange };
    };

    // The options list is virtualized and does not render in jsdom, so type and press Enter.
    it('suggests the values of the column holding a role filter, exact matches first', async () => {
      const { result, ds, onFilterChange } = renderWithSuggestions(serviceFilter(), ['api-gateway', 'api']);
      const input = result.getByTestId('query-builder-filters-single-string-value-container').querySelector('input')!;

      await userEvent.type(input, 'api');
      await waitFor(() =>
        expect(ds.fetchDistinctValues).toHaveBeenCalledWith(
          'ServiceName',
          'db',
          'spans',
          expect.objectContaining({ timeColumn: 'Timestamp', timeColumnType: 'DateTime64(9)', search: 'api' })
        )
      );
      await userEvent.keyboard('{Enter}');

      await waitFor(() => expect(onFilterChange).toHaveBeenCalledWith(0, expect.objectContaining({ value: 'api' })));
    });

    // The value field kept showing the values of the previous path while those of the new one loaded.
    it('remounts the value field when the path of a JSON filter changes', () => {
      const ds = { ...mockDatasource, fetchUniqueJSONPaths: jest.fn(() => Promise.resolve([])) } as any;
      const filter: StringFilter = {
        filterType: 'custom',
        key: 'attributes',
        type: 'JSON',
        mapKey: 'level',
        condition: 'AND',
        operator: FilterOperator.Equals,
        value: '',
      };
      const props = {
        allColumns: [{ name: 'attributes', type: 'JSON', picklistValues: [] }],
        index: 0,
        onFilterChange: jest.fn(),
        removeFilter: jest.fn(),
        datasource: ds,
        database: 'db',
        table: 'events',
      };
      const { rerender, getByTestId } = render(<FilterEditor {...props} filter={filter} />);
      const before = getByTestId('query-builder-filters-single-string-value-container');

      rerender(<FilterEditor {...props} filter={{ ...filter, mapKey: 'http.method' }} />);

      expect(getByTestId('query-builder-filters-single-string-value-container')).not.toBe(before);
    });

    it('reads a sample when the time column of the query is outside the table keys', async () => {
      const { result, ds } = renderWithSuggestions(serviceFilter(), ['api']);
      ds.fetchTimeKeyColumn.mockResolvedValue(undefined);
      const input = result.getByTestId('query-builder-filters-single-string-value-container').querySelector('input')!;

      await userEvent.type(input, 'a');

      await waitFor(() => expect(ds.fetchDistinctValues).toHaveBeenCalled());
      expect(ds.fetchTimeKeyColumn).toHaveBeenCalledWith(
        'db',
        'spans',
        expect.anything(),
        expect.objectContaining({ name: 'Timestamp', type: 'DateTime64(9)' })
      );
      expect(ds.fetchDistinctValues.mock.calls[0][3].timeColumn).toBeUndefined();
    });

    it('suggests only values the SQL keeps as plain literals, and looks up no search that none could match', async () => {
      const ds = {
        ...mockDatasource,
        fetchDistinctValues: jest.fn(() =>
          Promise.resolve(['api', "it's", '$svc', 'f(x)', ' pad', 'a\\b', '[[svc]]', 'a "b"'])
        ),
        fetchTimeKeyColumn: jest.fn(() => Promise.resolve(undefined)),
      } as any;
      const { result } = renderHook(() =>
        useValueSuggester(
          {
            filter: serviceFilter(),
            datasource: ds,
            database: 'db',
            table: 'spans',
            allColumns: [],
            columns: [{ name: 'ServiceName', hint: ColumnHint.TraceServiceName }],
          },
          false,
          false
        )
      );

      expect(await result.current!("it'")).toEqual([]);
      expect(ds.fetchDistinctValues).not.toHaveBeenCalled();
      expect(await result.current!('a')).toEqual(['api']);
    });

    it('bounds the lookup by the time column of the table keys when the query has no time role', async () => {
      const { result, ds } = renderWithSuggestions(serviceFilter(), ['api']);
      ds.fetchTimeKeyColumn.mockResolvedValue({ name: 'TimestampTime', type: 'DateTime', picklistValues: [] });
      result.rerender(
        <FilterEditor
          allColumns={[]}
          filter={serviceFilter()}
          index={0}
          onFilterChange={() => {}}
          removeFilter={() => {}}
          datasource={ds}
          database="db"
          table="spans"
          columns={[{ name: 'ServiceName', hint: ColumnHint.TraceServiceName }]}
        />
      );
      const input = result.getByTestId('query-builder-filters-single-string-value-container').querySelector('input')!;

      await userEvent.type(input, 'a');

      await waitFor(() =>
        expect(ds.fetchDistinctValues).toHaveBeenCalledWith(
          'ServiceName',
          'db',
          'spans',
          expect.objectContaining({ timeColumn: 'TimestampTime', timeColumnType: 'DateTime' })
        )
      );
    });

    it('aborts the lookup a newer search supersedes', async () => {
      const signals: AbortSignal[] = [];
      const { result, ds } = renderWithSuggestions(serviceFilter(), []);
      // Lookups that never finish, as a slow scan would not.
      ds.fetchDistinctValues.mockImplementation(
        (_c: string, _d: string, _t: string, options: { signal: AbortSignal }) => {
          signals.push(options.signal);
          return new Promise(() => {});
        }
      );
      const input = result.getByTestId('query-builder-filters-single-string-value-container').querySelector('input')!;

      await userEvent.type(input, 'a');
      await waitFor(() => expect(signals).toHaveLength(1));
      await userEvent.type(input, 'p');
      await waitFor(() => expect(signals).toHaveLength(2));

      expect(signals[0].aborted).toBe(true);
      expect(signals[1].aborted).toBe(false);
      result.unmount();
      expect(signals[1].aborted).toBe(true);
    });

    it('keeps the newer search when an earlier time key lookup finishes last', async () => {
      const { result, ds } = renderWithSuggestions(serviceFilter(), ['api']);
      const timeKeys: Array<(column: undefined) => void> = [];
      ds.fetchTimeKeyColumn.mockImplementation(() => new Promise((resolve) => timeKeys.push(resolve)));
      result.rerender(
        <FilterEditor
          allColumns={[]}
          filter={serviceFilter()}
          index={0}
          onFilterChange={() => {}}
          removeFilter={() => {}}
          datasource={ds}
          database="db"
          table="spans"
          columns={[{ name: 'ServiceName', hint: ColumnHint.TraceServiceName }]}
        />
      );
      const input = result.getByTestId('query-builder-filters-single-string-value-container').querySelector('input')!;

      await userEvent.type(input, 'a');
      await waitFor(() => expect(timeKeys).toHaveLength(1));
      await userEvent.type(input, 'p', { skipClick: true });
      await waitFor(() => expect(timeKeys).toHaveLength(2));
      timeKeys[1](undefined);
      await waitFor(() => expect(ds.fetchDistinctValues).toHaveBeenCalledTimes(1));
      timeKeys[0](undefined);
      await new Promise((resolve) => setTimeout(resolve, 0));

      // The superseded search runs no lookup, and the newer one is not aborted.
      expect(ds.fetchDistinctValues).toHaveBeenCalledTimes(1);
      const options = ds.fetchDistinctValues.mock.calls[0][3];
      expect(options.search).toBe('ap');
      expect(options.signal.aborted).toBe(false);
    });

    it('commits a typed value on blur', async () => {
      const { result, onFilterChange } = renderWithSuggestions(serviceFilter(), []);
      const input = result.getByTestId('query-builder-filters-single-string-value-container').querySelector('input')!;

      await userEvent.type(input, 'foo');
      fireEvent.blur(input);

      expect(onFilterChange).toHaveBeenCalledWith(0, expect.objectContaining({ value: 'foo' }));
    });

    it('splits comma-separated values and commits typed text on blur for IN', async () => {
      const { result, onFilterChange } = renderWithSuggestions(
        serviceFilter({ operator: FilterOperator.In, value: ['a'] } as Partial<Filter>),
        []
      );
      const input = result.getByTestId('query-builder-filters-multi-string-value-container').querySelector('input')!;

      await userEvent.type(input, 'b, c');
      fireEvent.blur(input);

      expect(onFilterChange).toHaveBeenCalledWith(0, expect.objectContaining({ value: ['a', 'b', 'c'] }));
    });

    it('narrows suggestions by the other filters, skipping empty ones', async () => {
      const fetchDistinctValues = jest.fn(() => Promise.resolve(['GET /']));
      const ds = {
        ...mockDatasource,
        fetchDistinctValues,
        fetchTimeKeyColumn: () => Promise.resolve(undefined),
      } as any;
      const filters: Filter[] = [
        serviceFilter({ value: 'api' }),
        serviceFilter({ hint: undefined, key: 'StatusCode', value: '' }),
        serviceFilter({ hint: undefined, key: 'SpanName' }),
      ];
      const result = render(
        <FiltersEditor
          allColumns={[]}
          filters={filters}
          onFiltersChange={() => {}}
          datasource={ds}
          database="db"
          table="spans"
          columns={[{ name: 'ServiceName', hint: ColumnHint.TraceServiceName }]}
        />
      );
      const inputs = result.getAllByTestId('query-builder-filters-single-string-value-container');

      await userEvent.type(inputs[2].querySelector('input')!, 'G');

      await waitFor(() =>
        expect(fetchDistinctValues).toHaveBeenCalledWith(
          'SpanName',
          'db',
          'spans',
          expect.objectContaining({ where: "( ServiceName = 'api' )" })
        )
      );
    });

    it('suggests the values of a JSON path once one is picked', async () => {
      const ds = {
        ...mockDatasource,
        fetchDistinctJSONPathValues: jest.fn(() => Promise.resolve(['POST', 'GET'])),
        fetchTimeKeyColumn: jest.fn(() => Promise.resolve(undefined)),
      } as any;
      const jsonFilter = (mapKey?: string): StringFilter => ({
        filterType: 'custom',
        key: 'attributes',
        type: 'JSON',
        condition: 'AND',
        operator: FilterOperator.Equals,
        value: '',
        ...(mapKey ? { mapKey } : {}),
      });
      const suggesterFor = (filter: Filter) =>
        renderHook(() =>
          useValueSuggester({ filter, datasource: ds, database: 'db', table: 'events', allColumns: [] }, false, true)
        ).result.current;

      expect(suggesterFor(jsonFilter())).toBeUndefined();
      const suggest = suggesterFor(jsonFilter('http.method'))!;
      // Prefix matches first.
      expect(await suggest('G')).toEqual(['GET', 'POST']);
      expect(ds.fetchDistinctJSONPathValues).toHaveBeenCalledWith(
        'attributes',
        'http.method',
        'db',
        'events',
        expect.objectContaining({ search: 'G' })
      );
    });

    it('keeps the free-text input for operators without suggestions', async () => {
      const result = render(
        <FilterEditor
          allColumns={[]}
          filter={{
            key: 'svc',
            operator: FilterOperator.Like,
            type: 'string',
            condition: 'AND',
            filterType: 'custom',
            value: '',
          }}
          index={0}
          onFilterChange={() => {}}
          removeFilter={() => {}}
          datasource={mockDatasource}
          database="db"
          table="spans"
        />
      );

      expect(result.getByTestId('query-builder-filters-single-string-value-input')).toBeInTheDocument();
    });

    it('should select a provided field from the combobox', async () => {
      const onFilterChange = jest.fn();
      const result = render(
        <FilterEditor
          allColumns={[
            { name: 'col1', type: 'string', picklistValues: [] },
            { name: 'col2', type: 'string', picklistValues: [] },
            { name: 'col3', type: 'string', picklistValues: [] },
          ]}
          filter={{
            key: 'foo',
            operator: FilterOperator.IsNotNull,
            type: 'boolean',
            condition: 'AND',
            filterType: 'custom',
          }}
          index={0}
          onFilterChange={onFilterChange}
          removeFilter={() => {}}
          datasource={mockDatasource}
          database=""
          table=""
        />
      );

      await userEvent.type(result.getAllByRole('combobox')[0], 'col2');
      await userEvent.keyboard('{ArrowDown}{Enter}');

      expect(onFilterChange).toHaveBeenCalledWith(0, {
        condition: 'AND',
        filterType: 'custom',
        key: 'col2',
        operator: FilterOperator.IsNotNull,
        type: 'string',
      });
    });
    it('should call onFilterChange when user adds correct custom filter for the field with Map type', async () => {
      const onFilterChange = jest.fn();
      const result = render(
        <FilterEditor
          allColumns={[{ name: 'colName', type: 'Map(String, String)', picklistValues: [] }]}
          filter={{
            key: 'foo',
            type: 'boolean',
            operator: FilterOperator.IsNotNull,
            condition: 'AND',
            filterType: 'custom',
          }}
          index={0}
          onFilterChange={onFilterChange}
          removeFilter={() => {}}
          datasource={mockDatasource}
          database=""
          table=""
        />
      );

      // select the Map field from the `fieldName` combobox
      await userEvent.type(result!.getAllByRole('combobox')[0], 'colName');
      await userEvent.keyboard('{ArrowDown}{Enter}');

      const expectedFilter: Filter = {
        key: 'colName',
        type: 'Map(String, String)',
        operator: FilterOperator.IsNotNull,
        condition: 'AND',
        filterType: 'custom',
      };

      expect(onFilterChange).toHaveBeenCalledWith(0, expectedFilter);
    });

    it('should store a today() comparison when the user picks a date column, and generate SQL ClickHouse can parse', async () => {
      const onFilterChange = jest.fn();
      const result = render(
        <FilterEditor
          allColumns={[{ name: 'created', type: 'DateTime64(3)', picklistValues: [] }]}
          filter={{
            key: 'foo',
            type: 'string',
            operator: FilterOperator.IsNotNull,
            condition: 'AND',
            filterType: 'custom',
          }}
          index={0}
          onFilterChange={onFilterChange}
          removeFilter={() => {}}
          datasource={mockDatasource}
          database=""
          table=""
        />
      );

      await userEvent.type(result.getAllByRole('combobox')[0], 'created');
      await userEvent.keyboard('{ArrowDown}{Enter}');

      const expectedFilter: Filter = {
        key: 'created',
        type: 'DateTime64(3)',
        operator: FilterOperator.Equals,
        condition: 'AND',
        filterType: 'custom',
        value: 'today()',
      };
      expect(onFilterChange).toHaveBeenCalledWith(0, expectedFilter);

      // Round trip: the stored filter renders as a date expression, not the string 'TODAY'.
      const stored = onFilterChange.mock.calls[0][1];
      expect(getFilters({ filters: [stored] } as QueryBuilderOptions)).toEqual('( created = today() )');
    });
    it('should render key input for map type', async () => {
      const onFilterChange = jest.fn();
      const result = render(
        <FilterEditor
          allColumns={[{ name: 'SpanAttributes', type: 'Map(String, String)', picklistValues: [] }]}
          filter={{
            key: 'SpanAttributes',
            type: 'Map(String, String)',
            value: '',
            operator: FilterOperator.Equals,
            condition: 'AND',
            filterType: 'custom',
          }}
          index={0}
          onFilterChange={onFilterChange}
          removeFilter={() => {}}
          datasource={mockDatasource}
          database=""
          table=""
        />
      );

      // type key into the mapKey input
      await userEvent.type(result!.getAllByRole('combobox')[1], 'http.status_code');
      await userEvent.keyboard('{Enter}');

      result.rerender(
        <FilterEditor
          allColumns={[{ name: 'SpanAttributes', type: 'Map(String, String)', picklistValues: [] }]}
          filter={{
            key: 'SpanAttributes',
            type: 'Map(String, String)',
            mapKey: 'http.status_code',
            value: '',
            operator: FilterOperator.Equals,
            condition: 'AND',
            filterType: 'custom',
          }}
          index={0}
          onFilterChange={onFilterChange}
          removeFilter={() => {}}
          datasource={mockDatasource}
          database=""
          table=""
        />
      );

      // type value into the input
      await userEvent.type(result!.getByTestId('query-builder-filters-single-string-value-input'), '200');
      result!.getByTestId('query-builder-filters-single-string-value-input').blur();

      const expectedFilter: Filter = {
        key: `SpanAttributes`,
        mapKey: 'http.status_code',
        value: '200',
        type: 'Map(String, String)',
        operator: FilterOperator.Equals,
        condition: 'AND',
        filterType: 'custom',
      };

      expect(onFilterChange).toHaveBeenCalledTimes(2);
      expect(onFilterChange).toHaveBeenLastCalledWith(0, expectedFilter);
    });
  });

  describe('FilterValueEditor', () => {
    it('should render nothing for null operator', async () => {
      const result = render(
        <FilterValueEditor
          allColumns={[]}
          filter={{
            key: 'foo',
            operator: FilterOperator.IsNotNull,
            type: 'boolean',
            condition: 'AND',
            filterType: 'custom',
          }}
          onFilterChange={() => {}}
        />
      );
      expect(result!.container.firstChild).toBeNull();
    });
    it('should render nothing for anything operator', async () => {
      const result = render(
        <FilterValueEditor
          allColumns={[]}
          filter={{
            key: 'foo',
            operator: FilterOperator.IsAnything,
            type: 'String',
            condition: 'AND',
            filterType: 'custom',
          }}
          onFilterChange={() => {}}
        />
      );
      expect(result!.container.firstChild).toBeNull();
    });
    it('should render radio button with value for boolean operator', async () => {
      const filter: BooleanFilter = {
        key: 'IsDeleted',
        operator: FilterOperator.Equals,
        type: 'boolean',
        condition: 'AND',
        value: true,
        filterType: 'custom',
      };
      const onFilterChange = jest.fn();
      const result = render(<FilterValueEditor allColumns={[]} filter={filter} onFilterChange={onFilterChange} />);
      expect(result!.container.firstChild).not.toBeNull();
      expect(result!.getByTestId('query-builder-filters-boolean-value-container')).toBeInTheDocument();
      expect(result!.getByLabelText('True')).toBeChecked();
      await userEvent.click(result!.getByLabelText('False'));
      expect(onFilterChange).toHaveBeenCalledTimes(1);
      expect(onFilterChange).toHaveBeenNthCalledWith(1, { ...filter, value: false });
    });
    it('should render number filter with value for number operator', async () => {
      const filter: NumberFilter = {
        filterType: 'custom',
        key: 'Amount',
        operator: FilterOperator.GreaterThanOrEqual,
        type: 'int',
        condition: 'AND',
        value: 123,
      };
      const onFilterChange = jest.fn();
      const result = render(<FilterValueEditor allColumns={[]} filter={filter} onFilterChange={onFilterChange} />);
      expect(result.container.firstChild).not.toBeNull();
      expect(result.getByTestId('query-builder-filters-number-value-container')).toBeInTheDocument();
      expect(result.getByTestId('query-builder-filters-number-value-input')).toBeInTheDocument();
      await userEvent.clear(result.getByTestId('query-builder-filters-number-value-input'));
      await userEvent.type(result.getByTestId('query-builder-filters-number-value-input'), '300');
      fireEvent.blur(result.getByTestId('query-builder-filters-number-value-input'));
      expect(onFilterChange).toHaveBeenCalledTimes(1);
    });
    it('should render nothing for date operator with grafana time range', async () => {
      const filter: DateFilter = {
        filterType: 'custom',
        key: 'CreatedDate',
        operator: FilterOperator.WithInGrafanaTimeRange,
        type: 'datetime',
        condition: 'AND',
      };
      const onFilterChange = jest.fn();
      const result = render(<FilterValueEditor allColumns={[]} filter={filter} onFilterChange={onFilterChange} />);
      expect(result.container.firstChild).toBeNull();
    });
    it('should render date filter with value for date operator with time range', async () => {
      const filter: DateFilter = {
        filterType: 'custom',
        key: 'CreatedDate',
        operator: FilterOperator.Equals,
        type: 'datetime',
        condition: 'AND',
        value: 'now()',
      };
      const onFilterChange = jest.fn();
      const result = render(<FilterValueEditor allColumns={[]} filter={filter} onFilterChange={onFilterChange} />);
      expect(result.container.firstChild).not.toBeNull();
      expect(result.getByTestId('query-builder-filters-date-value-container')).toBeInTheDocument();
      expect(result.getByDisplayValue('NOW')).toBeInTheDocument();
    });
    it('should render select filter for single value picklist', () => {
      const filter: StringFilter = {
        filterType: 'custom',
        key: 'StageName',
        operator: FilterOperator.Equals,
        type: 'picklist',
        condition: 'AND',
        value: 'Deal won',
      };
      const onFilterChange = jest.fn();
      const result = render(
        <FilterValueEditor
          allColumns={[
            {
              name: 'StageName',
              type: 'picklist',
              picklistValues: [
                { value: 'Deal won', label: 'Deal Won' },
                { value: 'Deal lost', label: 'Deal Lost' },
                { value: 'discovery', label: 'Discovery' },
              ],
            },
          ]}
          filter={filter}
          onFilterChange={onFilterChange}
        />
      );
      expect(result.container.firstChild).not.toBeNull();
      expect(result.getByTestId('query-builder-filters-single-picklist-value-container')).toBeInTheDocument();
      expect(result.getByDisplayValue('Deal Won')).toBeInTheDocument();
      expect(result.queryByText('Discovery')).not.toBeInTheDocument();
    });
    it('should render select filter for multi value picklist', () => {
      const filter: MultiFilter = {
        filterType: 'custom',
        key: 'StageName',
        operator: FilterOperator.In,
        type: 'picklist',
        condition: 'AND',
        value: ['Deal won', 'Deal lost'],
      };
      const onFilterChange = jest.fn();
      const result = render(
        <FilterValueEditor
          allColumns={[
            {
              name: 'StageName',
              type: 'picklist',
              picklistValues: [
                { value: 'Deal won', label: 'Deal Won' },
                { value: 'Deal lost', label: 'Deal Lost' },
                { value: 'discovery', label: 'Discovery' },
              ],
            },
          ]}
          filter={filter}
          onFilterChange={onFilterChange}
        />
      );
      expect(result.container.firstChild).not.toBeNull();
      expect(result.getByTestId('query-builder-filters-multi-picklist-value-container')).toBeInTheDocument();
      expect(result.getByText('Deal Won')).toBeInTheDocument();
      expect(result.getByText('1')).toBeInTheDocument();
      expect(result.queryByText('Discovery')).not.toBeInTheDocument();
    });
    it('should render input filter for single value string', async () => {
      const filter: StringFilter = {
        filterType: 'custom',
        key: 'Name',
        operator: FilterOperator.Equals,
        type: 'string',
        condition: 'AND',
        value: 'ABC Corp',
      };
      const onFilterChange = jest.fn();
      const result = render(<FilterValueEditor allColumns={[]} filter={filter} onFilterChange={onFilterChange} />);
      expect(result.container.firstChild).not.toBeNull();
      expect(result.getByTestId('query-builder-filters-single-string-value-container')).toBeInTheDocument();
    });
    // A JSON column's type lists its typed paths, which can name a number type, as `status UInt16` does.
    it('should render the string input for a path of a JSON column whose type names a number type', async () => {
      const filter: StringFilter = {
        filterType: 'custom',
        key: 'attributes',
        mapKey: 'http.endpoint',
        operator: FilterOperator.Equals,
        type: 'JSON(`http.status` UInt16, `http.endpoint` String)',
        condition: 'AND',
        value: '',
      };
      const result = render(<FilterValueEditor allColumns={[]} filter={filter} onFilterChange={jest.fn()} />);
      expect(result.getByTestId('query-builder-filters-single-string-value-container')).toBeInTheDocument();
      expect(result.queryByTestId('query-builder-filters-number-value-container')).toBeNull();
    });
    it('should render input filter for multi value string', async () => {
      const filter: MultiFilter = {
        filterType: 'custom',
        key: 'Name',
        operator: FilterOperator.In,
        type: 'string',
        condition: 'AND',
        value: ['ABC Corp'],
      };
      const onFilterChange = jest.fn();
      const result = render(<FilterValueEditor allColumns={[]} filter={filter} onFilterChange={onFilterChange} />);
      expect(result.container.firstChild).not.toBeNull();
      expect(result.getByTestId('query-builder-filters-multi-string-value-container')).toBeInTheDocument();
    });

    it('renders the duration editor when the filter matches the duration column key', async () => {
      const filter: NumberFilter = {
        filterType: 'custom',
        key: 'Duration',
        operator: FilterOperator.GreaterThan,
        type: 'UInt64',
        condition: 'AND',
        value: 0,
      };
      const onFilterChange = jest.fn();
      const result = render(
        <FilterValueEditor
          allColumns={[]}
          filter={filter}
          onFilterChange={onFilterChange}
          durationFilterContext={{ columnKey: 'Duration', unit: 'nanoseconds' as any }}
        />
      );
      expect(result.getByTestId('query-builder-filters-duration-value-container')).toBeInTheDocument();
      expect(result.queryByTestId('query-builder-filters-number-value-container')).toBeNull();

      const input = result.getByTestId('query-builder-filters-duration-value-input') as HTMLInputElement;
      await userEvent.clear(input);
      await userEvent.type(input, '1.2s');
      fireEvent.blur(input);
      expect(onFilterChange).toHaveBeenCalledTimes(1);
      const emitted = onFilterChange.mock.calls[0][0] as NumberFilter;
      expect(emitted.value).toBe(1_200_000_000);
      expect(emitted.rawInput).toBe('1.2s');
    });

    it('renders the duration editor for the default hinted duration filter (key: "", hint: TraceDurationTime)', async () => {
      const filter: NumberFilter = {
        filterType: 'custom',
        key: '',
        hint: ColumnHint.TraceDurationTime,
        operator: FilterOperator.GreaterThan,
        type: 'UInt64',
        condition: 'AND',
        value: 0,
      };
      const onFilterChange = jest.fn();
      const result = render(
        <FilterValueEditor
          allColumns={[]}
          filter={filter}
          onFilterChange={onFilterChange}
          durationFilterContext={{ columnKey: 'Duration', unit: 'nanoseconds' as any }}
        />
      );
      expect(result.getByTestId('query-builder-filters-duration-value-container')).toBeInTheDocument();
      expect(result.queryByTestId('query-builder-filters-number-value-container')).toBeNull();

      const input = result.getByTestId('query-builder-filters-duration-value-input') as HTMLInputElement;
      await userEvent.clear(input);
      await userEvent.type(input, '500ms');
      fireEvent.blur(input);
      expect(onFilterChange).toHaveBeenCalledTimes(1);
      const emitted = onFilterChange.mock.calls[0][0] as NumberFilter;
      expect(emitted.value).toBe(500_000_000);
      expect(emitted.rawInput).toBe('500ms');
    });

    it('falls back to the number editor when the filter is not on the duration column', () => {
      const filter: NumberFilter = {
        filterType: 'custom',
        key: 'SomeOtherNumber',
        operator: FilterOperator.GreaterThan,
        type: 'UInt64',
        condition: 'AND',
        value: 0,
      };
      const result = render(
        <FilterValueEditor
          allColumns={[]}
          filter={filter}
          onFilterChange={jest.fn()}
          durationFilterContext={{ columnKey: 'Duration', unit: 'nanoseconds' as any }}
        />
      );
      expect(result.getByTestId('query-builder-filters-number-value-container')).toBeInTheDocument();
      expect(result.queryByTestId('query-builder-filters-duration-value-container')).toBeNull();
    });

    it('shows the stored value of the default duration filter, including 0', () => {
      const filter: NumberFilter = {
        filterType: 'custom',
        key: '',
        hint: ColumnHint.TraceDurationTime,
        operator: FilterOperator.GreaterThan,
        type: 'UInt64',
        condition: 'AND',
        value: 0,
      };
      const result = render(
        <FilterValueEditor
          allColumns={[]}
          filter={filter}
          onFilterChange={() => {}}
          durationFilterContext={{ columnKey: 'Duration', unit: 'nanoseconds' as any }}
        />
      );

      expect(result.getByTestId('query-builder-filters-duration-value-input')).toHaveValue('0ns');
    });

    it('converts bare-nanosecond input to the configured stored unit (milliseconds)', async () => {
      const filter: NumberFilter = {
        filterType: 'custom',
        key: 'Duration',
        operator: FilterOperator.GreaterThan,
        type: 'UInt64',
        condition: 'AND',
        value: 0,
      };
      const onFilterChange = jest.fn();
      const result = render(
        <FilterValueEditor
          allColumns={[]}
          filter={filter}
          onFilterChange={onFilterChange}
          durationFilterContext={{ columnKey: 'Duration', unit: 'milliseconds' as any }}
        />
      );
      const input = result.getByTestId('query-builder-filters-duration-value-input');
      await userEvent.clear(input);
      await userEvent.type(input, '1000000');
      fireEvent.blur(input);
      const emitted = onFilterChange.mock.calls[0][0] as NumberFilter;
      // 1_000_000 ns == 1 ms
      expect(emitted.value).toBe(1);
      expect(emitted.rawInput).toBe('1000000');
    });
  });
});
