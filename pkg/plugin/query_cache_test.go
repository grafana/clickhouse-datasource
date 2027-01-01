package plugin

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
	"slices"
	"strconv"
	"sync"
	"testing"

	"github.com/ClickHouse/clickhouse-go/v2"
	"github.com/grafana/grafana-plugin-sdk-go/backend"
	"github.com/grafana/grafana-plugin-sdk-go/data"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// fakeServer stands in for sqlds and ClickHouse: it answers a query the way a
// server with these properties answers what the data source sends in its
// current state.
type fakeServer struct {
	state *queryCacheState
	// queryCache says queries run with use_query_cache.
	queryCache bool
	// readonly says the user may not change settings.
	readonly bool
	// asText makes the exceptions arrive as text, as they do over HTTP.
	asText bool
	calls  []string
}

func (f *fakeServer) exception(code int32, message string) error {
	if f.asText {
		return fmt.Errorf("error querying the database: Code: %d. DB::Exception: %s (version 26.12.8.12 (official build))", code, message)
	}
	return fmt.Errorf("error querying the database: %w", &clickhouse.Exception{Code: code, Message: message})
}

// answer returns the error of the query with the given RefID, or nil. The
// RefID says what the query does: "time" filters on the dashboard's relative
// time range, "now" calls now() itself, "system" reads a system table,
// "syntax" is not valid SQL, and "custom" fails on a custom setting of the
// data source.
func (f *fakeServer) answer(refID string) error {
	settings := f.state.settings()
	for name := range settings {
		if f.readonly {
			return f.exception(codeReadonly, fmt.Sprintf("Cannot modify '%s' setting in readonly mode", name))
		}
	}
	callsNow := refID == "now" || refID == "time" && !f.state.rendersLiteral()
	switch {
	case refID == "syntax":
		return f.exception(62, "Syntax error: failed at position 1")
	case refID == "custom":
		return f.exception(codeReadonly, "Cannot modify 'max_threads' setting in readonly mode")
	case f.queryCache && callsNow && settings[nondeterministicFunctionHandling] != "ignore":
		return f.exception(codeQueryCacheNondeterministic, "The query result was not cached because the query contains a non-deterministic function.")
	case f.queryCache && refID == "system" && settings["query_cache_system_table_handling"] != "ignore":
		return f.exception(codeQueryCacheSystemTable, "The query result was not cached because the query contains a system table.")
	}
	return nil
}

func (f *fakeServer) queryData(_ context.Context, req *backend.QueryDataRequest) (*backend.QueryDataResponse, error) {
	resp := backend.NewQueryDataResponse()
	call := ""
	for _, query := range req.Queries {
		call += query.RefID + " "
		response := backend.DataResponse{}
		if err := f.answer(query.RefID); err != nil {
			response.Error = err
		} else {
			response.Frames = data.Frames{data.NewFrame(query.RefID)}
		}
		resp.Responses[query.RefID] = response
	}
	f.calls = append(f.calls, call[:len(call)-1])
	return resp, nil
}

func newFakeDatasource(server *fakeServer, relative bool) *Datasource {
	server.state = &queryCacheState{relative: relative}
	return &Datasource{queryData: server.queryData, queryCache: server.state}
}

func queriesOf(refIDs ...string) *backend.QueryDataRequest {
	req := &backend.QueryDataRequest{}
	for _, refID := range refIDs {
		req.Queries = append(req.Queries, backend.DataQuery{RefID: refID})
	}
	return req
}

func TestDatasourceAdaptsToTheQueryCache(t *testing.T) {
	const systemTableHandling = "query_cache_system_table_handling"
	ignore := func(names ...string) clickhouse.Settings {
		settings := clickhouse.Settings{}
		for _, name := range names {
			settings[name] = "ignore"
		}
		return settings
	}

	tests := []struct {
		name     string
		server   fakeServer
		relative bool
		queries  []string
		// What the server saw, request by request.
		wantCalls []string
		// The code of the error of each query in the end; 0 for none.
		wantCodes    map[string]int32
		wantSettings clickhouse.Settings
		wantLiteral  bool
	}{
		{name: "no query cache: nothing is sent and nothing changes",
			server: fakeServer{}, relative: true, queries: []string{"time", "system"},
			wantCalls: []string{"time system"}, wantCodes: map[string]int32{"time": 0, "system": 0}},
		{name: "the cache rejects now(): the setting is sent and now() stays",
			server: fakeServer{queryCache: true}, relative: true, queries: []string{"time"},
			wantCalls: []string{"time", "time"}, wantCodes: map[string]int32{"time": 0},
			wantSettings: ignore(nondeterministicFunctionHandling)},
		{name: "the same over HTTP, where the exception is text",
			server: fakeServer{queryCache: true, asText: true}, relative: true, queries: []string{"time"},
			wantCalls: []string{"time", "time"}, wantCodes: map[string]int32{"time": 0},
			wantSettings: ignore(nondeterministicFunctionHandling)},
		{name: "the cache rejects a system table: the setting is sent",
			server: fakeServer{queryCache: true}, relative: true, queries: []string{"system"},
			wantCalls: []string{"system", "system"}, wantCodes: map[string]int32{"system": 0},
			wantSettings: ignore(systemTableHandling)},
		{name: "both in one request: only the failed queries are sent again",
			server: fakeServer{queryCache: true}, relative: true, queries: []string{"time", "syntax", "system"},
			wantCalls: []string{"time syntax system", "time system"}, wantCodes: map[string]int32{"time": 0, "syntax": 62, "system": 0},
			wantSettings: ignore(nondeterministicFunctionHandling, systemTableHandling)},
		{name: "a user who may not change settings: timestamps instead of now()",
			server: fakeServer{queryCache: true, readonly: true}, relative: true, queries: []string{"time"},
			wantCalls: []string{"time", "time", "time"}, wantCodes: map[string]int32{"time": 0}, wantLiteral: true},
		{name: "such a user and a system table: the error stays, as without the plugin's help",
			server: fakeServer{queryCache: true, readonly: true}, relative: true, queries: []string{"system"},
			wantCalls: []string{"system", "system", "system"}, wantCodes: map[string]int32{"system": codeQueryCacheSystemTable}},
		{name: "such a user and a query that calls now() itself: timestamps cannot help it",
			server: fakeServer{queryCache: true, readonly: true}, relative: true, queries: []string{"now", "time"},
			wantCalls: []string{"now time", "now time", "now time"},
			wantCodes: map[string]int32{"now": codeQueryCacheNondeterministic, "time": 0}, wantLiteral: true},
		{name: "relative ranges off: a query that calls now() itself still gets the setting",
			server: fakeServer{queryCache: true}, queries: []string{"now", "time"},
			wantCalls: []string{"now time", "now"}, wantCodes: map[string]int32{"now": 0, "time": 0},
			wantSettings: ignore(nondeterministicFunctionHandling), wantLiteral: true},
		{name: "other errors are not the query cache's: no second try",
			server: fakeServer{queryCache: true}, relative: true, queries: []string{"syntax", "custom"},
			wantCalls: []string{"syntax custom"}, wantCodes: map[string]int32{"syntax": 62, "custom": codeReadonly}},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			server := tt.server
			ds := newFakeDatasource(&server, tt.relative)

			resp, err := ds.QueryData(t.Context(), queriesOf(tt.queries...))
			require.NoError(t, err)
			assert.Equal(t, tt.wantCalls, server.calls)
			for refID, wantCode := range tt.wantCodes {
				response := resp.Responses[refID]
				if wantCode == 0 {
					assert.NoError(t, response.Error, refID)
					assert.Len(t, response.Frames, 1, refID)
				} else {
					require.Error(t, response.Error, refID)
					assert.Equal(t, wantCode, exceptionCode(response.Error), refID)
				}
			}
			assert.Equal(t, tt.wantSettings, server.state.settings())
			assert.Equal(t, tt.wantLiteral, server.state.rendersLiteral())

			// What the data source has learned lasts: the next request needs no second try.
			server.calls = nil
			again, err := ds.QueryData(t.Context(), queriesOf(tt.queries...))
			require.NoError(t, err)
			assert.Len(t, server.calls, 1, "the second request")
			for refID, wantCode := range tt.wantCodes {
				assert.Equal(t, wantCode == 0, again.Responses[refID].Error == nil, refID)
			}
		})
	}
}

func TestQueryCacheStateSendsAQueryAgainAfterAChangeByAnotherRequest(t *testing.T) {
	// Two requests fail with the same error at the same time. The first one adapts the
	// state; the second one must send its query again without adapting any further.
	state := &queryCacheState{relative: true}
	rejected := &clickhouse.Exception{Code: codeQueryCacheNondeterministic}
	sentAt := state.current()

	assert.True(t, state.adapt(rejected, sentAt))
	assert.True(t, state.adapt(rejected, sentAt))
	assert.Equal(t, clickhouse.Settings{nondeterministicFunctionHandling: "ignore"}, state.settings())
	assert.False(t, state.rendersLiteral(), "now() is kept: the setting has not been tried yet")
}

func TestQueryCacheStateOfADriverOutsideADataSource(t *testing.T) {
	var state *queryCacheState
	assert.Nil(t, state.settings())
	assert.True(t, state.rendersLiteral())
	assert.False(t, state.adapt(&clickhouse.Exception{Code: codeQueryCacheNondeterministic}, state.current()))
}

func TestExceptionCode(t *testing.T) {
	assert.EqualValues(t, 704, exceptionCode(fmt.Errorf("wrapped: %w", &clickhouse.Exception{Code: 704})))
	assert.EqualValues(t, 704, exceptionCode(errors.New("error querying the database: code: 704, message: The query result was not cached")))
	assert.EqualValues(t, 164, exceptionCode(errors.New("Code: 164. DB::Exception: Cannot modify 'x' setting in readonly mode. (READONLY)")))
	assert.EqualValues(t, 0, exceptionCode(errors.New("dial tcp: connection refused")))
}

// helloServer stands in for the HTTP interface of a ClickHouse server whose
// user runs every query with use_query_cache: it fails the query the driver
// starts a connection with, unless the request tells the query cache to leave
// such a query alone. It records that setting for each request.
type helloServer struct {
	*httptest.Server
	// readonly says the user may not change settings.
	readonly bool

	mu       sync.Mutex
	handling []string
}

func newHelloServer(t *testing.T, readonly bool) *helloServer {
	t.Helper()
	server := &helloServer{readonly: readonly}
	exception := func(w http.ResponseWriter, code int, message string) {
		w.Header().Set("X-ClickHouse-Exception-Code", strconv.Itoa(code))
		w.WriteHeader(http.StatusInternalServerError)
		_, _ = fmt.Fprintf(w, "Code: %d. DB::Exception: %s (version 26.12.1.1 (official build))\n", code, message)
	}
	server.Server = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		handling := r.URL.Query().Get(nondeterministicFunctionHandling)
		server.mu.Lock()
		server.handling = append(server.handling, handling)
		server.mu.Unlock()
		switch {
		case handling == "":
			exception(w, codeQueryCacheNondeterministic, "The query result was not cached because the query contains a non-deterministic function. "+
				"Use setting `query_cache_nondeterministic_function_handling = 'save'` or `= 'ignore'` to cache the query result regardless "+
				"or to omit caching. (QUERY_CACHE_USED_WITH_NONDETERMINISTIC_FUNCTIONS)")
		case server.readonly:
			exception(w, codeReadonly, "Cannot modify 'query_cache_nondeterministic_function_handling' setting in readonly mode. (READONLY)")
		default:
			// The query cache lets the query through: any other answer will do to show that.
			exception(w, 81, "Database reached does not exist. (UNKNOWN_DATABASE)")
		}
	}))
	t.Cleanup(server.Close)
	return server
}

func (s *helloServer) connect(t *testing.T, driver *Clickhouse) error {
	t.Helper()
	serverURL, err := url.Parse(s.URL)
	require.NoError(t, err)
	port, err := strconv.Atoi(serverURL.Port())
	require.NoError(t, err)
	ctx := backend.WithGrafanaConfig(t.Context(), backend.NewGrafanaCfg(map[string]string{
		"GF_SQL_ROW_LIMIT":                         "1000",
		"GF_SQL_MAX_OPEN_CONNS_DEFAULT":            "10",
		"GF_SQL_MAX_IDLE_CONNS_DEFAULT":            "10",
		"GF_SQL_MAX_CONN_LIFETIME_SECONDS_DEFAULT": "60",
	}))
	_, err = driver.Connect(ctx, connectTestSettings(t, "http", port, 5), json.RawMessage{})
	require.Error(t, err)
	return err
}

func (s *helloServer) seen() []string {
	s.mu.Lock()
	defer s.mu.Unlock()
	return slices.Clone(s.handling)
}

// Over HTTP the driver starts a connection with a query, which carries the
// settings of the connection only.
func TestConnectAdaptsToTheQueryCacheOverHTTP(t *testing.T) {
	t.Run("the setting is sent with the connection once the query cache has failed one", func(t *testing.T) {
		server := newHelloServer(t, false)
		state := &queryCacheState{relative: true}
		driver := &Clickhouse{queryCache: state}

		err := server.connect(t, driver)
		assert.Contains(t, err.Error(), "code: 81")
		assert.Equal(t, []string{"", "ignore"}, server.seen())
		assert.Equal(t, clickhouse.Settings{nondeterministicFunctionHandling: "ignore"}, state.settings())
		assert.False(t, state.rendersLiteral())

		// The next connection has it from the start.
		err = server.connect(t, driver)
		assert.Contains(t, err.Error(), "code: 81")
		assert.Equal(t, []string{"", "ignore", "ignore"}, server.seen())
	})

	t.Run("a user who may not change settings connects as before", func(t *testing.T) {
		server := newHelloServer(t, true)
		state := &queryCacheState{relative: true}
		driver := &Clickhouse{queryCache: state}

		// The error is the one of the query cache, not the one of the setting.
		err := server.connect(t, driver)
		assert.Contains(t, err.Error(), "code: 704")
		assert.Equal(t, []string{"", "ignore", ""}, server.seen())
		assert.Nil(t, state.settings())

		// The setting is not tried again.
		err = server.connect(t, driver)
		assert.Contains(t, err.Error(), "code: 704")
		assert.Equal(t, []string{"", "ignore", "", ""}, server.seen())
	})

	t.Run("a driver outside a data source connects as before", func(t *testing.T) {
		server := newHelloServer(t, false)

		err := server.connect(t, &Clickhouse{})
		assert.Contains(t, err.Error(), "code: 704")
		assert.Equal(t, []string{""}, server.seen())
	})
}
