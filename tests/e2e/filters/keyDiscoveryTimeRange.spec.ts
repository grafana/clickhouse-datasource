import { expect, test } from '@grafana/plugin-e2e';
import type { Page, Request } from '@playwright/test';
import { FilterOperator, QueryType, StringFilter } from '../../../src/types/queryBuilder';
import { pluginVersion } from '../../../src/utils/version';
import { builderFieldRow } from '../helpers/builder';
import { createTestDataSources, deleteTestDataSources, TestDataSource } from '../helpers/datasources';
import { FIXTURE_FROM_ISO, FIXTURE_TO_ISO, isCloudRun } from '../helpers/env';
import { exploreUrl } from '../helpers/explore';

// ---------------------------------------------------------------------------
// Map key and JSON path discovery on the logs table of a data source
//
// On the logs table of a data source, the filter editors list the keys of a
// Map column and the paths of a JSON column from the rows of the last 6 hours
// of the dashboard time range, on its time column. Unit tests in
// CHDatasource.test.ts cover the SQL with a mocked datasource. Only E2E can
// confirm what reaches the editors: the keys and paths of the time range, and
// not those of a row outside it.
//
// Fixture: e2e_test.discovery_time_window (tests/fixtures/discovery_time_window.sql).
// Its rows in the fixture window have the Map key `checkout.step` and the JSON
// path `request.id`; a row a day earlier has `nightly.job` and `batch.id`.
// ---------------------------------------------------------------------------

/** The window of the lookups, which the backend expands from the fixture range. */
const WINDOW = '"timestamp" >= greatest($__fromTime, subtractHours($__toTime, 6)) AND "timestamp" <= $__toTime';

const logs = {
  defaultDatabase: 'e2e_test',
  defaultTable: 'discovery_time_window',
  otelEnabled: false,
  filterTimeColumn: 'timestamp',
  timeColumn: 'timestamp',
  messageColumn: 'message',
};

// The compact view's Add filter on a single-source data source, and the classic filter editor on a
// data source with all its tables, both on the configured logs table.
const SINGLE_DATASOURCE: TestDataSource = {
  uid: 'clickhouse-e2e-discovery-single',
  name: 'ClickHouse Discovery Single (e2e)',
  jsonData: { database: 'e2e_test', configMode: 'single-table', signalType: 'logs', logs },
};
const MULTI_DATASOURCE: TestDataSource = {
  uid: 'clickhouse-e2e-discovery-multi',
  name: 'ClickHouse Discovery Multi (e2e)',
  jsonData: { database: 'e2e_test', logs },
};

/** Every rawSql of an /api/ds/query request, or '' for any other request. */
function requestSql(request: Request): string {
  if (request.method() !== 'POST' || !request.url().includes('/api/ds/query')) {
    return '';
  }
  const queries: Array<{ rawSql?: string }> = request.postDataJSON()?.queries ?? [];
  return queries.map((query) => query.rawSql ?? '').join('\n');
}

/** Opens the compact view's Add filter on the fixture window and picks the column. */
async function pickCompactFilterColumn(page: Page, column: string) {
  await page.goto(exploreUrl({ datasourceUid: SINGLE_DATASOURCE.uid, from: FIXTURE_FROM_ISO, to: FIXTURE_TO_ISO }));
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
    await deleteTestDataSources([SINGLE_DATASOURCE, MULTI_DATASOURCE]);
    await createTestDataSources([SINGLE_DATASOURCE, MULTI_DATASOURCE]);
  });

  test.afterAll(async () => {
    if (isCloudRun) {
      return;
    }
    await deleteTestDataSources([SINGLE_DATASOURCE, MULTI_DATASOURCE]);
  });

  test.beforeEach(() => {
    test.skip(
      isCloudRun,
      'Depends on the local e2e_test.discovery_time_window fixture (tests/fixtures/discovery_time_window.sql) loaded via the e2e-data-loader Docker service, which is not available on Cloud.'
    );
  });

  test('the compact view lists the JSON paths of the time range only', async ({ page }) => {
    const lookup = page.waitForRequest((request) => requestSql(request).includes('JSONAllPaths("attributes")'));
    await pickCompactFilterColumn(page, 'attributes');

    // At most a sample of the window: the paths of a JSON column are costly to read.
    expect(requestSql(await lookup)).toContain(`WHERE ${WINDOW} LIMIT 100000`);

    await page.getByPlaceholder('Type or select path...').click();
    await expect(page.getByRole('option', { name: 'request.id', exact: true })).toBeVisible();
    await expect(page.getByRole('option', { name: 'batch.id', exact: true })).toHaveCount(0);
  });

  test('the compact view lists the Map keys of the time range only', async ({ page }) => {
    const lookup = page.waitForRequest((request) => requestSql(request).includes('mapKeys("labels")'));
    await pickCompactFilterColumn(page, 'labels');

    // Every row of the window, without a sample.
    expect(requestSql(await lookup)).toContain(`FROM "e2e_test"."discovery_time_window" WHERE ${WINDOW} LIMIT 1000`);

    await page.getByPlaceholder('Type or select key...').click();
    await expect(page.getByRole('option', { name: 'checkout.step', exact: true })).toBeVisible();
    await expect(page.getByRole('option', { name: 'nightly.job', exact: true })).toHaveCount(0);
  });

  test('the classic filter editor lists the Map keys of the time range only', async ({ page }) => {
    const labelsFilter: StringFilter = {
      filterType: 'custom',
      key: 'labels',
      type: 'Map(String, String)',
      mapKey: '',
      operator: FilterOperator.Equals,
      condition: 'AND',
      value: '',
    };
    const lookup = page.waitForRequest((request) => requestSql(request).includes('mapKeys("labels")'));
    await page.goto(
      exploreUrl({
        datasourceUid: MULTI_DATASOURCE.uid,
        from: FIXTURE_FROM_ISO,
        to: FIXTURE_TO_ISO,
        pluginVersion,
        builderOptions: {
          database: 'e2e_test',
          table: 'discovery_time_window',
          queryType: QueryType.Table,
          mode: 'list',
          columns: [{ name: 'message' }],
          filters: [labelsFilter],
          orderBy: [],
          limit: 100,
        },
      })
    );

    expect(requestSql(await lookup)).toContain(`WHERE ${WINDOW} LIMIT 1000`);

    // Column, then key.
    await builderFieldRow(page, 'Filters').getByRole('combobox').nth(1).click();
    await expect(page.getByRole('option', { name: 'checkout.step', exact: true })).toBeVisible();
    await expect(page.getByRole('option', { name: 'nightly.job', exact: true })).toHaveCount(0);
  });
});
