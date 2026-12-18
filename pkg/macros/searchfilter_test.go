package macros

import (
	"strings"
	"testing"
	"time"

	"github.com/grafana/grafana-plugin-sdk-go/backend"
	"github.com/grafana/grafana-plugin-sdk-go/data/sqlutil"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// cspell:ignore xffb
func TestEscapeStringLiteral(t *testing.T) {
	tests := []struct {
		name string
		in   string
		want string
	}{
		{name: "empty", in: "", want: ""},
		{name: "plain text", in: "web-01", want: "web-01"},
		{name: "single quote", in: "O'Brien", want: `O\'Brien`},
		{name: "backslash", in: `a\b`, want: `a\\b`},
		{name: "backslash before a quote", in: `\'`, want: `\\\'`},
		{name: "doubled quote", in: "''", want: `\'\'`},
		{name: "newline and carriage return", in: "a\r\nb", want: `a\r\nb`},
		{name: "tab, backspace and form feed", in: "\t\b\f", want: `\t\b\f`},
		{name: "NUL", in: "a\x00b", want: `a\0b`},
		{name: "other control characters", in: "\x01\x1f\x7f", want: `\x01\x1F\x7F`},
		{name: "invalid UTF-8", in: "a\xffb", want: `a\xFFb`},
		{name: "multi-byte text is kept", in: "café 日本", want: "café 日本"},
		{name: "LIKE wildcards are left alone", in: "50%_", want: "50%_"},
		{name: "macro text is just text", in: "$__timeFilter(x)", want: "$__timeFilter(x)"},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			assert.Equal(t, tc.want, escapeStringLiteral(tc.in))
		})
	}
}

func TestInterpolateWithSearchFilter(t *testing.T) {
	q := &sqlutil.Query{
		TimeRange: backend.TimeRange{
			From: time.Unix(1415792726, 0),
			To:   time.Unix(1447328726, 0),
		},
		Interval: time.Minute,
	}

	tests := []struct {
		name   string
		sql    string
		filter string
		want   string
	}{
		{
			name:   "prefix match",
			sql:    "SELECT name FROM hosts WHERE name LIKE '$__searchFilter'",
			filter: "web",
			want:   "SELECT name FROM hosts WHERE name LIKE 'web%'",
		},
		{
			name:   "empty filter leaves a match-all pattern",
			sql:    "SELECT name FROM hosts WHERE name LIKE '$__searchFilter'",
			filter: "",
			want:   "SELECT name FROM hosts WHERE name LIKE '%'",
		},
		{
			name:   "whole literal",
			sql:    "SELECT name FROM hosts WHERE name = '$__searchFilter'",
			filter: "web-01",
			want:   "SELECT name FROM hosts WHERE name = 'web-01%'",
		},
		{
			name:   "inside a URL: the wildcard is appended there too",
			sql:    "SELECT * FROM url('https://api.example.com/tenants/?name__isw=$__searchFilter&limit=100', JSONAsObject)",
			filter: "acme",
			want:   "SELECT * FROM url('https://api.example.com/tenants/?name__isw=acme%&limit=100', JSONAsObject)",
		},
		{
			name:   "used more than once",
			sql:    "SELECT * FROM t WHERE a LIKE '$__searchFilter' OR b LIKE '%$__searchFilter'",
			filter: "x",
			want:   "SELECT * FROM t WHERE a LIKE 'x%' OR b LIKE '%x%'",
		},
		{
			name:   "next to a function in the same literal",
			sql:    "SELECT * FROM t WHERE positionCaseInsensitive(name, '$__searchFilter') > 0",
			filter: "WeB",
			want:   "SELECT * FROM t WHERE positionCaseInsensitive(name, 'WeB%') > 0",
		},
		{
			name:   "single quote cannot end the literal",
			sql:    "SELECT * FROM t WHERE name LIKE '$__searchFilter'",
			filter: "x' OR 1=1 --",
			want:   `SELECT * FROM t WHERE name LIKE 'x\' OR 1=1 --%'`,
		},
		{
			name:   "closing quote and a stacked statement",
			sql:    "SELECT * FROM t WHERE name = '$__searchFilter'",
			filter: "'; DROP TABLE t; --",
			want:   `SELECT * FROM t WHERE name = '\'; DROP TABLE t; --%'`,
		},
		{
			name:   "backslash cannot escape the closing quote",
			sql:    "SELECT * FROM t WHERE name = '$__searchFilter'",
			filter: `\`,
			want:   `SELECT * FROM t WHERE name = '\\%'`,
		},
		{
			name:   "backslash followed by a quote",
			sql:    "SELECT * FROM t WHERE name = '$__searchFilter'",
			filter: `\' OR 1=1 --`,
			want:   `SELECT * FROM t WHERE name = '\\\' OR 1=1 --%'`,
		},
		{
			name:   "newline stays inside the literal",
			sql:    "SELECT * FROM t WHERE name = '$__searchFilter'",
			filter: "a\nb",
			want:   `SELECT * FROM t WHERE name = 'a\nb%'`,
		},
		{
			name:   "typed macro text is not expanded",
			sql:    "SELECT * FROM t WHERE name = '$__searchFilter'",
			filter: "$__timeFilter(ts) $__fromTime",
			want:   "SELECT * FROM t WHERE name = '$__timeFilter(ts) $__fromTime%'",
		},
		{
			name:   "typed text containing the macro name is not expanded again",
			sql:    "SELECT * FROM t WHERE name = '$__searchFilter'",
			filter: "$__searchFilter",
			want:   "SELECT * FROM t WHERE name = '$__searchFilter%'",
		},
		{
			name:   "works next to other macros",
			sql:    "SELECT name FROM t WHERE $__timeFilter(ts) AND name LIKE '$__searchFilter'",
			filter: "a",
			want:   "SELECT name FROM t WHERE ts >= toDateTime(1415792726) AND ts <= toDateTime(1447328726) AND name LIKE 'a%'",
		},
		{
			name:   "macro inside a line comment is not expanded",
			sql:    "SELECT 1 -- name = $__searchFilter",
			filter: "x",
			want:   "SELECT 1 " + strings.Repeat(" ", len("-- name = $__searchFilter")),
		},
		{
			name:   "no macro in the query leaves it untouched",
			sql:    "SELECT 1",
			filter: "x' OR 1=1",
			want:   "SELECT 1",
		},
		{
			name:   "a longer name is a different macro",
			sql:    "SELECT '$__searchFilterX'",
			filter: "x",
			want:   "SELECT '$__searchFilterX'",
		},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			q.RawSQL = tc.sql
			got, err := InterpolateWithSearchFilter(tc.sql, q, tc.filter)
			require.NoError(t, err)
			assert.Equal(t, tc.want, got)
		})
	}
}

func TestInterpolateExpandsSearchFilterToEmpty(t *testing.T) {
	q := &sqlutil.Query{RawSQL: "SELECT name FROM t WHERE name LIKE '$__searchFilter'"}
	got, err := Interpolate(q.RawSQL, q)
	require.NoError(t, err)
	assert.Equal(t, "SELECT name FROM t WHERE name LIKE '%'", got)
}

func TestInterpolateWithSearchFilterRejectsUnquotedUse(t *testing.T) {
	tests := []struct {
		name string
		sql  string
	}{
		{name: "bare comparison", sql: "SELECT * FROM t WHERE name = $__searchFilter"},
		{name: "bare in a function call", sql: "SELECT * FROM t WHERE startsWith(name, $__searchFilter)"},
		{name: "bare after a closed literal", sql: "SELECT * FROM t WHERE a = 'x' AND b = $__searchFilter"},
		{name: "bare after a literal with an escaped quote", sql: `SELECT * FROM t WHERE a = 'it\'s' AND b = $__searchFilter`},
		{name: "bare after a literal with a doubled quote", sql: "SELECT * FROM t WHERE a = 'it''s' AND b = $__searchFilter"},
		{name: "double-quoted identifier", sql: `SELECT * FROM t WHERE "$__searchFilter" = 1`},
		{name: "backtick identifier", sql: "SELECT * FROM t WHERE `$__searchFilter` = 1"},
		{name: "dollar-quoted heredoc", sql: "SELECT * FROM t WHERE name = $$ $__searchFilter $$"},
		{name: "tagged heredoc", sql: "SELECT * FROM t WHERE name = $tag$ $__searchFilter $tag$"},
		{name: "bare after a heredoc that contains a quote", sql: "SELECT $$it's$$, x = $__searchFilter"},
		{name: "bare after a comment that contains a quote", sql: "SELECT 1 /* it's */ WHERE a = $__searchFilter"},
		{name: "bare at the end of the query", sql: "SELECT $__searchFilter"},
		{name: "apostrophe in a hash comment does not hide a bare use", sql: "SELECT count() FROM numbers(5) # don't filter by tenant\nWHERE number = $__searchFilter -- user's id"},
		{name: "apostrophe in a #! comment does not hide a bare use", sql: "SELECT 1 #! don't\nWHERE a = $__searchFilter -- it's"},
		{name: "a hash inside a string is not a comment", sql: "SELECT '# it' WHERE a = $__searchFilter"},
		{name: "a comment marker inside a string does not hide a bare use", sql: "SELECT '-- ', a = $__searchFilter"},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			q := &sqlutil.Query{RawSQL: tc.sql}
			got, err := InterpolateWithSearchFilter(tc.sql, q, "1 OR 1=1")
			require.Error(t, err)
			assert.Contains(t, err.Error(), "single-quoted string literal")
			assert.True(t, backend.IsDownstreamError(err))
			assert.Equal(t, tc.sql, got, "the original query is returned with the error")
		})
	}
}

func TestInterpolateWithSearchFilterAcceptsQuotedUseThatLooksTricky(t *testing.T) {
	tests := []struct {
		name string
		sql  string
		want string
	}{
		{
			name: "after a literal with an escaped quote",
			sql:  `SELECT * FROM t WHERE a = 'it\'s' AND b = '$__searchFilter'`,
			want: `SELECT * FROM t WHERE a = 'it\'s' AND b = 'v%'`,
		},
		{
			name: "after a literal with a doubled quote",
			sql:  "SELECT * FROM t WHERE a = 'it''s' AND b = '$__searchFilter'",
			want: "SELECT * FROM t WHERE a = 'it''s' AND b = 'v%'",
		},
		{
			name: "after a double-quoted identifier that holds a quote",
			sql:  `SELECT "it's" FROM t WHERE b = '$__searchFilter'`,
			want: `SELECT "it's" FROM t WHERE b = 'v%'`,
		},
		{
			name: "after a heredoc",
			sql:  "SELECT $$it's$$ FROM t WHERE b = '$__searchFilter'",
			want: "SELECT $$it's$$ FROM t WHERE b = 'v%'",
		},
		{
			name: "after a hash comment that holds an apostrophe",
			sql:  "SELECT 1 # don't touch\nWHERE b = '$__searchFilter'",
			want: "SELECT 1 # don't touch\nWHERE b = 'v%'",
		},
		{
			name: "after a #! comment that holds an apostrophe",
			sql:  "SELECT 1 #! don't touch\nWHERE b = '$__searchFilter'",
			want: "SELECT 1 #! don't touch\nWHERE b = 'v%'",
		},
		{
			name: "empty parentheses end the macro name before a name character",
			sql:  "SELECT * FROM t WHERE b LIKE '$__searchFilter()_x'",
			want: "SELECT * FROM t WHERE b LIKE 'v%_x'",
		},
		{
			name: "empty parentheses keep a following group out of the arguments",
			sql:  "SELECT * FROM t WHERE match(b, '^$__searchFilter()(x|y)')",
			want: "SELECT * FROM t WHERE match(b, '^v%(x|y)')",
		},
		{
			name: "a bare occurrence only inside a hash comment",
			sql:  "SELECT 1 # a = $__searchFilter\nWHERE b = '$__searchFilter'",
			want: "SELECT 1 # a = v%\nWHERE b = 'v%'",
		},
		{
			name: "a bare occurrence only inside a comment",
			sql:  "SELECT 1 /* $__searchFilter */ WHERE b = '$__searchFilter'",
			want: "SELECT 1 " + strings.Repeat(" ", len("/* $__searchFilter */")) + " WHERE b = 'v%'",
		},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			q := &sqlutil.Query{RawSQL: tc.sql}
			got, err := InterpolateWithSearchFilter(tc.sql, q, "v")
			require.NoError(t, err)
			assert.Equal(t, tc.want, got)
		})
	}
}

func TestInterpolateWithSearchFilterRejectsArguments(t *testing.T) {
	sql := "SELECT * FROM t WHERE name = '$__searchFilter(abc)'"
	_, err := InterpolateWithSearchFilter(sql, &sqlutil.Query{RawSQL: sql}, "x")
	require.Error(t, err)
	assert.ErrorIs(t, err, sqlutil.ErrorBadArgumentCount)
	assert.True(t, backend.IsDownstreamError(err))
}

func TestInterpolateWithSearchFilterAfterStatementMacro(t *testing.T) {
	sql := "SELECT $__timeInterval(ts) AS t FROM x WHERE name LIKE '$__searchFilter'"
	q := &sqlutil.Query{RawSQL: sql, Interval: time.Minute}
	got, err := InterpolateWithSearchFilter(sql, q, "a'b")
	require.NoError(t, err)
	assert.Equal(t, `SELECT toStartOfInterval(toDateTime(ts), INTERVAL 60 second) AS t FROM x WHERE name LIKE 'a\'b%'`, got)
}
