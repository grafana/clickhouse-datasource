import { expect, test, ExplorePage } from '@grafana/plugin-e2e';
import type { Page, Response } from '@playwright/test';
import { createTestDataSources, deleteTestDataSources, TestDataSource } from '../helpers/datasources';
import { QueryType } from '../../../src/types/queryBuilder';
import { FIXTURE_FROM_ISO, FIXTURE_TO_ISO, isCloudRun } from '../helpers/env';
import { exploreUrl } from '../helpers/explore';
import { filterButtonForField, openFirstLogRowDetails } from '../helpers/logDetails';
import { QueryDataBody, rowCount, waitForQueryDataResponseWithBody } from '../helpers/queryResponse';

// ---------------------------------------------------------------------------
// Filter values of log lines that the query builder would render as SQL
//
// The query builder renders a filter value with `$`, parentheses or quotes as
// SQL, so typed template variables and expressions keep working. A value of a
// log line is data, so filtering for or against it from the log details, or
// searching the log messages for it, must match it as a string, and Grafana
// must not read a variable in it. Unit tests in src/data/CHDatasource.test.ts
// and sqlGenerator.test.ts cover the generated SQL. Only E2E can confirm that
// Grafana and ClickHouse run it and return the row.
//
// Fixture: e2e_test.filter_value_literals (tests/fixtures/filter_value_literals.sql).
// Its newest row has the user agent `Mozilla/5.0 (X11; Linux x86_64)` in the
// JSON column, the `tags` Map column and the plain `client` column, the note
// `it's cached`, the path `C:\temp\`, the wait `sleep $__interval` and the
// message `can't reach the upstream`.
// ---------------------------------------------------------------------------

const LITERALS_DATASOURCE: TestDataSource = {
  uid: 'clickhouse-e2e-filter-value-literals',
  name: 'ClickHouse Filter Value Literals (e2e)',
  jsonData: {
    database: 'e2e_test',
    configMode: 'single-table',
    signalType: 'logs',
    logs: {
      defaultDatabase: 'e2e_test',
      defaultTable: 'filter_value_literals',
      otelEnabled: false,
      filterTimeColumn: 'timestamp',
      timeColumn: 'timestamp',
      messageColumn: 'message',
      attributeColumns: ['attributes', 'tags'],
      additionalColumns: ['client'],
    },
  },
};

/** Opens Explore on the fixture window in the compact view and runs the logs query. */
async function runCompactLogs(page: Page, explorePage: ExplorePage) {
  await page.goto(exploreUrl({ datasourceUid: LITERALS_DATASOURCE.uid, from: FIXTURE_FROM_ISO, to: FIXTURE_TO_ISO }));
  const { responsePromise } = await waitForQueryDataResponseWithBody(explorePage);
  await page.getByRole('button', { name: 'Switch to compact view' }).click();
  await page.locator('[data-testid="data-testid RefreshPicker run button"]').click();
  await responsePromise;
}

/** The next /api/ds/query response whose logs query contains `sql`. */
function responseToQueryWith(page: Page, sql: string): Promise<Response> {
  return page.waitForResponse(
    (response) =>
      response.url().includes('/api/ds/query') &&
      response.request().method() === 'POST' &&
      (response.request().postDataJSON()?.queries ?? []).some(
        (query: { refId?: string; rawSql?: string }) => query.refId === 'A' && (query.rawSql ?? '').includes(sql)
      )
  );
}

/** Expects the logs query to return `rows` rows. A query ClickHouse rejected has no frames, and the message shows its error. */
async function expectLogRows(response: Response, rows: number) {
  const body: QueryDataBody = await response.json();
  expect(rowCount(body), JSON.stringify(body).slice(0, 500)).toBe(rows);
}

test.describe('Filter values of log lines that the query builder would render as SQL', () => {
  test.describe.configure({ mode: 'serial' });

  test.beforeAll(async () => {
    if (isCloudRun) {
      return;
    }
    await deleteTestDataSources([LITERALS_DATASOURCE]);
    await createTestDataSources([LITERALS_DATASOURCE]);
  });

  test.afterAll(async () => {
    if (isCloudRun) {
      return;
    }
    await deleteTestDataSources([LITERALS_DATASOURCE]);
  });

  test.beforeEach(() => {
    test.skip(
      isCloudRun,
      'Depends on the local e2e_test.filter_value_literals fixture (tests/fixtures/filter_value_literals.sql) loaded via the e2e-data-loader Docker service, which is not available on Cloud.'
    );
  });

  test('filters for a user agent with parentheses in a JSON column from the log details', async ({
    page,
    explorePage,
  }) => {
    await runCompactLogs(page, explorePage);
    await openFirstLogRowDetails(page);

    const filtered = responseToQueryWith(
      page,
      "attributes.`agent`::Nullable(String) = 'Mozilla/5.0 (X11; Linux x86_64)'"
    );
    await filterButtonForField(page, 'attributes.agent', 'for').click();

    await expectLogRows(await filtered, 1);
  });

  test('filters for a user agent with parentheses in a Map column from the log details', async ({
    page,
    explorePage,
  }) => {
    await runCompactLogs(page, explorePage);
    await openFirstLogRowDetails(page);

    const filtered = responseToQueryWith(page, "tags['agent'] = 'Mozilla/5.0 (X11; Linux x86_64)'");
    await filterButtonForField(page, 'tags.agent', 'for').click();

    await expectLogRows(await filtered, 1);
  });

  test('filters for a user agent with parentheses in a plain column from the log details', async ({
    page,
    explorePage,
  }) => {
    await runCompactLogs(page, explorePage);
    await openFirstLogRowDetails(page);

    const filtered = responseToQueryWith(page, "client = 'Mozilla/5.0 (X11; Linux x86_64)'");
    await filterButtonForField(page, 'client', 'for').click();

    await expectLogRows(await filtered, 1);
  });

  test('filters for a value with a Grafana variable in it from the log details', async ({ page, explorePage }) => {
    await runCompactLogs(page, explorePage);
    await openFirstLogRowDetails(page);

    // Written as an escape, so Grafana does not replace $__interval with the interval.
    const filtered = responseToQueryWith(page, "attributes.`wait`::Nullable(String) = 'sleep \\x24__interval'");
    await filterButtonForField(page, 'attributes.wait', 'for').click();

    await expectLogRows(await filtered, 1);
  });

  test('filters for a path that ends in a backslash from the log details', async ({ page, explorePage }) => {
    await runCompactLogs(page, explorePage);
    await openFirstLogRowDetails(page);

    const filtered = responseToQueryWith(page, "attributes.`path`::Nullable(String) = 'C:\\\\temp\\\\'");
    await filterButtonForField(page, 'attributes.path', 'for').click();

    await expectLogRows(await filtered, 1);
  });

  test('filters out a note with a quote from the log details', async ({ page, explorePage }) => {
    await runCompactLogs(page, explorePage);
    await openFirstLogRowDetails(page);

    const filtered = responseToQueryWith(page, "attributes.`note`::Nullable(String) != 'it\\'s cached'");
    await filterButtonForField(page, 'attributes.note', 'out').click();

    await expectLogRows(await filtered, 2);
  });

  test('matches a value of a log line as text in a LIKE filter', async ({ page }) => {
    // The filter for the user agent from the log details, with its operator changed to LIKE.
    await page.goto(
      exploreUrl({
        datasourceUid: LITERALS_DATASOURCE.uid,
        from: FIXTURE_FROM_ISO,
        to: FIXTURE_TO_ISO,
        builderOptions: {
          database: 'e2e_test',
          table: 'filter_value_literals',
          queryType: QueryType.Logs,
          columns: [
            { name: 'timestamp', hint: 'time' },
            { name: 'message', hint: 'log_message' },
          ],
          filters: [
            {
              filterType: 'custom',
              key: 'attributes',
              mapKey: 'agent',
              type: 'JSON',
              operator: 'LIKE',
              condition: 'AND',
              value: "'Mozilla/5.0 (X11; Linux x86_64)'",
            },
          ],
          limit: 100,
        },
      })
    );
    await expect(page.locator('[data-testid="compact-filter-bar"]')).toBeVisible();

    // The user agent is stored as a literal, whose `_` (in x86_64) a LIKE filter matches as text.
    const filtered = responseToQueryWith(
      page,
      "attributes.`agent`::Nullable(String) LIKE '%Mozilla/5.0 (X11; Linux x86\\\\_64)%'"
    );
    await page.locator('[data-testid="data-testid RefreshPicker run button"]').click();

    await expectLogRows(await filtered, 1);
  });

  test('searches the log messages for text with a quote', async ({ page, explorePage }) => {
    await runCompactLogs(page, explorePage);

    const searched = responseToQueryWith(page, "LIKE '%can\\'t%'");
    // Pressed on the field itself, which a re-render can replace between the fill and the key.
    const search = page.getByPlaceholder('Search log body text...');
    await search.fill("can't");
    await search.press('Enter');

    await expectLogRows(await searched, 1);
  });
});
