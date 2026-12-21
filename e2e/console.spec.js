import { test, expect } from '@playwright/test';
import { startHarness } from './support/harness.js';

let harness;

test.beforeAll(async () => {
  harness = await startHarness();
});

test.afterAll(async () => {
  await harness.stop();
});

function collectErrors(page) {
  const errors = [];
  page.on('console', (msg) => {
    if (msg.type() === 'error') errors.push(msg.text());
  });
  page.on('pageerror', (err) => errors.push(String(err)));
  return errors;
}

test('overview shows connection, figures, servers and events', async ({ page }) => {
  const errors = collectErrors(page);
  await page.goto(`${harness.base}/`);
  await expect(page.getByRole('heading', { name: 'Overview', level: 1 })).toBeVisible();
  await expect(page.locator('.inst__state')).toHaveText('connected');
  await expect(page.locator('.figures')).toContainText('MCP servers running');
  await expect(page.locator('.figures')).toContainText('Tools in catalogue');
  await expect(page.getByRole('link', { name: 'Files & tmp' })).toBeVisible();
  await expect(page.locator('.events')).toContainText('MCPServerUpdated');
  await expect(page.locator('.term')).toContainText('muster-aggregator v5.68.0-fake');
  expect(errors).toEqual([]);
});

test('creates a server, masks its secret header, edits metadata and deletes it', async ({ page }) => {
  const errors = collectErrors(page);
  await page.goto(`${harness.base}/#/servers`);
  await expect(page.getByRole('heading', { name: 'MCP servers', level: 1 })).toBeVisible();

  await page.getByRole('button', { name: 'New server' }).click();
  const dialog = page.getByRole('dialog', { name: 'New MCP server' });
  await expect(dialog).toBeVisible();
  await dialog.getByLabel(/^Name/).fill('e2e-remote');
  await dialog.getByRole('button', { name: 'streamable-http' }).click();
  await dialog.getByLabel(/^URL/).fill('https://mcp.internal/mcp');
  await dialog.getByLabel(/^Headers/).fill('Authorization: Bearer topsecret');
  await dialog.getByRole('button', { name: 'Create server' }).click();

  await expect(page.getByRole('heading', { name: 'e2e-remote', level: 1 })).toBeVisible();
  await expect(page.getByText('Authorization: ••••••••')).toBeVisible();
  await expect(page.getByText('Bearer topsecret')).toHaveCount(0);

  await page.getByRole('button', { name: 'Edit metadata' }).click();
  const metaDialog = page.getByRole('dialog', { name: 'Edit e2e-remote' });
  await metaDialog.getByLabel(/^Display name/).fill('E2E Remote');
  await metaDialog.getByRole('button', { name: 'Save metadata' }).click();
  await expect(page.getByRole('heading', { name: 'E2E Remote', level: 1 })).toBeVisible();

  await page.getByRole('link', { name: '← MCP servers' }).click();
  await page.getByRole('link', { name: 'E2E Remote' }).click();
  await page.getByRole('button', { name: 'Delete' }).click();
  const confirm = page.getByRole('dialog', { name: 'Delete e2e-remote?' });
  await confirm.getByRole('button', { name: 'Delete server' }).click();

  await expect(page.getByRole('heading', { name: 'MCP servers', level: 1 })).toBeVisible();
  await expect(page.getByRole('link', { name: 'E2E Remote' })).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('catalogue filters tools and shows a tool schema', async ({ page }) => {
  const errors = collectErrors(page);
  await page.goto(`${harness.base}/#/catalogue`);
  await expect(page.getByRole('heading', { name: 'Catalogue', level: 1 })).toBeVisible();
  await expect(page.locator('.result-meta')).toContainText('Showing 1 of 2 tools');

  await page.getByRole('searchbox', { name: 'Filter tools' }).fill('directory');
  await expect(page.locator('.result-meta')).toContainText('Showing 1 of 1 matching tools');
  await page.getByRole('link', { name: 'x_files_list_directory' }).click();

  await expect(page.getByRole('heading', { name: 'List Directory', level: 1 })).toBeVisible();
  await expect(page.getByRole('cell', { name: 'The directory to list.' })).toBeVisible();
  await expect(page.getByText('read only', { exact: false }).first()).toBeVisible();
  expect(errors).toEqual([]);
});

test('workflow definition, executions and execution steps render', async ({ page }) => {
  const errors = collectErrors(page);
  await page.goto(`${harness.base}/#/workflows`);
  await page.getByRole('link', { name: 'list-dir' }).click();

  await expect(page.getByRole('heading', { name: 'list-dir', level: 1 })).toBeVisible();
  await expect(page.locator('.steps')).toContainText('x_files_list_directory');
  await expect(page.locator('.code').filter({ hasText: 'name: list-dir' })).toBeVisible();

  await page.getByRole('link', { name: /^Executions/ }).click();
  await expect(page.getByRole('link', { name: /run-12345678/ })).toBeVisible();
  await page.getByRole('link', { name: /run-12345678/ }).click();

  await expect(page.getByRole('heading', { name: 'Execution', level: 1 })).toBeVisible();
  await expect(page.locator('table')).toContainText('listing');
  await page.getByRole('button', { name: 'details' }).click();
  await expect(page.locator('.code').filter({ hasText: '"content": "a"' })).toBeVisible();
  expect(errors).toEqual([]);
});

test('phone layout keeps navigation and does not overflow horizontally', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`${harness.base}/`);
  await expect(page.getByRole('heading', { name: 'Overview', level: 1 })).toBeVisible();
  await expect(page.getByRole('navigation', { name: 'Sections' })).toBeVisible();
  await expect(page.getByRole('navigation', { name: 'Sections' }).getByRole('link', { name: 'Events', exact: true })).toBeVisible();
  await expect(page.locator('.figures')).toBeVisible();

  const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
  expect(overflow).toBe(false);
});
