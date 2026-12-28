package macros

import (
	"fmt"
	"regexp"
	"strconv"
	"strings"
	"time"

	"github.com/grafana/grafana-plugin-sdk-go/backend"
	"github.com/grafana/macropro"
)

// Relative time ranges.
//
// A dashboard on a relative time range, such as "Last 6 hours", asks for a
// window that ends now. Grafana resolves it to two instants at every refresh,
// and the time macros render them as literals, so every refresh sends
// ClickHouse a query it has not seen before. What ClickHouse learns about a
// query for its next run is then never found again: automatic parallel
// replicas, for one, collect their statistics anew at every refresh.
//
// With a RelativeRange the macros render such a range the way it was asked
// for: now() for an end that is now, and subtractSeconds(now(), N) for a start
// N seconds before it. The query then reads the same at every refresh.
// ClickHouse evaluates now() once per query, so every use of it in a query is
// the same instant. The window is as long as the one Grafana asked for, and
// ends when ClickHouse runs the query rather than when Grafana sent it.

// relativeRangeTolerance is how far the end of a range may be from where its
// spelling puts it for the range to be rendered relative to now(). A later
// now() would move a range that was resolved a while ago, for a panel that
// loads late or a request that is sent again, so such a range keeps the
// instants it was resolved to. It also covers the difference between the
// clock that resolved the range, the browser's, and this one.
const relativeRangeTolerance = 10 * time.Second

// maxRelativeOffset bounds the offsets that are added up, so that they cannot
// overflow a time.Duration.
const maxRelativeOffset = 10 * 365 * 24 * time.Hour

// RelativeRange says which ends of a query's time range follow the clock.
// The zero value says neither does: the macros render both as literals.
type RelativeRange struct {
	// toRelative says the range ends toOffset before now, or after it if
	// toOffset is negative.
	toRelative bool
	toOffset   time.Duration
	// fromRelative says the start of the range follows its end. It is set
	// only together with toRelative.
	fromRelative bool
}

// dateMathUnits are the units of Grafana's date math. A fiscal year or
// quarter has an f before the unit.
const dateMathUnits = `y|Q|M|w|d|h|m|s`

// dateMath matches a time in Grafana's date math that is an offset from now,
// such as now, now-6h or now-1d+2h. One that is rounded, such as now/d, does
// not match: it stays the same instant for as long as its unit lasts.
var (
	dateMath     = regexp.MustCompile(`^now((?:[+-]\d*f?(?:` + dateMathUnits + `))*)$`)
	dateMathTerm = regexp.MustCompile(`([+-])(\d*)f?(` + dateMathUnits + `)`)
)

// fixedDateMathUnits are the units of date math that always last the same.
// A day does not: it has 23 or 25 hours when the clocks change.
var fixedDateMathUnits = map[string]time.Duration{
	"s": time.Second,
	"m": time.Minute,
	"h": time.Hour,
}

// NewRelativeRange returns how the time range tr of a query follows the
// clock. rawFrom and rawTo are the ends of the range as the time picker has
// them, in Grafana's date math, or empty for an end that is a fixed instant.
// now is the current time.
//
// The end of the range follows the clock if it is now or a fixed time from
// it, such as now-5m, and the start does if it is any unrounded offset from
// now and the end follows the clock too. The start is then rendered by its
// distance to the end, which tr gives, so it needs no fixed unit: now-1M is
// as far from now as tr says it is.
//
// That distance is taken to the second. Both ends are a whole number of
// seconds from now, but Grafana may read the clock once for each of them, a
// millisecond or so apart, and the query has to read the same whichever
// millisecond that was.
func NewRelativeRange(rawFrom, rawTo string, tr backend.TimeRange, now time.Time) RelativeRange {
	toOffset, ok := fixedOffsetBeforeNow(rawTo)
	if !ok {
		return RelativeRange{}
	}
	if drift := now.Sub(tr.To.Add(toOffset)); drift < -relativeRangeTolerance || drift > relativeRangeTolerance {
		return RelativeRange{}
	}
	return RelativeRange{
		toRelative:   true,
		toOffset:     toOffset,
		fromRelative: dateMath.MatchString(withoutSpaces(rawFrom)),
	}
}

// fixedOffsetBeforeNow returns how long before now the date math raw is, if
// that is the same at any time: now is 0, now-5m is five minutes and now+1h
// is minus one hour. ok is false for anything else.
func fixedOffsetBeforeNow(raw string) (offset time.Duration, ok bool) {
	match := dateMath.FindStringSubmatch(withoutSpaces(raw))
	if match == nil {
		return 0, false
	}
	for _, term := range dateMathTerm.FindAllStringSubmatch(match[1], -1) {
		unit, fixed := fixedDateMathUnits[term[3]]
		if !fixed {
			return 0, false
		}
		// Grafana reads a missing count as one.
		count := int64(1)
		if term[2] != "" {
			var err error
			if count, err = strconv.ParseInt(term[2], 10, 64); err != nil || count > int64(maxRelativeOffset/unit) {
				return 0, false
			}
		}
		if term[1] == "-" {
			offset += time.Duration(count) * unit
		} else {
			offset -= time.Duration(count) * unit
		}
		if offset > maxRelativeOffset || offset < -maxRelativeOffset {
			return 0, false
		}
	}
	return offset, true
}

// withoutSpaces drops the white space Grafana's date math ignores after now.
func withoutSpaces(raw string) string {
	if !strings.HasPrefix(raw, "now") {
		return raw
	}
	return strings.Map(func(r rune) rune {
		switch r {
		case ' ', '\t', '\n', '\v', '\f', '\r':
			return -1
		}
		return r
	}, raw)
}

// fromOffset returns how long before now the start of the range is.
func (r RelativeRange) fromOffset(tr macropro.TimeRange) time.Duration {
	return r.toOffset + tr.To.Sub(tr.From).Round(time.Second)
}

// from renders the start of the range as a DateTime.
func (r RelativeRange) from(tr macropro.TimeRange) string {
	if !r.fromRelative {
		return timeToDateTime(tr.From)
	}
	return secondsBeforeNow(int64(r.fromOffset(tr) / time.Second))
}

// to renders the end of the range as a DateTime.
func (r RelativeRange) to(tr macropro.TimeRange) string {
	if !r.toRelative {
		return timeToDateTime(tr.To)
	}
	return secondsBeforeNow(int64(r.toOffset / time.Second))
}

// fromMs renders the start of the range as a DateTime64(3).
func (r RelativeRange) fromMs(tr macropro.TimeRange) string {
	if !r.fromRelative {
		return timeToDateTime64(tr.From)
	}
	return millisecondsBeforeNow(r.fromOffset(tr).Milliseconds())
}

// fromDate renders the date the range starts on.
func (r RelativeRange) fromDate(tr macropro.TimeRange) string {
	if !r.fromRelative {
		return timeToDate(tr.From)
	}
	return dateBeforeNow(int64(r.fromOffset(tr)/time.Second), tr.From)
}

// toDate renders the date the range ends on.
func (r RelativeRange) toDate(tr macropro.TimeRange) string {
	if !r.toRelative {
		return timeToDate(tr.To)
	}
	return dateBeforeNow(int64(r.toOffset/time.Second), tr.To)
}

// toMs renders the end of the range as a DateTime64(3).
func (r RelativeRange) toMs(tr macropro.TimeRange) string {
	if !r.toRelative {
		return timeToDateTime64(tr.To)
	}
	return millisecondsBeforeNow(r.toOffset.Milliseconds())
}

// secondsBeforeNow renders the DateTime that is seconds before now(). Like
// toDateTime(...) it is a single function call, so it stands wherever the
// literal does, such as in $__toTime - $__fromTime.
func secondsBeforeNow(seconds int64) string {
	switch {
	case seconds > 0:
		return fmt.Sprintf("subtractSeconds(now(), %d)", seconds)
	case seconds < 0:
		return fmt.Sprintf("addSeconds(now(), %d)", -seconds)
	}
	return "now()"
}

// dateBeforeNow renders the Date of the instant that is seconds before now().
// It follows the same clock as the time bound next to it, so the two cannot
// disagree about the day when a query runs just after midnight.
//
// at is that instant as Grafana resolved it. The date is the one in the time
// zone of at, as the literal toDate('...') of at is: ClickHouse is asked for
// the date in UTC of the instant moved by that zone's offset, which does not
// depend on the time zone of the server.
func dateBeforeNow(seconds int64, at time.Time) string {
	_, east := at.Zone()
	return fmt.Sprintf("toDate(%s, 'UTC')", secondsBeforeNow(seconds-int64(east)))
}

// millisecondsBeforeNow renders the DateTime64(3) that is milliseconds before now64(3).
func millisecondsBeforeNow(milliseconds int64) string {
	switch {
	case milliseconds > 0:
		return fmt.Sprintf("subtractMilliseconds(now64(3), %d)", milliseconds)
	case milliseconds < 0:
		return fmt.Sprintf("addMilliseconds(now64(3), %d)", -milliseconds)
	}
	return "now64(3)"
}
