package plugin

import (
	"context"
	"database/sql/driver"
	"errors"
	"io"
	"sync"
	"testing"

	"github.com/ClickHouse/clickhouse-go/v2"
	"github.com/grafana/grafana-plugin-sdk-go/data"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

func TestClickHouseStatsMetadata(t *testing.T) {
	attempt := &queryAttemptStats{nativeQueryID: "query-1"}
	var callbacks sync.WaitGroup
	for range 10 {
		callbacks.Go(func() {
			attempt.onProgress(&clickhouse.Progress{Rows: 7, Bytes: 56, TotalRows: 1000})
		})
	}
	callbacks.Wait()

	original := &data.FrameMeta{
		ExecutedQueryString:    "SELECT 1",
		PreferredVisualization: data.VisTypeTable,
		Notices:                []data.Notice{{Text: "existing notice"}},
		Custom:                 map[string]any{"existing": "value"},
		Stats:                  []data.QueryStat{{FieldConfig: data.FieldConfig{DisplayName: "Existing"}, Value: 3}},
	}
	first := data.NewFrame("first").SetMeta(original)
	second := data.NewFrame("second").SetMeta(original)
	frames := data.Frames{first, second}

	attempt.addMetadata(frames)
	require.Same(t, original, first.Meta, "progress alone must not publish statistics")

	rows := statsRows{clickHouseSQLRows: statsTestRows{nextErr: io.EOF}, ctx: t.Context(), attempt: attempt}
	require.ErrorIs(t, rows.Next(nil), io.EOF)
	require.NoError(t, rows.Close())
	attempt.addMetadata(frames)

	assert.Equal(t, original.ExecutedQueryString, first.Meta.ExecutedQueryString)
	assert.Equal(t, original.PreferredVisualization, first.Meta.PreferredVisualization)
	assert.Equal(t, original.Notices, first.Meta.Notices)
	assert.Equal(t, map[string]any{"existing": "value", "queryId": "query-1"}, first.Meta.Custom)
	require.Len(t, first.Meta.Stats, 3)
	assert.Equal(t, original.Stats[0], first.Meta.Stats[0])
	assert.Equal(t, float64(70), first.Meta.Stats[1].Value)
	assert.Equal(t, float64(560), first.Meta.Stats[2].Value)
	assert.Same(t, original, second.Meta)
	assert.Equal(t, map[string]any{"existing": "value"}, second.Meta.Custom)
	assert.Len(t, second.Meta.Stats, 1)
}

func TestClickHouseStatsAvailability(t *testing.T) {
	failure := errors.New("row stream failed")
	for _, tc := range []struct {
		name                 string
		nextErr, closeErr    error
		progress             bool
		cancel               bool
		wantID, wantCounters bool
	}{
		{name: "no progress callback", nextErr: io.EOF, wantID: true},
		{name: "reported zero", nextErr: io.EOF, progress: true, wantID: true, wantCounters: true},
		{name: "early close", progress: true},
		{name: "stream error", nextErr: failure, progress: true},
		{name: "close error", nextErr: io.EOF, closeErr: failure, progress: true},
		{name: "cancellation", nextErr: io.EOF, progress: true, cancel: true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			attempt := &queryAttemptStats{nativeQueryID: "query-1"}
			if tc.progress {
				attempt.onProgress(&clickhouse.Progress{})
			}
			ctx, cancel := context.WithCancel(t.Context())
			defer cancel()
			rows := statsRows{
				clickHouseSQLRows: statsTestRows{nextErr: tc.nextErr, closeErr: tc.closeErr},
				ctx:               ctx, attempt: attempt,
			}
			assert.ErrorIs(t, rows.Next(nil), tc.nextErr)
			if tc.cancel {
				cancel()
			}
			assert.ErrorIs(t, rows.Close(), tc.closeErr)

			frame := data.NewFrame("test")
			attempt.addMetadata(data.Frames{frame})
			if !tc.wantID {
				assert.Nil(t, frame.Meta)
				return
			}
			require.NotNil(t, frame.Meta)
			assert.Equal(t, map[string]any{"queryId": "query-1"}, frame.Meta.Custom)
			if tc.wantCounters {
				require.Len(t, frame.Meta.Stats, 2)
				assert.Zero(t, frame.Meta.Stats[0].Value)
				assert.Zero(t, frame.Meta.Stats[1].Value)
			} else {
				assert.Empty(t, frame.Meta.Stats)
			}
		})
	}
}

type statsTestRows struct {
	clickHouseSQLRows
	nextErr, closeErr error
}

func (r statsTestRows) Next([]driver.Value) error { return r.nextErr }
func (r statsTestRows) HasNextResultSet() bool    { return false }
func (r statsTestRows) Close() error              { return r.closeErr }
