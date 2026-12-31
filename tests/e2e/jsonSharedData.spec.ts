import { expect, test } from '@grafana/plugin-e2e';
import { FIXTURE_FROM_ISO, FIXTURE_TO_ISO, skipFixtureTestsOnCloud } from './helpers/env';
import { exploreUrl } from './helpers/explore';
import { frameValues } from './helpers/queryResponse';
import { runSqlAndGetBody } from './helpers/sqlEditor';

// ---------------------------------------------------------------------------
// JSON paths and Dynamic types that ClickHouse keeps in shared data
//
// ClickHouse keeps the paths of a JSON column beyond max_dynamic_paths, and the
// types of a Dynamic column beyond max_types, in shared data, which the driver
// cannot read. From ClickHouse 25.6 the plugin asks the server to send them as
// separate sub-columns. Unit tests in pkg/plugin/driver_test.go cover when it
// does, and an integration test covers both protocols. Only E2E confirms that a
// query in Grafana returns them.
//
// Fixture: e2e_test.json_shared_paths (tests/fixtures/json_shared_paths.sql),
// whose JSON column keeps `host` and `zone`, and whose Dynamic column keeps a
// String and a Float64, in shared data.
// ---------------------------------------------------------------------------

test.describe('JSON paths and Dynamic types in shared data', () => {
  test.beforeEach(() => {
    skipFixtureTestsOnCloud('json_shared_paths.sql');
  });

  test('a query returns every path and every value', async ({ page, explorePage }) => {
    await page.goto(exploreUrl({ from: FIXTURE_FROM_ISO, to: FIXTURE_TO_ISO }));

    const body = await runSqlAndGetBody(
      page,
      explorePage,
      'SELECT attributes, value FROM e2e_test.json_shared_paths ORDER BY timestamp'
    );

    const [attributes, value] = frameValues(body);
    expect(attributes).toEqual([{ region: 'eu' }, { host: 'web-1' }, { zone: 'b' }]);
    expect(value).toEqual([42, 'warm', 1.5]);
  });
});
