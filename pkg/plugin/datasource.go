package plugin

import (
	"context"
	"encoding/json"
	"time"

	"github.com/grafana/grafana-plugin-sdk-go/backend"
	"github.com/grafana/grafana-plugin-sdk-go/backend/instancemgmt"
	"github.com/grafana/grafana-plugin-sdk-go/data/sqlutil"
	"github.com/grafana/sqlds/v5"
)

const connectionIdleTTL = 5 * time.Minute

func NewDatasource(ctx context.Context, settings backend.DataSourceInstanceSettings) (instancemgmt.Instance, error) {
	sqlDatasource, queryCache := newSQLDatasourceAndQueryCache(ctx, settings)
	instance, err := sqlDatasource.NewDatasource(ctx, settings)
	if err != nil {
		return nil, err
	}
	connected, ok := instance.(*sqlds.SQLDatasource)
	if !ok {
		return instance, nil
	}
	return &Datasource{SQLDatasource: connected, queryData: connected.QueryData, queryCache: queryCache}, nil
}

// Datasource is the sqlds data source, which also sends a query again when
// the data source has adapted to the error the query cache failed it with,
// see queryCacheState.
type Datasource struct {
	*sqlds.SQLDatasource
	// queryData runs the queries: SQLDatasource.QueryData.
	queryData  func(context.Context, *backend.QueryDataRequest) (*backend.QueryDataResponse, error)
	queryCache *queryCacheState
}

// maxQueryCacheRetries is how often a query is sent again at most. Adapting
// takes two steps at most: sending a setting, and, if the server does not
// accept it, rendering timestamps. A third covers a change that another
// request made in between.
const maxQueryCacheRetries = 3

func (d *Datasource) QueryData(ctx context.Context, req *backend.QueryDataRequest) (*backend.QueryDataResponse, error) {
	generation := d.queryCache.current()
	resp, err := d.queryData(ctx, req)
	for retry := 0; retry < maxQueryCacheRetries && err == nil && resp != nil && req != nil; retry++ {
		var again []backend.DataQuery
		for _, query := range req.Queries {
			if response, ok := resp.Responses[query.RefID]; ok && d.queryCache.adapt(response.Error, generation) {
				again = append(again, query)
			}
		}
		if len(again) == 0 {
			break
		}
		generation = d.queryCache.current()
		request := *req
		request.Queries = again
		retried, retryErr := d.queryData(ctx, &request)
		if retryErr != nil || retried == nil {
			break
		}
		for refID, response := range retried.Responses {
			resp.Responses[refID] = response
		}
	}
	return resp, err
}

func newSQLDatasource(ctx context.Context, settings backend.DataSourceInstanceSettings) *sqlds.SQLDatasource {
	ds, _ := newSQLDatasourceAndQueryCache(ctx, settings)
	return ds
}

func newSQLDatasourceAndQueryCache(ctx context.Context, settings backend.DataSourceInstanceSettings) (*sqlds.SQLDatasource, *queryCacheState) {
	queryCache := &queryCacheState{}
	clickhousePlugin := Clickhouse{queryCache: queryCache}
	ds := sqlds.NewDatasource(&clickhousePlugin)
	// Replace sqlds's default sqlutil.Interpolate pipeline with the
	// macropro-backed interpolator; see interpolateMacros in driver.go.
	ds.Interpolator = interpolateMacros
	// Always cap frame building at Grafana's dataproxy.row_limit (default
	// 1,000,000 rows). Without the cap, sqlds buffers an unbounded result set
	// in full and one oversized query can exhaust the plugin's memory. The
	// enableRowLimit datasource option remains separate: it additionally
	// pushes the same limit down to the ClickHouse server (driver.go).
	ds.EnableRowLimit = true
	pluginSettings := clickhousePlugin.Settings(ctx, settings)
	if pluginSettings.ForwardHeaders {
		ds.EnableMultipleConnections = true
		// sqlds opens one pool per forwarded header set, and the rotating identity token keeps adding new sets.
		ds.ConnectionCacheFactory = func() sqlds.ConnectionCache {
			return sqlds.NewIdleEvictingCache(connectionIdleTTL)
		}
	}
	// Invalid settings are left to Connect, which reports them.
	chSettings, err := LoadSettings(ctx, settings)
	if err == nil && chSettings.UseServerTimeForRelativeRanges {
		queryCache.relative = true
		ds.Interpolator = func(ctx context.Context, query *sqlutil.Query, rawJSON json.RawMessage) (string, error) {
			// Timestamps after all, if the query cache of the server rejects now().
			if queryCache.rendersLiteral() {
				return interpolateMacros(ctx, query, rawJSON)
			}
			return interpolateMacrosRelativeToNow(ctx, query, rawJSON)
		}
	}
	// The connection check alone passes for a Single source data source whose table doesn't
	// exist, so the health check also looks the table up.
	if err == nil && chSettings.SingleSourceTable != nil {
		source := chSettings.SingleSourceTable
		ds.PostCheckHealth = func(ctx context.Context, _ *backend.CheckHealthRequest) *backend.CheckHealthResult {
			db, err := ds.GetDBFromQuery(ctx, &sqlutil.Query{})
			if err != nil {
				return nil
			}
			return checkSingleSourceTable(ctx, db, source)
		}
	}

	return ds, queryCache
}
