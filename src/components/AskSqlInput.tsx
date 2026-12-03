import React, { FormEvent, useEffect, useState } from 'react';
import { TimeRange } from '@grafana/data';
import { isFetchError } from '@grafana/runtime';
import { Alert, Box, Button, Input, Stack } from '@grafana/ui';
import { Datasource } from 'data/CHDatasource';
import { isFeatureEnabled, NATURAL_LANGUAGE_SQL_FLAG } from 'featureFlags';
import allLabels from 'labels';
import { llmAppEnabled } from './llmApp';
import { generateSql } from './naturalLanguageSql';

interface Props {
  datasource: Datasource;
  currentSql: string;
  range?: TimeRange;
  onSql: (sql: string) => void;
}

const errorMessage = (error: unknown): string => {
  if (isFetchError(error)) {
    return error.data?.message ?? error.statusText ?? 'The request failed';
  }
  return error instanceof Error ? error.message : String(error);
};

/** Turns a question into SQL for the editor. Shown only when the flag is on and the LLM app is configured. */
export const AskSqlInput = ({ datasource, currentSql, range, onSql }: Props) => {
  const labels = allLabels.components.AskSqlInput;
  const flagEnabled = isFeatureEnabled(NATURAL_LANGUAGE_SQL_FLAG);
  const [llmEnabled, setLlmEnabled] = useState(false);
  const [question, setQuestion] = useState('');
  const [generating, setGenerating] = useState(false);
  const [error, setError] = useState<string>();

  useEffect(() => {
    if (!flagEnabled) {
      return;
    }
    let mounted = true;
    llmAppEnabled().then((enabled) => {
      if (mounted) {
        setLlmEnabled(enabled);
      }
    });
    return () => {
      mounted = false;
    };
  }, [flagEnabled]);

  if (!flagEnabled || !llmEnabled) {
    return null;
  }

  const onSubmit = async (event: FormEvent) => {
    event.preventDefault();
    setGenerating(true);
    setError(undefined);
    try {
      onSql(await generateSql({ question, currentSql, datasource, range }));
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setGenerating(false);
    }
  };

  return (
    <Box marginBottom={1}>
      <form onSubmit={onSubmit}>
        <Stack direction="column" gap={1}>
          <Stack gap={1}>
            <Box grow={1}>
              <Input
                aria-label={labels.label}
                placeholder={labels.placeholder}
                value={question}
                disabled={generating}
                onChange={(event) => setQuestion(event.currentTarget.value)}
              />
            </Box>
            <Button
              type="submit"
              variant="secondary"
              icon={generating ? 'spinner' : undefined}
              disabled={generating || question.trim() === ''}
            >
              {labels.submit}
            </Button>
          </Stack>
          {error && (
            <Alert severity="error" title={labels.errorTitle}>
              {error}
            </Alert>
          )}
        </Stack>
      </form>
    </Box>
  );
};
