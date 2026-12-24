import { renderHook } from '@testing-library/react';
import { useDefaultFilters, useDefaultTimeColumn } from './timeSeriesQueryBuilderHooks';
import { ColumnHint, SelectedColumn, TableColumn } from 'types/queryBuilder';
import { setColumnByHint, setOptions } from 'hooks/useBuilderOptionsState';

describe('useDefaultTimeColumn', () => {
  it('should call builderOptionsDispatch when time column is unset', async () => {
    const builderOptionsDispatch = jest.fn();
    const tableName = 'timeseries';
    const timeColumnName = 'time';
    const allColumns: readonly TableColumn[] = [{ name: timeColumnName, type: 'DateTime', picklistValues: [] }];
    const timeColumn = undefined;

    renderHook(() => useDefaultTimeColumn(allColumns, tableName, timeColumn, builderOptionsDispatch));

    const expectedColumn: SelectedColumn = { name: timeColumnName, type: 'DateTime', hint: ColumnHint.Time };
    expect(builderOptionsDispatch).toHaveBeenCalledTimes(1);
    expect(builderOptionsDispatch).toHaveBeenCalledWith(expect.objectContaining(setColumnByHint(expectedColumn)));
  });

  it('should skip an Array of dates and pick the first scalar date column', async () => {
    const builderOptionsDispatch = jest.fn();
    const allColumns: readonly TableColumn[] = [
      { name: 'Events.Timestamp', type: 'Array(DateTime64(9))', picklistValues: [] },
      { name: 'ingested', type: 'DateTime', picklistValues: [] },
    ];

    renderHook(() => useDefaultTimeColumn(allColumns, 'timeseries', undefined, builderOptionsDispatch));

    const expectedColumn: SelectedColumn = { name: 'ingested', type: 'DateTime', hint: ColumnHint.Time };
    expect(builderOptionsDispatch).toHaveBeenCalledTimes(1);
    expect(builderOptionsDispatch).toHaveBeenCalledWith(expect.objectContaining(setColumnByHint(expectedColumn)));
  });

  it('should not set a default time column when only Array date columns exist', async () => {
    const builderOptionsDispatch = jest.fn();
    const allColumns: readonly TableColumn[] = [
      { name: 'Events.Timestamp', type: 'Array(DateTime64(9))', picklistValues: [] },
    ];

    renderHook(() => useDefaultTimeColumn(allColumns, 'timeseries', undefined, builderOptionsDispatch));

    expect(builderOptionsDispatch).not.toHaveBeenCalled();
  });

  it('should not call builderOptionsDispatch when time column is already set', async () => {
    const builderOptionsDispatch = jest.fn();
    const tableName = 'timeseries';
    const timeColumnName = 'time';
    const allColumns: readonly TableColumn[] = [{ name: timeColumnName, type: 'DateTime', picklistValues: [] }];
    const timeColumn: SelectedColumn = { name: timeColumnName, hint: ColumnHint.Time };

    renderHook(() => useDefaultTimeColumn(allColumns, tableName, timeColumn, builderOptionsDispatch));

    expect(builderOptionsDispatch).toHaveBeenCalledTimes(0);
  });

  it('should call builderOptionsDispatch when table changes', async () => {
    const builderOptionsDispatch = jest.fn();
    const tableName = 'timeseries';
    const timeColumnName = 'time';
    const allColumns: readonly TableColumn[] = [{ name: timeColumnName, type: 'DateTime', picklistValues: [] }];
    const timeColumn = undefined;

    renderHook((table) => useDefaultTimeColumn(allColumns, table, timeColumn, builderOptionsDispatch), {
      initialProps: tableName,
    });

    const expectedColumn: SelectedColumn = { name: timeColumnName, type: 'DateTime', hint: ColumnHint.Time };
    expect(builderOptionsDispatch).toHaveBeenCalledTimes(1);
    expect(builderOptionsDispatch).toHaveBeenCalledWith(expect.objectContaining(setColumnByHint(expectedColumn)));
  });
});

describe('useDefaultFilters', () => {
  it('should call builderOptionsDispatch when query is new', async () => {
    const builderOptionsDispatch = jest.fn();
    const tableName = 'timeseries';
    const isNewQuery = true;

    renderHook(() => useDefaultFilters(tableName, isNewQuery, builderOptionsDispatch));

    const expectedOptions = {
      filters: [expect.anything()],
      orderBy: [expect.anything()],
    };
    expect(builderOptionsDispatch).toHaveBeenCalledTimes(1);
    expect(builderOptionsDispatch).toHaveBeenCalledWith(expect.objectContaining(setOptions(expectedOptions)));
  });

  it('should not call builderOptionsDispatch when query is not new', async () => {
    const builderOptionsDispatch = jest.fn();
    const tableName = 'timeseries';
    const isNewQuery = false;

    renderHook(() => useDefaultFilters(tableName, isNewQuery, builderOptionsDispatch));

    expect(builderOptionsDispatch).toHaveBeenCalledTimes(0);
  });

  it('keeps the filters of a query whose table changes', async () => {
    const builderOptionsDispatch = jest.fn();

    const hook = renderHook((table) => useDefaultFilters(table, false, builderOptionsDispatch), {
      initialProps: 'timeseries',
    });
    hook.rerender('other_timeseries');

    expect(builderOptionsDispatch).not.toHaveBeenCalled();
  });
});

describe('useDefaultTimeColumn on table change', () => {
  it('keeps an existing time column', async () => {
    const builderOptionsDispatch = jest.fn();
    const allColumns: readonly TableColumn[] = [{ name: 'other_time', type: 'DateTime', picklistValues: [] }];
    const timeColumn: SelectedColumn = { name: 'time', hint: ColumnHint.Time };

    const hook = renderHook((table) => useDefaultTimeColumn(allColumns, table, timeColumn, builderOptionsDispatch), {
      initialProps: 'timeseries',
    });
    hook.rerender('other_timeseries');

    expect(builderOptionsDispatch).not.toHaveBeenCalled();
  });
});
