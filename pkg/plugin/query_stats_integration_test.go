//go:build integration

package plugin

import (
	"bytes"
	"context"
	"database/sql/driver"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"net/http/httputil"
	"net/url"
	"strconv"
	"testing"
	"time"

	"github.com/grafana/grafana-plugin-sdk-go/backend"
	"github.com/grafana/grafana-plugin-sdk-go/backend/instancemgmt"
	sdkconfig "github.com/grafana/grafana-plugin-sdk-go/config"
	"github.com/grafana/grafana-plugin-sdk-go/data"
	"github.com/grafana/grafana-plugin-sdk-go/data/sqlutil"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

func TestQueryDataClickHouseStats(t *testing.T) {
	for _, protocol := range []string{"native", "http"} {
		t.Run(protocol, func(t *testing.T) {
			ctx := queryStatsTestContext(t)
			port := getEnv("CLICKHOUSE_PORT", "9000")
			if protocol == "http" {
				port = getEnv("CLICKHOUSE_HTTP_PORT", "8123")
			}
			host := getEnv("CLICKHOUSE_HOST", "localhost")
			config, err := json.Marshal(map[string]any{
				"server": host, "port": port, "username": getEnv("CLICKHOUSE_USERNAME", "default"),
				"protocol": protocol, "dialTimeout": "5", "queryTimeout": "10",
			})
			require.NoError(t, err)
			settings := backend.DataSourceInstanceSettings{
				Name:                    "clickhouse-stats-" + protocol,
				JSONData:                config,
				DecryptedSecureJSONData: map[string]string{"password": getEnv("CLICKHOUSE_PASSWORD", "")},
			}

			instance, err := NewDatasource(ctx, settings)
			require.NoError(t, err)
			t.Cleanup(instance.(instancemgmt.InstanceDisposer).Dispose)
			ds := instance.(backend.QueryDataHandler)
			query := func(refID, sql string, format int) backend.DataQuery {
				t.Helper()
				body, err := json.Marshal(map[string]any{"rawSql": sql, "format": format})
				require.NoError(t, err)
				return backend.DataQuery{RefID: refID, JSON: body}
			}
			run := func(ctx context.Context, queries ...backend.DataQuery) backend.Responses {
				t.Helper()
				response, err := ds.QueryData(ctx, &backend.QueryDataRequest{
					PluginContext: backend.PluginContext{DataSourceInstanceSettings: &settings},
					Queries:       queries,
				})
				require.NoError(t, err)
				return response.Responses
			}
			// These queries run concurrently within the same QueryData request.
			// Read number in the aggregate so ClickHouse has to scan the source.
			const aggregate = "SELECT sum(number), any(queryID()) FROM numbers(100000)"
			const smaller = "SELECT sum(number), any(queryID()) FROM numbers(125)"
			responses := run(ctx, query("A", aggregate, 1), query("B", smaller, 1),
				query("Zero", "SELECT number FROM numbers(0)", 1),
				query("Error", "SELECT no_such_column FROM numbers(1)", 1),
				query("Capped", "SELECT number FROM numbers(100)", 1),
				query("Multi", "SELECT toNullable(toDateTime(number)) AS time, toString(number % 2) AS series, number AS value FROM numbers(4)", 4))

			ids := make(map[string]string)
			for _, tc := range []struct {
				refID, sql string
				rows       uint64
			}{{"A", aggregate, 100000}, {"B", smaller, 125}} {
				response := responses[tc.refID]
				require.NoError(t, response.Error)
				require.Len(t, response.Frames, 1)
				frame := response.Frames[0]
				require.Equal(t, 1, frame.Rows())
				require.NotNil(t, frame.Meta)
				assert.Equal(t, tc.sql, frame.Meta.ExecutedQueryString)
				assert.Equal(t, data.VisType(data.VisTypeTable), frame.Meta.PreferredVisualization)
				assertClickHouseReadStats(t, frame.Meta, protocol, tc.rows)
				ids[tc.refID] = assertClickHouseQueryID(t, frame.Meta, frame.Fields[1].At(0))
			}
			assert.NotEqual(t, ids["A"], ids["B"])

			zero := responses["Zero"]
			require.NoError(t, zero.Error)
			require.Len(t, zero.Frames, 1)
			require.Zero(t, zero.Frames[0].Rows())
			assertClickHouseQueryID(t, zero.Frames[0].Meta, nil)
			assertClickHouseReadStats(t, zero.Frames[0].Meta, protocol, 0)

			capped := responses["Capped"]
			require.NoError(t, capped.Error)
			require.Len(t, capped.Frames, 1)
			assert.Equal(t, 10, capped.Frames[0].Rows())
			assert.NotEmpty(t, capped.Frames[0].Meta.Notices)
			assert.Empty(t, capped.Frames[0].Meta.Stats)
			if protocol == "http" {
				assertClickHouseQueryID(t, capped.Frames[0].Meta, nil)
			} else {
				assert.Nil(t, capped.Frames[0].Meta.Custom)
			}

			multi := responses["Multi"]
			require.NoError(t, multi.Error)
			require.Len(t, multi.Frames, 2)
			for _, frame := range multi.Frames {
				assert.Equal(t, data.FrameTypeTimeSeriesMulti, frame.Meta.Type)
				assert.Equal(t, 2, frame.Rows())
			}
			assertClickHouseQueryID(t, multi.Frames[0].Meta, nil)
			assertClickHouseReadStats(t, multi.Frames[0].Meta, protocol, 4)
			assert.Empty(t, multi.Frames[1].Meta.Stats)
			assert.Nil(t, multi.Frames[1].Meta.Custom)

			if protocol == "native" {
				for _, tc := range []struct {
					groups, rows int
					wantTotals   bool
					wantStats    bool
				}{
					{groups: 8, rows: 9, wantTotals: true, wantStats: true},
					{groups: 9, rows: 10, wantTotals: true},
					{groups: 10, rows: 10},
				} {
					t.Run(fmt.Sprintf("totals-after-%d-groups", tc.groups), func(t *testing.T) {
						sql := fmt.Sprintf("SELECT number AS bucket, sum(number) AS total FROM numbers(%d) GROUP BY bucket WITH TOTALS ORDER BY bucket", tc.groups)
						response := run(ctx, query("Totals", sql, 1))["Totals"]
						require.NoError(t, response.Error)
						require.Len(t, response.Frames, 1)
						frame := response.Frames[0]
						require.Equal(t, tc.rows, frame.Rows())
						lastTotal := tc.groups - 1
						if tc.wantTotals {
							lastTotal = tc.groups * (tc.groups - 1) / 2
						}
						assert.Equal(t, uint64(lastTotal), frame.Fields[1].At(tc.rows-1))
						if tc.wantStats {
							assert.Empty(t, frame.Meta.Notices)
							assertClickHouseQueryID(t, frame.Meta, nil)
							assertClickHouseReadStats(t, frame.Meta, protocol, uint64(tc.groups))
						} else {
							assert.NotEmpty(t, frame.Meta.Notices)
							assert.Nil(t, frame.Meta.Custom)
							assert.Empty(t, frame.Meta.Stats)
						}
					})
				}
				t.Run("cancel-at-final-EOF", func(t *testing.T) {
					assertNativeCancellationAtEOF(t, instance.(*datasource))
				})
			}

			assertClickHouseStatsFailure(t, responses["Error"])
			cancelCtx, cancel := context.WithTimeout(ctx, 250*time.Millisecond)
			defer cancel()
			canceled := run(cancelCtx, query("Canceled",
				"SELECT sum(number + sleepEachRow(0.1)) FROM numbers(20)", 1))
			require.ErrorIs(t, canceled["Canceled"].Error, context.DeadlineExceeded)
			assertClickHouseStatsFailure(t, canceled["Canceled"])
		})
	}
}

func queryStatsTestContext(t *testing.T) context.Context {
	t.Helper()
	return sdkconfig.WithGrafanaConfig(t.Context(), sdkconfig.NewGrafanaCfg(map[string]string{
		"GF_SQL_ROW_LIMIT":                         "10",
		"GF_SQL_MAX_OPEN_CONNS_DEFAULT":            "10",
		"GF_SQL_MAX_IDLE_CONNS_DEFAULT":            "10",
		"GF_SQL_MAX_CONN_LIFETIME_SECONDS_DEFAULT": "60",
	}))
}

func assertNativeCancellationAtEOF(t *testing.T, ds *datasource) {
	t.Helper()
	db, err := ds.GetDBFromQuery(t.Context(), &sqlutil.Query{})
	require.NoError(t, err)
	conn, err := db.Conn(t.Context())
	require.NoError(t, err)
	defer func() { assert.NoError(t, conn.Close()) }()

	ctx, cancel := context.WithCancel(t.Context())
	defer cancel()
	stats := &queryStats{}
	ctx = context.WithValue(ctx, queryStatsKey{}, stats)
	err = conn.Raw(func(driverConn any) error {
		result, err := driverConn.(statsConn).QueryContext(ctx, "SELECT sum(number) FROM numbers(4)", nil)
		require.NoError(t, err)
		defer func() { assert.NoError(t, result.Close()) }()
		rows := result.(*statsRows)
		rows.clickHouseSQLRows = cancelOnEOF{clickHouseSQLRows: rows.clickHouseSQLRows, cancel: cancel}
		dest := make([]driver.Value, 1)
		require.NoError(t, rows.Next(dest))
		require.ErrorIs(t, rows.Next(dest), io.EOF)
		require.ErrorIs(t, ctx.Err(), context.Canceled)
		return nil
	})
	require.NoError(t, err)
	require.True(t, stats.attempt.sawProgress)
	require.Equal(t, uint64(4), stats.attempt.readRows)
	frame := data.NewFrame("canceled-at-EOF")
	stats.attempt.addMetadata(data.Frames{frame})
	assert.Nil(t, frame.Meta)
}

type cancelOnEOF struct {
	clickHouseSQLRows
	cancel context.CancelFunc
}

func (r cancelOnEOF) Next(dest []driver.Value) error {
	err := r.clickHouseSQLRows.Next(dest)
	if err == io.EOF && !r.HasNextResultSet() {
		r.cancel()
	}
	return err
}

func TestQueryDataHTTPTruncatedNative(t *testing.T) {
	const query = "SELECT number, queryID() AS id FROM numbers(2) SETTINGS max_block_size=1, max_threads=1"
	upstream := &url.URL{Scheme: "http", Host: net.JoinHostPort(getEnv("CLICKHOUSE_HOST", "localhost"), getEnv("CLICKHOUSE_HTTP_PORT", "8123"))}
	proxy := &httputil.ReverseProxy{
		Rewrite: func(req *httputil.ProxyRequest) {
			req.SetURL(upstream)
			// Let the transport negotiate compression so ModifyResponse reads decoded bytes.
			req.Out.Header.Del("Accept-Encoding")
		},
	}
	proxy.ModifyResponse = func(resp *http.Response) error {
		if resp.Request.Header.Get("X-Test-Truncate-Native") == "" || resp.StatusCode != http.StatusOK {
			return nil
		}
		body, err := io.ReadAll(resp.Body)
		closeErr := resp.Body.Close()
		if err != nil {
			return err
		}
		if closeErr != nil {
			return closeErr
		}
		// The query yields two equal-sized, one-row Native blocks. Keep the
		// first block and the first byte of the second, with a valid HTTP length.
		if len(body) < 4 || len(body)%2 != 0 || body[0] != body[len(body)/2] {
			return fmt.Errorf("expected two equal-sized Native blocks, got %d bytes", len(body))
		}
		body = body[:len(body)/2+1]
		resp.ContentLength = int64(len(body))
		resp.Header.Set("Content-Length", strconv.Itoa(len(body)))
		resp.Body = io.NopCloser(bytes.NewReader(body))
		return nil
	}
	proxyServer := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
		body, err := io.ReadAll(req.Body)
		if err != nil {
			http.Error(w, err.Error(), http.StatusBadRequest)
			return
		}
		req.Body = io.NopCloser(bytes.NewReader(body))
		if string(body) == query+" /* truncated */" {
			req.Header.Set("X-Test-Truncate-Native", "1")
		}
		proxy.ServeHTTP(w, req)
	}))
	defer proxyServer.Close()
	host, port, err := net.SplitHostPort(proxyServer.Listener.Addr().String())
	require.NoError(t, err)
	config, err := json.Marshal(map[string]any{
		"server": host, "port": port, "username": getEnv("CLICKHOUSE_USERNAME", "default"),
		"protocol": "http", "dialTimeout": "5", "queryTimeout": "10",
	})
	require.NoError(t, err)
	settings := backend.DataSourceInstanceSettings{
		Name:                    "clickhouse-truncated-native",
		JSONData:                config,
		DecryptedSecureJSONData: map[string]string{"password": getEnv("CLICKHOUSE_PASSWORD", "")},
	}
	ctx := queryStatsTestContext(t)
	instance, err := NewDatasource(ctx, settings)
	require.NoError(t, err)
	t.Cleanup(instance.(instancemgmt.InstanceDisposer).Dispose)
	for _, tc := range []struct {
		name string
		rows int
	}{{"complete", 2}, {"truncated", 1}} {
		t.Run(tc.name, func(t *testing.T) {
			body, err := json.Marshal(map[string]any{"rawSql": query + " /* " + tc.name + " */", "format": 1})
			require.NoError(t, err)
			response, err := instance.(backend.QueryDataHandler).QueryData(ctx, &backend.QueryDataRequest{
				PluginContext: backend.PluginContext{DataSourceInstanceSettings: &settings},
				Queries:       []backend.DataQuery{{RefID: "A", JSON: body}},
			})
			require.NoError(t, err)
			result := response.Responses["A"]
			require.NoError(t, result.Error, "the pinned HTTP driver treats the partial block as EOF")
			require.Len(t, result.Frames, 1)
			frame := result.Frames[0]
			require.Equal(t, tc.rows, frame.Rows())
			assert.Equal(t, uint64(0), frame.Fields[0].At(0))
			assertClickHouseQueryID(t, frame.Meta, frame.Fields[1].At(0))
			assert.Empty(t, frame.Meta.Stats)
		})
	}
}

func assertClickHouseQueryID(t *testing.T, meta *data.FrameMeta, want any) string {
	t.Helper()
	require.NotNil(t, meta)
	require.IsType(t, map[string]any{}, meta.Custom, "successful query should expose the ClickHouse query ID")
	id, ok := meta.Custom.(map[string]any)["queryId"].(string)
	require.True(t, ok)
	require.NotEmpty(t, id)
	if want != nil {
		assert.Equal(t, want, id)
	}
	return id
}

func assertClickHouseReadStats(t *testing.T, meta *data.FrameMeta, protocol string, rows uint64) {
	t.Helper()
	if protocol == "http" {
		assert.Empty(t, meta.Stats)
		return
	}
	require.Len(t, meta.Stats, 2)
	stats := make(map[string]float64)
	for _, stat := range meta.Stats {
		if stat.DisplayName == "ClickHouse read bytes" {
			assert.Equal(t, "bytes", stat.Unit)
		}
		stats[stat.DisplayName] = stat.Value
	}
	assert.Equal(t, map[string]float64{
		"ClickHouse read rows":  float64(rows),
		"ClickHouse read bytes": float64(rows * 8),
	}, stats)
}

func assertClickHouseStatsFailure(t *testing.T, response backend.DataResponse) {
	t.Helper()
	require.Error(t, response.Error)
	for _, frame := range response.Frames {
		if frame.Meta != nil {
			assert.Empty(t, frame.Meta.Stats)
			assert.Nil(t, frame.Meta.Custom)
		}
	}
}
