package featureflags

import (
	"github.com/prometheus/client_golang/prometheus"
	"github.com/prometheus/client_golang/prometheus/promauto"
)

// A query counts hit when it finds an entry, or unconfigured when no endpoint is usable. Each refresh counts miss or error.
const (
	outcomeHit          = "hit"
	outcomeMiss         = "miss"
	outcomeError        = "error"
	outcomeUnconfigured = "unconfigured"
)

var (
	evaluationsTotal = promauto.NewCounterVec(prometheus.CounterOpts{
		Namespace: "grafana",
		Name:      "clickhouse_plugin_feature_flag_evaluations_total",
		Help:      "Feature flag evaluations by flag and outcome (hit, miss, error, unconfigured)",
	}, []string{"flag", "outcome"})

	requestDurationSeconds = promauto.NewHistogramVec(prometheus.HistogramOpts{
		Namespace: "grafana",
		Name:      "clickhouse_plugin_feature_flag_request_duration_seconds",
		Help:      "Duration of OFREP feature flag requests in seconds",
		Buckets:   []float64{.0005, .001, .0025, .005, .01, .025, .05, .1, .25, .5, 1, 2.5, 5},
	}, []string{"flag"})
)
