import { expect } from '@grafana/plugin-e2e';
import type { Locator, Page } from '@playwright/test';

// Helpers for the expanded log row in Explore's Logs panel, version-agnostic across the CI Grafana
// matrix. Two structurally different DOMs:
//   * Legacy panel (Grafana ≤12.2 with newLogsPanel off): each row is a <tr>
//     containing a button with aria-label "See log details" that toggles the
//     row's details inline.
//   * New panel (Grafana ≥12.4, newLogsPanel GA + default true): each row is
//     a <div> with no implicit role; details are opened from a per-row kebab
//     IconButton with aria-label "Log menu" whose dropdown contains a
//     "Show log details" / "Hide log details" menu item.

export const LOGS_PANEL_LOCATORS = {
  // Legacy <tr> row in LogRows: aria-label begins "See log details".
  legacyRowAriaLabel: /^See log details/i,
  // New panel per-row kebab IconButton (LogLineMenu.tsx): aria-label "Log menu".
  newPanelMenuLabel: /^Log menu$/i,
  // New panel dropdown item label (LogLineMenu.tsx); the fallback string in
  // the i18n call is "Show log details" when details are hidden.
  newPanelShowDetailsLabel: /^Show log details$/i,
  // Aria-labels of the + "Filter for value" and - "Filter out value" IconButtons in
  // the expanded details. Grafana scopes them by refId ("in query A") so we
  // match by substring. Same text in both panels.
  filterForLabel: /Filter for value/i,
  filterOutLabel: /Filter out value/i,
};

/**
 * Open the first rendered log row's details so the +/- "Filter for/out value"
 * buttons appear. Works on both panels: probes the legacy <tr> first (cheap
 * if present), falls back to the new panel/LogList flow (kebab → menu item).
 */
export async function openFirstLogRowDetails(page: Page) {
  await page.waitForLoadState('networkidle').catch(() => {});

  const legacyRow = page.getByRole('row', { name: LOGS_PANEL_LOCATORS.legacyRowAriaLabel }).first();

  if (await legacyRow.isVisible({ timeout: 2000 }).catch(() => false)) {
    const detailsButton = legacyRow.getByRole('button', { name: 'See log details' });
    await expect(detailsButton).toBeVisible();
    const expanded = (await detailsButton.getAttribute('aria-expanded')) === 'true';
    if (!expanded) {
      await detailsButton.click();
    }
    return;
  }

  // New panel/LogList (Grafana ≥12.4, newLogsPanel GA + default on).
  const firstLogMenu = page.getByRole('button', { name: LOGS_PANEL_LOCATORS.newPanelMenuLabel }).first();
  await expect(firstLogMenu).toBeVisible();
  await firstLogMenu.click();
  const showDetails = page.getByRole('menuitem', { name: LOGS_PANEL_LOCATORS.newPanelShowDetailsLabel });
  await expect(showDetails).toBeVisible();
  await showDetails.click();
}

/**
 * The + "Filter for value" or - "Filter out value" button on the expanded-row
 * line of a specific detail field. The expanded row has one such pair per
 * filterable field; scope to the closest ancestor of the field name that also
 * contains the button so we click that field's line, not another's.
 * Element-agnostic (works for both the <tr> and <div> panel DOMs).
 */
export function filterButtonForField(page: Page, fieldName: string, action: 'for' | 'out'): Locator {
  const label = action === 'for' ? 'Filter for value' : 'Filter out value';
  return page
    .getByText(fieldName, { exact: true })
    .locator(`xpath=ancestor-or-self::*[.//button[contains(@aria-label, "${label}")]][1]`)
    .getByRole('button', {
      name: action === 'for' ? LOGS_PANEL_LOCATORS.filterForLabel : LOGS_PANEL_LOCATORS.filterOutLabel,
    })
    .first();
}

// Minimal typed view of the /api/ds/query request body the tests drill into.
// Filters are kept as loose records because the plugin emits several filter
// shapes (key/operator/value plus optional hint) and the tests probe them
// field by field.
export interface QueryRequestQuery {
  editorType?: string;
  rawSql?: string;
  builderOptions?: {
    filters?: Array<Record<string, unknown>>;
  };
}

export interface QueryRequestBody {
  queries?: QueryRequestQuery[];
}

/**
 * Wait for the next /api/ds/query POST request AND its response, returning
 * the parsed request body.
 *
 * The request body directly verifies the plugin's filter output (filters[]
 * mutation + rawSql regeneration). Awaiting the response too ensures the panel
 * has had a chance to start re-rendering before subsequent interactions try to
 * read the new state.
 */
export async function waitForNextQueryRequestBody(page: Page): Promise<QueryRequestBody> {
  const requestPromise = page.waitForRequest((r) => r.url().includes('/api/ds/query') && r.method() === 'POST');
  const responsePromise = page.waitForResponse(
    (r) => r.url().includes('/api/ds/query') && r.request().method() === 'POST' && r.ok()
  );
  const [req] = await Promise.all([requestPromise, responsePromise]);
  return JSON.parse(req.postData() || '{}') as QueryRequestBody;
}

export function firstQueryFromBody(body: QueryRequestBody): QueryRequestQuery | undefined {
  const queries = body?.queries;
  return Array.isArray(queries) ? queries[0] : undefined;
}
