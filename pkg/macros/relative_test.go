package macros

import (
	"testing"
	"time"

	"github.com/grafana/grafana-plugin-sdk-go/backend"
	"github.com/grafana/grafana-plugin-sdk-go/data/sqlutil"
	"github.com/grafana/macropro"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// A refresh of "Last 6 hours": Grafana resolved the range half a second ago.
var (
	relativeNow  = time.UnixMilli(1765551601250).UTC()
	relativeTo   = time.UnixMilli(1765551600750).UTC()
	relativeFrom = relativeTo.Add(-6 * time.Hour)
)

func TestNewRelativeRange(t *testing.T) {
	day := 24 * time.Hour
	tests := []struct {
		name    string
		rawFrom string
		rawTo   string
		// The range ends toAgo before relativeNow and starts width before that.
		toAgo time.Duration
		width time.Duration
		want  RelativeRange
	}{
		{name: "last 6 hours", rawFrom: "now-6h", rawTo: "now", width: 6 * time.Hour,
			want: RelativeRange{toRelative: true, fromRelative: true}},
		{name: "start in calendar units", rawFrom: "now-1M", rawTo: "now", width: 30 * day,
			want: RelativeRange{toRelative: true, fromRelative: true}},
		{name: "start with several offsets and a fiscal unit", rawFrom: "now-1fy+2d-3h", rawTo: "now", width: 300 * day,
			want: RelativeRange{toRelative: true, fromRelative: true}},
		{name: "start with white space", rawFrom: "now - 6h", rawTo: "now", width: 6 * time.Hour,
			want: RelativeRange{toRelative: true, fromRelative: true}},
		{name: "rounded start: today so far", rawFrom: "now/d", rawTo: "now", width: 7 * time.Hour,
			want: RelativeRange{toRelative: true}},
		{name: "start rounded after an offset", rawFrom: "now-7d/d", rawTo: "now", width: 7 * day,
			want: RelativeRange{toRelative: true}},
		{name: "start at a fixed instant", rawFrom: "", rawTo: "now", width: time.Hour,
			want: RelativeRange{toRelative: true}},
		{name: "end a fixed time before now", rawFrom: "now-6h", rawTo: "now-5m", toAgo: 5 * time.Minute, width: 6 * time.Hour,
			want: RelativeRange{toRelative: true, toOffset: 5 * time.Minute, fromRelative: true}},
		{name: "end with several offsets and a missing count", rawFrom: "now-6h", rawTo: "now-h-30m+10s", toAgo: 90*time.Minute - 10*time.Second, width: time.Hour,
			want: RelativeRange{toRelative: true, toOffset: 90*time.Minute - 10*time.Second, fromRelative: true}},
		{name: "end after now", rawFrom: "now-6h", rawTo: "now+1h", toAgo: -time.Hour, width: 7 * time.Hour,
			want: RelativeRange{toRelative: true, toOffset: -time.Hour, fromRelative: true}},

		{name: "end at a fixed instant", rawFrom: "now-6h", rawTo: "", width: 6 * time.Hour},
		{name: "rounded end: today", rawFrom: "now/d", rawTo: "now/d", toAgo: -3 * time.Hour, width: day},
		{name: "end in days, which do not always last the same", rawFrom: "now-7d", rawTo: "now-1d", toAgo: day, width: 6 * day},
		{name: "no ranges at all", width: time.Hour},
		{name: "not date math", rawFrom: "now-6h", rawTo: "nowhere", width: time.Hour},
		{name: "white space before now", rawFrom: "now-6h", rawTo: " now", width: time.Hour},
		{name: "unknown unit", rawFrom: "now-6h", rawTo: "now-5x", width: time.Hour},
		{name: "offset too large to add up", rawFrom: "now-6h", rawTo: "now-9999999999h", width: time.Hour},

		// The end has to be where its spelling puts it.
		{name: "resolved a while ago", rawFrom: "now-6h", rawTo: "now", toAgo: 11 * time.Second, width: 6 * time.Hour},
		{name: "resolved by a clock that is ahead", rawFrom: "now-6h", rawTo: "now", toAgo: -11 * time.Second, width: 6 * time.Hour},
		{name: "spelling of another range", rawFrom: "now-6h", rawTo: "now", toAgo: 5 * time.Minute, width: 6 * time.Hour},
		{name: "resolved within the tolerance", rawFrom: "now-6h", rawTo: "now", toAgo: 9 * time.Second, width: 6 * time.Hour,
			want: RelativeRange{toRelative: true, fromRelative: true}},
		{name: "resolved by a clock that is slightly ahead", rawFrom: "now-6h", rawTo: "now-5m", toAgo: 5*time.Minute - 9*time.Second, width: 6 * time.Hour,
			want: RelativeRange{toRelative: true, toOffset: 5 * time.Minute, fromRelative: true}},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			to := relativeNow.Add(-tt.toAgo)
			tr := backend.TimeRange{From: to.Add(-tt.width), To: to}
			assert.Equal(t, tt.want, NewRelativeRange(tt.rawFrom, tt.rawTo, tr, relativeNow))
		})
	}
}

func TestRelativeRangeRendering(t *testing.T) {
	tr := macropro.TimeRange{From: relativeFrom, To: relativeTo}
	tests := []struct {
		name     string
		relative RelativeRange
		tr       macropro.TimeRange
		from     string
		to       string
		fromMs   string
		toMs     string
	}{
		{name: "neither end follows the clock", tr: tr,
			from: "toDateTime(1765530000)", to: "toDateTime(1765551600)",
			fromMs: "fromUnixTimestamp64Milli(1765530000750)", toMs: "fromUnixTimestamp64Milli(1765551600750)"},
		{name: "both ends follow the clock", relative: RelativeRange{toRelative: true, fromRelative: true}, tr: tr,
			from: "subtractSeconds(now(), 21600)", to: "now()",
			fromMs: "subtractMilliseconds(now64(3), 21600000)", toMs: "now64(3)"},
		{name: "only the end follows the clock", relative: RelativeRange{toRelative: true}, tr: tr,
			from: "toDateTime(1765530000)", to: "now()",
			fromMs: "fromUnixTimestamp64Milli(1765530000750)", toMs: "now64(3)"},
		{name: "the end is before now", relative: RelativeRange{toRelative: true, toOffset: 5 * time.Minute, fromRelative: true}, tr: tr,
			from: "subtractSeconds(now(), 21900)", to: "subtractSeconds(now(), 300)",
			fromMs: "subtractMilliseconds(now64(3), 21900000)", toMs: "subtractMilliseconds(now64(3), 300000)"},
		{name: "the end is after now", relative: RelativeRange{toRelative: true, toOffset: -time.Hour, fromRelative: true}, tr: tr,
			from: "subtractSeconds(now(), 18000)", to: "addSeconds(now(), 3600)",
			fromMs: "subtractMilliseconds(now64(3), 18000000)", toMs: "addMilliseconds(now64(3), 3600000)"},
		{name: "the start is after now", relative: RelativeRange{toRelative: true, toOffset: -2 * time.Hour, fromRelative: true},
			tr:   macropro.TimeRange{From: relativeTo.Add(-time.Hour), To: relativeTo},
			from: "addSeconds(now(), 3600)", to: "addSeconds(now(), 7200)",
			fromMs: "addMilliseconds(now64(3), 3600000)", toMs: "addMilliseconds(now64(3), 7200000)"},
		{name: "an empty range", relative: RelativeRange{toRelative: true, fromRelative: true},
			tr:   macropro.TimeRange{From: relativeTo, To: relativeTo},
			from: "now()", to: "now()", fromMs: "now64(3)", toMs: "now64(3)"},
		// Grafana may read the clock once for each end, so the ends can be a
		// millisecond more or less than six hours apart, and in different
		// seconds. The range reads the same.
		{name: "the end resolved a millisecond after the start", relative: RelativeRange{toRelative: true, fromRelative: true},
			tr:   macropro.TimeRange{From: time.UnixMilli(1765530000999).UTC(), To: time.UnixMilli(1765551601000).UTC()},
			from: "subtractSeconds(now(), 21600)", to: "now()",
			fromMs: "subtractMilliseconds(now64(3), 21600000)", toMs: "now64(3)"},
		{name: "the end resolved a millisecond before the start", relative: RelativeRange{toRelative: true, fromRelative: true},
			tr:   macropro.TimeRange{From: time.UnixMilli(1765530001000).UTC(), To: time.UnixMilli(1765551600999).UTC()},
			from: "subtractSeconds(now(), 21600)", to: "now()",
			fromMs: "subtractMilliseconds(now64(3), 21600000)", toMs: "now64(3)"},
		{name: "the end before now, resolved a millisecond after the start", relative: RelativeRange{toRelative: true, toOffset: 5 * time.Minute, fromRelative: true},
			tr:   macropro.TimeRange{From: time.UnixMilli(1765530000999).UTC(), To: time.UnixMilli(1765551601000).UTC()},
			from: "subtractSeconds(now(), 21900)", to: "subtractSeconds(now(), 300)",
			fromMs: "subtractMilliseconds(now64(3), 21900000)", toMs: "subtractMilliseconds(now64(3), 300000)"},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			assert.Equal(t, tt.from, tt.relative.from(tt.tr))
			assert.Equal(t, tt.to, tt.relative.to(tt.tr))
			assert.Equal(t, tt.fromMs, tt.relative.fromMs(tt.tr))
			assert.Equal(t, tt.toMs, tt.relative.toMs(tt.tr))
		})
	}
}

func TestRelativeRangeDates(t *testing.T) {
	// Twenty minutes to midnight in UTC, and a range of the last six hours.
	to := time.Date(2025, 12, 12, 23, 40, 0, 0, time.UTC)
	from := to.Add(-6 * time.Hour)
	both := RelativeRange{toRelative: true, fromRelative: true}
	tests := []struct {
		name     string
		relative RelativeRange
		zone     *time.Location
		fromDate string
		toDate   string
	}{
		{name: "neither end follows the clock", zone: time.UTC,
			fromDate: "toDate('2025-12-12')", toDate: "toDate('2025-12-12')"},
		{name: "both ends follow the clock", relative: both, zone: time.UTC,
			fromDate: "toDate(subtractSeconds(now(), 21600), 'UTC')", toDate: "toDate(now(), 'UTC')"},
		{name: "only the end follows the clock", relative: RelativeRange{toRelative: true}, zone: time.UTC,
			fromDate: "toDate('2025-12-12')", toDate: "toDate(now(), 'UTC')"},
		{name: "the end is before now", relative: RelativeRange{toRelative: true, toOffset: 5 * time.Minute, fromRelative: true}, zone: time.UTC,
			fromDate: "toDate(subtractSeconds(now(), 21900), 'UTC')", toDate: "toDate(subtractSeconds(now(), 300), 'UTC')"},
		// The literal dates are the ones in the time zone of the range, and
		// so are the ones that follow the clock: two hours east the range
		// ends on the 13th.
		{name: "a literal date east of UTC", zone: time.FixedZone("east", 2*60*60),
			fromDate: "toDate('2025-12-12')", toDate: "toDate('2025-12-13')"},
		{name: "east of UTC", relative: both, zone: time.FixedZone("east", 2*60*60),
			fromDate: "toDate(subtractSeconds(now(), 14400), 'UTC')", toDate: "toDate(addSeconds(now(), 7200), 'UTC')"},
		{name: "west of UTC", relative: both, zone: time.FixedZone("west", -8*60*60),
			fromDate: "toDate(subtractSeconds(now(), 50400), 'UTC')", toDate: "toDate(subtractSeconds(now(), 28800), 'UTC')"},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			tr := macropro.TimeRange{From: from.In(tt.zone), To: to.In(tt.zone)}
			assert.Equal(t, tt.fromDate, tt.relative.fromDate(tr))
			assert.Equal(t, tt.toDate, tt.relative.toDate(tr))
		})
	}
}

func TestInterpolateRelative(t *testing.T) {
	q := &sqlutil.Query{TimeRange: backend.TimeRange{From: relativeFrom, To: relativeTo}, Interval: time.Minute}
	relative := NewRelativeRange("now-6h", "now", q.TimeRange, relativeNow)
	require.Equal(t, RelativeRange{toRelative: true, fromRelative: true}, relative)

	tests := []struct {
		sql  string
		want string
	}{
		{"$__timeFilter(ts)", "ts >= subtractSeconds(now(), 21600) AND ts <= now()"},
		{"$__timeFilter_ms(ts)", "ts >= subtractMilliseconds(now64(3), 21600000) AND ts <= now64(3)"},
		{"$__fromTime", "subtractSeconds(now(), 21600)"},
		{"$__toTime", "now()"},
		{"$__fromTime_ms", "subtractMilliseconds(now64(3), 21600000)"},
		{"$__toTime_ms", "now64(3)"},
		{"$__timeFrom()", "subtractSeconds(now(), 21600)"},
		{"$__timeFrom(ts)", "ts >= subtractSeconds(now(), 21600)"},
		{"$__timeTo()", "now()"},
		{"$__timeTo(ts)", "ts <= now()"},
		// The dates follow the same clock as the times next to them.
		{"$__dateTimeFilter(d, ts)", "(d >= toDate(subtractSeconds(now(), 21600), 'UTC') AND d <= toDate(now(), 'UTC')) AND (ts >= subtractSeconds(now(), 21600) AND ts <= now())"},
		{"$__dt(d, ts)", "(d >= toDate(subtractSeconds(now(), 21600), 'UTC') AND d <= toDate(now(), 'UTC')) AND (ts >= subtractSeconds(now(), 21600) AND ts <= now())"},
		{"$__dateFilter(d)", "d >= toDate(subtractSeconds(now(), 21600), 'UTC') AND d <= toDate(now(), 'UTC')"},
		// The bucket is the same as for a range that does not follow the clock.
		{"$__timeInterval(ts)", "toStartOfInterval(toDateTime(ts), INTERVAL 60 second)"},
		// Each bound is a single function call, so it stands where the literal does.
		{"$__toTime - $__fromTime", "now() - subtractSeconds(now(), 21600)"},
		{"$__timeInterval($__fromTime)", "toStartOfInterval(toDateTime(subtractSeconds(now(), 21600)), INTERVAL 60 second)"},
		// What the query builder generates for a logs query.
		{"( ts >= $__fromTime_ms AND ts < $__toTime_ms + INTERVAL 1 MILLISECOND )",
			"( ts >= subtractMilliseconds(now64(3), 21600000) AND ts < now64(3) + INTERVAL 1 MILLISECOND )"},
	}
	for _, tt := range tests {
		t.Run(tt.sql, func(t *testing.T) {
			q.RawSQL = "SELECT " + tt.sql
			got, err := InterpolateRelative(q.RawSQL, q, relative)
			require.NoError(t, err)
			assert.Equal(t, "SELECT "+tt.want, got)
		})
	}
}

func TestInterpolateRelativeExpandsStatementMacros(t *testing.T) {
	// $__lttb expands to a statement that filters with $__timeFilter.
	q := &sqlutil.Query{RawSQL: "SELECT $__lttb(10, ts, v) FROM t", TimeRange: backend.TimeRange{From: relativeFrom, To: relativeTo}}
	got, err := InterpolateRelative(q.RawSQL, q, RelativeRange{toRelative: true, fromRelative: true})
	require.NoError(t, err)
	assert.Contains(t, got, "WHERE ts >= subtractSeconds(now(), 21600) AND ts <= now()")
}

func TestInterpolateRendersLiteralsWithoutARelativeRange(t *testing.T) {
	q := &sqlutil.Query{RawSQL: "SELECT $__timeFilter(ts)", TimeRange: backend.TimeRange{From: relativeFrom, To: relativeTo}}
	want := "SELECT ts >= toDateTime(1765530000) AND ts <= toDateTime(1765551600)"

	got, err := Interpolate(q.RawSQL, q)
	require.NoError(t, err)
	assert.Equal(t, want, got)

	got, err = InterpolateRelative(q.RawSQL, q, RelativeRange{})
	require.NoError(t, err)
	assert.Equal(t, want, got)
}
