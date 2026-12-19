package plugin

import (
	"context"
	"errors"
	"fmt"
	"reflect"
	"testing"
	"time"

	"github.com/ClickHouse/clickhouse-go/v2"

	"github.com/grafana/grafana-plugin-sdk-go/backend"
	"github.com/grafana/grafana-plugin-sdk-go/backend/proxy"
	sdkconfig "github.com/grafana/grafana-plugin-sdk-go/config"
	"github.com/stretchr/testify/assert"
)

func TestLoadSettings(t *testing.T) {
	t.Run("should parse settings correctly", func(t *testing.T) {

		ctx := context.Background()
		ctx = sdkconfig.WithGrafanaConfig(ctx, sdkconfig.NewGrafanaCfg(map[string]string{
			"GF_SQL_ROW_LIMIT":                         "1000000",
			"GF_SQL_MAX_OPEN_CONNS_DEFAULT":            "10",
			"GF_SQL_MAX_IDLE_CONNS_DEFAULT":            "10",
			"GF_SQL_MAX_CONN_LIFETIME_SECONDS_DEFAULT": "60",
		}))

		type args struct {
			config backend.DataSourceInstanceSettings
		}
		tests := []struct {
			name         string
			args         args
			wantSettings Settings
			wantErr      error
			testCtx      context.Context
		}{
			{
				name: "should parse and set all json fields correctly",
				args: args{
					config: backend.DataSourceInstanceSettings{
						UID: "ds-uid",
						JSONData: []byte(`{
							"host": "foo", "port": 443,
							"path": "custom-path", "protocol": "http",
							"username": "baz",
							"defaultDatabase":"example", "tlsSkipVerify": true, "tlsAuth" : true,
							"tlsAuthWithCACert": true, "dialTimeout": "10", "enableSecureSocksProxy": true,
							"httpHeaders": [{ "name": " test-plain-1 ", "value": "value-1", "secure": false }],
							"forwardGrafanaHeaders": true,
							"enableRowLimit": true
						}`),
						DecryptedSecureJSONData: map[string]string{
							"password":  "bar",
							"tlsCACert": "caCert", "tlsClientCert": "clientCert", "tlsClientKey": "clientKey",
							"secureSocksProxyPassword":          "test",
							"secureHttpHeaders. test-secure-2 ": "value-2",
							"secureHttpHeaders.test-secure-3":   "value-3",
						},
					},
				},
				wantSettings: Settings{
					Host:               "foo",
					Port:               443,
					Path:               "custom-path",
					Protocol:           clickhouse.HTTP.String(),
					Username:           "baz",
					DefaultDatabase:    "example",
					InsecureSkipVerify: true,
					TlsClientAuth:      true,
					TlsAuthWithCACert:  true,
					Password:           "bar",
					TlsCACert:          "caCert",
					TlsClientCert:      "clientCert",
					TlsClientKey:       "clientKey",
					ConnMaxLifetime:    5,
					DialTimeout:        10,
					MaxIdleConns:       25,
					MaxOpenConns:       50,
					QueryTimeout:       60,
					HttpHeaders: map[string]string{
						"test-plain-1":  "value-1",
						"test-secure-2": "value-2",
						"test-secure-3": "value-3",
					},
					ForwardGrafanaHeaders: true,
					ProxyOptions: &proxy.Options{
						Enabled: true,
						Auth: &proxy.AuthOptions{
							Username: "ds-uid",
							Password: "test",
						},
						Timeouts: &proxy.TimeoutOptions{
							Timeout:   10 * time.Second,
							KeepAlive: proxy.DefaultTimeoutOptions.KeepAlive,
						},
					},
					EnableRowLimit:        true,
					RowLimit:              1000000,
					EnableSchemaCache:     true,
					SchemaCacheTTLSeconds: 60,
				},
				wantErr: nil,
				testCtx: ctx,
			},
			{
				name: "should convert string values to the correct type",
				args: args{
					config: backend.DataSourceInstanceSettings{
						JSONData:                []byte(`{"host": "test", "port": "443", "path": "custom-path", "tlsSkipVerify": "true", "tlsAuth" : "true", "tlsAuthWithCACert": "true", "enableRowLimit": "true"}`),
						DecryptedSecureJSONData: map[string]string{},
					},
				},
				wantSettings: Settings{
					Host:               "test",
					Port:               443,
					Path:               "custom-path",
					InsecureSkipVerify: true,
					TlsClientAuth:      true,
					TlsAuthWithCACert:  true,
					ConnMaxLifetime:    5,
					DialTimeout:        10,
					MaxIdleConns:       25,
					MaxOpenConns:       50,
					QueryTimeout:       60,
					ProxyOptions:          nil,
					EnableRowLimit:        true,
					RowLimit:              1000000,
					EnableSchemaCache:     true,
					SchemaCacheTTLSeconds: 60,
				},
				wantErr: nil,
				testCtx: ctx,
			},
			{
				name: "should parse v3 config fields into new fields",
				args: args{
					config: backend.DataSourceInstanceSettings{
						JSONData:                []byte(`{"server": "test", "port": 443, "timeout": "10", "enableRowLimit": true}`),
						DecryptedSecureJSONData: map[string]string{},
					},
				},
				wantSettings: Settings{
					Host:            "test",
					Port:            443,
					ConnMaxLifetime: 5,
					DialTimeout:     10,
					MaxIdleConns:    25,
					MaxOpenConns:    50,
					QueryTimeout:          60,
					RowLimit:              1000000,
					EnableRowLimit:        true,
					EnableSchemaCache:     true,
					SchemaCacheTTLSeconds: 60,
				},
				wantErr: nil,
				testCtx: ctx,
			},
			{
				name: "should disable row limit",
				args: args{
					config: backend.DataSourceInstanceSettings{
						UID: "ds-uid",
						JSONData: []byte(`{
							"host": "foo", "port": 443,
							"path": "custom-path", "protocol": "http",
							"username": "baz",
							"defaultDatabase":"example", "tlsSkipVerify": true, "tlsAuth" : true,
							"tlsAuthWithCACert": true, "dialTimeout": "10", "enableSecureSocksProxy": true,
							"httpHeaders": [{ "name": " test-plain-1 ", "value": "value-1", "secure": false }],
							"forwardGrafanaHeaders": true,
							"enableRowLimit": false
						}`),
						DecryptedSecureJSONData: map[string]string{
							"password":  "bar",
							"tlsCACert": "caCert", "tlsClientCert": "clientCert", "tlsClientKey": "clientKey",
							"secureSocksProxyPassword":          "test",
							"secureHttpHeaders. test-secure-2 ": "value-2",
							"secureHttpHeaders.test-secure-3":   "value-3",
						},
					},
				},
				wantSettings: Settings{
					Host:               "foo",
					Port:               443,
					Path:               "custom-path",
					Protocol:           clickhouse.HTTP.String(),
					Username:           "baz",
					DefaultDatabase:    "example",
					InsecureSkipVerify: true,
					TlsClientAuth:      true,
					TlsAuthWithCACert:  true,
					Password:           "bar",
					TlsCACert:          "caCert",
					TlsClientCert:      "clientCert",
					TlsClientKey:       "clientKey",
					ConnMaxLifetime:    5,
					DialTimeout:        10,
					MaxIdleConns:       25,
					MaxOpenConns:       50,
					QueryTimeout:       60,
					HttpHeaders: map[string]string{
						"test-plain-1":  "value-1",
						"test-secure-2": "value-2",
						"test-secure-3": "value-3",
					},
					ForwardGrafanaHeaders: true,
					ProxyOptions: &proxy.Options{
						Enabled: true,
						Auth: &proxy.AuthOptions{
							Username: "ds-uid",
							Password: "test",
						},
						Timeouts: &proxy.TimeoutOptions{
							Timeout:   10 * time.Second,
							KeepAlive: proxy.DefaultTimeoutOptions.KeepAlive,
						},
					},
					EnableRowLimit:        false,
					EnableSchemaCache:     true,
					SchemaCacheTTLSeconds: 60,
				},
				wantErr: nil,
				testCtx: ctx,
			},
			{
				name: "should accept numeric dialTimeout and queryTimeout values",
				args: args{
					config: backend.DataSourceInstanceSettings{
						JSONData:                []byte(`{"host": "test", "port": 443, "dialTimeout": 15, "queryTimeout": 120}`),
						DecryptedSecureJSONData: map[string]string{},
					},
				},
				wantSettings: Settings{
					Host:            "test",
					Port:            443,
					ConnMaxLifetime: 5,
					DialTimeout:     15,
					MaxIdleConns:    25,
					MaxOpenConns:    50,
					QueryTimeout:          120,
					EnableRowLimit:        false,
					EnableSchemaCache:     true,
					SchemaCacheTTLSeconds: 60,
				},
				wantErr: nil,
				testCtx: ctx,
			},
			{
				name: "should accept numeric timeout value (v3 deprecated field)",
				args: args{
					config: backend.DataSourceInstanceSettings{
						JSONData:                []byte(`{"server": "test", "port": 443, "timeout": 25}`),
						DecryptedSecureJSONData: map[string]string{},
					},
				},
				wantSettings: Settings{
					Host:            "test",
					Port:            443,
					ConnMaxLifetime: 5,
					DialTimeout:     25,
					MaxIdleConns:    25,
					MaxOpenConns:    50,
					QueryTimeout:          60,
					EnableRowLimit:        false,
					EnableSchemaCache:     true,
					SchemaCacheTTLSeconds: 60,
				},
				wantErr: nil,
				testCtx: ctx,
			},
			{
				name: "should trim whitespace from host",
				args: args{
					config: backend.DataSourceInstanceSettings{
						JSONData:                []byte(`{"host": "  ch.example.com  ", "port": 443}`),
						DecryptedSecureJSONData: map[string]string{},
					},
				},
				wantSettings: Settings{
					Host:                  "ch.example.com",
					Port:                  443,
					ConnMaxLifetime:       5,
					DialTimeout:           10,
					MaxIdleConns:          25,
					MaxOpenConns:          50,
					QueryTimeout:          60,
					EnableSchemaCache:     true,
					SchemaCacheTTLSeconds: 60,
				},
				wantErr: nil,
				testCtx: ctx,
			},
			{
				name: "should trim whitespace from v3 server field",
				args: args{
					config: backend.DataSourceInstanceSettings{
						JSONData:                []byte(`{"server": "  ch.example.com  ", "port": 443}`),
						DecryptedSecureJSONData: map[string]string{},
					},
				},
				wantSettings: Settings{
					Host:                  "ch.example.com",
					Port:                  443,
					ConnMaxLifetime:       5,
					DialTimeout:           10,
					MaxIdleConns:          25,
					MaxOpenConns:          50,
					QueryTimeout:          60,
					EnableSchemaCache:     true,
					SchemaCacheTTLSeconds: 60,
				},
				wantErr: nil,
				testCtx: ctx,
			},
		}
		for _, tt := range tests {
			t.Run(tt.name, func(t *testing.T) {
				gotSettings, err := LoadSettings(tt.testCtx, tt.args.config)
				assert.Equal(t, tt.wantErr, err)
				if !reflect.DeepEqual(gotSettings, tt.wantSettings) {
					t.Errorf("LoadSettings() = %v, want %v", gotSettings, tt.wantSettings)
				}
			})
		}
	})
	t.Run("should capture invalid settings", func(t *testing.T) {
		ctx := context.Background()
		ctx = sdkconfig.WithGrafanaConfig(ctx, sdkconfig.NewGrafanaCfg(map[string]string{
			"GF_SQL_ROW_LIMIT":                         "1000000",
			"GF_SQL_MAX_OPEN_CONNS_DEFAULT":            "10",
			"GF_SQL_MAX_IDLE_CONNS_DEFAULT":            "10",
			"GF_SQL_MAX_CONN_LIFETIME_SECONDS_DEFAULT": "60",
		}))

		tests := []struct {
			jsonData    string
			password    string
			wantErr     error
			description string
		}{
			{jsonData: `{ "host": "", "port": 443 }`, password: "", wantErr: ErrorMessageInvalidHost, description: "should capture empty server name"},
			{jsonData: `{ "host": "   ", "port": 443 }`, password: "", wantErr: ErrorMessageInvalidHost, description: "should capture whitespace-only server name"},
			{jsonData: `{ "host": "foo" }`, password: "", wantErr: ErrorMessageInvalidPort, description: "should capture nil port"},
			{jsonData: `  "host": "foo", "port": 443, "username" : "foo" }`, password: "", wantErr: ErrorMessageInvalidJSON, description: "should capture invalid json"},
		}
		for i, tc := range tests {
			t.Run(fmt.Sprintf("[%v/%v] %s", i+1, len(tests), tc.description), func(t *testing.T) {
				_, err := LoadSettings(ctx, backend.DataSourceInstanceSettings{
					JSONData:                []byte(tc.jsonData),
					DecryptedSecureJSONData: map[string]string{"password": tc.password},
				})
				if !errors.Is(err, tc.wantErr) {
					t.Errorf("%s not captured. %s", tc.wantErr, err.Error())
				}
			})
		}
	})

	t.Run("should parse rowCapacityHint", func(t *testing.T) {
		ctx := context.Background()
		tests := []struct {
			description string
			jsonData    string
			want        int64
		}{
			{description: "absent defaults to 0", jsonData: `{"host": "foo", "port": 443}`, want: 0},
			{description: "numeric value", jsonData: `{"host": "foo", "port": 443, "rowCapacityHint": 50000}`, want: 50000},
			{description: "string value", jsonData: `{"host": "foo", "port": 443, "rowCapacityHint": "50000"}`, want: 50000},
			{description: "negative clamps to 0", jsonData: `{"host": "foo", "port": 443, "rowCapacityHint": -1}`, want: 0},
			{description: "invalid string defaults to 0", jsonData: `{"host": "foo", "port": 443, "rowCapacityHint": "abc"}`, want: 0},
			{description: "at the maximum passes through", jsonData: `{"host": "foo", "port": 443, "rowCapacityHint": 1000000}`, want: 1000000},
			{description: "above the maximum clamps to the maximum", jsonData: `{"host": "foo", "port": 443, "rowCapacityHint": 9000000000}`, want: 1000000},
		}
		for _, tc := range tests {
			t.Run(tc.description, func(t *testing.T) {
				got, err := LoadSettings(ctx, backend.DataSourceInstanceSettings{
					JSONData:                []byte(tc.jsonData),
					DecryptedSecureJSONData: map[string]string{},
				})
				assert.NoError(t, err)
				assert.Equal(t, tc.want, got.RowCapacityHint)
			})
		}
	})
}

func TestLoadSettingsOAuthPassThru(t *testing.T) {
	ctx := context.Background()

	t.Run("should parse oauthPassThru as bool", func(t *testing.T) {
		settings, err := LoadSettings(ctx, backend.DataSourceInstanceSettings{
			JSONData:                []byte(`{"host": "test", "port": 443, "oauthPassThru": true}`),
			DecryptedSecureJSONData: map[string]string{},
		})
		assert.NoError(t, err)
		assert.True(t, settings.OAuthPassThru)
	})

	t.Run("should parse oauthPassThru as string", func(t *testing.T) {
		settings, err := LoadSettings(ctx, backend.DataSourceInstanceSettings{
			JSONData:                []byte(`{"host": "test", "port": 443, "oauthPassThru": "true"}`),
			DecryptedSecureJSONData: map[string]string{},
		})
		assert.NoError(t, err)
		assert.True(t, settings.OAuthPassThru)
	})

	t.Run("should default oauthPassThru to false", func(t *testing.T) {
		settings, err := LoadSettings(ctx, backend.DataSourceInstanceSettings{
			JSONData:                []byte(`{"host": "test", "port": 443}`),
			DecryptedSecureJSONData: map[string]string{},
		})
		assert.NoError(t, err)
		assert.False(t, settings.OAuthPassThru)
	})
}

func TestLoadSettingsOAuthPassThruAllowFallback(t *testing.T) {
	ctx := context.Background()

	t.Run("should parse oauthPassThruAllowFallback as bool", func(t *testing.T) {
		settings, err := LoadSettings(ctx, backend.DataSourceInstanceSettings{
			JSONData:                []byte(`{"host": "test", "port": 443, "oauthPassThruAllowFallback": true}`),
			DecryptedSecureJSONData: map[string]string{},
		})
		assert.NoError(t, err)
		assert.True(t, settings.OAuthPassThruAllowFallback)
	})

	t.Run("should parse oauthPassThruAllowFallback as string", func(t *testing.T) {
		settings, err := LoadSettings(ctx, backend.DataSourceInstanceSettings{
			JSONData:                []byte(`{"host": "test", "port": 443, "oauthPassThruAllowFallback": "true"}`),
			DecryptedSecureJSONData: map[string]string{},
		})
		assert.NoError(t, err)
		assert.True(t, settings.OAuthPassThruAllowFallback)
	})

	t.Run("should default oauthPassThruAllowFallback to false", func(t *testing.T) {
		settings, err := LoadSettings(ctx, backend.DataSourceInstanceSettings{
			JSONData:                []byte(`{"host": "test", "port": 443}`),
			DecryptedSecureJSONData: map[string]string{},
		})
		assert.NoError(t, err)
		assert.False(t, settings.OAuthPassThruAllowFallback)
	})
}

func TestLoadSettingsTimeouts(t *testing.T) {
	ctx := context.Background()
	tests := []struct {
		description string
		jsonData    string
		wantDial    int
		wantQuery   int
		wantErr     bool
	}{
		{description: "absent keys use the defaults", jsonData: `{"host": "test", "port": 9000}`, wantDial: 10, wantQuery: 60},
		{description: "empty strings use the defaults", jsonData: `{"host": "test", "port": 9000, "dialTimeout": "", "queryTimeout": " "}`, wantDial: 10, wantQuery: 60},
		{description: "numbers", jsonData: `{"host": "test", "port": 9000, "dialTimeout": 15, "queryTimeout": 120}`, wantDial: 15, wantQuery: 120},
		{description: "numeric strings", jsonData: `{"host": "test", "port": 9000, "dialTimeout": "15", "queryTimeout": "120"}`, wantDial: 15, wantQuery: 120},
		{description: "legacy timeout sets dialTimeout", jsonData: `{"host": "test", "port": 9000, "timeout": 25}`, wantDial: 25, wantQuery: 60},
		{description: "dialTimeout wins over legacy timeout", jsonData: `{"host": "test", "port": 9000, "timeout": 25, "dialTimeout": 15}`, wantDial: 15, wantQuery: 60},
		{description: "empty dialTimeout falls back to legacy timeout", jsonData: `{"host": "test", "port": 9000, "timeout": "25", "dialTimeout": ""}`, wantDial: 25, wantQuery: 60},
		{description: "decimal number is rejected", jsonData: `{"host": "test", "port": 9000, "dialTimeout": 10.5}`, wantErr: true},
		{description: "decimal string is rejected", jsonData: `{"host": "test", "port": 9000, "queryTimeout": "60.7"}`, wantErr: true},
		{description: "decimal legacy timeout is rejected", jsonData: `{"host": "test", "port": 9000, "timeout": 2.5}`, wantErr: true},
		{description: "non-numeric string is rejected", jsonData: `{"host": "test", "port": 9000, "queryTimeout": "soon"}`, wantErr: true},
	}
	for _, tc := range tests {
		t.Run(tc.description, func(t *testing.T) {
			got, err := LoadSettings(ctx, backend.DataSourceInstanceSettings{
				JSONData:                []byte(tc.jsonData),
				DecryptedSecureJSONData: map[string]string{},
			})
			if tc.wantErr {
				assert.Error(t, err)
				assert.True(t, backend.IsDownstreamError(err))
				return
			}
			assert.NoError(t, err)
			assert.Equal(t, tc.wantDial, got.DialTimeout)
			assert.Equal(t, tc.wantQuery, got.QueryTimeout)
		})
	}
}

func TestLoadSettingsConnectionPool(t *testing.T) {
	ctx := context.Background()
	tests := []struct {
		description  string
		jsonData     string
		wantLifetime int
		wantIdle     int
		wantOpen     int
		wantErr      bool
	}{
		{description: "absent keys use the defaults", jsonData: `{"host": "test", "port": 9000}`, wantLifetime: 5, wantIdle: 25, wantOpen: 50},
		{description: "empty strings use the defaults", jsonData: `{"host": "test", "port": 9000, "connMaxLifetime": "", "maxIdleConns": " ", "maxOpenConns": ""}`, wantLifetime: 5, wantIdle: 25, wantOpen: 50},
		{description: "numbers", jsonData: `{"host": "test", "port": 9000, "connMaxLifetime": 60, "maxIdleConns": 2, "maxOpenConns": 5}`, wantLifetime: 60, wantIdle: 2, wantOpen: 5},
		{description: "numeric strings", jsonData: `{"host": "test", "port": 9000, "connMaxLifetime": "60", "maxIdleConns": "2", "maxOpenConns": "5"}`, wantLifetime: 60, wantIdle: 2, wantOpen: 5},
		{description: "zero is kept", jsonData: `{"host": "test", "port": 9000, "connMaxLifetime": 0, "maxIdleConns": "0", "maxOpenConns": 0}`},
		{description: "negative is kept", jsonData: `{"host": "test", "port": 9000, "connMaxLifetime": -1, "maxIdleConns": "-1", "maxOpenConns": -1}`, wantLifetime: -1, wantIdle: -1, wantOpen: -1},
		{description: "decimal string is rejected", jsonData: `{"host": "test", "port": 9000, "connMaxLifetime": "1.5"}`, wantErr: true},
		{description: "exponent string is rejected", jsonData: `{"host": "test", "port": 9000, "maxIdleConns": "1e1"}`, wantErr: true},
		{description: "decimal number is rejected", jsonData: `{"host": "test", "port": 9000, "maxOpenConns": 0.5}`, wantErr: true},
		{description: "huge number is rejected", jsonData: `{"host": "test", "port": 9000, "maxOpenConns": 1e300}`, wantErr: true},
		{description: "Inf string is rejected", jsonData: `{"host": "test", "port": 9000, "maxOpenConns": "Inf"}`, wantErr: true},
		{description: "NaN string is rejected", jsonData: `{"host": "test", "port": 9000, "maxOpenConns": "NaN"}`, wantErr: true},
		{description: "non-numeric string is rejected", jsonData: `{"host": "test", "port": 9000, "maxOpenConns": "five"}`, wantErr: true},
		{description: "unexpected type is rejected", jsonData: `{"host": "test", "port": 9000, "maxOpenConns": true}`, wantErr: true},
	}
	for _, tc := range tests {
		t.Run(tc.description, func(t *testing.T) {
			got, err := LoadSettings(ctx, backend.DataSourceInstanceSettings{
				JSONData:                []byte(tc.jsonData),
				DecryptedSecureJSONData: map[string]string{},
			})
			if tc.wantErr {
				assert.Error(t, err)
				assert.True(t, backend.IsDownstreamError(err))
				return
			}
			assert.NoError(t, err)
			assert.Equal(t, tc.wantLifetime, got.ConnMaxLifetime)
			assert.Equal(t, tc.wantIdle, got.MaxIdleConns)
			assert.Equal(t, tc.wantOpen, got.MaxOpenConns)
		})
	}
}

// TestLoadSettingsSetsEveryField fails when a Settings field has no parsing
// branch or no key in this fixture: no field may equal its no-keys value.
func TestLoadSettingsSetsEveryField(t *testing.T) {
	ctx := sdkconfig.WithGrafanaConfig(context.Background(), sdkconfig.NewGrafanaCfg(map[string]string{
		"GF_SQL_ROW_LIMIT":                         "1000000",
		"GF_SQL_MAX_OPEN_CONNS_DEFAULT":            "10",
		"GF_SQL_MAX_IDLE_CONNS_DEFAULT":            "10",
		"GF_SQL_MAX_CONN_LIFETIME_SECONDS_DEFAULT": "60",
	}))
	none, err := LoadSettings(ctx, backend.DataSourceInstanceSettings{
		JSONData:                []byte(`{"host": "test", "port": 9000}`),
		DecryptedSecureJSONData: map[string]string{},
	})
	if err != nil {
		t.Fatalf("LoadSettings() with no optional keys: %v", err)
	}
	every, err := LoadSettings(ctx, backend.DataSourceInstanceSettings{
		UID: "ds-uid",
		JSONData: []byte(`{
			"host": "foo", "port": 443, "protocol": "http", "secure": true, "path": "custom-path",
			"tlsSkipVerify": true, "tlsAuth": true, "tlsAuthWithCACert": true,
			"username": "baz", "defaultDatabase": "example",
			"connMaxLifetime": 60, "dialTimeout": "20", "queryTimeout": "120", "maxIdleConns": 2, "maxOpenConns": 3,
			"httpHeaders": [{ "name": "x-plain", "value": "value-1", "secure": false }],
			"forwardGrafanaHeaders": true, "oauthPassThru": true, "oauthPassThruAllowFallback": true,
			"customSettings": [{ "setting": "max_execution_time", "value": "10" }],
			"enableSecureSocksProxy": true, "enableRowLimit": true, "rowCapacityHint": 50000,
			"enableSchemaCache": false, "schemaCacheTTLSeconds": 120,
			"configMode": "single-table", "signalType": "logs",
			"logs": {
				"attributeColumns": ["JsonBody"], "attributeColumnExclusions": ["JsonBody.client"],
				"defaultDatabase": "otel", "defaultTable": "otel_logs"
			}
		}`),
		DecryptedSecureJSONData: map[string]string{
			"password":                 "bar",
			"tlsCACert":                "caCert",
			"tlsClientCert":            "clientCert",
			"tlsClientKey":             "clientKey",
			"secureSocksProxyPassword": "proxy-secret",
		},
	})
	if err != nil {
		t.Fatalf("LoadSettings() with every key: %v", err)
	}
	everyValue, noneValue := reflect.ValueOf(every), reflect.ValueOf(none)
	for i := 0; i < everyValue.NumField(); i++ {
		name := everyValue.Type().Field(i).Name
		if reflect.DeepEqual(everyValue.Field(i).Interface(), noneValue.Field(i).Interface()) {
			t.Errorf("Settings.%s = %v with every key set, the same as with none: add its key to this fixture or a parsing branch to LoadSettings", name, everyValue.Field(i).Interface())
		}
	}
}

func TestLoadSettingsSingleSource(t *testing.T) {
	table := func(database, name string) *SingleSource {
		return &SingleSource{Database: database, Tables: []SourceTable{{Name: name, Required: true}}}
	}
	tests := []struct {
		name     string
		jsonData string
		want     *SingleSource
		wantErr  string
	}{
		{
			name:     "logs table and database",
			jsonData: `"configMode": "single-table", "signalType": "logs", "logs": { "defaultDatabase": "otel", "defaultTable": "otel_logs" }`,
			want:     table("otel", "otel_logs"),
		},
		{
			name:     "traces table and database",
			jsonData: `"configMode": "single-table", "signalType": "traces", "traces": { "defaultDatabase": "otel", "defaultTable": "otel_traces" }`,
			want:     table("otel", "otel_traces"),
		},
		{
			name:     "falls back to the default database and table of the data source",
			jsonData: `"configMode": "single-table", "signalType": "logs", "defaultDatabase": "otel", "defaultTable": "otel_logs", "logs": {}`,
			want:     table("otel", "otel_logs"),
		},
		{
			name:     "falls back to the database named default",
			jsonData: `"configMode": "single-table", "signalType": "traces", "traces": { "defaultTable": "otel_traces" }`,
			want:     table("default", "otel_traces"),
		},
		{
			name:     "a signal type without a configuration mode is single source",
			jsonData: `"signalType": "logs", "logs": { "defaultDatabase": "otel", "defaultTable": "otel_logs" }`,
			want:     table("otel", "otel_logs"),
		},
		{
			name:     "all databases mode keeps its defaults out of the check",
			jsonData: `"configMode": "classic", "signalType": "logs", "logs": { "defaultDatabase": "otel", "defaultTable": "otel_logs" }`,
		},
		{
			name:     "no table set",
			jsonData: `"configMode": "single-table", "signalType": "logs", "logs": { "defaultDatabase": "otel" }`,
		},
		{
			name:     "another signal type",
			jsonData: `"configMode": "single-table", "signalType": "profiles", "profiles": { "defaultTable": "otel_profiles" }`,
		},
		{
			name:     "a malformed section is ignored",
			jsonData: `"configMode": "single-table", "signalType": "logs", "logs": "otel_logs"`,
		},
		{
			name:     "a configuration mode that is not a string",
			jsonData: `"configMode": 1, "signalType": "logs", "logs": { "defaultTable": "otel_logs" }`,
			wantErr:  "could not parse configMode value: expected a string, got float64",
		},
		{
			name:     "a signal type that is not a string",
			jsonData: `"configMode": "single-table", "signalType": true`,
			wantErr:  "could not parse signalType value: expected a string, got bool",
		},
		{
			name:     "a default database that is not a string",
			jsonData: `"configMode": "single-table", "signalType": "logs", "logs": { "defaultDatabase": 7, "defaultTable": "otel_logs" }`,
			wantErr:  "logs settings: could not parse defaultDatabase value: expected a string, got float64",
		},
		{
			name:     "a default table that is not a string",
			jsonData: `"configMode": "single-table", "signalType": "traces", "traces": { "defaultTable": 2026 }`,
			wantErr:  "traces settings: could not parse defaultTable value: expected a string, got float64",
		},
		{
			name:     "a data source default table that is not a string",
			jsonData: `"configMode": "single-table", "signalType": "logs", "defaultTable": ["otel_logs"], "logs": {}`,
			wantErr:  "could not parse defaultTable value: expected a string, got []interface {}",
		},
		{
			name:     "all databases mode reads no signal settings",
			jsonData: `"configMode": "classic", "signalType": "logs", "logs": { "defaultTable": 2026 }`,
		},
		{
			name:     "metric tables with the exporter default names, none of them required",
			jsonData: `"configMode": "single-table", "signalType": "metrics", "metrics": { "defaultDatabase": "otel" }`,
			want: &SingleSource{Database: "otel", Tables: []SourceTable{
				{Name: "otel_metrics_gauge"},
				{Name: "otel_metrics_sum"},
				{Name: "otel_metrics_histogram"},
				{Name: "otel_metrics_exp_histogram"},
				{Name: "otel_metrics_exponential_histogram"},
				{Name: "otel_metrics_summary"},
			}},
		},
		{
			name: "metric table names set in the settings are required",
			jsonData: `"configMode": "single-table", "signalType": "metrics", "defaultDatabase": "otel",
				"metrics": { "gaugeTable": " gauges ", "sumTable": "otel_metrics_sum", "exponentialHistogramTable": "exp_histograms", "summaryTable": " " }`,
			want: &SingleSource{Database: "otel", Tables: []SourceTable{
				{Name: "gauges", Required: true},
				{Name: "otel_metrics_sum"},
				{Name: "otel_metrics_histogram"},
				{Name: "exp_histograms", Required: true},
				{Name: "otel_metrics_summary"},
			}},
		},
		{
			name:     "metrics fall back to the database named default",
			jsonData: `"signalType": "metrics", "metrics": { "histogramTable": "histograms" }`,
			want: &SingleSource{Database: "default", Tables: []SourceTable{
				{Name: "otel_metrics_gauge"},
				{Name: "otel_metrics_sum"},
				{Name: "histograms", Required: true},
				{Name: "otel_metrics_exp_histogram"},
				{Name: "otel_metrics_exponential_histogram"},
				{Name: "otel_metrics_summary"},
			}},
		},
		{
			name:     "a metrics database that is not a string",
			jsonData: `"configMode": "single-table", "signalType": "metrics", "metrics": { "defaultDatabase": false }`,
			wantErr:  "metrics settings: could not parse defaultDatabase value: expected a string, got bool",
		},
		{
			name:     "a metric table name that is not a string",
			jsonData: `"configMode": "single-table", "signalType": "metrics", "metrics": { "summaryTable": 1 }`,
			wantErr:  "metrics settings: could not parse summaryTable value: expected a string, got float64",
		},
		{
			name:     "all databases mode reads no metrics settings",
			jsonData: `"configMode": "classic", "signalType": "metrics", "metrics": { "gaugeTable": 1 }`,
		},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			settings, err := LoadSettings(context.Background(), backend.DataSourceInstanceSettings{
				JSONData: []byte(fmt.Sprintf(`{ "host": "test", "port": 9000, %s }`, tt.jsonData)),
			})
			if tt.wantErr != "" {
				assert.EqualError(t, err, tt.wantErr)
				return
			}
			assert.NoError(t, err)
			assert.Equal(t, tt.want, settings.SingleSource)
		})
	}
}

func TestLoadSettingsNonPositiveTimeouts(t *testing.T) {
	ctx := context.Background()
	tests := []struct {
		description string
		jsonData    string
		wantDial    int
		wantQuery   int
	}{
		{description: "zero dialTimeout uses the default", jsonData: `{"host": "test", "port": 9000, "dialTimeout": 0}`, wantDial: 10, wantQuery: 60},
		{description: "negative dialTimeout uses the default", jsonData: `{"host": "test", "port": 9000, "dialTimeout": "-5"}`, wantDial: 10, wantQuery: 60},
		{description: "zero queryTimeout is kept as no timeout", jsonData: `{"host": "test", "port": 9000, "queryTimeout": 0}`, wantDial: 10, wantQuery: 0},
		{description: "negative queryTimeout uses the default", jsonData: `{"host": "test", "port": 9000, "queryTimeout": -1}`, wantDial: 10, wantQuery: 60},
	}
	for _, tc := range tests {
		t.Run(tc.description, func(t *testing.T) {
			got, err := LoadSettings(ctx, backend.DataSourceInstanceSettings{
				JSONData:                []byte(tc.jsonData),
				DecryptedSecureJSONData: map[string]string{},
			})
			assert.NoError(t, err)
			assert.Equal(t, tc.wantDial, got.DialTimeout)
			assert.Equal(t, tc.wantQuery, got.QueryTimeout)
		})
	}
}

func TestLoadSettingsCustomSettingsScalarValues(t *testing.T) {
	got, err := LoadSettings(context.Background(), backend.DataSourceInstanceSettings{
		JSONData: []byte(`{"host": "test", "port": 9000, "customSettings": [
			{"setting": "max_threads", "value": 4},
			{"setting": "max_memory_usage", "value": 10000000000},
			{"setting": "use_query_cache", "value": true},
			{"setting": "max_execution_time", "value": "30"}
		]}`),
		DecryptedSecureJSONData: map[string]string{},
	})
	assert.NoError(t, err)
	assert.Equal(t, []CustomSetting{
		{Setting: "max_threads", Value: "4"},
		{Setting: "max_memory_usage", Value: "10000000000"},
		{Setting: "use_query_cache", Value: "true"},
		{Setting: "max_execution_time", Value: "30"},
	}, got.CustomSettings)
}

// TestLoadSettingsWrongTypesDoNotPanic checks that a jsonData value of an
// unexpected JSON type, as a hand-written provisioning file can produce, is a
// downstream error instead of a panic.
func TestLoadSettingsWrongTypesDoNotPanic(t *testing.T) {
	tests := []struct {
		description string
		jsonData    string
	}{
		{description: "numeric host", jsonData: `{"host": 1, "port": 9000}`},
		{description: "numeric legacy server", jsonData: `{"server": 1, "port": 9000}`},
		{description: "boolean port", jsonData: `{"host": "test", "port": true}`},
		{description: "numeric protocol", jsonData: `{"host": "test", "port": 9000, "protocol": 1}`},
		{description: "numeric path", jsonData: `{"host": "test", "port": 9000, "path": 1}`},
		{description: "numeric username", jsonData: `{"host": "test", "port": 9000, "username": 123}`},
		{description: "numeric defaultDatabase", jsonData: `{"host": "test", "port": 9000, "defaultDatabase": 1}`},
		{description: "numeric secure", jsonData: `{"host": "test", "port": 9000, "secure": 1}`},
		{description: "numeric tlsSkipVerify", jsonData: `{"host": "test", "port": 9000, "tlsSkipVerify": 1}`},
		{description: "numeric oauthPassThru", jsonData: `{"host": "test", "port": 9000, "oauthPassThru": 1}`},
		{description: "numeric enableRowLimit", jsonData: `{"host": "test", "port": 9000, "enableRowLimit": 1}`},
		{description: "non-boolean enableRowLimit string", jsonData: `{"host": "test", "port": 9000, "enableRowLimit": "yes"}`},
		{description: "customSettings is not a list", jsonData: `{"host": "test", "port": 9000, "customSettings": "max_threads=4"}`},
		{description: "customSettings item is not an object", jsonData: `{"host": "test", "port": 9000, "customSettings": ["max_threads"]}`},
		{description: "customSettings item has no setting", jsonData: `{"host": "test", "port": 9000, "customSettings": [{"value": "4"}]}`},
		{description: "customSettings value is an object", jsonData: `{"host": "test", "port": 9000, "customSettings": [{"setting": "max_threads", "value": {}}]}`},
	}
	for _, tc := range tests {
		t.Run(tc.description, func(t *testing.T) {
			assert.NotPanics(t, func() {
				_, err := LoadSettings(context.Background(), backend.DataSourceInstanceSettings{
					JSONData:                []byte(tc.jsonData),
					DecryptedSecureJSONData: map[string]string{},
				})
				assert.Error(t, err)
				assert.True(t, backend.IsDownstreamError(err))
			})
		})
	}
}

func TestLoadSettingsHttpHeadersWrongTypeDoesNotPanic(t *testing.T) {
	assert.NotPanics(t, func() {
		got, err := LoadSettings(context.Background(), backend.DataSourceInstanceSettings{
			JSONData:                []byte(`{"host": "test", "port": 8123, "protocol": "http", "httpHeaders": "X-Foo: bar"}`),
			DecryptedSecureJSONData: map[string]string{},
		})
		assert.NoError(t, err)
		assert.Empty(t, got.HttpHeaders)
	})
}

func TestLoadSettingsStringPort(t *testing.T) {
	tests := []struct {
		description string
		port        string
		want        int64
	}{
		{description: "plain", port: "9000", want: 9000},
		{description: "leading zero is decimal, not octal", port: "09000", want: 9000},
		{description: "leading zeros stay decimal", port: "010", want: 10},
		{description: "surrounding whitespace", port: " 8443 ", want: 8443},
	}
	for _, tt := range tests {
		t.Run(tt.description, func(t *testing.T) {
			got, err := LoadSettings(context.Background(), backend.DataSourceInstanceSettings{
				JSONData: []byte(`{"host": "foo", "port": "` + tt.port + `"}`),
			})
			if !assert.NoError(t, err) {
				return
			}
			assert.Equal(t, tt.want, got.Port)
		})
	}
}
