// E2E coverage for the Columns field's width cap (#2171). ColumnsEditor caps its own wrapper and
// leaves the wrapping to Grafana's MultiSelect. @grafana/ui comes from the running Grafana, so unit
// tests only see the repo's version; only E2E confirms that the Select in each Grafana version on
// the matrix wraps the chips inside the cap.

import { expect, test } from '@grafana/plugin-e2e';
import { QueryType } from '../../../src/types/queryBuilder';
import { Components as Selectors } from '../../../src/selectors';
import { pickBuilderSelect, switchToBuilderMode } from '../helpers/builder';
import { FIXTURE_FROM_ISO, FIXTURE_TO_ISO, skipFixtureTestsOnCloud } from '../helpers/env';
import { exploreUrl } from '../helpers/explore';

// tests/fixtures/otel_logs_v0151.sql. "Add all columns" adds 10 chips here, too many for one row.
const OTEL_DATABASE = 'e2e_test';
const OTEL_TABLE = 'otel_logs_v151';
// The max-width in ColumnsEditor.tsx.
const COLUMNS_MAX_WIDTH = 760;

test.describe('Columns field width cap (#2171)', () => {
  test.beforeEach(() => {
    skipFixtureTestsOnCloud('otel_logs_v0151.sql');
  });

  test('wraps the chips inside a capped field after "Add all columns"', async ({ page }) => {
    await page.goto(exploreUrl({ queryType: QueryType.Logs, from: FIXTURE_FROM_ISO, to: FIXTURE_TO_ISO }));
    await switchToBuilderMode(page, QueryType.Logs);
    await pickBuilderSelect(page, 'Database', OTEL_DATABASE, { allowAutoPopulated: true });
    await pickBuilderSelect(page, 'Table', OTEL_TABLE, { allowAutoPopulated: true });

    const field = page.getByTestId(Selectors.QueryBuilder.ColumnsEditor.multiSelectWrapper);
    await field.getByRole('combobox').click();
    await page.getByRole('option', { name: 'Add all columns', exact: true }).click();
    // The table's first and last scalar columns. Once the last chip shows, all of them have rendered.
    const firstChip = field.getByText('TraceId', { exact: true });
    const lastChip = field.getByText('EventName', { exact: true });
    await expect(lastChip).toBeVisible();

    const fieldBox = await field.boundingBox();
    const firstBox = await firstChip.boundingBox();
    const lastBox = await lastChip.boundingBox();
    if (fieldBox === null || firstBox === null || lastBox === null) {
      throw new Error('expected the Columns field and its first and last chips to be laid out');
    }
    expect(fieldBox.width).toBeLessThanOrEqual(COLUMNS_MAX_WIDTH);
    // The chips wrap: the last one sits on a lower row than the first.
    expect(lastBox.y).toBeGreaterThan(firstBox.y);
  });
});
