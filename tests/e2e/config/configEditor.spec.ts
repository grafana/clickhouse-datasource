import { expect, test } from '@grafana/plugin-e2e';
import type { Page } from '@playwright/test';
import { CHConfig } from '../../../src/types/config';
import { createTestDataSources, deleteTestDataSources } from '../helpers/datasources';
import { isCloudRun, PLUGIN_TYPE, SINGLE_LOGS_DATASOURCE_UID, SINGLE_TRACES_DATASOURCE_UID } from '../helpers/env';

// E2E coverage for the datasource config editor: section rendering across the
// V1 and V2 (newClickhouseConfigPageDesign) layouts, provisioned values, and
// save & test health checks against a real ClickHouse instance. Unit tests
// cover the editor's change handlers; only E2E can confirm the full
// Grafana-to-backend health check round-trip and the rendered form behavior.

const PROVISIONING_FILE = 'clickhouse.yml';

function resolveClickhouseUrl(env = process.env) {
  const { CI, DS_INSTANCE_HOST } = env;
  return DS_INSTANCE_HOST || (CI ? 'clickhouse-server' : 'localhost');
}

async function configurePDC(page: Page, networkName: string) {
  await page.getByRole('combobox', { name: 'Private data source connect' }).click();
  await page.getByText(networkName).click();
}

/**
 * Waits for the config editor to fully render, then returns true if V2
 * (newClickhouseConfigPageDesign) is active. The wait is an `expect`, so it
 * inherits `expect.timeout` from playwright.config.ts (raised for Cloud runs,
 * where the editor takes longer than a fixed 10 s ceiling to render) instead
 * of a timeout of its own. `isVisible()` alone returns at once without waiting.
 */
async function isV2Editor(page: Page): Promise<boolean> {
  await expect(
    page.locator('[placeholder="Enter server address"], [placeholder="Server address"]').first()
  ).toBeVisible();
  return page.locator('[placeholder="Enter server address"]').isVisible();
}

async function fillConnectionDetails(page: Page, isV2: boolean) {
  await page.getByPlaceholder(isV2 ? 'Enter server address' : 'Server address').fill(resolveClickhouseUrl());
  await page.getByPlaceholder(isV2 ? 'Enter server port' : '9000').fill(process.env.DS_INSTANCE_PORT ?? '9000');
  await page.getByPlaceholder(isV2 ? 'Enter username' : 'default').fill(process.env.DS_INSTANCE_USERNAME ?? 'default');
  await page.getByPlaceholder(isV2 ? 'Enter password' : 'password').fill(process.env.DS_INSTANCE_PASSWORD ?? '');
  if (process.env.DS_PDC_NETWORK_NAME) {
    await configurePDC(page, process.env.DS_PDC_NETWORK_NAME);
  }
}

async function expandAdditionalSettings(page: Page, isV2: boolean) {
  const toggle = isV2
    ? page.locator('#additional').getByRole('button', { name: /Additional settings/ })
    : page.getByRole('button', { name: 'Expand section Additional settings' });
  await toggle.click();
}

const POOL_SETTINGS = [
  { label: 'Max Open Connections', key: 'maxOpenConns' },
  { label: 'Max Idle Connections', key: 'maxIdleConns' },
  { label: 'Connection Max Lifetime (minutes)', key: 'connMaxLifetime' },
];

test.describe('Config editor', () => {
  test.describe('rendering', () => {
    test('smoke: renders config editor', { tag: ['@plugins'] }, async ({ createDataSourceConfigPage, page }) => {
      await createDataSourceConfigPage({ type: PLUGIN_TYPE });
      const isV2 = await isV2Editor(page);
      // V2 renders section titles inside CollapsableSection: the toggle button gets
      // aria-label pointing to the label div, so getByRole('button') is the right selector.
      await expect(
        isV2
          ? page.getByRole('button', { name: 'Server and encryption' })
          : page.getByRole('heading', { name: 'Server' })
      ).toBeVisible();
    });

    test('renders Server section', async ({ createDataSourceConfigPage, page }) => {
      await createDataSourceConfigPage({ type: PLUGIN_TYPE });
      const isV2 = await isV2Editor(page);
      await expect(
        isV2
          ? page.getByRole('button', { name: 'Server and encryption' })
          : page.getByRole('heading', { name: 'Server' })
      ).toBeVisible();
      await expect(page.getByPlaceholder(isV2 ? 'Enter server address' : 'Server address')).toBeVisible();
      await expect(page.getByPlaceholder(isV2 ? 'Enter server port' : '9000')).toBeVisible();
      await expect(page.getByRole('radio', { name: 'Native' })).toBeVisible();
      await expect(page.getByRole('radio', { name: 'HTTP' })).toBeVisible();
    });

    test('renders TLS / SSL Settings section', async ({ createDataSourceConfigPage, page }) => {
      await createDataSourceConfigPage({ type: PLUGIN_TYPE });
      const isV2 = await isV2Editor(page);
      if (isV2) {
        await expect(page.getByRole('button', { name: 'TLS/SSL settings' })).toBeVisible();
        // TLS/SSL section is collapsed by default in V2 — expand it before checking inner fields.
        await page.getByRole('button', { name: 'TLS/SSL settings' }).click();
      } else {
        await expect(page.getByRole('heading', { name: 'TLS / SSL Settings' })).toBeVisible();
      }
      // The label and description for these fields share identical text — use .first() to
      // target the visible label div, not the description span that follows it.
      await expect(page.getByText('Skip TLS Verify').first()).toBeVisible();
      await expect(page.getByText('TLS Client Auth').first()).toBeVisible();
    });

    test('renders Credentials section', async ({ createDataSourceConfigPage, page }) => {
      await createDataSourceConfigPage({ type: PLUGIN_TYPE });
      const isV2 = await isV2Editor(page);
      await expect(
        isV2
          ? page.getByRole('button', { name: 'Database credentials' })
          : page.getByRole('heading', { name: 'Credentials' })
      ).toBeVisible();
      await expect(page.getByPlaceholder(isV2 ? 'Enter username' : 'default')).toBeVisible();
      await expect(page.getByPlaceholder(isV2 ? 'Enter password' : 'password')).toBeVisible();
    });
  });

  test.describe('provisioned datasource', () => {
    test.beforeEach(() => {
      test.skip(
        isCloudRun,
        'Provisioned-datasource tests assert values from the local provisioning/datasources/clickhouse.yml file, which is not applied on the shared Cloud instance.'
      );
    });

    test('should load provisioned server address', async ({
      readProvisionedDataSource,
      gotoDataSourceConfigPage,
      page,
    }) => {
      const ds = await readProvisionedDataSource<CHConfig>({ fileName: PROVISIONING_FILE });
      await gotoDataSourceConfigPage(ds.uid);
      const isV2 = await isV2Editor(page);
      await expect(page.getByPlaceholder(isV2 ? 'Enter server address' : 'Server address')).toHaveValue(
        'clickhouse-server'
      );
    });

    test('should load provisioned port and protocol', async ({
      readProvisionedDataSource,
      gotoDataSourceConfigPage,
      page,
    }) => {
      const ds = await readProvisionedDataSource<CHConfig>({ fileName: PROVISIONING_FILE });
      await gotoDataSourceConfigPage(ds.uid);
      const isV2 = await isV2Editor(page);
      await expect(page.getByPlaceholder(isV2 ? 'Enter server port' : '9000')).toHaveValue('9000');
      await expect(page.getByRole('radio', { name: 'Native' })).toBeChecked();
    });
  });

  test.describe('save & test', () => {
    test('should pass health check for provisioned datasource', async ({
      readProvisionedDataSource,
      gotoDataSourceConfigPage,
      page,
    }) => {
      test.skip(
        isCloudRun,
        'Provisioned-datasource tests assert values from the local provisioning/datasources/clickhouse.yml file, which is not applied on the shared Cloud instance.'
      );
      // Provisioned datasources show a read-only "Test" button (not "Save & test"),
      // since the UI cannot modify provisioned configuration.
      const ds = await readProvisionedDataSource<CHConfig>({ fileName: PROVISIONING_FILE });
      await gotoDataSourceConfigPage(ds.uid);
      await page.getByRole('button', { name: 'Test' }).click();
      await expect(page.getByText('Data source is working')).toBeVisible();
    });

    test('invalid credentials should return an error', async ({ createDataSourceConfigPage, page }) => {
      // save & test runs a health check against an ad-hoc datasource. On the shared Cloud
      // instance the managed ClickHouse host is cluster-internal (reachable only via PDC /
      // secure socks proxy), so a health check from an ad-hoc DS built out of the repo's
      // `ds-instance` secret hangs instead of returning. Covered by local/PR CI.
      test.skip(
        isCloudRun,
        'Ad-hoc save & test connectivity is not reliable on the shared Cloud instance; covered by local/PR CI.'
      );
      const configPage = await createDataSourceConfigPage({ type: PLUGIN_TYPE });
      const isV2 = await isV2Editor(page);
      await page.getByPlaceholder(isV2 ? 'Enter server address' : 'Server address').fill(resolveClickhouseUrl());
      if (isV2) {
        await page.getByPlaceholder('Enter server port').fill('9000');
        await page.getByPlaceholder('Enter username').fill('invalid_user');
      }
      await expect(configPage.saveAndTest()).not.toBeOK();
    });

    test('valid credentials should display a success alert on the page', async ({
      createDataSourceConfigPage,
      page,
    }) => {
      // Requires ClickHouse to be reachable FROM INSIDE the Grafana container.
      // In Docker Compose, set DS_INSTANCE_HOST=clickhouse-server. Skipped otherwise.
      test.skip(
        !process.env.CI && !process.env.DS_INSTANCE_HOST,
        'ClickHouse must be reachable from inside Grafana; set DS_INSTANCE_HOST or run in CI'
      );
      // On the shared Cloud instance the managed ClickHouse host is cluster-internal (PDC only);
      // an ad-hoc DS built from the repo's `ds-instance` secret does not route there, so the
      // health check hangs. The managed datasource's own connectivity is exercised by the query tests.
      test.skip(
        isCloudRun,
        'Ad-hoc save & test connectivity is not reliable on the shared Cloud instance; covered by local/PR CI.'
      );

      const configPage = await createDataSourceConfigPage({ type: PLUGIN_TYPE });
      const isV2 = await isV2Editor(page);
      await fillConnectionDetails(page, isV2);
      await configPage.saveAndTest();
      await expect(configPage).toHaveAlert('success', { hasNotText: 'Datasource updated' });
    });

    test('health check passes over the HTTP protocol', async ({ createDataSourceConfigPage, page }) => {
      // Requires ClickHouse to be reachable FROM INSIDE the Grafana container.
      // In Docker Compose, set DS_INSTANCE_HOST=clickhouse-server. Skipped otherwise.
      test.skip(
        !process.env.CI && !process.env.DS_INSTANCE_HOST,
        'ClickHouse must be reachable from inside Grafana; set DS_INSTANCE_HOST or run in CI'
      );
      // Same Cloud constraint as the valid-credentials test: the managed ClickHouse host is
      // cluster-internal (PDC only), so an ad-hoc save & test health check hangs.
      test.skip(
        isCloudRun,
        'Ad-hoc save & test connectivity is not reliable on the shared Cloud instance; covered by local/PR CI.'
      );

      const configPage = await createDataSourceConfigPage({ type: PLUGIN_TYPE });
      const isV2 = await isV2Editor(page);
      await page.getByPlaceholder(isV2 ? 'Enter server address' : 'Server address').fill(resolveClickhouseUrl());
      // The V1 port placeholder tracks the protocol's default port, so after
      // switching protocol we target the input by its accessible name instead.
      await page.getByRole('radio', { name: 'HTTP' }).click();
      // 8123 is ClickHouse's default HTTP interface port, which the e2e
      // clickhouse-server container listens on alongside native 9000.
      await page.getByRole('spinbutton', { name: 'Server port' }).fill('8123');
      await page
        .getByPlaceholder(isV2 ? 'Enter username' : 'default')
        .fill(process.env.DS_INSTANCE_USERNAME ?? 'default');
      await page.getByPlaceholder(isV2 ? 'Enter password' : 'password').fill(process.env.DS_INSTANCE_PASSWORD ?? '');

      if (process.env.DS_PDC_NETWORK_NAME) {
        await configurePDC(page, process.env.DS_PDC_NETWORK_NAME);
      }

      await configPage.saveAndTest();
      await expect(configPage).toHaveAlert('success', { hasNotText: 'Datasource updated' });
    });

    test('switching protocol updates the default port', async ({ createDataSourceConfigPage, page }) => {
      // Pure UI test: no health check runs, so no connectivity or Cloud skip is needed.
      // Neither editor writes the default into the stored port value on protocol change
      // (onProtocolToggle in CHConfigEditor.tsx and ServerAndEncryptionSection.tsx only
      // sets jsonData.protocol). V1 surfaces the default as the port input's placeholder,
      // V2 keeps a static placeholder and surfaces it in the field description text.
      await createDataSourceConfigPage({ type: PLUGIN_TYPE });
      const isV2 = await isV2Editor(page);

      // Fresh datasource: useConfigDefaults (CHConfigEditorHooks.ts) applies
      // protocol=native and leaves secure connection off, so the suggested
      // default port starts in the insecure Native family (9000).
      await expect(page.getByRole('radio', { name: 'Native' })).toBeChecked();
      const portInput = page.getByRole('spinbutton', { name: 'Server port' });

      if (isV2) {
        await expect(page.getByText('(default for Native: 9000)')).toBeVisible();
        await page.getByRole('radio', { name: 'HTTP' }).click();
        await expect(page.getByText('(default for HTTP: 8123)')).toBeVisible();
        await page.getByRole('radio', { name: 'Native' }).click();
        await expect(page.getByText('(default for Native: 9000)')).toBeVisible();
      } else {
        await expect(portInput).toHaveAttribute('placeholder', '9000');
        await page.getByRole('radio', { name: 'HTTP' }).click();
        await expect(portInput).toHaveAttribute('placeholder', '8123');
        await page.getByRole('radio', { name: 'Native' }).click();
        await expect(portInput).toHaveAttribute('placeholder', '9000');
      }

      // The stored port value itself is never auto-filled by a protocol flip.
      await expect(portInput).toHaveValue('');
    });

    test('mandatory fields should show error if left empty', async ({ createDataSourceConfigPage, page }) => {
      await createDataSourceConfigPage({ type: PLUGIN_TYPE });

      // This test requires the V2 config editor (newClickhouseConfigPageDesign feature toggle).
      // The V2 editor shows inline validation errors on blur; V1 only shows them after save.
      const isV2 = await isV2Editor(page);
      test.skip(!isV2, 'Requires newClickhouseConfigPageDesign feature toggle to be enabled');

      const hostInput = page.getByPlaceholder('Enter server address');
      await hostInput.focus();
      await hostInput.press('Tab');
      await expect(page.getByText('Server address required', { exact: true })).toBeVisible();

      const portInput = page.getByPlaceholder('Enter server port');
      await portInput.focus();
      await portInput.press('Tab');
      await expect(page.getByText('Port is required', { exact: true })).toBeVisible();

      // In V2, validation blocks the save when required fields are empty — no network
      // request is made. Grafana surfaces the errors in the testing-status banner instead.
      await page.getByRole('button', { name: 'Save & test' }).click();
      await expect(page.getByText('Server address required', { exact: true })).toBeVisible();
      await expect(page.getByText('Port is required', { exact: true })).toBeVisible();
    });
  });
  test.describe('connection pool settings', () => {
    // Save & test is the only backend surface here: the health check runs LoadSettings,
    // so a value the parser rejects fails it with a message that names the key.
    test.skip(
      !process.env.CI && !process.env.DS_INSTANCE_HOST,
      'ClickHouse must be reachable from inside Grafana; set DS_INSTANCE_HOST or run in CI'
    );
    test.skip(
      isCloudRun,
      'Ad-hoc save & test connectivity is not reliable on the shared Cloud instance; covered by local/PR CI.'
    );

    for (const { label, key } of POOL_SETTINGS) {
      test(`a decimal ${label} value fails the health check naming ${key}`, async ({
        createDataSourceConfigPage,
        page,
      }) => {
        const configPage = await createDataSourceConfigPage({ type: PLUGIN_TYPE });
        const isV2 = await isV2Editor(page);
        await fillConnectionDetails(page, isV2);
        await expandAdditionalSettings(page, isV2);
        await page.getByLabel(label).fill('1.5');
        await expect(configPage.saveAndTest()).not.toBeOK();
        await expect(configPage).toHaveAlert('error', { hasText: `could not parse ${key} value` });
      });
    }

    test('whole pool setting values pass the health check', async ({ createDataSourceConfigPage, page }) => {
      const configPage = await createDataSourceConfigPage({ type: PLUGIN_TYPE });
      const isV2 = await isV2Editor(page);
      await fillConnectionDetails(page, isV2);
      await expandAdditionalSettings(page, isV2);
      for (const { label } of POOL_SETTINGS) {
        await page.getByLabel(label).fill('1');
      }
      await configPage.saveAndTest();
      await expect(configPage).toHaveAlert('success', { hasNotText: 'Datasource updated' });
    });
  });

  test.describe('single source table', () => {
    // Save & test of a Single source data source also looks its tables up. The data sources with a
    // wrong name, and the metrics one, are created through the API, inheriting the connection of
    // the base e2e data source, which needs a passwordless ClickHouse; they and the provisioned ones
    // read the tables seeded by tests/fixtures. Neither is available on the shared Cloud instance.
    // cspell:ignore eventz tset
    test.skip(isCloudRun, 'Needs API-created data sources and the seeded e2e_test tables, not available on Cloud.');
    // Serial keeps every test in one worker so the beforeAll/afterAll datasource lifecycle cannot
    // race a test running in a parallel worker.
    test.describe.configure({ mode: 'serial' });

    const WRONG_NAMES = [
      {
        uid: 'clickhouse-e2e-logs-missing-table',
        name: 'ClickHouse Single Logs, missing table (e2e)',
        jsonData: {
          configMode: 'single-table',
          signalType: 'logs',
          logs: { defaultDatabase: 'e2e_test', defaultTable: 'eventz' },
        },
        error: 'Table e2e_test.eventz does not exist',
      },
      {
        uid: 'clickhouse-e2e-traces-missing-db',
        name: 'ClickHouse Single Traces, missing database (e2e)',
        jsonData: {
          configMode: 'single-table',
          signalType: 'traces',
          traces: { defaultDatabase: 'e2e_tset', defaultTable: 'trace_spans' },
        },
        error: 'Database e2e_tset does not exist',
      },
      {
        uid: 'clickhouse-e2e-metrics-missing-table',
        name: 'ClickHouse Single Metrics, missing table (e2e)',
        jsonData: {
          configMode: 'single-table',
          signalType: 'metrics',
          metrics: { defaultDatabase: 'e2e_test', gaugeTable: 'otel_metrics_gauges' },
        },
        error: 'Table e2e_test.otel_metrics_gauges does not exist',
      },
      {
        uid: 'clickhouse-e2e-metrics-no-tables',
        name: 'ClickHouse Single Metrics, no metric tables (e2e)',
        jsonData: { configMode: 'single-table', signalType: 'metrics', metrics: { defaultDatabase: 'system' } },
        error: 'None of the tables of this data source exist in database system',
      },
    ];
    // tests/fixtures/otel_metrics.sql creates every metric table under its exporter default name.
    const METRICS = {
      uid: 'clickhouse-e2e-metrics-default-tables',
      name: 'ClickHouse Single Metrics, default tables (e2e)',
      jsonData: { configMode: 'single-table', signalType: 'metrics', metrics: { defaultDatabase: 'e2e_test' } },
    };

    test.beforeAll(async () => {
      await deleteTestDataSources([...WRONG_NAMES, METRICS]);
      await createTestDataSources([...WRONG_NAMES, METRICS]);
    });

    test.afterAll(async () => {
      await deleteTestDataSources([...WRONG_NAMES, METRICS]);
    });

    for (const { uid, name, error } of WRONG_NAMES) {
      test(`${name} fails Save & test with the name ClickHouse reports`, async ({ gotoDataSourceConfigPage }) => {
        const configPage = await gotoDataSourceConfigPage(uid);
        await expect(configPage.saveAndTest()).not.toBeOK();
        await expect(configPage).toHaveAlert('error', { hasText: error });
      });
    }

    test(`${METRICS.name} passes Save & test`, async ({ gotoDataSourceConfigPage }) => {
      const configPage = await gotoDataSourceConfigPage(METRICS.uid);
      await expect(configPage.saveAndTest()).toBeOK();
      await expect(configPage).toHaveAlert('success', { hasNotText: 'Datasource updated' });
    });

    for (const uid of [SINGLE_LOGS_DATASOURCE_UID, SINGLE_TRACES_DATASOURCE_UID]) {
      test(`provisioned ${uid} passes the health check`, async ({ gotoDataSourceConfigPage, page }) => {
        // Provisioned data sources show a read-only "Test" button instead of "Save & test".
        await gotoDataSourceConfigPage(uid);
        await page.getByRole('button', { name: 'Test' }).click();
        await expect(page.getByText('Data source is working')).toBeVisible();
      });
    }
  });
});
