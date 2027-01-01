package macros

import (
	"flag"
	"testing"

	"github.com/grafana/macropro"
	"github.com/grafana/macropro/conformance"
)

var update = flag.Bool("update", false, "rewrite golden files")

func TestMacroConformance(t *testing.T) {
	conformance.Run(t, conformance.Suite[RelativeRange]{
		Macros:  ClickHouseMacros,
		Options: []macropro.Option{macropro.WithComments(clickHouseComments)},
		Cases: []conformance.Case{
			{Query: "$__interval"},
			{Query: "$__interval_ms"},
			{Query: "$__interval_s"},
			{Query: "$__table"},
			{Query: "$__column"},
			{Query: "$__fromTime"},
			{Query: "$__toTime"},
			{Query: "$__fromTime_ms"},
			{Query: "$__toTime_ms"},
			{Query: "$__timeFrom"},
			{Query: "$__timeFrom()"},
			{Query: "$__timeFrom(created_at)"},
			{Query: `$__timeFrom(if(name = 'O\'Brien', closed_at, created_at))`},
			{Query: "$__timeTo"},
			{Query: "$__timeTo()"},
			{Query: "$__timeTo(created_at)"},
			{Query: "$__timeFilter()"},
			{Query: "$__timeFilter(created_at)"},
			{Query: "$__timeFilter(COALESCE(a, b))"},
			{Query: "$__timeFilter(coalesce(closed_at, $__toTime))"},
			{Query: `$__timeFilter(if(name = 'O\'Brien', closed_at, created_at))`},
			{Query: `$__timeFilter(parseDateTimeBestEffort(JSONExtractString(raw, 'it\'s')))`},
			{Query: "$__timeFilter_ms(created_at)"},
			{Query: "$__timeFilter_ms(COALESCE(a, b))"},
			{Query: "$__dateFilter(created_date)"},
			{Query: "$__dateFilter(COALESCE(a, b))"},
			{Query: "$__dateTimeFilter(created_date, created_at)"},
			{Query: "$__dateTimeFilter(toDate(COALESCE(a, b)), COALESCE(a, b))"},
			{Query: `$__dateTimeFilter(if(name = 'O\'Brien', d1, d2), if(name = 'O\'Brien', t1, t2))`},
			{Query: "$__dt(created_date, created_at)"},
			{Query: "$__timeInterval(created_at)"},
			{Query: "$__timeInterval(COALESCE(a, b))"},
			{Query: "$__timeInterval_ms(created_at)"},
			{Query: "$__timeGroup(created_at, 5m)"},
			{Query: "$__timeGroup(created_at, '5m')"},
			{Query: "$__timeGroup(created_at, 1d)"},
			{Query: "$__timeGroup(COALESCE(a, b), 1h)"},
			{Query: "$__fromGrafanaInterval(5m)"},
			{Query: "$__fromGrafanaInterval('5m')"},
		},
	}, "testdata/macros.md", *update)
}
