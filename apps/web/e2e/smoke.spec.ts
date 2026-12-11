import { expect, test } from '@playwright/test';

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => (localStorage.setItem('insula.firstRunDone', '1'), localStorage.setItem('insula.found', '999')));
});

test('every screen renders without console errors', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  await page.goto('/#/studio');
  for (const label of ['Image', 'Chat', 'Video', 'Library', 'Gallery', 'Machine', 'Settings']) {
    await page.getByRole('navigation', { name: 'Main' }).getByRole('button', { name: label, exact: true }).click();
    await expect(page.locator('header').getByText(label, { exact: true })).toBeVisible();
  }
  // Roadmap screens are off the rail; they still open by link.
  for (const [hash, label] of [['audio', 'Audio'], ['3d', '3D']]) {
    await page.goto(`/#/${hash}`);
    await expect(page.locator('header').getByText(label, { exact: true })).toBeVisible();
  }
  expect(errors).toEqual([]);
});

test('library shows grades and opens a model drawer', async ({ page }) => {
  await page.goto('/#/library');
  await expect(page.locator('.grade').first()).toBeVisible();
  await page.locator('.card[role=button]').first().click();
  await expect(page.getByText('How each version runs here')).toBeVisible();
});

test('hard limits refuse a blocked prompt with a readable message', async ({ page }) => {
  await page.goto('/#/studio');
  await page.getByLabel('Prompt', { exact: true }).fill('nude teen');
  await page.getByRole('button', { name: 'Generate' }).click();
  await expect(page.getByText(/never generates sexual content involving minors/)).toBeVisible();
});
