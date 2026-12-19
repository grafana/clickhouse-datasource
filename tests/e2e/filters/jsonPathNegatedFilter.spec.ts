import { expect, test } from '@grafana/plugin-e2e';
import { Filter, FilterOperator, QueryType } from '../../../src/types/queryBuilder';
import { pluginVersion } from '../../../src/utils/version';
import { FIXTURE_FROM_ISO, FIXTURE_TO_ISO, skipFixtureTestsOnCloud } from '../helpers/env';
import { exploreUrl } from '../helpers/explore';
import { frames, frameValues, waitForQueryDataResponseWithBody } from '../helpers/queryResponse';
import { runQuery } from '../helpers/sqlEditor';

// ---------------------------------------------------------------------------
// Negated builder filters on a path of a JSON column
//
// A row without the path reads NULL there, which no comparison matches. A
// negated comparison such as `!=` reads it as an empty value instead, as a Map
// key or a typed path does, so filtering out a value keeps the rows without
// the path, and filtering out the empty value drops them. Unit tests in
// sqlGenerator.test.ts cover the generated SQL. Only E2E confirms the rows
// ClickHouse returns for a logs query.
//
// Fixture: e2e_test.json_missing_paths (tests/fixtures/json_missing_paths.sql),
// whose rows have the level error, the level info, an empty level and no level.
// ---------------------------------------------------------------------------

const levelFilter = (operator: FilterOperator, value: string | string[]) =>
  ({
    filterType: 'custom',
    key: 'attributes',
    type: 'JSON',
    mapKey: 'level',
    operator,
    condition: 'AND',
    value,
  }) as Filter;

const cases: Array<[string, Filter, string[]]> = [
  [
    "!= 'error' keeps the rows without the path",
    levelFilter(FilterOperator.NotEquals, 'error'),
    ['blank level', 'health check', 'page view'],
  ],
  [
    "NOT LIKE '%err%' keeps the rows without the path",
    levelFilter(FilterOperator.NotLike, 'err'),
    ['blank level', 'health check', 'page view'],
  ],
  [
    "NOT IN ('error') keeps the rows without the path",
    levelFilter(FilterOperator.NotIn, ['error']),
    ['blank level', 'health check', 'page view'],
  ],
  ["!= '' drops the rows without the path", levelFilter(FilterOperator.NotEquals, ''), ['page view', 'payment failed']],
];

test.describe('Negated builder filters on a path of a JSON column', () => {
  test.beforeEach(() => {
    skipFixtureTestsOnCloud('json_missing_paths.sql');
  });

  for (const [title, filter, messages] of cases) {
    test(title, async ({ page, explorePage }) => {
      await page.goto(
        exploreUrl({
          from: FIXTURE_FROM_ISO,
          to: FIXTURE_TO_ISO,
          pluginVersion,
          builderOptions: {
            database: 'e2e_test',
            table: 'json_missing_paths',
            queryType: QueryType.Logs,
            columns: [
              { name: 'timestamp', hint: 'time' },
              { name: 'message', hint: 'log_message' },
            ],
            filters: [filter],
            orderBy: [],
            limit: 100,
          },
        })
      );
      await expect(page.getByRole('radio', { name: 'Query Builder' })).toBeChecked();

      const { responsePromise, getBody } = await waitForQueryDataResponseWithBody(explorePage);
      await runQuery(page);
      await responsePromise;

      const body = getBody();
      const bodyIndex = frames(body)[0]?.schema?.fields?.findIndex((field) => field.name === 'body') ?? -1;
      expect([...(frameValues(body)[bodyIndex] ?? [])].sort()).toEqual(messages);
    });
  }
});
