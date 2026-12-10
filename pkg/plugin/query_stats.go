package plugin

import (
	"context"
	"crypto/rand"
	"database/sql/driver"
	"io"
	"slices"
	"sync"

	"github.com/ClickHouse/clickhouse-go/v2"
	"github.com/grafana/grafana-plugin-sdk-go/backend"
	"github.com/grafana/grafana-plugin-sdk-go/data"
	"github.com/grafana/sqlds/v5"
)

type datasource struct {
	*sqlds.SQLDatasource
}

type requestStatsKey struct{}
type queryStatsKey struct{}
type httpQueryStatsKey struct{}

type queryStats struct {
	// Assigned by QueryContext and read after sqlds joins the query goroutines.
	attempt *queryAttemptStats
}

func (ds *datasource) QueryData(ctx context.Context, req *backend.QueryDataRequest) (*backend.QueryDataResponse, error) {
	// sqlds runs each query on its own context but only exposes the request
	// context at response mutation. Correlate by the response map's RefID
	// even when frame conversion changes the name or splits the result.
	stats := make(map[string]*queryStats, len(req.Queries))
	for _, query := range req.Queries {
		if _, exists := stats[query.RefID]; exists {
			// sqlds uses the same response map entry for duplicate RefIDs.
			stats[query.RefID] = nil
		} else {
			stats[query.RefID] = &queryStats{}
		}
	}
	ctx = context.WithValue(ctx, requestStatsKey{}, stats)

	response, err := ds.SQLDatasource.QueryData(ctx, req)
	if response == nil {
		return response, err
	}
	for refID, result := range response.Responses {
		if query := stats[refID]; result.Error == nil && query != nil && query.attempt != nil {
			query.attempt.addMetadata(result.Frames)
		}
	}
	return response, err
}

type queryAttemptStats struct {
	mu            sync.Mutex
	nativeQueryID string
	httpQueryID   string
	readRows      uint64
	readBytes     uint64
	sawProgress   bool
	nativeDrained bool
}

func (s *queryAttemptStats) onProgress(p *clickhouse.Progress) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.sawProgress = true
	s.readRows += p.Rows
	s.readBytes += p.Bytes
}

func (s *queryAttemptStats) setHTTPQueryID(id string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.httpQueryID = id
}

func (s *queryAttemptStats) addMetadata(frames data.Frames) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if len(frames) == 0 || frames[0] == nil {
		return
	}
	// The HTTP response header identifies the query even when the driver
	// cannot distinguish a truncated response from a complete one.
	queryID := s.httpQueryID
	if s.nativeDrained {
		queryID = s.nativeQueryID
	}
	reportCounters := s.nativeDrained && s.sawProgress
	if queryID == "" && !reportCounters {
		return
	}
	frame := frames[0]
	var meta data.FrameMeta
	if frame.Meta != nil {
		meta = *frame.Meta
	}
	if queryID != "" {
		switch existing := meta.Custom.(type) {
		case nil:
			meta.Custom = map[string]any{"queryId": queryID}
		case map[string]any:
			custom := make(map[string]any, len(existing)+1)
			for key, value := range existing {
				custom[key] = value
			}
			custom["queryId"] = queryID
			meta.Custom = custom
		}
	}
	if reportCounters {
		meta.Stats = append(slices.Clone(meta.Stats),
			data.QueryStat{FieldConfig: data.FieldConfig{DisplayName: "ClickHouse read rows"}, Value: float64(s.readRows)},
			data.QueryStat{FieldConfig: data.FieldConfig{DisplayName: "ClickHouse read bytes", Unit: "bytes"}, Value: float64(s.readBytes)},
		)
	}
	frame.Meta = &meta
}

// Instrument each database/sql attempt so a retry starts with fresh state.
type statsConnector struct {
	driver.Connector
	protocol clickhouse.Protocol
}

func (c statsConnector) Connect(ctx context.Context) (driver.Conn, error) {
	conn, err := c.Connector.Connect(ctx)
	if sqlConn, ok := conn.(clickHouseSQLConn); ok && err == nil {
		return statsConn{clickHouseSQLConn: sqlConn, protocol: c.protocol}, nil
	}
	return conn, err
}

// Preserve clickhouse-go's optional database/sql connection interfaces.
type clickHouseSQLConn interface {
	driver.Conn
	driver.ConnBeginTx
	driver.ConnPrepareContext
	driver.ExecerContext
	driver.NamedValueChecker
	driver.Pinger
	driver.QueryerContext
	driver.SessionResetter
}

type statsConn struct {
	clickHouseSQLConn
	protocol clickhouse.Protocol
}

func (c statsConn) QueryContext(ctx context.Context, sql string, args []driver.NamedValue) (driver.Rows, error) {
	stats, _ := ctx.Value(queryStatsKey{}).(*queryStats)
	if stats == nil {
		return c.clickHouseSQLConn.QueryContext(ctx, sql, args)
	}

	attempt := &queryAttemptStats{}
	stats.attempt = attempt
	if c.protocol == clickhouse.HTTP {
		ctx = context.WithValue(ctx, httpQueryStatsKey{}, attempt)
		return c.clickHouseSQLConn.QueryContext(ctx, sql, args)
	}

	attempt.nativeQueryID = rand.Text()
	ctx = clickhouse.Context(ctx, clickhouse.WithQueryID(attempt.nativeQueryID), clickhouse.WithProgress(attempt.onProgress))
	rows, err := c.clickHouseSQLConn.QueryContext(ctx, sql, args)
	if sqlRows, ok := rows.(clickHouseSQLRows); ok && err == nil {
		return &statsRows{clickHouseSQLRows: sqlRows, ctx: ctx, attempt: attempt}, nil
	}
	return rows, err
}

// Preserve column metadata, converters' scan types and totals result sets.
type clickHouseSQLRows interface {
	driver.RowsNextResultSet
	driver.RowsColumnTypeDatabaseTypeName
	driver.RowsColumnTypeNullable
	driver.RowsColumnTypePrecisionScale
	driver.RowsColumnTypeScanType
}

// Gate native counters on final EOF and a successful close. sqlds can close
// rows early at its frame row limit and only logs errors from its deferred close.
type statsRows struct {
	clickHouseSQLRows
	ctx       context.Context
	attempt   *queryAttemptStats
	exhausted bool
}

func (r *statsRows) Next(dest []driver.Value) error {
	err := r.clickHouseSQLRows.Next(dest)
	r.exhausted = err == io.EOF && !r.HasNextResultSet()
	return err
}

func (r *statsRows) Close() error {
	err := r.clickHouseSQLRows.Close()
	if r.exhausted && err == nil && r.ctx.Err() == nil {
		r.attempt.mu.Lock()
		r.attempt.nativeDrained = true
		r.attempt.mu.Unlock()
	}
	return err
}
