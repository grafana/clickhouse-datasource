// E2E coverage for compact query mode against the locally provisioned
// single-source datasources (logs-only and traces-only), and against logs
// datasources the tests create through the Grafana API. Unit tests cover the
// compact components in isolation; only E2E confirms the plugin detects a
// single-source datasource inside Explore, swaps in the compact filter bar,
// hides the full builder chrome, and still issues queries that return frames.

import { expect, test } from '@grafana/plugin-e2e';
import type { Page, Request } from '@playwright/test';
import { createTestDataSources, deleteTestDataSources, TestDataSource } from '../helpers/datasources';
import {
  FIXTURE_FROM_ISO,
  FIXTURE_TO_ISO,
  isCloudRun,
  SINGLE_LOGS_DATASOURCE_UID,
  SINGLE_LOGS_NO_COLUMNS_DATASOURCE_UID,
  SINGLE_TRACES_DATASOURCE_UID,
} from '../helpers/env';
import { exploreUrl } from '../helpers/explore';
import { frames, waitForQueryDataResponseWithBody } from '../helpers/queryResponse';

test.describe('Compact query mode', () => {
  test.beforeEach(() => {
    test.skip(
      isCloudRun,
      'Compact mode E2E uses local provisioned single-source datasources and seeded ClickHouse fixture tables.'
    );
  });

  test('renders compact logs editor for single-source datasource', async ({ page, explorePage }) => {
    await page.goto(
      exploreUrl({
        datasourceUid: SINGLE_LOGS_DATASOURCE_UID,
        from: FIXTURE_FROM_ISO,
        to: FIXTURE_TO_ISO,
      })
    );

    await page.getByRole('button', { name: 'Switch to compact view' }).click();

    const queryEditor = page.locator('[data-testid="query-editor-section-builder"]');
    await expect(queryEditor.locator('[data-testid="compact-filter-bar"]')).toBeVisible();
    await expect(page.getByPlaceholder('Search log body text...')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Add filter' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Order by' })).toBeVisible();
    await expect(queryEditor.getByRole('button', { name: 'SQL', exact: true })).toBeVisible();

    const databaseLabel = page.locator('.query-editor-row').locator('label.query-keyword', { hasText: 'Database' });
    await expect(databaseLabel).toHaveCount(0);
    await expect(page.getByRole('radio', { name: 'Table' })).toHaveCount(0);
    await expect(queryEditor.locator('pre')).toHaveCount(0);
    await expect(
      page.getByText(/React error #185|Maximum update depth exceeded|An unexpected error occurred/i)
    ).toHaveCount(0);

    const { responsePromise, getBody } = await waitForQueryDataResponseWithBody(explorePage);
    await page.getByPlaceholder('Search log body text...').fill('error');
    await page.keyboard.press('Enter');
    await responsePromise;
    expect(frames(getBody()).length).toBeGreaterThan(0);
  });

  test('explains why a logs table with no matching columns has no query', async ({ page }) => {
    await page.goto(
      exploreUrl({
        datasourceUid: SINGLE_LOGS_NO_COLUMNS_DATASOURCE_UID,
        from: FIXTURE_FROM_ISO,
        to: FIXTURE_TO_ISO,
      })
    );

    await page.getByRole('button', { name: 'Switch to compact view' }).click();

    const queryEditor = page.locator('[data-testid="query-editor-section-builder"]');
    await expect(queryEditor.locator('[data-testid="compact-filter-bar"]')).toBeVisible();

    // The notice appears after a short delay, once default columns have had time to apply.
    const notice = page.getByTestId('logs-no-columns-notice');
    await expect(notice).toBeVisible();
    await expect(notice).toContainText('logs_no_columns');
    await expect(notice.getByRole('link')).toHaveAttribute(
      'href',
      `/connections/datasources/edit/${SINGLE_LOGS_NO_COLUMNS_DATASOURCE_UID}#logs-config`
    );
  });

  test('shows no no-columns notice when the logs table has matching columns', async ({ page }) => {
    await page.goto(
      exploreUrl({
        datasourceUid: SINGLE_LOGS_DATASOURCE_UID,
        from: FIXTURE_FROM_ISO,
        to: FIXTURE_TO_ISO,
      })
    );

    await page.getByRole('button', { name: 'Switch to compact view' }).click();
    await expect(page.getByPlaceholder('Search log body text...')).toBeVisible();
    // Wait past the notice delay (400ms) so a late notice cannot slip through.
    await page.waitForTimeout(1000);
    await expect(page.getByTestId('logs-no-columns-notice')).toHaveCount(0);
  });

  test('renders compact traces editor for single-source datasource', async ({ page }) => {
    await page.goto(
      exploreUrl({
        datasourceUid: SINGLE_TRACES_DATASOURCE_UID,
        from: FIXTURE_FROM_ISO,
        to: FIXTURE_TO_ISO,
      })
    );

    await page.getByRole('button', { name: 'Switch to compact view' }).click();

    const queryEditor = page.locator('[data-testid="query-editor-section-builder"]');
    await expect(queryEditor.locator('[data-testid="compact-filter-bar"]')).toBeVisible();
    await expect(page.getByPlaceholder('Search log body text...')).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Add filter' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Order by' })).toBeVisible();
    await expect(queryEditor.getByRole('button', { name: 'SQL', exact: true })).toBeVisible();

    const databaseLabel = page.locator('.query-editor-row').locator('label.query-keyword', { hasText: 'Database' });
    await expect(databaseLabel).toHaveCount(0);
    await expect(page.getByRole('radio', { name: 'Table' })).toHaveCount(0);
    await expect(queryEditor.locator('pre')).toHaveCount(0);
    await expect(
      page.getByText(/React error #185|Maximum update depth exceeded|An unexpected error occurred/i)
    ).toHaveCount(0);
  });
});

// No time or message column configured: the compact view finds both by name once the table's
// columns arrive. The attribute column makes the query built before that runnable, but it has no
// time column, so it cannot be the query whose results Explore shows.
const COLUMNS_BY_NAME_DATASOURCE: TestDataSource = {
  uid: 'clickhouse-e2e-compact-columns-by-name',
  name: 'ClickHouse Compact Columns By Name (e2e)',
  jsonData: {
    database: 'e2e_test',
    configMode: 'single-table',
    signalType: 'logs',
    logs: {
      defaultDatabase: 'e2e_test',
      defaultTable: 'json_events',
      otelEnabled: false,
      attributeColumns: ['attributes'],
    },
  },
};

// The same table with no column configured at all: the query built before the columns arrive has no
// SQL, so the data source runs nothing for it.
const NO_COLUMNS_DATASOURCE: TestDataSource = {
  uid: 'clickhouse-e2e-compact-no-columns',
  name: 'ClickHouse Compact No Columns (e2e)',
  jsonData: {
    database: 'e2e_test',
    configMode: 'single-table',
    signalType: 'logs',
    logs: {
      defaultDatabase: 'e2e_test',
      defaultTable: 'json_events',
      otelEnabled: false,
    },
  },
};

// Use OTel on auto, on a table that still has TimestampTime (tests/fixtures/otel_logs_v0150.sql):
// the OTel schema entry is detected from the table's columns, so the query built before they load
// uses the entry without TimestampTime and filters on Timestamp, which the table is not sorted by.
const OTEL_AUTO_DATASOURCE: TestDataSource = {
  uid: 'clickhouse-e2e-compact-otel-auto',
  name: 'ClickHouse Compact OTel auto (e2e)',
  jsonData: {
    database: 'e2e_test',
    configMode: 'single-table',
    signalType: 'logs',
    logs: {
      defaultDatabase: 'e2e_test',
      defaultTable: 'otel_logs_v150',
      otelEnabled: true,
      otelVersion: 'latest',
    },
  },
};

const FIRST_QUERY_CASES = [
  {
    name: 'a non-OTel table, with an attribute column configured',
    datasource: COLUMNS_BY_NAME_DATASOURCE,
    table: 'json_events',
    timeColumn: 'timestamp',
    row: 'login succeeded',
  },
  {
    name: 'a non-OTel table, with no column configured',
    datasource: NO_COLUMNS_DATASOURCE,
    table: 'json_events',
    timeColumn: 'timestamp',
    row: 'login succeeded',
  },
  {
    name: 'an OTel table with TimestampTime, with Use OTel on auto',
    datasource: OTEL_AUTO_DATASOURCE,
    table: 'otel_logs_v150',
    timeColumn: 'TimestampTime',
    row: 'payment declined',
  },
];

/** The SQL of the query with this refId in an /api/ds/query request, or '' for any other request. */
function querySql(request: Request, refId: string): string {
  if (request.method() !== 'POST' || !request.url().includes('/api/ds/query')) {
    return '';
  }
  const queries: Array<{ refId?: string; rawSql?: string }> = request.postDataJSON()?.queries ?? [];
  return queries.find((query) => query.refId === refId)?.rawSql ?? '';
}

/** Records the SQL of each query with this refId that the page sends, in order. */
function recordQuerySql(page: Page, refId: string): string[] {
  const sent: string[] = [];
  page.on('request', (request) => {
    const sql = querySql(request, refId);
    if (sql) {
      sent.push(sql);
    }
  });
  return sent;
}

/**
 * Holds the response to the column lookup of a table for a while, so the pane's first run starts
 * before the columns arrive, as when the lookup is slow.
 */
async function holdColumnLookup(page: Page, table: string) {
  await page.route('**/api/ds/query**', async (route) => {
    const queries: Array<{ rawSql?: string }> = route.request().postDataJSON()?.queries ?? [];
    if (queries.some((query) => query.rawSql === `DESC TABLE "e2e_test"."${table}"`)) {
      await new Promise((resolve) => setTimeout(resolve, 1500));
    }
    await route.continue();
  });
}

test.describe('Compact logs query built from the table columns', () => {
  test.describe.configure({ mode: 'serial' });

  const datasources = FIRST_QUERY_CASES.map((c) => c.datasource);

  test.beforeAll(async () => {
    if (isCloudRun) {
      return;
    }
    await deleteTestDataSources(datasources);
    await createTestDataSources(datasources);
  });

  test.afterAll(async () => {
    if (isCloudRun) {
      return;
    }
    await deleteTestDataSources(datasources);
  });

  test.beforeEach(() => {
    test.skip(
      isCloudRun,
      'Depends on the local e2e_test.json_events and e2e_test.otel_logs_v150 fixtures (tests/fixtures/seed.sql, otel_logs_v0150.sql) loaded via the e2e-data-loader Docker service, which is not available on Cloud.'
    );
  });

  for (const c of FIRST_QUERY_CASES) {
    test(`runs the query built from the columns, and its volume, once and last on ${c.name}`, async ({ page }) => {
      const logs = recordQuerySql(page, 'A');
      const volume = recordQuerySql(page, 'log-volume-A');
      await holdColumnLookup(page, c.table);
      await page.goto(
        exploreUrl({ datasourceUid: c.datasource.uid, from: FIXTURE_FROM_ISO, to: FIXTURE_TO_ISO, newQuery: true })
      );

      // No click on Run query: the editor runs the query again once the columns fill it. The early
      // query of the OTel table returns the same rows, so the runs are counted rather than the rows.
      const filled = `${c.timeColumn} >= $__fromTime`;
      await expect.poll(() => logs.filter((sql) => sql.includes(filled)).length, { timeout: 15_000 }).toBe(1);
      await expect
        .poll(() => volume.filter((sql) => sql.includes(`toDateTime("${c.timeColumn}")`)).length, { timeout: 15_000 })
        .toBe(1);
      expect(logs.filter((sql) => sql.includes(filled))).toHaveLength(1);
      expect(logs[logs.length - 1]).toContain(filled);
      await expect(page.getByText(c.row).first()).toBeVisible();
      await expect(page.getByText('The Logs visualization requires a time field')).toHaveCount(0);
    });
  }
});
