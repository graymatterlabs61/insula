import type { Grade } from './types.ts';

export const gb = (mb: number) => mb / 1024;
export const fmtGB = (bytes: number) => `${(bytes / 1e9).toFixed(bytes >= 1e10 ? 0 : 1)} GB`;
export const fmtMB = (mb: number) => (mb >= 1024 ? `${(mb / 1024).toFixed(1)} GB` : `${Math.round(mb)} MB`);

/** Short GPU name for the header and hero: "NVIDIA GeForce RTX 5070 Ti Laptop GPU" → "RTX 5070 Ti", "Apple M5 Max" → "M5 Max". */
export const shortGpu = (name: string) =>
  name.replace(/\((?:R|TM)\)/gi, '').replace(/\b(?:NVIDIA|GeForce|AMD|Radeon(?= RX)|Intel|Apple|Laptop|GPU|Graphics)\b/gi, '').replace(/\s+/g, ' ').trim() || name;

export function fmtSpeed(g: Grade): string | null {
  if (!g.speed) return null;
  const { value, unit } = g.speed;
  if (unit === 'tok/s') return `${value >= 10 ? Math.round(value) : value.toFixed(1)} tok/s`;
  const s = value;
  const label = s < 60 ? `${s < 10 ? s.toFixed(1) : Math.round(s)} s` : `${(s / 60).toFixed(s < 600 ? 1 : 0)} min`;
  return `${g.basis === 'estimated' ? '~' : ''}${label} ${unit === 's/clip' ? 'per clip' : 'per image'}`;
}

export function fmtNeed(g: Grade): string {
  return `${gb(g.needMB).toFixed(1)} / ${gb(g.budgetMB).toFixed(1)} GB`;
}

export const MODALITY_LABEL: Record<string, string> = { llm: 'Chat', image: 'Image', video: 'Video', audio: 'Audio', '3d': '3D', upscale: 'Upscale', safety: 'Safety' };

export function timeAgo(iso: string): string {
  const s = (Date.now() - new Date(iso).getTime()) / 1000;
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  return new Date(iso).toLocaleDateString();
}

export const ASPECTS = [
  { label: '1:1', w: 1024, h: 1024 },
  { label: '4:5', w: 896, h: 1120 },
  { label: '3:2', w: 1216, h: 832 },
  { label: '16:9', w: 1344, h: 768 },
  { label: '9:16', w: 768, h: 1344 },
];

export async function fileToDataUrl(f: File): Promise<string> {
  return new Promise((res, rej) => {
    const r = new FileReader();
    r.onload = () => res(String(r.result));
    r.onerror = rej;
    r.readAsDataURL(f);
  });
}

/** A message's text and image URLs, whichever shape it was stored in. */
export function splitParts(content: string | ({ type: 'text'; text: string } | { type: 'image_url'; image_url: { url: string } })[]): { text: string; images: string[] } {
  if (typeof content === 'string') return { text: content, images: [] };
  return {
    text: content.flatMap((p) => (p.type === 'text' ? [p.text] : [])).join('\n'),
    images: content.flatMap((p) => (p.type === 'image_url' ? [p.image_url.url] : [])),
  };
}

/** An image file as a JPEG data URL no larger than `max` pixels a side, so chats stay small enough to store and send. */
export async function shrinkImage(f: File, max = 1024): Promise<string> {
  const bmp = await createImageBitmap(f);
  const k = Math.min(1, max / Math.max(bmp.width, bmp.height));
  const c = document.createElement('canvas');
  c.width = Math.round(bmp.width * k);
  c.height = Math.round(bmp.height * k);
  c.getContext('2d')!.drawImage(bmp, 0, 0, c.width, c.height);
  bmp.close();
  return c.toDataURL('image/jpeg', 0.88);
}
