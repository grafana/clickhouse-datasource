package macros

import (
	"fmt"
	"math"
	"regexp"
	"strconv"
	"strings"
	"time"

	"github.com/grafana/grafana-plugin-sdk-go/backend"
	"github.com/grafana/grafana-plugin-sdk-go/data/sqlutil"
	"github.com/grafana/macropro"
)

const grafanaIntervalForm = "<integer><unit> (unit one of ms, s, m, h, d, w, M, y)"

var grafanaIntervalUnits = map[string]string{
	"ms": "millisecond",
	"s":  "second",
	"m":  "minute",
	"h":  "hour",
	"d":  "day",
	"w":  "week",
	"M":  "month",
	"y":  "year",
}

// badArgsErr wraps a bad-argument-count error so that downstream callers
// (sqlds/grafana) classify it as ErrorSourceDownstream rather than a plugin
// bug. macropro's MacroFunc signature forbids a backend.ErrorWithSource
// return type, so we wrap via backend.DownstreamError and let errors.As
// unwrap it at the sqlds boundary.
func badArgsErr(macro string, want, got int, usage string) error {
	return backend.DownstreamError(fmt.Errorf("%w: %s expected %d argument(s), received %d, usage: %s", sqlutil.ErrorBadArgumentCount, macro, want, got, usage))
}

// timeToDate converts a time.Time to a ClickHouse Date literal.
func timeToDate(t time.Time) string {
	return fmt.Sprintf("toDate('%s')", t.Format("2006-01-02"))
}

// timeToDateTime converts a time.Time to a ClickHouse DateTime (seconds precision).
func timeToDateTime(t time.Time) string {
	return fmt.Sprintf("toDateTime(%d)", t.Unix())
}

// timeToDateTime64 converts a time.Time to a ClickHouse DateTime64 (milliseconds precision).
func timeToDateTime64(t time.Time) string {
	return fmt.Sprintf("fromUnixTimestamp64Milli(%d)", t.UnixMilli())
}

// contextFrom builds a macropro QueryContext from a sqlds Query.
func contextFrom(q *sqlutil.Query) macropro.QueryContext[struct{}] {
	return macropro.QueryContext[struct{}]{
		TimeRange: macropro.TimeRange{
			From: q.TimeRange.From,
			To:   q.TimeRange.To,
		},
		Interval:   q.Interval,
		IntervalMS: q.Interval.Milliseconds(),
		Table:      q.Table,
		Column:     q.Column,
	}
}

// FromTimeFilter returns toDateTime(<from_unix>) for the query time range start.
func FromTimeFilter(ctx macropro.QueryContext[struct{}], args []string) (string, error) {
	return timeToDateTime(ctx.TimeRange.From), nil
}

// ToTimeFilter returns toDateTime(<to_unix>) for the query time range end.
func ToTimeFilter(ctx macropro.QueryContext[struct{}], args []string) (string, error) {
	return timeToDateTime(ctx.TimeRange.To), nil
}

// FromTimeFilterMs returns fromUnixTimestamp64Milli(<from_ms>) for the query time range start.
func FromTimeFilterMs(ctx macropro.QueryContext[struct{}], args []string) (string, error) {
	return timeToDateTime64(ctx.TimeRange.From), nil
}

// ToTimeFilterMs returns fromUnixTimestamp64Milli(<to_ms>) for the query time range end.
func ToTimeFilterMs(ctx macropro.QueryContext[struct{}], args []string) (string, error) {
	return timeToDateTime64(ctx.TimeRange.To), nil
}

// TimeFilter returns a seconds-precision time range filter expression.
// $__timeFilter(col) → col >= toDateTime(<from>) AND col <= toDateTime(<to>)
func TimeFilter(ctx macropro.QueryContext[struct{}], args []string) (string, error) {
	if len(args) != 1 {
		return "", badArgsErr("$__timeFilter", 1, len(args), "$__timeFilter(timeColumn)")
	}
	col := args[0]
	return fmt.Sprintf("%s >= %s AND %s <= %s", col, timeToDateTime(ctx.TimeRange.From), col, timeToDateTime(ctx.TimeRange.To)), nil
}

// TimeFilterMs returns a millisecond-precision time range filter expression.
// $__timeFilter_ms(col) → col >= fromUnixTimestamp64Milli(<from>) AND col <= fromUnixTimestamp64Milli(<to>)
func TimeFilterMs(ctx macropro.QueryContext[struct{}], args []string) (string, error) {
	if len(args) != 1 {
		return "", badArgsErr("$__timeFilter_ms", 1, len(args), "$__timeFilter_ms(timeColumn)")
	}
	col := args[0]
	return fmt.Sprintf("%s >= %s AND %s <= %s", col, timeToDateTime64(ctx.TimeRange.From), col, timeToDateTime64(ctx.TimeRange.To)), nil
}

// DateFilter returns a date-only range filter expression.
// $__dateFilter(col) → col >= toDate('YYYY-MM-DD') AND col <= toDate('YYYY-MM-DD')
func DateFilter(ctx macropro.QueryContext[struct{}], args []string) (string, error) {
	if len(args) != 1 {
		return "", badArgsErr("$__dateFilter", 1, len(args), "$__dateFilter(dateColumn)")
	}
	col := args[0]
	return fmt.Sprintf("%s >= %s AND %s <= %s", col, timeToDate(ctx.TimeRange.From), col, timeToDate(ctx.TimeRange.To)), nil
}

// DateTimeFilter returns a combined date+time range filter for separate date and time columns.
// $__dateTimeFilter(dateCol, timeCol) → (dateCol >= toDate(...) AND ...) AND (timeCol >= toDateTime(...) AND ...)
func DateTimeFilter(ctx macropro.QueryContext[struct{}], args []string) (string, error) {
	if len(args) != 2 {
		return "", badArgsErr("$__dateTimeFilter", 2, len(args), "$__dateTimeFilter(dateColumn, timeColumn)")
	}
	dateCol, timeCol := args[0], args[1]
	dateFilter := fmt.Sprintf("(%s >= %s AND %s <= %s)", dateCol, timeToDate(ctx.TimeRange.From), dateCol, timeToDate(ctx.TimeRange.To))
	timeFilter := fmt.Sprintf("(%s >= %s AND %s <= %s)", timeCol, timeToDateTime(ctx.TimeRange.From), timeCol, timeToDateTime(ctx.TimeRange.To))
	return fmt.Sprintf("%s AND %s", dateFilter, timeFilter), nil
}

// wholeSeconds converts an interval to whole seconds, at least 1. It rounds up
// so a fractional interval such as a 1500ms per-query min interval never
// buckets finer than the floor it sets.
func wholeSeconds(d time.Duration) int64 {
	return max((int64(d)+int64(time.Second)-1)/int64(time.Second), 1)
}

// TimeInterval returns a ClickHouse toStartOfInterval expression with seconds precision.
// $__timeInterval(col) → toStartOfInterval(toDateTime(col), INTERVAL N second)
func TimeInterval(ctx macropro.QueryContext[struct{}], args []string) (string, error) {
	if len(args) != 1 {
		return "", badArgsErr("$__timeInterval", 1, len(args), "$__timeInterval(timeColumn), the bucket size comes from the dashboard interval")
	}
	return fmt.Sprintf("toStartOfInterval(toDateTime(%s), INTERVAL %d second)", args[0], wholeSeconds(ctx.Interval)), nil
}

// TimeIntervalMs returns a ClickHouse toStartOfInterval expression with milliseconds precision.
// $__timeInterval_ms(col) → toStartOfInterval(toDateTime64(col, 3), INTERVAL N millisecond)
func TimeIntervalMs(ctx macropro.QueryContext[struct{}], args []string) (string, error) {
	if len(args) != 1 {
		return "", badArgsErr("$__timeInterval_ms", 1, len(args), "$__timeInterval_ms(timeColumn), the bucket size comes from the dashboard interval")
	}
	ms := math.Max(float64(ctx.IntervalMS), 1)
	return fmt.Sprintf("toStartOfInterval(toDateTime64(%s, 3), INTERVAL %d millisecond)", args[0], int(ms)), nil
}

// IntervalSeconds returns the query interval in whole seconds (minimum 1).
// $__interval_s → N
func IntervalSeconds(ctx macropro.QueryContext[struct{}], args []string) (string, error) {
	return fmt.Sprintf("%d", wholeSeconds(ctx.Interval)), nil
}

// FromGrafanaInterval converts a Grafana interval variable in <integer><unit> form to
// ClickHouse INTERVAL syntax. The unit is one of ms, s, m, h, d, w, M, or y.
// Unlike $__timeGroup, it does not accept compound durations.
// $__fromGrafanaInterval('5m') → 5 minute
func FromGrafanaInterval(_ macropro.QueryContext[struct{}], args []string) (string, error) {
	if len(args) != 1 {
		return "", badArgsErr("$__fromGrafanaInterval", 1, len(args), "$__fromGrafanaInterval(interval)")
	}

	interval := strings.Trim(strings.TrimSpace(args[0]), "'\"")
	if interval == "" {
		return "", backend.DownstreamError(fmt.Errorf("$__fromGrafanaInterval: expected %s, got empty interval", grafanaIntervalForm))
	}

	unitSuffix := interval[len(interval)-1:]
	if strings.HasSuffix(interval, "ms") {
		unitSuffix = "ms"
	}
	unit, ok := grafanaIntervalUnits[unitSuffix]
	if !ok {
		return "", backend.DownstreamError(fmt.Errorf("$__fromGrafanaInterval: expected %s, got %q", grafanaIntervalForm, interval))
	}

	value, err := strconv.ParseUint(strings.TrimSuffix(interval, unitSuffix), 10, 64)
	if err != nil {
		return "", backend.DownstreamError(fmt.Errorf("$__fromGrafanaInterval: expected %s, got %q: %w", grafanaIntervalForm, interval, err))
	}
	if value == 0 {
		return "", backend.DownstreamError(fmt.Errorf("$__fromGrafanaInterval: interval must be positive, got %q", interval))
	}
	return fmt.Sprintf("%d %s", value, unit), nil
}

// Interval renders $__interval as the largest of hours, minutes, seconds or
// milliseconds that divides the interval exactly, so a per-query min interval
// such as 90m never renders finer than the floor it sets.
func Interval(ctx macropro.QueryContext[struct{}], _ []string) (string, error) {
	d := ctx.Interval
	if d == 0 {
		return "0s", nil
	}
	switch {
	case d%time.Hour == 0:
		return fmt.Sprintf("%dh", int64(d/time.Hour)), nil
	case d%time.Minute == 0:
		return fmt.Sprintf("%dm", int64(d/time.Minute)), nil
	case d%time.Second == 0:
		return fmt.Sprintf("%ds", int64(d/time.Second)), nil
	default:
		return fmt.Sprintf("%dms", int64(d/time.Millisecond)), nil
	}
}

// TimeFrom is the ClickHouse-native $__timeFrom, dual mode like the macropro default.
// $__timeFrom() → toDateTime(<from_unix>), $__timeFrom(col) → col >= toDateTime(<from_unix>)
func TimeFrom(ctx macropro.QueryContext[struct{}], args []string) (string, error) {
	return timeBoundary("$__timeFrom", ">=", ctx.TimeRange.From, args)
}

// TimeTo is the ClickHouse-native $__timeTo, dual mode like the macropro default.
// $__timeTo() → toDateTime(<to_unix>), $__timeTo(col) → col <= toDateTime(<to_unix>)
func TimeTo(ctx macropro.QueryContext[struct{}], args []string) (string, error) {
	return timeBoundary("$__timeTo", "<=", ctx.TimeRange.To, args)
}

func timeBoundary(name, op string, t time.Time, args []string) (string, error) {
	switch {
	case len(args) == 0 || (len(args) == 1 && args[0] == ""):
		return timeToDateTime(t), nil
	case len(args) == 1:
		return fmt.Sprintf("%s %s %s", args[0], op, timeToDateTime(t)), nil
	}
	return "", backend.DownstreamError(fmt.Errorf("%w: %s accepts at most 1 argument, received %d, usage: %s() or %s(timeColumn)",
		sqlutil.ErrorBadArgumentCount, name, len(args), name, name))
}

// dayWeekInterval matches a single day or week interval such as 1d or 2w, which
// time.ParseDuration rejects but Grafana interval strings commonly use.
var dayWeekInterval = regexp.MustCompile(`^(\d+)([dw])$`)

func parseTimeGroupInterval(s string) (time.Duration, error) {
	d, err := time.ParseDuration(s)
	if err == nil {
		return d, nil
	}
	m := dayWeekInterval.FindStringSubmatch(s)
	if m == nil {
		return 0, err
	}
	n, convErr := strconv.ParseInt(m[1], 10, 64)
	if convErr != nil {
		return 0, convErr
	}
	unit := 24 * time.Hour
	if m[2] == "w" {
		unit = 7 * 24 * time.Hour
	}
	if n > int64(math.MaxInt64/unit) {
		return 0, fmt.Errorf("interval %q is too large", s)
	}
	return time.Duration(n) * unit, nil
}

// TimeGroup overrides sqlutil's SQL-Server-style datepart() output — which
// is invalid syntax in ClickHouse — with toStartOfInterval, the ClickHouse
// idiom for time bucketing.
// $__timeGroup(col, 5m) → toStartOfInterval(toDateTime(col), INTERVAL 300 second)
func TimeGroup(_ macropro.QueryContext[struct{}], args []string) (string, error) {
	if len(args) != 2 {
		return "", badArgsErr("$__timeGroup", 2, len(args), "$__timeGroup(timeColumn, interval)")
	}
	col := strings.TrimSpace(args[0])
	periodStr := strings.Trim(strings.TrimSpace(args[1]), "'\"")

	d, err := parseTimeGroupInterval(periodStr)
	if err != nil {
		return "", backend.DownstreamError(fmt.Errorf("$__timeGroup: invalid interval %q: %w", periodStr, err))
	}
	secs := int64(math.Round(d.Seconds()))
	if secs <= 0 {
		return "", backend.DownstreamError(fmt.Errorf("$__timeGroup: interval must be positive, got %q", periodStr))
	}
	return fmt.Sprintf("toStartOfInterval(toDateTime(%s), INTERVAL %d second)", col, secs), nil
}

// ClickHouseMacros is the complete macro set used by the ClickHouse datasource.
// It layers ClickHouse-specific handlers on top of macropro.DefaultMacros so
// that the effective set covers both the SDK-standard names (interval,
// interval_ms, timeFilter, timeFrom, timeTo, timeGroup, table, column) and
// ClickHouse-specific extensions (fromTime, toTime, dateFilter, etc.).
//
// Where the dialect-neutral default produces output that does not parse as
// valid ClickHouse SQL — timeFilter, timeFrom, timeTo, timeGroup — the
// override below emits ClickHouse-native functions (toDateTime,
// toStartOfInterval). interval is overridden so that its rendering does not
// change with the macropro version. The remaining defaults (interval_ms,
// table, column) are reused as-is.
var ClickHouseMacros = macropro.MergeMacros(
	macropro.DefaultMacros[struct{}](),
	macropro.MacroMap[struct{}]{
		// Overrides of SDK defaults with ClickHouse-correct SQL.
		"timeFilter": TimeFilter,
		"timeFrom":   TimeFrom,
		"timeTo":     TimeTo,
		"timeGroup":  TimeGroup,
		"interval":   Interval,

		// ClickHouse-specific extensions (no SDK-default equivalent).
		"fromTime":            FromTimeFilter,
		"toTime":              ToTimeFilter,
		"fromTime_ms":         FromTimeFilterMs,
		"toTime_ms":           ToTimeFilterMs,
		"timeFilter_ms":       TimeFilterMs,
		"dateFilter":          DateFilter,
		"dateTimeFilter":      DateTimeFilter,
		"dt":                  DateTimeFilter,
		"timeInterval":        TimeInterval,
		"timeInterval_ms":     TimeIntervalMs,
		"interval_s":          IntervalSeconds,
		"fromGrafanaInterval": FromGrafanaInterval,
	},
)

// clickHouseComments is the comment/quote style macropro uses when stripping
// comments before macro expansion. It keeps the standard -- and /* */
// stripping (which protects against macros hidden inside comments) and adds
// the quoting rules ClickHouse supports on top of plain single quotes:
//   - BackslashEscape for ClickHouse's default C-style string escapes (e.g.
//     'O\'Brien'), so a \' is not mis-read as the closing quote.
//   - BacktickQuote for backtick-quoted identifiers (e.g. `it's` or `a--b`),
//     so quote- and comment-like sequences inside them are not mis-lexed.
//   - DollarQuote for dollar-quoted string literals (e.g. $tag$a--b$tag$),
//     so a -- inside them is not treated as a line comment.
//
// Without these flags macropro mis-terminates the region, treats the trailing
// text as a string or comment, and silently drops any macro that follows,
// corrupting the emitted SQL with no error.
const clickHouseComments = macropro.LineComment | macropro.BlockComment | macropro.BackslashEscape | macropro.BacktickQuote | macropro.DollarQuote

// Interpolate expands all $__ macros in rawSQL using macropro's parsing engine.
// Unknown macros are left unchanged; a handler error returns the original query and the error.
//
// Statement macros ($__columns, $__rateColumns, $__perSecondColumns,
// $__increaseColumns, $__lttb) expand first, because they rewrite the whole
// statement rather than a single token. Their output contains ordinary
// $__timeInterval and $__timeFilter calls, which the macropro pass below then
// expands like any other macro.
//
// $__searchFilter expands to % here (nothing typed). Use
// InterpolateWithSearchFilter to supply the text typed into a variable dropdown.
func Interpolate(rawSQL string, q *sqlutil.Query) (string, error) {
	return InterpolateWithSearchFilter(rawSQL, q, "")
}

// InterpolateWithSearchFilter is Interpolate with a value for $__searchFilter,
// the text the user typed into a query variable dropdown. The value is escaped
// for a single-quoted string literal, and a query that uses the macro anywhere
// else is rejected, so the typed text cannot change the shape of the SQL.
func InterpolateWithSearchFilter(rawSQL string, q *sqlutil.Query, searchFilterValue string) (string, error) {
	sql, err := expandStatementMacros(rawSQL, q)
	if err != nil {
		return rawSQL, err
	}
	macroSet := ClickHouseMacros
	if strings.Contains(sql, searchFilterMacro) {
		if err := checkSearchFilterQuoting(sql); err != nil {
			return rawSQL, err
		}
		macroSet = macropro.MergeMacros(ClickHouseMacros, macropro.MacroMap[struct{}]{
			"searchFilter": searchFilter(searchFilterValue),
		})
	}
	return macropro.Interpolate(sql, macroSet, contextFrom(q), macropro.WithComments(clickHouseComments))
}

// RemoveQuotesInArgs removes all quotes from macro arguments.
func RemoveQuotesInArgs(args []string) []string {
	updatedArgs := []string{}
	for _, arg := range args {
		replacer := strings.NewReplacer(
			"\"", "",
			"'", "",
		)
		updatedArgs = append(updatedArgs, replacer.Replace(arg))
	}
	return updatedArgs
}

// IsValidComparisonPredicates checks whether s is a valid SQL comparison operator.
func IsValidComparisonPredicates(comparison_predicates string) bool {
	switch comparison_predicates {
	case "=", "!=", "<>", "<", "<=", ">", ">=":
		return true
	}
	return false
}
