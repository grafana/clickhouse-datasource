package macros

import (
	stdErrors "errors"
	"fmt"
	"testing"
	"time"

	"github.com/grafana/grafana-plugin-sdk-go/backend"
	"github.com/grafana/grafana-plugin-sdk-go/data/sqlutil"
	"github.com/grafana/macropro"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// makeCtx is a test helper that builds a macropro.QueryContext from time range and interval.
func makeCtx(from, to time.Time, interval time.Duration) macropro.QueryContext[struct{}] {
	return macropro.QueryContext[struct{}]{
		TimeRange:  macropro.TimeRange{From: from, To: to},
		Interval:   interval,
		IntervalMS: interval.Milliseconds(),
	}
}

func TestTimeToDate(t *testing.T) {
	d, _ := time.Parse("2006-01-02T15:04:05.000Z", "2014-11-12T11:45:26.371Z")

	expected := "toDate('2014-11-12')"
	result := timeToDate(d)

	if expected != result {
		t.Errorf("unexpected output. expected: %s got: %s", expected, result)
	}
}

func TestTimeToDateTime(t *testing.T) {
	dt := time.Unix(1708430068, 0)

	expected := "toDateTime(1708430068)"
	result := timeToDateTime(dt)

	if expected != result {
		t.Errorf("unexpected output. expected: %s got: %s", expected, result)
	}
}

func TestTimeToDateTime64(t *testing.T) {
	dt := time.UnixMilli(1708430068123)

	expected := "fromUnixTimestamp64Milli(1708430068123)"
	result := timeToDateTime64(dt)

	if expected != result {
		t.Errorf("unexpected output. expected: %s got: %s", expected, result)
	}
}

func TestMacroFromTimeFilter(t *testing.T) {
	from, _ := time.Parse("2006-01-02T15:04:05.000Z", "2014-11-12T11:45:26.371Z")
	to, _ := time.Parse("2006-01-02T15:04:05.000Z", "2015-11-12T11:45:26.371Z")
	ctx := makeCtx(from, to, 0)

	tests := []struct {
		want    string
		wantErr bool
		name    string
	}{
		{name: "should return timeFilter", want: "toDateTime(1415792726)"},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			got, err := FromTimeFilter(ctx, []string{})
			if (err != nil) != tt.wantErr {
				t.Errorf("FromTimeFilter() error = %v, wantErr %v", err, tt.wantErr)
				return
			}
			assert.Equal(t, tt.want, got)
		})
	}
}

func TestMacroToTimeFilter(t *testing.T) {
	from, _ := time.Parse("2006-01-02T15:04:05.000Z", "2014-11-12T11:45:26.371Z")
	to, _ := time.Parse("2006-01-02T15:04:05.000Z", "2015-11-12T11:45:26.371Z")
	ctx := makeCtx(from, to, 0)

	tests := []struct {
		want    string
		wantErr bool
		name    string
	}{
		{name: "should return timeFilter", want: "toDateTime(1447328726)"},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			got, err := ToTimeFilter(ctx, []string{})
			if (err != nil) != tt.wantErr {
				t.Errorf("ToTimeFilter() error = %v, wantErr %v", err, tt.wantErr)
				return
			}
			assert.Equal(t, tt.want, got)
		})
	}
}

func TestMacroFromTimeFilterMs(t *testing.T) {
	from, _ := time.Parse("2006-01-02T15:04:05.000Z", "2014-11-12T11:45:26.371Z")
	to, _ := time.Parse("2006-01-02T15:04:05.000Z", "2015-11-12T11:45:26.371Z")
	ctx := makeCtx(from, to, 0)

	tests := []struct {
		want    string
		wantErr bool
		name    string
	}{
		{name: "should return timeFilter_ms", want: "fromUnixTimestamp64Milli(1415792726371)"},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			got, err := FromTimeFilterMs(ctx, []string{})
			if (err != nil) != tt.wantErr {
				t.Errorf("FromTimeFilterMs() error = %v, wantErr %v", err, tt.wantErr)
				return
			}
			assert.Equal(t, tt.want, got)
		})
	}
}

func TestMacroToTimeFilterMs(t *testing.T) {
	from, _ := time.Parse("2006-01-02T15:04:05.000Z", "2014-11-12T11:45:26.371Z")
	to, _ := time.Parse("2006-01-02T15:04:05.000Z", "2015-11-12T11:45:26.371Z")
	ctx := makeCtx(from, to, 0)

	tests := []struct {
		want    string
		wantErr bool
		name    string
	}{
		{name: "should return timeFilter_ms", want: "fromUnixTimestamp64Milli(1447328726371)"},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			got, err := ToTimeFilterMs(ctx, []string{})
			if (err != nil) != tt.wantErr {
				t.Errorf("ToTimeFilterMs() error = %v, wantErr %v", err, tt.wantErr)
				return
			}
			assert.Equal(t, tt.want, got)
		})
	}
}

func TestMacroDateFilter(t *testing.T) {
	from, _ := time.Parse("2006-01-02T15:04:05.000Z", "2014-11-12T11:45:26.371Z")
	to, _ := time.Parse("2006-01-02T15:04:05.000Z", "2015-11-12T11:45:26.371Z")
	ctx := makeCtx(from, to, 0)

	got, err := DateFilter(ctx, []string{"dateCol"})
	assert.Nil(t, err)
	assert.Equal(t, "dateCol >= toDate('2014-11-12') AND dateCol <= toDate('2015-11-12')", got)
}

func TestMacroDateTimeFilter(t *testing.T) {
	from, _ := time.Parse("2006-01-02T15:04:05.000Z", "2014-11-12T11:45:26.371Z")
	to, _ := time.Parse("2006-01-02T15:04:05.000Z", "2015-11-12T11:45:26.371Z")
	ctx := makeCtx(from, to, 0)

	got, err := DateTimeFilter(ctx, []string{"dateCol", "timeCol"})
	assert.Nil(t, err)
	assert.Equal(t, "(dateCol >= toDate('2014-11-12') AND dateCol <= toDate('2015-11-12')) AND (timeCol >= toDateTime(1415792726) AND timeCol <= toDateTime(1447328726))", got)
}

func TestMacroTimeInterval(t *testing.T) {
	ctx := makeCtx(time.Time{}, time.Time{}, time.Duration(20000000000))
	got, err := TimeInterval(ctx, []string{"col"})
	assert.Nil(t, err)
	assert.Equal(t, "toStartOfInterval(toDateTime(col), INTERVAL 20 second)", got)
}

func TestMacroTimeIntervalRoundsFractionalSecondsUp(t *testing.T) {
	tests := []struct {
		interval time.Duration
		want     int
	}{
		{500 * time.Millisecond, 1},
		{1500 * time.Millisecond, 2},
		{2001 * time.Millisecond, 3},
		{3 * time.Second, 3},
	}
	for _, tc := range tests {
		ctx := makeCtx(time.Time{}, time.Time{}, tc.interval)
		got, err := TimeInterval(ctx, []string{"col"})
		require.NoError(t, err)
		assert.Equal(t, fmt.Sprintf("toStartOfInterval(toDateTime(col), INTERVAL %d second)", tc.want), got, tc.interval.String())
		got, err = IntervalSeconds(ctx, nil)
		require.NoError(t, err)
		assert.Equal(t, fmt.Sprintf("%d", tc.want), got, tc.interval.String())
	}
}

func TestMacroTimeIntervalMs(t *testing.T) {
	ctx := makeCtx(time.Time{}, time.Time{}, time.Duration(20000000000))
	got, err := TimeIntervalMs(ctx, []string{"col"})
	assert.Nil(t, err)
	assert.Equal(t, "toStartOfInterval(toDateTime64(col, 3), INTERVAL 20000 millisecond)", got)
}

func TestMacroIntervalSeconds(t *testing.T) {
	ctx := makeCtx(time.Time{}, time.Time{}, time.Duration(20000000000))
	got, err := IntervalSeconds(ctx, []string{})
	assert.Nil(t, err)
	assert.Equal(t, "20", got)
}

func TestMacroFromGrafanaInterval(t *testing.T) {
	ctx := makeCtx(time.Time{}, time.Time{}, 0)

	tests := map[string]string{
		"250ms": "250 millisecond",
		"1s":    "1 second",
		"5m":    "5 minute",
		"'5m'":  "5 minute",
		"2h":    "2 hour",
		"3d":    "3 day",
		"1w":    "1 week",
		"6M":    "6 month",
		"1y":    "1 year",
	}
	for input, expected := range tests {
		t.Run(input, func(t *testing.T) {
			got, err := FromGrafanaInterval(ctx, []string{input})
			require.NoError(t, err)
			assert.Equal(t, expected, got)
		})
	}

	for _, input := range []string{"", "0m", "1", "minute", "-1h", "1.5h"} {
		t.Run("rejects_"+input, func(t *testing.T) {
			_, err := FromGrafanaInterval(ctx, []string{input})
			require.Error(t, err)
		})
	}
}

func TestMacroTimeFrom(t *testing.T) {
	from, _ := time.Parse("2006-01-02T15:04:05.000Z", "2014-11-12T11:45:26.371Z")
	to, _ := time.Parse("2006-01-02T15:04:05.000Z", "2015-11-12T11:45:26.371Z")
	ctx := makeCtx(from, to, 0)

	got, err := TimeFrom(ctx, []string{"ts"})
	assert.Nil(t, err)
	assert.Equal(t, "ts >= toDateTime(1415792726)", got)

	got, err = TimeFrom(ctx, nil)
	assert.Nil(t, err)
	assert.Equal(t, "toDateTime(1415792726)", got)

	got, err = TimeFrom(ctx, []string{""})
	assert.Nil(t, err)
	assert.Equal(t, "toDateTime(1415792726)", got)

	_, err = TimeFrom(ctx, []string{"a", "b"})
	assert.Error(t, err)
	assert.True(t, stdErrors.Is(err, sqlutil.ErrorBadArgumentCount))
	assert.Contains(t, err.Error(), "$__timeFrom accepts at most 1 argument, received 2")
}

func TestMacroTimeTo(t *testing.T) {
	from, _ := time.Parse("2006-01-02T15:04:05.000Z", "2014-11-12T11:45:26.371Z")
	to, _ := time.Parse("2006-01-02T15:04:05.000Z", "2015-11-12T11:45:26.371Z")
	ctx := makeCtx(from, to, 0)

	got, err := TimeTo(ctx, []string{"ts"})
	assert.Nil(t, err)
	assert.Equal(t, "ts <= toDateTime(1447328726)", got)

	got, err = TimeTo(ctx, nil)
	assert.Nil(t, err)
	assert.Equal(t, "toDateTime(1447328726)", got)

	_, err = TimeTo(ctx, []string{"a", "b"})
	assert.Error(t, err)
	assert.Contains(t, err.Error(), "$__timeTo accepts at most 1 argument, received 2")
}

func TestMacroTimeGroup(t *testing.T) {
	ctx := makeCtx(time.Time{}, time.Time{}, 0)

	got, err := TimeGroup(ctx, []string{"ts", "5m"})
	assert.Nil(t, err)
	assert.Equal(t, "toStartOfInterval(toDateTime(ts), INTERVAL 300 second)", got)

	got, err = TimeGroup(ctx, []string{"ts", "1h"})
	assert.Nil(t, err)
	assert.Equal(t, "toStartOfInterval(toDateTime(ts), INTERVAL 3600 second)", got)

	_, err = TimeGroup(ctx, []string{"ts"})
	assert.Error(t, err)

	_, err = TimeGroup(ctx, []string{"ts", "not-a-duration"})
	assert.Error(t, err)

	// $__interval interpolates to day and week units on long time ranges.
	got, err = TimeGroup(ctx, []string{"ts", "1d"})
	assert.Nil(t, err)
	assert.Equal(t, "toStartOfInterval(toDateTime(ts), INTERVAL 86400 second)", got)

	got, err = TimeGroup(ctx, []string{"ts", "'2w'"})
	assert.Nil(t, err)
	assert.Equal(t, "toStartOfInterval(toDateTime(ts), INTERVAL 1209600 second)", got)

	_, err = TimeGroup(ctx, []string{"ts", "0d"})
	assert.Error(t, err)

	_, err = TimeGroup(ctx, []string{"ts", "99999999999999w"})
	assert.Error(t, err)
}

// TestMacroErrorsAreDownstream ensures bad-argument and bad-duration errors
// are wrapped as downstream errors so grafana classifies them as user input
// errors rather than plugin bugs.
func TestMacroTimeGroupDayAndWeekIntervals(t *testing.T) {
	ctx := makeCtx(time.Unix(0, 0), time.Unix(1, 0), time.Second)
	for interval, secs := range map[string]string{"1d": "86400", "7d": "604800", "2w": "1209600", "'1d'": "86400"} {
		got, err := TimeGroup(ctx, []string{"ts", interval})
		require.NoError(t, err, interval)
		assert.Equal(t, "toStartOfInterval(toDateTime(ts), INTERVAL "+secs+" second)", got, interval)
	}

	_, err := TimeGroup(ctx, []string{"ts", "0d"})
	assert.Error(t, err)
}

func TestMacroErrorsAreDownstream(t *testing.T) {
	ctx := makeCtx(time.Time{}, time.Time{}, 0)

	cases := []struct {
		name string
		call func() error
	}{
		{"TimeFilter wrong arity", func() error { _, err := TimeFilter(ctx, nil); return err }},
		{"TimeFilterMs wrong arity", func() error { _, err := TimeFilterMs(ctx, nil); return err }},
		{"DateFilter wrong arity", func() error { _, err := DateFilter(ctx, nil); return err }},
		{"DateTimeFilter wrong arity", func() error { _, err := DateTimeFilter(ctx, []string{"d"}); return err }},
		{"TimeInterval wrong arity", func() error { _, err := TimeInterval(ctx, nil); return err }},
		{"TimeIntervalMs wrong arity", func() error { _, err := TimeIntervalMs(ctx, nil); return err }},
		{"FromGrafanaInterval wrong arity", func() error { _, err := FromGrafanaInterval(ctx, nil); return err }},
		{"FromGrafanaInterval bad value", func() error { _, err := FromGrafanaInterval(ctx, []string{"1.5h"}); return err }},
		{"TimeFrom wrong arity", func() error { _, err := TimeFrom(ctx, []string{"a", "b"}); return err }},
		{"TimeTo wrong arity", func() error { _, err := TimeTo(ctx, []string{"a", "b"}); return err }},
		{"TimeGroup wrong arity", func() error { _, err := TimeGroup(ctx, []string{"ts"}); return err }},
		{"TimeGroup bad duration", func() error { _, err := TimeGroup(ctx, []string{"ts", "nope"}); return err }},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			err := tc.call()
			require.Error(t, err)
			var es backend.ErrorWithSource
			require.True(t, stdErrors.As(err, &es), "expected error to satisfy backend.ErrorWithSource")
			assert.Equal(t, backend.ErrorSourceDownstream, es.ErrorSource())
		})
	}

	t.Run("arg-count errors unwrap to ErrorBadArgumentCount", func(t *testing.T) {
		_, err := TimeFilter(ctx, nil)
		require.Error(t, err)
		assert.True(t, stdErrors.Is(err, sqlutil.ErrorBadArgumentCount))
	})
}

// TestInterpolate verifies end-to-end macro expansion using macropro.Interpolate directly,
// without going through sqlds. The mock driver is no longer required.
func TestInterpolate(t *testing.T) {
	from, _ := time.Parse("2006-01-02T15:04:05.000Z", "2014-11-12T11:45:26.123Z")
	to, _ := time.Parse("2006-01-02T15:04:05.000Z", "2015-11-12T11:45:26.456Z")

	tableName := "my_table"
	tableColumn := "my_col"

	type test struct {
		name   string
		input  string
		output string
	}

	tests := []test{
		{input: "select toStartOfInterval(time, INTERVAL $__fromGrafanaInterval(5m))", output: "select toStartOfInterval(time, INTERVAL 5 minute)", name: "Grafana dashboard interval"},
		{input: "select toStartOfInterval(time, INTERVAL $__fromGrafanaInterval('5m'))", output: "select toStartOfInterval(time, INTERVAL 5 minute)", name: "quoted Grafana dashboard interval"},
		{input: "select * from foo where $__timeFilter(cast(sth as timestamp))", output: "select * from foo where cast(sth as timestamp) >= toDateTime(1415792726) AND cast(sth as timestamp) <= toDateTime(1447328726)", name: "clickhouse timeFilter"},
		{input: "select * from foo where $__timeFilter(cast(sth as timestamp) )", output: "select * from foo where cast(sth as timestamp) >= toDateTime(1415792726) AND cast(sth as timestamp) <= toDateTime(1447328726)", name: "clickhouse timeFilter with empty spaces"},
		{input: "select * from foo where $__timeFilter_ms(cast(sth as timestamp))", output: "select * from foo where cast(sth as timestamp) >= fromUnixTimestamp64Milli(1415792726123) AND cast(sth as timestamp) <= fromUnixTimestamp64Milli(1447328726456)", name: "clickhouse timeFilter_ms"},
		{input: "select * from foo where $__timeFilter_ms(cast(sth as timestamp) )", output: "select * from foo where cast(sth as timestamp) >= fromUnixTimestamp64Milli(1415792726123) AND cast(sth as timestamp) <= fromUnixTimestamp64Milli(1447328726456)", name: "clickhouse timeFilter_ms with empty spaces"},
		{input: "select * from foo where ( date >= $__fromTime and date <= $__toTime ) limit 100", output: "select * from foo where ( date >= toDateTime(1415792726) and date <= toDateTime(1447328726) ) limit 100", name: "clickhouse fromTime and toTime"},
		{input: "select * from foo where ( date >= $__fromTime ) and ( date <= $__toTime ) limit 100", output: "select * from foo where ( date >= toDateTime(1415792726) ) and ( date <= toDateTime(1447328726) ) limit 100", name: "clickhouse fromTime and toTime inside a complex clauses"},
		{input: "select * from foo where ( date >= $__fromTime_ms and date <= $__toTime_ms ) limit 100", output: "select * from foo where ( date >= fromUnixTimestamp64Milli(1415792726123) and date <= fromUnixTimestamp64Milli(1447328726456) ) limit 100", name: "clickhouse fromTime_ms and toTime_ms"},
		{input: "select * from foo where ( date >= $__fromTime_ms ) and ( date <= $__toTime_ms ) limit 100", output: "select * from foo where ( date >= fromUnixTimestamp64Milli(1415792726123) ) and ( date <= fromUnixTimestamp64Milli(1447328726456) ) limit 100", name: "clickhouse fromTime_ms and toTime_ms inside a complex clauses"},
	}

	for i, tc := range tests {
		t.Run(fmt.Sprintf("[%d/%d] %s", i+1, len(tests), tc.name), func(t *testing.T) {
			query := &sqlutil.Query{
				RawSQL: tc.input,
				Table:  tableName,
				Column: tableColumn,
				TimeRange: backend.TimeRange{
					From: from,
					To:   to,
				},
			}
			interpolatedQuery, err := Interpolate(tc.input, query)
			require.Nil(t, err)
			assert.Equal(t, tc.output, interpolatedQuery)
		})
	}
}

// TestInterpolateNestedMacros guards against the regression introduced by the
// macropro migration, where a macro passed as an argument to another macro
// stopped expanding. The inner token reached ClickHouse verbatim and every
// such query failed with UNKNOWN_IDENTIFIER at runtime, with no error at
// build time. Nested macros must expand innermost-first, restoring the
// behavior these query shapes had before the migration.
func TestInterpolateNestedMacros(t *testing.T) {
	from, _ := time.Parse("2006-01-02T15:04:05.000Z", "2014-11-12T11:45:26.123Z")
	to, _ := time.Parse("2006-01-02T15:04:05.000Z", "2015-11-12T11:45:26.456Z")

	type test struct {
		name   string
		input  string
		output string
	}

	tests := []test{
		{
			name:   "macro as sole argument of another macro (#2038 repro)",
			input:  "SELECT $__timeInterval($__fromTime) AS from_time",
			output: "SELECT toStartOfInterval(toDateTime(toDateTime(1415792726)), INTERVAL 60 second) AS from_time",
		},
		{
			name:   "millisecond variants nest the same way",
			input:  "SELECT $__timeInterval_ms($__fromTime_ms)",
			output: "SELECT toStartOfInterval(toDateTime64(fromUnixTimestamp64Milli(1415792726123), 3), INTERVAL 60000 millisecond)",
		},
		{
			name:   "macro nested inside a larger argument expression",
			input:  "select * from foo where $__timeFilter(coalesce(closed_at, $__toTime))",
			output: "select * from foo where coalesce(closed_at, toDateTime(1447328726)) >= toDateTime(1415792726) AND coalesce(closed_at, toDateTime(1447328726)) <= toDateTime(1447328726)",
		},
	}

	for i, tc := range tests {
		t.Run(fmt.Sprintf("[%d/%d] %s", i+1, len(tests), tc.name), func(t *testing.T) {
			query := &sqlutil.Query{
				RawSQL:   tc.input,
				Interval: time.Minute,
				TimeRange: backend.TimeRange{
					From: from,
					To:   to,
				},
			}
			interpolatedQuery, err := Interpolate(tc.input, query)
			require.Nil(t, err)
			assert.Equal(t, tc.output, interpolatedQuery)
		})
	}
}

// TestInterpolateBackslashEscapedStringLiterals guards against macropro's
// comment-stripping pass mis-terminating a ClickHouse string literal at a
// backslash-escaped quote (\'), which would let a following -- or /* token be
// treated as a comment and blank out any macro after it. ClickHouse enables
// C-style backslash escapes in string literals by default, so \' is a valid,
// common way to embed a quote and must not corrupt macro expansion.
func TestInterpolateBackslashEscapedStringLiterals(t *testing.T) {
	from, _ := time.Parse("2006-01-02T15:04:05.000Z", "2014-11-12T11:45:26.123Z")
	to, _ := time.Parse("2006-01-02T15:04:05.000Z", "2015-11-12T11:45:26.456Z")

	type test struct {
		name   string
		input  string
		output string
	}

	tests := []test{
		{
			name:   "backslash-escaped quote with -- inside the literal keeps the trailing macro",
			input:  `select * from foo where msg = 'it\'s -- fine' and $__fromTime`,
			output: `select * from foo where msg = 'it\'s -- fine' and toDateTime(1415792726)`,
		},
		{
			name:   "backslash-escaped quote with /* inside the literal keeps the trailing macro",
			input:  `select * from foo where msg = 'a\'/*x' and $__toTime`,
			output: `select * from foo where msg = 'a\'/*x' and toDateTime(1447328726)`,
		},
		{
			name:   "doubled-quote escape is still preserved",
			input:  `select * from foo where msg = 'it''s' and $__fromTime`,
			output: `select * from foo where msg = 'it''s' and toDateTime(1415792726)`,
		},
	}

	for i, tc := range tests {
		t.Run(fmt.Sprintf("[%d/%d] %s", i+1, len(tests), tc.name), func(t *testing.T) {
			query := &sqlutil.Query{
				RawSQL: tc.input,
				TimeRange: backend.TimeRange{
					From: from,
					To:   to,
				},
			}
			interpolatedQuery, err := Interpolate(tc.input, query)
			require.Nil(t, err)
			assert.Equal(t, tc.output, interpolatedQuery)
		})
	}
}

// TestInterpolateBacktickAndDollarQuotedRegions guards against macropro's
// comment-stripping pass mis-lexing ClickHouse backtick-quoted identifiers
// and dollar-quoted string literals. Without BacktickQuote, an apostrophe
// inside `it's` opens a phantom string region that swallows the rest of the
// query, and comment-like sequences inside backticks are stripped. Without
// DollarQuote, a -- inside $tag$…$tag$ is treated as a line comment. Either
// way the emitted SQL is silently corrupted and trailing macros are dropped.
func TestInterpolateBacktickAndDollarQuotedRegions(t *testing.T) {
	from, _ := time.Parse("2006-01-02T15:04:05.000Z", "2014-11-12T11:45:26.123Z")
	to, _ := time.Parse("2006-01-02T15:04:05.000Z", "2015-11-12T11:45:26.456Z")

	type test struct {
		name   string
		input  string
		output string
	}

	tests := []test{
		{
			name:   "backtick identifier with apostrophe keeps later literal and macro intact",
			input:  "SELECT `it's` AS x, msg FROM t WHERE msg = 'a--b' AND $__timeFilter(ts)",
			output: "SELECT `it's` AS x, msg FROM t WHERE msg = 'a--b' AND ts >= toDateTime(1415792726) AND ts <= toDateTime(1447328726)",
		},
		{
			name:   "backtick identifier containing -- and /* survives verbatim",
			input:  "SELECT `a--b`, `c/*d` FROM t WHERE $__fromTime",
			output: "SELECT `a--b`, `c/*d` FROM t WHERE toDateTime(1415792726)",
		},
		{
			name:   "dollar-quoted string containing -- survives with macro expanded",
			input:  "SELECT $doc$a--b$doc$ AS x FROM t WHERE $__toTime",
			output: "SELECT $doc$a--b$doc$ AS x FROM t WHERE toDateTime(1447328726)",
		},
	}

	for i, tc := range tests {
		t.Run(fmt.Sprintf("[%d/%d] %s", i+1, len(tests), tc.name), func(t *testing.T) {
			query := &sqlutil.Query{
				RawSQL: tc.input,
				TimeRange: backend.TimeRange{
					From: from,
					To:   to,
				},
			}
			interpolatedQuery, err := Interpolate(tc.input, query)
			require.Nil(t, err)
			assert.Equal(t, tc.output, interpolatedQuery)
		})
	}
}

// Arity errors surface in the panel, so each one names the form the user needs.
func TestMacroArityErrorsNameTheExpectedForm(t *testing.T) {
	ctx := makeCtx(time.Time{}, time.Time{}, 0)

	cases := []struct {
		name string
		call func() error
		want string
	}{
		{"timeFilter", func() error { _, err := TimeFilter(ctx, nil); return err }, "usage: $__timeFilter(timeColumn)"},
		{"timeFilter_ms", func() error { _, err := TimeFilterMs(ctx, nil); return err }, "usage: $__timeFilter_ms(timeColumn)"},
		{"dateFilter", func() error { _, err := DateFilter(ctx, nil); return err }, "usage: $__dateFilter(dateColumn)"},
		{"dateTimeFilter", func() error { _, err := DateTimeFilter(ctx, []string{"d"}); return err }, "usage: $__dateTimeFilter(dateColumn, timeColumn)"},
		{"timeInterval", func() error { _, err := TimeInterval(ctx, []string{"ts", "'1d'"}); return err }, "usage: $__timeInterval(timeColumn), the bucket size comes from the dashboard interval"},
		{"timeInterval_ms", func() error { _, err := TimeIntervalMs(ctx, nil); return err }, "usage: $__timeInterval_ms(timeColumn), the bucket size comes from the dashboard interval"},
		{"fromGrafanaInterval", func() error { _, err := FromGrafanaInterval(ctx, nil); return err }, "usage: $__fromGrafanaInterval(interval)"},
		{"timeGroup", func() error { _, err := TimeGroup(ctx, nil); return err }, "usage: $__timeGroup(timeColumn, interval)"},
		{"timeFrom", func() error { _, err := TimeFrom(ctx, []string{"a", "b"}); return err }, "usage: $__timeFrom() or $__timeFrom(timeColumn)"},
		{"timeTo", func() error { _, err := TimeTo(ctx, []string{"a", "b"}); return err }, "usage: $__timeTo() or $__timeTo(timeColumn)"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			err := tc.call()
			require.Error(t, err)
			assert.Contains(t, err.Error(), tc.want)
		})
	}
}

func TestInterpolateTimeBoundaryValueForm(t *testing.T) {
	from, _ := time.Parse(time.RFC3339, "2014-11-12T11:45:26Z")
	to, _ := time.Parse(time.RFC3339, "2015-11-12T11:45:26Z")
	q := &sqlutil.Query{TimeRange: backend.TimeRange{From: from, To: to}}

	got, err := Interpolate("SELECT * FROM t WHERE ts >= $__timeFrom() AND ts <= $__timeTo AND $__timeFrom(ts)", q)
	require.NoError(t, err)
	assert.Equal(t, "SELECT * FROM t WHERE ts >= toDateTime(1415792726) AND ts <= toDateTime(1447328726) AND ts >= toDateTime(1415792726)", got)
}

func TestMacroInterval(t *testing.T) {
	from := time.Unix(1415792726, 0)
	to := time.Unix(1447328726, 0)
	tests := []struct {
		name     string
		interval time.Duration
		want     string
	}{
		{"whole minutes", 5 * time.Minute, "5m"},
		{"whole hours stay in hours", 24 * time.Hour, "24h"},
		{"whole days render in hours", 7 * 24 * time.Hour, "168h"},
		{"minutes that are not whole hours stay exact", 90 * time.Minute, "90m"},
		{"hours that are not whole days stay exact", 36 * time.Hour, "36h"},
		{"seconds that are not whole minutes stay exact", 90 * time.Second, "90s"},
		{"milliseconds that are not whole seconds stay exact", 1500 * time.Millisecond, "1500ms"},
		{"zero", 0, "0s"},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			got, err := ClickHouseMacros["interval"](makeCtx(from, to, tt.interval), nil)
			require.NoError(t, err)
			assert.Equal(t, tt.want, got)
		})
	}
}
