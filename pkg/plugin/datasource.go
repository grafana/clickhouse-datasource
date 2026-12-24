package plugin

import (
	"context"
	"database/sql"
	"database/sql/driver"
	"errors"
	"fmt"
	"net/http"
	"os"
	"runtime/debug"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/ClickHouse/clickhouse-go/v2"
	"github.com/grafana/clickhouse-datasource/pkg/converters"
	"github.com/grafana/grafana-plugin-sdk-go/backend"
	"github.com/grafana/grafana-plugin-sdk-go/backend/instancemgmt"
	sdkconfig "github.com/grafana/grafana-plugin-sdk-go/config"
	"github.com/grafana/grafana-plugin-sdk-go/data"
	"github.com/grafana/grafana-plugin-sdk-go/data/sqlutil"
	"github.com/grafana/sqlds/v5"
	"github.com/grafana/sqlds/v5/pool"
)

// Datasource runs ClickHouse queries. With "Forward OAuth Identity", each user
// whose token a request forwards gets a separate connection pool.
type Datasource struct {
	instance      backend.DataSourceInstanceSettings
	settings      Settings
	settingsErr   error
	driver        Clickhouse
	rowLimit      int64
	pools         *pool.Manager[poolKey, *clickhousePool]
	healthMetrics sqlds.Metrics
	fallbackWarn  sync.Once
}

type poolKey struct {
	identity string
}

type clickhousePool struct {
	db   *sql.DB
	cred pool.Credential
}

// jwt returns the token of the request in ctx, or the latest token of the pool for a connection
// that no request opens, such as one that database/sql opens in the background.
func (p *clickhousePool) jwt(ctx context.Context) (string, error) {
	if r, _ := ctx.Value(requestKey{}).(request); r.token != "" {
		return r.token, nil
	}
	if token := p.cred.Latest(); token != "" {
		return token, nil
	}
	return "", errors.New("no forwarded OAuth token for this connection pool")
}

func closePool(p *clickhousePool) error {
	return p.db.Close()
}

// request is what one QueryData request adds to the connections it uses.
type request struct {
	key     poolKey
	token   string
	headers map[string]string
}

type requestKey struct{}

// NewDatasource returns the instance for one ClickHouse data source. It opens no connection.
func NewDatasource(ctx context.Context, instance backend.DataSourceInstanceSettings) (instancemgmt.Instance, error) {
	settings, err := LoadSettings(ctx, instance)
	d := &Datasource{
		instance:      instance,
		settings:      settings,
		settingsErr:   err,
		rowLimit:      rowLimit(ctx),
		healthMetrics: sqlds.NewMetrics(instance.Name, instance.Type, sqlds.EndpointHealth),
	}
	d.pools = pool.New(d.open, closePool, pool.Options{})
	return d, nil
}

// Dispose closes each pool when its last query ends.
func (d *Datasource) Dispose() {
	_ = d.pools.Close()
}

// QueryData runs each query of req in parallel.
func (d *Datasource) QueryData(ctx context.Context, req *backend.QueryDataRequest) (*backend.QueryDataResponse, error) {
	ctx, req = d.driver.MutateQueryData(ctx, req)
	r, reqErr := d.newRequest(req)
	ctx = context.WithValue(ctx, requestKey{}, r)

	resp := backend.NewQueryDataResponse()
	var mu sync.Mutex
	var wg sync.WaitGroup
	for _, q := range req.Queries {
		wg.Go(func() {
			res := d.query(ctx, q, r, reqErr)
			mu.Lock()
			resp.Responses[q.RefID] = res
			mu.Unlock()
		})
	}
	wg.Wait()
	logQueryErrors(resp)
	return resp, nil
}

// logQueryErrors logs the errors of a request once, as sqlds v5 does.
func logQueryErrors(resp *backend.QueryDataResponse) {
	var err error
	for _, res := range resp.Responses {
		err = errors.Join(err, res.Error)
	}
	if err != nil {
		backend.Logger.Error(err.Error())
	}
}

// CheckHealth pings ClickHouse on the shared pool, with the data source credentials, then
// checks the table of a Single source data source.
func (d *Datasource) CheckHealth(ctx context.Context, _ *backend.CheckHealthRequest) (*backend.CheckHealthResult, error) {
	start := time.Now()
	pingCtx := ctx
	if timeout := d.timeout(); timeout != 0 {
		var cancel func()
		pingCtx, cancel = withTimeout(ctx, timeout, fmt.Errorf("health check timeout of %s exceeded", timeout))
		defer cancel()
	}
	var tableResult *backend.CheckHealthResult
	err := d.pools.With(pingCtx, poolKey{}, func(p *clickhousePool) error {
		if err := p.db.PingContext(pingCtx); err != nil {
			return backend.DownstreamError(err)
		}
		tableResult = checkSingleSourceTable(ctx, p.db, d.settings.SingleSourceTable)
		return nil
	})
	if err != nil {
		source := sqlds.ErrorSource(err)
		d.healthMetrics.CollectDuration(sqlds.Source(source), sqlds.StatusError, time.Since(start).Seconds())
		return &backend.CheckHealthResult{Status: backend.HealthStatusError, Message: err.Error(), ErrorSource: source}, nil
	}
	if tableResult != nil {
		d.healthMetrics.CollectDuration(sqlds.SourceDownstream, sqlds.StatusError, time.Since(start).Seconds())
		return tableResult, nil
	}
	d.healthMetrics.CollectDuration(sqlds.SourceDownstream, sqlds.StatusOK, time.Since(start).Seconds())
	return &backend.CheckHealthResult{Status: backend.HealthStatusOk, Message: "Data source is working"}, nil
}

func (d *Datasource) newRequest(req *backend.QueryDataRequest) (request, error) {
	var r request
	if d.settingsErr != nil {
		return r, wrapCategorizedConnectionError(d.settingsErr)
	}
	headers := req.GetHTTPHeaders()
	if d.settings.ForwardGrafanaHeaders || d.settings.OAuthPassThru {
		r.headers = make(map[string]string, len(headers))
		for k, v := range headers {
			r.headers[k] = strings.Join(v, ",")
		}
	}
	if !d.settings.OAuthPassThru {
		return r, nil
	}

	authHeader := headers.Get(backend.OAuthIdentityTokenHeaderName)
	if authHeader == "" {
		if !d.settings.OAuthPassThruAllowFallback {
			return r, backend.DownstreamError(errNoForwardedIdentity)
		}
		d.fallbackWarn.Do(func() {
			backend.Logger.Warn("Forward OAuth Identity: query has no forwarded user identity; " +
				"falling back to the configured username/password (service account)")
		})
		return r, nil
	}
	delete(r.headers, backend.OAuthIdentityTokenHeaderName)
	r.token = strings.TrimPrefix(authHeader, "Bearer ")
	r.key = poolKey{identity: pool.Identity(req.PluginContext.User, headers)}
	return r, nil
}

func (d *Datasource) query(ctx context.Context, dq backend.DataQuery, r request, reqErr error) (res backend.DataResponse) {
	defer func() {
		if p := recover(); p != nil {
			msg := fmt.Sprintf("SQL datasource query execution panic: %v", p)
			backend.Logger.Error(msg, "panic", p, "refID", dq.RefID, "queryType", dq.QueryType,
				"maxDataPoints", dq.MaxDataPoints, "interval", dq.Interval)
			backend.Logger.Debug("Panic stack trace", "stack", string(debug.Stack()))
			res = backend.DataResponse{Error: backend.PluginError(errors.New(msg)), ErrorSource: backend.ErrorSourcePlugin}
		}
	}()

	frames, err := d.run(ctx, dq, r, reqErr)
	if err == nil {
		if frames, err = d.driver.MutateResponse(ctx, frames); err != nil {
			err = backend.PluginError(err)
		}
	}
	return backend.DataResponse{Frames: frames, Error: err, ErrorSource: sqlds.ErrorSource(err)}
}

func (d *Datasource) run(ctx context.Context, dq backend.DataQuery, r request, reqErr error) (data.Frames, error) {
	ctx, dq = d.driver.MutateQuery(ctx, dq)
	q, err := sqlds.GetQuery(dq, nil, false)
	if err != nil {
		return nil, err
	}
	if q.RawSQL, err = interpolateMacros(ctx, q, dq.JSON); err != nil {
		return sqlutil.ErrorFrameFromQuery(q), fmt.Errorf("%s: %w", "Could not apply macros", err)
	}
	fillMode := &data.FillMissing{Mode: data.FillModeNull}
	if q.FillMissing != nil {
		fillMode = q.FillMissing
	}
	if reqErr != nil {
		return sqlutil.ErrorFrameFromQuery(q), reqErr
	}
	if timeout := d.timeout(); timeout != 0 {
		var cancel func()
		ctx, cancel = withTimeout(ctx, timeout, fmt.Errorf("query timeout of %s exceeded", timeout))
		defer cancel()
	}

	var frames data.Frames
	err = d.pools.With(ctx, r.key, func(p *clickhousePool) error {
		if r.token != "" {
			p.cred.Store(r.token)
		}
		var runErr error
		frames, runErr = sqlds.NewQuery(p.db, d.instance, converters.ClickhouseConverters, fillMode, d.rowLimit).
			WithRowCapacityHint(d.settings.RowCapacityHint).
			Run(p.cred.With(ctx, r.token), q, &d.driver)
		return runErr
	})
	if errors.Is(err, sqlds.ErrorNoResults) {
		return frames, nil
	}
	if err != nil && r.token != "" {
		if hint := authErrorHint(err); hint != "" {
			err = fmt.Errorf("%w (%s)", err, hint)
		}
	}
	if err != nil && frames == nil {
		frames = sqlutil.ErrorFrameFromQuery(q)
	}
	return frames, err
}

// withTimeout bounds ctx by timeout. Its cancel func records that the work finished.
func withTimeout(ctx context.Context, timeout time.Duration, cause error) (context.Context, func()) {
	ctx, stop := context.WithTimeoutCause(ctx, timeout, cause)
	ctx, cancel := context.WithCancelCause(ctx)
	return ctx, func() {
		cancel(errFinished)
		stop()
	}
}

var errFinished = errors.New("request finished")

func (d *Datasource) timeout() time.Duration {
	if d.settingsErr != nil {
		return 60 * time.Second
	}
	return time.Duration(d.settings.QueryTimeout) * time.Second
}

func (d *Datasource) open(ctx context.Context, key poolKey) (*clickhousePool, error) {
	p, err := d.openPool(ctx, key)
	if err != nil {
		return nil, backend.DownstreamError(err)
	}
	return p, nil
}

func (d *Datasource) openPool(ctx context.Context, key poolKey) (*clickhousePool, error) {
	if d.settingsErr != nil {
		return nil, wrapCategorizedConnectionError(d.settingsErr)
	}
	opts, err := buildClickHouseOptions(ctx, d.settings, nil)
	if err != nil {
		return nil, err
	}

	p := &clickhousePool{}
	if key.identity != "" {
		opts.Auth = clickhouse.Auth{Database: d.settings.DefaultDatabase}
		opts.GetJWT = p.jwt
	}
	if opts.Protocol == clickhouse.HTTP {
		opts.TransportFunc = withForwardedHeaders(opts.TransportFunc, d.settings.HttpHeaders)
	}
	connector := clickhouse.Connector(opts)
	// The native protocol sends the JWT once, at login. HTTP sends it on each request.
	if key.identity != "" && opts.Protocol == clickhouse.Native {
		r, _ := ctx.Value(requestKey{}).(request)
		p.cred.Store(r.token)
		connector = p.cred.Connector(connector.Driver(), func(ctx context.Context, token string) (driver.Conn, error) {
			o := *opts
			o.GetJWT = func(context.Context) (string, error) { return token, nil }
			return clickhouse.Connector(&o).Connect(ctx)
		})
	}

	if p.db, err = openDB(ctx, d.settings, opts, connector); err != nil {
		return nil, err
	}
	return p, nil
}

// withForwardedHeaders sends the forwarded Grafana headers of each request on
// its HTTP calls. A header that the data source settings set wins.
func withForwardedHeaders(next func(*http.Transport) (http.RoundTripper, error), fixed map[string]string) func(*http.Transport) (http.RoundTripper, error) {
	skip := make(map[string]bool, len(fixed))
	for k := range fixed {
		skip[http.CanonicalHeaderKey(k)] = true
	}
	return func(t *http.Transport) (http.RoundTripper, error) {
		rt, err := next(t)
		if err != nil {
			return nil, err
		}
		return forwardedHeaderTransport{next: rt, skip: skip}, nil
	}
}

type forwardedHeaderTransport struct {
	next http.RoundTripper
	skip map[string]bool
}

func (t forwardedHeaderTransport) RoundTrip(req *http.Request) (*http.Response, error) {
	r, _ := req.Context().Value(requestKey{}).(request)
	if len(r.headers) == 0 {
		return t.next.RoundTrip(req)
	}
	req = req.Clone(req.Context())
	for k, v := range r.headers {
		if !t.skip[http.CanonicalHeaderKey(k)] {
			req.Header.Set(k, v)
		}
	}
	return t.next.RoundTrip(req)
}

// rowLimit resolves the row limit in the order that sqlds v5 uses with EnableRowLimit.
func rowLimit(ctx context.Context) int64 {
	sqlCfg, cfgErr := sdkconfig.GrafanaConfigFromContext(ctx).SQL()
	if cfgErr == nil && sqlCfg.RowLimit != 0 {
		return sqlCfg.RowLimit
	}
	if env := os.Getenv("GF_DATAPROXY_ROW_LIMIT"); env != "" {
		if l, err := strconv.ParseInt(env, 10, 64); err == nil && l >= 0 {
			return l
		}
	}
	if cfgErr == nil {
		return sqlCfg.RowLimit
	}
	return -1
}
