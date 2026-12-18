import { expect, test } from '@grafana/plugin-e2e';
import { Page, Request } from '@playwright/test';
import { Components as Selectors } from '../../src/selectors';
import { createTestDataSources, deleteTestDataSources } from './helpers/datasources';
import {
  FIXTURE_FROM_ISO,
  FIXTURE_TO_ISO,
  isCloudRun,
  PLUGIN_TYPE,
  SINGLE_LOGS_DATASOURCE_UID,
  SINGLE_TRACES_DATASOURCE_UID,
  skipFixtureTestsOnCloud,
} from './helpers/env';
import { exploreUrl, ExploreUrlOptions } from './helpers/explore';
import { QueryDataBody, rowCount } from './helpers/queryResponse';

// When the user switches between two data sources of the same plugin in Explore, Grafana keeps
// the query as it is and runs it against the new data source. A single-table data source must
// convert that query for its own table: its compact defaults, plus the carried filters that still
// fit. This spec drives the switch through the real data source picker, which unit tests cannot,
// and checks the query that runs afterwards.
//
// Data sources: the provisioned single-table logs (e2e_test.events) and traces
// (e2e_test.trace_spans) ones, plus an OTel logs one on e2e_test.trace_links_logs and a metrics one
// created here. trace_links_logs and trace_spans share ServiceName values, which is what makes a
// carried ServiceName filter observable in the results. Connection fields are inherited from the
// base e2e data source; a password cannot be inherited, hence the Cloud skip.
//
// Explore converts a carried-over query on its own; a dashboard keeps it, since the same options
// may have been authored before the data source switched to single-table mode, and offers the
// conversion in a notice instead. The last describe covers that notice in the panel editor.

const OTEL_LOGS_DATASOURCE = {
  uid: 'clickhouse-e2e-single-otel-logs',
  name: 'ClickHouse Single OTel Logs (e2e)',
};
const SINGLE_TRACES_NAME = 'ClickHouse Single Traces';
// Any 4.x version keeps the URL queries out of the v3 migration, so they open in the Query Builder.
const BUILDER_PLUGIN_VERSION = '4.0.0';

const OTEL_LOGS_JSON_DATA = {
  configMode: 'single-table',
  signalType: 'logs',
  logs: { defaultDatabase: 'e2e_test', defaultTable: 'trace_links_logs', otelEnabled: true, otelVersion: 'latest' },
};

const METRICS_DATASOURCE = {
  uid: 'clickhouse-e2e-single-metrics',
  name: 'ClickHouse Single Metrics (e2e)',
};

const METRICS_JSON_DATA = {
  configMode: 'single-table',
  signalType: 'metrics',
  metrics: { defaultDatabase: 'e2e_test' },
};

// Every metric of tests/fixtures/otel_metrics.sql, one per point type. A metric names the table
// it reads, so the table a query reads proves which metric the editor picked.
const METRIC_COUNT = 4;
const GAUGE_METRIC = 'system.cpu.utilization';
const GAUGE_METRIC_TABLE = 'otel_metrics_gauge';

const timeRangeFilter = (hint: string) => ({
  filterType: 'custom',
  key: '',
  type: 'datetime',
  operator: 'WITH IN DASHBOARD TIME RANGE',
  condition: 'AND',
  hint,
});

const equalsFilter = (key: string, value: string) => ({
  filterType: 'custom',
  key,
  type: 'LowCardinality(String)',
  operator: '=',
  value,
  condition: 'AND',
});

// A logs query on e2e_test.events with a filter and a search, as the single-table logs data source
// builds it.
const EVENTS_LOGS_QUERY = {
  database: 'e2e_test',
  table: 'events',
  queryType: 'logs',
  mode: 'list',
  columns: [
    { name: 'timestamp', hint: 'time' },
    { name: 'message', hint: 'log_message' },
    { name: 'level', hint: 'log_level' },
  ],
  filters: [timeRangeFilter('time'), equalsFilter('service', 'worker')],
  orderBy: [{ name: '', hint: 'time', dir: 'DESC' }],
  limit: 1000,
  meta: { otelEnabled: false, logMessageLike: 'timeout' },
};

interface SentQuery {
  rawSql?: string;
  builderOptions?: { queryType?: string; metric?: { name?: string } };
}

/**
 * Resolves with the query and frames of the next completed /api/ds/query response for the given
 * data source and table. Grafana first runs the carried-over query unchanged, so the table check
 * skips it. A new run in the Explore pane cancels a request that is still in flight, so only a
 * completed response that carries frames counts, never a cancelled request. Without the conversion
 * no such response arrives.
 *
 * `accept` narrows it further for the metrics editor, whose metadata lookups run on the same data
 * source: they read the metric tables too, so the query itself has to name the picked metric.
 */
async function waitForQueryOn(
  page: Page,
  datasourceUid: string,
  table: string,
  accept: (sent: SentQuery) => boolean = () => true
) {
  let query: SentQuery = {};
  let body: QueryDataBody | null = null;
  await page
    .waitForResponse(
      async (response) => {
        const request = response.request();
        if (!response.url().includes('/api/ds/query') || request.method() !== 'POST' || !response.ok()) {
          return false;
        }
        const sent = request.postDataJSON()?.queries?.[0];
        if (
          sent?.refId !== 'A' ||
          sent?.datasource?.uid !== datasourceUid ||
          !String(sent?.rawSql ?? '').includes(`"e2e_test"."${table}"`) ||
          !accept(sent as SentQuery)
        ) {
          return false;
        }
        const received = (await response.json().catch(() => null)) as QueryDataBody | null;
        if (!Array.isArray(received?.results?.A?.frames)) {
          return false;
        }
        query = sent;
        body = received;
        return true;
      },
      { timeout: 15_000 }
    )
    .catch(() => {
      throw new Error(`No completed query against e2e_test.${table} on ${datasourceUid}`);
    });
  return { query, body };
}

async function expectCompactEditor(page: Page) {
  await expect(page.locator('[data-testid="compact-filter-bar"]')).toBeVisible();
  // The classic builder's Query Type row is what showed up before this was fixed.
  await expect(page.getByText('Query Type', { exact: true })).toHaveCount(0);
}

// How long no query may run before the first query counts as finished.
const QUIET_MS = 500;

/**
 * Opens Explore and waits until its first query has finished, including the follow-up queries the
 * plugin runs after the response to build trace links. When that processing finishes, Grafana
 * cancels the query still running in the pane, so switching data sources earlier can cancel the
 * converted query.
 */
async function openExplore(page: Page, options: ExploreUrlOptions) {
  const pending = new Set<Request>();
  let lastActivity = Date.now();
  const started = (request: Request) => {
    if (request.url().includes('/api/ds/query')) {
      pending.add(request);
      lastActivity = Date.now();
    }
  };
  const ended = (request: Request) => {
    if (pending.delete(request)) {
      lastActivity = Date.now();
    }
  };
  // Playwright's request lifecycle events. cspell:ignore requestfinished requestfailed
  page.on('request', started);
  page.on('requestfinished', ended);
  page.on('requestfailed', ended);
  // Reports what is still running, so a timeout names the query that never settled.
  const state = () => {
    if (pending.size > 0) {
      return [...pending]
        .map((request) => String(request.postDataJSON()?.queries?.[0]?.rawSql).slice(0, 80))
        .join(' | ');
    }
    return Date.now() - lastActivity >= QUIET_MS ? 'settled' : 'settling';
  };
  try {
    const firstQuery = waitForQueryOn(page, String(options.datasourceUid), String(options.builderOptions?.table));
    await page.goto(exploreUrl(options));
    await firstQuery;
    await expect.poll(state, { timeout: 15_000 }).toBe('settled');
  } finally {
    page.off('request', started);
    page.off('requestfinished', ended);
    page.off('requestfailed', ended);
  }
  await expectCompactEditor(page);
}

test.describe('Switching between single-table data sources in Explore', () => {
  // Serial keeps every test in one worker so the beforeAll/afterAll datasource lifecycle cannot
  // race a test running in a parallel worker.
  test.describe.configure({ mode: 'serial' });

  test.beforeAll(async () => {
    if (isCloudRun) {
      return;
    }
    await deleteTestDataSources([OTEL_LOGS_DATASOURCE, METRICS_DATASOURCE]);
    await createTestDataSources([
      { ...OTEL_LOGS_DATASOURCE, jsonData: OTEL_LOGS_JSON_DATA },
      { ...METRICS_DATASOURCE, jsonData: METRICS_JSON_DATA },
    ]);
  });

  test.afterAll(async () => {
    if (isCloudRun) {
      return;
    }
    await deleteTestDataSources([OTEL_LOGS_DATASOURCE, METRICS_DATASOURCE]);
  });

  test.beforeEach(() => {
    skipFixtureTestsOnCloud('trace_links_logs.sql and trace_spans.sql');
  });

  test('logs to traces keeps the ServiceName filter and drops the logs-only one', async ({ page, explorePage }) => {
    await openExplore(page, {
      datasourceUid: OTEL_LOGS_DATASOURCE.uid,
      from: FIXTURE_FROM_ISO,
      to: FIXTURE_TO_ISO,
      pluginVersion: BUILDER_PLUGIN_VERSION,
      builderOptions: {
        database: 'e2e_test',
        table: 'trace_links_logs',
        queryType: 'logs',
        mode: 'list',
        columns: [
          { name: 'Timestamp', hint: 'time' },
          { name: 'Body', hint: 'log_message' },
          { name: 'SeverityText', hint: 'log_level' },
        ],
        filters: [timeRangeFilter('time'), equalsFilter('ServiceName', 'api'), equalsFilter('SeverityText', 'INFO')],
        orderBy: [{ name: '', hint: 'time', dir: 'DESC' }],
        limit: 1000,
        meta: { otelEnabled: true, otelVersion: 'latest' },
      },
    });

    const converted = waitForQueryOn(page, SINGLE_TRACES_DATASOURCE_UID, 'trace_spans');
    await explorePage.datasource.set(SINGLE_TRACES_NAME);
    const { query, body } = await converted;

    await expectCompactEditor(page);
    expect(query.builderOptions?.queryType).toBe('traces');
    expect(query.rawSql).toContain(`ServiceName = 'api'`);
    expect(query.rawSql).not.toContain('SeverityText');
    expect(rowCount(body)).toBeGreaterThan(0);
  });

  test('traces to logs keeps the ServiceName filter and drops the traces-only one', async ({ page, explorePage }) => {
    await openExplore(page, {
      datasourceUid: SINGLE_TRACES_DATASOURCE_UID,
      from: FIXTURE_FROM_ISO,
      to: FIXTURE_TO_ISO,
      pluginVersion: BUILDER_PLUGIN_VERSION,
      builderOptions: {
        database: 'e2e_test',
        table: 'trace_spans',
        queryType: 'traces',
        columns: [
          { name: 'Timestamp', hint: 'time' },
          { name: 'TraceId', hint: 'trace_id' },
          { name: 'ServiceName', hint: 'trace_service_name' },
          { name: 'SpanName', hint: 'trace_operation_name' },
        ],
        filters: [timeRangeFilter('time'), equalsFilter('ServiceName', 'api'), equalsFilter('SpanName', 'HTTP GET /')],
        orderBy: [{ name: '', hint: 'time', dir: 'DESC' }],
        limit: 1000,
        meta: { traceDurationUnit: 'nanoseconds' },
      },
    });

    const converted = waitForQueryOn(page, OTEL_LOGS_DATASOURCE.uid, 'trace_links_logs');
    await explorePage.datasource.set(OTEL_LOGS_DATASOURCE.name);
    const { query, body } = await converted;

    await expectCompactEditor(page);
    expect(query.builderOptions?.queryType).toBe('logs');
    expect(query.rawSql).toContain(`ServiceName = 'api'`);
    expect(query.rawSql).not.toContain('SpanName');
    // The fixture window holds three api log rows and one worker row: three rows means the
    // ServiceName filter carried over, four would mean it was dropped.
    expect(rowCount(body)).toBe(3);
  });

  test('logs to logs keeps the search text and drops a filter on a column the new table lacks', async ({
    page,
    explorePage,
  }) => {
    await openExplore(page, {
      datasourceUid: SINGLE_LOGS_DATASOURCE_UID,
      from: FIXTURE_FROM_ISO,
      to: FIXTURE_TO_ISO,
      pluginVersion: BUILDER_PLUGIN_VERSION,
      builderOptions: EVENTS_LOGS_QUERY,
    });

    const converted = waitForQueryOn(page, OTEL_LOGS_DATASOURCE.uid, 'trace_links_logs');
    await explorePage.datasource.set(OTEL_LOGS_DATASOURCE.name);
    const { query, body } = await converted;

    await expectCompactEditor(page);
    await expect(page.getByPlaceholder('Search log body text...')).toHaveValue('timeout');
    expect(query.rawSql).toContain('timeout');
    // trace_links_logs has ServiceName but no `service` column, so that filter cannot carry over.
    expect(query.rawSql).not.toMatch(/\bservice\s*=/);
    // One row in the window mentions a timeout ("downstream timeout").
    expect(rowCount(body)).toBe(1);
  });

  test('logs to metrics replaces the query with an empty metrics query', async ({ page, explorePage }) => {
    await openExplore(page, {
      datasourceUid: SINGLE_LOGS_DATASOURCE_UID,
      from: FIXTURE_FROM_ISO,
      to: FIXTURE_TO_ISO,
      pluginVersion: BUILDER_PLUGIN_VERSION,
      builderOptions: EVENTS_LOGS_QUERY,
    });

    await explorePage.datasource.set(METRICS_DATASOURCE.name);

    // A metrics data source reads one table per point type, so a logs query cannot be shown as it
    // is: the editor replaces it with an empty metrics query and says why.
    const notice = page.getByTestId(Selectors.QueryBuilder.MetricsEditor.carriedOverNotice);
    await expect(notice).toBeVisible();
    await expect(notice).toContainText('Switched to a metrics data source');
    await expect(notice).toContainText('The Logs query came from another data source');
    // The catalog lookup replaces the loading placeholder once it resolves, so this also waits for
    // the metric tables and the metric list.
    await expect(page.getByPlaceholder(new RegExp(`^Search ${METRIC_COUNT} metrics$`))).toBeVisible({
      timeout: 15_000,
    });

    // The replacement drops the logs query, including its search text: the metric picked next sets
    // the table to read.
    const converted = waitForQueryOn(page, METRICS_DATASOURCE.uid, GAUGE_METRIC_TABLE, (sent) =>
      Boolean(sent.builderOptions?.metric?.name)
    );
    const picker = page.getByTestId(Selectors.QueryBuilder.MetricsEditor.metricPicker);
    await picker.getByRole('combobox').click();
    await page
      .getByRole('option', { name: new RegExp(`^${GAUGE_METRIC.replace(/\./g, '\\.')}`) })
      .first()
      .click();
    const { query, body } = await converted;

    expect(query.builderOptions?.metric?.name).toBe(GAUGE_METRIC);
    expect(query.rawSql).toContain(`MetricName = '${GAUGE_METRIC}'`);
    expect(query.rawSql).not.toContain('"e2e_test"."events"');
    // The notice explains a replacement, so it goes once a metric is picked.
    await expect(page.getByTestId(Selectors.QueryBuilder.MetricsEditor.carriedOverNotice)).toHaveCount(0);
    expect(rowCount(body)).toBeGreaterThan(0);
  });

  test('a link to a query on another table keeps its table and filters', async ({ page }) => {
    // A panel opened in Explore, a history entry or a shared link can read a table other than the
    // configured one. It belongs to this data source, so it is not converted.
    const tables: string[] = [];
    page.on('request', (request) => {
      const sent = request.url().includes('/api/ds/query') ? request.postDataJSON()?.queries?.[0] : undefined;
      if (sent?.refId === 'A') {
        tables.push(String(sent.rawSql ?? '').match(/"e2e_test"\."(\w+)"/)?.[1] ?? '');
      }
    });

    await openExplore(page, {
      datasourceUid: OTEL_LOGS_DATASOURCE.uid,
      from: FIXTURE_FROM_ISO,
      to: FIXTURE_TO_ISO,
      pluginVersion: BUILDER_PLUGIN_VERSION,
      builderOptions: EVENTS_LOGS_QUERY,
    });

    await expect(page.getByPlaceholder('Search log body text...')).toHaveValue('timeout');
    expect(tables).toContain('events');
    expect(tables).not.toContain('trace_links_logs');
  });

  test('edits in the classic builder fallback update rawSql and run the query', async ({
    page,
    explorePage,
    selectors,
  }) => {
    // When a single-table data source opens a query whose type does not match its signal (e.g.
    // a table query on a single-table logs data source), it falls back to the classic builder (#2073).
    // Edits made in that fallback must propagate through onChange and update rawSql (#2231).
    const firstQuery = waitForQueryOn(page, SINGLE_LOGS_DATASOURCE_UID, 'events');
    await page.goto(
      exploreUrl({
        datasourceUid: SINGLE_LOGS_DATASOURCE_UID,
        from: FIXTURE_FROM_ISO,
        to: FIXTURE_TO_ISO,
        pluginVersion: BUILDER_PLUGIN_VERSION,
        rawSql: 'SELECT "message" FROM "e2e_test"."events" LIMIT 100',
        builderOptions: {
          database: 'e2e_test',
          table: 'events',
          queryType: 'table',
          columns: [{ name: 'message' }],
          filters: [],
          limit: 100,
        },
      })
    );
    await firstQuery;

    await expect(page.getByText('Query Type', { exact: true })).toBeVisible();

    const limitInput = page.getByTestId(Selectors.QueryBuilder.LimitEditor.input);
    await expect(limitInput).toHaveValue('100');

    const updated = waitForQueryOn(page, SINGLE_LOGS_DATASOURCE_UID, 'events');
    await limitInput.fill('250');
    await limitInput.blur();
    // The builder of a Single source data source has no Run Query button, so click the toolbar's.
    // explorePage.runQuery() gives that click one second and then looks for the button in the
    // toolbar's overflow menu, which a wide window doesn't have, so a slow click on a busy machine
    // waited there until the test timed out, after the query had run.
    await explorePage.getByGrafanaSelector(selectors.components.RefreshPicker.runButtonV2).click();

    const { query } = await updated;
    expect(query.rawSql).toContain('LIMIT 250');
  });
});

// A dashboard keeps a query whose options do not fit the single-table data source, since the same
// options may have been authored before the data source switched to single-table mode. A notice
// offers the conversion Explore applies instead, so the user decides.
const PANEL_DASHBOARD_UID = 'e2e-single-table-switch-panel';

const OWNED_BY_LOGS = { type: PLUGIN_TYPE, uid: SINGLE_LOGS_DATASOURCE_UID };

// A traces query on e2e_test.trace_spans, as the single-table traces data source builds it. Its
// query type cannot be shown in the logs editor of the configured data source.
const TRACES_QUERY_ON_TRACE_SPANS = {
  format: 1,
  builderOptions: {
    database: 'e2e_test',
    table: 'trace_spans',
    queryType: 'traces',
    columns: [
      { name: 'Timestamp', hint: 'time' },
      { name: 'TraceId', hint: 'trace_id' },
      { name: 'ServiceName', hint: 'trace_service_name' },
      { name: 'SpanName', hint: 'trace_operation_name' },
    ],
    filters: [timeRangeFilter('time'), equalsFilter('ServiceName', 'api')],
    orderBy: [{ name: '', hint: 'time', dir: 'DESC' }],
    limit: 1000,
    meta: { traceDurationUnit: 'nanoseconds' },
  },
};

// A logs query this data source could have built, except that it reads e2e_test.trace_links_logs
// instead of the configured e2e_test.events. Nothing tells it apart from an authored query, so it
// opens as it is and the notice offers to point it at the configured table.
const LOGS_QUERY_ON_OTHER_TABLE = {
  format: 2,
  builderOptions: {
    database: 'e2e_test',
    table: 'trace_links_logs',
    queryType: 'logs',
    mode: 'list',
    columns: [
      { name: 'Timestamp', hint: 'time' },
      { name: 'Body', hint: 'log_message' },
      { name: 'SeverityText', hint: 'log_level' },
    ],
    filters: [timeRangeFilter('time')],
    orderBy: [{ name: '', hint: 'time', dir: 'DESC' }],
    limit: 1000,
    meta: { logMessageLike: 'timeout' },
  },
};

const dashboardPanel = (id: number, title: string, query: Record<string, unknown>) => ({
  id,
  title,
  type: 'table',
  gridPos: { x: 0, y: (id - 1) * 8, w: 24, h: 8 },
  datasource: OWNED_BY_LOGS,
  targets: [
    { refId: 'A', datasource: OWNED_BY_LOGS, editorType: 'builder', pluginVersion: BUILDER_PLUGIN_VERSION, ...query },
  ],
});

const SWITCH_PANEL_DASHBOARD = {
  uid: PANEL_DASHBOARD_UID,
  title: 'E2E single-table data source switch',
  schemaVersion: 39,
  panels: [
    dashboardPanel(1, 'traces query on a logs data source', TRACES_QUERY_ON_TRACE_SPANS),
    dashboardPanel(2, 'logs query on another table', LOGS_QUERY_ON_OTHER_TABLE),
  ],
};

test.describe('Single-table defaults in the panel editor', () => {
  test.describe.configure({ mode: 'serial' });

  test.beforeEach(async ({ request }) => {
    skipFixtureTestsOnCloud('trace_links_logs.sql and trace_spans.sql');
    const created = await request.post('/api/dashboards/db', {
      data: { dashboard: SWITCH_PANEL_DASHBOARD, overwrite: true },
    });
    expect(created.ok()).toBe(true);
  });

  test.afterEach(async ({ request }) => {
    await request.delete(`/api/dashboards/uid/${PANEL_DASHBOARD_UID}`);
  });

  test('a query of another signal offers the data source defaults', async ({ page, gotoPanelEditPage }) => {
    const panelEditPage = await gotoPanelEditPage({ dashboard: { uid: PANEL_DASHBOARD_UID }, id: '1' });
    await panelEditPage.timeRange.set({ from: FIXTURE_FROM_ISO, to: FIXTURE_TO_ISO });

    // A traces query cannot be shown in the logs editor, so the classic builder shows it as it is
    // and the notice offers to replace it.
    await expect(page.getByText('Query Type', { exact: true }).first()).toBeVisible();
    await expect(page.getByRole('radio', { name: 'Traces' })).toBeChecked();
    await expect(page.getByText(/FROM "e2e_test"\."trace_spans"/)).toBeVisible();
    const notice = page.getByTestId(Selectors.QueryBuilder.signalDefaultsNotice);
    await expect(notice).toBeVisible();
    await expect(notice).toContainText('This data source queries logs');
    await expect(notice).toContainText('This query was built for Traces');

    const converted = waitForQueryOn(page, SINGLE_LOGS_DATASOURCE_UID, 'events');
    await page.getByTestId(Selectors.QueryBuilder.useSignalDefaultsButton).click();
    const { query, body } = await converted;

    expect(query.builderOptions?.queryType).toBe('logs');
    // trace_spans has no `service` column, so the carried filter cannot survive the conversion.
    expect(query.rawSql).not.toContain('ServiceName');
    // The query now fits the logs editor, so it opens there and the notice is gone.
    await expect(page.getByTestId(Selectors.QueryBuilder.signalDefaultsNotice)).toHaveCount(0);
    await expectCompactEditor(page);
    expect(rowCount(body)).toBeGreaterThan(0);
  });

  test('a query reading another table offers the configured one', async ({ page, gotoPanelEditPage }) => {
    const panelEditPage = await gotoPanelEditPage({ dashboard: { uid: PANEL_DASHBOARD_UID }, id: '2' });
    await panelEditPage.timeRange.set({ from: FIXTURE_FROM_ISO, to: FIXTURE_TO_ISO });

    // The query type fits, so it opens in the compact editor as it is, search text included; only
    // its table is not the configured one.
    await expectCompactEditor(page);
    await expect(page.getByPlaceholder('Search log body text...')).toHaveValue('timeout');
    const notice = page.getByTestId(Selectors.QueryBuilder.signalDefaultsNotice);
    await expect(notice).toBeVisible();
    await expect(notice).toContainText('This data source queries events');
    await expect(notice).toContainText('This query reads e2e_test.trace_links_logs instead');

    const converted = waitForQueryOn(page, SINGLE_LOGS_DATASOURCE_UID, 'events');
    await page.getByTestId(Selectors.QueryBuilder.useSignalDefaultsButton).click();
    const { query, body } = await converted;

    expect(query.builderOptions?.queryType).toBe('logs');
    // The search text is kept; the configured table's own log columns replace the other table's.
    expect(query.rawSql).toContain('timeout');
    expect(query.rawSql).not.toContain('Body');
    await expect(page.getByTestId(Selectors.QueryBuilder.signalDefaultsNotice)).toHaveCount(0);
    await expect(page.getByPlaceholder('Search log body text...')).toHaveValue('timeout');
    // One seeded row in the window mentions a timeout.
    expect(rowCount(body)).toBe(1);
  });
});
