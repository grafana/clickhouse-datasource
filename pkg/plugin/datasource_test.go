package plugin

import (
	"encoding/json"
	"testing"
	"time"

	"github.com/grafana/grafana-plugin-sdk-go/backend"
	"github.com/grafana/grafana-plugin-sdk-go/data/sqlutil"
)

func TestNewSQLDatasourceConnectionCache(t *testing.T) {
	tests := []struct {
		name      string
		jsonData  string
		wantCache bool
	}{
		{name: "no header forwarding", jsonData: `{"host":"h","port":9000}`},
		{name: "forwarded Grafana headers", jsonData: `{"host":"h","port":8123,"protocol":"http","forwardGrafanaHeaders":true}`, wantCache: true},
		{name: "OAuth pass-through", jsonData: `{"host":"h","port":9440,"oauthPassThru":true}`, wantCache: true},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			ds := newSQLDatasource(t.Context(), backend.DataSourceInstanceSettings{
				JSONData:                []byte(tc.jsonData),
				DecryptedSecureJSONData: map[string]string{},
			})

			if ds.EnableMultipleConnections != tc.wantCache {
				t.Errorf("EnableMultipleConnections = %v, want %v", ds.EnableMultipleConnections, tc.wantCache)
			}
			if got := ds.ConnectionCacheFactory != nil; got != tc.wantCache {
				t.Fatalf("ConnectionCacheFactory set = %v, want %v", got, tc.wantCache)
			}
			if tc.wantCache {
				ds.ConnectionCacheFactory().Dispose()
			}
		})
	}
}

func TestNewSQLDatasourceRelativeTimeRanges(t *testing.T) {
	to := time.Now()
	query := func() *sqlutil.Query {
		return &sqlutil.Query{RawSQL: "SELECT $__toTime", TimeRange: backend.TimeRange{From: to.Add(-time.Hour), To: to}}
	}
	rawJSON := json.RawMessage(`{"meta":{"rangeRaw":{"from":"now-1h","to":"now"}}}`)

	tests := []struct {
		name     string
		jsonData string
		relative bool
	}{
		{name: "on by default", jsonData: `{"host":"h","port":9000}`, relative: true},
		{name: "on", jsonData: `{"host":"h","port":9000,"useServerTimeForRelativeRanges":true}`, relative: true},
		{name: "off", jsonData: `{"host":"h","port":9000,"useServerTimeForRelativeRanges":false}`},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			ds := newSQLDatasource(t.Context(), backend.DataSourceInstanceSettings{
				JSONData:                []byte(tc.jsonData),
				DecryptedSecureJSONData: map[string]string{},
			})
			got, err := ds.Interpolator(t.Context(), query(), rawJSON)
			if err != nil {
				t.Fatalf("Interpolator() error = %v", err)
			}
			if relative := got == "SELECT now()"; relative != tc.relative {
				t.Errorf("Interpolator() = %q, relative to now() = %v, want %v", got, relative, tc.relative)
			}
		})
	}
}
