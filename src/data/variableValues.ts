import { ScopedVars } from '@grafana/data';
import { TemplateSrv } from '@grafana/runtime';
import { escapeCHStringLiteral } from './sqlGenerator';

const QUOTING_FORMAT_VARIABLE =
  /\$\{(\w+)(\.[^:^}]+)?:(sqlstring|singlequote)\}|\[\[(\w+):(sqlstring|singlequote)\]\]/g;

/** Formats the value of a variable that has no explicit format, such as `$name` or `${name}`. */
export const formatVariableValue = (value: unknown): unknown => {
  if (Array.isArray(value)) {
    return `'${value.map((v) => (typeof v === 'string' ? escapeCHStringLiteral(v) : v)).join("','")}'`;
  }
  return typeof value === 'string' ? escapeCHStringLiteral(value) : value;
};

/** Formats a variable value as Grafana's `sqlstring` or `singlequote` format does, with ClickHouse string escaping. */
const quoteVariableValue =
  (format: string) =>
  (value: unknown): string => {
    const quote = (v: unknown) => {
      const escaped = escapeCHStringLiteral(String(v));
      return `'${format === 'sqlstring' ? escaped.replace(/"/g, '\\"') : escaped}'`;
    };
    return Array.isArray(value) ? value.map(quote).join(',') : quote(value);
  };

/** Interpolates the template variables of `sql` in one pass, with ClickHouse string escaping for bare variables and the sqlstring and singlequote formats. */
export const interpolateVariables = (templateSrv: TemplateSrv, sql: string, scopedVars?: ScopedVars): string => {
  const interpolate = (text: string) => templateSrv.replace(text, scopedVars, formatVariableValue);
  let result = '';
  let end = 0;
  for (const match of sql.matchAll(QUOTING_FORMAT_VARIABLE)) {
    const [expression, name, fieldPath = '', format, bracketName, bracketFormat] = match;
    const variable = `\${${name ?? bracketName}${fieldPath}}`;
    const quoted = templateSrv.replace(variable, scopedVars, quoteVariableValue(format ?? bracketFormat));
    result += interpolate(sql.slice(end, match.index)) + (quoted === variable ? expression : quoted);
    end = match.index + expression.length;
  }
  return result + interpolate(sql.slice(end));
};
