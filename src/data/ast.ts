import { parse, Statement, SelectFromStatement, astMapper, ExprRef } from 'pgsql-ast-parser';
import { FromQueryNode, parseSelect, SelectQueryNode } from 'ch-parser/parser';
import { splitTopLevelUnion } from 'ch-parser/spans';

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

export function getAdHocFilterTables(sql: string): { tables: string[]; union: boolean } {
  const root = parseSelect(sql);
  if (root && !root.hasSetOperation) {
    const table = firstPhysicalTable(root);
    return { tables: table ? [table] : [], union: false };
  }

  return { tables: [...new Set(getUnionTables(sql))], union: true };
}

function getUnionTables(sql: string): string[] | undefined {
  const branches = splitTopLevelUnion(sql);
  if (branches.length === 0) {
    return undefined;
  }
  const tables: string[] = [];
  for (const branch of branches) {
    const node = parseSelect(branch);
    // WITH aliases can be visible across branches depending on ClickHouse settings.
    if (node?.withAliases?.size) {
      return undefined;
    }
    if (!node || node.hasSetOperation) {
      const nested = getUnionTables(branch);
      if (!nested) {
        return undefined;
      }
      tables.push(...nested);
      continue;
    }
    const table = firstPhysicalTable(node);
    if (!table) {
      return undefined;
    }
    tables.push(table);
  }
  return tables;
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
