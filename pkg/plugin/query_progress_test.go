package plugin

import (
	"context"
	"errors"
	"fmt"
	"testing"

	"github.com/ClickHouse/clickhouse-go/v2"
	"github.com/grafana/grafana-plugin-sdk-go/backend"
	"github.com/grafana/grafana-plugin-sdk-go/backend/log"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

func TestMutateQueryTracksClickHouseProgress(t *testing.T) {
	registry := &queryProgressRegistry{progress: map[string]*queryProgress{}}
	ctx := context.WithValue(context.Background(), queryProgressRegistryKey{}, registry)

	h := &Clickhouse{}
	_, _ = h.MutateQuery(ctx, backend.DataQuery{RefID: "A", JSON: []byte(`{}`)})

	p := registry.get("A")
	require.NotNil(t, p, "MutateQuery should register a tracker for the query's refID")

	// ClickHouse sends Progress packets as increments since the previous one.
	p.onProgress(&clickhouse.Progress{Rows: 100, TotalRows: 5_000})
	p.onProgress(&clickhouse.Progress{Rows: 50})
	s := p.snapshot()
	assert.Equal(t, uint64(150), s.rowsRead)
	assert.Equal(t, uint64(5_000), s.totalRowsToRead)
	assert.False(t, s.finished, "no ProfileInfo yet, so ClickHouse has not finished")

	p.onProfileInfo(&clickhouse.ProfileInfo{})
	assert.True(t, p.snapshot().finished)
}

func TestLogCancelledQueries(t *testing.T) {
	registry := &queryProgressRegistry{progress: map[string]*queryProgress{}}
	ctx := context.WithValue(context.Background(), queryProgressRegistryKey{}, registry)
	trackQueryProgress(ctx, "A")
	registry.get("A").onProgress(&clickhouse.Progress{Rows: 10, TotalRows: 1_000})

	timedOut := fmt.Errorf("%w: Could not process SQL results", context.DeadlineExceeded)
	resp := &backend.QueryDataResponse{Responses: backend.Responses{
		"A": {Error: timedOut},
		"B": {Error: context.Canceled},
		"C": {Error: errors.New("DB::Exception: Unknown table")},
		"D": {},
	}}

	logger := &recordingLogger{}
	logCancelledQueries(logger, resp, registry)

	require.Len(t, logger.warnings, 2, "only the timed out and cancelled queries are logged")
	byRefID := map[string]recordedLog{}
	for _, w := range logger.warnings {
		byRefID[w.field("refID").(string)] = w
	}
	a := byRefID["A"]
	assert.Equal(t, timedOut, a.field("error"))
	assert.Equal(t, uint64(10), a.field("clickhouseRowsRead"))
	assert.Equal(t, uint64(1_000), a.field("clickhouseTotalRowsToRead"))
	assert.Equal(t, false, a.field("clickhouseFinished"))
	assert.Nil(t, byRefID["B"].field("clickhouseRowsRead"), "B had no tracker, so no ClickHouse fields")

	assert.Same(t, timedOut, resp.Responses["A"].Error, "errors are left unchanged")
}

type recordedLog struct{ args []any }

func (r recordedLog) field(key string) any {
	for i := 0; i+1 < len(r.args); i += 2 {
		if r.args[i] == key {
			return r.args[i+1]
		}
	}
	return nil
}

type recordingLogger struct{ warnings []recordedLog }

func (l *recordingLogger) Warn(_ string, args ...any) {
	l.warnings = append(l.warnings, recordedLog{args})
}
func (l *recordingLogger) Debug(string, ...any)                   {}
func (l *recordingLogger) Info(string, ...any)                    {}
func (l *recordingLogger) Error(string, ...any)                   {}
func (l *recordingLogger) With(...any) log.Logger                 { return l }
func (l *recordingLogger) Level() log.Level                       { return log.Debug }
func (l *recordingLogger) FromContext(context.Context) log.Logger { return l }
