import { expect, test } from '@grafana/plugin-e2e';
import { QueryType } from '../../../src/types/queryBuilder';
import { FIXTURE_FROM_ISO, FIXTURE_TO_ISO, skipFixtureTestsOnCloud } from '../helpers/env';
import { exploreUrl } from '../helpers/explore';
import { frames } from '../helpers/queryResponse';
import { runSqlAndGetBody } from '../helpers/sqlEditor';

// ---------------------------------------------------------------------------
// Integers of a JSON attribute column in the log labels
//
// The backend flattens a JSON attribute column into the `labels` field of a
// logs frame, and Grafana reads label values as JavaScript values, whose
// numbers hold every integer exactly only up to 2^53. An integer beyond that
// reaches the labels as a string of its digits, and an array as its JSON text.
// Unit tests in pkg/plugin/driver_test.go cover the flattening. Only E2E
// confirms what a query of a real ClickHouse JSON column returns.
//
// Fixture: e2e_test.json_label_integers (tests/fixtures/json_label_integers.sql),
// whose row has the order_id 9007199254740993, the count 42 and the ids
// [9007199254740993, 1].
// ---------------------------------------------------------------------------

test.describe('Integers of a JSON attribute column in the log labels', () => {
  test.beforeEach(() => {
    skipFixtureTestsOnCloud('json_label_integers.sql');
  });

  test('keep their digits beyond 2^53, alone or in an array, and smaller integers stay numbers', async ({
    page,
    explorePage,
  }) => {
    await page.goto(exploreUrl({ queryType: QueryType.Logs, from: FIXTURE_FROM_ISO, to: FIXTURE_TO_ISO }));
    await page.getByRole('radio', { name: 'Logs', exact: true }).click();

    // The backend flattens a column named like an OTel attribute column without any setting.
    const body = await runSqlAndGetBody(
      page,
      explorePage,
      'SELECT timestamp, message, attributes AS LogAttributes FROM e2e_test.json_label_integers'
    );

    const frame = frames(body)[0];
    const labelsIndex = frame?.schema?.fields?.findIndex((field) => field.name === 'labels') ?? -1;
    const raw = frame?.data?.values?.[labelsIndex]?.[0];
    const labels = typeof raw === 'string' ? JSON.parse(raw) : raw;
    expect(labels).toMatchObject({
      'LogAttributes.order_id': '9007199254740993',
      'LogAttributes.count': 42,
      'LogAttributes.ids': '[9007199254740993,1]',
    });
  });
});
