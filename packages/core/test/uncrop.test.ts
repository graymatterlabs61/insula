import { describe, it, expect } from 'vitest';
import { padForUncrop, maskToGray, uncropSize } from '../src/index.ts';

const solid = (w: number, h: number, v: number) => ({ width: w, height: h, rgba: new Uint8Array(w * h * 4).fill(v) });

describe('uncrop geometry', () => {
  it('pads to the new size and masks only new pixels plus the feather', () => {
    const img = solid(32, 16, 100);
    const r = padForUncrop(img, { left: 16, right: 0, top: 0, bottom: 0 }, 4);
    expect([r.width, r.height]).toEqual([48, 16]);
    expect(r.mask.length).toBe(48 * 16);
    expect(r.mask[0]).toBe(255);
    expect(r.mask[15]).toBe(255);
    expect(r.mask[16]).toBeGreaterThan(0);
    expect(r.mask[16]).toBeLessThan(255);
    expect(r.mask[16 + 4]).toBe(0);
    expect(r.mask[47]).toBe(0);
  });

  it('edge pixels are stretched into the new area', () => {
    const img = solid(2, 1, 0);
    img.rgba.set([10, 20, 30, 255, 40, 50, 60, 255]);
    const r = padForUncrop(img, { left: 2, right: 2, top: 1, bottom: 0 }, 0);
    expect([r.width, r.height]).toEqual([6, 2]);
    expect([...r.rgba.subarray(0, 4)]).toEqual([10, 20, 30, 255]);
    expect([...r.rgba.subarray(5 * 4, 6 * 4)]).toEqual([40, 50, 60, 255]);
    expect([...r.rgba.subarray((6 + 2) * 4, (6 + 3) * 4)]).toEqual([10, 20, 30, 255]);
  });

  it('rounds the final size up to a multiple of 16 on the right and bottom', () => {
    expect(uncropSize(100, 50, { left: 10, right: 0, top: 0, bottom: 3 })).toEqual({ width: 112, height: 64, ext: { left: 10, right: 2, top: 0, bottom: 14 } });
  });

  it('turns an RGBA mask into gray, using alpha', () => {
    const g = maskToGray(new Uint8Array([255, 255, 255, 255, 255, 255, 255, 0, 0, 0, 0, 255, 200, 100, 0, 128]), 4, 1);
    expect([...g]).toEqual([255, 0, 0, 100]);
  });
});
