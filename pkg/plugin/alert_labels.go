package plugin

import (
	"context"

	"github.com/grafana/grafana-plugin-sdk-go/backend"
	"github.com/grafana/grafana-plugin-sdk-go/data"
)

const valueColumnLabel = "column"

type fromAlertKeyType struct{}

var fromAlertKey = fromAlertKeyType{}

func withFromAlert(ctx context.Context, req *backend.QueryDataRequest) context.Context {
	if req.Headers["FromAlert"] != "true" {
		return ctx
	}
	return context.WithValue(ctx, fromAlertKey, true)
}

func isFromAlert(ctx context.Context) bool {
	fromAlert, _ := ctx.Value(fromAlertKey).(bool)
	return fromAlert
}

// labelValueColumns labels each value column by name, because alerting tells series apart by labels only.
func labelValueColumns(frame *data.Frame) {
	schema := frame.TimeSeriesSchema()
	if schema.Type != data.TimeSeriesTypeWide {
		return
	}

	names := make(map[string]struct{})
	for _, i := range schema.ValueIndices {
		names[frame.Fields[i].Name] = struct{}{}
	}
	if len(names) < 2 {
		return
	}

	for _, i := range schema.ValueIndices {
		field := frame.Fields[i]
		if _, ok := field.Labels[valueColumnLabel]; ok {
			continue
		}
		labels := field.Labels.Copy()
		labels[valueColumnLabel] = field.Name
		field.Labels = labels
	}
}
