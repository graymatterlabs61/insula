import { expect, test } from '@playwright/test';
import { join } from 'node:path';

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => (localStorage.setItem('insula.firstRunDone', '1'), localStorage.setItem('insula.found', '999')));
});

test('chat panel saves a bot and opens it', async ({ page }) => {
  await page.goto('/#/chat');
  await page.getByRole('button', { name: 'New bot' }).click();
  await page.getByPlaceholder('Translator').fill('Editor');
  await page.getByPlaceholder(/Translate everything/).fill('Rewrite what I send in plain words.');
  await page.getByRole('button', { name: 'Save bot' }).click();
  await page.getByRole('region', { name: 'Bots' }).getByRole('button', { name: 'Editor', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Editor' })).toBeVisible();
});

test('bell opens with a downloads tab', async ({ page }) => {
  await page.goto('/#/studio');
  await page.getByRole('button', { name: /^Notifications/ }).click();
  await page.getByRole('tab', { name: 'Downloads' }).click();
  await expect(page.getByText(/No downloads/)).toBeVisible();
});

test('model picker lists every image model and explains disabled ones', async ({ page }) => {
  await page.goto('/#/studio');
  await page.getByRole('tab', { name: 'Edit' }).click();
  await page.getByRole('button', { name: 'Model', exact: true }).click();
  await expect(page.getByRole('button', { name: /^Z-Image Turbo, Not an edit model/ })).toBeDisabled();
  await expect(page.getByRole('button', { name: /^FLUX\.1 Kontext dev$/ })).toBeEnabled();
  await expect(page.getByRole('button', { name: /^SDXL 1\.0/ })).toBeVisible();
});

test('changes the models folder from Settings', async ({ page }) => {
  const target = join(process.cwd(), '.insula-test-e2e', 'custom models');
  await page.goto('/#/settings');
  await page.getByRole('button', { name: 'Change models folder' }).click();
  await page.getByLabel('Folder path').fill(target);
  await page.getByRole('button', { name: 'Use this folder' }).click();
  await expect(page.getByRole('region', { name: 'Folders' }).getByText(target)).toBeVisible();
  await page.getByRole('button', { name: 'Reset models folder' }).click();
  await expect(page.getByRole('region', { name: 'Folders' }).getByText(target)).toHaveCount(0);
});
