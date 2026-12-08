import { expect, test } from '@grafana/plugin-e2e';
import type { Page, Request } from '@playwright/test';
import { createTestDataSources, deleteTestDataSources, TestDataSource } from '../helpers/datasources';
import { FIXTURE_FROM_ISO, FIXTURE_TO_ISO, isCloudRun } from '../helpers/env';
import { exploreUrl } from '../helpers/explore';

// ---------------------------------------------------------------------------
// Map key and JSON path discovery on the logs table of a data source
//
// The compact view's Add filter lists the keys of a Map column and the paths of
// a JSON column from at most a sample of the rows in the dashboard time range,
// on the time column of the data source's logs table. Unit tests in
// CHDatasource.test.ts cover the SQL with a mocked datasource. Only E2E can
// confirm that the keys of data older than the last 6 hours reach the popover
// and that the lookup ClickHouse runs reads at most the sample.
//
// Fixtures: e2e_test.json_events (tests/fixtures/seed.sql) and
// e2e_test.map_events (tests/fixtures/map_events.sql), both on 2024-03-15.
// ---------------------------------------------------------------------------

/** The fixture window as the fromUnixTimestamp bounds of the lookup. */
const WINDOW = `>= fromUnixTimestamp(${Date.parse(FIXTURE_FROM_ISO) / 1000}) AND "timestamp" <= fromUnixTimestamp(${Date.parse(FIXTURE_TO_ISO) / 1000})`;

function logsDataSource(uid: string, name: string, table: string): TestDataSource {
  return {
    uid,
    name,
    jsonData: {
      database: 'e2e_test',
      configMode: 'single-table',
      signalType: 'logs',
      logs: {
        defaultDatabase: 'e2e_test',
        defaultTable: table,
        otelEnabled: false,
        filterTimeColumn: 'timestamp',
        timeColumn: 'timestamp',
      },
    },
  };
}

const JSON_DATASOURCE = logsDataSource(
  'clickhouse-e2e-discovery-json',
  'ClickHouse Discovery JSON (e2e)',
  'json_events'
);
const MAP_DATASOURCE = logsDataSource('clickhouse-e2e-discovery-map', 'ClickHouse Discovery Map (e2e)', 'map_events');

/** Every rawSql of an /api/ds/query request, or '' for any other request. */
function requestSql(request: Request): string {
  if (request.method() !== 'POST' || !request.url().includes('/api/ds/query')) {
    return '';
  }
  const queries: Array<{ rawSql?: string }> = request.postDataJSON()?.queries ?? [];
  return queries.map((query) => query.rawSql ?? '').join('\n');
}

/** Opens the compact view's Add filter on the fixture window and picks the column. */
async function pickFilterColumn(page: Page, datasourceUid: string, column: string) {
  await page.goto(exploreUrl({ datasourceUid, from: FIXTURE_FROM_ISO, to: FIXTURE_TO_ISO }));
  await page.getByRole('button', { name: 'Switch to compact view' }).click();
  await page.getByRole('button', { name: 'Add filter' }).click();
  await page.getByPlaceholder('Select column...').click();
  await page.keyboard.type(column);
  await page
    .getByRole('option', { name: new RegExp(`^${column}`) })
    .first()
    .click();
}

test.describe('Map key and JSON path discovery on the logs table', () => {
  test.describe.configure({ mode: 'serial' });

  test.beforeAll(async () => {
    if (isCloudRun) {
      return;
    }
    await deleteTestDataSources([JSON_DATASOURCE, MAP_DATASOURCE]);
    await createTestDataSources([JSON_DATASOURCE, MAP_DATASOURCE]);
  });

  test.afterAll(async () => {
    if (isCloudRun) {
      return;
    }
    await deleteTestDataSources([JSON_DATASOURCE, MAP_DATASOURCE]);
  });

  test.beforeEach(() => {
    test.skip(
      isCloudRun,
      'Depends on the local e2e_test.json_events and e2e_test.map_events fixtures (tests/fixtures/seed.sql, map_events.sql) loaded via the e2e-data-loader Docker service, which is not available on Cloud.'
    );
  });

  test('lists the JSON paths of a sample of the rows in the time range', async ({ page }) => {
    const lookup = page.waitForRequest((request) => requestSql(request).includes('JSONAllPaths("attributes")'));
    await pickFilterColumn(page, JSON_DATASOURCE.uid, 'attributes');

    const sql = requestSql(await lookup);
    expect(sql).toContain(`WHERE "timestamp" ${WINDOW} LIMIT 100000`);

    await page.getByPlaceholder('Type or select path...').click();
    await expect(page.getByRole('option', { name: 'user_id', exact: true })).toBeVisible();
    await expect(page.getByRole('option', { name: 'http.status_code', exact: true })).toBeVisible();
  });

  test('lists the Map keys of a sample of the rows in the time range', async ({ page }) => {
    const lookup = page.waitForRequest((request) => requestSql(request).includes('mapKeys("labels")'));
    await pickFilterColumn(page, MAP_DATASOURCE.uid, 'labels');

    const sql = requestSql(await lookup);
    expect(sql).toContain(`WHERE "timestamp" ${WINDOW} LIMIT 100000`);

    await page.getByPlaceholder('Type or select key...').click();
    await expect(page.getByRole('option', { name: 'http.method', exact: true })).toBeVisible();
    await expect(page.getByRole('option', { name: 'job.name', exact: true })).toBeVisible();
  });
});
