import { expect, test, ExplorePage } from '@grafana/plugin-e2e';
import { Page, Request } from '@playwright/test';
import { createTestDataSources, deleteTestDataSources, TestDataSource } from './helpers/datasources';
import { DATASOURCE_UID } from './helpers/env';

// E2E guard for the logs "Columns" datasource setting (HDX-5008).
//
// A column listed in a datasource's logs.additionalColumns is projected into
// every logs query, then folded into the frame's `labels` field by
// foldDiscoveredLogFieldsIntoLabels (src/data/utils.ts) and removed as a
// standalone field. That is what turns it from a plain grid column into a
// browsable, filterable field in the expanded log row. The fold runs in
// Datasource.query() on the frame the backend returns, only for builder-mode
// logs queries, so:
//   * it is invisible in the raw /api/ds/query HTTP response (it happens client
//     side, after the response), and
//   * SQL-mode queries skip it entirely.
// That is why the unit tests over synthetic frames (src/data/utils.test.ts)
// cannot catch a regression that only appears once Grafana renders the frame.
//
// This spec drives the setting end to end on both a non-OTel logs table
// (e2e_test.events) and an OTel logs table (e2e_test.otel_logs_v151), which
// exercise the two fold paths: events has no attribute maps so the backend
// returns no `labels` and the fold creates one as an object; otel_logs_v151 has
// the OTel attribute maps so the backend returns `labels` as a JSON string and
// the fold merges into it. Fixtures come from the e2e-data-loader service
// (tests/e2e/fixtures/seed.sql and otel_logs_v0151.sql).
//
// The datasources are single-source logs datasources created via the Grafana
// API in beforeAll and removed in afterAll, so no provisioning changes are
// needed. Connection fields are inherited from the base e2e datasource; a
// password cannot be inherited (secure fields are write-only), so this needs a
// passwordless ClickHouse like the local dev stack, hence the isCloudRun skip.

const PLUGIN_TYPE = 'grafana-clickhouse-datasource';

const isCloudRun = !!process.env.GRAFANA_URL;

// Window covering both fixtures (2024-03-15 ~10:00 UTC), matching the range the
// sibling fixture specs use.
const FIXTURE_FROM_ISO = '2024-03-15T09:45:00.000Z';
const FIXTURE_TO_ISO = '2024-03-15T10:15:00.000Z';

interface LogsColumnsCase {
  title: string;
  uid: string;
  name: string;
  table: string;
  otelEnabled: boolean;
  otelVersion?: string;
  // Role columns for the non-OTel table. Omitted for OTel, where the schema
  // supplies the roles via the 'latest' OTel version.
  timeColumn?: string;
  levelColumn?: string;
  messageColumn?: string;
  // The datasource's configured extra column: the field this spec expects to be
  // folded into `labels` and become filterable in the expanded log row. Its
  // literal `service` / `ServiceName` text only ever renders as the field name
  // in the expanded row (the compact editor shows no column list), never as a
  // log-line value, so it is safe to locate by exact text.
  additionalColumn: string;
  // Level of the newest fixture row, which Explore lists first.
  newestRowLevel: string;
}

const CASES: LogsColumnsCase[] = [
  {
    title: 'non-OTel logs table (e2e_test.events)',
    uid: 'clickhouse-e2e-logs-columns-non-otel',
    name: 'ClickHouse Logs Columns non-OTel (e2e)',
    table: 'events',
    otelEnabled: false,
    timeColumn: 'timestamp',
    levelColumn: 'level',
    messageColumn: 'message',
    additionalColumn: 'service',
    newestRowLevel: 'error',
  },
  {
    title: 'OTel logs table (e2e_test.otel_logs_v151)',
    uid: 'clickhouse-e2e-logs-columns-otel',
    name: 'ClickHouse Logs Columns OTel (e2e)',
    table: 'otel_logs_v151',
    otelEnabled: true,
    otelVersion: 'latest',
    additionalColumn: 'ServiceName',
    newestRowLevel: 'INFO',
  },
];

// One single-source logs datasource per case, configured with the extra column via
// logs.additionalColumns.
function caseDataSource(c: LogsColumnsCase): TestDataSource {
  const logs: Record<string, unknown> = {
    defaultDatabase: 'e2e_test',
    defaultTable: c.table,
    otelEnabled: c.otelEnabled,
    additionalColumns: [c.additionalColumn],
  };
  if (c.otelVersion) {
    logs.otelVersion = c.otelVersion;
  }
  if (c.timeColumn) {
    logs.filterTimeColumn = c.timeColumn;
    logs.timeColumn = c.timeColumn;
  }
  if (c.levelColumn) {
    logs.levelColumn = c.levelColumn;
  }
  if (c.messageColumn) {
    logs.messageColumn = c.messageColumn;
  }

  return {
    uid: c.uid,
    name: c.name,
    jsonData: { database: 'e2e_test', configMode: 'single-table', signalType: 'logs', logs },
  };
}

function exploreUrl(datasourceUid: string, logsSql = ''): string {
  const query = {
    refId: 'A',
    datasource: { type: PLUGIN_TYPE, uid: datasourceUid },
    editorType: 'sql',
    pluginVersion: '',
    rawSql: logsSql,
    ...(logsSql ? { queryType: 'logs', format: 2 } : {}),
  };
  const panes = JSON.stringify({
    explore: {
      datasource: datasourceUid,
      queries: [query],
      range: { from: FIXTURE_FROM_ISO, to: FIXTURE_TO_ISO },
    },
  });
  return `/explore?orgId=1&schemaVersion=1&panes=${encodeURIComponent(panes)}`;
}

async function waitForQueryDataResponseWithBody(explorePage: ExplorePage) {
  let body: Record<string, unknown> | null = null;
  const responsePromise = explorePage.waitForQueryDataResponse(async (r) => {
    if (!r.ok()) {
      return false;
    }
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const b: any = await r.json().catch(() => null);
    if (!Array.isArray(b?.results?.A?.frames)) {
      return false;
    }
    body = b as Record<string, unknown>;
    return true;
  });
  return { responsePromise, getBody: () => body };
}

function rowCount(body: Record<string, unknown> | null): number {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const frames = (body as any)?.results?.A?.frames;
  if (!Array.isArray(frames) || frames.length === 0) {
    return 0;
  }
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const values = (frames[0] as any)?.data?.values?.[0];
  return Array.isArray(values) ? values.length : 0;
}

// Switch a single-source datasource's editor into the compact logs view, which
// builds a builder-mode logs query from the datasource config (roles plus the
// configured additionalColumns), then run it and wait for rows. The response
// wait is armed before the switch so it also catches an auto-run. The run is
// triggered from the Explore toolbar: the compact bar replaces the in-row Run
// Query button, and this RefreshPicker testid is stable across the CI Grafana
// matrix.
async function runCompactLogsQuery(page: Page, explorePage: ExplorePage) {
  const { responsePromise, getBody } = await waitForQueryDataResponseWithBody(explorePage);

  await page.getByRole('button', { name: 'Switch to compact view' }).click();
  await expect(page.locator('[data-testid="compact-filter-bar"]')).toBeVisible();

  await page.locator('[data-testid="data-testid RefreshPicker run button"]').click();

  await responsePromise;
  return { getBody };
}

// ---------------------------------------------------------------------------
// The expanded-row helpers below are the version-agnostic pattern from
// toggleableFilters.spec.ts (proven across the CI Grafana matrix). Two
// structurally different logs-panel DOMs exist (legacy <tr> rows vs the new
// LogList <div> rows), so `openFirstLogRowDetails` probes both.
// ---------------------------------------------------------------------------

const LOGS_PANEL_LOCATORS = {
  legacyRowAriaLabel: /^See log details/i,
  newPanelMenuLabel: /^Log menu$/i,
  newPanelShowDetailsLabel: /^Show log details$/i,
  filterForLabel: /Filter for value/i,
};

async function openFirstLogRowDetails(page: Page) {
  await page.waitForLoadState('networkidle').catch(() => {});

  const legacyRow = page.getByRole('row', { name: LOGS_PANEL_LOCATORS.legacyRowAriaLabel }).first();
  if (await legacyRow.isVisible({ timeout: 2000 }).catch(() => false)) {
    const detailsButton = legacyRow.getByRole('button', { name: 'See log details' });
    await expect(detailsButton).toBeVisible();
    const expanded = (await detailsButton.getAttribute('aria-expanded')) === 'true';
    if (!expanded) {
      await detailsButton.click();
    }
    return;
  }

  // New panel/LogList (Grafana >=12.4, newLogsPanel GA + default on).
  const firstLogMenu = page.getByRole('button', { name: LOGS_PANEL_LOCATORS.newPanelMenuLabel }).first();
  await expect(firstLogMenu).toBeVisible();
  await firstLogMenu.click();
  const showDetails = page.getByRole('menuitem', { name: LOGS_PANEL_LOCATORS.newPanelShowDetailsLabel });
  await expect(showDetails).toBeVisible();
  await showDetails.click();
}

// The + "Filter for value" button that sits on the expanded-row line for a
// specific detail field. `openFirstLogRowDetails` exposes several such buttons
// (one per filterable field); scope to the closest ancestor of the field name
// that also contains a Filter-for button so we click the folded column's row,
// not another field's. Element-agnostic (works for both the <tr> and <div>
// panel DOMs).
function filterForButtonForField(page: Page, fieldName: string) {
  return page
    .getByText(fieldName, { exact: true })
    .locator('xpath=ancestor-or-self::*[.//button[contains(@aria-label, "Filter for value")]][1]')
    .getByRole('button', { name: LOGS_PANEL_LOCATORS.filterForLabel })
    .first();
}

// The value beside a field name in the expanded row, for both the <tr> and <div> panel DOMs.
function detailsFieldValue(page: Page, fieldName: string, value: string) {
  return page
    .getByText(fieldName, { exact: true })
    .locator('xpath=following-sibling::*[1]')
    .getByText(value, { exact: true })
    .first();
}

async function waitForNextQueryRequestBody(page: Page): Promise<any> {
  const requestPromise = page.waitForRequest((r) => r.url().includes('/api/ds/query') && r.method() === 'POST');
  const responsePromise = page.waitForResponse(
    (r) => r.url().includes('/api/ds/query') && r.request().method() === 'POST' && r.ok()
  );
  const [req] = await Promise.all([requestPromise, responsePromise]);
  return JSON.parse(req.postData() || '{}');
}

function firstQueryFromBody(body: any): any {
  const queries = body?.queries;
  return Array.isArray(queries) ? queries[0] : undefined;
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

test.describe('Logs Columns datasource setting (HDX-5008)', () => {
  // Serial keeps every test in one worker so the beforeAll/afterAll datasource
  // lifecycle cannot race a test running in a parallel worker.
  test.describe.configure({ mode: 'serial' });

  test.beforeAll(async () => {
    if (isCloudRun) {
      return;
    }
    // Recreate from scratch so a leftover datasource from an aborted run cannot
    // poison this run.
    await deleteTestDataSources(CASES);
    await createTestDataSources(CASES.map(caseDataSource));
  });

  test.afterAll(async () => {
    if (isCloudRun) {
      return;
    }
    await deleteTestDataSources(CASES);
  });

  test.beforeEach(() => {
    test.skip(
      isCloudRun,
      'Depends on the local e2e_test fixtures (tests/e2e/fixtures/seed.sql and otel_logs_v0151.sql) loaded via the e2e-data-loader Docker service, which is not available on Cloud.'
    );
  });

  for (const c of CASES) {
    test(`folds the configured column into a filterable log field: ${c.title}`, async ({ page, explorePage }) => {
      await page.goto(exploreUrl(c.uid));

      // The compact logs query projects roles plus the configured
      // additionalColumns and returns rows; a fold that threw on the real frame
      // would surface as a panel error / zero rows here.
      const { getBody } = await runCompactLogsQuery(page, explorePage);
      expect(rowCount(getBody())).toBeGreaterThan(0);

      // Once Grafana renders the frame, the folded column is a field in the
      // expanded log row. Without the fold it is a standalone frame field, not
      // a browsable/filterable detail field.
      await openFirstLogRowDetails(page);
      await expect(page.getByText(c.additionalColumn, { exact: true }).first()).toBeVisible();
      await expect(detailsFieldValue(page, 'level', c.newestRowLevel)).toBeVisible();

      // Filter-for on the folded field must regenerate the builder query with a
      // WHERE on the real column name. The fold folds under the real name (not
      // an alias) precisely so filter-for resolves in both the main and
      // logs-volume queries; the regenerated rawSql is the definitive proof.
      const requestPromise = waitForNextQueryRequestBody(page);
      await filterForButtonForField(page, c.additionalColumn).click();
      const body = await requestPromise;

      const q = firstQueryFromBody(body);
      expect(q?.editorType).toBe('builder');
      expect(String(q?.rawSql ?? '')).toMatch(new RegExp(`${c.additionalColumn}\\s*=\\s*'`));
    });
  }
});

test.describe('Log details for a labels map', () => {
  test.beforeEach(() => {
    test.skip(
      isCloudRun,
      'Depends on the local e2e_test.events fixture (tests/e2e/fixtures/seed.sql) loaded via the e2e-data-loader Docker service, which is not available on Cloud.'
    );
  });

  test('shows the level and plain columns next to a Map aliased AS labels', async ({ page, explorePage }) => {
    const { responsePromise, getBody } = await waitForQueryDataResponseWithBody(explorePage);
    await page.goto(
      exploreUrl(
        DATASOURCE_UID,
        "SELECT timestamp, message, level, service, map('region', 'eu') AS labels FROM e2e_test.events ORDER BY timestamp DESC"
      )
    );
    await responsePromise;
    expect(rowCount(getBody())).toBeGreaterThan(0);

    await openFirstLogRowDetails(page);
    await expect(detailsFieldValue(page, 'region', 'eu')).toBeVisible();
    await expect(detailsFieldValue(page, 'level', 'error')).toBeVisible();
    await expect(detailsFieldValue(page, 'service', 'db')).toBeVisible();
  });
});

// A Map selected as ResourceAttributes is merged into `labels` with prefixed keys, which all go to the
// Resource attributes group. foldSqlLogFieldsIntoLabels (src/data/utils.ts) folds the plain columns
// into `labels`, so Grafana 12.4 and later still lists them, and the level, next to the group.
test.describe('Log details for OTel attribute maps in a SQL query', () => {
  test.beforeEach(() => {
    test.skip(
      isCloudRun,
      'Depends on the local e2e_test.events fixture (tests/e2e/fixtures/seed.sql) loaded via the e2e-data-loader Docker service, which is not available on Cloud.'
    );
  });

  test('shows the level and plain columns next to an OTel attribute map', async ({ page, explorePage }) => {
    const { responsePromise, getBody } = await waitForQueryDataResponseWithBody(explorePage);
    await page.goto(
      exploreUrl(
        DATASOURCE_UID,
        "SELECT timestamp, message, level, service, map('region', 'eu') AS ResourceAttributes FROM e2e_test.events ORDER BY timestamp DESC"
      )
    );
    await responsePromise;
    expect(rowCount(getBody())).toBeGreaterThan(0);

    await openFirstLogRowDetails(page);
    await expect(detailsFieldValue(page, 'ResourceAttributes.region', 'eu')).toBeVisible();
    await expect(detailsFieldValue(page, 'level', 'error')).toBeVisible();
    await expect(detailsFieldValue(page, 'service', 'db')).toBeVisible();
  });
});

// ---------------------------------------------------------------------------
// Attribute columns: a JSON (or Map) column named in logs.attributeColumns is
// projected into the compact logs query, and the backend
// (mergeOpenTelemetryLabels in pkg/plugin/driver.go) flattens its keys into
// `labels`, so each nested path is its own field in the expanded row.
// logs.attributeColumnExclusions drops a subtree after flattening. Filter-for on
// a flattened JSON path must regenerate the query with the JSON sub-path cast
// (`::Nullable(String)`); a bare `attributes.user_id = '...'` works for `=` only
// and breaks on IN / NOT IN. Uses e2e_test.json_events (tests/fixtures/seed.sql),
// whose newest row is user_id u-4, level info, http.status_code 200.
// ---------------------------------------------------------------------------

const ATTRIBUTE_COLUMNS_DATASOURCE: TestDataSource = {
  uid: 'clickhouse-e2e-logs-attribute-columns',
  name: 'ClickHouse Logs Attribute Columns (e2e)',
  jsonData: {
    database: 'e2e_test',
    configMode: 'single-table',
    signalType: 'logs',
    logs: {
      defaultDatabase: 'e2e_test',
      defaultTable: 'json_events',
      otelEnabled: false,
      filterTimeColumn: 'timestamp',
      timeColumn: 'timestamp',
      messageColumn: 'message',
      attributeColumns: ['attributes'],
      attributeColumnExclusions: ['attributes.http'],
    },
  },
};

test.describe('Logs Attribute columns datasource setting', () => {
  // Serial for the same reason as the Columns suite: one worker owns the
  // beforeAll/afterAll datasource lifecycle.
  test.describe.configure({ mode: 'serial' });

  test.beforeAll(async () => {
    if (isCloudRun) {
      return;
    }
    await deleteTestDataSources([ATTRIBUTE_COLUMNS_DATASOURCE]);
    await createTestDataSources([ATTRIBUTE_COLUMNS_DATASOURCE]);
  });

  test.afterAll(async () => {
    if (isCloudRun) {
      return;
    }
    await deleteTestDataSources([ATTRIBUTE_COLUMNS_DATASOURCE]);
  });

  test.beforeEach(() => {
    test.skip(
      isCloudRun,
      'Depends on the local e2e_test.json_events fixture (tests/fixtures/seed.sql) loaded via the e2e-data-loader Docker service, which is not available on Cloud.'
    );
  });

  test('flattens JSON paths into filterable fields, drops excluded paths, and casts the filter', async ({
    page,
    explorePage,
  }) => {
    await page.goto(exploreUrl(ATTRIBUTE_COLUMNS_DATASOURCE.uid));

    const { getBody } = await runCompactLogsQuery(page, explorePage);
    expect(rowCount(getBody())).toBeGreaterThan(0);

    await openFirstLogRowDetails(page);
    // Each flattened JSON path is its own field, with the newest row's value.
    await expect(detailsFieldValue(page, 'attributes.user_id', 'u-4')).toBeVisible();
    await expect(detailsFieldValue(page, 'attributes.level', 'info')).toBeVisible();
    // The excluded subtree is gone, leaf included.
    await expect(page.getByText('attributes.http.status_code', { exact: true })).toHaveCount(0);

    const requestPromise = waitForNextQueryRequestBody(page);
    await filterForButtonForField(page, 'attributes.user_id').click();
    const body = await requestPromise;

    const q = firstQueryFromBody(body);
    expect(q?.editorType).toBe('builder');
    expect(String(q?.rawSql ?? '')).toContain("attributes.`user_id`::Nullable(String) = 'u-4'");
  });
});

// No time or message column configured: the compact view finds both by name once the table's
// columns arrive. The attribute column makes the query built before that runnable, but it has no
// time column, so it cannot be the query whose results Explore shows.
const COLUMNS_BY_NAME_DATASOURCE: TestDataSource = {
  uid: 'clickhouse-e2e-logs-columns-by-name',
  name: 'ClickHouse Logs Columns By Name (e2e)',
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

// Use OTel on auto, on a table that still has TimestampTime (tests/fixtures/otel_logs_v0150.sql):
// the OTel schema entry is detected from the table's columns, so the query built before they load
// uses the entry without TimestampTime and filters on Timestamp, which the table is not sorted by.
const OTEL_AUTO_DATASOURCE: TestDataSource = {
  uid: 'clickhouse-e2e-logs-columns-otel-auto',
  name: 'ClickHouse Logs Columns OTel auto (e2e)',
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

test.describe('Compact logs query built from the table columns', () => {
  test.describe.configure({ mode: 'serial' });

  test.beforeAll(async () => {
    if (isCloudRun) {
      return;
    }
    await deleteTestDataSources([COLUMNS_BY_NAME_DATASOURCE, OTEL_AUTO_DATASOURCE]);
    await createTestDataSources([COLUMNS_BY_NAME_DATASOURCE, OTEL_AUTO_DATASOURCE]);
  });

  test.afterAll(async () => {
    if (isCloudRun) {
      return;
    }
    await deleteTestDataSources([COLUMNS_BY_NAME_DATASOURCE, OTEL_AUTO_DATASOURCE]);
  });

  test.beforeEach(() => {
    test.skip(
      isCloudRun,
      'Depends on the local e2e_test.json_events and e2e_test.otel_logs_v150 fixtures (tests/fixtures/seed.sql, otel_logs_v0150.sql) loaded via the e2e-data-loader Docker service, which is not available on Cloud.'
    );
  });

  test('shows the logs of the query built from the columns without running it by hand', async ({ page }) => {
    await page.goto(freshExploreUrl(COLUMNS_BY_NAME_DATASOURCE.uid));
    await expect(page.locator('[data-testid="compact-filter-bar"]')).toBeVisible();

    // No Run query click: the editor runs the query again once the columns fill the time and
    // message roles.
    await expect(page.getByText('login succeeded').first()).toBeVisible({ timeout: 15_000 });
    await expect(page.getByText('The Logs visualization requires a time field')).toHaveCount(0);
  });

  test('filters the logs and their volume on TimestampTime when Use OTel detects the schema', async ({ page }) => {
    const logsOnTimestampTime = page.waitForRequest(
      (request) => querySql(request, 'A').includes('TimestampTime >= $__fromTime'),
      { timeout: 15_000 }
    );
    const volumeOnTimestampTime = page.waitForRequest(
      (request) => querySql(request, 'log-volume-A').includes('toDateTime("TimestampTime")'),
      { timeout: 15_000 }
    );
    await page.goto(freshExploreUrl(OTEL_AUTO_DATASOURCE.uid));

    await logsOnTimestampTime;
    await volumeOnTimestampTime;
    await expect(page.getByText('payment declined').first()).toBeVisible({ timeout: 15_000 });
  });
});

// The SQL of the query with this refId in an /api/ds/query request, or '' for any other request.
function querySql(request: Request, refId: string): string {
  if (request.method() !== 'POST' || !request.url().includes('/api/ds/query')) {
    return '';
  }
  const queries: Array<{ refId?: string; rawSql?: string }> = request.postDataJSON()?.queries ?? [];
  return queries.find((query) => query.refId === refId)?.rawSql ?? '';
}

// Explore as it opens for a data source before anything is typed: the query has no editor type, so
// the compact view builds its defaults and Explore runs them.
function freshExploreUrl(datasourceUid: string): string {
  const panes = JSON.stringify({
    explore: {
      datasource: datasourceUid,
      queries: [{ refId: 'A', datasource: { type: PLUGIN_TYPE, uid: datasourceUid } }],
      range: { from: FIXTURE_FROM_ISO, to: FIXTURE_TO_ISO },
    },
  });
  return `/explore?orgId=1&schemaVersion=1&panes=${encodeURIComponent(panes)}`;
}
