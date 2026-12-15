// SPDX-License-Identifier: Apache-2.0

import { test, expect } from '@grafana/plugin-e2e';

test('starts with the first drill-down level', async ({ gotoPanelEditPage, readProvisionedDashboard }) => {
  const dashboard = await readProvisionedDashboard({ fileName: 'dashboard.json' });
  const panelEditPage = await gotoPanelEditPage({ dashboard, id: '2' });
  const panel = panelEditPage.panel.locator;
  await expect(panel.getByTestId('call-graph-canvas').locator('canvas')).toBeVisible();
  await expect(panel.getByPlaceholder('Filter task_id…')).toBeVisible();
});

test('indexes one million calls in a Web Worker', async ({ gotoPanelEditPage, readProvisionedDashboard }) => {
  const dashboard = await readProvisionedDashboard({ fileName: 'dashboard.json' });
  const panelEditPage = await gotoPanelEditPage({ dashboard, id: '3' });
  const panel = panelEditPage.panel.locator;
  await expect(panel.getByText('1,000,000 calls', { exact: false })).toBeVisible({ timeout: 30000 });
  await expect(panel.getByText('worker', { exact: true })).toBeVisible();
});

test('search jumps to a function and shows its details', async ({ gotoPanelEditPage, readProvisionedDashboard }) => {
  const dashboard = await readProvisionedDashboard({ fileName: 'dashboard.json' });
  const panelEditPage = await gotoPanelEditPage({ dashboard, id: '3' });
  const panel = panelEditPage.panel.locator;
  await expect(panel.getByText('1,000,000 calls', { exact: false })).toBeVisible({ timeout: 30000 });
  const search = panel.getByLabel('Search functions');
  await search.fill('main');
  await search.press('Enter');
  const details = panel.getByTestId('call-graph-details');
  await expect(details).toContainText('main');
  await expect(details).toContainText('Calls');
});

test('reports a search without matches', async ({ gotoPanelEditPage, readProvisionedDashboard }) => {
  const dashboard = await readProvisionedDashboard({ fileName: 'dashboard.json' });
  const panelEditPage = await gotoPanelEditPage({ dashboard, id: '3' });
  const panel = panelEditPage.panel.locator;
  await expect(panel.getByText('1,000,000 calls', { exact: false })).toBeVisible({ timeout: 30000 });
  await panel.getByLabel('Search functions').fill('no_such_function_xyz');
  await expect(panel.getByText('No function matches', { exact: false })).toBeVisible();
});

test('lists the most-called functions and picks one by mouse', async ({
  gotoPanelEditPage,
  readProvisionedDashboard,
}) => {
  const dashboard = await readProvisionedDashboard({ fileName: 'dashboard.json' });
  const panelEditPage = await gotoPanelEditPage({ dashboard, id: '3' });
  const panel = panelEditPage.panel.locator;
  await expect(panel.getByText('1,000,000 calls', { exact: false })).toBeVisible({ timeout: 30000 });
  await panel.getByLabel('Search functions').click();
  await expect(panel.getByText('Most called functions')).toBeVisible();
  // A real click fails if anything (such as the toolbar) clips or covers the list.
  const first = panel.getByRole('option').first();
  const name = (await first.innerText()).split('\n')[0].trim();
  await first.click();
  await expect(panel.getByTestId('call-graph-details')).toContainText(name);
});
