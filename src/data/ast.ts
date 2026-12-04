import { parse, Statement, SelectFromStatement, astMapper, ExprRef } from 'pgsql-ast-parser';
import { FromQueryNode, parseSelect, SelectQueryNode } from 'ch-parser/parser';
import { aliasedSelectItems, fromClauseTarget, FromTarget, unquoteIdentifier as unquoteName } from 'ch-parser/spans';
import { Token, TokenType } from 'ch-parser/types';

interface ReplacePart {
  startIndex: number;
  name: string;
  replacementName: string;
}
type ReplaceParts = ReplacePart[];

function getReplacementKey(isVariable: boolean) {
  const prefix = isVariable ? 'v' : 'f';
  return prefix + (Math.random() + 1).toString(36).substring(7);
}

/**
 * Replaces macro functions and keywords such as $__timeFilter() and "default"
 */
function replaceMacroFunctions(sql: string): [ReplaceParts, string] {
  const replaceFuncs: ReplaceParts = [];
  // default is a keyword in this grammar, but it can be used in CH. Match the keywords as whole words so
  // a name that merely contains one (`is_default`, `user_settings`) is left alone.
  const keywordRegex = /(\$__|\$|\bdefault\b|\bsettings\b)/gi;
  let regExpArray: RegExpExecArray | null;
  while ((regExpArray = keywordRegex.exec(sql)) !== null) {
    replaceFuncs.push({ startIndex: regExpArray.index, name: regExpArray[0], replacementName: '' });
  }

  // need to process in reverse so starting positions aren't affected by replacing other things
  for (let i = replaceFuncs.length - 1; i >= 0; i--) {
    const si = replaceFuncs[i].startIndex;
    const replacementName = getReplacementKey(false);
    replaceFuncs[i].replacementName = replacementName;
    // settings do not parse and we do not need information from them so we will remove them
    if (replaceFuncs[i].name.toLowerCase() === 'settings') {
      sql = sql.substring(0, si);
      continue;
    }
    sql = sql.substring(0, si) + replacementName + sql.substring(si + replaceFuncs[i].name.length);
  }

  return [replaceFuncs, sql];
}

/**
 * Replaces Grafana variables such as ${var} ${var.key} ${var.key:singlequote}
 * https://grafana.com/docs/grafana/latest/dashboards/variables
 */
function replaceMacroVariables(sql: string): [ReplaceParts, string] {
  const replaceVariables: ReplaceParts = [];
  const variableRegex = /\${[a-zA-Z0-9_:.\w]+}/g;

  let regExpArray: RegExpExecArray | null;
  while ((regExpArray = variableRegex.exec(sql)) !== null) {
    replaceVariables.push({ startIndex: regExpArray.index, name: regExpArray[0], replacementName: '' });
  }

  // need to process in reverse so starting positions aren't affected by replacing other things
  for (let i = replaceVariables.length - 1; i >= 0; i--) {
    const si = replaceVariables[i].startIndex;
    const replacementName = getReplacementKey(true);
    replaceVariables[i].replacementName = replacementName;
    sql = sql.substring(0, si) + replacementName + sql.substring(si + replaceVariables[i].name.length);
  }

  return [replaceVariables, sql];
}

// TODO: support query parameters: https://clickhouse.com/docs/en/interfaces/cli#cli-queries-with-parameters

/**
 * The generated logs range filter ends in `$__toTime_ms + INTERVAL 1 MILLISECOND`, which pgsql-ast-parser
 * cannot parse. Drop the offset so the filter reads like the seconds form (`$__toTime_ms`).
 */
const MS_BOUND_SUFFIX = /(\$__toTime_ms)\s*\+\s*INTERVAL\s+1\s+MILLISECOND/gi;

/**
 * The name at `node` as `sql` spells it. pgsql-ast-parser folds an unquoted name to lower case, as
 * Postgres does, but ClickHouse names are case-sensitive, so `Timestamp` has to stay `Timestamp`.
 * A quoted name is already kept as written.
 */
function writtenName(sql: string, node: { _location?: { start: number; end: number } }, folded: string): string {
  if (!node._location) {
    return folded;
  }
  const text = sql.substring(node._location.start, node._location.end);
  if (text.endsWith('"')) {
    return folded;
  }
  // A qualified name (`l.ServiceName`) ends with the name itself.
  const name = text.substring(text.lastIndexOf('.') + 1);
  return name.toLowerCase() === folded ? name : folded;
}

export function sqlToStatement(rawSql: string): Statement {
  const [replaceVars, variableSql] = replaceMacroVariables(rawSql.replace(MS_BOUND_SUFFIX, '$1'));
  const [replaceFuncs, sql] = replaceMacroFunctions(variableSql);
  const replaceParts = replaceVars.concat(replaceFuncs);

  let ast: Statement;
  try {
    // Locations let the mapper below read each name back as written.
    ast = parse(sql, { locationTracking: true })[0];
  } catch (err) {
    console.error(`Failed to parse SQL statement into an AST: ${err}`);
    return {} as Statement;
  }

  const mapper = astMapper((map) => ({
    tableRef: (t) => {
      const rfs = replaceParts.find((x) => x.replacementName === t.schema);
      if (rfs) {
        return { ...t, schema: t.schema?.replace(rfs.replacementName, rfs.name) };
      }
      const rft = replaceParts.find((x) => x.replacementName === t.name);
      if (rft) {
        return { ...t, name: t.name.replace(rft.replacementName, rft.name) };
      }
      return map.super().tableRef(t);
    },
    ref: (r) => {
      const rf = replaceParts.find((x) => r.name.startsWith(x.replacementName));
      if (rf) {
        const d = r.name.replace(rf.replacementName, rf.name);
        return { ...r, name: d };
      }
      return map.super().ref({ ...r, name: writtenName(sql, r, r.name) });
    },
    selectionColumn: (c) => {
      const column = map.super().selectionColumn(c);
      if (!column?.alias || !c.alias) {
        return column;
      }
      return { ...column, alias: { ...column.alias, name: writtenName(sql, c.alias, column.alias.name) } };
    },
    expr: (e) => {
      if (!e || e.type !== 'string') {
        return map.super().expr(e);
      }

      const rf = replaceParts.find((x) => e.value.startsWith(x.replacementName));
      if (rf) {
        const d = e.value.replace(rf.replacementName, rf.name);
        return { ...e, value: d };
      }

      return map.super().expr(e);
    },
    call: (c) => {
      // Map the arguments first, so the names inside a macro call keep their case too, as in
      // `$__timeFilter(Timestamp)` or `$__timeInterval(Timestamp)`.
      const call = map.super().call(c);
      const rf = replaceParts.find((x) => c.function.name.startsWith(x.replacementName));
      if (!rf || call?.type !== 'call') {
        return call;
      }
      return { ...call, function: { ...call.function, name: call.function.name.replace(rf.replacementName, rf.name) } };
    },
  }));
  return mapper.statement(ast)!;
}

function unquoteIdentifier(name: string): string {
  return name.replace(/^["`]|["`]$/g, '');
}

// The physical table a FROM node points at, or undefined for a subquery or a
// table function. A Grafana-variable target is returned verbatim (e.g.
// `${table}`), since that is the identifier the emitted query carries.
function qualifiedTableName(node: FromQueryNode): string | undefined {
  if (!node.table || node.isTableFunction) {
    return undefined;
  }
  const table = unquoteIdentifier(node.table);
  return node.database ? `${unquoteIdentifier(node.database)}.${table}` : table;
}

// Resolves the table the outer FROM reads from at this select level. When the
// FROM is a subquery it descends into that subquery, and only that subquery, so
// a scalar subquery in the SELECT list or a sibling CTE body is never mistaken
// for the target. A FROM that references a CTE resolves to the CTE's underlying
// table, also when the CTE is defined at an outer level: a CTE that reads
// another CTE, or a FROM subquery that reads one. A table-function FROM, or a
// top-level set operation, resolves to undefined.
function firstPhysicalTable(
  node: SelectQueryNode,
  outerScope: Map<string, SelectQueryNode> = new Map(),
  resolving: Set<SelectQueryNode> = new Set()
): string | undefined {
  // A top-level UNION / INTERSECT / EXCEPT combines several tables; single-table
  // targeting is not meaningful, so resolve to no table. Per-branch keying is a
  // follow-up.
  if (node.hasSetOperation) {
    return undefined;
  }
  const from = node.from;
  if (!from) {
    return undefined;
  }
  // The CTEs visible at this level; one defined here hides an outer one with the same name.
  const scope = new Map([...outerScope, ...(node.withAliases ?? [])]);
  // An unqualified FROM target that names a visible CTE resolves to the CTE
  // body's table, not the alias (which ClickHouse would ignore). A CTE that is
  // already being resolved names a physical table instead, which also stops
  // CTEs that read themselves or each other.
  if (from.table && !from.database && !from.isTableFunction) {
    const cteBody = scope.get(from.table);
    if (cteBody && !resolving.has(cteBody)) {
      return firstPhysicalTable(cteBody, scope, new Set([...resolving, cteBody]));
    }
  }
  const name = qualifiedTableName(from);
  if (name) {
    return name;
  }
  if (from.subquery) {
    return firstPhysicalTable(from.subquery, scope, resolving);
  }
  return undefined;
}

/**
 * Returns the physical table an ad-hoc filter should target for `sql`, or ''
 * when none can be found.
 *
 * Parses with the in-repo ClickHouse parser (shared with SQL autocomplete via
 * `parseSelect`), not `pgsql-ast-parser`. The Postgres grammar throws on valid
 * ClickHouse syntax (SAMPLE, INTERVAL, lambdas, backtick-quoted names), and on
 * a throw the old implementation returned '', so the ad-hoc filter was silently
 * dropped (grafana/clickhouse-datasource#958). The ClickHouse parser tokenizes
 * that syntax instead of failing, and resolves through a subquery FROM, CTE
 * references, keyword-named tables, and Grafana variables while rejecting table
 * functions and top-level UNIONs and honoring statement boundaries.
 */
export function getTable(sql: string): string {
  const root = parseSelect(sql);
  if (!root) {
    return '';
  }
  return firstPhysicalTable(root) ?? '';
}

/** An alias the outer SELECT defines, as an ad-hoc filter on the table can use it. */
export interface SelectAlias {
  /**
   * The aliased expression, rebuilt from its tokens without comments, so a line comment cannot
   * swallow what follows it, and without the qualifier that names the table, which a filter on
   * the table cannot see.
   */
  expression: string;
  /**
   * Whether the expression is a value of the table's rows. An aggregate or window function, a
   * subquery, `arrayJoin` or a macro is not, so a filter on the table cannot evaluate it.
   */
  rowValue: boolean;
  /**
   * The names the expression reads, each as a path such as `['Body', 'level']` for `Body.level`,
   * without the FROM alias or the table as a qualifier.
   */
  names: string[][];
  /** Whether the expression is a single name, as in `l.ServiceName AS ServiceName`. */
  plainName: boolean;
  /** Another alias of the SELECT that the expression reads, which a filter on the table can't see. */
  readsAlias?: string;
}

/**
 * The aliases (`SeverityText AS level`) the outer SELECT of `sql` defines, keyed by alias, with
 * the table that SELECT reads. Undefined unless the outer SELECT reads a single table directly:
 * over a subquery or a CTE its aliases name the subquery's columns, and with a JOIN an alias may
 * name the joined table's columns. The select list is read as SQL autocomplete reads it.
 */
export function getSelectAliases(sql: string): { table: string; aliases: Map<string, SelectAlias> } | undefined {
  const root = parseSelect(sql);
  const from = root?.from;
  if (!root?.token || !from || root.hasSetOperation || root.token.end > from.token.begin) {
    return undefined;
  }
  if (from.table && !from.database && !from.isTableFunction && root.withAliases?.has(from.table)) {
    return undefined;
  }
  const table = qualifiedTableName(from);
  // Undefined for a JOIN, ARRAY JOIN, a comma join or a subquery.
  const target = fromClauseTarget(sql, from.token.begin);
  if (!table || !target) {
    return undefined;
  }

  const aliases = new Map<string, SelectAlias>();
  aliasedSelectItems(sql, root.token.end, from.token.begin).forEach((item, index) => {
    const expression = index === 0 ? dropSelectModifiers(item.expression) : item.expression;
    if (expression.length === 0 || aliases.has(item.alias)) {
      return;
    }
    const names = readNames(expression, target);
    aliases.set(item.alias, {
      expression: renderExpression(expression, target),
      rowValue: isRowValue(expression),
      names,
      plainName: isPlainName(expression),
    });
  });

  // ClickHouse lets an expression of the SELECT read another of its aliases, which the table doesn't
  // have. An alias that reads its own name, as in `lower(level) AS level`, reads the column.
  for (const [name, alias] of aliases) {
    alias.readsAlias = alias.names
      .map((path) => path[0])
      .find((other) => {
        const read = aliases.get(other);
        return other !== name && read !== undefined && !(read.plainName && read.names[0]?.join('.') === other);
      });
    if (alias.readsAlias === undefined) {
      delete alias.readsAlias;
    }
  }
  return { table, aliases };
}

const OPENING_BRACKETS = new Set([
  TokenType.OpeningRoundBracket,
  TokenType.OpeningSquareBracket,
  TokenType.OpeningCurlyBrace,
]);
const CLOSING_BRACKETS = new Set([
  TokenType.ClosingRoundBracket,
  TokenType.ClosingSquareBracket,
  TokenType.ClosingCurlyBrace,
]);

// The first select item without the DISTINCT ON (...), ALL or TOP n [WITH TIES] that can precede
// it. The select list reader already drops a plain DISTINCT.
function dropSelectModifiers(tokens: Token[]): Token[] {
  let i = 0;
  if (tokens[i]?.matchKeyword('ON') && tokens[i + 1]?.type === TokenType.OpeningRoundBracket) {
    i = closingBracketIndex(tokens, i + 1) + 1;
  } else if (tokens[i]?.matchKeyword('ALL')) {
    i++;
  }
  if (tokens[i]?.matchKeyword('TOP') && tokens[i + 1]?.type === TokenType.Number) {
    i += 2;
    if (tokens[i]?.matchKeyword('WITH') && tokens[i + 1]?.matchKeyword('TIES')) {
      i += 2;
    }
  }
  return tokens.slice(i);
}

// The index of the bracket that closes the one at `open`, or the last index when it is not closed.
function closingBracketIndex(tokens: Token[], open: number): number {
  let depth = 0;
  for (let i = open; i < tokens.length; i++) {
    if (OPENING_BRACKETS.has(tokens[i].type)) {
      depth++;
    } else if (CLOSING_BRACKETS.has(tokens[i].type) && --depth === 0) {
      return i;
    }
  }
  return tokens.length - 1;
}

function isName(token: Token | undefined): boolean {
  return token?.type === TokenType.QuotedIdentifier || token?.type === TokenType.BareWord;
}

// `tokens` as SQL text, with one space where the source had whitespace or a comment, and without
// the qualifiers that name the table.
function renderExpression(tokens: Token[], target: FromTarget): string {
  let text = '';
  let space = false;
  for (let i = 0; i < tokens.length; i++) {
    space ||= i > 0 && tokens[i].begin > tokens[i - 1].end;
    const qualifier = qualifierLength(tokens, i, target);
    if (qualifier > 0) {
      i += qualifier - 1;
      continue;
    }
    text += (space && text !== '' ? ' ' : '') + tokens[i].text;
    space = false;
  }
  return text;
}

// How many tokens at tokens[i] qualify a name with the table: `l.`, `otel_logs.` or
// `otel.otel_logs.`. A filter on the table reads its columns without them: it can't see the FROM
// alias, and the old analyzer rejects the table's name there.
function qualifierLength(tokens: Token[], i: number, target: FromTarget): number {
  if (tokens[i - 1]?.type === TokenType.Dot) {
    return 0;
  }
  const nameAt = (j: number) => (isName(tokens[j]) ? (unquoteName(tokens[j].text) ?? tokens[j].text) : undefined);
  const dotAt = (j: number) => tokens[j]?.type === TokenType.Dot;
  if (
    target.database !== undefined &&
    nameAt(i) === target.database &&
    dotAt(i + 1) &&
    nameAt(i + 2) === target.table &&
    dotAt(i + 3) &&
    isName(tokens[i + 4])
  ) {
    return 4;
  }
  const name = nameAt(i);
  const qualifies = name !== undefined && (name === target.alias || name === target.table);
  return qualifies && dotAt(i + 1) && isName(tokens[i + 2]) ? 2 : 0;
}

// Words that are not names in an expression: operators, literals, the keywords of the SQL-style
// function forms, as in `trim(BOTH ' ' FROM s)` or `substring(s FROM 1 FOR 2)`, and the units of INTERVAL.
const NOT_NAMES = new Set(
  'AND OR NOT IN IS NULL LIKE ILIKE BETWEEN CASE WHEN THEN ELSE END INTERVAL AS DISTINCT ALL EXISTS GLOBAL TRUE FALSE INF NAN FROM FOR BOTH LEADING TRAILING'.split(
    ' '
  )
);
const INTERVAL_UNITS = new Set(
  'NANOSECOND MICROSECOND MILLISECOND SECOND MINUTE HOUR DAY WEEK MONTH QUARTER YEAR'.split(' ')
);

/**
 * The names `tokens` reads, each as a dotted path, without the qualifiers that name the table.
 * Function names, lambda parameters and the types of CAST and `::` are not names.
 */
function readNames(tokens: Token[], target: FromTarget): string[][] {
  const parameters = lambdaParameters(tokens);
  const names: string[][] = [];
  // For each open bracket, whether the type of a CAST(x AS <type>) has started in it.
  const inType: boolean[] = [];
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];
    if (OPENING_BRACKETS.has(token.type)) {
      inType.push(inType[inType.length - 1] ?? false);
      continue;
    }
    if (CLOSING_BRACKETS.has(token.type)) {
      inType.pop();
      continue;
    }
    if (token.matchKeyword('AS') && inType.length > 0) {
      inType[inType.length - 1] = true;
      continue;
    }
    if (token.type === TokenType.DoubleColon) {
      // `x::String` or `x::Nullable(String)`.
      i++;
      if (tokens[i + 1]?.type === TokenType.OpeningRoundBracket) {
        i = closingBracketIndex(tokens, i + 1);
      }
      continue;
    }
    const word = token.text.toUpperCase();
    const skipped =
      !isName(token) ||
      inType[inType.length - 1] ||
      tokens[i - 1]?.type === TokenType.Dot ||
      (token.type === TokenType.BareWord && NOT_NAMES.has(word)) ||
      (INTERVAL_UNITS.has(word) && tokens[i - 2]?.matchKeyword('INTERVAL')) ||
      // The unit of `EXTRACT(HOUR FROM Timestamp)`.
      (tokens[i - 1]?.type === TokenType.OpeningRoundBracket && tokens[i - 2]?.matchKeyword('EXTRACT'));
    if (skipped) {
      continue;
    }
    // `l.SeverityText`, with the FROM alias l, reads SeverityText.
    i += qualifierLength(tokens, i, target);
    const path = [unquoteName(tokens[i].text) ?? tokens[i].text];
    while (tokens[i + 1]?.type === TokenType.Dot && isName(tokens[i + 2])) {
      path.push(unquoteName(tokens[i + 2].text) ?? tokens[i + 2].text);
      i += 2;
    }
    const called = tokens[i + 1]?.type === TokenType.OpeningRoundBracket;
    if (!called && !parameters.has(path[0])) {
      names.push(path);
    }
  }
  return names;
}

// The parameters of the lambdas in `tokens`: `x` in `x -> x > 1`, and `x` and `y` in `(x, y) -> x + y`.
function lambdaParameters(tokens: Token[]): Set<string> {
  const parameters = new Set<string>();
  tokens.forEach((token, i) => {
    if (token.type !== TokenType.Arrow) {
      return;
    }
    const before = tokens[i - 1];
    if (isName(before)) {
      parameters.add(unquoteName(before.text) ?? before.text);
    } else if (before?.type === TokenType.ClosingRoundBracket) {
      for (let j = i - 2; j >= 0 && tokens[j].type !== TokenType.OpeningRoundBracket; j--) {
        if (isName(tokens[j])) {
          parameters.add(unquoteName(tokens[j].text) ?? tokens[j].text);
        }
      }
    }
  });
  return parameters;
}

// Whether `tokens` are a single name, possibly dotted, and nothing else.
function isPlainName(tokens: Token[]): boolean {
  return (
    tokens.length % 2 === 1 &&
    tokens.every((token, i) => (i % 2 === 0 ? isName(token) : token.type === TokenType.Dot)) &&
    !tokens.some((token) => token.type === TokenType.BareWord && NOT_NAMES.has(token.text.toUpperCase()))
  );
}

function isRowValue(tokens: Token[]): boolean {
  return tokens.every((token, i) => {
    // The lexer reads a macro such as $__timeInterval as one word, and the `$` of ${var} on its own.
    if (token.matchKeyword('OVER') || token.matchKeyword('SELECT') || token.text.startsWith('$')) {
      return false;
    }
    if (token.type !== TokenType.BareWord || tokens[i + 1]?.type !== TokenType.OpeningRoundBracket) {
      return true;
    }
    // A parametric aggregate takes two argument lists, as in quantile(0.9)(Duration).
    const twoArgumentLists = tokens[closingBracketIndex(tokens, i + 1) + 1]?.type === TokenType.OpeningRoundBracket;
    return !twoArgumentLists && !isAggregateFunction(token.text) && !/^arrayJoin$/i.test(token.text);
  });
}

// cspell:ignore uniq Kahan sparkbar Corr covar
const lowercased = (names: string) =>
  names
    .trim()
    .split(/\s+/)
    .map((name) => name.toLowerCase());

// Aggregate functions in common use, compared without case. Each name also matches with
// ClickHouse's suffixes appended, as in countIf, sumArray or avgMergeState, and a name that
// starts with one of the family prefixes is an aggregate too (quantileExact, uniqCombined64,
// groupArrayMovingSum). A rarer aggregate is taken for a row value, so a filter through its
// alias fails in ClickHouse the way a filter on an unknown column does.
const AGGREGATE_FUNCTIONS = new Set(
  lowercased(`count sum avg min max any anyLast anyHeavy any_value first_value last_value argMin argMax
    avgWeighted sumKahan sumWithOverflow sumCount deltaSum deltaSumTimestamp entropy histogram groupConcat
    groupUniqArray array_agg retention windowFunnel simpleLinearRegression maxMap minMap maxIntersections
    boundingRatio intervalLengthSum singleValueOrNull var_pop var_samp sparkbar rankCorr
    exponentialMovingAverage nonNegativeDerivative largestTriangleThreeBuckets`)
);
const AGGREGATE_FAMILIES = lowercased(`quantile median uniq groupArray groupBit topK stddev varPop varSamp covar corr
  kurt skew sequence sumMap exponentialTimeDecayed`);
// Longest first, so OrNull is not read as Null and SimpleState not as State.
const AGGREGATE_SUFFIXES = lowercased(
  'SimpleState OrDefault Resample Distinct ForEach ArgMin ArgMax OrNull Array Merge State Tuple Null Map If'
);

function isAggregateFunction(name: string): boolean {
  let base = name.toLowerCase();
  while (true) {
    if (AGGREGATE_FUNCTIONS.has(base) || AGGREGATE_FAMILIES.some((family) => base.startsWith(family))) {
      return true;
    }
    const suffix = AGGREGATE_SUFFIXES.find((s) => base.length > s.length && base.endsWith(s));
    if (suffix === undefined) {
      return false;
    }
    base = base.slice(0, -suffix.length);
  }
}

export function getFields(sql: string): string[] {
  const stm = sqlToStatement(sql) as SelectFromStatement;
  if (stm.type !== 'select' || !stm.columns?.length || stm.columns?.length <= 0) {
    return [];
  }

  return stm.columns.map((x) => {
    const exprName = (x.expr as ExprRef).name;

    if (x.alias !== undefined) {
      return `${exprName} as ${x.alias?.name}`;
    } else {
      return `${exprName}`;
    }
  });
}
