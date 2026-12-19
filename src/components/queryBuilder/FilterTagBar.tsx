import React from 'react';
import { css } from '@emotion/css';
import { GrafanaTheme2 } from '@grafana/data';
import { IconButton, Tooltip, useStyles2 } from '@grafana/ui';
import { Filter, FilterOperator, SelectedColumn } from 'types/queryBuilder';
import { parseQuotedFilterText } from 'data/sqlGenerator';

interface FilterTagBarProps {
  filters: Filter[];
  selectedColumns?: readonly SelectedColumn[];
  onRemoveFilter: (index: number) => void;
  onEditFilter?: (index: number) => void;
  /** Shows the "Filters:" label in front of the chips. Off where the surrounding field is labelled already. */
  showLabel?: boolean;
  /** Overrides how a filter's column is named in its chip. */
  getDisplayName?: (filter: Filter) => string;
}

const getStyles = (theme: GrafanaTheme2) => ({
  bar: css`
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: ${theme.spacing(0.5)};
    padding: ${theme.spacing(0.5)} 0;
    min-height: 28px;
  `,
  tag: css`
    display: inline-flex;
    align-items: center;
    gap: 4px;
    padding: 2px 6px 2px 8px;
    border-radius: ${theme.shape.radius.pill};
    background: ${theme.colors.background.secondary};
    border: 1px solid ${theme.colors.border.medium};
    font-size: ${theme.typography.bodySmall.fontSize};
    font-family: ${theme.typography.fontFamilyMonospace};
    color: ${theme.colors.text.primary};
    max-width: 400px;
    white-space: nowrap;
  `,
  tagContent: css`
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    min-width: 0;
  `,
  tagKey: css`
    color: ${theme.colors.primary.text};
    font-weight: ${theme.typography.fontWeightMedium};
  `,
  tagOperator: css`
    color: ${theme.colors.text.secondary};
  `,
  tagValue: css`
    color: ${theme.colors.text.primary};
  `,
  removeBtn: css`
    display: inline-flex;
    align-items: center;
    justify-content: center;
    cursor: pointer;
    color: ${theme.colors.text.secondary};
    border-radius: 50%;
    padding: 1px;
    flex-shrink: 0;
    &:hover {
      color: ${theme.colors.text.primary};
      background: ${theme.colors.action.hover};
    }
  `,
  label: css`
    font-size: ${theme.typography.bodySmall.fontSize};
    color: ${theme.colors.text.secondary};
    margin-right: ${theme.spacing(0.5)};
    font-weight: ${theme.typography.fontWeightMedium};
  `,
});

export const getFilterDisplayName = (filter: Filter, selectedColumns: readonly SelectedColumn[] = []): string => {
  // Resolve a hinted filter (the log-view "+" stores { key: '', hint }) back to its actual
  // column name so the chip reads e.g. "LogAttributes.event.name", matching the log viewer
  // and the Add filter path instead of the friendlier hint label ("log attributes").
  const hintedColumn = filter.hint ? selectedColumns.find((c) => c.hint === filter.hint) : undefined;
  const base = filter.key || hintedColumn?.name || (filter.hint ? filter.hint.replace(/_/g, ' ') : '?');
  const mapSuffix = 'mapKey' in filter && filter.mapKey ? `.${filter.mapKey}` : '';
  return `${base}${mapSuffix}`;
};

export const getFilterDisplayValue = (filter: Filter): string => {
  if (filter.operator === FilterOperator.IsAnything) {
    return '';
  }
  if (filter.operator === FilterOperator.IsNull || filter.operator === FilterOperator.IsNotNull) {
    return '';
  }
  if (filter.operator === FilterOperator.IsEmpty || filter.operator === FilterOperator.IsNotEmpty) {
    return '';
  }
  if (filter.operator === FilterOperator.WithInGrafanaTimeRange) {
    return 'dashboard time';
  }
  if (filter.operator === FilterOperator.OutsideGrafanaTimeRange) {
    return 'outside dashboard time';
  }
  if ('value' in filter && filter.value !== undefined) {
    // A value of a log line is stored as a string literal, shown as its text.
    const text = typeof filter.value === 'string' ? parseQuotedFilterText(filter.value) : undefined;
    const value = text === undefined ? String(filter.value) : `'${text}'`;
    return value.length > 30 ? value.substring(0, 27) + '...' : value;
  }
  return '';
};

const getOperatorDisplay = (operator: FilterOperator): string => {
  switch (operator) {
    case FilterOperator.IsAnything:
      return 'is anything';
    case FilterOperator.IsNull:
      return 'is null';
    case FilterOperator.IsNotNull:
      return 'is not null';
    case FilterOperator.IsEmpty:
      return 'is empty';
    case FilterOperator.IsNotEmpty:
      return 'is not empty';
    default:
      return operator;
  }
};

export const FilterTagBar = (props: FilterTagBarProps) => {
  const { filters, selectedColumns, onRemoveFilter, onEditFilter, showLabel = true, getDisplayName } = props;
  const styles = useStyles2(getStyles);

  const activeFilters = filters.filter(
    (filter) =>
      (filter.operator !== FilterOperator.IsAnything || filter.key !== '') &&
      filter.operator !== FilterOperator.WithInGrafanaTimeRange &&
      filter.operator !== FilterOperator.OutsideGrafanaTimeRange
  );

  if (activeFilters.length === 0) {
    return null;
  }

  return (
    <div className={styles.bar} data-testid="filter-tag-bar">
      {showLabel && <span className={styles.label}>Filters:</span>}
      {filters.map((filter, index) => {
        if (filter.operator === FilterOperator.IsAnything && !filter.key) {
          return null;
        }
        if (
          filter.operator === FilterOperator.WithInGrafanaTimeRange ||
          filter.operator === FilterOperator.OutsideGrafanaTimeRange
        ) {
          return null;
        }

        const name = getDisplayName?.(filter) ?? getFilterDisplayName(filter, selectedColumns);
        const operator = getOperatorDisplay(filter.operator);
        const value = getFilterDisplayValue(filter);

        return (
          <span
            key={index}
            className={styles.tag}
            role={onEditFilter ? 'button' : undefined}
            tabIndex={onEditFilter ? 0 : undefined}
            aria-label={onEditFilter ? `Edit filter ${name} ${operator} ${value}`.trim() : undefined}
            onClick={onEditFilter ? () => onEditFilter(index) : undefined}
            onKeyDown={
              onEditFilter
                ? (event) => {
                    if (event.key === 'Enter' || event.key === ' ') {
                      event.preventDefault();
                      onEditFilter(index);
                    }
                  }
                : undefined
            }
          >
            {/* Tooltip clones its child and spreads its own handlers over it, which would drop the
                chip's onKeyDown, so it wraps the content instead of the chip. */}
            <Tooltip content={`${name} ${operator} ${value}`.trim()} placement="top">
              <span className={styles.tagContent}>
                <span className={styles.tagKey}>{name}</span>
                <span className={styles.tagOperator}> {operator} </span>
                {value && <span className={styles.tagValue}>{value}</span>}
              </span>
            </Tooltip>
            <IconButton
              className={styles.removeBtn}
              name="times"
              size="sm"
              aria-label={`Remove filter ${name} ${operator} ${value}`.trim()}
              onKeyDown={(event) => event.stopPropagation()}
              onClick={(event) => {
                event.stopPropagation();
                onRemoveFilter(index);
              }}
            />
          </span>
        );
      })}
    </div>
  );
};
