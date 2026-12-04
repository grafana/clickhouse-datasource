package plugin

import (
	"maps"
	"testing"
	"time"

	"github.com/grafana/grafana-plugin-sdk-go/backend"
	"github.com/grafana/grafana-plugin-sdk-go/data"
)

func TestMutateResponseLabelsValueColumnsForAlerts(t *testing.T) {
	ts := []time.Time{time.Unix(0, 0)}
	hostA := data.Labels{"host": "a"}
	hostB := data.Labels{"host": "b"}

	tests := []struct {
		name    string
		headers map[string]string
		vis     data.VisType
		fields  []*data.Field
		want    []data.Labels
	}{
		{
			name:    "alert query with several value columns labels each with its column",
			headers: map[string]string{"FromAlert": "true"},
			vis:     data.VisTypeGraph,
			fields: []*data.Field{
				data.NewField("cpu", nil, []float64{1}),
				data.NewField("mem", nil, []float64{2}),
			},
			want: []data.Labels{{"column": "cpu"}, {"column": "mem"}},
		},
		{
			name:    "alert query keeps series labels and does not share label maps",
			headers: map[string]string{"FromAlert": "true"},
			vis:     data.VisTypeGraph,
			fields: []*data.Field{
				data.NewField("cpu", hostA, []float64{1}),
				data.NewField("mem", hostA, []float64{2}),
				data.NewField("cpu", hostB, []float64{3}),
				data.NewField("mem", hostB, []float64{4}),
			},
			want: []data.Labels{
				{"host": "a", "column": "cpu"},
				{"host": "a", "column": "mem"},
				{"host": "b", "column": "cpu"},
				{"host": "b", "column": "mem"},
			},
		},
		{
			name:    "alert query keeps a column label from the query",
			headers: map[string]string{"FromAlert": "true"},
			vis:     data.VisTypeGraph,
			fields: []*data.Field{
				data.NewField("cpu", data.Labels{"column": "x"}, []float64{1}),
				data.NewField("mem", nil, []float64{2}),
			},
			want: []data.Labels{{"column": "x"}, {"column": "mem"}},
		},
		{
			name:    "alert query with one value column is unchanged",
			headers: map[string]string{"FromAlert": "true"},
			vis:     data.VisTypeGraph,
			fields: []*data.Field{
				data.NewField("cpu", nil, []float64{1}),
			},
			want: []data.Labels{nil},
		},
		{
			name:    "alert query with one value column split by labels is unchanged",
			headers: map[string]string{"FromAlert": "true"},
			vis:     data.VisTypeGraph,
			fields: []*data.Field{
				data.NewField("cpu", hostA, []float64{1}),
				data.NewField("cpu", hostB, []float64{2}),
			},
			want: []data.Labels{{"host": "a"}, {"host": "b"}},
		},
		{
			name:    "dashboard query is unchanged",
			headers: map[string]string{},
			vis:     data.VisTypeGraph,
			fields: []*data.Field{
				data.NewField("cpu", nil, []float64{1}),
				data.NewField("mem", nil, []float64{2}),
			},
			want: []data.Labels{nil, nil},
		},
		{
			name:    "alert table query is unchanged",
			headers: map[string]string{"FromAlert": "true"},
			vis:     data.VisTypeTable,
			fields: []*data.Field{
				data.NewField("cpu", nil, []float64{1}),
				data.NewField("mem", nil, []float64{2}),
			},
			want: []data.Labels{nil, nil},
		},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			h := &Clickhouse{}
			ctx, _ := h.MutateQueryData(t.Context(), &backend.QueryDataRequest{Headers: tt.headers})
			frame := data.NewFrame("A", append([]*data.Field{data.NewField("time", nil, ts)}, tt.fields...)...)
			frame.Meta = &data.FrameMeta{PreferredVisualization: tt.vis}

			res, err := h.MutateResponse(ctx, data.Frames{frame})
			if err != nil {
				t.Fatalf("MutateResponse() error = %v", err)
			}

			values := res[0].Fields[1:]
			if len(values) != len(tt.want) {
				t.Fatalf("got %d value fields, want %d", len(values), len(tt.want))
			}
			for i, f := range values {
				if !maps.Equal(f.Labels, tt.want[i]) {
					t.Errorf("field %d (%s) labels = %v, want %v", i, f.Name, f.Labels, tt.want[i])
				}
			}
		})
	}
}
