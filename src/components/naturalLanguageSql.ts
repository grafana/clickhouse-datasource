import { TimeRange } from '@grafana/data';
import { pluginMacros } from 'ch-parser/pluginMacros';
import { getTable } from 'data/ast';
import { Datasource } from 'data/CHDatasource';
import { chatCompletion, ChatMessage } from './llmApp';
import { findBlockedReference } from './sqlGuard';

const MAX_LISTED_TABLES = 50;
const MAX_DESCRIBED_TABLES = 3;
const MAX_COLUMNS = 100;

type SchemaSource = Pick<
  Datasource,
  'getDefaultDatabase' | 'getDefaultTable' | 'fetchTables' | 'getEditorColumnsCached'
>;

export interface DescribedSchema {
  text: string;
  database: string;
  knownTables: string[];
}

export interface GenerateSqlOptions {
  question: string;
  currentSql: string;
  datasource: SchemaSource & Pick<Datasource, 'explainError' | 'fetchTableFunctions'>;
  range?: TimeRange;
}

const SYSTEM_PROMPT = [
  'You write ClickHouse SQL for a Grafana panel.',
  'Reply with one ClickHouse SELECT query and nothing else: no explanation and no Markdown.',
  'Use only the tables and columns in the schema. Prefer the selected table.',
  'Do not call table functions such as url() or remote(), and do not add a SETTINGS clause.',
  'Use the Grafana macros below where they fit, for example $__timeFilter(column) to limit rows to the dashboard time range.',
  'Macros:',
  ...pluginMacros.map(
    (macro) => `- ${macro.name}: ${macro.documentation}${macro.example ? `. Example: ${macro.example}` : ''}`
  ),
].join('\n');

const selectedTable = (currentSql: string, datasource: SchemaSource) => {
  const fromSql = getTable(currentSql);
  const name = fromSql && !fromSql.includes('$') ? fromSql : datasource.getDefaultTable();
  if (!name) {
    return { database: datasource.getDefaultDatabase(), table: undefined };
  }
  const dot = name.indexOf('.');
  return dot < 0
    ? { database: datasource.getDefaultDatabase(), table: name }
    : { database: name.slice(0, dot), table: name.slice(dot + 1) };
};

/** Describes the selected database and up to three of its tables: the selected one and any the question names. */
export const describeSchema = async (
  question: string,
  currentSql: string,
  datasource: SchemaSource
): Promise<DescribedSchema> => {
  const { database, table } = selectedTable(currentSql, datasource);
  const tables = await datasource.fetchTables(database);
  const words = new Set(question.toLowerCase().split(/\W+/));
  const described = [...new Set([table, ...tables.filter((name) => words.has(name.toLowerCase()))])]
    .filter((name): name is string => name !== undefined)
    .slice(0, MAX_DESCRIBED_TABLES);
  const columns = await Promise.all(described.map((name) => datasource.getEditorColumnsCached(database, name)));

  const listed = tables.slice(0, MAX_LISTED_TABLES);
  const text = [
    `Database: ${database}`,
    tables.length > MAX_LISTED_TABLES
      ? `Tables (first ${MAX_LISTED_TABLES} of ${tables.length}): ${listed.join(', ')}`
      : `Tables: ${listed.join(', ')}`,
    ...(table ? [`Selected table: ${database}.${table}`] : []),
    ...described.map((name, i) =>
      [
        `Columns of ${database}.${name}:`,
        ...columns[i].slice(0, MAX_COLUMNS).map((column) => `- ${column.name} ${column.type}`),
      ].join('\n')
    ),
  ].join('\n');
  return { text, database, knownTables: [...new Set([...listed, ...described])] };
};

/** Takes the SQL out of a reply, dropping a Markdown code fence and a trailing semicolon. */
export const extractSql = (content: string) => {
  const fenced = /```(?:sql)?\s*([\s\S]*?)```/i.exec(content);
  return (fenced ? fenced[1] : content).trim().replace(/;\s*$/, '');
};

const complete = async (messages: ChatMessage[]) => extractSql(await chatCompletion(messages));

/**
 * Asks the LLM for a query that answers `question` and checks it with EXPLAIN. A rejected query goes back to
 * the model once with ClickHouse's error. Throws that error when the second query is rejected too, and throws
 * without EXPLAIN when a query calls a table function or reads a table the prompt did not name.
 */
export const generateSql = async ({ question, currentSql, datasource, range }: GenerateSqlOptions) => {
  const [{ text: schema, database, knownTables }, tableFunctions] = await Promise.all([
    describeSchema(question, currentSql, datasource),
    datasource.fetchTableFunctions(),
  ]);
  const check = async (sql: string) => {
    const blocked = findBlockedReference(sql, { tableFunctions, database, knownTables });
    if (blocked !== undefined) {
      throw new Error(blocked);
    }
    return datasource.explainError(sql, range);
  };
  const messages: ChatMessage[] = [
    { role: 'system', content: SYSTEM_PROMPT },
    {
      role: 'user',
      content: [
        `Schema:\n${schema}`,
        ...(currentSql.trim() ? [`Current query:\n${currentSql}`] : []),
        `Question: ${question}`,
      ].join('\n\n'),
    },
  ];

  const sql = await complete(messages);
  const error = await check(sql);
  if (error === undefined) {
    return sql;
  }

  const retried = await complete([
    ...messages,
    { role: 'assistant', content: sql },
    { role: 'user', content: `ClickHouse rejected that query:\n${error}\n\nReply with a corrected query only.` },
  ]);
  const retryError = await check(retried);
  if (retryError !== undefined) {
    throw new Error(retryError);
  }
  return retried;
};
