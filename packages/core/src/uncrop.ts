/** Geometry for uncrop (outpainting) and masks. Pure functions over RGBA bytes. */

export interface Extents {
  left: number;
  right: number;
  top: number;
  bottom: number;
}

export interface RgbaImage {
  width: number;
  height: number;
  rgba: Uint8Array;
}

/** Final canvas size for an uncrop. The size is rounded up to a multiple of 16, and the extra goes on the right and bottom. */
export function uncropSize(w: number, h: number, e: Extents): { width: number; height: number; ext: Extents } {
  const up = (n: number) => Math.ceil(n / 16) * 16;
  const width = up(w + e.left + e.right);
  const height = up(h + e.top + e.bottom);
  return { width, height, ext: { left: e.left, top: e.top, right: width - w - e.left, bottom: height - h - e.top } };
}

/**
 * Places the image on a larger canvas, fills the new area by stretching the nearest edge pixels, and returns a
 * 1-channel mask: 255 over new pixels, ramping to 0 across `feather` pixels inside each padded edge so seams blend.
 */
export function padForUncrop(img: RgbaImage, e: Extents, feather = 16): RgbaImage & { mask: Uint8Array } {
  const W = img.width + e.left + e.right;
  const H = img.height + e.top + e.bottom;
  const rgba = new Uint8Array(W * H * 4);
  const mask = new Uint8Array(W * H);
  const clamp = (v: number, hi: number) => (v < 0 ? 0 : v > hi ? hi : v);
  for (let y = 0; y < H; y++) {
    const sy = clamp(y - e.top, img.height - 1);
    for (let x = 0; x < W; x++) {
      const sx = clamp(x - e.left, img.width - 1);
      const si = (sy * img.width + sx) * 4;
      const di = (y * W + x) * 4;
      rgba[di] = img.rgba[si];
      rgba[di + 1] = img.rgba[si + 1];
      rgba[di + 2] = img.rgba[si + 2];
      rgba[di + 3] = img.rgba[si + 3];
      const ix = x - e.left;
      const iy = y - e.top;
      if (ix < 0 || iy < 0 || ix >= img.width || iy >= img.height) {
        mask[y * W + x] = 255;
        continue;
      }
      if (feather <= 0) continue;
      let d = Infinity;
      if (e.left > 0) d = Math.min(d, ix);
      if (e.right > 0) d = Math.min(d, img.width - 1 - ix);
      if (e.top > 0) d = Math.min(d, iy);
      if (e.bottom > 0) d = Math.min(d, img.height - 1 - iy);
      if (d < feather) mask[y * W + x] = Math.round(255 * (1 - (d + 1) / (feather + 1)));
    }
  }
  return { width: W, height: H, rgba, mask };
}

/** A painted RGBA mask to 1-channel gray: brightest channel scaled by alpha. Transparent means keep. */
export function maskToGray(rgba: Uint8Array, w: number, h: number): Uint8Array {
  const out = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) {
    const r = rgba[i * 4], g = rgba[i * 4 + 1], b = rgba[i * 4 + 2], a = rgba[i * 4 + 3];
    out[i] = Math.round((Math.max(r, g, b) * a) / 255);
  }
  return out;
}
