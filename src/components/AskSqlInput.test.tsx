import React from 'react';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import '@testing-library/jest-dom';
import { DataQueryRequest, DataQueryResponse, getDefaultTimeRange } from '@grafana/data';
import { OpenFeature, TypedInMemoryProvider } from '@openfeature/web-sdk';
import { of } from 'rxjs';
import { newMockDatasource } from '__mocks__/datasource';
import { NATURAL_LANGUAGE_SQL_FLAG } from 'featureFlags';
import { CHQuery } from 'types/sql';
import { AskSqlInput } from './AskSqlInput';

const mockBackendSrv = { get: jest.fn(), post: jest.fn() };

jest.mock('@grafana/runtime', () => ({
  ...jest.requireActual('@grafana/runtime'),
  getBackendSrv: () => mockBackendSrv,
}));

const health = (ready: boolean) => ({ details: { llmProvider: { configured: ready } } });

const reply = (content: string) => ({ choices: [{ message: { role: 'assistant', content } }] });

const setFlag = (value: boolean) =>
  OpenFeature.setProviderAndWait(
    'internal-grafana-core',
    new TypedInMemoryProvider({
      [NATURAL_LANGUAGE_SQL_FLAG]: {
        variants: { on: true, off: false },
        defaultVariant: value ? 'on' : 'off',
        disabled: false,
      },
    })
  );

const setup = (explainErrors: Array<string | undefined> = []) => {
  const datasource = newMockDatasource();
  jest.spyOn(datasource, 'fetchTables').mockResolvedValue(['events', 'users']);
  jest.spyOn(datasource, 'fetchTableFunctions').mockResolvedValue(['numbers', 'remote', 'url']);
  jest
    .spyOn(datasource, 'getEditorColumnsCached')
    .mockResolvedValue([{ name: 'ts', type: 'DateTime', picklistValues: [] }]);
  const queries: string[] = [];
  jest.spyOn(datasource, 'query').mockImplementation((request: DataQueryRequest<CHQuery>) => {
    queries.push(request.targets[0].rawSql.replace('\nSETTINGS max_execution_time=5', ''));
    const error = explainErrors.shift();
    return of({ data: [], errors: error ? [{ message: error }] : undefined } as DataQueryResponse);
  });
  const onSql = jest.fn();
  render(<AskSqlInput datasource={datasource} currentSql="" range={getDefaultTimeRange()} onSql={onSql} />);
  return { onSql, queries };
};

const ask = async (question: string) => {
  await userEvent.type(await screen.findByRole('textbox', { name: 'Ask a question' }), question);
  await userEvent.click(screen.getByRole('button', { name: 'Generate SQL' }));
};

describe('AskSqlInput', () => {
  beforeEach(() => {
    mockBackendSrv.get.mockReset().mockResolvedValue(health(true));
    mockBackendSrv.post.mockReset();
  });

  afterEach(async () => {
    await OpenFeature.clearProviders();
  });

  it('is hidden and never checks the LLM app when the flag is off', async () => {
    await setFlag(false);
    setup();
    await waitFor(() => expect(screen.queryByRole('textbox', { name: 'Ask a question' })).not.toBeInTheDocument());
    expect(mockBackendSrv.get).not.toHaveBeenCalled();
  });

  it('is hidden when the LLM app is not configured', async () => {
    await setFlag(true);
    mockBackendSrv.get.mockResolvedValue(health(false));
    setup();
    await waitFor(() =>
      expect(mockBackendSrv.get).toHaveBeenCalledWith(
        '/api/plugins/grafana-llm-app/health',
        undefined,
        undefined,
        expect.anything()
      )
    );
    expect(screen.queryByRole('textbox', { name: 'Ask a question' })).not.toBeInTheDocument();
  });

  it('is hidden when the LLM app is not installed', async () => {
    await setFlag(true);
    mockBackendSrv.get.mockRejectedValue({ status: 404 });
    setup();
    await waitFor(() => expect(mockBackendSrv.get).toHaveBeenCalled());
    expect(screen.queryByRole('textbox', { name: 'Ask a question' })).not.toBeInTheDocument();
  });

  it('inserts SQL that passes EXPLAIN', async () => {
    await setFlag(true);
    mockBackendSrv.post.mockResolvedValue(reply('```sql\nSELECT count() FROM events WHERE $__timeFilter(ts);\n```'));
    const { onSql, queries } = setup();

    await ask('how many events');

    await waitFor(() => expect(onSql).toHaveBeenCalledWith('SELECT count() FROM events WHERE $__timeFilter(ts)'));
    expect(queries).toEqual(['EXPLAIN PLAN SELECT count() FROM events WHERE $__timeFilter(ts)']);
    expect(mockBackendSrv.post).toHaveBeenCalledWith(
      '/api/plugins/grafana-llm-app/resources/llm/v1/chat/completions',
      expect.objectContaining({ model: 'base' }),
      expect.anything()
    );
  });

  it('sends the EXPLAIN error back to the model once and inserts the corrected SQL', async () => {
    await setFlag(true);
    mockBackendSrv.post
      .mockResolvedValueOnce(reply('SELECT nope FROM events'))
      .mockResolvedValueOnce(reply('SELECT ts FROM events'));
    const { onSql } = setup(['Unknown expression identifier `nope`']);

    await ask('event times');

    await waitFor(() => expect(onSql).toHaveBeenCalledWith('SELECT ts FROM events'));
    expect(mockBackendSrv.post).toHaveBeenCalledTimes(2);
    expect(mockBackendSrv.post.mock.calls[1][1].messages.slice(-2)).toEqual([
      { role: 'assistant', content: 'SELECT nope FROM events' },
      expect.objectContaining({
        role: 'user',
        content: expect.stringContaining('Unknown expression identifier `nope`'),
      }),
    ]);
  });

  it('shows the error and inserts nothing when the corrected SQL fails too', async () => {
    await setFlag(true);
    mockBackendSrv.post.mockResolvedValue(reply('SELECT nope FROM events'));
    const { onSql } = setup(['first failure', 'Unknown expression identifier `nope`']);

    await ask('event times');

    expect(await screen.findByText('Unknown expression identifier `nope`')).toBeInTheDocument();
    expect(mockBackendSrv.post).toHaveBeenCalledTimes(2);
    expect(onSql).not.toHaveBeenCalled();
  });

  it('never runs the generated query, only EXPLAIN', async () => {
    await setFlag(true);
    mockBackendSrv.post
      .mockResolvedValueOnce(reply('SELECT nope FROM events'))
      .mockResolvedValueOnce(reply('SELECT ts FROM events'));
    const { onSql, queries } = setup(['Unknown expression identifier `nope`']);

    await ask('event times');

    await waitFor(() => expect(onSql).toHaveBeenCalled());
    expect(queries).toEqual(['EXPLAIN PLAN SELECT nope FROM events', 'EXPLAIN PLAN SELECT ts FROM events']);
  });

  it('blocks a table function call without running EXPLAIN', async () => {
    await setFlag(true);
    mockBackendSrv.post.mockResolvedValue(reply("SELECT * FROM url('http://example.com/x', CSV)"));
    const { onSql, queries } = setup();

    await ask('read a file');

    expect(await screen.findByText(/calls the table function url\(\)/)).toBeInTheDocument();
    expect(queries).toEqual([]);
    expect(mockBackendSrv.post).toHaveBeenCalledTimes(1);
    expect(onSql).not.toHaveBeenCalled();
  });
});
