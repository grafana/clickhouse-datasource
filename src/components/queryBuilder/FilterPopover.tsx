import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { css } from '@emotion/css';
import { GrafanaTheme2 } from '@grafana/data';
import { Button, Combobox, ComboboxOption, useStyles2 } from '@grafana/ui';
import { Datasource } from 'data/CHDatasource';
import { Filter, FilterOperator, SelectedColumn, StringFilter, TableColumn } from 'types/queryBuilder';
import { useValueSuggester } from './FilterEditor';
import { getFilterOperatorOptions } from './filterOperatorOptions';
import * as utils from './utils';

interface FilterPopoverProps {
  datasource: Datasource;
  database: string;
  table: string;
  allColumns: readonly TableColumn[];
  /**
   * Every column of the table. `allColumns` leaves out the query's time columns, which the value
   * suggestions need to bound their lookup by time.
   */
  tableColumns?: readonly TableColumn[];
  selectedColumns?: readonly SelectedColumn[];
  onAddFilter: (filter: Filter) => void;
  filter?: Filter;
  onClose: () => void;
}

type FilterValueKind = 'number' | 'string';

const numberOperators = [
  FilterOperator.GreaterThan,
  FilterOperator.LessThan,
  FilterOperator.GreaterThanOrEqual,
  FilterOperator.LessThanOrEqual,
  FilterOperator.Equals,
  FilterOperator.NotEquals,
  FilterOperator.IsNull,
  FilterOperator.IsNotNull,
];

const stringOperators = [
  FilterOperator.Like,
  FilterOperator.NotLike,
  FilterOperator.Equals,
  FilterOperator.NotEquals,
  FilterOperator.IsNull,
  FilterOperator.IsNotNull,
];

const compactOperatorLabels: Partial<Record<FilterOperator, string>> = {
  [FilterOperator.Like]: 'contains',
  [FilterOperator.NotLike]: 'does not contain',
};

const defaultOperatorByKind: Record<FilterValueKind, FilterOperator> = {
  number: FilterOperator.GreaterThan,
  string: FilterOperator.Like,
};

const getMapValueType = (type: string): string => {
  return type.match(/Map\(\s*.+\s*,\s*(.+)\s*\)/)?.[1]?.trim() || type;
};

export const getFilterValueKind = (type = ''): FilterValueKind => {
  // JSON path filters are cast to Nullable(String) by the SQL generator, so
  // string operators always apply regardless of any parameters in the type.
  if (type.startsWith('JSON')) {
    return 'string';
  }

  const valueType = getMapValueType(type);

  return utils.isNumberType(valueType) ? 'number' : 'string';
};

export const getOperatorOptions = (kind: FilterValueKind): Array<ComboboxOption<FilterOperator>> => {
  return getFilterOperatorOptions(kind === 'number' ? numberOperators : stringOperators, compactOperatorLabels).map(
    (option) => ({
      label: String(option.label || option.value),
      value: option.value!,
    })
  );
};

export const toFilterValueOption = (
  nextValue: string | number | boolean
): ComboboxOption<string> & { label: string; value: string } => {
  const value = String(nextValue);
  return { label: value, value };
};

const getStyles = (theme: GrafanaTheme2) => ({
  popover: css`
    display: flex;
    align-items: flex-end;
    gap: ${theme.spacing(0.75)};
    padding: ${theme.spacing(0.75)} 0;
    flex-wrap: wrap;
  `,
  field: css`
    display: flex;
    flex-direction: column;
    gap: 2px;
  `,
  fieldLabel: css`
    font-size: 11px;
    color: ${theme.colors.text.secondary};
    font-weight: ${theme.typography.fontWeightMedium};
  `,
  actions: css`
    display: flex;
    gap: ${theme.spacing(0.5)};
  `,
});

export const FilterPopover = (props: FilterPopoverProps) => {
  const { datasource, database, table, allColumns, tableColumns, selectedColumns, onAddFilter, filter, onClose } =
    props;
  const styles = useStyles2(getStyles);

  const hintedColumn = filter?.hint ? selectedColumns?.find((column) => column.hint === filter.hint)?.name : undefined;
  const filterValue = filter && 'value' in filter ? filter.value : undefined;
  const [selectedColumn, setSelectedColumn] = useState(filter?.key || hintedColumn || '');
  const filterMapKey = filter && 'mapKey' in filter ? filter.mapKey : undefined;
  const [selectedMapKey, setSelectedMapKey] = useState(filterMapKey || '');
  const [operator, setOperator] = useState<FilterOperator>(filter?.operator || FilterOperator.Equals);
  const [value, setValue] = useState(filterValue !== undefined ? String(filterValue) : '');
  const [mapKeys, setMapKeys] = useState<string[]>([]);

  // Re-seed the form when the popover is pointed at a different filter. Done during render, not in
  // an Effect, so the form never renders a frame with the previous filter's values.
  const [prevFilter, setPrevFilter] = useState(filter);
  const [prevHintedColumn, setPrevHintedColumn] = useState(hintedColumn);
  if (filter !== prevFilter || hintedColumn !== prevHintedColumn) {
    setPrevFilter(filter);
    setPrevHintedColumn(hintedColumn);
    setSelectedColumn(filter?.key || hintedColumn || '');
    setSelectedMapKey(filterMapKey || '');
    setOperator(filter?.operator || FilterOperator.Equals);
    setValue(filterValue !== undefined ? String(filterValue) : '');
  }

  const selectedColDef = allColumns.find((column) => column.name === selectedColumn);
  const isMapColumn = selectedColDef?.type?.startsWith('Map(') || false;
  const isJSONColumn = selectedColDef?.type?.startsWith('JSON') || false;
  const isKeyedColumn = isMapColumn || isJSONColumn;
  const jsonKeysColumn = isJSONColumn
    ? allColumns.find((column) => column.name === `${selectedColumn}Keys`)?.name
    : undefined;
  const filterKind = getFilterValueKind(selectedColDef?.type);
  const currentOperatorOptions = useMemo(() => getOperatorOptions(filterKind), [filterKind]);

  const canFetchKeys = Boolean((isMapColumn || isJSONColumn) && selectedColumn && database && table);
  // Whenever the key-fetch inputs change (including on mount) and the column has no keys to fetch,
  // drop any keys and selected key, during render rather than in the fetch Effect below.
  const keyFetchInputs = [datasource, database, table, selectedColumn, isMapColumn, isJSONColumn, jsonKeysColumn];
  const [prevKeyFetchInputs, setPrevKeyFetchInputs] = useState<unknown[] | undefined>(undefined);
  if (!prevKeyFetchInputs || keyFetchInputs.some((input, i) => input !== prevKeyFetchInputs[i])) {
    setPrevKeyFetchInputs(keyFetchInputs);
    if (!canFetchKeys) {
      setMapKeys([]);
      setSelectedMapKey('');
    }
  }

  useEffect(() => {
    if (!canFetchKeys) {
      return;
    }
    const fetchKeys = isMapColumn
      ? datasource.fetchUniqueMapKeys(selectedColumn, database, table)
      : datasource.fetchUniqueJSONPaths(selectedColumn, database, table, jsonKeysColumn);
    fetchKeys.then(setMapKeys).catch(() => setMapKeys([]));
  }, [canFetchKeys, datasource, database, table, selectedColumn, isMapColumn, isJSONColumn, jsonKeysColumn]);

  const columnOptions: Array<ComboboxOption<string>> = allColumns.map((column) => ({
    label: column.label || column.name,
    value: column.name,
    description: column.type,
  }));

  // A path inside a JSON column gets the value suggestions of the classic filter editor: bounded by the
  // time range on a time column of the table keys, narrowed by the typed text.
  const jsonPathFilter: StringFilter = {
    filterType: 'custom',
    key: selectedColumn,
    mapKey: selectedMapKey,
    type: selectedColDef?.type || '',
    condition: 'AND',
    operator: FilterOperator.Equals,
    value: '',
  };
  const suggestJSONPathValues = useValueSuggester(
    {
      filter: jsonPathFilter,
      datasource,
      database,
      table,
      allColumns: tableColumns ?? allColumns,
      columns: selectedColumns,
    },
    false,
    isJSONColumn
  );
  // Read when the value list loads, so the loader does not change with every render.
  const suggestJSONPathValuesRef = useRef(suggestJSONPathValues);
  useEffect(() => {
    suggestJSONPathValuesRef.current = suggestJSONPathValues;
  });

  const loadValueOptions = useCallback(
    async (inputValue: string): Promise<Array<ComboboxOption<string>>> => {
      if (!selectedColumn || !database || !table) {
        return [];
      }
      try {
        const suggestJSONPath = isJSONColumn && selectedMapKey ? suggestJSONPathValuesRef.current : undefined;
        const values = suggestJSONPath
          ? await suggestJSONPath(inputValue)
          : isMapColumn && selectedMapKey
            ? await datasource.fetchDistinctMapValues(selectedColumn, selectedMapKey, database, table)
            : !isKeyedColumn
              ? await datasource.fetchDistinctValues(selectedColumn, database, table)
              : [];

        const normalizedInput = inputValue.toLowerCase();
        return values
          .map(toFilterValueOption)
          .filter((option) => !normalizedInput || option.value.toLowerCase().includes(normalizedInput));
      } catch (err) {
        console.error('FilterPopover: failed to load values for column', selectedColumn, err);
        return [];
      }
    },
    [datasource, database, table, selectedColumn, isMapColumn, isJSONColumn, isKeyedColumn, selectedMapKey]
  );

  const noValueNeeded = operator === FilterOperator.IsNull || operator === FilterOperator.IsNotNull;
  const numericValue = Number(value);
  const isNumberValueInvalid =
    filterKind === 'number' && !noValueNeeded && (value.trim() === '' || isNaN(numericValue));

  const handleAdd = () => {
    if (!selectedColumn || isNumberValueInvalid || (isKeyedColumn && !selectedMapKey)) {
      return;
    }

    const commonFilter = {
      filterType: 'custom',
      key: selectedColumn,
      type: selectedColDef?.type || 'string',
      operator: operator as any,
      condition: 'AND',
      ...(isKeyedColumn && selectedMapKey ? { mapKey: selectedMapKey } : {}),
    };

    const isMultiOperator = operator === FilterOperator.In || operator === FilterOperator.NotIn;
    const builtValue = isMultiOperator
      ? value
          .split(',')
          .map((item) => item.trim())
          .filter(Boolean)
      : noValueNeeded
        ? filterKind === 'number'
          ? 0
          : ''
        : filterKind === 'number'
          ? numericValue
          : value;

    const builtFilter = {
      ...commonFilter,
      value: builtValue,
    } as Filter;

    if (!filter) {
      onAddFilter(builtFilter);
      onClose();
      return;
    }

    // Only overwrite what the user changed so fields the popover does not manage
    // (condition, hint, multi-value arrays, etc.) survive an edit.
    const originalValue = 'value' in filter ? filter.value : undefined;
    const originalRawInput = 'rawInput' in filter ? filter.rawInput : undefined;
    const columnUnchanged = selectedColumn === (filter.key || hintedColumn);
    const valueUnchanged =
      originalValue !== undefined &&
      String(originalValue) === value &&
      Array.isArray(originalValue) === isMultiOperator;
    const keepsOriginalValueAndColumn = columnUnchanged && valueUnchanged;
    // `rawInput` is the duration editor's text for a specific value and column, so a
    // stale one would show the old duration and restore the old value on blur.
    const rawInputIsStale = originalRawInput !== undefined && !keepsOriginalValueAndColumn;

    const updatedFilter = {
      ...filter,
      ...builtFilter,
      // The popover has no condition control and a changed column must not inherit the old hint.
      condition: filter.condition,
      ...(columnUnchanged ? { key: filter.key, hint: filter.hint } : { hint: undefined }),
      ...(valueUnchanged ? { value: originalValue } : {}),
      // A key from a Map/JSON column is rendered as a suffix of the chip label, so a
      // filter moved to a scalar column must not keep it.
      ...(!columnUnchanged && !isKeyedColumn && 'mapKey' in filter ? { mapKey: undefined } : {}),
      ...(rawInputIsStale ? { rawInput: undefined } : {}),
    } as Filter;

    onAddFilter(updatedFilter);
    onClose();
  };

  return (
    <div className={styles.popover} data-testid="filter-popover">
      <div className={styles.field}>
        <span className={styles.fieldLabel}>Column</span>
        <Combobox
          options={columnOptions}
          value={selectedColumn || null}
          onChange={(option) => {
            if (!option) {
              return;
            }
            const nextColumn = option.value || '';
            const nextColumnDef = allColumns.find((column) => column.name === nextColumn);
            const nextKind = getFilterValueKind(nextColumnDef?.type);
            setSelectedColumn(nextColumn);
            setSelectedMapKey('');
            setOperator(defaultOperatorByKind[nextKind]);
            setValue('');
          }}
          width={24}
          placeholder="Select column..."
        />
      </div>

      {isKeyedColumn && (
        <div className={styles.field}>
          <span className={styles.fieldLabel}>{isJSONColumn ? 'JSON path' : 'Map key'}</span>
          <Combobox
            options={mapKeys.map((key) => ({ label: key, value: key }))}
            value={selectedMapKey || null}
            onChange={(option) => {
              if (!option) {
                return;
              }
              setSelectedMapKey(option.value || '');
              setValue('');
            }}
            createCustomValue
            width={20}
            placeholder={isJSONColumn ? 'Type or select path...' : 'Type or select key...'}
          />
        </div>
      )}

      <div className={styles.field}>
        <span className={styles.fieldLabel}>Operator</span>
        <Combobox
          options={currentOperatorOptions}
          value={operator}
          onChange={(option) => option && setOperator(option.value || defaultOperatorByKind[filterKind])}
          width={14}
        />
      </div>

      {!noValueNeeded && (
        <div className={styles.field}>
          <span className={styles.fieldLabel}>Value</span>
          <Combobox
            key={`${selectedColumn}-${selectedMapKey}`}
            options={loadValueOptions}
            value={value ? { label: value, value } : undefined}
            onChange={(option) => option && setValue(option.value || '')}
            createCustomValue
            width={24}
            placeholder="Type or select..."
          />
        </div>
      )}

      <div className={styles.actions}>
        <Button
          size="sm"
          onClick={handleAdd}
          disabled={!selectedColumn || isNumberValueInvalid || (isKeyedColumn && !selectedMapKey)}
        >
          {filter ? 'Update' : 'Add'}
        </Button>
        <Button size="sm" variant="secondary" onClick={onClose}>
          Cancel
        </Button>
      </div>
    </div>
  );
};
