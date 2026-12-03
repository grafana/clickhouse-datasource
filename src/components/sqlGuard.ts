import { Lexer } from 'ch-parser/lexer';
import { pluginMacros } from 'ch-parser/pluginMacros';
import { Token, TokenType } from 'ch-parser/types';

const PURE_TABLE_FUNCTIONS = new Set(
  ['numbers', 'numbers_mt', 'zeros', 'zeros_mt', 'values', 'generate_series', 'generateSeries'].map((name) =>
    name.toLowerCase()
  )
);

// The table functions of ClickHouse 25.8, for servers where system.table_functions cannot be read.
// prettier-ignore
const FALLBACK_TABLE_FUNCTIONS = [
  'arrowflight', 'azureBlobStorage', 'azureBlobStorageCluster', 'cluster', 'clusterAllReplicas', 'cosn', 'deltaLake',
  'deltaLakeAzure', 'deltaLakeCluster', 'deltaLakeLocal', 'deltaLakeS3', 'dictionary', 'executable', 'file',
  'fileCluster', 'format', 'fuzzJSON', 'fuzzQuery', 'gcs', 'generateRandom', 'hdfs', 'hdfsCluster', 'hive', 'hudi',
  'hudiCluster', 'iceberg', 'icebergAzure', 'icebergAzureCluster', 'icebergHDFS', 'icebergHDFSCluster', 'icebergLocal',
  'icebergS3', 'icebergS3Cluster', 'input', 'jdbc', 'loop', 'merge', 'mergeTreeIndex', 'mergeTreeProjection', 'mongodb',
  'mysql', 'null', 'odbc', 'oss', 'postgresql', 'prometheusQuery', 'prometheusQueryRange', 'redis', 'remote',
  'remoteSecure', 's3', 's3Cluster', 'sqlite', 'timeSeriesData', 'timeSeriesMetrics', 'timeSeriesSelector',
  'timeSeriesTags', 'url', 'urlCluster', 'view', 'viewExplain', 'viewIfPermitted', 'ytsaurus',
];

const MACRO_NAMES = new Set(pluginMacros.map((macro) => macro.name));
const VARIABLE_REFERENCE = /\$\{[^}]*\}?|\$[A-Za-z_]\w*|\[\[\s*[A-Za-z_][^\]]*(?:\]\])?/g;

export interface GuardContext {
  /** Table function names from system.table_functions. Empty when the lookup failed. */
  tableFunctions: string[];
  database: string;
  /** Tables the prompt named, unqualified. */
  knownTables: string[];
}

const identifier = (token: Token | undefined): string | undefined => {
  if (token?.type === TokenType.BareWord) {
    return token.text;
  }
  if (token?.type === TokenType.QuotedIdentifier) {
    return token.text.slice(1, -1);
  }
  return undefined;
};

const significantTokens = (sql: string): Token[] | undefined => {
  const lexer = new Lexer(sql);
  const tokens: Token[] = [];
  for (let token = lexer.nextToken(); !token.isEnd(); token = lexer.nextToken()) {
    if (token.isError()) {
      return undefined;
    }
    if (token.isSignificant()) {
      tokens.push(token);
    }
  }
  return tokens;
};

/** Names from `name AS (` in a WITH clause, so a FROM that reads one is not taken for an unknown table. */
const withTableNames = (tokens: Token[]) =>
  new Set(
    tokens.flatMap((token, i) =>
      tokens[i + 1]?.matchKeyword('AS') && tokens[i + 2]?.type === TokenType.OpeningRoundBracket
        ? [identifier(token)?.toLowerCase() ?? '']
        : []
    )
  );

const OPENS_GROUP = new Set([
  'FROM',
  'JOIN',
  'IN',
  'AS',
  'EXISTS',
  'ON',
  'USING',
  'WHERE',
  'AND',
  'OR',
  'NOT',
  'SELECT',
]);

/** For each token, whether its innermost bracket is a function call, as in `extract(DAY FROM ts)`. */
const insideCall = (tokens: Token[]): boolean[] => {
  const stack: boolean[] = [];
  return tokens.map((token, i) => {
    const inCall = stack[stack.length - 1] ?? false;
    if (token.type === TokenType.OpeningRoundBracket) {
      const previous = tokens[i - 1];
      const next = tokens[i + 1];
      stack.push(
        previous !== undefined &&
          identifier(previous) !== undefined &&
          !OPENS_GROUP.has(previous.text.toUpperCase()) &&
          !(next?.matchKeyword('SELECT') || next?.matchKeyword('WITH'))
      );
    } else if (token.type === TokenType.ClosingRoundBracket) {
      stack.pop();
    }
    return inCall;
  });
};

/** Tables after FROM, JOIN, IN and the commas of a FROM list, as `[database, table]`. */
const tableReferences = (tokens: Token[]): Array<[string | undefined, string]> => {
  const inCall = insideCall(tokens);
  return tokens.flatMap((token, i): Array<[string | undefined, string]> => {
    const follows =
      (token.matchKeyword('FROM') || token.matchKeyword('JOIN') || token.matchKeyword('IN')) && !inCall[i];
    const listItem =
      token.type === TokenType.Comma &&
      tokens
        .slice(0, i)
        .reverse()
        .find((t) => t.isKeyword())
        ?.matchKeyword('FROM');
    const first = identifier(tokens[i + 1]);
    if ((!follows && !listItem) || first === undefined || tokens[i + 2]?.type === TokenType.OpeningRoundBracket) {
      return [];
    }
    const second = tokens[i + 2]?.type === TokenType.Dot ? identifier(tokens[i + 3]) : undefined;
    return second === undefined ? [[undefined, first]] : [[first, second]];
  });
};

/** Returns why generated SQL must not reach the server (a dashboard variable, an I/O table function, a quoted function name, an unknown table or a SETTINGS clause), or undefined when it may be explained. */
export const findBlockedReference = (sql: string, context: GuardContext): string | undefined => {
  const variable = [...sql.matchAll(VARIABLE_REFERENCE)].find(([reference]) => !MACRO_NAMES.has(reference));
  if (variable) {
    return `The generated query uses the dashboard variable ${variable[0]}, so it was not checked or inserted.`;
  }

  const tokens = significantTokens(sql);
  if (tokens === undefined) {
    return 'The generated query could not be read, so it was not checked or inserted.';
  }

  const tableFunctions = context.tableFunctions.length > 0 ? context.tableFunctions : FALLBACK_TABLE_FUNCTIONS;
  const blockedFunctions = new Set(
    tableFunctions.map((name) => name.toLowerCase()).filter((name) => !PURE_TABLE_FUNCTIONS.has(name))
  );
  const call = tokens.find(
    (token, i) =>
      tokens[i + 1]?.type === TokenType.OpeningRoundBracket &&
      blockedFunctions.has(identifier(token)?.toLowerCase() ?? '')
  );
  if (call) {
    return `The generated query calls the table function ${identifier(call)}(), so it was not checked or inserted.`;
  }

  const quotedCall = tokens.find(
    (token, i) => token.type === TokenType.QuotedIdentifier && tokens[i + 1]?.type === TokenType.OpeningRoundBracket
  );
  if (quotedCall) {
    return `The generated query calls the quoted function ${quotedCall.text}(), so it was not checked or inserted.`;
  }

  // A second pass over the raw text, strings and comments included, so a lexer mismatch blocks rather than allows.
  const names = [...blockedFunctions].filter((name) => /^\w+$/.test(name));
  const rawCall = names.length > 0 && new RegExp(`\\b(${names.join('|')})\\s*\\(`, 'i').exec(sql);
  if (rawCall) {
    return `The generated query calls the table function ${rawCall[1]}(), so it was not checked or inserted.`;
  }

  if (tokens.some((token) => token.matchKeyword('SETTINGS'))) {
    return 'The generated query sets ClickHouse settings, so it was not checked or inserted.';
  }

  const withTables = withTableNames(tokens);
  const known = new Set(context.knownTables.map((name) => name.toLowerCase()));
  const database = context.database.toLowerCase();
  const unknown = tableReferences(tokens).find(([db, table]) =>
    db === undefined
      ? !known.has(table.toLowerCase()) && !withTables.has(table.toLowerCase())
      : db.toLowerCase() !== database || !known.has(table.toLowerCase())
  );
  if (unknown) {
    const name = unknown.filter((part) => part !== undefined).join('.');
    return `The generated query reads the table ${name}, which is not in the schema sent to the model, so it was not checked or inserted.`;
  }
  return undefined;
};
