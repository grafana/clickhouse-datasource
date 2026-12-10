import { expect, test } from '@grafana/plugin-e2e';
import { FilterOperator, TimeUnit } from '../../../src/types/queryBuilder';
import { builderFieldRow } from '../helpers/builder';
import { FIXTURE_FROM_ISO, FIXTURE_TO_ISO, skipFixtureTestsOnCloud } from '../helpers/env';
import { exploreUrl } from '../helpers/explore';
import { runQuery } from '../helpers/sqlEditor';

// Regression guard for the typed duration filter in the Traces query builder.
//
// The duration filter accepts text such as "2.01s" and converts it to the unit the Duration column
// is stored in. On a column stored in milliseconds that conversion used to divide nanoseconds by
// the unit in binary floating point and produced 2009.9999999999998 in the generated SQL. The fix
// (nanosecondsToStoredUnit in src/components/queryBuilder/durationInput.ts) keeps the 15
// significant digits a double holds, so the SQL carries 2010. Unit tests in
// durationInput.test.ts cover the conversion. This spec checks the typed text through the builder
// UI to the SQL preview and the query that is sent.
//
// The builder opens on trace_spans (tests/fixtures/trace_spans.sql) with the same Duration column
// as traceQueryNoCrash.spec.ts, here declared as stored in milliseconds.

// A 4.x plugin version opens builderOptions in the Query Builder instead of migrating them to SQL
// (same as filters/inFilterTypes.spec.ts).
const BUILDER_PLUGIN_VERSION = '4.0.0';

const DURATION_INPUT_TEST_ID = 'query-builder-filters-duration-value-input';

const TRACE_BUILDER_OPTIONS = {
  database: 'e2e_test',
  table: 'trace_spans',
  queryType: 'traces',
  mode: 'list',
  columns: [
    { name: 'TraceId', type: 'String', hint: 'trace_id' },
    { name: 'SpanId', type: 'String', hint: 'trace_span_id' },
    { name: 'ParentSpanId', type: 'String', hint: 'trace_parent_span_id' },
    { name: 'ServiceName', type: 'LowCardinality(String)', hint: 'trace_service_name' },
    { name: 'SpanName', type: 'LowCardinality(String)', hint: 'trace_operation_name' },
    { name: 'Timestamp', type: 'DateTime64(9)', hint: 'time' },
    { name: 'Duration', type: 'Int64', hint: 'trace_duration_time' },
  ],
  meta: { traceDurationUnit: TimeUnit.Milliseconds },
  limit: 1000,
  // The shape FilterEditor stores for a numeric filter on the Duration column.
  filters: [
    {
      filterType: 'custom',
      condition: 'AND',
      key: 'Duration',
      type: 'Int64',
      hint: 'trace_duration_time',
      operator: FilterOperator.GreaterThan,
      value: 0,
    },
  ],
  orderBy: [],
};

// The typed text and the value the SQL must carry for a column stored in milliseconds. 2.01s and
// 1.07s are the inputs whose nanosecond value divided by 1e6 is not an exact double.
const CASES = [
  { typed: '2.01s', stored: '2010', leaked: '2009.9999999999998' },
  { typed: '1.07s', stored: '1070', leaked: '1070.0000000000002' },
];

test.describe('Traces duration filter on a column stored in milliseconds', () => {
  test.beforeEach(() => {
    skipFixtureTestsOnCloud('trace_spans.sql');
  });

  test.describe.configure({ mode: 'serial' });

  for (const { typed, stored, leaked } of CASES) {
    test(`typing ${typed} generates ${stored}, not a floating-point value`, async ({ page }) => {
      await page.goto(
        exploreUrl({
          pluginVersion: BUILDER_PLUGIN_VERSION,
          from: FIXTURE_FROM_ISO,
          to: FIXTURE_TO_ISO,
          builderOptions: TRACE_BUILDER_OPTIONS,
        })
      );

      // The input commits its text when it loses focus, so fill and then blur with Tab.
      const input = page.getByTestId(DURATION_INPUT_TEST_ID);
      await input.fill(typed);
      await input.press('Tab');

      // The unit suffix confirms the filter uses the milliseconds conversion.
      await expect(page.getByTestId('query-builder-filters-duration-value-suffix')).toContainText('ms');

      const preview = builderFieldRow(page, 'SQL Preview');
      await expect(preview).toContainText(new RegExp(`Duration"? > ${stored}(?![\\d.])`));
      await expect(preview).not.toContainText(leaked);

      // Wait for the request with the generated SQL, because loading the page can run the query first.
      const responsePromise = page.waitForResponse(
        (r) => r.url().includes('/api/ds/query') && (r.request().postData() ?? '').includes(`> ${stored}`)
      );
      await runQuery(page);
      const response = await responsePromise;
      expect(response.ok()).toBe(true);
      expect(response.request().postData() ?? '').not.toContain(leaked);
    });
  }
});
