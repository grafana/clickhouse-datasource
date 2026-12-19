//go:build integration
// +build integration

package plugin

import (
	"context"
	"crypto/tls"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"math/big"
	"net"
	"net/http"
	"os"
	"path"
	"reflect"
	"strconv"
	"strings"
	"testing"
	"time"

	clickhouse_sql "github.com/ClickHouse/clickhouse-go/v2"
	"github.com/moby/moby/api/types/container"
	"github.com/docker/go-units"
	"github.com/elazarl/goproxy"
	"github.com/grafana/clickhouse-datasource/pkg/converters"
	"github.com/grafana/grafana-plugin-sdk-go/backend"
	sdkconfig "github.com/grafana/grafana-plugin-sdk-go/config"
	"github.com/grafana/grafana-plugin-sdk-go/data"
	"github.com/grafana/grafana-plugin-sdk-go/data/sqlutil"
	"github.com/shopspring/decimal"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"github.com/testcontainers/testcontainers-go"
	"github.com/testcontainers/testcontainers-go/wait"
)

const defaultClickHouseVersion = "latest"

func GetClickHouseTestVersion() string {
	return GetEnv("CLICKHOUSE_VERSION", defaultClickHouseVersion)
}

func GetEnv(key, fallback string) string {
	if value, ok := os.LookupEnv(key); ok {
		return value
	}
	return fallback
}

func TestMain(m *testing.M) {
	useDocker := strings.ToLower(getEnv("CLICKHOUSE_USE_DOCKER", "true"))
	if useDocker == "false" {
		fmt.Printf("Using external ClickHouse for IT tests -  %s:%s\n",
			getEnv("CLICKHOUSE_PORT", "9000"), getEnv("CLICKHOUSE_HOST", "localhost"))
		os.Exit(m.Run())
	}
	// create a ClickHouse container
	ctx := context.Background()
	// attempt use docker for CI
	provider, err := testcontainers.ProviderDocker.GetProvider()
	if err != nil {
		fmt.Printf("Docker is not running and no clickhouse connections details were provided. Skipping IT tests: %s\n", err)
		os.Exit(0)
	}
	err = provider.Health(ctx)
	if err != nil {
		fmt.Printf("Docker is not running and no clickhouse connections details were provided. Skipping IT tests: %s\n", err)
		os.Exit(0)
	}
	chVersion := GetClickHouseTestVersion()
	fmt.Printf("Using Docker for IT tests with ClickHouse %s\n", chVersion)
	cwd, err := os.Getwd()
	if err != nil {
		// can't test without container
		panic(err)
	}

	customHostPath := "../../config/custom.xml"
	adminHostPath := "../../config/admin.xml"

	req := testcontainers.ContainerRequest{
		Env: map[string]string{
			"CLICKHOUSE_SKIP_USER_SETUP": "1", // added because of https://github.com/ClickHouse/ClickHouse/commit/65435a3db7214261b793acfb69388567b4c8c9b3
			"TZ":                         time.Local.String(),
		},
		ExposedPorts: []string{"9000/tcp", "8123/tcp"},
		Files: []testcontainers.ContainerFile{
			{
				ContainerFilePath: "/etc/clickhouse-server/config.d/custom.xml",
				FileMode:          0644,
				HostFilePath:      path.Join(cwd, customHostPath),
			},
			{
				ContainerFilePath: "/etc/clickhouse-server/users.d/admin.xml",
				FileMode:          0644,
				HostFilePath:      path.Join(cwd, adminHostPath),
			},
		},
		Image: fmt.Sprintf("clickhouse/clickhouse-server:%s", chVersion),
		Resources: container.Resources{
			Ulimits: []*units.Ulimit{
				{
					Name: "nofile",
					Hard: 262144,
					Soft: 262144,
				},
			},
		},
		WaitingFor: wait.ForLog("Ready for connections"),
	}
	clickhouseContainer, err := testcontainers.GenericContainer(ctx, testcontainers.GenericContainerRequest{
		ContainerRequest: req,
		Started:          true,
	})
	if err != nil {
		// can't test without container
		panic(err)
	}
	p, _ := clickhouseContainer.MappedPort(ctx, "9000")
	err = os.Setenv("CLICKHOUSE_PORT", p.Port())
	if err != nil {
		// Can't test without env setup.
		panic(err)
	}
	hp, _ := clickhouseContainer.MappedPort(ctx, "8123")
	err = os.Setenv("CLICKHOUSE_HTTP_PORT", hp.Port())
	if err != nil {
		// Can't test without env setup.
		panic(err)
	}
	err = os.Setenv("CLICKHOUSE_HOST", "localhost")
	if err != nil {
		// Can't test without env setup.
		panic(err)
	}
	defer clickhouseContainer.Terminate(ctx) //nolint
	os.Exit(m.Run())
}

func TestConnect(t *testing.T) {
	port := getEnv("CLICKHOUSE_PORT", "9000")
	host := getEnv("CLICKHOUSE_HOST", "localhost")
	username := getEnv("CLICKHOUSE_USERNAME", "default")
	password := getEnv("CLICKHOUSE_PASSWORD", "")
	ssl := getEnv("CLICKHOUSE_SSL", "false")
	queryTimeoutNumber := 3600
	queryTimeoutString := "3600"
	path := "custom-path"
	clickhouse := Clickhouse{}
	ctx := context.Background()
	ctx = backend.WithGrafanaConfig(ctx, backend.NewGrafanaCfg(map[string]string{
		"GF_SQL_ROW_LIMIT":                         "1000000",
		"GF_SQL_MAX_OPEN_CONNS_DEFAULT":            "10",
		"GF_SQL_MAX_IDLE_CONNS_DEFAULT":            "10",
		"GF_SQL_MAX_CONN_LIFETIME_SECONDS_DEFAULT": "60",
	}))
	t.Run("should not error when valid settings passed", func(t *testing.T) {
		secure := map[string]string{}
		secure["password"] = password
		settings := backend.DataSourceInstanceSettings{JSONData: []byte(fmt.Sprintf(`{ "server": "%s", "port": %s, "path": "%s", "username": "%s", "secure": %s, "queryTimeout": "%s"}`, host, port, path, username, ssl, queryTimeoutString)), DecryptedSecureJSONData: secure}
		_, err := clickhouse.Connect(ctx, settings, json.RawMessage{})
		assert.Equal(t, nil, err)
	})
	t.Run("should not error when valid settings passed - with query timeout as number", func(t *testing.T) {
		secure := map[string]string{}
		secure["password"] = password
		settings := backend.DataSourceInstanceSettings{JSONData: []byte(fmt.Sprintf(`{ "server": "%s", "port": %s, "username": "%s", "secure": %s, "queryTimeout": %d }`, host, port, username, ssl, queryTimeoutNumber)), DecryptedSecureJSONData: secure}
		_, err := clickhouse.Connect(ctx, settings, json.RawMessage{})
		assert.Equal(t, nil, err)
	})
	t.Run("should apply connection pool settings from jsonData", func(t *testing.T) {
		secure := map[string]string{}
		secure["password"] = password
		settings := backend.DataSourceInstanceSettings{JSONData: []byte(fmt.Sprintf(`{ "server": "%s", "port": %s, "username": "%s", "secure": %s, "maxOpenConns": 5, "maxIdleConns": "2", "connMaxLifetime": 60 }`, host, port, username, ssl)), DecryptedSecureJSONData: secure}
		db, err := clickhouse.Connect(ctx, settings, json.RawMessage{})
		assert.Equal(t, nil, err)
		assert.Equal(t, 5, db.Stats().MaxOpenConnections)
	})
}

func TestHTTPConnect(t *testing.T) {
	port := getEnv("CLICKHOUSE_HTTP_PORT", "8123")
	host := getEnv("CLICKHOUSE_HOST", "localhost")
	username := getEnv("CLICKHOUSE_USERNAME", "default")
	password := getEnv("CLICKHOUSE_PASSWORD", "")
	ssl := getEnv("CLICKHOUSE_SSL", "false")
	clickhouse := Clickhouse{}
	ctx := context.Background()
	ctx = backend.WithGrafanaConfig(ctx, backend.NewGrafanaCfg(map[string]string{
		"GF_SQL_ROW_LIMIT":                         "1000000",
		"GF_SQL_MAX_OPEN_CONNS_DEFAULT":            "10",
		"GF_SQL_MAX_IDLE_CONNS_DEFAULT":            "10",
		"GF_SQL_MAX_CONN_LIFETIME_SECONDS_DEFAULT": "60",
	}))
	t.Run("should not error when valid settings passed", func(t *testing.T) {
		secure := map[string]string{}
		secure["password"] = password
		settings := backend.DataSourceInstanceSettings{JSONData: []byte(fmt.Sprintf(`{ "server": "%s", "port": %s, "username": "%s", "secure": %s, "protocol": "http" }`, host, port, username, ssl)), DecryptedSecureJSONData: secure}
		_, err := clickhouse.Connect(ctx, settings, json.RawMessage{})
		assert.Equal(t, nil, err)
	})
}

func TestHTTPQueryResponseFormat(t *testing.T) {
	port := getEnv("CLICKHOUSE_HTTP_PORT", "8123")
	host := getEnv("CLICKHOUSE_HOST", "localhost")
	username := getEnv("CLICKHOUSE_USERNAME", "default")
	password := getEnv("CLICKHOUSE_PASSWORD", "")
	ssl := getEnv("CLICKHOUSE_SSL", "false")
	clickhouse := Clickhouse{}
	ctx := sdkconfig.WithGrafanaConfig(context.Background(), sdkconfig.NewGrafanaCfg(map[string]string{
		"GF_SQL_ROW_LIMIT":                         "1000000",
		"GF_SQL_MAX_OPEN_CONNS_DEFAULT":            "10",
		"GF_SQL_MAX_IDLE_CONNS_DEFAULT":            "10",
		"GF_SQL_MAX_CONN_LIFETIME_SECONDS_DEFAULT": "60",
	}))
	settings := backend.DataSourceInstanceSettings{JSONData: []byte(fmt.Sprintf(`{ "server": "%s", "port": %s, "username": "%s", "secure": %s, "protocol": "http" }`, host, port, username, ssl)), DecryptedSecureJSONData: map[string]string{"password": password}}
	db, err := clickhouse.Connect(ctx, settings, json.RawMessage{})
	require.NoError(t, err)
	t.Cleanup(func() { _ = db.Close() })

	for _, query := range []string{"SELECT 1", "SELECT 1 FORMAT native", "SELECT 1 FORMAT Null"} {
		t.Run(query, func(t *testing.T) {
			rows, err := db.QueryContext(ctx, query)
			require.NoError(t, err)
			for rows.Next() {
			}
			require.NoError(t, rows.Err())
			require.NoError(t, rows.Close())
		})
	}

	t.Run("SELECT 1 FORMAT JSON", func(t *testing.T) {
		_, err := db.QueryContext(ctx, "SELECT 1 FORMAT JSON")
		require.Error(t, err)
		got := clickhouse.MutateQueryError(err)
		assert.Equal(t, backend.ErrorSourceDownstream, got.ErrorSource())
		assert.Contains(t, got.Error(), "the JSON format")

		var one uint8
		require.NoError(t, db.QueryRowContext(ctx, "SELECT 1").Scan(&one))
		assert.Equal(t, uint8(1), one)
	})
}

func getEnv(key, fallback string) string {
	if value, ok := os.LookupEnv(key); ok {
		return value
	}
	return fallback
}

func setupConnection(t *testing.T, protocol clickhouse_sql.Protocol, settings clickhouse_sql.Settings) *sql.DB {
	port := getEnv("CLICKHOUSE_PORT", "9000")
	if protocol == clickhouse_sql.HTTP {
		port = getEnv("CLICKHOUSE_HTTP_PORT", "8123")
	}
	host := getEnv("CLICKHOUSE_HOST", "localhost")
	username := getEnv("CLICKHOUSE_USERNAME", "default")
	password := getEnv("CLICKHOUSE_PASSWORD", "")
	ssl, ok := os.LookupEnv("CLICKHOUSE_SSL")
	var sConfig *tls.Config
	if ok && strings.ToLower(ssl) == "true" {
		sConfig = &tls.Config{
			InsecureSkipVerify: false,
		}
	}
	// we create a direct connection since we need specific settings for insert

	conn := clickhouse_sql.OpenDB(&clickhouse_sql.Options{
		Addr:     []string{fmt.Sprintf("%s:%s", host, port)},
		Settings: settings,
		Auth: clickhouse_sql.Auth{
			Database: "default",
			Username: username,
			Password: password,
		},
		TLS:      sConfig,
		Protocol: protocol,
	})
	return conn
}

func setupTest(t *testing.T, ddl string, protocol clickhouse_sql.Protocol, settings clickhouse_sql.Settings) (*sql.DB, func(t *testing.T)) {
	conn := setupConnection(t, protocol, settings)
	_, err := conn.Exec("DROP TABLE IF EXISTS simple_table")
	require.NoError(t, err)
	_, err = conn.Exec(fmt.Sprintf("CREATE table simple_table(%s) ENGINE = MergeTree ORDER BY tuple();", ddl))
	require.NoError(t, err)
	return conn, func(t *testing.T) {
		_, err := conn.Exec("DROP TABLE simple_table")
		require.NoError(t, err)
	}
}

func insertData(t *testing.T, conn *sql.DB, data ...interface{}) {
	scope, err := conn.Begin()
	require.NoError(t, err)
	batch, err := scope.Prepare("INSERT INTO simple_table")
	require.NoError(t, err)
	for _, val := range data {
		_, err = batch.Exec(val)
		require.NoError(t, err)
	}
	require.NoError(t, scope.Commit())
}

func toJson(obj interface{}) (json.RawMessage, error) {
	bytes, err := json.Marshal(obj)
	if err != nil {
		return nil, errors.New("unable to marshal")
	}
	var rawJSON json.RawMessage
	err = json.Unmarshal(bytes, &rawJSON)
	if err != nil {
		return nil, errors.New("unable to unmarshal")
	}
	return rawJSON, nil
}

func checkFieldValue(t *testing.T, field *data.Field, expected ...interface{}) {
	for i, eVal := range expected {
		val := field.At(i)
		if eVal == nil {
			assert.Nil(t, val)
			return
		}
		switch tVal := eVal.(type) {
		case float64:
			assert.InDelta(t, tVal, val, 0.01)
		default:
			switch reflect.ValueOf(eVal).Kind() {
			case reflect.Map, reflect.Slice:
				jsonRaw, err := toJson(tVal)
				assert.Nil(t, err)
				assert.Equal(t, jsonRaw, val.(json.RawMessage))
				return
			}
			assert.Equal(t, eVal, val)
		}
	}
}

var Protocols = map[string]clickhouse_sql.Protocol{"native": clickhouse_sql.Native, "http": clickhouse_sql.HTTP}

func checkRows(t *testing.T, conn *sql.DB, rowLimit int64, expectedValues ...interface{}) {
	rows, err := conn.Query(fmt.Sprintf("SELECT * FROM simple_table LIMIT %d", rowLimit))
	require.NoError(t, err)
	frame, err := sqlutil.FrameFromRows(rows, rowLimit, converters.ClickhouseConverters...)
	require.NoError(t, err)
	assert.Equal(t, 1, len(frame.Fields))
	checkFieldValue(t, frame.Fields[0], expectedValues...)
}

func TestConvertUInt8(t *testing.T) {
	for name, protocol := range Protocols {
		t.Run(fmt.Sprintf("using %s", name), func(t *testing.T) {
			conn, close := setupTest(t, "col1 UInt8", protocol, nil)
			defer close(t)
			insertData(t, conn, uint8(1))
			checkRows(t, conn, 1, uint8(1))
		})
	}

}

func TestConvertUInt16(t *testing.T) {
	for name, protocol := range Protocols {
		t.Run(fmt.Sprintf("using %s", name), func(t *testing.T) {
			conn, close := setupTest(t, "col1 UInt16", protocol, nil)
			defer close(t)
			insertData(t, conn, uint16(2))
			checkRows(t, conn, 1, uint16(2))
		})
	}
}

func TestConvertUInt32(t *testing.T) {
	for name, protocol := range Protocols {
		t.Run(fmt.Sprintf("using %s", name), func(t *testing.T) {
			conn, close := setupTest(t, "col1 UInt32", protocol, nil)
			defer close(t)
			insertData(t, conn, uint32(3))
			checkRows(t, conn, 1, uint32(3))
		})
	}
}

func TestConvertUInt64(t *testing.T) {
	for name, protocol := range Protocols {
		t.Run(fmt.Sprintf("using %s", name), func(t *testing.T) {
			conn, close := setupTest(t, "col1 UInt64", protocol, nil)
			defer close(t)
			insertData(t, conn, uint64(4))
			checkRows(t, conn, 1, uint64(4))
		})
	}
}

func TestConvertNullableUInt8(t *testing.T) {
	for name, protocol := range Protocols {
		t.Run(fmt.Sprintf("using %s", name), func(t *testing.T) {
			conn, close := setupTest(t, "col1 Nullable(UInt8)", protocol, nil)
			defer close(t)
			val := uint8(5)
			insertData(t, conn, val, nil)
			checkRows(t, conn, 2, &val, nil)
		})
	}
}

func TestConvertNullableUInt16(t *testing.T) {
	for name, protocol := range Protocols {
		t.Run(fmt.Sprintf("using %s", name), func(t *testing.T) {
			conn, close := setupTest(t, "col1 Nullable(UInt16)", protocol, nil)
			defer close(t)
			val := uint16(6)
			insertData(t, conn, val, nil)
			checkRows(t, conn, 2, &val, nil)
		})
	}
}

func TestConvertNullableUInt32(t *testing.T) {
	for name, protocol := range Protocols {
		t.Run(fmt.Sprintf("using %s", name), func(t *testing.T) {
			conn, close := setupTest(t, "col1 Nullable(UInt16)", protocol, nil)
			defer close(t)
			val := uint16(7)
			insertData(t, conn, val, nil)
			checkRows(t, conn, 2, &val, nil)
		})
	}
}

func TestConvertNullableUInt64(t *testing.T) {
	for name, protocol := range Protocols {
		t.Run(fmt.Sprintf("using %s", name), func(t *testing.T) {
			conn, close := setupTest(t, "col1 Nullable(UInt16)", protocol, nil)
			defer close(t)
			val := uint16(8)
			insertData(t, conn, val, nil)
			checkRows(t, conn, 2, &val, nil)
		})
	}
}

func TestConvertNullableInt8(t *testing.T) {
	for name, protocol := range Protocols {
		t.Run(fmt.Sprintf("using %s", name), func(t *testing.T) {
			conn, close := setupTest(t, "col1 Nullable(Int8)", protocol, nil)
			defer close(t)
			val := int8(9)
			insertData(t, conn, val, nil)
			checkRows(t, conn, 2, &val, nil)
		})
	}
}

func TestConvertNullableInt16(t *testing.T) {
	for name, protocol := range Protocols {
		t.Run(fmt.Sprintf("using %s", name), func(t *testing.T) {
			conn, close := setupTest(t, "col1 Nullable(Int16)", protocol, nil)
			defer close(t)
			val := int16(10)
			insertData(t, conn, val, nil)
			checkRows(t, conn, 2, &val, nil)
		})
	}
}

func TestConvertNullableInt32(t *testing.T) {
	for name, protocol := range Protocols {
		t.Run(fmt.Sprintf("using %s", name), func(t *testing.T) {
			conn, close := setupTest(t, "col1 Nullable(Int32)", protocol, nil)
			defer close(t)
			val := int32(11)
			insertData(t, conn, val, nil)
			checkRows(t, conn, 2, &val, nil)
		})
	}
}

func TestConvertNullableInt64(t *testing.T) {
	for name, protocol := range Protocols {
		t.Run(fmt.Sprintf("using %s", name), func(t *testing.T) {
			conn, close := setupTest(t, "col1 Nullable(Int64)", protocol, nil)
			defer close(t)
			val := int64(12)
			insertData(t, conn, val, nil)
			checkRows(t, conn, 2, &val, nil)
		})
	}
}

func TestConvertInt8(t *testing.T) {
	for name, protocol := range Protocols {
		t.Run(fmt.Sprintf("using %s", name), func(t *testing.T) {
			conn, close := setupTest(t, "col1 Int8", protocol, nil)
			defer close(t)
			val := int8(13)
			insertData(t, conn, val)
			checkRows(t, conn, 1, val)
		})
	}
}

func TestConvertInt16(t *testing.T) {
	for name, protocol := range Protocols {
		t.Run(fmt.Sprintf("using %s", name), func(t *testing.T) {
			conn, close := setupTest(t, "col1 Int16", protocol, nil)
			defer close(t)
			insertData(t, conn, int16(14))
			checkRows(t, conn, 1, int16(14))
		})
	}
}

func TestConvertInt32(t *testing.T) {
	for name, protocol := range Protocols {
		t.Run(fmt.Sprintf("using %s", name), func(t *testing.T) {
			conn, close := setupTest(t, "col1 Int32", protocol, nil)
			defer close(t)
			insertData(t, conn, int32(15))
			checkRows(t, conn, 1, int32(15))
		})
	}
}

func TestConvertInt64(t *testing.T) {
	for name, protocol := range Protocols {
		t.Run(fmt.Sprintf("using %s", name), func(t *testing.T) {
			conn, close := setupTest(t, "col1 Int64", protocol, nil)
			defer close(t)
			insertData(t, conn, int64(16))
			checkRows(t, conn, 1, int64(16))
		})
	}
}

func TestConvertFloat32(t *testing.T) {
	for name, protocol := range Protocols {
		t.Run(fmt.Sprintf("using %s", name), func(t *testing.T) {
			conn, close := setupTest(t, "col1 Float32", protocol, nil)
			defer close(t)
			insertData(t, conn, float32(17.1))
			checkRows(t, conn, 1, float32(17.1))
		})
	}
}

func TestConvertFloat64(t *testing.T) {
	for name, protocol := range Protocols {
		t.Run(fmt.Sprintf("using %s", name), func(t *testing.T) {
			conn, close := setupTest(t, "col1 Float64", protocol, nil)
			defer close(t)
			insertData(t, conn, float64(18.1))
			checkRows(t, conn, 1, float64(18.1))
		})
	}
}

func TestConvertNullableFloat32(t *testing.T) {
	for name, protocol := range Protocols {
		t.Run(fmt.Sprintf("using %s", name), func(t *testing.T) {
			conn, close := setupTest(t, "col1 Nullable(Float32)", protocol, nil)
			defer close(t)
			val := float32(19.1)
			insertData(t, conn, val, nil)
			checkRows(t, conn, 2, &val, nil)
		})
	}
}

func TestConvertNullableFloat64(t *testing.T) {
	for name, protocol := range Protocols {
		t.Run(fmt.Sprintf("using %s", name), func(t *testing.T) {
			conn, close := setupTest(t, "col1 Nullable(Float64)", protocol, nil)
			defer close(t)
			val := float64(20.1)
			insertData(t, conn, val, nil)
			checkRows(t, conn, 2, &val, nil)
		})
	}
}

func TestConvertBool(t *testing.T) {
	conn := setupConnection(t, clickhouse_sql.Native, nil)
	useBool, err := CheckMinServerVersion(conn, 21, 9, 0)
	require.NoError(t, err)
	// 21.8 uses int8
	var expected interface{} = int8(1)
	if useBool {
		expected = true
	}
	for name, protocol := range Protocols {
		t.Run(fmt.Sprintf("using %s", name), func(t *testing.T) {
			conn, close := setupTest(t, "col1 Bool", protocol, nil)
			defer close(t)
			insertData(t, conn, true)

			checkRows(t, conn, 1, expected)
		})
	}
}

func TestConvertNullableBool(t *testing.T) {
	conn := setupConnection(t, clickhouse_sql.Native, nil)
	useBool, err := CheckMinServerVersion(conn, 21, 9, 0)
	require.NoError(t, err)
	// 21.8 uses int8
	for name, protocol := range Protocols {
		t.Run(fmt.Sprintf("using %s", name), func(t *testing.T) {
			conn, close := setupTest(t, "col1 Nullable(Bool)", protocol, nil)
			defer close(t)
			if useBool {
				val := true
				insertData(t, conn, val, nil)
				checkRows(t, conn, 2, &val, nil)
			} else {
				val := int8(1)
				insertData(t, conn, val, nil)
				checkRows(t, conn, 2, &val, nil)
			}
		})
	}
}

func TestConvertInt128(t *testing.T) {
	for name, protocol := range Protocols {
		t.Run(fmt.Sprintf("using %s", name), func(t *testing.T) {
			conn, close := setupTest(t, "col1 Int128", protocol, nil)
			defer close(t)
			insertData(t, conn, big.NewInt(23))
			checkRows(t, conn, 1, float64(23))
		})
	}
}

func TestConvertNullableInt128(t *testing.T) {
	for name, protocol := range Protocols {
		t.Run(fmt.Sprintf("using %s", name), func(t *testing.T) {
			conn, close := setupTest(t, "col1 Nullable(Int128)", protocol, nil)
			defer close(t)
			insertData(t, conn, big.NewInt(24), nil)
			val := float64(24)
			checkRows(t, conn, 2, &val, nil)
		})
	}
}

func TestConvertInt256(t *testing.T) {
	for name, protocol := range Protocols {
		t.Run(fmt.Sprintf("using %s", name), func(t *testing.T) {
			conn, close := setupTest(t, "col1 Int256", protocol, nil)
			defer close(t)
			insertData(t, conn, big.NewInt(25))
			checkRows(t, conn, 1, float64(25))
		})
	}
}

func TestConvertNullableInt256(t *testing.T) {
	for name, protocol := range Protocols {
		t.Run(fmt.Sprintf("using %s", name), func(t *testing.T) {
			conn, close := setupTest(t, "col1 Nullable(Int256)", protocol, nil)
			defer close(t)
			insertData(t, conn, big.NewInt(26), nil)
			val := float64(26)
			checkRows(t, conn, 2, &val, nil)
		})
	}
}

func TestConvertUInt128(t *testing.T) {
	for name, protocol := range Protocols {
		t.Run(fmt.Sprintf("using %s", name), func(t *testing.T) {
			conn, close := setupTest(t, "col1 UInt128", protocol, nil)
			defer close(t)
			insertData(t, conn, big.NewInt(27))
			checkRows(t, conn, 1, float64(27))
		})
	}
}

func TestConvertNullableUInt128(t *testing.T) {
	for name, protocol := range Protocols {
		t.Run(fmt.Sprintf("using %s", name), func(t *testing.T) {
			conn, close := setupTest(t, "col1 Nullable(UInt128)", protocol, nil)
			defer close(t)
			insertData(t, conn, big.NewInt(28), nil)
			val := float64(28)
			checkRows(t, conn, 2, &val, nil)
		})
	}
}

func TestConvertUInt256(t *testing.T) {
	for name, protocol := range Protocols {
		t.Run(fmt.Sprintf("using %s", name), func(t *testing.T) {
			conn, close := setupTest(t, "col1 UInt256", protocol, nil)
			defer close(t)
			insertData(t, conn, big.NewInt(29))
			checkRows(t, conn, 1, float64(29))
		})
	}
}

func TestConvertNullableUInt256(t *testing.T) {
	for name, protocol := range Protocols {
		t.Run(fmt.Sprintf("using %s", name), func(t *testing.T) {
			conn, close := setupTest(t, "col1 Nullable(UInt256)", protocol, nil)
			defer close(t)
			insertData(t, conn, big.NewInt(30), nil)
			val := float64(30)
			checkRows(t, conn, 2, &val, nil)
		})
	}
}

var date, _ = time.ParseInLocation("2006-01-02", "2022-01-12", time.UTC)

func TestConvertDate(t *testing.T) {
	for name, protocol := range Protocols {
		t.Run(fmt.Sprintf("using %s", name), func(t *testing.T) {
			conn, close := setupTest(t, "col1 Date", protocol, nil)
			defer close(t)
			insertData(t, conn, date)
			checkRows(t, conn, 1, date)
		})
	}
}

func TestConvertNullableDate(t *testing.T) {
	for name, protocol := range Protocols {
		t.Run(fmt.Sprintf("using %s", name), func(t *testing.T) {
			conn, close := setupTest(t, "col1 Nullable(Date)", protocol, nil)
			defer close(t)
			insertData(t, conn, date, nil)
			checkRows(t, conn, 2, &date, nil)
		})
	}
}

var datetime, _ = time.Parse("2006-01-02 15:04:05", "2022-01-12 00:00:00")

func TestConvertDateTime(t *testing.T) {
	for name, protocol := range Protocols {
		t.Run(fmt.Sprintf("using %s", name), func(t *testing.T) {
			loc, _ := time.LoadLocation("Europe/London")
			localTime := datetime.In(loc)
			conn, close := setupTest(t, "col1 DateTime('Europe/London')", protocol, nil)
			defer close(t)
			insertData(t, conn, localTime)
			checkRows(t, conn, 1, localTime)
		})
	}
}

func TestConvertNullableDateTime(t *testing.T) {
	for name, protocol := range Protocols {
		t.Run(fmt.Sprintf("using %s", name), func(t *testing.T) {
			loc, _ := time.LoadLocation("Europe/London")
			conn, close := setupTest(t, "col1 Nullable(DateTime('Europe/London'))", protocol, nil)
			defer close(t)
			locTime := datetime.In(loc)
			insertData(t, conn, locTime, nil)
			checkRows(t, conn, 2, &locTime, nil)
		})
	}
}

func TestConvertDateTime64(t *testing.T) {
	for name, protocol := range Protocols {
		t.Run(fmt.Sprintf("using %s", name), func(t *testing.T) {
			loc, _ := time.LoadLocation("Europe/London")
			conn, close := setupTest(t, "col1 DateTime64(3, 'Europe/London')", protocol, nil)
			defer close(t)
			locTime := datetime.In(loc)
			locTime = locTime.Add(123 * time.Millisecond)
			insertData(t, conn, locTime)
			checkRows(t, conn, 1, locTime)
		})
	}
}

func TestConvertNullableDateTime64(t *testing.T) {
	for name, protocol := range Protocols {
		t.Run(fmt.Sprintf("using %s", name), func(t *testing.T) {
			loc, _ := time.LoadLocation("Europe/London")
			conn, close := setupTest(t, "col1 Nullable(DateTime64(3, 'Europe/London'))", protocol, nil)
			defer close(t)
			locTime := datetime.In(loc)
			locTime = locTime.Add(123 * time.Millisecond)
			insertData(t, conn, locTime, nil)
			checkRows(t, conn, 2, &locTime, nil)
		})
	}
}

func TestConvertString(t *testing.T) {
	for name, protocol := range Protocols {
		t.Run(fmt.Sprintf("using %s", name), func(t *testing.T) {
			conn, close := setupTest(t, "col1 String", protocol, nil)
			defer close(t)
			insertData(t, conn, "37")
			checkRows(t, conn, 1, "37")
		})
	}
}

func TestConvertNullableString(t *testing.T) {
	for name, protocol := range Protocols {
		t.Run(fmt.Sprintf("using %s", name), func(t *testing.T) {
			conn, close := setupTest(t, "col1 Nullable(String)", protocol, nil)
			defer close(t)
			insertData(t, conn, "38", nil)
			val := "38"
			checkRows(t, conn, 2, &val, nil)
		})
	}
}

func TestConvertDecimal(t *testing.T) {
	for name, protocol := range Protocols {
		t.Run(fmt.Sprintf("using %s", name), func(t *testing.T) {
			conn, close := setupTest(t, "col1 Decimal(15,3)", protocol, nil)
			defer close(t)
			insertData(t, conn, decimal.New(39, 10))
			val, _ := decimal.New(39, 10).Float64()
			checkRows(t, conn, 1, val)
		})
	}
}

func TestConvertNullableDecimal(t *testing.T) {
	for name, protocol := range Protocols {
		t.Run(fmt.Sprintf("using %s", name), func(t *testing.T) {
			conn, close := setupTest(t, "col1 Nullable(Decimal(15,3))", protocol, nil)
			defer close(t)
			insertData(t, conn, decimal.New(40, 10), nil)
			val, _ := decimal.New(40, 10).Float64()
			checkRows(t, conn, 2, &val, nil)
		})
	}
}

func TestTuple(t *testing.T) {
	for name, protocol := range Protocols {
		t.Run(fmt.Sprintf("using %s", name), func(t *testing.T) {
			conn, close := setupTest(t, "col1 Tuple(s String, i Int64)", protocol, nil)
			defer close(t)
			val := map[string]interface{}{"s": "41", "i": int64(41)}
			insertData(t, conn, val)
			checkRows(t, conn, 1, val)
		})
	}
}

func TestNested(t *testing.T) {
	for name, protocol := range Protocols {
		t.Run(fmt.Sprintf("using %s", name), func(t *testing.T) {
			conn, close := setupTest(t, "col1 Nested(s String, i Int64)", protocol, clickhouse_sql.Settings{
				"flatten_nested": 0,
			})
			defer close(t)
			val := []map[string]interface{}{{"s": "42", "i": int64(42)}}
			insertData(t, conn, val)
			checkRows(t, conn, 1, val)
		})
	}
}

func TestArrayTuple(t *testing.T) {
	for name, protocol := range Protocols {
		t.Run(fmt.Sprintf("using %s", name), func(t *testing.T) {
			conn, close := setupTest(t, "col1 Array(Tuple(s String, i Int32))", protocol, clickhouse_sql.Settings{
				"flatten_nested": 0,
			})
			defer close(t)
			val := []map[string]interface{}{{"s": "43", "i": int32(43)}}
			insertData(t, conn, val)
			checkRows(t, conn, 1, val)
		})
	}
}

func TestArrayInt64(t *testing.T) {
	for name, protocol := range Protocols {
		t.Run(fmt.Sprintf("using %s", name), func(t *testing.T) {
			conn, close := setupTest(t, "col1 Array(Int64)", protocol, nil)
			defer close(t)
			val := []int64{int64(45), int64(45)}
			insertData(t, conn, val)
			checkRows(t, conn, 1, val)
		})
	}
}

func TestArrayNullableInt64(t *testing.T) {
	for name, protocol := range Protocols {
		t.Run(fmt.Sprintf("using %s", name), func(t *testing.T) {
			conn, close := setupTest(t, "col1 Array(Nullable(Int64))", protocol, nil)
			defer close(t)
			v := int64(45)
			val := []*int64{&v, nil}
			insertData(t, conn, val)
			checkRows(t, conn, 1, val)
		})
	}
}

func TestArrayUInt256(t *testing.T) {
	for name, protocol := range Protocols {
		t.Run(fmt.Sprintf("using %s", name), func(t *testing.T) {
			conn, close := setupTest(t, "col1 Array(UInt256)", protocol, nil)
			defer close(t)
			val := []*big.Int{big.NewInt(47), big.NewInt(47)}
			insertData(t, conn, val)
			checkRows(t, conn, 1, val)
		})
	}
}

func TestArrayNullableUInt256(t *testing.T) {
	for name, protocol := range Protocols {
		t.Run(fmt.Sprintf("using %s", name), func(t *testing.T) {
			conn, close := setupTest(t, "col1 Array(Nullable(UInt256))", protocol, nil)
			defer close(t)
			val := []*big.Int{big.NewInt(47), nil}
			insertData(t, conn, val)
			checkRows(t, conn, 1, val)
		})
	}
}

func TestArrayNullableString(t *testing.T) {
	for name, protocol := range Protocols {
		t.Run(fmt.Sprintf("using %s", name), func(t *testing.T) {
			var val []*string
			conn, close := setupTest(t, "col1 Array(Nullable(String))", protocol, nil)
			defer close(t)
			v := "48"
			val = append(val, &v, nil)
			insertData(t, conn, val)
			checkRows(t, conn, 1, val)
		})
	}
}

func TestArrayNullableIPv4(t *testing.T) {
	for name, protocol := range Protocols {
		t.Run(fmt.Sprintf("using %s", name), func(t *testing.T) {
			conn, close := setupTest(t, "col1 Array(Nullable(IPv4))", protocol, nil)
			defer close(t)
			ipv4Addr := net.ParseIP("192.0.2.1")
			val := []*net.IP{&ipv4Addr, nil}
			insertData(t, conn, val)
			checkRows(t, conn, 1, val)
		})
	}
}

func TestArrayNullableIPv6(t *testing.T) {
	for name, protocol := range Protocols {
		t.Run(fmt.Sprintf("using %s", name), func(t *testing.T) {
			var val []*net.IP
			conn, close := setupTest(t, "col1 Array(Nullable(IPv6))", protocol, nil)
			defer close(t)
			ipv6Addr := net.ParseIP("2001:44c8:129:2632:33:0:252:2")
			val = append(val, &ipv6Addr, nil)
			insertData(t, conn, val)
			checkRows(t, conn, 1, val)
		})
	}
}

func TestMap(t *testing.T) {
	for name, protocol := range Protocols {
		t.Run(fmt.Sprintf("using %s", name), func(t *testing.T) {
			conn, close := setupTest(t, "col1 Map(String, UInt8)", protocol, nil)
			defer close(t)
			val := map[string]uint8{"49": uint8(49)}
			insertData(t, conn, val)
			checkRows(t, conn, 1, val)
		})
	}
}

func TestFixedString(t *testing.T) {
	for name, protocol := range Protocols {
		t.Run(fmt.Sprintf("using %s", name), func(t *testing.T) {
			conn, close := setupTest(t, "col1 FixedString(2)", protocol, nil)
			defer close(t)
			val := "51"
			insertData(t, conn, val)
			checkRows(t, conn, 1, val)
		})
	}
}

func TestNullableFixedString(t *testing.T) {
	for name, protocol := range Protocols {
		t.Run(fmt.Sprintf("using %s", name), func(t *testing.T) {
			conn, close := setupTest(t, "col1 Nullable(FixedString(2))", protocol, nil)
			defer close(t)
			val := "52"
			insertData(t, conn, val)
			insertData(t, conn, nil)
			checkRows(t, conn, 2, &val, nil)
		})
	}
}

func TestLowCardinalityString(t *testing.T) {
	for name, protocol := range Protocols {
		t.Run(fmt.Sprintf("using %s", name), func(t *testing.T) {
			conn, close := setupTest(t, "col1 LowCardinality(String)", protocol, nil)
			defer close(t)
			val := "53"
			insertData(t, conn, val)
			checkRows(t, conn, 1, val)
		})
	}
}

func TestLowCardinalityNullableString(t *testing.T) {
	for name, protocol := range Protocols {
		t.Run(fmt.Sprintf("using %s", name), func(t *testing.T) {
			conn, close := setupTest(t, "col1 LowCardinality(Nullable(String))", protocol, nil)
			defer close(t)
			val := "53"
			insertData(t, conn, val)
			checkRows(t, conn, 1, &val)
		})
	}
}

func TestConvertDate32(t *testing.T) {
	conn := setupConnection(t, clickhouse_sql.Native, nil)
	canTest, err := CheckMinServerVersion(conn, 22, 3, 0)
	if err != nil {
		t.Skip(err.Error())
		return
	}
	if !canTest {
		t.Skipf("Skipping Date32 test as version is < 22.3.0")
		return
	}
	for name, protocol := range Protocols {
		t.Run(fmt.Sprintf("using %s", name), func(t *testing.T) {
			conn, close := setupTest(t, "col1 Date32", protocol, nil)
			defer close(t)
			insertData(t, conn, date)
			checkRows(t, conn, 1, date)
		})
	}
}

// connectPlugin opens the plugin's own connection to the test server, as a data source does.
func connectPlugin(t *testing.T, protocol clickhouse_sql.Protocol) *sql.DB {
	return connectPluginAs(t, protocol, getEnv("CLICKHOUSE_USERNAME", "default"), getEnv("CLICKHOUSE_PASSWORD", ""))
}

// connectPluginAs opens the plugin's own connection to the test server as another user.
func connectPluginAs(t *testing.T, protocol clickhouse_sql.Protocol, username, password string) *sql.DB {
	port := getEnv("CLICKHOUSE_PORT", "9000")
	name := "native"
	if protocol == clickhouse_sql.HTTP {
		port = getEnv("CLICKHOUSE_HTTP_PORT", "8123")
		name = "http"
	}
	host := getEnv("CLICKHOUSE_HOST", "localhost")
	ssl := getEnv("CLICKHOUSE_SSL", "false")
	settings := backend.DataSourceInstanceSettings{
		JSONData:                []byte(fmt.Sprintf(`{ "server": "%s", "port": %s, "username": "%s", "secure": %s, "protocol": "%s" }`, host, port, username, ssl, name)),
		DecryptedSecureJSONData: map[string]string{"password": password},
	}
	db, err := (&Clickhouse{}).Connect(context.Background(), settings, json.RawMessage{})
	require.NoError(t, err)
	t.Cleanup(func() { _ = db.Close() })
	return db
}

// ClickHouse keeps the paths of a JSON column beyond max_dynamic_paths, and the types of a Dynamic
// column beyond max_types, in shared data. From 25.6 it can send them as separate sub-columns.
func TestReadJSONAndDynamicSharedData(t *testing.T) {
	canTest, err := CheckMinServerVersion(setupConnection(t, clickhouse_sql.Native, nil), 25, 6, 0)
	if err != nil {
		t.Skip(err.Error())
		return
	}
	if !canTest {
		t.Skipf("Skipping the shared data test as version is < 25.6.0")
		return
	}
	for name, protocol := range Protocols {
		t.Run(fmt.Sprintf("using %s", name), func(t *testing.T) {
			conn, close := setupTest(t, "ts DateTime, attributes JSON(max_dynamic_paths = 1), value Dynamic(max_types = 1)", protocol, nil)
			defer close(t)
			// One insert, one part: `region` and Int64 come first, so the other paths and types go to
			// shared data.
			_, err := conn.Exec(`INSERT INTO simple_table VALUES
				('2024-03-15 10:00:00', '{"region":"eu"}', 42::Int64),
				('2024-03-15 10:01:00', '{"host":"web-1"}', 'warm'),
				('2024-03-15 10:02:00', '{"zone":"b"}', 1.5::Float64)`)
			require.NoError(t, err)

			rows, err := connectPlugin(t, protocol).Query("SELECT attributes, value FROM simple_table ORDER BY ts")
			require.NoError(t, err)
			frame, err := sqlutil.FrameFromRows(rows, -1, converters.ClickhouseConverters...)
			require.NoError(t, err)

			want := [][2]string{{`{"region":"eu"}`, `42`}, {`{"host":"web-1"}`, `"warm"`}, {`{"zone":"b"}`, `1.5`}}
			require.Equal(t, len(want), frame.Rows())
			for i, row := range want {
				for j, expected := range row {
					value, ok := frame.Fields[j].ConcreteAt(i)
					require.True(t, ok)
					assert.JSONEq(t, expected, string(value.(json.RawMessage)))
				}
			}
		})
	}
}

// A read of several parts in the order of the sorting key puts JSON paths and Dynamic types in shared
// data too, with the default limits.
func TestReadJSONAndDynamicFromSeveralPartsInOrder(t *testing.T) {
	canTest, err := CheckMinServerVersion(setupConnection(t, clickhouse_sql.Native, nil), 25, 6, 0)
	if err != nil {
		t.Skip(err.Error())
		return
	}
	if !canTest {
		t.Skipf("Skipping the shared data test as version is < 25.6.0")
		return
	}
	for name, protocol := range Protocols {
		t.Run(fmt.Sprintf("using %s", name), func(t *testing.T) {
			conn := setupConnection(t, protocol, nil)
			_, err := conn.Exec("DROP TABLE IF EXISTS parts_table")
			require.NoError(t, err)
			_, err = conn.Exec("CREATE TABLE parts_table (ts DateTime, attributes JSON, value Dynamic) ENGINE = MergeTree ORDER BY ts")
			require.NoError(t, err)
			t.Cleanup(func() { _, _ = conn.Exec("DROP TABLE parts_table") })
			_, err = conn.Exec("SYSTEM STOP MERGES parts_table")
			require.NoError(t, err)
			_, err = conn.Exec(`INSERT INTO parts_table VALUES ('2024-03-15 10:00:00', '{"region":"eu"}', 42::Int64)`)
			require.NoError(t, err)
			_, err = conn.Exec(`INSERT INTO parts_table VALUES ('2024-03-15 10:01:00', '{"host":"web-1"}', 'warm')`)
			require.NoError(t, err)

			rows, err := connectPlugin(t, protocol).Query("SELECT attributes, value FROM parts_table ORDER BY ts DESC")
			require.NoError(t, err)
			frame, err := sqlutil.FrameFromRows(rows, -1, converters.ClickhouseConverters...)
			require.NoError(t, err)

			want := [][2]string{{`{"host":"web-1"}`, `"warm"`}, {`{"region":"eu"}`, `42`}}
			require.Equal(t, len(want), frame.Rows())
			for i, row := range want {
				for j, expected := range row {
					value, ok := frame.Fields[j].ConcreteAt(i)
					require.True(t, ok)
					assert.JSONEq(t, expected, string(value.(json.RawMessage)))
				}
			}
		})
	}
}

// A read-only user may change only the settings the docs list, so the connection does not send the
// setting that reads shared data, and queries still run.
func TestConnectAsReadOnlyUser(t *testing.T) {
	admin := setupConnection(t, clickhouse_sql.Native, nil)
	for _, statement := range []string{
		"DROP USER IF EXISTS grafana_readonly_test",
		"DROP SETTINGS PROFILE IF EXISTS grafana_readonly_test",
		"CREATE SETTINGS PROFILE grafana_readonly_test SETTINGS readonly = 1, max_execution_time CHANGEABLE_IN_READONLY",
		"CREATE USER grafana_readonly_test IDENTIFIED WITH no_password SETTINGS PROFILE 'grafana_readonly_test'",
		"GRANT SELECT ON *.* TO grafana_readonly_test",
	} {
		if _, err := admin.Exec(statement); err != nil {
			t.Skipf("Skipping the read-only user test, the test user cannot manage users: %s", err)
			return
		}
	}
	t.Cleanup(func() {
		_, _ = admin.Exec("DROP USER IF EXISTS grafana_readonly_test")
		_, _ = admin.Exec("DROP SETTINGS PROFILE IF EXISTS grafana_readonly_test")
	})
	for name, protocol := range Protocols {
		t.Run(fmt.Sprintf("using %s", name), func(t *testing.T) {
			var one uint8
			require.NoError(t, connectPluginAs(t, protocol, "grafana_readonly_test", "").QueryRow("SELECT 1").Scan(&one))
			assert.Equal(t, uint8(1), one)
		})
	}
}

func TestConvertEnum(t *testing.T) {
	for name, protocol := range Protocols {
		t.Run(fmt.Sprintf("using %s", name), func(t *testing.T) {
			conn, close := setupTest(t, "col1 Enum('55' = 55)", protocol, nil)
			defer close(t)
			insertData(t, conn, "55")
			checkRows(t, conn, 1, "55")
		})
	}
}

func TestConvertEnum8(t *testing.T) {
	for name, protocol := range Protocols {
		t.Run(fmt.Sprintf("using %s", name), func(t *testing.T) {
			conn, close := setupTest(t, "col1 Enum8('WRITABLE' = 0, 'CONST' = 1, 'CHANGEABLE_IN_READONLY' = 2)", protocol, nil)
			defer close(t)
			insertData(t, conn, "CONST")
			checkRows(t, conn, 1, "CONST")
		})
	}
}

func TestConvertNullableEnum8(t *testing.T) {
	for name, protocol := range Protocols {
		t.Run(fmt.Sprintf("using %s", name), func(t *testing.T) {
			conn, close := setupTest(t, "col1 Nullable(Enum8('WRITABLE' = 0, 'CONST' = 1, 'CHANGEABLE_IN_READONLY' = 2))", protocol, nil)
			defer close(t)
			insertData(t, conn, "CONST")
			val := "CONST"
			checkRows(t, conn, 1, &val)
		})
	}
}

func TestConvertNullableEnum8WithNull(t *testing.T) {
	for name, protocol := range Protocols {
		t.Run(fmt.Sprintf("using %s", name), func(t *testing.T) {
			conn, close := setupTest(t, "col1 Nullable(Enum8('WRITABLE' = 0, 'CONST' = 1, 'CHANGEABLE_IN_READONLY' = 2))", protocol, nil)
			defer close(t)
			insertData(t, conn, nil)
			checkRows(t, conn, 1, (*string)(nil))
		})
	}
}

func TestConvertEnum16(t *testing.T) {
	for name, protocol := range Protocols {
		t.Run(fmt.Sprintf("using %s", name), func(t *testing.T) {
			conn, close := setupTest(t, "col1 Enum16('option1' = 1000, 'option2' = 2000)", protocol, nil)
			defer close(t)
			insertData(t, conn, "option1")
			checkRows(t, conn, 1, "option1")
		})
	}
}

func TestConvertNullableEnum16WithNull(t *testing.T) {
	for name, protocol := range Protocols {
		t.Run(fmt.Sprintf("using %s", name), func(t *testing.T) {
			conn, close := setupTest(t, "col1 Nullable(Enum16('option1' = 1000, 'option2' = 2000))", protocol, nil)
			defer close(t)
			insertData(t, conn, nil)
			checkRows(t, conn, 1, (*string)(nil))
		})
	}
}

func TestConvertUUID(t *testing.T) {
	for name, protocol := range Protocols {
		t.Run(fmt.Sprintf("using %s", name), func(t *testing.T) {
			conn, close := setupTest(t, "col1 UUID", protocol, nil)
			defer close(t)
			val := "417ddc5d-e556-4d27-95dd-a34d84e46a50"
			insertData(t, conn, val)
			checkRows(t, conn, 1, &val)
		})
	}
}

func TestConvertNullableUUID(t *testing.T) {
	for name, protocol := range Protocols {
		t.Run(fmt.Sprintf("using %s", name), func(t *testing.T) {
			conn, close := setupTest(t, "col1 Nullable(UUID)", protocol, nil)
			defer close(t)
			val := "417ddc5d-e556-4d27-95dd-a34d84e46a50"
			insertData(t, conn, val)
			checkRows(t, conn, 1, &val)
		})
	}
}

// func TestConvertJSON(t *testing.T) {
// 	conn := setupConnection(t, clickhouse_sql.Native, nil)
// 	canTest, err := plugin.CheckMinServerVersion(conn, 22, 6, 1)
// 	if err != nil {
// 		t.Skip(err.Error())
// 		return
// 	}
// 	if !canTest {
// 		t.Skipf("Skipping JSON test as version is < 22.6.1")
// 		return
// 	}
// 	for name, protocol := range Protocols {
// 		t.Run(fmt.Sprintf("using %s", name), func(t *testing.T) {
// 			conn, close := setupTest(t, "col1 JSON", protocol, clickhouse_sql.Settings{
// 				"allow_experimental_object_type": 1,
// 			})
// 			defer close(t)
// 			val := map[string]interface{}{
// 				"test": map[string][]string{
// 					"test": {"2", "3"},
// 				},
// 			}
// 			insertData(t, conn, val)
// 			checkRows(t, conn, 1, val)
// 		})
// 	}
// }

func TestConvertIPv4(t *testing.T) {
	for name, protocol := range Protocols {
		t.Run(fmt.Sprintf("using %s", name), func(t *testing.T) {
			conn, close := setupTest(t, "col1 IPv4", protocol, nil)
			defer close(t)
			val := net.ParseIP("127.0.0.1")
			insertData(t, conn, val)
			sVal := val.String()
			checkRows(t, conn, 1, sVal)
		})
	}
}

func TestConvertIPv6(t *testing.T) {
	for name, protocol := range Protocols {
		t.Run(fmt.Sprintf("using %s", name), func(t *testing.T) {
			conn, close := setupTest(t, "col1 IPv6", protocol, nil)
			defer close(t)
			val := net.ParseIP("2001:44c8:129:2632:33:0:252:2")
			insertData(t, conn, val)
			sVal := val.String()
			checkRows(t, conn, 1, sVal)
		})
	}
}

func TestConvertNullableIPv4(t *testing.T) {
	for name, protocol := range Protocols {
		t.Run(fmt.Sprintf("using %s", name), func(t *testing.T) {
			conn, close := setupTest(t, "col1 Nullable(IPv4)", protocol, nil)
			defer close(t)
			val := net.ParseIP("127.0.0.1")
			insertData(t, conn, val, nil)
			sVal := val.String()
			checkRows(t, conn, 2, &sVal, nil)
		})
	}
}

func TestConvertNullableIPv6(t *testing.T) {
	for name, protocol := range Protocols {
		t.Run(fmt.Sprintf("using %s", name), func(t *testing.T) {
			conn, close := setupTest(t, "col1 Nullable(IPv6)", protocol, nil)
			defer close(t)
			val := net.ParseIP("2001:44c8:129:2632:33:0:252:2")
			insertData(t, conn, val, nil)
			sVal := val.String()
			checkRows(t, conn, 2, &sVal, nil)
		})
	}
}

// disabled due to new JSON type in latest ClickHouse versions
// func TestMutateResponse(t *testing.T) {
// 	conn := setupConnection(t, clickhouse_sql.Native, nil)

// 	canTest, err := plugin.CheckMinServerVersion(conn, 22, 6, 1)
// 	if err != nil {
// 		t.Skip(err.Error())
// 		return
// 	}
// 	if !canTest {
// 		t.Skipf("Skipping Mutate Response as version is < 22.6.1")
// 		return
// 	}

// 	clickhouse := plugin.Clickhouse{}
// 	assert.Equal(t, nil, err)
// 	conn, close := setupTest(t, "col1 JSON", clickhouse_sql.Native, clickhouse_sql.Settings{
// 		"allow_experimental_object_type": 1,
// 	})
// 	defer close(t)
// 	val := map[string]interface{}{
// 		"test": map[string][]string{
// 			"test": {"2", "3"},
// 		},
// 	}
// 	insertData(t, conn, val)

// 	t.Run("doesn't mutate traces", func(t *testing.T) {
// 		rows, err := conn.Query("SELECT * FROM simple_table LIMIT 1")
// 		require.NoError(t, err)
// 		frame, err := sqlutil.FrameFromRows(rows, 1, converters.ClickhouseConverters...)
// 		require.NoError(t, err)
// 		frame.Meta = &data.FrameMeta{PreferredVisualization: data.VisType(data.VisTypeTrace)}
// 		frames, err := clickhouse.MutateResponse(context.Background(), []*data.Frame{frame})
// 		require.NoError(t, err)
// 		require.NotNil(t, frames)
// 		assert.Equal(t, frames[0].Fields[0].Type(), data.FieldTypeNullableJSON)
// 	})

// 	t.Run("doesn't mutate logs", func(t *testing.T) {
// 		rows, err := conn.Query("SELECT * FROM simple_table LIMIT 1")
// 		require.NoError(t, err)
// 		frame, err := sqlutil.FrameFromRows(rows, 1, converters.ClickhouseConverters...)
// 		require.NoError(t, err)
// 		frame.Meta = &data.FrameMeta{PreferredVisualization: data.VisType(data.VisTypeLogs)}
// 		frames, err := clickhouse.MutateResponse(context.Background(), []*data.Frame{frame})
// 		require.NoError(t, err)
// 		require.NotNil(t, frames)
// 		assert.Equal(t, frames[0].Fields[0].Type(), data.FieldTypeNullableJSON)
// 	})

// 	t.Run("mutates other types", func(t *testing.T) {
// 		rows, err := conn.Query("SELECT * FROM simple_table LIMIT 1")
// 		require.NoError(t, err)
// 		frame, err := sqlutil.FrameFromRows(rows, 1, converters.ClickhouseConverters...)
// 		require.NoError(t, err)
// 		frame.Meta = &data.FrameMeta{PreferredVisualization: data.VisType(data.VisTypeGraph)}
// 		frames, err := clickhouse.MutateResponse(context.Background(), []*data.Frame{frame})
// 		require.NoError(t, err)
// 		require.NotNil(t, frames)
// 		assert.Equal(t, frames[0].Fields[0].Type(), data.FieldTypeNullableString)
// 		assert.NoError(t, err)
// 		assert.Equal(t, "{\"test\":{\"test\":[\"2\",\"3\"]}}", *frames[0].Fields[0].At(0).(*string))
// 	})
// }

func TestHTTPConnectWithHeaders(t *testing.T) {
	proxy := goproxy.NewProxyHttpServer()
	proxyHost := "localhost"
	port := getEnv("CLICKHOUSE_HTTP_PORT", "8123")
	host := getEnv("CLICKHOUSE_HOST", "localhost")

	// Bind synchronously so the port is already accepting connections before any
	// request is sent to it, rather than racing a background ListenAndServe against
	// the rest of the test. An ephemeral port (":0") also avoids collisions with a
	// leftover listener from a prior run, since nothing else can be bound to it yet.
	listener, err := net.Listen("tcp", net.JoinHostPort(proxyHost, "0"))
	require.NoError(t, err)
	proxyPort := strconv.Itoa(listener.Addr().(*net.TCPAddr).Port)

	server := &http.Server{Handler: proxy}
	go func() {
		if err := server.Serve(listener); err != nil && !errors.Is(err, http.ErrServerClosed) {
			assert.NoError(t, err)
		}
	}()
	t.Cleanup(func() {
		_ = server.Shutdown(context.Background())
	})

	username := getEnv("CLICKHOUSE_USERNAME", "default")
	password := getEnv("CLICKHOUSE_PASSWORD", "")
	secure := map[string]string{}
	secure["password"] = password

	ctx := context.Background()
	ctx = backend.WithGrafanaConfig(ctx, backend.NewGrafanaCfg(map[string]string{
		"GF_SQL_ROW_LIMIT":                         "1000000",
		"GF_SQL_MAX_OPEN_CONNS_DEFAULT":            "10",
		"GF_SQL_MAX_IDLE_CONNS_DEFAULT":            "10",
		"GF_SQL_MAX_CONN_LIFETIME_SECONDS_DEFAULT": "60",
	}))

	proxyHandlerGenerator := func(t *testing.T, expectedHeaders map[string]string) http.HandlerFunc {
		return http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
			for k, v := range expectedHeaders {
				assert.Equal(t, v, req.Header.Get(k))
			}
			req.URL.Scheme = "http"
			req.URL.Host = fmt.Sprintf("%s:%s", host, port)
			proxy.ServeHTTP(w, req)
		})
	}

	req := &backend.QueryDataRequest{
		PluginContext: backend.PluginContext{},
		Headers: map[string]string{
			// only headers starting with http_ are forwarded, except for Authorization, Cookie and X-Id-Token
			"http_X-Test": "Hello World!",
		},
		Queries: []backend.DataQuery{
			{
				RefID: "A",
				JSON: []byte(`{
					"rawSql": "SELECT 1"
				}`),
			},
		},
	}
	t.Run("should not forward http headers", func(t *testing.T) {
		settings := backend.DataSourceInstanceSettings{JSONData: []byte(fmt.Sprintf(`{"server": "localhost", "port": %s, "username": "%s", "protocol": "http", "forwardGrafanaHeaders": false}`, proxyPort, username)), DecryptedSecureJSONData: secure}
		proxy.NonproxyHandler = proxyHandlerGenerator(t, map[string]string{"X-Test": ""})
		dsInstance, err := NewDatasource(ctx, settings)
		assert.Equal(t, nil, err)

		ds, ok := dsInstance.(backend.QueryDataHandler)
		require.True(t, ok, "instance must implement backend.QueryDataHandler")

		// We test that the X-Test header is absent
		req.PluginContext.DataSourceInstanceSettings = &settings

		_, err = ds.QueryData(ctx, req)

		assert.Equal(t, nil, err)
	})

	t.Run("should forward http headers", func(t *testing.T) {
		settings := backend.DataSourceInstanceSettings{JSONData: []byte(fmt.Sprintf(`{"server": "localhost", "port": %s, "username": "%s", "protocol": "http", "forwardGrafanaHeaders": true}`, proxyPort, username)), DecryptedSecureJSONData: secure}
		proxy.NonproxyHandler = proxyHandlerGenerator(t, map[string]string{"X-Test": ""})
		dsInstance, err := NewDatasource(ctx, settings)
		assert.Equal(t, nil, err)

		ds, ok := dsInstance.(backend.QueryDataHandler)
		require.True(t, ok, "instance must implement backend.QueryDataHandler")

		// We test that the X-Test header exists
		proxy.NonproxyHandler = proxyHandlerGenerator(t, map[string]string{"X-Test": "Hello World!"})
		req.PluginContext.DataSourceInstanceSettings = &settings
		_, err = ds.QueryData(ctx, req)

		assert.Equal(t, nil, err)
	})

	t.Run("should forward http headers alongside custom http headers", func(t *testing.T) {
		settings := backend.DataSourceInstanceSettings{JSONData: []byte(fmt.Sprintf(`{"server": "localhost", "port": %s, "username": "%s", "protocol": "http", "forwardGrafanaHeaders": true, "httpHeaders": [{ "name": "custom-test-header", "value": "value-1", "secure": false}]}`, proxyPort, username)), DecryptedSecureJSONData: secure}
		proxy.NonproxyHandler = proxyHandlerGenerator(t, map[string]string{"custom-test-header": "value-1"})
		dsInstance, err := NewDatasource(ctx, settings)
		assert.Equal(t, nil, err)

		ds, ok := dsInstance.(backend.QueryDataHandler)
		require.True(t, ok, "instance must implement backend.QueryDataHandler")

		// We test that the X-Test header exists
		proxy.NonproxyHandler = proxyHandlerGenerator(t, map[string]string{"custom-test-header": "value-1", "X-Test": "Hello World!"})
		req.PluginContext.DataSourceInstanceSettings = &settings
		_, err = ds.QueryData(ctx, req)

		assert.Equal(t, nil, err)
	})

	t.Run("should override forward headers with custom http headers", func(t *testing.T) {
		settings := backend.DataSourceInstanceSettings{JSONData: []byte(fmt.Sprintf(`{"server": "localhost", "port": %s, "username": "%s", "protocol": "http", "forwardGrafanaHeaders": true, "httpHeaders": [{ "name": "X-Test", "value": "Override", "secure": false}]}`, proxyPort, username)), DecryptedSecureJSONData: secure}
		proxy.NonproxyHandler = proxyHandlerGenerator(t, map[string]string{"X-Test": "Override"})
		dsInstance, err := NewDatasource(ctx, settings)
		assert.Equal(t, nil, err)

		ds, ok := dsInstance.(backend.QueryDataHandler)
		require.True(t, ok, "instance must implement backend.QueryDataHandler")

		// We test that the X-Test header exists
		proxy.NonproxyHandler = proxyHandlerGenerator(t, map[string]string{"X-Test": "Override"})
		req.PluginContext.DataSourceInstanceSettings = &settings
		_, err = ds.QueryData(ctx, req)

		assert.Equal(t, nil, err)
	})

	t.Run("should forward X-Grafana-User from the request user", func(t *testing.T) {
		settings := backend.DataSourceInstanceSettings{JSONData: []byte(fmt.Sprintf(`{"server": "localhost", "port": %s, "username": "%s", "protocol": "http", "forwardGrafanaHeaders": true}`, proxyPort, username)), DecryptedSecureJSONData: secure}
		// The first handler serves the bootstrap ping in NewDatasource, which has no request user. The second serves the query.
		proxy.NonproxyHandler = proxyHandlerGenerator(t, map[string]string{"X-Grafana-User": ""})
		dsInstance, err := NewDatasource(ctx, settings)
		assert.Equal(t, nil, err)

		ds, ok := dsInstance.(backend.QueryDataHandler)
		require.True(t, ok, "instance must implement backend.QueryDataHandler")

		proxy.NonproxyHandler = proxyHandlerGenerator(t, map[string]string{"X-Grafana-User": "alice"})
		userReq := &backend.QueryDataRequest{
			PluginContext: backend.PluginContext{DataSourceInstanceSettings: &settings},
			Queries:       req.Queries,
		}
		_, err = ds.QueryData(backend.WithUser(ctx, &backend.User{Login: "alice"}), userReq)

		assert.Equal(t, nil, err)
	})
}

// TestQueryDataMacroExpansion exercises the macropro-driven macro pipeline end to
// end against a live ClickHouse: it goes through NewDatasource → sqlds.SQLDatasource.QueryData
// rather than calling interpolateMacros directly, so it covers the bits the
// unit tests cannot — that the macropro-backed sqlds.Interpolator is actually
// installed, that the expanded rawSql executes, and that a macro error is
// returned on the query response as a downstream error without touching the DB.
func TestQueryDataMacroExpansion(t *testing.T) {
	port := getEnv("CLICKHOUSE_PORT", "9000")
	host := getEnv("CLICKHOUSE_HOST", "localhost")
	username := getEnv("CLICKHOUSE_USERNAME", "default")
	password := getEnv("CLICKHOUSE_PASSWORD", "")
	ssl := getEnv("CLICKHOUSE_SSL", "false")

	ctx := context.Background()
	ctx = backend.WithGrafanaConfig(ctx, backend.NewGrafanaCfg(map[string]string{
		"GF_SQL_ROW_LIMIT":                         "1000000",
		"GF_SQL_MAX_OPEN_CONNS_DEFAULT":            "10",
		"GF_SQL_MAX_IDLE_CONNS_DEFAULT":            "10",
		"GF_SQL_MAX_CONN_LIFETIME_SECONDS_DEFAULT": "60",
	}))

	settings := backend.DataSourceInstanceSettings{
		JSONData:                []byte(fmt.Sprintf(`{"server":"%s","port":%s,"username":"%s","secure":%s}`, host, port, username, ssl)),
		DecryptedSecureJSONData: map[string]string{"password": password},
	}
	dsInstance, err := NewDatasource(ctx, settings)
	require.NoError(t, err)
	// NewDatasource returns a *sqlds.SQLDatasource (promoting QueryData).
	// Assert on the QueryDataHandler interface.
	ds, ok := dsInstance.(backend.QueryDataHandler)
	require.True(t, ok)

	// A 24h window centred on 2014-11-12T11:45:26Z so $__fromTime / $__toTime
	// expand to known toDateTime() values that we can assert on.
	from, _ := time.Parse(time.RFC3339, "2014-11-12T00:00:00Z")
	to, _ := time.Parse(time.RFC3339, "2014-11-13T00:00:00Z")
	timeRange := backend.TimeRange{From: from, To: to}

	t.Run("expanded macro query returns expected values", func(t *testing.T) {
		req := &backend.QueryDataRequest{
			PluginContext: backend.PluginContext{DataSourceInstanceSettings: &settings},
			Queries: []backend.DataQuery{
				{
					RefID:     "A",
					TimeRange: timeRange,
					JSON:      []byte(`{"rawSql":"SELECT toUnixTimestamp($__fromTime) AS f, toUnixTimestamp($__toTime) AS t"}`),
				},
			},
		}

		resp, err := ds.QueryData(ctx, req)
		require.NoError(t, err)
		require.Contains(t, resp.Responses, "A")
		require.NoError(t, resp.Responses["A"].Error, "macro-expanded query should run cleanly")

		frames := resp.Responses["A"].Frames
		require.Len(t, frames, 1)
		require.Equal(t, 2, len(frames[0].Fields))
		// $__fromTime / $__toTime expand to toDateTime(<unix>) so toUnixTimestamp
		// on those should round-trip back to from.Unix() / to.Unix().
		gotFrom, _ := frames[0].Fields[0].ConcreteAt(0)
		gotTo, _ := frames[0].Fields[1].ConcreteAt(0)
		assert.EqualValues(t, from.Unix(), gotFrom)
		assert.EqualValues(t, to.Unix(), gotTo)
	})

	t.Run("nested macro expands before execution", func(t *testing.T) {
		// Regression guard: $__timeInterval($__fromTime) must expand the
		// inner macro too. After the macropro migration it reached ClickHouse
		// verbatim and the query failed with UNKNOWN_IDENTIFIER. The window
		// starts exactly on a minute boundary, so flooring it to the interval
		// start is the identity and the value round-trips.
		req := &backend.QueryDataRequest{
			PluginContext: backend.PluginContext{DataSourceInstanceSettings: &settings},
			Queries: []backend.DataQuery{
				{
					RefID:     "A",
					TimeRange: timeRange,
					Interval:  time.Minute,
					JSON:      []byte(`{"rawSql":"SELECT toUnixTimestamp($__timeInterval($__fromTime)) AS f"}`),
				},
			},
		}

		resp, err := ds.QueryData(ctx, req)
		require.NoError(t, err)
		require.Contains(t, resp.Responses, "A")
		require.NoError(t, resp.Responses["A"].Error, "nested-macro query should run cleanly")

		frames := resp.Responses["A"].Frames
		require.Len(t, frames, 1)
		require.Equal(t, 1, len(frames[0].Fields))
		gotFrom, _ := frames[0].Fields[0].ConcreteAt(0)
		assert.EqualValues(t, from.Unix(), gotFrom)
	})

	t.Run("macro expansion failure surfaces a downstream error", func(t *testing.T) {
		// $__timeFilter() takes one argument; calling it with zero triggers
		// badArgsErr. The interpolator returns the error to sqlds, which
		// attaches it to the query response before any DB round-trip, so the
		// user sees the real reason rather than a syntax error on the raw
		// $__ token.
		req := &backend.QueryDataRequest{
			PluginContext: backend.PluginContext{DataSourceInstanceSettings: &settings},
			Queries: []backend.DataQuery{
				{
					RefID:     "A",
					TimeRange: timeRange,
					JSON:      []byte(`{"rawSql":"SELECT $__timeFilter()"}`),
				},
			},
		}

		resp, err := ds.QueryData(ctx, req)
		require.NoError(t, err)
		require.Contains(t, resp.Responses, "A")

		respErr := resp.Responses["A"].Error
		require.Error(t, respErr, "expected the macro error on the query response")
		// sqlds wraps interpolator errors as "Could not apply macros: …",
		// keeping the original macro name and argument-count message intact.
		assert.Contains(t, respErr.Error(), "Could not apply macros")
		assert.Contains(t, respErr.Error(), "timeFilter")
		// badArgsErr wraps backend.DownstreamError, so sqlds must classify
		// the failure as user input rather than a plugin bug.
		assert.Equal(t, backend.ErrorSourceDownstream, resp.Responses["A"].ErrorSource)
	})
}

// TestQueryDataRowLimit exercises the full NewDatasource -> QueryData path and
// asserts that Grafana's dataproxy.row_limit bounds the rows buffered into the
// response frame. Regression test for unbounded result sets: before the cap,
// one oversized query could hold the whole result in plugin memory.
func TestQueryDataRowLimit(t *testing.T) {
	host := getEnv("CLICKHOUSE_HOST", "localhost")
	port := getEnv("CLICKHOUSE_PORT", "9000")
	username := getEnv("CLICKHOUSE_USERNAME", "default")
	password := getEnv("CLICKHOUSE_PASSWORD", "")

	ctx := backend.WithGrafanaConfig(context.Background(), backend.NewGrafanaCfg(map[string]string{
		"GF_SQL_ROW_LIMIT":                         "100",
		"GF_SQL_MAX_OPEN_CONNS_DEFAULT":            "10",
		"GF_SQL_MAX_IDLE_CONNS_DEFAULT":            "10",
		"GF_SQL_MAX_CONN_LIFETIME_SECONDS_DEFAULT": "60",
	}))

	settings := backend.DataSourceInstanceSettings{
		JSONData:                []byte(fmt.Sprintf(`{"server": "%s", "port": %s, "username": "%s"}`, host, port, username)),
		DecryptedSecureJSONData: map[string]string{"password": password},
	}

	dsInstance, err := NewDatasource(ctx, settings)
	require.NoError(t, err)
	ds, ok := dsInstance.(backend.QueryDataHandler)
	require.True(t, ok, "instance must implement backend.QueryDataHandler")

	req := &backend.QueryDataRequest{
		PluginContext: backend.PluginContext{DataSourceInstanceSettings: &settings},
		Queries: []backend.DataQuery{
			{
				RefID: "A",
				JSON:  []byte(`{"rawSql": "SELECT number FROM system.numbers LIMIT 1000", "format": 1}`),
			},
		},
	}

	resp, err := ds.QueryData(ctx, req)
	require.NoError(t, err)
	require.Contains(t, resp.Responses, "A")
	res := resp.Responses["A"]
	require.NoError(t, res.Error)
	require.Len(t, res.Frames, 1)

	rows, err := res.Frames[0].RowLen()
	require.NoError(t, err)
	assert.Equal(t, 100, rows)

	truncated := false
	for _, notice := range res.Frames[0].Meta.Notices {
		if strings.Contains(notice.Text, "limited") {
			truncated = true
		}
	}
	assert.True(t, truncated, "the response must carry a truncation notice")
}

// TestCheckHealthSingleSourceTable runs Save & test's health check for Single source data sources
// whose table or database doesn't exist, over both protocols. cspell:ignore onee systemm
func TestCheckHealthSingleSourceTable(t *testing.T) {
	host := getEnv("CLICKHOUSE_HOST", "localhost")
	username := getEnv("CLICKHOUSE_USERNAME", "default")
	password := getEnv("CLICKHOUSE_PASSWORD", "")
	ssl := getEnv("CLICKHOUSE_SSL", "false")
	ctx := backend.WithGrafanaConfig(context.Background(), backend.NewGrafanaCfg(map[string]string{
		"GF_SQL_ROW_LIMIT":                         "1000000",
		"GF_SQL_MAX_OPEN_CONNS_DEFAULT":            "10",
		"GF_SQL_MAX_IDLE_CONNS_DEFAULT":            "10",
		"GF_SQL_MAX_CONN_LIFETIME_SECONDS_DEFAULT": "60",
	}))

	protocols := []struct{ name, port string }{
		{name: "native", port: getEnv("CLICKHOUSE_PORT", "9000")},
		{name: "http", port: getEnv("CLICKHOUSE_HTTP_PORT", "8123")},
	}
	tests := []struct {
		name     string
		source   string
		wantText string // empty when the check passes
	}{
		{
			name:   "an existing logs table passes",
			source: `"configMode": "single-table", "signalType": "logs", "logs": { "defaultDatabase": "system", "defaultTable": "one" }`,
		},
		{
			name:     "a missing logs table fails",
			source:   `"configMode": "single-table", "signalType": "logs", "logs": { "defaultDatabase": "system", "defaultTable": "onee" }`,
			wantText: "[table] Table system.onee does not exist",
		},
		{
			name:     "a missing traces database fails",
			source:   `"configMode": "single-table", "signalType": "traces", "traces": { "defaultDatabase": "systemm", "defaultTable": "one" }`,
			wantText: "[table] Database systemm does not exist",
		},
		{
			name:   "all databases mode passes with a missing default table",
			source: `"configMode": "classic", "signalType": "logs", "logs": { "defaultDatabase": "system", "defaultTable": "onee" }`,
		},
	}
	for _, protocol := range protocols {
		for _, tt := range tests {
			t.Run(protocol.name+"/"+tt.name, func(t *testing.T) {
				settings := backend.DataSourceInstanceSettings{
					JSONData: []byte(fmt.Sprintf(`{ "host": "%s", "port": %s, "protocol": "%s", "username": "%s", "secure": %s, %s }`,
						host, protocol.port, protocol.name, username, ssl, tt.source)),
					DecryptedSecureJSONData: map[string]string{"password": password},
				}
				dsInstance, err := NewDatasource(ctx, settings)
				require.NoError(t, err)
				ds, ok := dsInstance.(backend.CheckHealthHandler)
				require.True(t, ok, "instance must implement backend.CheckHealthHandler")

				res, err := ds.CheckHealth(ctx, &backend.CheckHealthRequest{
					PluginContext: backend.PluginContext{DataSourceInstanceSettings: &settings},
				})
				require.NoError(t, err)
				if tt.wantText == "" {
					assert.Equal(t, backend.HealthStatusOk, res.Status, res.Message)
					return
				}
				assert.Equal(t, backend.HealthStatusError, res.Status)
				assert.Contains(t, res.Message, tt.wantText)
			})
		}
	}
}
