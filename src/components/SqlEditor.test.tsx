import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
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
    React.useEffect(() => {
      if (onEditorDidMount) {
        mockEditorInstance = mockEditor(value);
        onEditorDidMount(mockEditorInstance, mockMonaco);
      }
      return () => {
        onEditorWillUnmount?.();
      };
    }, [onEditorDidMount, onEditorWillUnmount, value]);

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
