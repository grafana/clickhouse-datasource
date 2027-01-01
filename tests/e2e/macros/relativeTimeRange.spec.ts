import { expect, test } from '@grafana/plugin-e2e';

import { createTestDataSources, deleteTestDataSources } from '../helpers/datasources';
import { FIXTURE_FROM_ISO, FIXTURE_TO_ISO, isCloudRun } from '../helpers/env';
import { exploreUrl } from '../helpers/explore';
import { executedSql, frameValues } from '../helpers/queryResponse';
import { runSqlAndGetBody } from '../helpers/sqlEditor';

// Relative time ranges on server time (the useServerTimeForRelativeRanges data source option).
//
// Unless the option is off, the time macros render a relative range such as "Last 6 hours" with
// now() instead of the timestamps Grafana resolved it to. Grafana gives the backend only the
// timestamps, so the frontend attaches the range as the time picker has it to each query. Unit
// tests cover what the frontend attaches (CHDatasource.test.ts) and what the backend renders from
// it (pkg/macros/relative_test.go). They cannot prove that Grafana hands the plugin the time
// picker's range in that form, in every Grafana version the plugin supports. Each test here runs
// the macros through the full Explore round trip and reads the SQL that ran.
//
// Data sources: the base e2e data source, which leaves the option at its default, and one created
// here on the same connection with the option off. Connection settings are inherited from the base
// e2e data source; a password cannot be inherited, hence the Cloud skip of that test.

const GRAFANA_TIME_DATASOURCE = {
  uid: 'clickhouse-e2e-grafana-time',
  name: 'ClickHouse Grafana Time (e2e)',
};

// The length of the range in seconds and in milliseconds.
const RANGE_LENGTH_SQL =
  'SELECT toUnixTimestamp($__toTime) - toUnixTimestamp($__fromTime) AS seconds, ' +
  'toUnixTimestamp64Milli($__toTime_ms) - toUnixTimestamp64Milli($__fromTime_ms) AS milliseconds';

const SIX_HOURS_S = 6 * 60 * 60;

test.describe('Relative time ranges on server time', () => {
  // Serial keeps every test in one worker so the beforeAll/afterAll datasource lifecycle cannot
  // race a test running in a parallel worker.
  test.describe.configure({ mode: 'serial' });

  test.beforeAll(async () => {
    if (isCloudRun) {
      return;
    }
    await deleteTestDataSources([GRAFANA_TIME_DATASOURCE]);
    await createTestDataSources([{ ...GRAFANA_TIME_DATASOURCE, jsonData: { useServerTimeForRelativeRanges: false } }]);
  });

  test.afterAll(async () => {
    if (isCloudRun) {
      return;
    }
    await deleteTestDataSources([GRAFANA_TIME_DATASOURCE]);
  });

  test('a relative range is rendered with now()', async ({ page, explorePage }) => {
    await page.goto(exploreUrl({ from: 'now-6h', to: 'now' }));
    const body = await runSqlAndGetBody(page, explorePage, RANGE_LENGTH_SQL);

    const sql = executedSql(body);
    expect(sql).toContain(`toUnixTimestamp(now()) - toUnixTimestamp(subtractSeconds(now(), ${SIX_HOURS_S}))`);
    expect(sql).toContain(
      `toUnixTimestamp64Milli(now64(3)) - toUnixTimestamp64Milli(subtractMilliseconds(now64(3), ${SIX_HOURS_S * 1000}))`
    );
    // The range is as long as the one of the time picker, to the millisecond: the length is the
    // one of the range, whenever Grafana read the clock for each end.
    expect(frameValues(body)).toEqual([[SIX_HOURS_S], [SIX_HOURS_S * 1000]]);
  });

  test('an end before now and a rounded start are each rendered on their own', async ({ page, explorePage }) => {
    await page.goto(exploreUrl({ from: 'now/d', to: 'now-5m' }));
    const body = await runSqlAndGetBody(page, explorePage, 'SELECT $__fromTime AS from_time, $__toTime AS to_time');

    // The start of the day stays a timestamp: it is the same at every refresh as it is.
    expect(executedSql(body)).toMatch(
      /^SELECT toDateTime\(\d+\) AS from_time, subtractSeconds\(now\(\), 300\) AS to_time$/
    );
  });

  test('a range with fixed ends is rendered with its timestamps', async ({ page, explorePage }) => {
    await page.goto(exploreUrl({ from: FIXTURE_FROM_ISO, to: FIXTURE_TO_ISO }));
    const body = await runSqlAndGetBody(page, explorePage, 'SELECT $__fromTime AS from_time, $__toTime AS to_time');

    expect(executedSql(body)).toBe(
      `SELECT toDateTime(${Date.parse(FIXTURE_FROM_ISO) / 1000}) AS from_time, ` +
        `toDateTime(${Date.parse(FIXTURE_TO_ISO) / 1000}) AS to_time`
    );
  });

  test('a relative range is rendered with its timestamps when the option is off', async ({ page, explorePage }) => {
    test.skip(isCloudRun, 'The data source is created without a password, which the Cloud connection needs.');
    await page.goto(exploreUrl({ datasourceUid: GRAFANA_TIME_DATASOURCE.uid, from: 'now-6h', to: 'now' }));
    const body = await runSqlAndGetBody(page, explorePage, RANGE_LENGTH_SQL);

    const sql = executedSql(body);
    expect(sql).toMatch(/toUnixTimestamp\(toDateTime\(\d+\)\) - toUnixTimestamp\(toDateTime\(\d+\)\)/);
    expect(sql).not.toContain('now');
    // The timestamps are the ones Grafana resolved the range to. Explore reads the clock once for
    // each end, so they can be a few milliseconds more or less than six hours apart, and a second
    // more or less if a second begins in between.
    const [[seconds], [milliseconds]] = frameValues(body) as number[][];
    expect(Math.abs(milliseconds - SIX_HOURS_S * 1000)).toBeLessThan(1000);
    expect(Math.abs(seconds - SIX_HOURS_S)).toBeLessThanOrEqual(1);
  });
});
