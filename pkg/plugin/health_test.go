package plugin

import (
	"context"
	"errors"
	"fmt"
	"testing"

	"github.com/ClickHouse/clickhouse-go/v2"
	"github.com/stretchr/testify/assert"
)

// cspell:ignore otle
func TestClickHouseException(t *testing.T) {
	tests := []struct {
		name        string
		err         error
		wantCode    int32
		wantMessage string
	}{
		{
			name:        "native protocol exception",
			err:         &clickhouse.Exception{Code: 60, Name: "DB::Exception", Message: "Table otel.otel_logz does not exist. Maybe you meant otel.otel_logs?"},
			wantCode:    60,
			wantMessage: "Table otel.otel_logz does not exist. Maybe you meant otel.otel_logs?",
		},
		{
			name:        "wrapped native protocol exception",
			err:         fmt.Errorf("query: %w", &clickhouse.Exception{Code: 81, Message: "Database otle does not exist. Maybe you meant otel?"}),
			wantCode:    81,
			wantMessage: "Database otle does not exist. Maybe you meant otel?",
		},
		{
			name:        "HTTP protocol exception",
			err:         fmt.Errorf("sendQuery: %w", &clickhouse.HTTPError{StatusCode: 404, Err: &clickhouse.Exception{Code: 60, Message: "Table otel.otel_logz does not exist. Maybe you meant otel.otel_logs?"}}),
			wantCode:    60,
			wantMessage: "Table otel.otel_logz does not exist. Maybe you meant otel.otel_logs?",
		},
		{
			name:        "HTTP response the driver could not parse",
			err:         &clickhouse.HTTPError{StatusCode: 502, Err: errors.New(`response body: "Bad Gateway"`)},
			wantCode:    0,
			wantMessage: `[HTTP 502] response body: "Bad Gateway"`,
		},
		{
			name:        "error without an exception",
			err:         errors.New("connection reset by peer"),
			wantCode:    0,
			wantMessage: "connection reset by peer",
		},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			code, message := clickHouseException(tt.err)
			assert.Equal(t, tt.wantCode, code)
			assert.Equal(t, tt.wantMessage, message)
		})
	}
}

func TestQuoteIdentifier(t *testing.T) {
	assert.Equal(t, "`otel_logs`", quoteIdentifier("otel_logs"))
	assert.Equal(t, "`my db`", quoteIdentifier("my db"))
	assert.Equal(t, "`a\\`b`", quoteIdentifier("a`b"))
	assert.Equal(t, "`a\\\\b`", quoteIdentifier(`a\b`))
}

func TestCheckSingleSourceWithoutSource(t *testing.T) {
	source := &SingleSource{Database: "otel", Tables: []SourceTable{{Name: "otel_logs", Required: true}}}
	assert.Nil(t, checkSingleSource(context.Background(), nil, source))
	assert.Nil(t, checkSingleSource(context.Background(), nil, nil))
}
