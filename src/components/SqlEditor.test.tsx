import React from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import '@testing-library/jest-dom';
import { DataQueryResponse, getDefaultTimeRange } from '@grafana/data';
import { OpenFeature, TypedInMemoryProvider } from '@openfeature/web-sdk';
import { of } from 'rxjs';
import { NATURAL_LANGUAGE_SQL_FLAG } from 'featureFlags';
import { SqlEditor } from './SqlEditor';
import * as ui from '@grafana/ui';
import { mockDatasource } from '__mocks__/datasource';
import { EditorType } from 'types/sql';
import { selectors } from 'selectors';
import { getDefaultTimeRange, LoadingState } from '@grafana/data';

const mockBackendSrv = { get: jest.fn(), post: jest.fn() };

jest.mock('@grafana/runtime', () => ({
  ...jest.requireActual('@grafana/runtime'),
  getBackendSrv: () => mockBackendSrv,
}));

const mockCompletionDispose = jest.fn();
const mockFormattingDispose = jest.fn();

// Mock the Monaco editor types
const mockMonaco = {
  KeyMod: {
    CtrlCmd: 2048,
    Shift: 1024,
  },
  KeyCode: {
    Enter: 3,
  },
  MarkerSeverity: {
    Error: 8,
  },
  editor: {
    setModelMarkers: jest.fn(),
  },
  languages: {
    getLanguages: () => [],
    register: jest.fn(),
    setMonarchTokensProvider: jest.fn(),
    registerCompletionItemProvider: jest.fn(() => ({ dispose: mockCompletionDispose })),
    registerDocumentFormattingEditProvider: jest.fn(() => ({ dispose: mockFormattingDispose })),
  },
};

// Mock the editor instance with all required methods
const mockEditor = (value: string) => ({
  getValue: () => value,
  getDomNode: () => ({
    style: { width: '100', height: '100' },
  }),
  getContentHeight: () => 100,
  layout: jest.fn(),
  onDidContentSizeChange: jest.fn(),
  onDidChangeModelContent: jest.fn(),
  onKeyUp: jest.fn(),
  addAction: jest.fn(),
  getModel: () => ({
    getValue: () => value,
    onDidChangeContent: jest.fn(),
  }),
  updateOptions: jest.fn(),
  setValue: jest.fn(),
  dispose: jest.fn(),
});

// Add monaco to the window object as it's expected by sqlProvider
(window as any).monaco = mockMonaco;

let mockEditorInstance: ReturnType<typeof mockEditor>;
let mockCodeEditorWordWrap: boolean | undefined;
// When set, the editor mounts only once the test calls mockMountEditor, as Monaco can mount after the first render.
let mockDeferMount = false;
let mockMountEditor: (() => void) | undefined;

jest.mock('@grafana/ui', () => ({
  ...jest.requireActual<typeof ui>('@grafana/ui'),
  CodeEditor: function CodeEditor({
    onEditorDidMount,
    onEditorWillUnmount,
    value,
    wordWrap,
  }: {
    onEditorDidMount: any;
    onEditorWillUnmount?: () => void;
    value: string;
    wordWrap?: boolean;
  }) {
    mockCodeEditorWordWrap = wordWrap;
    // Like the real editor, it mounts once for its text, not again whenever the callbacks change.
    const callbacks = React.useRef({ onEditorDidMount, onEditorWillUnmount });
    React.useEffect(() => {
      callbacks.current = { onEditorDidMount, onEditorWillUnmount };
    });
    React.useEffect(() => {
      const latest = callbacks.current;
      const mount = () => {
        mockEditorInstance = mockEditor(value);
        latest.onEditorDidMount?.(mockEditorInstance, mockMonaco);
      };
      if (mockDeferMount) {
        mockMountEditor = mount;
      } else {
        mount();
      }
      return () => {
        callbacks.current.onEditorWillUnmount?.();
      };
    }, [value]);

    return <div data-testid="code-editor">{value}</div>;
  },
}));

describe('SQL Editor', () => {
  beforeEach(() => {
    // Reset the mock editor instance before each test
    mockEditorInstance = undefined as any;
    mockCompletionDispose.mockClear();
    mockFormattingDispose.mockClear();
    mockMonaco.languages.registerCompletionItemProvider.mockClear();
    mockMonaco.languages.registerDocumentFormattingEditProvider.mockClear();
    mockMonaco.editor.setModelMarkers.mockClear();
  });

  it('marks where the last run failed, and clears the marker when the text changes', () => {
    const rawSql =
      "SELECT toStartOfInterval(Timestamp, INTERVAL 1 HOUR) AS t\n  concat(ServiceName, ' ', SeverityText) AS s\nFROM otel_logs";
    const message =
      "error querying the database: code: 62, message: Syntax error: failed at position 61 (concat) (line 2, col 3): concat(ServiceName, ' ', SeverityText) AS s. Expected one of: token, Comma, FROM";

    render(
      <SqlEditor
        query={{ pluginVersion: '', rawSql, refId: 'A', editorType: EditorType.SQL }}
        onChange={jest.fn()}
        onRunQuery={jest.fn()}
        datasource={mockDatasource}
        data={{
          state: LoadingState.Error,
          series: [],
          timeRange: getDefaultTimeRange(),
          errors: [{ refId: 'A', message }],
        }}
      />
    );

    expect(mockMonaco.editor.setModelMarkers).toHaveBeenLastCalledWith(expect.anything(), 'clickhouse-query-error', [
      expect.objectContaining({ startLineNumber: 2, startColumn: 3, endColumn: 9, severity: 8, source: 'ClickHouse' }),
    ]);

    const onContentChange = (mockEditorInstance.onDidChangeModelContent as jest.Mock).mock.calls[0][0];
    onContentChange();
    expect(mockMonaco.editor.setModelMarkers).toHaveBeenLastCalledWith(expect.anything(), 'clickhouse-query-error', []);
  });

  describe('the errors of a run', () => {
    const rawSql = 'SELECT ServiceNme FROM otel_logs';
    const message =
      "error querying the database: code: 47, message: Unknown expression identifier `ServiceNme`. Maybe you meant: ['ServiceName']. In scope SELECT ServiceNme FROM otel_logs";
    const failedRun = {
      state: LoadingState.Error,
      series: [],
      timeRange: getDefaultTimeRange(),
      errors: [{ refId: 'A', message }],
    };
    const editor = (data?: typeof failedRun) => (
      <SqlEditor
        query={{ pluginVersion: '', rawSql, refId: 'A', editorType: EditorType.SQL }}
        onChange={jest.fn()}
        onRunQuery={jest.fn()}
        datasource={mockDatasource}
        data={data}
      />
    );
    const unknownColumn = [expect.objectContaining({ startLineNumber: 1, startColumn: 8, endColumn: 18 })];

    it('are marked when they arrive after the editor mounted', () => {
      const { rerender } = render(editor());
      expect(mockMonaco.editor.setModelMarkers).not.toHaveBeenCalledWith(
        expect.anything(),
        'clickhouse-query-error',
        unknownColumn
      );

      rerender(editor(failedRun));
      expect(mockMonaco.editor.setModelMarkers).toHaveBeenLastCalledWith(
        expect.anything(),
        'clickhouse-query-error',
        unknownColumn
      );
    });

    it('are marked when the editor mounts after the first render', () => {
      mockDeferMount = true;
      try {
        render(editor(failedRun));
        expect(mockMonaco.editor.setModelMarkers).not.toHaveBeenCalled();

        act(() => mockMountEditor?.());
        expect(mockMonaco.editor.setModelMarkers).toHaveBeenLastCalledWith(
          expect.anything(),
          'clickhouse-query-error',
          unknownColumn
        );
      } finally {
        mockDeferMount = false;
        mockMountEditor = undefined;
      }
    });
  });

  it('wraps long lines', () => {
    render(
      <SqlEditor
        query={{ pluginVersion: '', rawSql: 'SELECT 1', refId: 'A', editorType: EditorType.SQL }}
        onChange={jest.fn()}
        onRunQuery={jest.fn()}
        datasource={mockDatasource}
      />
    );
    expect(mockCodeEditorWordWrap).toBe(true);
  });

  it('marks an unknown column the last run named', () => {
    const rawSql = 'SELECT ServiceNme FROM otel_logs';
    const message =
      "error querying the database: code: 47, message: Unknown expression identifier `ServiceNme`. Maybe you meant: ['ServiceName']. In scope SELECT ServiceNme FROM otel_logs";

    render(
      <SqlEditor
        query={{ pluginVersion: '', rawSql, refId: 'A', editorType: EditorType.SQL }}
        onChange={jest.fn()}
        onRunQuery={jest.fn()}
        datasource={mockDatasource}
        data={{
          state: LoadingState.Error,
          series: [],
          timeRange: getDefaultTimeRange(),
          errors: [{ refId: 'A', message }],
        }}
      />
    );

    expect(mockMonaco.editor.setModelMarkers).toHaveBeenLastCalledWith(expect.anything(), 'clickhouse-query-error', [
      expect.objectContaining({
        startLineNumber: 1,
        startColumn: 8,
        endColumn: 18,
        message: 'Unknown column "ServiceNme". Did you mean "ServiceName"?',
      }),
    ]);
  });

  it('Should display sql in the editor', () => {
    const rawSql = 'foo';
    render(
      <SqlEditor
        query={{ pluginVersion: '', rawSql, refId: 'A', editorType: EditorType.SQL }}
        onChange={jest.fn()}
        onRunQuery={jest.fn()}
        datasource={mockDatasource}
      />
    );
    expect(screen.queryByText(rawSql)).toBeInTheDocument();
  });

  it('commits a min interval without rewriting format, then re-runs the query', () => {
    const rawSql = 'select 1';
    const onChange = jest.fn();
    const onRunQuery = jest.fn();

    render(
      <SqlEditor
        // No queryType, and a non-default format: the shape a provisioned or
        // hand-authored SQL model has. saveChanges would reset format to Table.
        query={{ pluginVersion: '', rawSql, refId: 'A', editorType: EditorType.SQL, format: 2 }}
        onChange={onChange}
        onRunQuery={onRunQuery}
        datasource={mockDatasource}
      />
    );

    const input = screen.getByTestId(selectors.components.QueryEditor.MinIntervalEditor.input);
    fireEvent.change(input, { target: { value: '5m' } });
    fireEvent.blur(input);

    expect(onChange).toHaveBeenCalledWith(
      expect.objectContaining({ minInterval: '5m', format: 2, editorType: EditorType.SQL })
    );
    expect(onRunQuery).toHaveBeenCalledTimes(1);
  });

  // This unit test checks that the shortcut was set and is associated with 'run-query'
  it('Should have the run-query action with the Ctrl + Enter keybinding', () => {
    const mockOnRunQuery = jest.fn();
    const rawSql = 'SELECT 1';

    render(
      <SqlEditor
        query={{ pluginVersion: '', rawSql, refId: 'A', editorType: EditorType.SQL }}
        onChange={jest.fn()}
        onRunQuery={mockOnRunQuery}
        datasource={mockDatasource}
      />
    );

    // Verify that we have a mock editor instance
    expect(mockEditorInstance).toBeDefined();

    // Get the addAction mock
    // It expects the id, label, keybindings and to run on mockOnRunQuery
    const addActionMock = mockEditorInstance.addAction as jest.Mock;

    // Verify addAction was called
    expect(addActionMock).toHaveBeenCalled();

    // Get the registered action
    const registeredAction = addActionMock.mock.calls[0][0];

    // Verify it's the run-query action
    expect(registeredAction.id).toBe('run-query');
    expect(registeredAction.label).toBe('Run Query');

    // Verify keybinding is correct
    expect(registeredAction.keybindings).toEqual([mockMonaco.KeyMod.CtrlCmd | mockMonaco.KeyCode.Enter]);
    expect(registeredAction.keybindings).not.toEqual([mockMonaco.KeyMod.Shift | mockMonaco.KeyCode.Enter]);

    // Trigger the action
    registeredAction.run(mockEditorInstance);

    // Verify mockOnRunQuery was called once
    expect(mockOnRunQuery).toHaveBeenCalledTimes(1);
  });

  it('disposes Monaco language providers when the editor unmounts', () => {
    const rawSql = 'SELECT 1';

    const { unmount } = render(
      <SqlEditor
        query={{ pluginVersion: '', rawSql, refId: 'A', editorType: EditorType.SQL }}
        onChange={jest.fn()}
        onRunQuery={jest.fn()}
        datasource={mockDatasource}
      />
    );

    expect(mockMonaco.languages.registerCompletionItemProvider).toHaveBeenCalledTimes(1);
    expect(mockMonaco.languages.registerDocumentFormattingEditProvider).toHaveBeenCalledTimes(1);
    expect(mockCompletionDispose).not.toHaveBeenCalled();
    expect(mockFormattingDispose).not.toHaveBeenCalled();

    unmount();

    expect(mockCompletionDispose).toHaveBeenCalledTimes(1);
    expect(mockFormattingDispose).toHaveBeenCalledTimes(1);
  });

  it('puts generated SQL in the query without running it', async () => {
    await OpenFeature.setProviderAndWait(
      'internal-grafana-core',
      new TypedInMemoryProvider({
        [NATURAL_LANGUAGE_SQL_FLAG]: { variants: { on: true }, defaultVariant: 'on', disabled: false },
      })
    );
    mockBackendSrv.get.mockResolvedValue({ details: { llmProvider: { configured: true } } });
    mockBackendSrv.post.mockResolvedValue({
      choices: [{ message: { role: 'assistant', content: 'SELECT 1' } }],
    });
    const querySpy = jest.spyOn(mockDatasource, 'query').mockReturnValue(of({ data: [] } as DataQueryResponse));
    jest.spyOn(mockDatasource, 'fetchTables').mockResolvedValue([]);
    jest.spyOn(mockDatasource, 'fetchTableFunctions').mockResolvedValue([]);
    jest.spyOn(mockDatasource, 'getEditorColumnsCached').mockResolvedValue([]);
    const onChange = jest.fn();
    const onRunQuery = jest.fn();

    render(
      <SqlEditor
        query={{ pluginVersion: '', rawSql: '', refId: 'A', editorType: EditorType.SQL }}
        onChange={onChange}
        onRunQuery={onRunQuery}
        datasource={mockDatasource}
        range={getDefaultTimeRange()}
      />
    );
    await userEvent.type(await screen.findByRole('textbox', { name: 'Ask a question' }), 'one');
    await userEvent.click(screen.getByRole('button', { name: 'Generate SQL' }));

    await waitFor(() => expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ rawSql: 'SELECT 1' })));
    expect(onRunQuery).not.toHaveBeenCalled();
    expect(querySpy.mock.calls.map(([request]) => request.targets[0].rawSql)).toEqual([
      'EXPLAIN PLAN SELECT 1\nSETTINGS max_execution_time=5',
    ]);

    jest.restoreAllMocks();
    await OpenFeature.clearProviders();
  });
});
