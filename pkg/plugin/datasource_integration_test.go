//go:build integration

package plugin

import (
	"context"
	"encoding/json"
	"encoding/pem"
	"fmt"
	"maps"
	"net"
	"net/http"
	"net/http/httptest"
	"net/http/httputil"
	"net/url"
	"slices"
	"sync"
	"testing"

	"github.com/grafana/grafana-plugin-sdk-go/backend"
	sdkconfig "github.com/grafana/grafana-plugin-sdk-go/config"
	"github.com/grafana/sqlds/v5/pool"
	"github.com/grafana/sqlds/v5/pool/pooltest"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

func poolTestContext() context.Context {
	return sdkconfig.WithGrafanaConfig(context.Background(), sdkconfig.NewGrafanaCfg(map[string]string{
		"GF_SQL_ROW_LIMIT":                         "1000000",
		"GF_SQL_MAX_OPEN_CONNS_DEFAULT":            "10",
		"GF_SQL_MAX_IDLE_CONNS_DEFAULT":            "10",
		"GF_SQL_MAX_CONN_LIFETIME_SECONDS_DEFAULT": "60",
	}))
}

// countPoolOpens replaces the pools of d with a manager that counts the opens for each key.
func countPoolOpens(t *testing.T, d *Datasource) func() map[poolKey]int {
	t.Helper()
	require.NoError(t, d.pools.Close())
	open, opens := pooltest.CountOpens(d.open)
	d.pools = pool.New(open, closePool, pool.Options{})
	t.Cleanup(d.Dispose)
	return opens
}

func newPoolTestDatasource(t *testing.T, jsonData map[string]any, secure map[string]string) (*Datasource, *backend.DataSourceInstanceSettings) {
	t.Helper()
	raw, err := json.Marshal(jsonData)
	require.NoError(t, err)
	instance := &backend.DataSourceInstanceSettings{UID: "pool-test", JSONData: raw, DecryptedSecureJSONData: secure}
	inst, err := NewDatasource(poolTestContext(), *instance)
	require.NoError(t, err)
	return inst.(*Datasource), instance
}

func querySelectOne(t *testing.T, d *Datasource, instance *backend.DataSourceInstanceSettings, headers map[string]string) {
	t.Helper()
	resp, err := d.QueryData(poolTestContext(), &backend.QueryDataRequest{
		PluginContext: backend.PluginContext{DataSourceInstanceSettings: instance},
		Headers:       headers,
		Queries:       []backend.DataQuery{{RefID: "A", JSON: []byte(`{"rawSql":"SELECT 1"}`)}},
	})
	require.NoError(t, err)
	require.NoError(t, resp.Responses["A"].Error)
}

// recordingProxy forwards to the ClickHouse HTTP port and records each request.
func recordingProxy(t *testing.T, newServer func(http.Handler) *httptest.Server, record func(*http.Request)) *httptest.Server {
	t.Helper()
	target := &url.URL{Scheme: "http", Host: net.JoinHostPort(getEnv("CLICKHOUSE_HOST", "localhost"), getEnv("CLICKHOUSE_HTTP_PORT", "8123"))}
	rp := httputil.NewSingleHostReverseProxy(target)
	srv := newServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		record(r)
		rp.ServeHTTP(w, r)
	}))
	t.Cleanup(srv.Close)
	return srv
}

func TestOnePoolAcrossForwardedHeaderSets(t *testing.T) {
	username := getEnv("CLICKHOUSE_USERNAME", "default")
	secure := map[string]string{"password": getEnv("CLICKHOUSE_PASSWORD", "")}
	panels := []string{"1", "2", "3"}

	t.Run("native", func(t *testing.T) {
		d, instance := newPoolTestDatasource(t, map[string]any{
			"server": getEnv("CLICKHOUSE_HOST", "localhost"), "port": getEnv("CLICKHOUSE_PORT", "9000"),
			"username": username, "protocol": "native", "forwardGrafanaHeaders": true,
		}, secure)
		opens := countPoolOpens(t, d)

		for _, panel := range panels {
			querySelectOne(t, d, instance, map[string]string{"http_X-Panel-Id": panel, "http_X-Dashboard-Uid": "dash"})
		}
		assert.Equal(t, map[poolKey]int{{}: 1}, opens())
	})

	t.Run("http sends each request's headers on one pool", func(t *testing.T) {
		var mu sync.Mutex
		seen := map[string]bool{}
		srv := recordingProxy(t, httptest.NewServer, func(r *http.Request) {
			mu.Lock()
			seen[r.Header.Get("X-Panel-Id")] = true
			mu.Unlock()
		})
		host, port, err := net.SplitHostPort(srv.Listener.Addr().String())
		require.NoError(t, err)

		d, instance := newPoolTestDatasource(t, map[string]any{
			"server": host, "port": port, "username": username, "protocol": "http", "forwardGrafanaHeaders": true,
		}, secure)
		opens := countPoolOpens(t, d)

		for _, panel := range panels {
			querySelectOne(t, d, instance, map[string]string{"http_X-Panel-Id": panel, "http_X-Dashboard-Uid": "dash"})
		}
		assert.Equal(t, map[poolKey]int{{}: 1}, opens())
		mu.Lock()
		defer mu.Unlock()
		assert.Equal(t, panels, slices.Sorted(maps.Keys(seen)))
	})
}

func unsignedGrafanaID(sub string) string {
	return pooltest.UnsignedJWT(fmt.Sprintf(`{"sub":%q,"authenticatedBy":"oauth_generic"}`, sub))
}

// userKey returns the pool key of the Grafana user sub.
func userKey(sub string) poolKey {
	h := http.Header{}
	h.Set(backend.OAuthIdentityTokenHeaderName, "Bearer any-token")
	h.Set(backend.GrafanaUserSignInTokenHeaderName, unsignedGrafanaID(sub))
	return poolKey{identity: pool.Identity(nil, h)}
}

// TestPoolPerForwardedOAuthUser puts a TLS proxy in front of ClickHouse that records each bearer token,
// then logs in as the test user, because the test server has no JWT authentication.
func TestPoolPerForwardedOAuthUser(t *testing.T) {
	username := getEnv("CLICKHOUSE_USERNAME", "default")
	password := getEnv("CLICKHOUSE_PASSWORD", "")

	const rejectedToken = "expired-token"
	var mu sync.Mutex
	var lastToken string
	srv := recordingProxy(t, httptest.NewTLSServer, func(r *http.Request) {
		mu.Lock()
		lastToken = r.Header.Get("Authorization")
		mu.Unlock()
		if lastToken == "Bearer "+rejectedToken {
			r.Header.Set("X-ClickHouse-User", "no-such-user")
			r.Header.Del("Authorization")
			return
		}
		r.Header.Del("Authorization")
		r.Header.Set("X-ClickHouse-User", username)
		r.Header.Set("X-ClickHouse-Key", password)
	})
	host, port, err := net.SplitHostPort(srv.Listener.Addr().String())
	require.NoError(t, err)
	ca := pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: srv.Certificate().Raw})

	d, instance := newPoolTestDatasource(t, map[string]any{
		"server": host, "port": port, "protocol": "http", "oauthPassThru": true, "tlsAuthWithCACert": true,
	}, map[string]string{"tlsCACert": string(ca)})
	opens := countPoolOpens(t, d)

	requests := []struct {
		user  string
		token string
	}{
		{user: "user:alice", token: "alice-1"},
		{user: "user:alice", token: "alice-2"},
		{user: "user:bob", token: "bob-1"},
	}
	for _, r := range requests {
		querySelectOne(t, d, instance, map[string]string{
			"Authorization":     "Bearer " + r.token,
			"http_X-Grafana-Id": unsignedGrafanaID(r.user),
		})
		mu.Lock()
		assert.Equal(t, "Bearer "+r.token, lastToken, "token on the query for %s", r.token)
		mu.Unlock()
	}

	assert.Equal(t, map[poolKey]int{
		userKey("user:alice"): 1,
		userKey("user:bob"):   1,
	}, opens())

	resp, err := d.QueryData(poolTestContext(), &backend.QueryDataRequest{
		PluginContext: backend.PluginContext{DataSourceInstanceSettings: instance},
		Headers: map[string]string{
			"Authorization":     "Bearer " + rejectedToken,
			"http_X-Grafana-Id": unsignedGrafanaID("user:alice"),
		},
		Queries: []backend.DataQuery{{RefID: "A", JSON: []byte(`{"rawSql":"SELECT 1"}`)}},
	})
	require.NoError(t, err)
	require.Error(t, resp.Responses["A"].Error)
	assert.Regexp(t, `\((authentication failed|access denied) — `, resp.Responses["A"].Error.Error(), "a rejected token on an open pool gets the auth hint")

	resp, err = d.QueryData(poolTestContext(), &backend.QueryDataRequest{
		PluginContext: backend.PluginContext{DataSourceInstanceSettings: instance},
		Queries:       []backend.DataQuery{{RefID: "A", JSON: []byte(`{"rawSql":"SELECT 1"}`)}},
	})
	require.NoError(t, err)
	assert.ErrorIs(t, resp.Responses["A"].Error, errNoForwardedIdentity)
	assert.Equal(t, backend.ErrorSourceDownstream, resp.Responses["A"].ErrorSource)
}
