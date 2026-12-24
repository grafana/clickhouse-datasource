import { getTemplateSrv } from '@grafana/runtime';
import { Monaco, monacoTypes } from '@grafana/ui';
import { Range } from './sqlProvider';
import { keywords, Token, TokenType } from 'ch-parser/types';
import { SqlFunction, TableColumn } from 'types/queryBuilder';
import { pluginMacros } from 'ch-parser/pluginMacros';
import { quoteColumnIfUnsafe } from 'data/jsonPath';
import { Lexer } from 'ch-parser/lexer';
import {
  ClauseType,
  FromQueryNode,
  IdentifierQueryNode,
  parseSelect,
  QueryNode,
  QueryNodeType,
  SelectQueryNode,
} from 'ch-parser/parser';
import { selectListItems, unquoteIdentifier } from 'ch-parser/spans';

declare const monaco: Monaco;
export interface Schema {
  databases: () => Promise<string[]>;
  tables: (db?: string) => Promise<string[]>;
  columns: (db: string, table: string) => Promise<TableColumn[]>;
  functions: () => Promise<SqlFunction[]>;
  /** Keys found in a Map column, for completion inside `column['…']`. */
  mapKeys?: (db: string, table: string, column: string) => Promise<string[]>;
  defaultDatabase?: string;
}

// A CTE that the FROM of the cursor's select level reads from, with the CTEs visible there.
interface CursorCte {
  name: string;
  body: SelectQueryNode;
  scope: Map<string, SelectQueryNode>;
  // The CTE bodies around the cursor, which are still being defined there.
  resolving: Set<SelectQueryNode>;
}

interface CursorData {
  clause: ClauseType;
  identifiers: string[];
  database?: string;
  table?: string;
  prefix?: string;
  cte?: CursorCte;

  begin: number;
  end: number;
}

function getCursorInSelectQueryNode(
  root: SelectQueryNode,
  cursorPosition: number,
  outerScope: Map<string, SelectQueryNode> = new Map(),
  resolving: Set<SelectQueryNode> = new Set()
): CursorData {
  // A query that starts with WITH has no SELECT token until its outer SELECT is typed, for example
  // while the cursor is still in the first CTE body.
  const head = root.token ?? root.children?.[0]?.token;
  const cursorData: CursorData = {
    clause: ClauseType.None,
    identifiers: [],
    begin: head?.begin ?? 0,
    end: head?.end ?? 0,
  };

  if (root.token && cursorPosition > root.token.end) {
    cursorData.clause = ClauseType.Select;
  }

  // The CTEs defined at this level and the ones around it; an inner name wins.
  const scope = new Map([...outerScope, ...(root.withAliases ?? [])]);
  if (root.from) {
    cursorData.database = root.from.database;
    cursorData.table = root.from.table;
    // Inside a CTE body the CTE's own name reads the table, as in ClickHouse.
    const body = cteNamedBy(root.from, scope);
    if (body && !resolving.has(body)) {
      cursorData.cte = { name: root.from.table!, body, scope, resolving };
    }
  }

  if (!root.children) {
    return cursorData;
  }

  for (const node of root.children) {
    switch (node.type) {
      case QueryNodeType.Select:
        const selectNode = node as SelectQueryNode;
        const isCteBody = [...(root.withAliases?.values() ?? [])].includes(selectNode);
        const nestedCursorData = getCursorInSelectQueryNode(
          selectNode,
          cursorPosition,
          scope,
          isCteBody ? new Set([...resolving, selectNode]) : resolving
        );
        // +1/-1 to exclude subquery parenthesis
        if (cursorPosition >= nestedCursorData.begin - 1 && cursorPosition <= nestedCursorData.end + 1) {
          return nestedCursorData;
        }

        break;
      default:
        cursorData.end = node.token.end;
        if (node.type === QueryNodeType.From) {
          const fromNode = node as FromQueryNode;
          const dbLen = fromNode.database?.length || 0;
          const separatorLen = dbLen > 0 ? 1 : 0;
          const tableLen = fromNode.table?.length || 0;
          const extendedTokenLen = dbLen + separatorLen + tableLen;
          cursorData.end = fromNode.token.end + extendedTokenLen;

          if ((node as FromQueryNode).prefix) {
            cursorData.prefix = (node as FromQueryNode).prefix;
          }
        }

        if (
          node.token.type === TokenType.QuotedIdentifier ||
          node.type === QueryNodeType.Identifier ||
          (node.token.type === TokenType.BareWord && !node.token.isKeyword())
        ) {
          if (node.type === QueryNodeType.Identifier) {
            cursorData.identifiers.push((node as IdentifierQueryNode).prefix || node.token.text);
          } else {
            cursorData.identifiers.push(node.token.text);
          }
        }

        if (node.type === QueryNodeType.Identifier && cursorPosition === node.token.end) {
          cursorData.prefix = (node as IdentifierQueryNode).prefix;
        }

        if (cursorPosition < node.token.begin) {
          break;
        } else if (cursorPosition > node.token.end && node.clause !== ClauseType.None) {
          cursorData.clause = node.clause;
        }
    }
  }

  // In a FROM position the target being typed is the outer FROM or the last JOIN
  // whose keyword the cursor has passed. The parser reads a JOIN target as a From
  // node too, as it does a FROM inside a function call (`EXTRACT(DAY FROM ts)`),
  // which is not a target. When the target is `$`-prefixed (`${t}` or `${db}.`,
  // as in the typingVariable check below), surface it so a JOIN target gets
  // variable completions, not just the first FROM. The clause guard keeps this
  // from changing a later clause's column context.
  if (cursorData.clause === ClauseType.From) {
    let target: FromQueryNode | undefined;
    for (const node of root.children) {
      if (
        node.type === QueryNodeType.From &&
        (node === root.from || node.token.matchKeyword('JOIN')) &&
        node.token.end < cursorPosition
      ) {
        target = node;
      }
    }
    if (target && (target.table || target.database || '').startsWith('$')) {
      cursorData.database = target.database;
      cursorData.table = target.table;
    }
  }

  return cursorData;
}

export async function getSuggestions(
  text: string,
  schema: Schema,
  range: Range,
  cursorPosition: number,
  // Set when a typed quote asked for suggestions: only Map keys inside `column['` answer it.
  onlyMapKeys = false
): Promise<monacoTypes.languages.CompletionItem[]> {
  const selectNode = parseSelect(text);

  if (!selectNode) {
    return [];
  }

  const mapKeys = await getMapKeySuggestions(text, cursorPosition, selectNode, schema, range);
  if (mapKeys?.length) {
    return mapKeys;
  }
  if (onlyMapKeys) {
    return [];
  }

  const cursorData = getCursorInSelectQueryNode(selectNode, cursorPosition);

  const results = await getSuggestionsFromCursorData(
    cursorData,
    schema,
    range,
    text,
    typedVariableStart(text, cursorPosition)
  );
  return dedupeSuggestions(results);
}

/**
 * How much of a variable reference is typed before the name at the cursor: '$', '${', or nothing.
 * Monaco treats `$` and `{` as word separators, so they stay in place and the suggestion replaces
 * only the name typed after them. `closed` is whether a `}` comes right after the cursor, which
 * closes the variable only after `${`.
 */
export interface TypedVariableStart {
  start: '' | '$' | '${';
  closed: boolean;
}

function typedVariableStart(text: string, cursorPosition: number): TypedVariableStart {
  const match = /(\$\{?)\w*$/.exec(text.substring(0, cursorPosition));
  const start = !match ? '' : match[1] === '${' ? '${' : '$';
  return { start, closed: text[cursorPosition] === '}' };
}

function dedupeSuggestions(items: monacoTypes.languages.CompletionItem[]): monacoTypes.languages.CompletionItem[] {
  const seen = new Set<string>();
  return items.filter((item) => {
    const label = typeof item.label === 'string' ? item.label : item.label.label;
    const key = JSON.stringify([label, item.kind, item.insertText]);
    if (seen.has(key)) {
      return false;
    }
    seen.add(key);
    return true;
  });
}

async function getSuggestionsFromCursorData(
  data: CursorData,
  schema: Schema,
  range: Range,
  text: string,
  typed: TypedVariableStart = { start: '', closed: false }
): Promise<monacoTypes.languages.CompletionItem[]> {
  let results: monacoTypes.languages.CompletionItem[] = [];

  if (data.database && (data.database.includes('"') || data.database.includes('`'))) {
    data.database = data.database.substring(1, data.database.length - 1);
  }
  if (data.table && (data.table.includes('"') || data.table.includes('`'))) {
    data.table = data.table.substring(1, data.table.length - 1);
  }

  const mapping = {
    [ClauseType.None]: 'keyword',
    [ClauseType.With]: 'column',
    [ClauseType.Select]: 'column',
    [ClauseType.From]: 'database_or_table',
    [ClauseType.Join]: 'database_or_table',
    [ClauseType.Where]: 'column',
    [ClauseType.GroupBy]: 'column',
    [ClauseType.Having]: 'column',
    [ClauseType.OrderBy]: 'column',
    [ClauseType.Limit]: 'keyword',
    [ClauseType.Identifier]: 'column',
  };

  if (data.database && !data.table) {
    mapping[ClauseType.From] = 'table';
    mapping[ClauseType.Join] = 'table';
  } else if (data.table && !data.database) {
    mapping[ClauseType.From] = 'database_or_table';
    mapping[ClauseType.Join] = 'database_or_table';
  } else if (data.database && data.table) {
    mapping[ClauseType.From] = 'table';
    mapping[ClauseType.Join] = 'table';
  }

  const contextType = mapping[data.clause];

  const db = data.database || schema.defaultDatabase || 'default';
  // A `$`-prefixed FROM target means the user is typing a Grafana variable as
  // the table (e.g. the shipped `FROM ${database}.otel_traces`), so offer
  // variables there alongside databases and tables.
  const typingVariable = (data.table || data.database || '').startsWith('$');
  switch (contextType) {
    case 'database':
      results = await fetchDatabaseSuggestions(schema, range);
      break;

    case 'database_or_table':
      const databases = await fetchDatabaseSuggestions(schema, range, data.prefix);
      const defaultTables = await fetchTableSuggestions(schema, range, db, data.prefix);

      results = [...databases, ...defaultTables];
      if (typingVariable) {
        results.push(...(await getVariableSuggestions(range, typed)));
      }
      break;

    case 'table':
      results = await fetchTableSuggestions(schema, range, db, data.prefix);
      if (typingVariable) {
        results.push(...(await getVariableSuggestions(range, typed)));
      }
      break;

    case 'column':
      const macros = await getMacroSuggestions(range, data.prefix);
      results.push(...macros);
      const variables = await getVariableSuggestions(range, typed);
      results.push(...variables);

      // After a bare `$` Monaco has an empty word to match on, because `$` is a word
      // separator, so it filters nothing and the order is pure sortText. NULL sorts above
      // every macro there, so it has to exclude itself by prefix the way columns already do.
      if (!data.prefix || 'null'.startsWith(data.prefix.toLowerCase())) {
        results.push({
          label: 'NULL',
          insertText: 'NULL',
          sortText: '!!!NULL',
          kind: monaco.languages.CompletionItemKind.Keyword,
          documentation: '',
          range,
        });
      }

      const sqlFunctions = await fetchFunctionSuggestions(schema, range);
      results.push(...sqlFunctions);

      if (data.cte) {
        results.push(...(await fetchCteFieldSuggestions(schema, range, text, data.cte, data.prefix)));
      } else if (data.table) {
        const database = data.database || schema.defaultDatabase || 'default';
        const columns = await fetchFieldSuggestions(schema, range, database, data.table, data.prefix);
        results.push(...columns);
      }

      break;
    case 'keyword':
      results = Array.from(keywords).map((keyword) => ({
        label: keyword,
        insertText: keyword,
        kind: monaco.languages.CompletionItemKind.Keyword,
        documentation: '',
        range,
      }));
      break;
  }

  return results;
}

async function fetchDatabaseSuggestions(schema: Schema, range: Range, prefix?: string) {
  const databases = await schema.databases();
  return databases.map((val) => {
    let quoteType = '';
    if (prefix && prefix.startsWith('"')) {
      quoteType = '"';
    } else if (prefix && prefix.startsWith('`')) {
      quoteType = '`';
    }
    const quoteClosed = val.endsWith(quoteType);

    return {
      label: val,
      kind: monaco.languages.CompletionItemKind.Module,
      detail: 'Database',
      documentation: 'Database',
      insertText: quoteType ? `${val}${quoteClosed ? '' : quoteType}` : val,
      insertTextRules: monaco.languages.CompletionItemInsertTextRule.InsertAsSnippet,
      range,
    };
  });
}

async function fetchTableSuggestions(schema: Schema, range: Range, database: string, prefix?: string) {
  const tables = await schema.tables(database);
  return tables.map((val) => {
    let quoteType = '';
    if (prefix && prefix.startsWith('"')) {
      quoteType = '"';
    } else if (prefix && prefix.startsWith('`')) {
      quoteType = '`';
    }
    const quoteClosed = val.endsWith(quoteType);

    return {
      label: val,
      kind: monaco.languages.CompletionItemKind.Class,
      detail: 'Table',
      documentation: 'Table',
      insertText: quoteType ? `${val}${quoteClosed ? '' : quoteType}` : val,
      insertTextRules: monaco.languages.CompletionItemInsertTextRule.InsertAsSnippet,
      range,
    };
  });
}

// Backtick-quote the segments that are not plain identifiers, so an inserted
// JSON path such as payload.`weird key` parses.
// Written bare, these words are a modifier, an operator or a literal to ClickHouse rather than a
// column, so a column or alias with one of these names needs quotes.
const NON_COLUMN_WORDS = new Set(['ALL', 'DISTINCT', 'TOP', 'NOT', 'NULL', 'TRUE', 'FALSE', 'INF', 'NAN']);
const quoteColumnSegments = (name: string): string =>
  name
    .split('.')
    .map((segment) => (NON_COLUMN_WORDS.has(segment.toUpperCase()) ? `\`${segment}\`` : quoteColumnIfUnsafe(segment)))
    .join('.');

async function fetchFieldSuggestions(schema: Schema, range: Range, db: string, table: string, prefix?: string) {
  return columnSuggestions(await schema.columns(db, table), range, prefix);
}

// The CTE an unqualified FROM target names, when one with that name is in scope.
function cteNamedBy(from: FromQueryNode, scope: Map<string, SelectQueryNode>): SelectQueryNode | undefined {
  if (!from.table || from.database || from.isTableFunction) {
    return undefined;
  }
  return scope.get(from.table);
}

// The end offset of the last token under `node`.
function nodeEnd(node: QueryNode): number {
  return Math.max(node.token?.end ?? 0, ...(node.children ?? []).map(nodeEnd));
}

interface CteColumns {
  // The names the CTE's select list gives: aliases and lone column names.
  names: string[];
  // The tables whose columns reach the CTE through `*`.
  tables: Array<{ database?: string; table: string }>;
}

// The columns a CTE body exposes. `*` is followed through CTEs and FROM subqueries to the tables
// they read. `seen` holds the CTEs being resolved.
function cteColumns(
  text: string,
  body: SelectQueryNode,
  outerScope: Map<string, SelectQueryNode>,
  seen = new Set<SelectQueryNode>()
): CteColumns {
  const columns: CteColumns = { names: [], tables: [] };
  if (!body.token || seen.has(body)) {
    return columns;
  }
  seen.add(body);

  const scope = new Map([...outerScope, ...(body.withAliases ?? [])]);
  // In a UNION or another set operation, the first select names the columns.
  const select = body.firstSelect ?? body.token;
  const end = body.firstSetOperator?.begin ?? nodeEnd(body);
  const from = body.from && body.from.token.begin < end ? body.from : undefined;
  for (const item of selectListItems(text, select.end, from?.token.begin ?? end)) {
    if (item.outputName) {
      columns.names.push(item.outputName);
    }
    if (!item.wildcard || !from) {
      continue;
    }
    // A CTE that is still being resolved names the table there, as in ClickHouse: the inner `logs` of
    // `WITH logs AS (SELECT * FROM logs)` reads the table.
    const cte = cteNamedBy(from, scope);
    const source = (cte && !seen.has(cte) ? cte : undefined) ?? from.subquery;
    if (source) {
      const inner = cteColumns(text, source, scope, seen);
      columns.names.push(...inner.names);
      columns.tables.push(...inner.tables);
    } else if (from.table && !from.isTableFunction) {
      const table = unquoteIdentifier(from.table);
      const database = from.database === undefined ? undefined : unquoteIdentifier(from.database);
      if (table !== undefined && (from.database === undefined || database !== undefined)) {
        columns.tables.push({ database, table });
      }
    }
  }
  return columns;
}

async function fetchCteFieldSuggestions(schema: Schema, range: Range, text: string, cte: CursorCte, prefix?: string) {
  const { names, tables } = cteColumns(text, cte.body, cte.scope, new Set(cte.resolving));
  const suggestions: monacoTypes.languages.CompletionItem[] = [];
  for (const { database, table } of tables) {
    const db = database || schema.defaultDatabase || 'default';
    suggestions.push(...(await fetchFieldSuggestions(schema, range, db, table, prefix)));
  }
  // The schema knows no type for a column the CTE computes, so the detail names the CTE instead.
  const named = names.map((name): TableColumn => ({
    name,
    label: name,
    type: `Column of ${cte.name}`,
    picklistValues: [],
  }));
  suggestions.push(...columnSuggestions(named, range, prefix));
  return suggestions;
}

function columnSuggestions(columns: TableColumn[], range: Range, prefix?: string) {
  // Monaco replaces and scores only the word at the cursor, and `.` ends a word,
  // so the insert and filter texts start after the last dot of the prefix.
  const typedSegments = prefix ? prefix.lastIndexOf('.') + 1 : 0;
  return columns
    .map((c) => ({
      label: c.label!,
      kind: monaco.languages.CompletionItemKind.Field,
      sortText: `!!!!${c.label}`,
      detail: c.type,
      documentation: c.type,
      filterText: c.name.substring(typedSegments),
      insertText: quoteColumnSegments(c.name.substring(typedSegments)),
      range,
    }))
    .filter((c) => !prefix || c.label.toLowerCase().startsWith(prefix.toLowerCase()));
}

// ClickHouse documents its functions in Markdown, with links relative to its own docs site, which
// lead nowhere from Grafana, so those keep only their text.
const relativeLink = /\[([^\[\]]*)\]\((?!https?:\/\/)[^)]*\)/g;
const markdown = (text: string) => text.replace(relativeLink, '$1').trim();

/** The function's syntax, description, arguments and return value, rendered as Markdown. */
export function functionDocumentation(f: SqlFunction): monacoTypes.IMarkdownString {
  const parts = [
    f.syntax?.trim() && '```sql\n' + f.syntax.trim() + '\n```',
    f.description?.trim() && markdown(f.description),
    f.arguments?.trim() && `**Arguments**\n\n${markdown(f.arguments)}`,
    f.returnedValue?.trim() && `**Returned value**\n\n${markdown(f.returnedValue)}`,
    f.aliasTo && `Alias of \`${f.aliasTo}\`.`,
  ].filter((part): part is string => Boolean(part));
  return { value: parts.length > 0 ? parts.join('\n\n') : 'No description.' };
}

async function fetchFunctionSuggestions(schema: Schema, range: Range) {
  // ClickHouse's `__`-prefixed built-ins are query planner helpers, not user-facing SQL.
  // `origin` keeps a user-defined function of the same shape, which reports SQLUserDefined.
  // Matching on the name rather than `categories === 'Internal'` because that category only
  // exists from 26.6, and older servers report it empty for the same functions.
  const sqlFunctions = (await schema.functions()).filter((c) => !(c.name.startsWith('__') && c.origin === 'System'));
  return sqlFunctions.map((c) => ({
    label: c.name,
    kind: monaco.languages.CompletionItemKind.Function,
    sortText: `${c.name}`,
    detail: c.categories || (c.isAggregate && 'Aggregate') || '',
    documentation: functionDocumentation(c),
    insertText: `${c.name}(\${1})`,
    insertTextRules: monaco.languages.CompletionItemInsertTextRule.InsertAsSnippet,
    range,
  }));
}

export function getVariableSuggestions(range: Range, typed: TypedVariableStart = { start: '', closed: false }) {
  const templateSrv = getTemplateSrv();
  if (!templateSrv) {
    return [];
  }
  return templateSrv.getVariables().map((variable) => {
    const label = `\${${variable.name}}`;
    const val = templateSrv.replace(label);
    // Only what is not typed yet, so picking `${service}` after `$` doesn't give `$${service}`.
    // After a bare `$` a `}` at the cursor closes something else, as in `{'a': $}`, so the insert
    // brings its own. After `${` it is the one the editor added when `{` was typed.
    const closing = typed.start === '${' && typed.closed ? '' : '}';
    const insertText =
      typed.start === '${' ? `${variable.name}${closing}` : typed.start === '$' ? `{${variable.name}${closing}` : label;
    return {
      label,
      detail: `(Template Variable) ${val}`,
      kind: monaco.languages.CompletionItemKind.Variable,
      // Monaco matches the word after `$` or `${`, which is part of the name.
      filterText: variable.name,
      sortText: `!!!${label}`,
      documentation: `(Template Variable) ${val}`,
      insertText,
      range,
    };
  });
}

export function getMacroSuggestions(range: Range, prefix?: string) {
  return pluginMacros.map((macro) => {
    const hasPrefix = (prefix || '').includes('$');
    const nameNoPrefix = macro.name.substring(1);

    return {
      label: macro.name,
      detail: `(Plugin Macro) ${macro.columnType || ''}`,
      kind: macro.isFunction
        ? monaco.languages.CompletionItemKind.Function
        : monaco.languages.CompletionItemKind.Variable,
      // Monaco scores candidates against the word under the cursor, and `$` is a word
      // separator, so typing `$__` is scored as `__`. Without this the label only matches
      // at offset 1 and ClickHouse's own `__*` internal functions outrank every macro.
      filterText: nameNoPrefix,
      sortText: `!!${macro.name.substring(3)}`,
      documentation: macro.documentation + (macro.example ? '\nExample output: ' + macro.example : ''),
      insertText: macro.isFunction
        ? `${hasPrefix ? nameNoPrefix : macro.name.replaceAll('$', '\\$')}(\${1})`
        : hasPrefix
          ? nameNoPrefix
          : macro.name,
      insertTextRules: macro.isFunction ? monaco.languages.CompletionItemInsertTextRule.InsertAsSnippet : undefined,
      range,
    };
  });
}

// The cursor in a Map subscript whose key string is still open, as in `LogAttributes['ser` or,
// with the closing quote and bracket added by the editor, `LogAttributes['ser|']`.
interface MapSubscript {
  column: string;
  // The key typed so far, unescaped.
  prefix: string;
  // The key typed so far, as typed.
  typed: string;
  // Offset of the first character of the key, right after the opening quote.
  keyBegin: number;
}

const escapeStringContent = (value: string): string => value.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
const unescapeStringContent = (value: string): string => value.replace(/\\(.)|''/g, (_m, c?: string) => c ?? "'");

function mapSubscriptAt(text: string, cursorPosition: number): MapSubscript | undefined {
  const lexer = new Lexer(text.substring(0, cursorPosition));
  const tokens: Token[] = [];
  for (let token = lexer.nextToken(); !token.isEnd(); token = lexer.nextToken()) {
    if (token.isSignificant()) {
      tokens.push(token);
    }
    if (token.isError()) {
      break;
    }
  }

  const [column, bracket, key] = tokens.slice(-3);
  const isColumn = column?.type === TokenType.QuotedIdentifier || column?.type === TokenType.BareWord;
  if (
    key?.type !== TokenType.ErrorSingleQuoteIsNotClosed ||
    bracket?.type !== TokenType.OpeningSquareBracket ||
    !isColumn
  ) {
    return undefined;
  }

  const typed = text.substring(key.begin + 1, cursorPosition);
  const name = column.type === TokenType.QuotedIdentifier ? unquoteIdentifier(column.text) : column.text;
  if (name === undefined || typed.includes('\n')) {
    return undefined;
  }
  return { column: name, prefix: unescapeStringContent(typed), typed, keyBegin: key.begin + 1 };
}

/**
 * The keys of the Map column being subscripted at the cursor, for the table the cursor's select
 * level reads. Undefined when the cursor is not in a Map subscript, so the usual suggestions apply.
 */
async function getMapKeySuggestions(
  text: string,
  cursorPosition: number,
  root: SelectQueryNode,
  schema: Schema,
  range: Range
): Promise<monacoTypes.languages.CompletionItem[] | undefined> {
  const subscript = mapSubscriptAt(text, cursorPosition);
  if (!subscript || !schema.mapKeys) {
    return undefined;
  }

  const { database, table, cte } = getCursorInSelectQueryNode(root, cursorPosition);
  // A CTE has no columns to look up, as the column suggestions find; the tables it reads with `*`
  // pass theirs through.
  const sources = cte
    ? cteColumns(text, cte.body, cte.scope, new Set(cte.resolving)).tables
    : table
      ? [{ database: database && (unquoteIdentifier(database) ?? database), table: unquoteIdentifier(table) ?? table }]
      : [];
  for (const source of sources) {
    const db = source.database || schema.defaultDatabase || 'default';
    const columns = await schema.columns(db, source.table);
    const mapColumn = columns.find((c) => c.name === subscript.column && c.type.startsWith('Map('));
    if (mapColumn) {
      return mapKeyItems(
        await schema.mapKeys(db, source.table, mapColumn.name),
        mapColumn,
        subscript,
        range,
        cursorPosition
      );
    }
  }
  return undefined;
}

function mapKeyItems(
  keys: string[],
  mapColumn: TableColumn,
  subscript: MapSubscript,
  range: Range,
  cursorPosition: number
): monacoTypes.languages.CompletionItem[] {
  // Monaco replaces only the word at the cursor, and `.` ends a word, but keys such as
  // `service.name` contain dots, so each item replaces everything typed after the quote.
  const keyRange: Range = { ...range, startColumn: range.endColumn - (cursorPosition - subscript.keyBegin) };
  // A key such as it's is typed escaped, it\'s, and may still be half typed, as it\.
  const prefix = subscript.prefix.toLowerCase();
  const typed = subscript.typed.toLowerCase();
  const doubledQuotes = subscript.typed.includes("''");
  return keys
    .filter((key) => key.toLowerCase().startsWith(prefix) || escapeStringContent(key).toLowerCase().startsWith(typed))
    .map((key) => ({
      label: key,
      kind: monaco.languages.CompletionItemKind.Field,
      detail: `Key of ${mapColumn.name}`,
      documentation: `Key of ${mapColumn.name} (${mapColumn.type})`,
      // Monaco matches what is typed after the quote against filterText, so the key is matched in the
      // escape that is typed: it\'s, or it''s with the quote doubled.
      filterText: doubledQuotes ? key.replace(/\\/g, '\\\\').replace(/'/g, "''") : escapeStringContent(key),
      insertText: escapeStringContent(key),
      range: keyRange,
    }));
}
