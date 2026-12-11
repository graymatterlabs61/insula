import { expect, test } from '@playwright/test';

// The server runs with a fake home that holds an LM Studio chat model and a ComfyUI checkpoint and LoRA (scripts/e2e-fixtures.mjs).
// Since 10bdc45 the Library has Get new and Installed tabs. Get new leaves out what is already on this PC, so the apps
// Insula found, and their models, are under Installed.
const installed = /^Installed/;

test('tells the user what it found in other apps, once', async ({ page }) => {
  await page.goto('/#/library');
  await expect(page.getByText(/^Found 2 models and 1 LoRA in /)).toBeVisible({ timeout: 15_000 });
  await page.reload();
  await page.getByRole('tab', { name: installed }).click();
  await expect(page.getByRole('region', { name: 'Found on this PC' })).toBeVisible();
  await expect(page.getByText(/^Found 2 models and 1 LoRA in /)).toHaveCount(0);
});

test('See them on that message opens the apps it found', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('insula.firstRunDone', '1'));
  await page.goto('/#/library');
  await page.getByRole('button', { name: 'See them' }).click({ timeout: 15_000 });
  await expect(page.getByRole('tab', { name: installed })).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByRole('region', { name: 'Found on this PC' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Tiny Llama' })).toBeVisible();
});

test.describe('with the first-run guide done', () => {
  test.beforeEach(async ({ page }) => {
    await page.addInitScript(() => (localStorage.setItem('insula.firstRunDone', '1'), localStorage.setItem('insula.found', '999')));
  });

  test('Library lists each app it found, and one app can be switched off and on', async ({ page }) => {
    await page.goto('/#/library');
    await page.getByRole('tab', { name: installed }).click();
    const found = page.getByRole('region', { name: 'Found on this PC' });
    await expect(found.getByText('LM Studio', { exact: true })).toBeVisible();
    await expect(found.getByText('ComfyUI', { exact: true })).toBeVisible();
    await expect(found.getByText('1 model and 1 LoRA')).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Tiny Llama' })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'myStudioXL' })).toBeVisible();

    await page.getByRole('switch', { name: 'Use models from LM Studio' }).click();
    await expect(found.getByText('Turned off')).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Tiny Llama' })).toHaveCount(0);
    await page.getByRole('switch', { name: 'Use models from LM Studio' }).click();
    await expect(page.getByRole('heading', { name: 'Tiny Llama' })).toBeVisible();
  });

  test('a chat model from LM Studio is offered in Chat', async ({ page }) => {
    await page.goto('/#/chat');
    await page.getByRole('button', { name: 'Chat model' }).click();
    const item = page.getByRole('menuitem', { name: /Tiny Llama/ }).or(page.getByRole('button', { name: /Tiny Llama/ }));
    await expect(item.getByText('From LM Studio')).toBeVisible();
  });

  test('a ComfyUI checkpoint and LoRA show up in Image', async ({ page }) => {
    await page.goto('/#/studio');
    await page.getByRole('button', { name: 'Model', exact: true }).click();
    await expect(page.getByText(/^On this PC/)).toBeVisible();
    await page.getByRole('button', { name: /^myStudioXL/ }).click();
    await page.getByRole('button', { name: 'Done' }).click();
    await page.getByRole('button', { name: 'Add LoRA' }).click();
    await page.getByRole('button', { name: /^From ComfyUI/ }).click();
    await expect(page.getByRole('button', { name: 'paper-cut-xl' })).toBeEnabled();
  });

  test('picking a model offers its LoRAs behind a switch', async ({ page }) => {
    await page.goto('/#/studio');
    await page.getByRole('button', { name: 'Model', exact: true }).click();
    await page.getByRole('button', { name: /^myStudioXL/ }).click();
    await expect(page.getByRole('checkbox', { name: /paper-cut-xl/ })).toHaveCount(0);
    await page.getByRole('switch', { name: 'Use LoRA' }).click();
    await page.getByRole('checkbox', { name: /paper-cut-xl/ }).click();
    await expect(page.getByRole('group', { name: 'Weight' }).getByRole('slider')).toBeVisible();
    await page.getByRole('button', { name: 'Done' }).click();
    await expect(page.getByRole('button', { name: /Add LoRA/ })).toContainText('1');
  });

  test('Settings turns the whole search off and on', async ({ page }) => {
    await page.goto('/#/settings');
    const sw = page.getByRole('switch', { name: 'Use models from other apps' });
    await expect(sw).toBeChecked();
    await sw.click();
    await expect(sw).not.toBeChecked();
    await page.goto('/#/library');
    await page.getByRole('tab', { name: installed }).click();
    await expect(page.getByText(/not looking in other apps' model folders/)).toBeVisible();
    await page.goto('/#/settings');
    await page.getByRole('switch', { name: 'Use models from other apps' }).click();
    await expect(page.getByRole('switch', { name: 'Use models from other apps' })).toBeChecked();
  });
});
