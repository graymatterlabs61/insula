import { useEffect, useState, type RefObject } from 'react';

/** Browser image helpers. Everything stays in memory; nothing is uploaded anywhere but the local server. */

export function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('Could not read that image.'));
    img.src = src;
  });
}

export async function imageData(src: string): Promise<ImageData> {
  const img = await loadImage(src);
  const c = document.createElement('canvas');
  c.width = img.naturalWidth;
  c.height = img.naturalHeight;
  const ctx = c.getContext('2d')!;
  ctx.drawImage(img, 0, 0);
  return ctx.getImageData(0, 0, c.width, c.height);
}

/** Re-encodes any image (JPEG, WebP, an output URL) as an 8-bit RGBA PNG data URL, the only kind the canvas modes take. */
export async function toPngDataUrl(src: string): Promise<string> {
  const img = await loadImage(src);
  const c = document.createElement('canvas');
  c.width = img.naturalWidth;
  c.height = img.naturalHeight;
  c.getContext('2d')!.drawImage(img, 0, 0);
  return c.toDataURL('image/png');
}

export function rgbaToDataUrl(w: number, h: number, rgba: Uint8Array | Uint8ClampedArray): string {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const ctx = c.getContext('2d')!;
  const img = ctx.createImageData(w, h);
  img.data.set(rgba);
  ctx.putImageData(img, 0, 0);
  return c.toDataURL('image/png');
}


/** Largest size with the given aspect ratio that fits inside the element. */
export function useFit(ref: RefObject<HTMLElement | null>, w: number | undefined, h: number | undefined): { width: number; height: number } | null {
  const [box, setBox] = useState<{ cw: number; ch: number } | null>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => setBox({ cw: e.contentRect.width, ch: e.contentRect.height }));
    ro.observe(el);
    return () => ro.disconnect();
  }, [ref]);
  if (!box || !w || !h) return null;
  const s = Math.min(box.cw / w, box.ch / h);
  return { width: Math.max(1, Math.floor(w * s)), height: Math.max(1, Math.floor(h * s)) };
}
