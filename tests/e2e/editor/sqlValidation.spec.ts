// E2E coverage for SQL editor validation markers. Two checks run while the user types: the lexer
// check on each keystroke, and, once typing pauses, a check that asks ClickHouse to explain the
// query. Unit tests cover each verdict, but only E2E confirms the full wiring: keystrokes reach
// the handlers, the query check goes to the server and back, setModelMarkers() is called, and
// Monaco renders (or does not render) the red squiggles the user actually sees.

import { expect, test } from '@grafana/plugin-e2e';
import type { Page } from '@playwright/test';
import { isCloudRun, skipFixtureTestsOnCloud } from '../helpers/env';
import { exploreUrl } from '../helpers/explore';
import { enterSql, runQuery } from '../helpers/sqlEditor';

/**
 * Monaco renders validation errors by adding the `squiggly-error` CSS class
 * to inline decoration spans under the offending tokens. Counting instances
 * of that class gives a DOM-level read of what the user sees.
 *
 * The typed SQL is committed synchronously but Monaco schedules decoration
 * rendering on the next animation frame, so we give it a brief moment before
 * asserting.
 */
async function expectNoErrorMarkers(page: Page) {
  await expect(async () => {
    await expect(page.locator('.squiggly-error')).toHaveCount(0);
  }).toPass({ timeout: 2000 });
}

async function expectHasErrorMarker(page: Page) {
  await expect(page.locator('.squiggly-error').first()).toBeVisible({ timeout: 2000 });
}

/** Resolves when the server has answered the query check for the text just typed. */
function queryCheckAnswered(page: Page) {
  return page.waitForResponse(
    (r) => r.url().includes('/api/ds/query') && (r.request().postData() ?? '').includes("grafana_check='true'")
  );
}

/** Types `sql` and waits for the server's verdict, so a marker it would cause has had its chance. */
async function enterSqlAndWaitForCheck(page: Page, sql: string) {
  const answered = queryCheckAnswered(page);
  await enterSql(page, sql);
  await answered;
  // The editor sets the markers right after the answer, and Monaco draws them on the next frame.
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
}

/**
 * Regression guard for the js-sql-parser false-positive bug: that parser flagged
 * valid ClickHouse-specific syntax (FINAL, PREWHERE, ARRAY JOIN, SETTINGS,
 * ASOF JOIN, :: cast, etc.) as errors, producing red squiggles in the SQL editor
 * whenever `validateSql` was enabled. This suite exercises the full wiring —
 * user types SQL → onKeyUp → validate() → setModelMarkers() → Monaco renders — so
 * if anyone re-introduces a parser that misidentifies these constructs, the
 * regression shows up as a failing test here rather than as a user complaint.
 */
test.describe('SQL editor validation', () => {
  // The queries read the e2e_test tables, which the managed Cloud datasource doesn't have, so the
  // query check would mark every table there as unknown. Covered by local/PR CI.
  test.beforeEach(() => {
    test.skip(isCloudRun, 'The managed Cloud datasource has no e2e_test tables; covered by local/PR CI.');
  });

  // Real tables and columns, so the query check has nothing to mark either. FINAL on a plain
  // MergeTree table fails when it runs, but that error has no place in the text, so it is left to Run.
  // In Explore the ${service} variable is undefined, which the check skips rather than marks.
  const validClickhouseQueries: Array<{ name: string; sql: string }> = [
    { name: 'FINAL keyword', sql: 'SELECT * FROM e2e_test.events FINAL' },
    { name: 'PREWHERE clause', sql: "SELECT * FROM e2e_test.events PREWHERE value > 1 WHERE level = 'error'" },
    { name: 'ARRAY JOIN', sql: 'SELECT service, x FROM e2e_test.events ARRAY JOIN [1, 2] AS x' },
    { name: 'SETTINGS', sql: 'SELECT * FROM e2e_test.events SETTINGS max_rows_to_read = 1000' },
    {
      name: 'GLOBAL IN',
      sql: 'SELECT * FROM e2e_test.events WHERE service GLOBAL IN (SELECT service FROM e2e_test.events)',
    },
    {
      name: 'ASOF JOIN',
      sql: 'SELECT a.service FROM e2e_test.events AS a ASOF JOIN e2e_test.events AS b ON a.service = b.service AND a.timestamp >= b.timestamp',
    },
    { name: ':: cast operator', sql: "SELECT '2024-01-01'::DateTime FROM e2e_test.events" },
    { name: 'Grafana $__timeFilter macro', sql: 'SELECT * FROM e2e_test.events WHERE $__timeFilter(timestamp)' },
    { name: 'Grafana ${variable} template', sql: 'SELECT * FROM e2e_test.events WHERE service = ${service}' },
  ];

  for (const { name, sql } of validClickhouseQueries) {
    test(`does not flag ${name} as invalid`, async ({ page }) => {
      await page.goto(exploreUrl());
      await enterSqlAndWaitForCheck(page, sql);
      await expectNoErrorMarkers(page);
    });
  }

  test('marks a missing comma before the query runs', async ({ page }) => {
    await page.goto(exploreUrl());
    await enterSqlAndWaitForCheck(page, 'SELECT service count() AS n FROM e2e_test.events GROUP BY service');
    await expectHasErrorMarker(page);
  });

  test('marks an unknown column before the query runs', async ({ page }) => {
    await page.goto(exploreUrl());
    await enterSqlAndWaitForCheck(page, 'SELECT services FROM e2e_test.events');
    await expectHasErrorMarker(page);
  });

  // The plugin rejects the call before ClickHouse sees it; the marker carries the plugin's usage text.
  test('marks a macro call the plugin cannot expand before the query runs', async ({ page }) => {
    const sql = 'SELECT count() FROM e2e_test.events WHERE $__timeFilter()';
    await page.goto(exploreUrl());
    await enterSqlAndWaitForCheck(page, sql);

    const start = sql.indexOf('$__timeFilter') + 1;
    await expect
      .poll(() =>
        page.evaluate(() =>
          Reflect.get(window, 'monaco')
            .editor.getModelMarkers({ owner: 'clickhouse-query-check' })
            .map(({ startColumn, message }: { startColumn: number; message: string }) => ({ startColumn, message }))
        )
      )
      .toEqual([{ startColumn: start, message: expect.stringContaining('$__timeFilter expected 1 argument(s)') }]);
  });

  // Control test: without this, all the positive assertions above would still
  // pass if validation were silently disabled (no validator → no markers). This
  // confirms the editor → validator → Monaco marker pipeline is actually wired.
  //
  // We use an unclosed `/*` block comment rather than an unclosed string, because
  // Monaco's auto-close-bracket feature inserts a matching `'` as you type, which
  // defeats the unclosed-string case.
  test('flags a genuine error (unclosed block comment)', async ({ page }) => {
    await page.goto(exploreUrl());
    await enterSql(page, 'SELECT * FROM t /* unclosed comment');
    await expectHasErrorMarker(page);
  });
});

interface QueryErrorMarker {
  startColumn: number;
  endColumn: number;
  message: string;
}

/**
 * The markers the SQL editor sets for the last failed run, read from Monaco, which Grafana exposes as a
 * global. They have their own owner, so the as-you-type validation above cannot set or clear them.
 */
async function queryErrorMarkers(page: Page): Promise<QueryErrorMarker[]> {
  return page.evaluate(() => {
    const monaco = Reflect.get(window, 'monaco');
    return monaco.editor
      .getModelMarkers({ owner: 'clickhouse-query-error' })
      .map(({ startColumn, endColumn, message }: QueryErrorMarker) => ({ startColumn, endColumn, message }));
  });
}

test.describe('SQL editor markers for a query ClickHouse rejected', () => {
  test.beforeEach(() => {
    skipFixtureTestsOnCloud('seed.sql');
  });

  // Both queries are valid to the as-you-type check, so only the failed run can mark them.
  test('marks where ClickHouse rejected the query, until the query is edited', async ({ page }) => {
    const sql = "SELECT count() FROM e2e_test.events WHERE level = = 'error'";
    await page.goto(exploreUrl());
    await enterSql(page, sql);
    await runQuery(page);

    // ClickHouse reports the second `=` as the position where the parser failed.
    const column = sql.lastIndexOf('=') + 1;
    await expect
      .poll(() => queryErrorMarkers(page))
      .toEqual([expect.objectContaining({ startColumn: column, message: expect.stringContaining('Syntax error') })]);
    // The query check can mark the same spot once typing pauses, so there may be a second squiggle.
    await expect(page.locator('.squiggly-error').first()).toBeVisible();

    await page.getByRole('code').click();
    await page.keyboard.press('End');
    await page.keyboard.type(' ');
    await expect.poll(() => queryErrorMarkers(page)).toEqual([]);
  });

  // cspell:ignore levl
  test('marks an unknown column named by the failed run', async ({ page }) => {
    const sql = 'SELECT levl FROM e2e_test.events';
    await page.goto(exploreUrl());
    await enterSql(page, sql);
    await runQuery(page);

    const start = sql.indexOf('levl') + 1;
    await expect
      .poll(() => queryErrorMarkers(page))
      .toEqual([expect.objectContaining({ startColumn: start, endColumn: start + 'levl'.length })]);
  });
});
