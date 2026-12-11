import { expect, test, type Page } from '@playwright/test';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { deflateSync } from 'node:zlib';

/** A small RGBA PNG with a horizontal gradient, built here so the test needs no fixtures. */
function png(w: number, h: number): Buffer {
  const crcTable = Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  });
  const crc = (b: Buffer) => {
    let c = 0xffffffff;
    for (const x of b) c = crcTable[(c ^ x) & 255] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type: string, data: Buffer) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type, 'latin1'), data]);
    const c = Buffer.alloc(4);
    c.writeUInt32BE(crc(td));
    return Buffer.concat([len, td, c]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  const raw = Buffer.alloc((w * 4 + 1) * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) raw.set([Math.round((x / w) * 255), 90, 160, 255], y * (w * 4 + 1) + 1 + x * 4);
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => (localStorage.setItem('insula.firstRunDone', '1'), localStorage.setItem('insula.found', '999')));
});

async function openMode(page: Page, mode: string) {
  await page.goto('/#/studio');
  await page.getByRole('tab', { name: mode }).click();
  await page.locator('input[type=file]').setInputFiles({ name: 'street.png', mimeType: 'image/png', buffer: png(256, 192) });
}

test('inpaint paints a mask', async ({ page }) => {
  await openMode(page, 'Inpaint');
  const canvas = page.getByLabel('Paint over the part to change');
  await expect(canvas).toBeVisible();
  const box = (await canvas.boundingBox())!;
  await page.mouse.move(box.x + box.width * 0.3, box.y + box.height * 0.5);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.6, box.y + box.height * 0.5, { steps: 8 });
  await page.mouse.up();
  await expect(page.getByText('Orange areas will be repainted.')).toBeVisible();
});

test('uncrop sizes the picture to 16:9', async ({ page }) => {
  await openMode(page, 'Uncrop');
  await page.getByRole('button', { name: '16:9' }).click();
  await expect(page.getByText(/New size 336 x 192 px/)).toBeVisible();
});

test('a LoRA from the loras folder can be added with its trigger word', async ({ page }) => {
  const dir = join(process.cwd(), '.insula-test-e2e', 'models', 'loras');
  mkdirSync(dir, { recursive: true });
  const json = Buffer.from(JSON.stringify({ __metadata__: { 'modelspec.architecture': 'z-image-turbo/lora', 'modelspec.trigger_phrase': 'inkwash' }, 'x.lora_down.weight': { dtype: 'F16', shape: [1], data_offsets: [0, 2] } }));
  const len = Buffer.alloc(8);
  len.writeBigUInt64LE(BigInt(json.length));
  writeFileSync(join(dir, 'ink wash.safetensors'), Buffer.concat([len, json, Buffer.alloc(2)]));
  await page.goto('/#/studio');
  await page.request.post('/api/library/scan', { headers: { origin: 'http://localhost:7473' }, data: {} });
  await page.getByRole('button', { name: 'Model', exact: true }).click();
  await page.getByRole('button', { name: /^Z-Image Turbo/ }).first().click();
  await page.getByRole('button', { name: 'Done' }).click();
  await page.getByRole('button', { name: 'Add LoRA' }).click();
  await page.getByRole('button', { name: /^ink wash/ }).click();
  await page.getByRole('button', { name: 'inkwash' }).click();
  await expect(page.getByLabel('Prompt', { exact: true })).toHaveValue('inkwash');
});
