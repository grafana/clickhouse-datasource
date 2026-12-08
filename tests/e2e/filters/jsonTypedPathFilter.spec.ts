import { expect, test } from '@grafana/plugin-e2e';
import { FilterOperator, QueryType, StringFilter } from '../../../src/types/queryBuilder';
import { pluginVersion } from '../../../src/utils/version';
import { builderFieldRow } from '../helpers/builder';
import { FIXTURE_FROM_ISO, FIXTURE_TO_ISO, skipFixtureTestsOnCloud } from '../helpers/env';
import { exploreUrl } from '../helpers/explore';
import { rowCount, waitForQueryDataResponseWithBody } from '../helpers/queryResponse';
import { runQuery } from '../helpers/sqlEditor';

// ---------------------------------------------------------------------------
// Builder filters on a JSON column with typed paths
//
// A JSON column's type lists its typed paths, so it can name a number type
// (`http.status UInt16`) or a path with "int" in its name (`http.endpoint`).
// Unit tests in utils.test.ts and filterOperatorOptions.test.ts cover the type
// checks. Only E2E confirms the filter row the builder renders for a path of
// such a column: string operators, a text value and a query that runs.
//
// Fixture: e2e_test.json_typed_paths (tests/fixtures/json_typed_paths.sql),
// two of whose three rows have the endpoint /cart.
// ---------------------------------------------------------------------------

const endpointFilter: StringFilter = {
  filterType: 'custom',
  key: 'attributes',
  type: 'JSON(`http.status` UInt16, `http.endpoint` String)',
  mapKey: 'http.endpoint',
  operator: FilterOperator.Equals,
  condition: 'AND',
  value: '/cart',
};

test.describe('Builder filters on a JSON column with typed paths', () => {
  test.beforeEach(() => {
    skipFixtureTestsOnCloud('json_typed_paths.sql');
  });

  test('a path of a JSON column whose type names a number type gets the string operators', async ({
    page,
    explorePage,
  }) => {
    await page.goto(
      exploreUrl({
        from: FIXTURE_FROM_ISO,
        to: FIXTURE_TO_ISO,
        pluginVersion,
        builderOptions: {
          database: 'e2e_test',
          table: 'json_typed_paths',
          queryType: QueryType.Table,
          mode: 'list',
          columns: [{ name: 'message' }],
          filters: [endpointFilter],
          orderBy: [],
          limit: 100,
        },
      })
    );
    await expect(page.getByRole('radio', { name: 'Query Builder' })).toBeChecked();

    const filterRow = builderFieldRow(page, 'Filters');
    await expect(filterRow.getByTestId('query-builder-filters-single-string-value-container')).toBeVisible();
    await expect(filterRow.getByTestId('query-builder-filters-number-value-container')).toHaveCount(0);

    // Column, path, then operator.
    await filterRow.getByRole('combobox').nth(2).click();
    await expect(page.getByRole('option', { name: 'LIKE', exact: true })).toBeVisible();
    await page.keyboard.press('Escape');

    const { responsePromise, getBody } = await waitForQueryDataResponseWithBody(explorePage);
    await runQuery(page);
    await responsePromise;
    await expect(page.locator('pre').filter({ hasText: 'FROM' }).first()).toContainText(
      "attributes.`http`.`endpoint`::Nullable(String) = '/cart'"
    );
    expect(rowCount(getBody())).toBe(2);
  });
});
