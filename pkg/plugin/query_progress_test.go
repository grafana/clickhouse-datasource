package plugin

import (
	"context"
	"errors"
	"fmt"
	"testing"
	"time"

	"github.com/ClickHouse/clickhouse-go/v2"
	"github.com/grafana/grafana-plugin-sdk-go/backend"
	"github.com/grafana/grafana-plugin-sdk-go/backend/log"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

func TestQueryProgressAccumulatesServerPackets(t *testing.T) {
	p := newQueryProgress(time.Now())

	// ClickHouse sends Progress packets as increments since the previous one.
	p.onProgress(&clickhouse.Progress{Rows: 100, Bytes: 1_000, TotalRows: 5_000})
	p.onProgress(&clickhouse.Progress{Rows: 50, Bytes: 500})

	s := p.snapshot()
	assert.Equal(t, 2, s.progressPackets)
	assert.Equal(t, uint64(150), s.rowsRead)
	assert.Equal(t, uint64(1_500), s.bytesRead)
	assert.Equal(t, uint64(5_000), s.totalRowsToRead)
	assert.False(t, s.serverFinished, "no ProfileInfo yet, so ClickHouse has not finished")

	p.onProfileInfo(&clickhouse.ProfileInfo{Rows: 42, Blocks: 3})

	s = p.snapshot()
	assert.True(t, s.serverFinished)
	assert.Equal(t, uint64(42), s.resultRows)
	assert.Equal(t, uint64(3), s.resultBlocks)
}

func TestMutateQueryRegistersProgressTracker(t *testing.T) {
	registry := newQueryProgressRegistry()
	ctx := withQueryProgressRegistry(context.Background(), registry)

	h := &Clickhouse{}
	_, _ = h.MutateQuery(ctx, backend.DataQuery{RefID: "A", JSON: []byte(`{}`)})

	p := registry.get("A")
	require.NotNil(t, p, "MutateQuery should register a tracker for the query's refID")
	assert.False(t, p.snapshot().started.IsZero())
	assert.Nil(t, registry.get("B"))
}

func TestMutateQueryWithoutRegistryLeavesNoTracker(t *testing.T) {
	h := &Clickhouse{}
	ctx, _ := h.MutateQuery(context.Background(), backend.DataQuery{RefID: "A", JSON: []byte(`{}`)})
	assert.Nil(t, queryProgressRegistryFromContext(ctx))
}

func TestReportCancelledQueries(t *testing.T) {
	queryTimeout := 60 * time.Second

	newRegistry := func(refID string, started time.Time) *queryProgressRegistry {
		r := newQueryProgressRegistry()
		p := newQueryProgress(started)
		p.onProgress(&clickhouse.Progress{Rows: 10, Bytes: 100, TotalRows: 1_000})
		r.set(refID, p)
		return r
	}

	t.Run("plugin timeout gets a clearer downstream error and a log line", func(t *testing.T) {
		logger := &recordingLogger{}
		cause := fmt.Errorf("%w: %s", context.DeadlineExceeded, "Could not process SQL results")
		resp := &backend.QueryDataResponse{Responses: backend.Responses{
			"A": {Error: cause, ErrorSource: backend.ErrorSourceDownstream},
		}}

		reportCancelledQueries(logger, resp, newRegistry("A", time.Now().Add(-61*time.Second)), queryTimeout, "native")

		got := resp.Responses["A"]
		require.Error(t, got.Error)
		assert.ErrorIs(t, got.Error, context.DeadlineExceeded, "the original cause must stay in the chain")
		assert.Contains(t, got.Error.Error(), "query timeout (60s)")
		assert.Contains(t, got.Error.Error(), "Could not process SQL results")
		assert.Equal(t, backend.ErrorSourceDownstream, got.ErrorSource)
		assert.True(t, backend.IsDownstreamError(got.Error))

		require.Len(t, logger.warnings, 1)
		w := logger.warnings[0]
		assert.Equal(t, "A", w.field("refID"))
		assert.Equal(t, "plugin query timeout", w.field("cause"))
		assert.Equal(t, "native", w.field("protocol"))
		assert.Equal(t, uint64(10), w.field("clickhouseRowsRead"))
		assert.Equal(t, uint64(1_000), w.field("clickhouseTotalRowsToRead"))
		assert.Equal(t, false, w.field("clickhouseFinished"))
		assert.NotNil(t, w.field("elapsed"))
	})

	t.Run("caller cancellation is logged but the error is left alone", func(t *testing.T) {
		logger := &recordingLogger{}
		cause := fmt.Errorf("%w: %s", context.Canceled, "Could not process SQL results")
		resp := &backend.QueryDataResponse{Responses: backend.Responses{
			"A": {Error: cause, ErrorSource: backend.ErrorSourceDownstream},
		}}

		reportCancelledQueries(logger, resp, newRegistry("A", time.Now().Add(-2*time.Minute)), queryTimeout, "native")

		assert.Same(t, cause, resp.Responses["A"].Error)
		require.Len(t, logger.warnings, 1)
		assert.Equal(t, "request cancelled by caller", logger.warnings[0].field("cause"))
	})

	t.Run("other errors and successes are not touched", func(t *testing.T) {
		logger := &recordingLogger{}
		other := errors.New("DB::Exception: Unknown table")
		resp := &backend.QueryDataResponse{Responses: backend.Responses{
			"A": {Error: other},
			"B": {},
		}}

		reportCancelledQueries(logger, resp, newRegistry("A", time.Now()), queryTimeout, "native")

		assert.Same(t, other, resp.Responses["A"].Error)
		assert.NoError(t, resp.Responses["B"].Error)
		assert.Empty(t, logger.warnings)
	})

	t.Run("a cancelled query with no tracker is still logged", func(t *testing.T) {
		logger := &recordingLogger{}
		resp := &backend.QueryDataResponse{Responses: backend.Responses{
			"A": {Error: context.Canceled},
		}}

		reportCancelledQueries(logger, resp, newQueryProgressRegistry(), queryTimeout, "http")

		require.Len(t, logger.warnings, 1)
		assert.Nil(t, logger.warnings[0].field("clickhouseRowsRead"))
	})
}

type recordedLog struct {
	msg  string
	args []any
}

func (r recordedLog) field(key string) any {
	for i := 0; i+1 < len(r.args); i += 2 {
		if r.args[i] == key {
			return r.args[i+1]
		}
	}
	return nil
}

type recordingLogger struct {
	warnings []recordedLog
}

func (l *recordingLogger) Debug(string, ...any) {}
func (l *recordingLogger) Info(string, ...any)  {}
func (l *recordingLogger) Warn(msg string, args ...any) {
	l.warnings = append(l.warnings, recordedLog{msg: msg, args: args})
}
func (l *recordingLogger) Error(string, ...any)                   {}
func (l *recordingLogger) With(...any) log.Logger                 { return l }
func (l *recordingLogger) Level() log.Level                       { return log.Debug }
func (l *recordingLogger) FromContext(context.Context) log.Logger { return l }
