# Macro conformance

- From: 2024-01-01T00:00:00Z
- To: 2024-01-02T00:00:00Z
- Interval: 5m0s
- IntervalMS: 300000
- Table: `metrics`
- Column: `value`

| Case | Invocation | Output |
|---|---|---|
| `$__interval` | `$__interval` | `5m` |
| `$__interval_ms` | `$__interval_ms` | `300000` |
| `$__interval_s` | `$__interval_s` | `300` |
| `$__table` | `$__table` | `metrics` |
| `$__column` | `$__column` | `value` |
| `$__fromTime` | `$__fromTime` | `toDateTime(1704067200)` |
| `$__toTime` | `$__toTime` | `toDateTime(1704153600)` |
| `$__fromTime_ms` | `$__fromTime_ms` | `fromUnixTimestamp64Milli(1704067200000)` |
| `$__toTime_ms` | `$__toTime_ms` | `fromUnixTimestamp64Milli(1704153600000)` |
| `$__timeFrom` | `$__timeFrom` | `toDateTime(1704067200)` |
| `$__timeFrom()` | `$__timeFrom()` | `toDateTime(1704067200)` |
| `$__timeFrom(created_at)` | `$__timeFrom(created_at)` | `created_at >= toDateTime(1704067200)` |
| `$__timeFrom(if(name = 'O\\'Brien', closed_at, created_at))` | `$__timeFrom(if(name = 'O\\'Brien', closed_at, created_at))` | `if(name = 'O\\'Brien', closed_at, created_at) >= toDateTime(1704067200)` |
| `$__timeTo` | `$__timeTo` | `toDateTime(1704153600)` |
| `$__timeTo()` | `$__timeTo()` | `toDateTime(1704153600)` |
| `$__timeTo(created_at)` | `$__timeTo(created_at)` | `created_at <= toDateTime(1704153600)` |
| `$__timeFilter()` | `$__timeFilter()` | `error: macro $__timeFilter(): unexpected number of arguments: $__timeFilter expected 1 argument(s), received 0, usage: $__timeFilter(timeColumn)` |
| `$__timeFilter(created_at)` | `$__timeFilter(created_at)` | `created_at >= toDateTime(1704067200) AND created_at <= toDateTime(1704153600)` |
| `$__timeFilter(COALESCE(a, b))` | `$__timeFilter(COALESCE(a, b))` | `COALESCE(a, b) >= toDateTime(1704067200) AND COALESCE(a, b) <= toDateTime(1704153600)` |
| `$__timeFilter(coalesce(closed_at, $__toTime))` | `$__timeFilter(coalesce(closed_at, $__toTime))` | `coalesce(closed_at, toDateTime(1704153600)) >= toDateTime(1704067200) AND coalesce(closed_at, toDateTime(1704153600)) <= toDateTime(1704153600)` |
| `$__timeFilter(if(name = 'O\\'Brien', closed_at, created_at))` | `$__timeFilter(if(name = 'O\\'Brien', closed_at, created_at))` | `if(name = 'O\\'Brien', closed_at, created_at) >= toDateTime(1704067200) AND if(name = 'O\\'Brien', closed_at, created_at) <= toDateTime(1704153600)` |
| `$__timeFilter(parseDateTimeBestEffort(JSONExtractString(raw, 'it\\'s')))` | `$__timeFilter(parseDateTimeBestEffort(JSONExtractString(raw, 'it\\'s')))` | `parseDateTimeBestEffort(JSONExtractString(raw, 'it\\'s')) >= toDateTime(1704067200) AND parseDateTimeBestEffort(JSONExtractString(raw, 'it\\'s')) <= toDateTime(1704153600)` |
| `$__timeFilter_ms(created_at)` | `$__timeFilter_ms(created_at)` | `created_at >= fromUnixTimestamp64Milli(1704067200000) AND created_at <= fromUnixTimestamp64Milli(1704153600000)` |
| `$__timeFilter_ms(COALESCE(a, b))` | `$__timeFilter_ms(COALESCE(a, b))` | `COALESCE(a, b) >= fromUnixTimestamp64Milli(1704067200000) AND COALESCE(a, b) <= fromUnixTimestamp64Milli(1704153600000)` |
| `$__dateFilter(created_date)` | `$__dateFilter(created_date)` | `created_date >= toDate('2024-01-01') AND created_date <= toDate('2024-01-02')` |
| `$__dateFilter(COALESCE(a, b))` | `$__dateFilter(COALESCE(a, b))` | `COALESCE(a, b) >= toDate('2024-01-01') AND COALESCE(a, b) <= toDate('2024-01-02')` |
| `$__dateTimeFilter(created_date, created_at)` | `$__dateTimeFilter(created_date, created_at)` | `(created_date >= toDate('2024-01-01') AND created_date <= toDate('2024-01-02')) AND (created_at >= toDateTime(1704067200) AND created_at <= toDateTime(1704153600))` |
| `$__dateTimeFilter(toDate(COALESCE(a, b)), COALESCE(a, b))` | `$__dateTimeFilter(toDate(COALESCE(a, b)), COALESCE(a, b))` | `(toDate(COALESCE(a, b)) >= toDate('2024-01-01') AND toDate(COALESCE(a, b)) <= toDate('2024-01-02')) AND (COALESCE(a, b) >= toDateTime(1704067200) AND COALESCE(a, b) <= toDateTime(1704153600))` |
| `$__dateTimeFilter(if(name = 'O\\'Brien', d1, d2), if(name = 'O\\'Brien', t1, t2))` | `$__dateTimeFilter(if(name = 'O\\'Brien', d1, d2), if(name = 'O\\'Brien', t1, t2))` | `(if(name = 'O\\'Brien', d1, d2) >= toDate('2024-01-01') AND if(name = 'O\\'Brien', d1, d2) <= toDate('2024-01-02')) AND (if(name = 'O\\'Brien', t1, t2) >= toDateTime(1704067200) AND if(name = 'O\\'Brien', t1, t2) <= toDateTime(1704153600))` |
| `$__dt(created_date, created_at)` | `$__dt(created_date, created_at)` | `(created_date >= toDate('2024-01-01') AND created_date <= toDate('2024-01-02')) AND (created_at >= toDateTime(1704067200) AND created_at <= toDateTime(1704153600))` |
| `$__timeInterval(created_at)` | `$__timeInterval(created_at)` | `toStartOfInterval(toDateTime(created_at), INTERVAL 300 second)` |
| `$__timeInterval(COALESCE(a, b))` | `$__timeInterval(COALESCE(a, b))` | `toStartOfInterval(toDateTime(COALESCE(a, b)), INTERVAL 300 second)` |
| `$__timeInterval_ms(created_at)` | `$__timeInterval_ms(created_at)` | `toStartOfInterval(toDateTime64(created_at, 3), INTERVAL 300000 millisecond)` |
| `$__timeGroup(created_at, 5m)` | `$__timeGroup(created_at, 5m)` | `toStartOfInterval(toDateTime(created_at), INTERVAL 300 second)` |
| `$__timeGroup(created_at, '5m')` | `$__timeGroup(created_at, '5m')` | `toStartOfInterval(toDateTime(created_at), INTERVAL 300 second)` |
| `$__timeGroup(created_at, 1d)` | `$__timeGroup(created_at, 1d)` | `toStartOfInterval(toDateTime(created_at), INTERVAL 86400 second)` |
| `$__timeGroup(COALESCE(a, b), 1h)` | `$__timeGroup(COALESCE(a, b), 1h)` | `toStartOfInterval(toDateTime(COALESCE(a, b)), INTERVAL 3600 second)` |
| `$__fromGrafanaInterval(5m)` | `$__fromGrafanaInterval(5m)` | `5 minute` |
| `$__fromGrafanaInterval('5m')` | `$__fromGrafanaInterval('5m')` | `5 minute` |
| `engine: unknown macro passes through` | `SELECT $__conformanceUnknown(a, b)` | `SELECT $__conformanceUnknown(a, b)` |
| `engine: macro inside a line comment` | `SELECT 1 -- $__conformanceProbe` | ` SELECT 1                        ` |
| `engine: macro inside a block comment` | `SELECT /* $__conformanceProbe */ 1` | `SELECT                           1` |
| `engine: trailing SQLCommenter tag` | `SELECT $__conformanceProbe /*traceparent='00-0af7651916cd43dd8448eb211c80319c-b7ad6b7169203331-01'*/` | `SELECT PROBE /*traceparent='00-0af7651916cd43dd8448eb211c80319c-b7ad6b7169203331-01'*/` |
