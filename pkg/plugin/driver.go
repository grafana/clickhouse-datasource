package plugin

import (
	"bytes"
	"context"
	"crypto/tls"
	"crypto/x509"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"maps"
	"net"
	"net/http"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/ClickHouse/clickhouse-go/v2"
	"github.com/grafana/clickhouse-datasource/pkg/converters"
	"github.com/grafana/clickhouse-datasource/pkg/macros"
	"github.com/grafana/grafana-plugin-sdk-go/backend"
	sdkproxy "github.com/grafana/grafana-plugin-sdk-go/backend/proxy"
	"github.com/grafana/grafana-plugin-sdk-go/backend/tracing"
	"github.com/grafana/grafana-plugin-sdk-go/backend/useragent"
	"github.com/grafana/grafana-plugin-sdk-go/build/buildinfo"
	sdkconfig "github.com/grafana/grafana-plugin-sdk-go/config"
	"github.com/grafana/grafana-plugin-sdk-go/data"
	"github.com/grafana/grafana-plugin-sdk-go/data/sqlutil"
	"github.com/grafana/sqlds/v5"
	"go.opentelemetry.io/otel/attribute"
	"go.opentelemetry.io/otel/trace"
	"golang.org/x/net/proxy"
)

type grafanaHeadersKeyType struct{}

var grafanaHeadersKey = grafanaHeadersKeyType{}

type grafanaHeaders struct {
	DashboardUID string
	PanelID      string
	RuleUID      string
}

// Clickhouse defines how to connect to a Clickhouse datasource
type Clickhouse struct {
	// queryCache is what the data source of this driver has learned about the
	// query cache of its server, see query_cache.go. Nil outside of a data
	// source instance.
	queryCache *queryCacheState
}

// getTLSConfig returns tlsConfig from settings
// logic reused from https://github.com/grafana/grafana/blob/615c153b3a2e4d80cff263e67424af6edb992211/pkg/models/datasource_cache.go#L211
func getTLSConfig(settings Settings) (*tls.Config, error) {
	tlsConfig := &tls.Config{
		InsecureSkipVerify: settings.InsecureSkipVerify,
		ServerName:         settings.Host,
	}
	if settings.TlsClientAuth || settings.TlsAuthWithCACert {
		if settings.TlsAuthWithCACert && len(settings.TlsCACert) > 0 {
			caPool := x509.NewCertPool()
			if ok := caPool.AppendCertsFromPEM([]byte(settings.TlsCACert)); !ok {
				return nil, backend.DownstreamError(ErrorInvalidCACertificate)
			}
			tlsConfig.RootCAs = caPool
		}
		if settings.TlsClientAuth {
			cert, err := tls.X509KeyPair([]byte(settings.TlsClientCert), []byte(settings.TlsClientKey))
			if err != nil {
				return nil, err
			}
			tlsConfig.Certificates = []tls.Certificate{cert}
		}
	}
	return tlsConfig, nil
}

// getPDCDialContext returns a dialer function for creating a connection to PDC if a secure SOCKS proxy is enabled.
//
// clickhouse-go applies Options.TLS only on its own dial path, and skips that
// path once Options.DialContext is set. The native protocol therefore needs
// this dialer to complete the TLS handshake itself. HTTP does not: net/http
// applies Transport.TLSClientConfig over the dialed connection, and a second
// handshake breaks it.
func getPDCDialContext(settings Settings, tlsConfig *tls.Config, protocol clickhouse.Protocol) (func(context.Context, string) (net.Conn, error), error) {
	p := sdkproxy.New(settings.ProxyOptions)

	if !p.SecureSocksProxyEnabled() {
		return nil, nil
	}

	dialer, err := p.NewSecureSocksProxyContextDialer()
	if err != nil {
		return nil, err
	}

	contextDialer, ok := dialer.(proxy.ContextDialer)
	if !ok {
		return nil, errors.New("unable to cast SOCKS proxy dialer to context proxy dialer")
	}

	return proxyDialContext(contextDialer, tlsConfig, protocol), nil
}

// proxyDialContext routes connections through base, adding TLS for the native protocol.
func proxyDialContext(base proxy.ContextDialer, tlsConfig *tls.Config, protocol clickhouse.Protocol) func(context.Context, string) (net.Conn, error) {
	wrapTLS := tlsConfig != nil && protocol == clickhouse.Native

	return func(ctx context.Context, addr string) (net.Conn, error) {
		conn, err := base.DialContext(ctx, "tcp", addr)
		if err != nil || !wrapTLS {
			return conn, err
		}

		// tls.Client does not derive the SNI name from the address, unlike
		// tls.Dial, so an empty ServerName fails verification. The config is
		// cloned because clickhouse.Options.TLS shares the same value.
		cfg := tlsConfig.Clone()
		if cfg.ServerName == "" {
			host, _, splitErr := net.SplitHostPort(addr)
			if splitErr != nil {
				host = addr
			}
			cfg.ServerName = host
		}

		tlsConn := tls.Client(conn, cfg)
		if err := tlsConn.HandshakeContext(ctx); err != nil {
			_ = conn.Close()
			return nil, fmt.Errorf("TLS handshake failed: %w", err)
		}
		return tlsConn, nil
	}
}

// nativeDialContext dials the native protocol without a proxy and marks every dial error as downstream.
// As in tls.DialWithDialer, one timeout covers the TCP dial and the TLS handshake.
func nativeDialContext(timeout time.Duration, tlsConfig *tls.Config) func(context.Context, string) (net.Conn, error) {
	dial := proxyDialContext(&net.Dialer{Timeout: timeout}, tlsConfig, clickhouse.Native)

	return func(ctx context.Context, addr string) (net.Conn, error) {
		ctx, cancel := context.WithTimeoutCause(ctx, timeout, fmt.Errorf("dial %s: exceeded %s", addr, timeout))
		defer cancel()

		conn, err := dial(ctx, addr)
		if err != nil {
			return nil, backend.DownstreamError(err)
		}
		return conn, nil
	}
}

func getClientInfoProducts(ctx context.Context) (products []struct{ Name, Version string }) {
	version := useragent.FromContext(ctx).GrafanaVersion()

	if version != "" {
		products = append(products, struct{ Name, Version string }{
			Name:    "grafana",
			Version: version,
		})
	}

	if info, err := buildinfo.GetBuildInfo(); err == nil {
		products = append(products, struct{ Name, Version string }{
			Name:    "clickhouse-datasource",
			Version: info.Version,
		})
	}

	return products
}

func CheckMinServerVersion(conn *sql.DB, major, minor, patch uint64) (bool, error) {
	var version struct {
		Major uint64
		Minor uint64
		Patch uint64
	}
	var res string
	if err := conn.QueryRow("SELECT version()").Scan(&res); err != nil {
		return false, err
	}
	for i, v := range strings.Split(res, ".") {
		switch i {
		case 0:
			version.Major, _ = strconv.ParseUint(v, 10, 64)
		case 1:
			version.Minor, _ = strconv.ParseUint(v, 10, 64)
		case 2:
			version.Patch, _ = strconv.ParseUint(v, 10, 64)
		}
	}
	if version.Major < major || (version.Major == major && version.Minor < minor) ||
		(version.Major == major && version.Minor == minor && version.Patch < patch) {
		return false, nil
	}
	return true, nil
}

// resolveJWTAuth builds the ClickHouse Auth and GetJWT callback when JWT
// authentication is enabled. The Bearer token is removed from httpHeaders
// (mutated in-place) and returned via the GetJWT callback instead.
func resolveJWTAuth(settings Settings, httpHeaders map[string]string) (clickhouse.Auth, clickhouse.GetJWTFunc) {
	auth := clickhouse.Auth{
		Database: settings.DefaultDatabase,
		Username: settings.Username,
		Password: settings.Password,
	}

	authHeader := httpHeaders[backend.OAuthIdentityTokenHeaderName]
	if !settings.OAuthPassThru || authHeader == "" {
		return auth, nil
	}

	delete(httpHeaders, backend.OAuthIdentityTokenHeaderName)
	token := strings.TrimPrefix(authHeader, "Bearer ")
	return clickhouse.Auth{Database: settings.DefaultDatabase},
		func(context.Context) (string, error) { return token, nil }
}

func wrapCategorizedConnectionError(err error) error {
	var formatErr *responseFormatError
	if errors.As(err, &formatErr) {
		err = formatErr
	}
	category := CategorizeConnectionError(err)
	backend.Logger.Error("failed to create ClickHouse client", "error_category", string(category))
	if category == ConnectionErrorCategoryAuth {
		if hint := authErrorHint(err); hint != "" {
			return backend.DownstreamError(fmt.Errorf("[%s] %w (%s)", category, err, hint))
		}
	}
	return backend.DownstreamError(fmt.Errorf("[%s] %w", category, err))
}

func buildClickHouseOptions(ctx context.Context, settings Settings, message json.RawMessage) (*clickhouse.Options, error) {
	var tlsConfig *tls.Config
	var err error
	if settings.TlsAuthWithCACert || settings.TlsClientAuth {
		tlsConfig, err = getTLSConfig(settings)
		if err != nil {
			return nil, wrapCategorizedConnectionError(err)
		}
	} else if settings.Secure {
		tlsConfig = &tls.Config{
			InsecureSkipVerify: settings.InsecureSkipVerify,
		}
	}

	protocol := clickhouse.Native
	if settings.Protocol == "http" {
		protocol = clickhouse.HTTP
	}

	compression := clickhouse.CompressionLZ4
	if protocol == clickhouse.HTTP {
		compression = clickhouse.CompressionGZIP
	}

	customSettings := make(clickhouse.Settings)
	if settings.CustomSettings != nil {
		for _, setting := range settings.CustomSettings {
			customSettings[setting.Setting] = setting.Value
		}
	}

	if settings.RowLimit != 0 && settings.EnableRowLimit {
		customSettings["limit"] = settings.RowLimit
	}

	httpHeaders, err := extractForwardedHeadersFromMessage(message)
	if err != nil {
		return nil, err
	}

	// merge settings.HttpHeaders with message httpHeaders
	for k, v := range settings.HttpHeaders {
		httpHeaders[k] = v
	}

	if settings.OAuthPassThru && tlsConfig == nil {
		return nil, backend.DownstreamError(fmt.Errorf("JWT authentication requires a secure (TLS) connection"))
	}

	// Forwarding a real user's token over a connection whose server
	// certificate is not verified exposes the token to interception. This is a
	// higher bar than a shared service credential, so reject the combination.
	if settings.OAuthPassThru && settings.InsecureSkipVerify {
		return nil, backend.DownstreamError(fmt.Errorf("the \"Forward OAuth Identity\" and \"Skip TLS Verify\" options cannot be combined: forwarding a user token over an unverified TLS connection would expose it to interception"))
	}

	// When Forward OAuth Identity is enabled, a data query (message != nil)
	// that arrives without a forwarded user token is a backend query with no
	// user to attribute it to — typically alert rule evaluation. Health checks
	// and schema introspection pass a nil message and always fall back, since
	// no user token is ever available for them.
	if settings.OAuthPassThru && message != nil && httpHeaders[backend.OAuthIdentityTokenHeaderName] == "" {
		if !settings.OAuthPassThruAllowFallback {
			return nil, backend.DownstreamError(fmt.Errorf(
				"this query carries no user identity but \"Forward OAuth Identity\" is enabled; " +
					"it is running outside a user session (for example, an alert rule). Enable " +
					"\"Allow service account fallback\" on the data source to let these queries " +
					"run with the configured username/password, or ensure the request forwards a user OAuth token"))
		}
		// Fallback is opt-in and exercised: warn so the privilege divergence is
		// not silent. These queries run as the shared service account and are
		// not subject to the per-user row policies or quotas that OAuth
		// pass-through enforces for interactive queries.
		backend.Logger.Warn("Forward OAuth Identity: query has no forwarded user identity; " +
			"falling back to the configured username/password (service account)")
	}

	auth, getJWT := resolveJWTAuth(settings, httpHeaders)

	opts := &clickhouse.Options{
		Addr: []string{fmt.Sprintf("%s:%d", settings.Host, settings.Port)},
		Auth: auth,
		ClientInfo: clickhouse.ClientInfo{
			Products: getClientInfoProducts(ctx),
		},
		Compression: &clickhouse.Compression{
			Method: compression,
		},
		DialTimeout: time.Duration(settings.DialTimeout) * time.Second,
		GetJWT:      getJWT,
		HttpHeaders: httpHeaders,
		HttpUrlPath: settings.Path,
		Protocol:    protocol,
		ReadTimeout: time.Duration(settings.QueryTimeout) * time.Second,
		Settings:    customSettings,
		TLS:         tlsConfig,
	}

	if protocol == clickhouse.HTTP {
		opts.TransportFunc = func(t *http.Transport) (http.RoundTripper, error) {
			return nativeResponseCheck{next: t}, nil
		}
	}

	// dialCtx is used to create a connection to PDC, if it is enabled above
	dialCtx, err := getPDCDialContext(settings, tlsConfig, protocol)
	if err != nil {
		return nil, err
	}
	switch {
	case dialCtx != nil:
		opts.DialContext = dialCtx
	case protocol == clickhouse.Native:
		opts.DialContext = nativeDialContext(opts.DialTimeout, tlsConfig)
	}

	return opts, nil
}

// Connect opens a sql.DB connection using datasource settings
func (h *Clickhouse) Connect(
	ctx context.Context,
	config backend.DataSourceInstanceSettings,
	message json.RawMessage,
) (*sql.DB, error) {
	ctx, span := tracing.DefaultTracer().Start(ctx, "clickhouse connect", trace.WithAttributes(
		attribute.String("db.system", "clickhouse"),
	))

	defer span.End()

	settings, err := LoadSettings(ctx, config)
	if err != nil {
		return nil, wrapCategorizedConnectionError(err)
	}

	opts, err := buildClickHouseOptions(ctx, settings, message)
	if err != nil {
		return nil, err
	}

	ctx, cancel := context.WithTimeout(ctx, opts.DialTimeout)
	defer cancel()

	select {
	case <-ctx.Done():
		return nil, fmt.Errorf("the operation was cancelled before starting: %w", ctx.Err())
	default:
		// proceed
	}

	// `sqlds` normally calls `db.PingContext()` to check if the connection is alive,
	// however, as ClickHouse returns its own non-standard `Exception` type, we need
	// to handle it here so that we can categorize and surface the error correctly.
	db, err := h.openDB(ctx, opts, settings)
	if err != nil {
		if ctxErr := ctx.Err(); errors.Is(ctxErr, context.Canceled) {
			if err == ctxErr {
				return nil, fmt.Errorf("the operation was cancelled during execution: %w", ctxErr)
			}
			return nil, fmt.Errorf("the operation was cancelled during execution: %w: %w", ctxErr, err)
		}

		return nil, wrapCategorizedConnectionError(err)
	}

	// Honor the (nil-resource-on-error) contract so callers can rely on
	// `if err != nil { return err }` without leaking the *sql.DB.
	if err := settings.isValid(); err != nil {
		_ = db.Close()
		return nil, err
	}
	return db, nil
}

// openDB opens a connection pool with opts and checks that it connects. The
// pool is closed if it does not.
//
// Over HTTP the driver starts a connection with a query for the name and the
// version of the server. The query cache fails that query like any other it
// will not cache, and the query carries the settings of the connection only,
// not the ones MutateQuery sends with a query of the data source. So over
// HTTP what the data source has learned about the query cache is part of the
// settings of the connection, and a connection that the query cache fails is
// what the data source learns from, as it does from a query, see
// queryCacheState.
func (h *Clickhouse) openDB(ctx context.Context, opts *clickhouse.Options, settings Settings) (*sql.DB, error) {
	custom := opts.Settings
	open := func() (*sql.DB, error) {
		opts.Settings = custom
		if learned := h.queryCache.settings(); opts.Protocol == clickhouse.HTTP && len(learned) > 0 {
			opts.Settings = make(clickhouse.Settings, len(custom)+len(learned))
			maps.Copy(opts.Settings, custom)
			maps.Copy(opts.Settings, learned)
		}
		db := clickhouse.OpenDB(opts)

		// Set connection pool settings
		db.SetConnMaxLifetime(time.Duration(settings.ConnMaxLifetime) * time.Minute)
		db.SetMaxIdleConns(settings.MaxIdleConns)
		db.SetMaxOpenConns(settings.MaxOpenConns)

		if err := db.PingContext(ctx); err != nil {
			_ = db.Close()
			return nil, err
		}
		return db, nil
	}

	generation := h.queryCache.current()
	db, err := open()
	for retry := 0; err != nil && opts.Protocol == clickhouse.HTTP && retry < maxQueryCacheRetries && h.queryCache.adapt(err, generation); retry++ {
		generation = h.queryCache.current()
		db, err = open()
	}
	return db, err
}

// Converters defines list of data type converters
func (h *Clickhouse) Converters() []sqlutil.Converter {
	return converters.ClickhouseConverters
}

// Macros returns an empty macro map. ClickHouse macros are expanded by the
// macropro-backed sqlds.Interpolator installed in NewDatasource, which
// replaces sqlds's sqlutil.Interpolate pipeline entirely, so this map is
// never consulted on the query path. macropro.DefaultMacros is already
// merged into macros.ClickHouseMacros, so nothing is lost by leaving it
// empty.
func (h *Clickhouse) Macros() sqlds.Macros {
	return sqlds.Macros{}
}

// MutateQueryError marks ClickHouse errors and HTTP responses that are not in the Native format as downstream errors
func (h *Clickhouse) MutateQueryError(err error) backend.ErrorWithSource {
	// ErrorWithSource.Is matches on the source alone, so this finds a downstream
	// source anywhere in the chain.
	if errors.Is(err, backend.DownstreamError(nil)) {
		return backend.NewErrorWithSource(err, backend.ErrorSourceDownstream)
	}

	var formatErr *responseFormatError
	if errors.As(err, &formatErr) {
		return backend.NewErrorWithSource(fmt.Errorf("%w: %w", sqlds.ErrorQuery, formatErr), backend.ErrorSourceDownstream)
	}
	// Check if any error in the error chain (including multi-errors) is a clickhouse.Exception
	if containsClickHouseException(err) {
		return backend.NewErrorWithSource(err, backend.ErrorSourceDownstream)
	}

	if isNetworkErr, source := IsNetworkError(err); isNetworkErr {
		return backend.NewErrorWithSource(err, source)
	}

	return backend.NewErrorWithSource(err, backend.DefaultErrorSource)
}

// containsClickHouseException checks if err or any error in its chain is a clickhouse.Exception
// It also handles errors wrapped in HTTP response bodies
func containsClickHouseException(err error) bool {
	if err == nil {
		return false
	}

	// Check if the current error is directly a clickhouse.Exception
	var wrappedException *clickhouse.Exception
	if errors.As(err, &wrappedException) {
		return true
	}

	errStr := err.Error()

	// Look for common ClickHouse error patterns in response bodies
	if strings.Contains(errStr, "DB::Exception") {
		return true
	}
	if strings.Contains(errStr, "failed to query server hello") {
		return true
	}

	// Catch legacy ClickHouse HTTP error format.
	// This is more general than the above and we attempt the DB::Exception catch first
	// as those errors also contain this pattern.
	// We're only catching 4xx errors for now but we can expand to 5xx if needed.
	matcher, _ := regexp.Compile(`(\[HTTP 4\d\d\])`)
	if matcher.MatchString(errStr) {
		return true
	}

	// Check for multiple wrapped errors (e.g., from errors.Join)
	type multiError interface {
		Unwrap() []error
	}

	if u, ok := err.(multiError); ok {
		for _, e := range u.Unwrap() {
			if containsClickHouseException(e) {
				return true
			}
		}
	}

	return false
}

func (h *Clickhouse) Settings(ctx context.Context, config backend.DataSourceInstanceSettings) sqlds.DriverSettings {
	settings, err := LoadSettings(ctx, config)
	timeout := 60
	if err == nil {
		timeout = settings.QueryTimeout
	}

	// Resolve the row limit from the Grafana SQL config here rather than
	// leaving it to sqlds, whose fallback chain consults the raw
	// GF_DATAPROXY_ROW_LIMIT environment variable first. The env var is
	// inherited unclamped from the Grafana process (0 there would mean
	// zero-row responses) and can disagree with the value the server-side
	// limit uses. Sourcing both from sqlCfg.RowLimit keeps them identical.
	// When the config is absent (Grafana < 11.6), rowLimit stays 0 and sqlds
	// falls back to its own resolution.
	var rowLimit int64
	if sqlCfg, cfgErr := sdkconfig.GrafanaConfigFromContext(ctx).SQL(); cfgErr == nil {
		rowLimit = sqlCfg.RowLimit
	}

	return sqlds.DriverSettings{
		Timeout: time.Second * time.Duration(timeout),
		FillMode: &data.FillMissing{
			Mode: data.FillModeNull,
		},
		ForwardHeaders:  settings.ForwardGrafanaHeaders || settings.OAuthPassThru,
		RowLimit:        rowLimit,
		RowCapacityHint: settings.RowCapacityHint,
	}
}

// MutateQueryData extracts Grafana contextual headers from the request and
// stores them in the context for ClickHouse query metadata injection.
func (h *Clickhouse) MutateQueryData(
	ctx context.Context,
	req *backend.QueryDataRequest,
) (context.Context, *backend.QueryDataRequest) {
	headers := req.GetHTTPHeaders()
	gh := grafanaHeaders{
		DashboardUID: headers.Get("X-Dashboard-Uid"),
		PanelID:      headers.Get("X-Panel-Id"),
		RuleUID:      headers.Get("X-Rule-Uid"),
	}
	if gh.DashboardUID != "" || gh.PanelID != "" || gh.RuleUID != "" {
		ctx = context.WithValue(ctx, grafanaHeadersKey, gh)
	}

	injectGrafanaUserHeader(ctx, req)

	return ctx, req
}

// injectGrafanaUserHeader populates X-Grafana-User from the request's user
// context when "Forward Grafana HTTP Headers" is enabled. Grafana's
// `dataproxy.send_user_header` setting only adds the header to the proxy
// path (core HTTP datasources); plugin-initiated connections never see it,
// so downstream ClickHouse loses the user attribution that operators expect
// when the toggle is on. See #1451.
func injectGrafanaUserHeader(ctx context.Context, req *backend.QueryDataRequest) {
	if req == nil || req.PluginContext.DataSourceInstanceSettings == nil {
		return
	}
	if req.GetHTTPHeader("X-Grafana-User") != "" {
		return
	}
	settings, err := LoadSettings(ctx, *req.PluginContext.DataSourceInstanceSettings)
	if err != nil || !settings.ForwardGrafanaHeaders {
		return
	}
	user := backend.UserFromContext(ctx)
	if user == nil || user.Login == "" {
		return
	}
	req.SetHTTPHeader("X-Grafana-User", user.Login)
}

// interpolateMacros is the sqlds.Interpolator installed by NewDatasource. It
// replaces sqlds's default sqlutil.Interpolate pipeline with macropro, so
// macropro owns macro parsing end-to-end and handlers receive the fully
// parsed query — including Table and Column, which the previous
// MutateQueryData pre-expansion never carried. Expansion errors return
// straight to the query response rather than being smuggled through a
// throwIf() rewrite that failed at execution time.
//
// Every error is wrapped as a downstream error: interpolation failures
// originate from the user's query text (bad macro arguments, missing
// table/column context, parse errors), never from a plugin bug. Our own
// handlers already wrap backend.DownstreamError, but macropro's default
// handlers ($__table, $__column) return plain errors, and sqlds only
// downstream-classifies bad-argument-count and bracket errors on its own —
// so without this wrap those would be miscounted as plugin errors.
func interpolateMacros(_ context.Context, query *sqlutil.Query, _ json.RawMessage) (string, error) {
	return expandMacros(query, macros.RelativeRange{})
}

// interpolateMacrosRelativeToNow is interpolateMacros for a data source with
// "Use server time for relative time ranges" on: the time macros render the
// ends of the time range that follow the clock relative to now().
func interpolateMacrosRelativeToNow(_ context.Context, query *sqlutil.Query, rawJSON json.RawMessage) (string, error) {
	return expandMacros(query, queryRelativeRange(query.TimeRange, rawJSON, time.Now()))
}

func expandMacros(query *sqlutil.Query, relative macros.RelativeRange) (string, error) {
	sql, err := macros.InterpolateRelative(query.RawSQL, query, relative)
	if err != nil {
		return "", backend.DownstreamError(err)
	}
	return sql, nil
}

// queryRelativeRange returns how the time range of a query follows the clock.
// Grafana resolves the range to two instants before it calls the plugin, so
// the frontend passes the range as the time picker has it, such as now-6h to
// now, in meta.rangeRaw (see getRangeRaw in CHDatasource.ts). A query that
// does not pass through the frontend of the plugin, such as the one of an
// alert rule, has none and is rendered with the instants.
func queryRelativeRange(timeRange backend.TimeRange, rawJSON json.RawMessage, now time.Time) macros.RelativeRange {
	var query struct {
		Meta struct {
			RangeRaw struct {
				From string `json:"from"`
				To   string `json:"to"`
			} `json:"rangeRaw"`
		} `json:"meta"`
	}
	if err := json.Unmarshal(rawJSON, &query); err != nil {
		return macros.RelativeRange{}
	}
	return macros.NewRelativeRange(query.Meta.RangeRaw.From, query.Meta.RangeRaw.To, timeRange, now)
}

// minIntervalPattern is the grammar for a per-query min interval: one integer
// plus one unit, anchored. It matches parseMinIntervalMs in
// src/data/queryInterval.ts exactly — gtime.ParseDuration is deliberately not
// used, because it accepts forms the frontend reads differently (compound
// "1h30m", fractional "1.5m") and defines M/y with a different length, which
// would let $__timeInterval and $__interval bucket one query two ways.
var minIntervalPattern = regexp.MustCompile(`^(\d+)(ms|s|m|h|d|w)$`)

// maxMinInterval bounds the floor. Larger values emit nonsense SQL and can
// overflow time.Duration, which would silently drop the clamp here while the
// frontend still applied it to $__interval.
const maxMinInterval = 365 * 24 * time.Hour

var minIntervalUnits = map[string]time.Duration{
	"ms": time.Millisecond,
	"s":  time.Second,
	"m":  time.Minute,
	"h":  time.Hour,
	"d":  24 * time.Hour,
	"w":  7 * 24 * time.Hour,
}

// parseMinInterval returns the per-query interval floor, or 0 when the value is
// absent or outside the shared grammar (in which case no floor is applied).
func parseMinInterval(value string) time.Duration {
	// strings.TrimSpace strips U+0085 but not U+FEFF, and JS trim() does the
	// reverse, so trim both explicitly: a stray BOM must not be accepted by one
	// side and ignored by the other.
	matches := minIntervalPattern.FindStringSubmatch(strings.Trim(value, " \t\n\v\f\r\u0085\u00a0\ufeff"))
	if matches == nil {
		return 0
	}

	count, err := strconv.ParseInt(matches[1], 10, 64)
	if err != nil {
		return 0
	}

	unit := minIntervalUnits[matches[2]]
	if count <= 0 || count > int64(maxMinInterval/unit) {
		return 0
	}

	return time.Duration(count) * unit
}

func (h *Clickhouse) MutateQuery(ctx context.Context, req backend.DataQuery) (context.Context, backend.DataQuery) {
	ctx, span := tracing.DefaultTracer().Start(ctx, "clickhouse mutate_query", trace.WithAttributes(
		attribute.String("db.system", "clickhouse"),
	))

	defer span.End()

	comments := make([]string, 0, 4)

	if user := backend.UserFromContext(ctx); user != nil {
		comments = append(comments, "grafana_user:"+user.Login)
	}

	if gh, ok := ctx.Value(grafanaHeadersKey).(grafanaHeaders); ok {
		if gh.DashboardUID != "" {
			comments = append(comments, "grafana_dashboard:"+gh.DashboardUID)
		}
		if gh.PanelID != "" {
			comments = append(comments, "grafana_panel:"+gh.PanelID)
		}
		if gh.RuleUID != "" {
			comments = append(comments, "grafana_rule:"+gh.RuleUID)
		}
	}

	if len(comments) > 0 {
		ctx = clickhouse.Context(ctx, clickhouse.WithClientInfo(clickhouse.ClientInfo{
			Products: nil,
			Comment:  comments,
		}))
	}

	// The settings the query cache of the server has asked for by failing a query.
	if settings := h.queryCache.settings(); settings != nil {
		ctx = clickhouse.Context(ctx, clickhouse.WithSettings(settings))
	}

	var dataQuery struct {
		Meta struct {
			TimeZone string `json:"timezone"`
		} `json:"meta"`
		Format int `json:"format"`
		// Per-query minimum interval. Raises the interval Grafana derived from
		// the time range and panel width, so $__timeInterval and friends bucket
		// no finer than this. Explore has no built-in equivalent.
		//
		// Decoded leniently: a hand-written dashboard may carry a number here,
		// and a type error on this one field must not cost the timezone
		// handling below. A value that is not a string simply applies no floor.
		MinInterval json.RawMessage `json:"minInterval"`
	}

	if err := json.Unmarshal(req.JSON, &dataQuery); err != nil {
		return ctx, req
	}

	var minIntervalValue string
	if len(dataQuery.MinInterval) > 0 {
		// Ignore the error: a non-string leaves minIntervalValue empty, which
		// parseMinInterval reads as "no floor".
		_ = json.Unmarshal(dataQuery.MinInterval, &minIntervalValue)
	}

	// Clamped here rather than in the interpolator because sqlutil.Query drops
	// unknown query fields, and MutateQuery runs before it is built.
	if minInterval := parseMinInterval(minIntervalValue); minInterval > req.Interval {
		req.Interval = minInterval
	}

	if dataQuery.Meta.TimeZone == "" {
		return ctx, req
	}

	loc := queryLocation(dataQuery.Meta.TimeZone)
	if loc == nil {
		return ctx, req
	}
	return clickhouse.Context(ctx, clickhouse.WithUserLocation(loc)), req
}

// queryLocation resolves the dashboard time zone sent by the frontend. Grafana
// names UTC "utc" in lower case, which time.LoadLocation only accepts as "UTC",
// so it is matched case-insensitively instead of silently falling back to the
// server time zone. An unknown zone returns nil and is logged.
func queryLocation(timeZone string) *time.Location {
	if strings.EqualFold(timeZone, "utc") {
		return time.UTC
	}
	loc, err := time.LoadLocation(timeZone)
	if err != nil {
		backend.Logger.Warn("Unknown query time zone, using the server time zone", "timezone", timeZone, "error", err)
		return nil
	}
	return loc
}

// MutateResponse converts fields of type FieldTypeNullableJSON to string,
// except for specific visualizations (traces, tables, and logs).
func (h *Clickhouse) MutateResponse(ctx context.Context, res data.Frames) (data.Frames, error) {
	_, span := tracing.DefaultTracer().Start(ctx, "clickhouse mutate_response", trace.WithAttributes(
		attribute.String("db.system", "clickhouse"),
	))

	defer span.End()

	var logsAttributeColumns, logsAttributeColumnExclusions []string
	if pCtx := backend.PluginConfigFromContext(ctx); pCtx.DataSourceInstanceSettings != nil {
		if settings, err := LoadSettings(ctx, *pCtx.DataSourceInstanceSettings); err == nil {
			logsAttributeColumns = settings.LogsAttributeColumns
			logsAttributeColumnExclusions = settings.LogsAttributeColumnExclusions
		}
	}

	for _, frame := range res {
		if frame.Meta.PreferredVisualization == data.VisTypeLogs {
			err := mergeOpenTelemetryLabels(frame, logsAttributeColumns, logsAttributeColumnExclusions)
			if err != nil {
				return nil, err
			}
		}

		if frame.Meta.PreferredVisualization == data.VisTypeGraph {
			warnUnsupportedTimeSeriesFields(frame)
		}

		if shouldConvertFields(frame.Meta.PreferredVisualization) {
			if err := convertNullableJSONFields(frame); err != nil {
				return res, err
			}
		}
	}
	return res, nil
}

// warnUnsupportedTimeSeriesFields attaches a warning notice to a time-series
// frame when it contains columns that cannot participate in series identity.
//
// ClickHouse Map/Array/Tuple/Variant/Dynamic/JSON columns are surfaced by the
// converter registry as data.FieldTypeJSON. sqlds' LongToWide only promotes
// plain string columns to per-series labels (Field.Labels), so these
// JSON-shaped columns are silently ignored for series identity: all rows collapse
// into a single series even though the user selected columns intended to
// distinguish them. This is particularly confusing for OTel metrics-schema
// tables where ResourceAttributes/Attributes are Map(...) columns.
//
// LongToWide also duplicates non-label fields once per output series, so a
// single JSON-shaped column can appear multiple times in frame.Fields; column
// names are collected into a set and reported in sorted order.
//
// See https://github.com/grafana/clickhouse-datasource/issues/2126.
func warnUnsupportedTimeSeriesFields(frame *data.Frame) {
	seen := make(map[string]bool)
	for _, field := range frame.Fields {
		if field.Type().JSON() {
			seen[field.Name] = true
		}
	}
	if len(seen) == 0 {
		return
	}

	unsupported := slices.Sorted(maps.Keys(seen))

	text := fmt.Sprintf(
		"The following selected columns have a Map/Array/Tuple/JSON type and cannot be used to distinguish time series: %s. "+
			"All rows will collapse into a single series regardless of these columns' values. "+
			"Extract specific keys instead, e.g. %s['some_key'] as some_key for a Map column, directly into the Columns selector (the 'as some_key' suffix names the resulting series/label), or switch to the SQL editor to hand-write the query.",
		strings.Join(unsupported, ", "),
		unsupported[0],
	)

	frame.AppendNotices(data.Notice{
		Severity: data.NoticeSeverityWarning,
		Text:     text,
		Inspect:  data.InspectTypeData,
	})
}

// shouldConvertFields determines whether field conversion is needed based on visualization type.
func shouldConvertFields(visType data.VisType) bool {
	return visType != data.VisTypeTrace && visType != data.VisTypeTable && visType != data.VisTypeLogs
}

// convertNullableJSONFields converts all FieldTypeNullableJSON fields in the given frame to string.
func convertNullableJSONFields(frame *data.Frame) error {
	var convertedFields []*data.Field

	for _, field := range frame.Fields {
		if field.Type() == data.FieldTypeJSON {
			newField, err := convertFieldToString(field)
			if err != nil {
				return err
			}
			convertedFields = append(convertedFields, newField)
		} else {
			convertedFields = append(convertedFields, field)
		}
	}

	frame.Fields = convertedFields
	return nil
}

// convertFieldToString creates a new field where JSON values are marshaled into string representations.
func convertFieldToString(field *data.Field) (*data.Field, error) {
	values := make([]*string, field.Len())
	newField := data.NewField(field.Name, field.Labels, values)
	newField.SetConfig(field.Config)

	for i := 0; i < field.Len(); i++ {
		val, _ := field.At(i).(*json.RawMessage)
		if val == nil {
			newField.Set(i, nil)
		} else {
			bytes, err := val.MarshalJSON()
			if err != nil {
				return nil, err
			}
			sVal := string(bytes)
			newField.Set(i, &sVal)
		}
	}

	return newField, nil
}

func extractForwardedHeadersFromMessage(message json.RawMessage) (map[string]string, error) {
	// An example of the message we're trying to parse:
	// {
	//   "grafana-http-headers": {
	//     "x-grafana-org-id": ["12345"],
	//     "x-grafana-user": ["admin"]
	//   }
	// }
	if len(message) == 0 {
		message = []byte("{}")
	}

	messageArgs := make(map[string]interface{})
	err := json.Unmarshal(message, &messageArgs)
	if err != nil {
		backend.Logger.Warn(fmt.Sprintf("Failed to apply headers: %s", err.Error()))
		return nil, errors.New("couldn't parse message as args")
	}

	httpHeaders := make(map[string]string)
	if grafanaHttpHeaders, ok := messageArgs[sqlds.HeaderKey]; ok {
		fwdHeaders, ok := grafanaHttpHeaders.(map[string]interface{})
		if !ok {
			return nil, errors.New("couldn't parse grafana HTTP headers")
		}

		for k, v := range fwdHeaders {
			anyHeadersArr, ok := v.([]interface{})
			if !ok {
				return nil, fmt.Errorf("couldn't parse header %s as an array", k)
			}

			strHeadersArr := make([]string, len(anyHeadersArr))
			for ind, val := range anyHeadersArr {
				strHeadersArr[ind] = val.(string)
			}

			httpHeaders[k] = strings.Join(strHeadersArr, ",")
		}
	}

	return httpHeaders, nil
}

func mergeOpenTelemetryLabels(frame *data.Frame, extraAttributeColumns []string, excludedPaths []string) error {
	var attrFields []*data.Field
	for _, field := range frame.Fields {
		if field.Name == "labels" {
			return nil
		}

		if field.Type() != data.FieldTypeJSON {
			continue
		}

		if isLogAttributeColumn(field.Name, extraAttributeColumns) {
			attrFields = append(attrFields, field)
		}
	}

	if len(attrFields) == 0 {
		return nil
	}

	rowLen, err := frame.RowLen()
	if err != nil {
		return err
	}

	allLabelsValues := make([]map[string]any, rowLen)

	for _, field := range attrFields {
		for j := 0; j < rowLen; j++ {
			currentVal := allLabelsValues[j]
			if currentVal == nil {
				currentVal = make(map[string]any)
			}

			val := field.At(j).(json.RawMessage)
			if val != nil {
				// Array, Tuple and Dynamic columns are JSON fields too, so a value is
				// not always an object. A value that is not one stays whole under the
				// column name rather than failing the query.
				parsed, err := decodeJSONKeepingNumbers(val)
				if err != nil {
					parsed = string(val)
				}
				if parsed == nil {
					continue
				}

				assignFlattenedPath(currentVal, field.Name, "", parsed)

				allLabelsValues[j] = currentVal
			}
		}
	}

	allLabelsValuesJSON := make([]json.RawMessage, rowLen)
	for i, value := range allLabelsValues {
		for key := range value {
			if isExcludedPath(key, excludedPaths) {
				delete(value, key)
			}
		}

		valueJSON, err := json.Marshal(value)
		if err != nil {
			return err
		}

		allLabelsValuesJSON[i] = valueJSON
	}
	allLabels := data.NewField("labels", make(data.Labels), allLabelsValuesJSON)

	filteredFields := make([]*data.Field, 0, len(frame.Fields)-len(attrFields))
	for _, field := range frame.Fields {
		// Only the merged fields are dropped. A configured column that is not a
		// JSON field was not merged, so it stays.
		if slices.Contains(attrFields, field) {
			continue
		}

		filteredFields = append(filteredFields, field)
	}
	filteredFields = append(filteredFields, allLabels)
	frame.Fields = filteredFields

	return nil
}

// isLogAttributeColumn reports whether a field should be flattened into log
// labels. The OTel attribute columns are always included; extra names come from
// the datasource's Logs attribute-columns setting, letting non-OTel JSON columns
// (e.g. a JSON body) surface their paths as fields.
func isLogAttributeColumn(name string, extraAttributeColumns []string) bool {
	switch name {
	case "ResourceAttributes", "ScopeAttributes", "LogAttributes":
		return true
	}
	for _, c := range extraAttributeColumns {
		if c == name {
			return true
		}
	}
	return false
}

// isExcludedPath reports whether a flattened label path should be dropped. An
// entry matches its exact path and any path below it, so "a.b" excludes "a.b"
// and "a.b.c" but not "a.bc".
func isExcludedPath(path string, excludedPaths []string) bool {
	for _, e := range excludedPaths {
		if path == e || strings.HasPrefix(path, e+".") {
			return true
		}
	}
	return false
}

// decodeJSONKeepingNumbers decodes one JSON value with its numbers as json.Number, which keeps all
// their digits: a float64 holds every integer exactly only up to 2^53.
func decodeJSONKeepingNumbers(raw json.RawMessage) (any, error) {
	decoder := json.NewDecoder(bytes.NewReader(raw))
	decoder.UseNumber()
	var parsed any
	if err := decoder.Decode(&parsed); err != nil {
		return nil, err
	}
	if err := decoder.Decode(&struct{}{}); err != io.EOF {
		return nil, errors.New("more data after the JSON value")
	}
	return parsed, nil
}

// maxExactInteger bounds the integers that a float64, and so a JavaScript number, holds exactly: every
// integer up to 2^53 in magnitude.
const maxExactInteger = 1 << 53

// labelValue is the value a label holds for a JSON value. Grafana reads label values as JavaScript
// values, so an integer beyond 2^53 is a string of its digits, and an array is a string of its JSON
// text, which keeps the digits of the integers in it. Any other number stays a number.
func labelValue(value any) any {
	if array, ok := value.([]any); ok {
		var text bytes.Buffer
		encoder := json.NewEncoder(&text)
		// As JSON.stringify writes it, which Grafana uses to show an array.
		encoder.SetEscapeHTML(false)
		if err := encoder.Encode(array); err != nil {
			return value
		}
		return strings.TrimSuffix(text.String(), "\n")
	}
	number, ok := value.(json.Number)
	if !ok || strings.ContainsAny(number.String(), ".eE") {
		return value
	}
	if n, err := strconv.ParseInt(number.String(), 10, 64); err == nil && n >= -maxExactInteger && n <= maxExactInteger {
		return value
	}
	return number.String()
}

// assignFlattenedPath will flatten a nested map into a map with top level keys separated by dots.
func assignFlattenedPath(flatMap map[string]any, pathPrefix, pathKey string, pathValue any) {
	fullPath := fmt.Sprintf("%s.%s", pathPrefix, pathKey)
	if pathKey == "" {
		fullPath = pathPrefix
	}

	nestedMap, ok := pathValue.(map[string]any)
	if !ok {
		flatMap[fullPath] = labelValue(pathValue)
		return
	}

	for k, v := range nestedMap {
		assignFlattenedPath(flatMap, fullPath, k, v)
	}
}
