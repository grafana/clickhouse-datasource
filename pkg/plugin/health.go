package plugin

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"strings"

	"github.com/ClickHouse/clickhouse-go/v2"
	"github.com/grafana/grafana-plugin-sdk-go/backend"
)

// ClickHouse exception codes for a name that doesn't exist.
const (
	exceptionCodeUnknownTable    int32 = 60 // UNKNOWN_TABLE
	exceptionCodeUnknownDatabase int32 = 81 // UNKNOWN_DATABASE
)

// checkSingleSource runs in the health check after the connection check. A Single source data
// source reads fixed tables, so a database or table that doesn't exist fails its queries while
// the connection check passes. The check fails when the database or a required table doesn't
// exist. Metric tables with the exporter default names aren't required, since the metrics editor
// skips the ones that don't exist, but one of them has to exist. Only these errors fail the
// health check: with Forward OAuth Identity the configured user may only be used for health
// checks and have no access to the tables, so other errors, such as missing privileges, are left
// to the queries.
func checkSingleSource(ctx context.Context, db *sql.DB, source *SingleSource) *backend.CheckHealthResult {
	if db == nil || source == nil {
		return nil
	}

	required := false
	for _, table := range source.Tables {
		if !table.Required {
			continue
		}
		required = true
		if code, message := lookUpTable(ctx, db, source.Database, table.Name); code != 0 {
			return tableError(message)
		}
	}
	if required {
		return nil
	}

	// No table is required, but one of them has to exist.
	first := ""
	for _, table := range source.Tables {
		code, message := lookUpTable(ctx, db, source.Database, table.Name)
		switch code {
		case 0:
			return nil
		case exceptionCodeUnknownDatabase:
			return tableError(message)
		}
		if first == "" {
			first = message
		}
	}
	return tableError(fmt.Sprintf("None of the tables of this data source exist in database %s. %s", source.Database, first))
}

// lookUpTable returns the exception code and message when the table or its database doesn't
// exist, and 0 when the table exists or the lookup fails for another reason, which the queries
// report.
func lookUpTable(ctx context.Context, db *sql.DB, database, table string) (int32, string) {
	err := describeTable(ctx, db, database, table)
	if err == nil {
		return 0, ""
	}
	code, message := clickHouseException(err)
	if code != exceptionCodeUnknownTable && code != exceptionCodeUnknownDatabase {
		backend.Logger.Debug("could not check a table of the data source", "table", database+"."+table, "error", err)
		return 0, ""
	}
	return code, message
}

func tableError(message string) *backend.CheckHealthResult {
	return &backend.CheckHealthResult{
		Status:  backend.HealthStatusError,
		Message: fmt.Sprintf("[%s] %s", ConnectionErrorCategoryTable, message),
	}
}

func describeTable(ctx context.Context, db *sql.DB, database, table string) error {
	rows, err := db.QueryContext(ctx, fmt.Sprintf("DESCRIBE TABLE %s.%s", quoteIdentifier(database), quoteIdentifier(table)))
	if err != nil {
		return err
	}
	defer rows.Close() //nolint:errcheck
	// A table has at least one column, so a first row means it exists. Without one, Err holds
	// the exception if the server sent it after the query started.
	if rows.Next() {
		return nil
	}
	return rows.Err()
}

// clickHouseException returns the code and message of the server exception behind err. The driver
// returns a *clickhouse.Exception for the native protocol, and for the HTTP protocol an *HTTPError
// that unwraps to one when it can parse the response body. The code is 0 and the message is the
// error text when err carries no exception.
func clickHouseException(err error) (int32, string) {
	var exception *clickhouse.Exception
	if errors.As(err, &exception) {
		return exception.Code, exception.Message
	}
	return 0, err.Error()
}

// quoteIdentifier quotes a database or table name for a query, escaping backslashes and backticks.
func quoteIdentifier(name string) string {
	return "`" + strings.NewReplacer(`\`, `\\`, "`", "\\`").Replace(name) + "`"
}
