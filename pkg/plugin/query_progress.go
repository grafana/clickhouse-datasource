package plugin

import (
	"context"
	"errors"
	"sync"
	"time"

	"github.com/ClickHouse/clickhouse-go/v2"
	"github.com/grafana/grafana-plugin-sdk-go/backend"
	"github.com/grafana/grafana-plugin-sdk-go/backend/instancemgmt"
	"github.com/grafana/grafana-plugin-sdk-go/backend/log"
	"github.com/grafana/sqlds/v5"
)

// Datasource wraps sqlds so that a query which is cancelled or times out is
// logged with what ClickHouse had reported about it by then.
//
// The error alone ("context canceled: Could not process SQL results") cannot
// tell ClickHouse still reading when time ran out (usually a time range or
// query that is too expensive) from results already sent and the plugin still
// processing them. The native protocol can: Progress packets report the rows
// read so far, and ProfileInfo arrives only once the server has finished.
type Datasource struct {
	*sqlds.SQLDatasource
}

// The SDK finds handlers by type assertion, so the wrapper must keep every
// interface sqlds implements.
var (
	_ backend.QueryDataHandler      = (*Datasource)(nil)
	_ backend.CheckHealthHandler    = (*Datasource)(nil)
	_ backend.CallResourceHandler   = (*Datasource)(nil)
	_ instancemgmt.InstanceDisposer = (*Datasource)(nil)
)

func (d *Datasource) QueryData(ctx context.Context, req *backend.QueryDataRequest) (*backend.QueryDataResponse, error) {
	registry := &queryProgressRegistry{progress: map[string]*queryProgress{}}
	resp, err := d.SQLDatasource.QueryData(context.WithValue(ctx, queryProgressRegistryKey{}, registry), req)
	if resp != nil {
		logCancelledQueries(backend.Logger.FromContext(ctx), resp, registry)
	}
	return resp, err
}

// logCancelledQueries logs every response that ended in a cancellation or
// timeout. On HTTP, which sends no progress packets, the clickhouse* fields
// stay zero.
func logCancelledQueries(logger log.Logger, resp *backend.QueryDataResponse, registry *queryProgressRegistry) {
	for refID, r := range resp.Responses {
		if !errors.Is(r.Error, context.DeadlineExceeded) && !errors.Is(r.Error, context.Canceled) {
			continue
		}
		fields := []any{"refID", refID, "error", r.Error}
		if p := registry.get(refID); p != nil {
			s := p.snapshot()
			fields = append(fields,
				"elapsed", time.Since(s.started),
				"clickhouseRowsRead", s.rowsRead,
				"clickhouseTotalRowsToRead", s.totalRowsToRead,
				"clickhouseFinished", s.finished,
			)
		}
		logger.Warn("ClickHouse query cancelled before it completed", fields...)
	}
}

// queryProgress records what ClickHouse reported about one query. clickhouse-go
// calls the callbacks from its reader, so access is locked.
type queryProgress struct {
	mu sync.Mutex
	s  queryProgressSnapshot
}

type queryProgressSnapshot struct {
	started         time.Time
	rowsRead        uint64
	totalRowsToRead uint64
	// finished is set by ProfileInfo, which ClickHouse sends only after it has
	// finished executing the query.
	finished bool
}

// onProgress adds one Progress packet. ClickHouse sends increments since the
// previous packet, not running totals.
func (p *queryProgress) onProgress(pr *clickhouse.Progress) {
	p.mu.Lock()
	defer p.mu.Unlock()
	p.s.rowsRead += pr.Rows
	p.s.totalRowsToRead += pr.TotalRows
}

func (p *queryProgress) onProfileInfo(*clickhouse.ProfileInfo) {
	p.mu.Lock()
	defer p.mu.Unlock()
	p.s.finished = true
}

func (p *queryProgress) snapshot() queryProgressSnapshot {
	p.mu.Lock()
	defer p.mu.Unlock()
	return p.s
}

// queryProgressRegistry holds the tracker of each query in one QueryData
// request, keyed by refID. sqlds runs the queries of a request concurrently.
type queryProgressRegistry struct {
	mu       sync.Mutex
	progress map[string]*queryProgress
}

func (r *queryProgressRegistry) get(refID string) *queryProgress {
	r.mu.Lock()
	defer r.mu.Unlock()
	return r.progress[refID]
}

type queryProgressRegistryKey struct{}

// trackQueryProgress registers a tracker for refID and asks clickhouse-go to
// report the query's Progress and ProfileInfo packets to it. It is a no-op
// when the request did not come through Datasource.QueryData.
func trackQueryProgress(ctx context.Context, refID string) context.Context {
	registry, _ := ctx.Value(queryProgressRegistryKey{}).(*queryProgressRegistry)
	if registry == nil {
		return ctx
	}
	p := &queryProgress{s: queryProgressSnapshot{started: time.Now()}}
	registry.mu.Lock()
	registry.progress[refID] = p
	registry.mu.Unlock()
	return clickhouse.Context(ctx,
		clickhouse.WithProgress(p.onProgress),
		clickhouse.WithProfileInfo(p.onProfileInfo),
	)
}
