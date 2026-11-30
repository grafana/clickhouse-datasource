package plugin

import (
	"context"
	"errors"
	"fmt"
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
// tell two different failures apart: ClickHouse still reading when the time
// ran out (usually a time range or query that is too expensive), or results
// already sent and the plugin still reading or converting them. The Progress
// and ProfileInfo packets of the native protocol can: Progress reports the
// rows ClickHouse has read so far, and ProfileInfo arrives only once the
// server has finished the query.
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
	registry := newQueryProgressRegistry()
	resp, err := d.SQLDatasource.QueryData(withQueryProgressRegistry(ctx, registry), req)

	if resp != nil && req != nil && req.PluginContext.DataSourceInstanceSettings != nil {
		// LoadSettings already succeeded when the instance was created, so an
		// error here only costs the timeout and protocol fields of the log line.
		settings, _ := LoadSettings(ctx, *req.PluginContext.DataSourceInstanceSettings)
		protocol := settings.Protocol
		if protocol == "" {
			protocol = "native"
		}
		reportCancelledQueries(backend.Logger.FromContext(ctx), resp, registry, time.Duration(settings.QueryTimeout)*time.Second, protocol)
	}

	return resp, err
}

// reportCancelledQueries logs every response that ended in a cancellation or
// timeout, and gives a plugin-side timeout an error that says what happened
// and what to change. The original error stays in the chain, so callers that
// match on context.DeadlineExceeded keep working.
func reportCancelledQueries(logger log.Logger, resp *backend.QueryDataResponse, registry *queryProgressRegistry, queryTimeout time.Duration, protocol string) {
	for refID, r := range resp.Responses {
		if r.Error == nil {
			continue
		}
		timedOut := errors.Is(r.Error, context.DeadlineExceeded)
		if !timedOut && !errors.Is(r.Error, context.Canceled) {
			continue
		}

		cause := "request cancelled by caller"
		if timedOut {
			cause = "plugin query timeout"
		}
		fields := []any{
			"refID", refID,
			"cause", cause,
			"protocol", protocol,
			"queryTimeout", queryTimeout,
		}

		if p := registry.get(refID); p != nil {
			s := p.snapshot()
			fields = append(fields,
				"elapsed", time.Since(s.started),
				"clickhouseProgressPackets", s.progressPackets,
				"clickhouseRowsRead", s.rowsRead,
				"clickhouseBytesRead", s.bytesRead,
				"clickhouseTotalRowsToRead", s.totalRowsToRead,
				"clickhouseFinished", s.serverFinished,
				"clickhouseResultRows", s.resultRows,
				"clickhouseResultBlocks", s.resultBlocks,
			)
			if !s.lastProgress.IsZero() {
				fields = append(fields, "sinceLastProgress", time.Since(s.lastProgress))
			}
		}

		// The native protocol is the only one that reports progress, so on HTTP
		// the clickhouse* fields stay zero and say nothing about the server.
		logger.Warn("ClickHouse query cancelled before it completed", fields...)

		if timedOut {
			r.Error = backend.DownstreamError(fmt.Errorf(
				"the query did not finish within the data source's query timeout (%ds); narrow the time range or simplify the query, or raise the Query timeout setting: %w",
				int(queryTimeout.Seconds()), r.Error))
			r.ErrorSource = backend.ErrorSourceDownstream
			resp.Responses[refID] = r
		}
	}
}

// queryProgress records what ClickHouse reported about one query while it
// ran. clickhouse-go calls onProgress and onProfileInfo from its reader, which
// may run on another goroutine than the one that reads the snapshot.
type queryProgress struct {
	mu sync.Mutex
	s  queryProgressSnapshot
}

type queryProgressSnapshot struct {
	started         time.Time
	lastProgress    time.Time
	progressPackets int
	rowsRead        uint64
	bytesRead       uint64
	totalRowsToRead uint64
	// serverFinished is set by the ProfileInfo packet, which ClickHouse sends
	// only after it has finished executing the query.
	serverFinished bool
	resultRows     uint64
	resultBlocks   uint64
}

func newQueryProgress(started time.Time) *queryProgress {
	return &queryProgress{s: queryProgressSnapshot{started: started}}
}

// onProgress adds one Progress packet. ClickHouse sends increments since the
// previous packet, not running totals.
func (p *queryProgress) onProgress(pr *clickhouse.Progress) {
	if pr == nil {
		return
	}
	p.mu.Lock()
	defer p.mu.Unlock()
	p.s.progressPackets++
	p.s.lastProgress = time.Now()
	p.s.rowsRead += pr.Rows
	p.s.bytesRead += pr.Bytes
	p.s.totalRowsToRead += pr.TotalRows
}

func (p *queryProgress) onProfileInfo(info *clickhouse.ProfileInfo) {
	if info == nil {
		return
	}
	p.mu.Lock()
	defer p.mu.Unlock()
	p.s.serverFinished = true
	p.s.resultRows = info.Rows
	p.s.resultBlocks = info.Blocks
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

func newQueryProgressRegistry() *queryProgressRegistry {
	return &queryProgressRegistry{progress: map[string]*queryProgress{}}
}

func (r *queryProgressRegistry) set(refID string, p *queryProgress) {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.progress[refID] = p
}

func (r *queryProgressRegistry) get(refID string) *queryProgress {
	r.mu.Lock()
	defer r.mu.Unlock()
	return r.progress[refID]
}

type queryProgressRegistryKey struct{}

func withQueryProgressRegistry(ctx context.Context, r *queryProgressRegistry) context.Context {
	return context.WithValue(ctx, queryProgressRegistryKey{}, r)
}

func queryProgressRegistryFromContext(ctx context.Context) *queryProgressRegistry {
	r, _ := ctx.Value(queryProgressRegistryKey{}).(*queryProgressRegistry)
	return r
}

// trackQueryProgress registers a tracker for refID and asks clickhouse-go to
// report the query's Progress and ProfileInfo packets to it. It is a no-op
// when the request did not come through Datasource.QueryData.
func trackQueryProgress(ctx context.Context, refID string) context.Context {
	registry := queryProgressRegistryFromContext(ctx)
	if registry == nil {
		return ctx
	}
	p := newQueryProgress(time.Now())
	registry.set(refID, p)
	return clickhouse.Context(ctx,
		clickhouse.WithProgress(p.onProgress),
		clickhouse.WithProfileInfo(p.onProfileInfo),
	)
}
