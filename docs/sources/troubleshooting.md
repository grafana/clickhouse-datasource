---
description: Solutions for common errors when using the ClickHouse data source
labels:
products:
  - Grafana Cloud
  - Grafana OSS
  - Grafana Enterprise
keywords:
  - data source
  - troubleshooting
menuTitle: Troubleshooting
title: Troubleshoot ClickHouse data source issues
weight: 70
version: 0.1
review_date: 2026-08-12
---

# Troubleshoot ClickHouse data source issues

This guide provides solutions for common errors you may encounter when configuring or using the ClickHouse data source for Grafana.

## Understand error categories

The plugin classifies connection and configuration errors into categories and prefixes the error message with the category in square brackets. This prefix helps you quickly identify the class of problem:

| Category    | Meaning                                                                                      |
| ----------- | -------------------------------------------------------------------------------------------- |
| `[auth]`    | Authentication or authorization failure (invalid credentials, missing privileges, HTTP 401/403). |
| `[network]` | The Grafana server cannot reach ClickHouse (DNS failure, connection refused, HTTP 502/503).   |
| `[tls]`     | TLS/SSL handshake or certificate verification failure.                                       |
| `[timeout]` | The connection or query exceeded the configured timeout.                                     |
| `[config]`  | A data source setting is missing or invalid (empty host, bad port, invalid JSON).            |
| `[server]`  | ClickHouse returned a server-side error (`DB::Exception`, HTTP 5xx).                         |
| `[table]`   | The database or table that a Single source data source reads doesn't exist, found by **Save & test** (`UNKNOWN_DATABASE`, `UNKNOWN_TABLE`). |
| `[unknown]` | The error does not match a known pattern.                                                    |

For authentication errors, the plugin appends an additional hint after the error message:

- **`authentication failed`** hint: the credentials or forwarded token may be missing or expired. If using Forward OAuth Identity, sign out and back in to refresh the token.
- **`access denied`** hint: the authenticated identity is missing a required ClickHouse role or privilege.

Use the category prefix to jump to the matching section in this guide.

## Connection errors

These errors occur when the plugin cannot establish or maintain a connection to the ClickHouse server, or when connection settings are missing or invalid.

#### Invalid server host

**Error message:** "invalid server host. Either empty or not set"

**Cause:** The server host field is empty or was not configured in the data source settings.

**Solution:**

1. Open the data source configuration in Grafana.
2. Verify that the **Server address** field contains a valid hostname or IP address.
3. Ensure there are no leading or trailing spaces in the host value.

#### Invalid port

**Error message:** "invalid port"

**Cause:** The port number is missing, empty, or contains an invalid value.

**Solution:**

1. Open the data source configuration in Grafana.
2. Verify that the **Port** field contains a valid port number.
3. Use the default port `9000` for native protocol or `8123` for HTTP protocol.
4. Ensure the port value is a number without any special characters.

#### Failed to create ClickHouse client

**Error message:** "failed to create ClickHouse client" or "failed to create data source"

**Cause:** The plugin was unable to establish a connection to the ClickHouse server. This is the most commonly reported ClickHouse error. The error message is intentionally generic. The actual root cause can be any of the issues listed below.

**Solution:**

Work through the following checks in order. Most cases are resolved by one of the first four items.

1. **Clear the Default database field.** This is one of the most common fixes. If you are connecting to **ClickHouse Cloud**, leave it blank. Setting an explicit database name that does not match the service's configured database causes this error. For details, refer to [Default database guidance](/docs/plugins/grafana-clickhouse-datasource/<CLICKHOUSE_PLUGIN_VERSION>/configure/#default-database-guidance).
2. **Verify credentials.** Confirm that the username and password are correct for the ClickHouse server. A typo or stale password is a frequent cause.
3. **Check ClickHouse user permissions.** The connection test may pass, but queries can still fail if the user lacks permission to modify settings such as `max_execution_time`. Refer to [Required SETTINGS permissions](/docs/plugins/grafana-clickhouse-datasource/<CLICKHOUSE_PLUGIN_VERSION>/configure/#required-settings-permissions).
4. **Confirm network connectivity.** Verify that the ClickHouse server is running and reachable from the Grafana server on the configured port. Ensure no firewall rules or security groups are blocking the connection.
5. **Review the hostname and port.** Check for leading/trailing spaces and confirm the port matches the protocol (Native: 9000/9440, HTTP: 8123/8443).
6. **Verify TLS configuration.** If using TLS/SSL, confirm that certificates are correctly configured and the port supports TLS.
7. **Check Grafana Cloud data source quotas.** On Grafana Cloud, verify that the data source is being added to the correct stack and that you have not reached the data source quota for your plan.
8. **Test from the command line.** Run `clickhouse-client` from the Grafana server to isolate whether the problem is network/ClickHouse-side or Grafana-side.
9. **Check Grafana server logs.** The server logs often contain a more detailed error message that narrows down the root cause.

#### Connection timeout

**Error message:** "connection timeout", "the operation was cancelled before starting: context deadline exceeded", or a message that starts with `[timeout]`. For example: "[timeout] dial tcp 192.0.2.1:9000: i/o timeout"

**Cause:** The connection to the ClickHouse server timed out before it could be established. The text after `[timeout]` is the error from the connection attempt.

**Solution:**

1. Verify that the ClickHouse server is reachable from the Grafana server.
2. Increase the **Dial Timeout** value in the data source settings (default is 10 seconds).
3. Check for network latency or connectivity issues between Grafana and ClickHouse.
4. Ensure no firewall or security group is blocking the connection.

#### Operation cancelled during execution

**Error message:** "the operation was cancelled during execution: context canceled", followed by the connection error. For example: "the operation was cancelled during execution: context canceled: dial tcp 192.0.2.1:9000: i/o timeout"

**Cause:** The request was cancelled while the plugin was connecting to the ClickHouse server, for example because a dashboard was refreshed or closed. The text after `context canceled:` is the error from the connection attempt. This message usually appears in the Grafana server logs.

**Solution:**

1. If the message appears only now and then, no action is needed.
2. If the connection error after `context canceled:` is a timeout, follow the steps in [Connection timeout](#connection-timeout).

#### Plugin not found after installation (Grafana Cloud)

**Error message:** 404 error when adding the ClickHouse data source, or the plugin does not appear in the data source list after installation.

**Cause:** New Grafana Cloud instances on the **Fast** release channel may not yet have the ClickHouse plugin available. The Fast channel receives Grafana updates earlier, but plugin availability can lag behind.

**Solution:**

1. [Open a support ticket](https://grafana.com/profile/org#support) and request that your instance be moved to the **Steady** release channel.
2. After the channel change takes effect, reinstall or re-add the ClickHouse data source.
3. Once the plugin is working, you can discuss with support whether switching back to the Fast channel is safe for your use case.

#### Invalid protocol

**Error message:** "protocol is invalid, use native or http"

**Cause:** An unsupported protocol was specified in the data source configuration.

**Solution:**

1. Open the data source configuration in Grafana.
1. Set the **Protocol** to either `native` or `http`.
1. Use `native` (port 9000) for better performance or `http` (port 8123) for HTTP-based connectivity.

#### Invalid JSON configuration

**Error message:** "could not parse json"

**Cause:** The data source configuration contains invalid JSON syntax.

**Solution:**

1. If you are provisioning the data source via YAML/JSON files, validate the JSON syntax.
1. Use a JSON validator to check for syntax errors.
1. Ensure all string values are properly quoted and special characters are escaped.
1. Re-save the data source configuration through the Grafana UI.

#### Could not parse configuration values

**Error messages:**

- "could not parse port value"
- "could not parse secure value"
- "could not parse tlsSkipVerify value"
- "could not parse tlsAuth value"
- "could not parse tlsAuthWithCACert value"
- "could not parse forwardGrafanaHeaders value"

**Cause:** A configuration value could not be converted to the expected type (boolean or number).

**Solution:**

1. Verify that boolean values are set to `true` or `false` (without quotes in JSON, or as strings `"true"`/`"false"`).
1. Verify that numeric values like port are valid integers.
1. Re-configure the data source through the Grafana UI to ensure proper value types.

#### Invalid timeout values

**Error messages:**

- "invalid timeout: [value]"
- "invalid query timeout: [value]"

**Cause:** The dial timeout or query timeout value is not a valid integer.

**Solution:**

1. Open the data source configuration in Grafana.
1. Ensure the **Dial Timeout** and **Query Timeout** fields contain valid integer values (in seconds).
1. Remove any non-numeric characters from the timeout fields.

## Authentication errors

These errors indicate that the plugin reached the ClickHouse server but the provided credentials were rejected or missing.

#### Invalid username

**Error message:** "username is either empty or not set"

**Cause:** The username field is empty or was not configured in the data source settings.

**Solution:**

1. Open the data source configuration in Grafana.
2. Enter a valid ClickHouse username in the **Username** field.
3. Verify that the user exists in ClickHouse and has appropriate permissions.

#### Invalid password

**Error message:** "password is either empty or not set"

**Cause:** The password field is empty or was not configured when authentication requires a password.

**Solution:**

1. Open the data source configuration in Grafana.
2. Enter the correct password in the **Password** field.
3. Verify that the password matches the one configured in ClickHouse for the specified user.

#### JWT authentication requires a secure (TLS) connection

**Error message:** "JWT authentication requires a secure (TLS) connection"

**Cause:** **Forward OAuth Identity** is enabled but the data source does not have a secure (TLS) connection configured. Forwarding a user's OAuth token over an unencrypted connection would expose it to interception.

**Solution:**

1. Open the data source configuration in Grafana.
1. Enable **Secure connection**.
1. Set the **Port** to a TLS-enabled port (8443 for HTTP, 9440 for Native).
1. Configure a valid CA certificate if the ClickHouse server uses a self-signed certificate.

#### Forward OAuth Identity and Skip TLS Verify cannot be combined

**Error message:** "the \"Forward OAuth Identity\" and \"Skip TLS Verify\" options cannot be combined: forwarding a user token over an unverified TLS connection would expose it to interception"

**Cause:** Both **Forward OAuth Identity** and **Skip TLS Verify** are enabled. The plugin blocks this combination because an unverified TLS connection is vulnerable to man-in-the-middle attacks, and forwarding a real user's token over such a connection would expose it.

**Solution:**

1. Open the data source configuration in Grafana.
1. Disable **Skip TLS Verify**.
1. If the ClickHouse server uses a self-signed certificate, provide the CA certificate in the TLS settings instead of skipping verification.

#### No user identity for backend query (Forward OAuth Identity)

**Error message:** "this query carries no user identity but \"Forward OAuth Identity\" is enabled; it is running outside a user session (for example, an alert rule). Enable \"Allow service account fallback\" on the data source to let these queries run with the configured username/password, or ensure the request forwards a user OAuth token"

**Cause:** An alert rule, recording rule, or other backend operation attempted to query ClickHouse, but **Forward OAuth Identity** is enabled and the query has no user session to forward. By default the plugin rejects these queries rather than silently falling back to the shared service account.

**Solution:**

1. Open the data source configuration in Grafana.
1. In the **Database credentials** section, enable **Allow service account fallback**.
1. Ensure the configured username and password have the permissions needed by your alert queries.

{{< admonition type="note" >}}
Queries that fall back to the service account are not subject to per-user row policies, quotas, or query-log attribution. Scope the service account to the least privilege your alert queries require.
{{< /admonition >}}

## TLS/SSL certificate errors

These errors occur during the TLS handshake when certificates are malformed, expired, or not trusted.

#### Invalid CA certificate

**Error message:** "failed to parse TLS CA PEM certificate"

**Cause:** The CA certificate provided is not in valid PEM format or is corrupted.

**Solution:**

1. Verify that the CA certificate is in PEM format (begins with `-----BEGIN CERTIFICATE-----`).
2. Ensure the entire certificate content is copied, including the BEGIN and END markers.
3. Check that there are no extra spaces or line breaks in the certificate.
4. Regenerate the CA certificate if it may be corrupted.

#### Invalid client certificate

**Error message:** "tls: failed to find any PEM data in certificate input"

**Cause:** The client certificate or key provided is not in valid PEM format or is empty.

**Solution:**

1. Verify that both the client certificate and client key are in PEM format.
2. Ensure the client certificate begins with `-----BEGIN CERTIFICATE-----`.
3. Ensure the client key begins with `-----BEGIN PRIVATE KEY-----` or `-----BEGIN RSA PRIVATE KEY-----`.
4. Check that the certificate and key match (were generated together).
5. Verify that the entire content is copied without truncation.

## Permission and settings errors

These errors occur when the connection succeeds but the ClickHouse user lacks permission to modify settings that the plugin requires at query time.

#### Setting is locked (readonly)

**Error message:** "DB::Exception: Cannot modify 'max_execution_time': Setting is locked (in readonly mode)"

**Cause:** The ClickHouse user has `readonly = 1` but does not have permission to modify the `max_execution_time` setting, which the plugin's client needs to enforce query timeouts.

**Solution:**

1. Create a settings profile or constraint that allows `max_execution_time` to be changed in read-only mode:
   ```sql
   ALTER SETTINGS PROFILE grafana_reader
     SETTINGS readonly = 1,
     SETTINGS max_execution_time CHANGEABLE_IN_READONLY;
   ```
2. Assign this profile to the Grafana ClickHouse user.
3. Verify the fix by running `SELECT 1 SETTINGS max_execution_time = 30` as the Grafana user in `clickhouse-client`.

For more details on configuring permissions, refer to [ClickHouse user and permissions](/docs/plugins/grafana-clickhouse-datasource/<CLICKHOUSE_PLUGIN_VERSION>/configure/#clickhouse-user-and-permissions).

## Query builder issues

These issues affect the query builder's schema drop-downs and the SQL editor's autocomplete rather than query execution itself.

#### Empty database, table, or column drop-downs

**Symptoms:** The database, table, or column drop-downs in the query builder show no options, or they briefly attempt to load and then appear empty.

**Cause:** The plugin queries ClickHouse system tables (`system.databases`, `system.columns`) to populate these drop-downs. If the ClickHouse user lacks permission to read those system tables, or if a network or timeout issue prevents the query from completing, the drop-downs are empty without a visible error message in the panel. The error is logged only to the browser console.

**Solution:**

1. Open the browser developer console (**F12** > **Console**) and look for errors from the ClickHouse data source.
2. Verify the ClickHouse user has `SELECT` permission on `system.databases`, `system.tables`, and `system.columns`.
3. If the ClickHouse server is slow or under heavy load, the schema query may time out. Wait and try again, or optimize the server's load.
4. Test the data source connection with **Save & test** to confirm basic connectivity.

#### Column value suggestions time out on large tables

**Symptoms:** Autocomplete suggestions for column values in the query builder are slow or return no results.

**Cause:** The plugin runs `SELECT DISTINCT` queries for each column with `SETTINGS max_execution_time=10`. On tables with millions of rows or high-cardinality columns, this query can time out before completing.

**Solution:**

1. Use simpler filter values that you type manually rather than relying on autocomplete.
2. Create a materialized view or dictionary with pre-aggregated distinct values for frequently filtered columns.
3. Add a `clickhouse_adhoc_query` variable with a targeted `SELECT` query instead of relying on schema-driven suggestions.

#### JSON path suggestions are missing in the SQL editor

**Symptoms:** After you type a `JSON` column name and a dot in the SQL editor, the suggestions list shows macros and functions but no paths from the column.

**Cause:** The plugin discovers paths with `distinctJSONPathsAndTypes` over a sample of at most 100,000 rows (from the most recent 6 hours for the configured logs or traces table). The lookup returns nothing when the **Suggest Map keys and JSON paths** setting is disabled, when the ClickHouse user has no `SELECT` permission on the column, when the ClickHouse server is older than 24.9, or when the sample contains no rows. The editor does not show the failure. The ClickHouse error is in the response body of the failed `/api/ds/query` request in the browser's Network tab.

**Solution:**

1. Open the browser developer tools (**F12** > **Network**), type the column name and a dot again, and read the response of the `/api/ds/query` request whose body contains `distinctJSONPathsAndTypes`.
2. Enable **Suggest Map keys and JSON paths** in the data source settings.
3. Verify the ClickHouse user has `SELECT` permission on the `JSON` column.
4. Type the path manually. The editor accepts any path, suggested or not.

#### Log lines show the level instead of a JSON message

**Symptoms:** The **Log Message column** is a `JSON` column. Log lines show another field, such as the level, instead of the message. Searching the log body text fails with `Illegal type JSON of argument of function like`.

**Cause:** Grafana takes the log line from a text field, and the ClickHouse `LIKE` function does not accept `JSON` values. The query builder returns the `JSON` column as it is.

**Solution:** Add a `String` `ALIAS` column that returns the JSON as text, and set it as the **Log Message column**. To keep the JSON paths as fields, list the `JSON` column itself in **Attribute columns**:

```sql
ALTER TABLE logs ADD COLUMN BodyText String ALIAS toString(JsonBody);
```

An `ALIAS` column stores nothing; ClickHouse computes it from `JsonBody` when it is read. In the SQL editor, select `toString(JsonBody) AS body` instead of `JsonBody AS body`.

#### Fields from attribute columns are missing

**Symptoms:** A column is listed in **Attribute columns** in the data source settings, but its paths don't appear in the Fields list or the expanded log row.

**Cause:** The data source flattens a column only when it is a `JSON` or `Map` column and the query returns it under its own name. The query builder returns the **Log Message column** only as the log line (for example `JsonBody as "body"`), so a column that is both the log message and an attribute column is not flattened. A SQL editor query that leaves the column out, or returns it only under another name, has the same result. JSON stored as text in a `String` column is not flattened.

**Solution:**

1. If the column is also the **Log Message column**, set the log message to a `String` copy of it, as described in [Log lines show the level instead of a JSON message](#log-lines-show-the-level-instead-of-a-json-message). The column then flattens under its own name.
2. In the SQL editor, also select the column under its own name, for example `SELECT Timestamp AS timestamp, toString(JsonBody) AS body, JsonBody FROM logs`.
3. For JSON stored as text in a `String` column, add an `ALIAS` column that parses it, and list that column in **Attribute columns**. ClickHouse parses the text each time the column is read:

   ```sql
   ALTER TABLE logs ADD COLUMN BodyFields JSON ALIAS BodyStr::JSON;
   ```

## Query errors

These errors occur when a query is sent to ClickHouse but fails during parsing or execution.

#### ClickHouse database exception

**Error message:** "DB::Exception: [error details]"

**Cause:** ClickHouse returned an error while executing your query. Common causes include syntax errors, missing tables, or permission issues.

**Solution:**

1. Review the error message for specific details about the issue.
2. Verify your SQL syntax is correct for ClickHouse.
3. Check that referenced tables and columns exist.
4. Ensure the configured user has permission to access the requested data.
5. Test the query directly in `clickhouse-client` to isolate the issue.

#### Macro argument count error

**Error messages:**

- "$\_\_timeFilter expected 1 argument(s), received [n]"
- "$\_\_timeFilter_ms expected 1 argument(s), received [n]"
- "$\_\_dateFilter expected 1 argument(s), received [n]"
- "$\_\_dateTimeFilter expected 2 argument(s), received [n]"
- "$\_\_timeInterval expected 1 argument(s), received [n]"
- "$\_\_timeInterval_ms expected 1 argument(s), received [n]"
- "$\_\_timeFrom expected 1 argument(s), received [n]"
- "$\_\_timeTo expected 1 argument(s), received [n]"
- "$\_\_timeGroup expected 2 argument(s), received [n]"

**Cause:** A Grafana macro was used with the wrong number of arguments.

**Solution:**

1. Check the macro syntax in your query:
   - `$__timeFilter(column)` - requires 1 argument (the time column)
   - `$__timeFilter_ms(column)` - requires 1 argument (the time column for millisecond precision)
   - `$__dateFilter(column)` - requires 1 argument (the date column)
   - `$__dateTimeFilter(dateColumn, timeColumn)` - requires 2 arguments
   - `$__timeInterval(column)` - requires 1 argument (the time column)
   - `$__timeInterval_ms(column)` - requires 1 argument (the time column)
   - `$__timeFrom(column)` - at most 1 argument (the time column). `$__timeFrom()` returns the range start, like `$__fromTime`
   - `$__timeTo(column)` - at most 1 argument (the time column). `$__timeTo()` returns the range end, like `$__toTime`
   - `$__timeGroup(column, interval)` - requires 2 arguments (the time column and an interval such as `5m`)
2. Ensure arguments are separated by commas if multiple are required. The error message names the expected form.

#### SQL parse error

**Error message:** Parse error with line and column information

**Cause:** The SQL query contains syntax errors that could not be parsed.

**Solution:**

1. Review the error message for the specific line and column where the error occurred.
2. Check for common SQL syntax issues like missing commas, unmatched parentheses, or incorrect keywords.
3. Verify that ClickHouse-specific syntax is being used correctly.
4. Use the Query Builder mode to construct queries if you're unfamiliar with ClickHouse SQL.

## Ad hoc filter errors

These errors relate to the ad hoc filter variable type, which injects filters into queries at runtime using ClickHouse's `additional_table_filters` setting.

#### Unable to apply ad hoc filters

**Error message:** "Unable to apply ad hoc filters. Upgrade ClickHouse to >=22.7 or remove ad hoc filters for the dashboard."

**Cause:** Ad hoc filters require ClickHouse version 22.7 or higher, which introduced the `additional_table_filters` setting.

**Solution:**

1. Upgrade your ClickHouse server to version 22.7 or higher.
2. Alternatively, remove the ad hoc filter variable from your dashboard.
3. Use regular template variables as a workaround if upgrading is not possible.

#### Failed to get table from ad hoc query

**Error message:** "Failed to get table from adhoc query."

**Cause:** The plugin could not determine which table to apply ad hoc filters to from the query in the `clickhouse_adhoc_query` variable. A query that combines `SELECT` statements with `UNION`, `INTERSECT`, or `EXCEPT`, or that reads from a table function, has no single table.

**Solution:**

1. Ensure your query contains a valid `FROM` clause with a table name.
2. If the query combines `SELECT` statements or reads from a table function, change it to read from one table.
3. Explicitly specify the table in the ad hoc filter configuration variable.

#### An ad hoc filter isn't applied to a panel

**Symptoms:**

- A panel shows data that an ad hoc filter is meant to remove. An info icon in the panel header says that the filter isn't applied there.
- A panel fails with an "Unknown expression or function identifier" error for the filter key, for example `level`. This often happens after **Filter for value** in a logs panel.

**Cause:** The plugin adds ad hoc filters as a filter on the table each query reads. It leaves a filter out of a query whose table doesn't have the filter's column. A key that is an alias in the outer `SELECT`, such as `level` for `SeverityText AS level`, filters the aliased expression instead.

The plugin leaves out a filter on another alias unless the table has a column of that name. Examples are an alias in a subquery, a CTE, or a `JOIN` query, an aggregate alias such as `count() AS total`, and an alias whose expression reads another alias, such as `lower(sev) AS level`.

When the plugin can't read a table's columns with `DESC TABLE`, it applies every filter. ClickHouse then rejects a filter on a missing column with the error above.

**Solution:**

1. Define the alias in the outer `SELECT` that reads the table, or filter on a column of the table, for example `SeverityText` instead of `level`.
2. Check that the data source user can run `DESC TABLE` on the table the panel reads.
3. With **Hide table name in ad hoc filters** off, use a table-qualified key (`table.column`) so the filter applies only to the table it names. Refer to [How ad hoc filters apply to each query](/docs/plugins/grafana-clickhouse-datasource/<CLICKHOUSE_PLUGIN_VERSION>/template-variables/#how-ad-hoc-filters-apply-to-each-query).

#### An ad hoc filter matches other rows than the column's values

**Symptoms:**

- On one panel, an ad hoc filter matches nothing, or other rows than expected. The panel's `SELECT` gives a column's name to an expression, for example `formatReadableSize(memory_usage) AS memory_usage`.
- An info icon in the panel header says that the filter tests the query's expression rather than the column.

**Cause:** A filter whose key is an alias in the outer `SELECT` tests the aliased expression, also when the table has a column of that name. The values that the filter lists come from the column, and the filter compares a value with the expression's result, for example the formatted text `1.00 MiB`.

**Solution:**

1. With **Hide table name in ad hoc filters** off, choose the key with the table name, such as `query_log.memory_usage`, to filter on the column.
2. Or give the expression another alias, such as `formatReadableSize(memory_usage) AS memory`, so that the key names the column again.

#### Ad hoc filters produce incorrect or missing results

**Symptoms:**

- Filters on column names that contain dots (for example, `raw.log.CONTEXT.subscriber`) are truncated to just the first segment (for example, `raw`), producing invalid or overly broad filters.
- Filters silently stop being applied when the query contains a complex multi-condition `WHERE` clause. The `SETTINGS additional_table_filters` injection stops working entirely, and no error is shown.

**Solution:**

1. **Upgrade to plugin v4.12.0 or later.** Both issues were fixed in v4.12.0:
   - Column names with dots are now handled correctly ([#1481](https://github.com/grafana/clickhouse-datasource/pull/1481)).
   - You can now manually control where ad hoc filters are placed in a query, which prevents silent injection failures in complex `WHERE` clauses ([#1488](https://github.com/grafana/clickhouse-datasource/pull/1488)).
2. **Manual filter placement (v4.12.0+):** If you have a complex query where automatic filter injection fails, use the `$__adHocFilters('table_name')` macro to explicitly specify where filters are applied. Place it in the `SETTINGS` clause. For details and examples, refer to [Apply ad hoc filters manually](/docs/plugins/grafana-clickhouse-datasource/<CLICKHOUSE_PLUGIN_VERSION>/template-variables/#apply-ad-hoc-filters-manually-with-__adhocfilters).
3. **Older plugin versions:** If you cannot upgrade, avoid column names with dots in ad hoc filters (use a ClickHouse [alias](https://clickhouse.com/docs/en/sql-reference/statements/create/table#alias) to flatten nested paths), and simplify complex `WHERE` clauses or move them into a subquery.

#### Invalid ad hoc filter

**Error message:** "Invalid adhoc filter will be ignored: [filter details]"

**Cause:** An ad hoc filter is missing required fields (key, operator, or value).

**Solution:**

1. Verify that all ad hoc filters have a key (column name), operator, and value specified.
2. Check the filter configuration in your dashboard variables.
3. Remove any incomplete filter definitions.

## Log context errors

These errors appear when using the log context panel, which fetches surrounding log lines for a selected row.

#### Missing query for log context

**Error message:** "Missing query for log context"

**Cause:** The log context feature was invoked without a valid query.

**Solution:**

1. Ensure you're using the log context feature with a valid logs query.
2. Verify that the query is using the Builder editor mode.

#### Missing log context options

**Error message:** "Missing log context options for query"

**Cause:** Required options for log context (direction or limit) are missing.

**Solution:**

1. This is typically an internal error. Try refreshing the page.
2. If the issue persists, report it as a bug.

#### Log context only works for builder queries

**Error message:** "Log context feature only works for builder queries"

**Cause:** The log context feature was invoked on a SQL editor query instead of a Builder query.

**Solution:**

1. Switch your query from **SQL Editor** mode to **Builder** mode.
2. Configure your logs query using the Builder interface.

#### Missing time column for log context

**Error message:** "Missing time column for log context"

**Cause:** The query doesn't have a time column configured, which is required for log context.

**Solution:**

1. In the Query Builder, ensure you've selected a column with the **Time** hint.
2. Verify that your logs table has a timestamp column and it's properly configured.

#### Unable to match log context columns

**Error message:** "Unable to match any log context columns"

**Cause:** None of the configured context columns could be matched from the current log row's data frame.

**Solution:**

1. Verify that the **Context Columns** are configured in the data source settings under Logs configuration.
2. Ensure the configured context column names match the actual column names in your query results.
3. Check that the context columns are included in your SELECT statement.

## Proxy and Private Data Connect (PDC) errors

These errors relate to Private Data Connect, which tunnels connections from Grafana Cloud to ClickHouse servers behind a firewall.

#### Unable to cast SOCKS proxy dialer

**Error message:** "unable to cast SOCKS proxy dialer to context proxy dialer"

**Cause:** There was an issue initializing the secure SOCKS proxy connection for Private Data Connect (PDC).

**Solution:**

1. Verify your PDC configuration is correct.
2. Check that the SOCKS proxy is properly configured and accessible.
3. Review Grafana server logs for more detailed error information.
4. Ensure your Grafana version supports the PDC feature.

#### PDC connection fails with no agent logs

**Error message:** "check PDC agent logs" (but no relevant logs appear in the PDC agent pod)

**Cause:** The PDC agent accepted the connection request but could not forward it to the target database. This commonly happens when the agent's authentication token has expired or become stale, or when the agent pod was restarted without refreshing credentials.

**Solution:**

1. Restart the PDC agent pod to force a fresh token handshake.
2. If using Kubernetes, delete the pod and let the deployment recreate it:
   ```bash
   kubectl delete pod <pdc-agent-pod-name> -n <namespace>
   ```
3. Regenerate or refresh the PDC agent token in the Grafana Cloud portal, then redeploy the agent with the new token.
4. After restarting, verify the agent logs show a successful registration message before retrying the data source connection.
5. Confirm that the PDC agent can reach the ClickHouse server on the required port from within its network.

#### Alerting times out via PDC while dashboards work

**Error message:** "i/o timeout", "datasourceError", or alert rule evaluations fail while dashboard queries using the same data source succeed.

**Cause:** Alert rule evaluation uses a different backend code path than dashboard queries. In some configurations, the PDC connection is available for interactive queries but the alerting backend cannot establish or maintain the tunneled connection, causing timeouts specifically for alert evaluations.

**Solution:**

1. Ensure you are using the **Grafana ClickHouse plugin** (`grafana-clickhouse-datasource`), not a community or third-party ClickHouse plugin. The Grafana plugin has better PDC compatibility for backend operations like alerting.
2. Upgrade to the latest plugin version. PDC-related alerting fixes have been included in recent releases.
3. Verify the PDC agent is healthy and not silently disconnected (refer to [PDC connection fails with no agent logs](#pdc-connection-fails-with-no-agent-logs) above).
4. Check the Grafana alerting logs for detailed timeout or connection errors by filtering for the data source name or UID.

#### Stale PDC token: metrics suddenly lost

**Symptoms:** ClickHouse dashboards that were previously working stop loading data. The PDC agent pod appears to be running, but all queries return errors or empty results. No obvious error is shown in Grafana.

**Cause:** The PDC agent's authentication token has expired. The agent pod continues running but can no longer relay connections to Grafana Cloud. This can happen silently, with no alerts from the agent itself.

**Solution:**

1. Restart the PDC agent pod to trigger a fresh token handshake:
   ```bash
   kubectl delete pod <pdc-agent-pod-name> -n <namespace>
   ```
2. If restarting doesn't resolve it, regenerate the PDC agent token in the Grafana Cloud portal and redeploy the agent with the new token.
3. After the agent is back, click **Save & test** on the data source to confirm connectivity.
4. To prevent recurrence, set up monitoring on the PDC agent pod, for example, a liveness probe or periodic health check that verifies the agent can relay a test query.

## Header parsing errors

These errors occur when the plugin cannot parse forwarded HTTP headers from Grafana. They typically affect configurations that use **Forward Grafana HTTP headers**.

#### Couldn't parse message as args

**Error message:** "Couldn't parse message as args"

**Cause:** The plugin could not parse the forwarded headers message.

**Solution:**

1. This is typically an internal error related to header forwarding.
2. Check if **Forward Grafana Headers** is enabled and configured correctly.
3. Review Grafana server logs for more details.

#### Couldn't parse Grafana HTTP headers

**Error message:** "Couldn't parse grafana HTTP headers"

**Cause:** The Grafana HTTP headers could not be parsed from the request.

**Solution:**

1. Verify the header forwarding configuration.
2. Check that custom HTTP headers are properly formatted.
3. Review the data source configuration for any malformed header entries.

## Data display issues

These issues affect how query results are rendered in Grafana panels rather than query execution itself.

#### Timestamp millisecond precision lost

**Symptoms:** ClickHouse `DateTime64` timestamps with millisecond (or higher) precision display in Grafana with only second-level granularity. Milliseconds are truncated or shown as `.000` in both Explore and dashboard panels.

**Cause:** This is a known Grafana platform limitation. Grafana's default time formatter displays timestamps at second precision regardless of the underlying data. The ClickHouse plugin returns the full-precision value, but Grafana's display layer truncates it.

**Workaround for dashboards:**

1. Add a [Convert field type](https://grafana.com/docs/grafana/latest/panels-visualizations/query-transform-data/transform-data/#convert-field-type) transformation to the panel.
2. Set the time column's format to a pattern that includes milliseconds, for example `YYYY-MM-DD HH:mm:ss.SSS`.

**Workaround for Explore:**

There is currently no transformation support in Explore. As an alternative, you can cast the timestamp to a string with millisecond precision directly in the SQL query:

```sql
SELECT
  formatDateTime(timestamp, '%Y-%m-%d %H:%i:%S') || '.' || toString(toUnixTimestamp64Milli(timestamp) % 1000) AS timestamp_ms,
  message
FROM my_table
WHERE $__timeFilter(timestamp)
```

{{< admonition type="note" >}}
This is a Grafana platform limitation, not specific to the ClickHouse plugin. A feature request for native sub-second display has been filed with the Grafana team.
{{< /admonition >}}

## Upgrade and compatibility issues

These issues can occur after upgrading the plugin version or the Grafana version.

#### v3 to v4 migration problems

**Symptoms:** After upgrading from plugin v3 to v4, data source settings appear to be missing (blank host, no timeout), or saved dashboard queries no longer load in the query editor.

**Cause:** Plugin v4 renamed several configuration fields (`server` to `host`, `timeout` to `dialTimeout`) and restructured the query model (the `queryType` field changed from `sql`/`builder` to the new `editorType` format). The plugin includes automatic migration logic, but in some cases, especially with provisioned data sources, the migration may not run until the configuration page is opened.

**Solution:**

1. Open the data source configuration page in Grafana, then click **Save & test**. This triggers the frontend migration that copies v3 field values to v4 fields.
2. If provisioning via YAML or Terraform, update the field names manually:
   - `server` → `host`
   - `timeout` → `dialTimeout`
3. For dashboard queries that fail to load, open the dashboard and re-save it. The plugin automatically migrates v3 query formats to v4 when the query editor loads.
4. If individual panels still show errors, switch to the **SQL Editor** tab, verify the query, and re-save the panel.

#### Queries with template variables fail or return different rows after an upgrade

**Symptoms:** After a plugin upgrade, a query that uses a template variable fails with a ClickHouse syntax error at `\'`. A filter or a regular expression with a variable can also return different rows.

**Cause:** The plugin escapes each variable value for a ClickHouse string literal. It changes `\` to `\\` and `'` to `\'`. Earlier plugin versions inserted the value with no change. A value with no `'` and no `\` gives the same query as before.

**Solution:**

1. If a variable inserts SQL text, change the reference to the `raw` format. For example, change `WHERE $filter` with the value `status = 'ok'` to `WHERE ${filter:raw}`.
2. If you escaped a variable value by hand, remove the extra characters. For example, change `O''Brien` to `O'Brien`, or `\\bword\\b` to `\bword\b`.

For more information, refer to [Variable syntax in queries](/docs/plugins/grafana-clickhouse-datasource/<CLICKHOUSE_PLUGIN_VERSION>/template-variables/#variable-syntax-in-queries).

#### Log volume not showing in SQL editor

**Symptoms:** The log volume histogram does not appear above log results when using the SQL editor in Explore. It works in the query builder.

**Cause:** The plugin declined to aggregate the query because it could not guarantee a correct count. It declines when any of the following apply:

- No default log columns are configured for the data source, so there is no timestamp column to bucket on.
- The query does not select the configured timestamp column as its first column, selects it as an expression rather than a plain column reference, or qualifies it (`l.Timestamp`).
- The query is `SELECT *` over anything other than the configured logs table, including a table function, a subquery, a join, a table variable, or a CTE that shadows the table name. The plugin cannot know which columns such a query returns.
- The query uses a construct that changes which rows exist and so cannot be aggregated safely: `SETTINGS`, `LIMIT n BY`, `WITH FILL`, `WITH TOTALS`, `WITH ROLLUP`, `WITH CUBE`, a set operation (`UNION`, `INTERSECT`, or `EXCEPT`), `INTO OUTFILE`, an interval macro such as `$__timeInterval`, a statement macro such as `$__columns`, or more than one statement.
- The query ends in a trailing `LIMIT`, `OFFSET` or `FORMAT` whose argument the plugin cannot parse, such as `LIMIT (500)` or `LIMIT ${maxRows}`. Leaving a row cap inside the aggregate would leave every bucket short.
- A `WITH` clause defines a CTE whose name shadows the configured logs table, so a `SELECT *` over it does not read that table's columns.
- A projected column is aliased using a backslash escape, such as `AS "a\"b"`, which the plugin cannot reproduce exactly.
- Only a lower-precision _filter_ timestamp column is configured. Its values are typically day-aligned, so no cast can bucket them below a day.

Because Grafana renders a single histogram for the whole panel, one query that cannot be aggregated causes every query in that panel to fall back, including query builder queries.

On **Grafana 12.4.0 or later** a declined query falls back to Grafana's row-based histogram, which counts only the rows your query returned. On earlier versions the aggregated histogram still works when the query is accepted, but a declined query shows no volume chart at all.

**Solution:**

1. Configure the default log table and columns under **Logs** in the data source settings.
2. Select the configured timestamp column first in your query, for example `SELECT Timestamp, Body, SeverityText FROM otel_logs WHERE ...`, rather than `SELECT *`.
3. Upgrade to Grafana 12.4.0 or later so declined queries fall back instead of showing nothing.
4. Alternatively, switch the query to the **Builder** editor mode.

#### Connection pool saturation (sudden slowness)

**Symptoms:** Queries become progressively slower or time out under concurrent load, even though individual queries run quickly when tested in isolation. The ClickHouse server itself is not overloaded.

**Cause:** The plugin uses a connection pool with default limits: **50 max open connections**, **25 max idle connections**, and **5-minute connection lifetime**. When many dashboard panels, alert rules, or concurrent users exhaust the pool, new queries queue until a connection becomes available.

**Solution:**

1. Reduce the number of concurrent queries by consolidating dashboard panels or staggering alert evaluation groups.
2. Increase the connection pool limits by adding custom settings in the data source provisioning configuration:
   ```yaml
   jsonData:
     maxOpenConns: '100'
     maxIdleConns: '50'
     connMaxLifetime: '10'
   ```
3. Monitor the ClickHouse server's `system.metrics` table (`CurrentMetric_TCPConnection`) to see whether the connection count from Grafana is approaching the server-side limit.
4. If using HTTP protocol, check whether a reverse proxy between Grafana and ClickHouse has its own connection limits.

## Get additional help

If you continue to experience issues after trying the solutions in this guide:

1. Check the [ClickHouse documentation](https://clickhouse.com/docs) for database-specific issues.
2. Review the Grafana server logs for more detailed error messages.
3. Search or create issues in the [grafana-clickhouse-datasource GitHub repository](https://github.com/grafana/clickhouse-datasource).
4. Visit the [Grafana Community forums](https://community.grafana.com/) for community support.
