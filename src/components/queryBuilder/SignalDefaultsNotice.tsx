import React from 'react';
import { Alert, Button, Stack } from '@grafana/ui';
import { QueryType } from 'types/queryBuilder';
import { selectors } from 'selectors';
import allLabels from 'labels';

export const queryTypeLabels: Record<QueryType, string> = {
  [QueryType.Table]: allLabels.types.QueryType.table,
  [QueryType.TimeSeries]: allLabels.types.QueryType.timeseries,
  [QueryType.Logs]: allLabels.types.QueryType.logs,
  [QueryType.Traces]: allLabels.types.QueryType.traces,
};

interface SignalDefaultsNoticeProps {
  title: string;
  text: string;
  onUseDefaults: () => void;
}

/**
 * Shown in the builder when a single-table data source holds a query built for another data
 * source: one Grafana kept when the user switched data sources, or one saved before this data
 * source switched to single-table mode. Such a query cannot be told apart from a deliberately
 * authored one, so nothing changes until the user asks for it.
 */
export const SignalDefaultsNotice = ({ title, text, onUseDefaults }: SignalDefaultsNoticeProps) => {
  const labels = allLabels.components.signalDefaultsNotice;
  return (
    <Alert title={title} severity="info" data-testid={selectors.components.QueryBuilder.signalDefaultsNotice}>
      <Stack gap={1} alignItems="center" wrap="wrap">
        <span>{text}</span>
        <Button
          variant="secondary"
          size="sm"
          onClick={onUseDefaults}
          data-testid={selectors.components.QueryBuilder.useSignalDefaultsButton}
        >
          {labels.action}
        </Button>
      </Stack>
    </Alert>
  );
};
