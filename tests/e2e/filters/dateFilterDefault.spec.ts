import { expect, test } from '@grafana/plugin-e2e';
import type { Locator, Page } from '@playwright/test';
import { QueryType } from '../../../src/types/queryBuilder';
import { builderFieldRow } from '../helpers/builder';
import { FIXTURE_FROM_ISO, FIXTURE_TO_ISO, skipFixtureTestsOnCloud } from '../helpers/env';
import { exploreUrl } from '../helpers/explore';
import { runQuery } from '../helpers/sqlEditor';

// ---------------------------------------------------------------------------
// Default value of a new filter on a Date or DateTime column
//
// FilterEditor gives a filter on a Date or DateTime column the value today().
// It used to store the label TODAY, which the SQL generator quoted as the string 'TODAY', and
// ClickHouse failed to parse that as a Date. Unit tests in FilterEditor.test.tsx and
// sqlGenerator.test.ts cover the stored value and the SQL. This spec checks the whole path through
// the builder UI: add a filter, pick the column, and the SQL preview and the query that is sent
// carry today().
//
// Fixtures: e2e_test.macro_events (Date column event_date) and e2e_test.json_typed_paths
// (DateTime column timestamp).
// ---------------------------------------------------------------------------

// A 4.x plugin version opens builderOptions in the Query Builder instead of migrating them to SQL.
const BUILDER_PLUGIN_VERSION = '4.0.0';

const CASES = [
  { type: 'Date', fixture: 'macro_events', column: 'event_date', selected: 'value' },
  { type: 'DateTime', fixture: 'json_typed_paths', column: 'timestamp', selected: 'message' },
];

/**
 * Pick an option in one of the Combobox inputs the filter editor renders. The option is clicked by
 * exact name from the portalled listbox, because the fuzzy filter can keep several candidates visible.
 */
async function pickComboboxOption(page: Page, combobox: Locator, value: string) {
  await combobox.click();
  await combobox.fill(value);
  await page.getByRole('option', { name: value, exact: true }).click();
}

test.describe('Default value of a new filter on a Date or DateTime column', () => {
  test.beforeEach(() => {
    skipFixtureTestsOnCloud('macro_events.sql');
    skipFixtureTestsOnCloud('json_typed_paths.sql');
  });

  for (const { type, fixture, column, selected } of CASES) {
    test(`a new ${type} filter defaults to today(), not the string 'TODAY'`, async ({ page }) => {
      await page.goto(
        exploreUrl({
          pluginVersion: BUILDER_PLUGIN_VERSION,
          from: FIXTURE_FROM_ISO,
          to: FIXTURE_TO_ISO,
          builderOptions: {
            database: 'e2e_test',
            table: fixture,
            queryType: QueryType.Table,
            mode: 'list',
            columns: [{ name: selected }],
            filters: [],
            orderBy: [],
            limit: 100,
          },
        })
      );
      await expect(page.getByRole('radio', { name: 'Query Builder' })).toBeChecked();

      // A new filter starts as IS ANYTHING with no column. Picking a Date or DateTime column
      // switches it to an equality filter with the default date value.
      await page.locator('.query-editor-row').getByRole('button', { name: 'Filter', exact: true }).click();
      const filterRow = builderFieldRow(page, 'Filters');
      await pickComboboxOption(page, filterRow.getByRole('combobox').nth(0), column);
      await expect(filterRow.getByTestId('query-builder-filters-date-value-container')).toBeVisible();

      const preview = builderFieldRow(page, 'SQL Preview').locator('pre');
      await expect(preview).toContainText(new RegExp(`${column}"? = today\\(\\)`));
      await expect(preview).not.toContainText(/'TODAY'/i);

      // Wait for the request with the generated SQL, because loading the page can run the query first.
      const responsePromise = page.waitForResponse(
        (r) => r.url().includes('/api/ds/query') && (r.request().postData() ?? '').includes('= today()')
      );
      await runQuery(page);
      const response = await responsePromise;
      expect(response.ok()).toBe(true);
      const sent = response.request().postData() ?? '';
      expect(sent).not.toMatch(/'TODAY'/i);

      // ClickHouse accepted the query, so the response carries no error.
      const body = (await response.json()) as { results?: Record<string, { error?: string }> };
      expect(body.results?.A?.error).toBeUndefined();
    });
  }
});
