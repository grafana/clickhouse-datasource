// E2E coverage for Monaco autocomplete registration in the SQL editor. Unit
// tests cover the suggestion providers in isolation; E2E confirms that a
// SqlEditor remounted in the same document (toggling the editor type) still
// offers the plugin macros, each once. It does not catch a missing dispose:
// each provider answers only for its own editor's model, and a disposed
// editor's getModel() is null, so a leaked provider returns nothing. Unit tests
// in src/components/SqlEditor.test.tsx and src/components/sqlProvider.test.ts
// check the dispose instead.

import { expect, test } from '@grafana/plugin-e2e';
import type { Page } from '@playwright/test';
import { DATASOURCE_UID, PLUGIN_TYPE, skipFixtureTestsOnCloud } from '../helpers/env';
import { exploreUrl } from '../helpers/explore';

/**
 * Type SQL and leave the Monaco suggest widget open. The shared enterSql
 * helper ends with an Escape press to dismiss the autocomplete popup, but
 * this spec asserts on that popup's contents, so it needs a local variant
 * without the dismissal.
 */
async function typeSqlLeavingSuggestionsOpen(page: Page, text: string) {
  const editor = page.getByRole('code');
  await editor.click();
  await page.keyboard.press('ControlOrMeta+a');
  await page.keyboard.type(text);
}

// Plugin macros are static (defined in src/ch-parser/pluginMacros.ts) so they're
// a deterministic target across local fixture and Cloud cron runs.
async function captureMacroLabels(page: Page): Promise<string[]> {
  const widget = page.locator('.monaco-editor .suggest-widget.visible');
  // Assert rather than `waitFor`: web-first assertions read `expect.timeout` from
  // playwright.config.ts, which is already raised for Cloud runs. `waitFor` reads
  // `actionTimeout` instead, so it would need its own constant kept in sync.
  await expect(widget).toBeVisible();
  const labels = await page.locator('.monaco-editor .suggest-widget .monaco-list-row .label-name').allTextContents();
  return labels.map((l) => l.trim()).filter((l) => l.startsWith('$__'));
}

function findDuplicates(labels: string[]): string[] {
  const seen = new Set<string>();
  const dupes = new Set<string>();
  labels.forEach((l) => (seen.has(l) ? dupes.add(l) : seen.add(l)));
  return [...dupes];
}

/** An Explore URL with queries A and B open in the SQL editor, so two SqlEditors are mounted. */
function exploreUrlWithTwoSqlQueries(): string {
  const datasource = { type: PLUGIN_TYPE, uid: DATASOURCE_UID };
  const queries = ['A', 'B'].map((refId) => ({ refId, datasource, editorType: 'sql', pluginVersion: '', rawSql: '' }));
  const panes = JSON.stringify({
    explore: { datasource: DATASOURCE_UID, queries, range: { from: 'now-1h', to: 'now' } },
  });
  return `/explore?orgId=1&schemaVersion=1&panes=${encodeURIComponent(panes)}`;
}

/**
 * Remount SqlEditor inside the same document by toggling the editor type. The test then checks
 * that the remounted editor still offers the same macros, each once. It cannot catch a missing
 * dispose: a leaked provider stays registered for the global 'sql' language, but it answers only
 * for its own editor's model, and a disposed editor's getModel() is null, so it returns nothing.
 * Unit tests check the dispose: 'disposes Monaco language providers when the editor unmounts' in
 * SqlEditor.test.tsx and 'disposes the completion and formatting providers when dispose() is
 * called' in sqlProvider.test.ts.
 */
async function remountSqlEditor(page: Page) {
  // Close the open suggest widget so the next capture cannot read the previous one.
  await page.keyboard.press('Escape');

  await page.getByRole('radio', { name: 'Query Builder' }).click();
  // Grafana asks for confirmation when the SQL does not convert to builder options.
  const continueButton = page.getByRole('button', { name: 'Continue' });
  const needsConfirm = await continueButton
    .waitFor({ state: 'visible', timeout: 3000 })
    .then(() => true)
    .catch(() => false);
  if (needsConfirm) {
    await continueButton.click();
  }
  await expect(page.getByRole('radio', { name: 'Query Builder' })).toBeChecked();

  await page.getByRole('radio', { name: 'SQL Editor' }).click();
  await expect(page.getByRole('radio', { name: 'SQL Editor' })).toBeChecked();
}

const VARIABLE_DASHBOARD_UID = 'e2e-sql-autocomplete-variable';

// Explore has no dashboard variables, so this suite edits the panel of a dashboard that has one.
test.describe('SQL editor autocomplete in a dashboard', () => {
  test.beforeEach(async ({ request }) => {
    skipFixtureTestsOnCloud('seed.sql');
    const datasource = { type: PLUGIN_TYPE, uid: DATASOURCE_UID };
    const dashboard = {
      uid: VARIABLE_DASHBOARD_UID,
      title: 'E2E SQL autocomplete variable',
      schemaVersion: 39,
      templating: { list: [{ type: 'custom', name: 'service', query: 'api,worker' }] },
      panels: [
        {
          id: 1,
          type: 'table',
          title: 'events',
          gridPos: { x: 0, y: 0, w: 24, h: 8 },
          datasource,
          targets: [{ refId: 'A', datasource, editorType: 'sql', format: 1, queryType: 'table', rawSql: '' }],
        },
      ],
    };
    const created = await request.post('/api/dashboards/db', { data: { dashboard, overwrite: true } });
    expect(created.ok()).toBe(true);
  });

  test.afterEach(async ({ request }) => {
    await request.delete(`/api/dashboards/uid/${VARIABLE_DASHBOARD_UID}`);
  });

  test('inserts a variable picked after `$` without repeating the `$`', async ({ page, gotoPanelEditPage }) => {
    const panelEditPage = await gotoPanelEditPage({ dashboard: { uid: VARIABLE_DASHBOARD_UID }, id: '1' });
    await typeSqlLeavingSuggestionsOpen(page, 'SELECT * FROM e2e_test.events WHERE service = $');
    await page
      .locator('.monaco-editor .suggest-widget.visible .monaco-list-row')
      .filter({ hasText: '${service}' })
      .click();

    // Monaco keeps the typed `$` in place, since it is a word separator, so the suggestion has to
    // insert only `{service}` after it. Read the text from Monaco's accessibility textarea rather
    // than its `.view-line` elements: a narrow editor (Grafana 13.4) word-wraps the query onto
    // several view lines.
    await expect(panelEditPage.getQueryEditorRow('A').getByRole('code').getByRole('textbox')).toHaveValue(
      'SELECT * FROM e2e_test.events WHERE service = ${service}'
    );
  });
});

test.describe('SQL editor autocomplete', () => {
  test('starts a new line on Enter after a space instead of inserting a suggestion', async ({ page }) => {
    await page.goto(exploreUrl());
    const editor = page.getByRole('code');
    await editor.click();
    await page.keyboard.press('ControlOrMeta+a');
    await page.keyboard.type('SELECT * FROM e2e_test.events ');
    await page.keyboard.press('Enter');
    await page.keyboard.type('WHERE ');
    await page.keyboard.press('Enter');

    // Monaco renders spaces in its view lines as non-breaking spaces.
    const lines = (await page.locator('.monaco-editor .view-line').allTextContents()).map((l) =>
      l.replace(/\u00a0/g, ' ').trimEnd()
    );
    expect(lines.slice(0, 3)).toEqual(['SELECT * FROM e2e_test.events', 'WHERE', '']);
  });

  test('does not duplicate suggestions after editor remount', async ({ page }) => {
    await page.goto(exploreUrl());
    // `$` is a registered trigger character; `$__` narrows the popup to plugin macros.
    await typeSqlLeavingSuggestionsOpen(page, 'SELECT * FROM t WHERE $__');

    const firstMountLabels = await captureMacroLabels(page);
    expect(firstMountLabels.length, 'first mount surfaces plugin macros').toBeGreaterThan(0);
    expect(findDuplicates(firstMountLabels), 'first mount has no duplicate macros').toEqual([]);

    await remountSqlEditor(page);
    await typeSqlLeavingSuggestionsOpen(page, 'SELECT * FROM t WHERE $__');

    const secondMountLabels = await captureMacroLabels(page);
    expect(findDuplicates(secondMountLabels), 'second mount has no duplicate macros').toEqual([]);
    expect(new Set(secondMountLabels)).toEqual(new Set(firstMountLabels));
  });

  test('lists each table once with two SQL queries open', async ({ page, explorePage }) => {
    skipFixtureTestsOnCloud('seed.sql');
    await page.goto(exploreUrlWithTwoSqlQueries());

    // Each SqlEditor registers a completion provider for the shared sql language and Monaco asks
    // all of them, so an editor that answered for the other editor's model listed every table twice.
    await explorePage.getQueryEditorRow('B').getByRole('code').click();
    await page.keyboard.type('SELECT * FROM e2e_test.');

    const labels = page.locator('.monaco-editor .suggest-widget.visible .monaco-list-row .label-name');
    await expect(labels.filter({ hasText: /^events$/ })).toHaveCount(1);
    const tables = (await labels.allTextContents()).map((l) => l.trim());
    expect(findDuplicates(tables), 'no table is listed twice').toEqual([]);
  });
});

test.describe('SQL editor autocomplete over a CTE', () => {
  test('suggests the columns of the CTE that FROM names', async ({ page }) => {
    await page.goto(exploreUrl());
    // Every ClickHouse server has system.databases, so the test needs no fixture data. The CTE
    // passes the columns through `*`, so they are not words of the query that Monaco could offer.
    await typeSqlLeavingSuggestionsOpen(page, 'WITH dbs AS (SELECT * FROM system.databases) SELECT * FROM dbs WHERE ');
    await page.keyboard.press('Control+Space');

    const labels = page.locator('.monaco-editor .suggest-widget.visible .monaco-list-row .label-name');
    await expect
      .poll(async () => (await labels.allTextContents()).map((l) => l.trim()))
      .toEqual(expect.arrayContaining(['engine', 'name']));
  });

  test('suggests a CTE alias that is a keyword', async ({ page }) => {
    await page.goto(exploreUrl());
    await typeSqlLeavingSuggestionsOpen(
      page,
      'WITH dbs AS (SELECT name AS first FROM system.databases) SELECT * FROM dbs WHERE fi'
    );
    await page.keyboard.press('Control+Space');

    // Monaco can offer `first` as a word of the query too, with the text icon. The CTE column comes
    // from the plugin as a field.
    const first = page
      .locator('.monaco-editor .suggest-widget.visible .monaco-list-row')
      .filter({ has: page.locator('.label-name', { hasText: /^first$/ }) });
    await expect(first.locator('.codicon-symbol-field')).toBeVisible();
  });
});

test.describe('SQL editor function documentation', () => {
  test('shows the documentation of a function as Markdown in the suggestion details', async ({ page }) => {
    await page.goto(exploreUrl());
    await typeSqlLeavingSuggestionsOpen(page, 'SELECT toStartOfInterval');

    // Control+Space opens the suggestions, and with them open it shows or hides the details of the
    // focused one, so press it until the details of toStartOfInterval are on screen.
    const widget = page.locator('.monaco-editor .suggest-widget.visible');
    const focused = widget.locator('.monaco-list-row.focused .label-name');
    const details = page.locator('.monaco-editor .suggest-details');
    await expect(async () => {
      if (!(await widget.isVisible()) || !(await details.isVisible())) {
        await page.keyboard.press('Control+Space');
      }
      await expect(focused).toHaveText('toStartOfInterval', { timeout: 1000 });
      await expect(details).toBeVisible({ timeout: 1000 });
    }).toPass();

    // ClickHouse's own Markdown, rendered: the sections as headings, with none of the metadata lines
    // the plain text started with. Monaco renders the syntax block as highlighted text, not as <code>.
    await expect(details).toContainText('toStartOfInterval(value, INTERVAL x unit');
    await expect(details.locator('strong', { hasText: 'Arguments' })).toBeVisible();
    await expect(details).not.toContainText('Case insensitive:');
  });
});

test.describe('SQL editor autocomplete over a JOIN', () => {
  test('suggests the columns of the table an alias names', async ({ page }) => {
    skipFixtureTestsOnCloud('map_events.sql');
    await page.goto(exploreUrl());
    // `labels` is a column of map_events only, and `level` one of events only.
    await typeSqlLeavingSuggestionsOpen(
      page,
      'SELECT * FROM e2e_test.events AS e JOIN e2e_test.map_events AS m ON e.service = m.service WHERE m.'
    );

    const labels = page.locator('.monaco-editor .suggest-widget.visible .monaco-list-row .label-name');
    await expect
      .poll(async () => (await labels.allTextContents()).map((l) => l.trim()))
      .toEqual(expect.arrayContaining(['labels', 'timestamp']));
    expect((await labels.allTextContents()).map((l) => l.trim())).not.toContain('level');
  });
});

test.describe('SQL editor autocomplete with SELECT aliases', () => {
  test('suggests a SELECT alias in ORDER BY', async ({ page }) => {
    skipFixtureTestsOnCloud('seed.sql');
    await page.goto(exploreUrl());
    await typeSqlLeavingSuggestionsOpen(
      page,
      'SELECT level, count() AS total FROM e2e_test.events GROUP BY level ORDER BY to'
    );
    // Typed this fast, the list Monaco opened partway through can stay open with only its own word
    // suggestions, so ask for suggestions at the cursor.
    await page.keyboard.press('Control+Space');

    // Monaco can offer `total` as a word of the query too, with the text icon. The alias comes from
    // the plugin as a column suggestion.
    const total = page
      .locator('.monaco-editor .suggest-widget.visible .monaco-list-row')
      .filter({ has: page.locator('.label-name', { hasText: /^total$/ }) });
    await expect(total.locator('.codicon-symbol-field')).toBeVisible();
  });
});
