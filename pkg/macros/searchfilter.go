package macros

import (
	"fmt"
	"regexp"
	"strings"
	"unicode/utf8"

	"github.com/grafana/grafana-plugin-sdk-go/backend"
	"github.com/grafana/macropro"
)

// searchFilterMacro is the token a query variable uses to receive the text the
// user typed into the variable dropdown.
const searchFilterMacro = "$__searchFilter"

// dollarQuoteOpen matches the opening tag of a ClickHouse heredoc string, $$ or
// $tag$.
var dollarQuoteOpen = regexp.MustCompile(`^\$[A-Za-z_][A-Za-z0-9_]*\$|^\$\$`)

// escapeStringLiteral escapes s so that it can sit between single quotes in a
// ClickHouse string literal without ending the literal or changing its value.
// Backslash and the single quote are escaped, as are NUL and the other control
// characters, which keeps a typed value to one line of printable text. Bytes
// that are not valid UTF-8 become \xHH escapes so the value reaches the server
// byte for byte.
func escapeStringLiteral(s string) string {
	var b strings.Builder
	b.Grow(len(s))
	for i := 0; i < len(s); {
		r, size := utf8.DecodeRuneInString(s[i:])
		switch {
		case r == utf8.RuneError && size == 1:
			fmt.Fprintf(&b, `\x%02X`, s[i])
		case r == '\\':
			b.WriteString(`\\`)
		case r == '\'':
			b.WriteString(`\'`)
		case r == 0:
			b.WriteString(`\0`)
		case r == '\n':
			b.WriteString(`\n`)
		case r == '\r':
			b.WriteString(`\r`)
		case r == '\t':
			b.WriteString(`\t`)
		case r == '\b':
			b.WriteString(`\b`)
		case r == '\f':
			b.WriteString(`\f`)
		case r < 0x20 || r == 0x7f:
			fmt.Fprintf(&b, `\x%02X`, r)
		default:
			b.WriteString(s[i : i+size])
		}
		i += size
	}
	return b.String()
}

// searchFilter returns the handler that expands $__searchFilter the way the
// MySQL and Postgres data sources do: to the text typed into a query variable
// dropdown followed by a % wildcard, and to % alone when nothing was typed. The
// text is escaped for use inside a single-quoted ClickHouse string literal. The
// macro does not add the quotes itself, so the query writes them:
//
//	WHERE name LIKE '$__searchFilter'
//
// The macro takes no arguments. Like the SQL data sources, it does not escape
// % or _ in the typed text, so they act as LIKE wildcards.
func searchFilter(value string) macropro.MacroFunc[struct{}] {
	escaped := escapeStringLiteral(value) + "%"
	return func(_ macropro.QueryContext[struct{}], args []string) (string, error) {
		if len(args) != 0 {
			return "", badArgsErr(searchFilterMacro, 0, len(args), searchFilterMacro)
		}
		return escaped, nil
	}
}

// checkSearchFilterQuoting returns an error unless every $__searchFilter in
// rawSQL sits inside a single-quoted string literal. The expansion is escaped
// for that context only: written outside quotes, the typed text would land in
// the query as SQL. Occurrences inside comments are ignored, because they are
// never run. Double quotes, backticks and dollar-quoted strings ($$...$$)
// are rejected too, since the escaping above is not valid inside them.
//
// The scan follows the ClickHouse lexer, so a comment is only skipped where
// ClickHouse skips it: "--" to the end of the line, "/* */", and "# " or "#!"
// to the end of the line (a bare "#" is not a comment). An apostrophe inside
// a comment must not open a string that only this check sees, and a quote
// inside a string must not be read as a comment.
func checkSearchFilterQuoting(rawSQL string) error {
	if !strings.Contains(rawSQL, searchFilterMacro) {
		return nil
	}
	sql := rawSQL
	misplaced := func() error {
		return backend.DownstreamError(fmt.Errorf("%s must be written inside a single-quoted string literal, for example '%s'", searchFilterMacro, searchFilterMacro))
	}
	lineEnd := func(i int) int {
		if n := strings.IndexByte(sql[i:], '\n'); n >= 0 {
			return i + n
		}
		return len(sql)
	}

	for i := 0; i < len(sql); {
		switch c := sql[i]; c {
		case '-':
			if strings.HasPrefix(sql[i:], "--") {
				i = lineEnd(i)
				continue
			}
			i++
		case '#':
			if strings.HasPrefix(sql[i:], "# ") || strings.HasPrefix(sql[i:], "#!") {
				i = lineEnd(i)
				continue
			}
			i++
		case '/':
			if strings.HasPrefix(sql[i:], "/*") {
				if end := strings.Index(sql[i+2:], "*/"); end >= 0 {
					i += 2 + end + 2
				} else {
					i = len(sql)
				}
				continue
			}
			i++
		case '\'':
			// Walk to the closing quote. A doubled quote closes and reopens the
			// literal, which this loop treats the same way.
			j := i + 1
			for j < len(sql) && sql[j] != '\'' {
				if sql[j] == '\\' {
					j++
				}
				j++
			}
			i = j + 1
		case '"', '`':
			j := i + 1
			for j < len(sql) && sql[j] != c {
				if sql[j] == '\\' {
					j++
				}
				j++
			}
			if j > len(sql) {
				j = len(sql)
			}
			if strings.Contains(sql[i:j], searchFilterMacro) {
				return misplaced()
			}
			i = j + 1
		case '$':
			if strings.HasPrefix(sql[i:], searchFilterMacro) && !isIdentByte(sql, i+len(searchFilterMacro)) {
				return misplaced()
			}
			if tag := dollarQuoteOpen.FindString(sql[i:]); tag != "" {
				end := strings.Index(sql[i+len(tag):], tag)
				if end < 0 {
					end = len(sql) - i - len(tag)
				}
				if strings.Contains(sql[i:i+len(tag)+end], searchFilterMacro) {
					return misplaced()
				}
				i += len(tag) + end + len(tag)
				continue
			}
			i++
		default:
			i++
		}
	}
	return nil
}

// isIdentByte reports whether s[i] exists and can continue an identifier.
func isIdentByte(s string, i int) bool {
	if i >= len(s) {
		return false
	}
	c := s[i]
	return c == '_' || c >= '0' && c <= '9' || c >= 'a' && c <= 'z' || c >= 'A' && c <= 'Z'
}
