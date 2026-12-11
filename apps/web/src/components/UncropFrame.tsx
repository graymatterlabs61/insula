import { uncropSize, type Extents } from '@graymatterlabs/core';
import { RotateCcw } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { loadImage, useFit } from '../lib/image.ts';

const MAX_SIDE = 4096;
const MAX_EXT = 1024;
const snap = (n: number) => Math.min(MAX_EXT, Math.max(0, Math.round(n / 8) * 8));

/** Extents that turn a w x h image into the target aspect ratio by adding to the short dimension, split evenly. */
function toAspect(w: number, h: number, ratio: number): Extents {
  if (w / h < ratio) {
    const add = Math.round(h * ratio) - w;
    return { left: snap(add / 2), right: snap(add / 2), top: 0, bottom: 0 };
  }
  const add = Math.round(w / ratio) - h;
  return { left: 0, right: 0, top: snap(add / 2), bottom: snap(add / 2) };
}

const PRESETS: { label: string; ext: (w: number, h: number) => Extents }[] = [
  { label: 'Square', ext: (w, h) => toAspect(w, h, 1) },
  { label: '4:3', ext: (w, h) => toAspect(w, h, 4 / 3) },
  { label: '16:9', ext: (w, h) => toAspect(w, h, 16 / 9) },
  { label: '9:16', ext: (w, h) => toAspect(w, h, 9 / 16) },
  { label: 'All sides +25%', ext: (w, h) => ({ left: snap(w / 8), right: snap(w / 8), top: snap(h / 8), bottom: snap(h / 8) }) },
];

/** Shows the picture inside its larger canvas. The checkered area is what the model will paint. */
export function UncropFrame({ image, ext, onExt }: { image: string; ext: Extents; onExt: (e: Extents) => void }) {
  const wrap = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState<{ w: number; h: number } | null>(null);
  useEffect(() => {
    let live = true;
    void loadImage(image).then((img) => live && setSize({ w: img.naturalWidth, h: img.naturalHeight }));
    return () => {
      live = false;
    };
  }, [image]);
  const total = size ? uncropSize(size.w, size.h, ext) : null;
  const fit = useFit(wrap, total?.width, total?.height);
  const tooBig = !!total && (total.width > MAX_SIDE || total.height > MAX_SIDE);
  const field = (k: keyof Extents, label: string) => (
    <label className="chip gap-2">
      <span className="text-steel">{label}</span>
      <input
        className="tabular w-14 bg-transparent text-right text-white outline-none"
        inputMode="numeric"
        value={ext[k]}
        onChange={(e) => onExt({ ...ext, [k]: Math.min(MAX_EXT, Number(e.target.value.replace(/\D/g, '') || 0)) })}
        onBlur={() => onExt({ ...ext, [k]: snap(ext[k]) })}
        aria-label={`Extend ${label.toLowerCase()} in pixels`}
      />
    </label>
  );

  return (
    <div className="flex h-full w-full flex-col items-center gap-3">
      <div className="flex flex-wrap items-center justify-center gap-1.5" role="toolbar" aria-label="Uncrop size">
        {size ? PRESETS.map((p) => <button key={p.label} type="button" className="chip" onClick={() => onExt(p.ext(size.w, size.h))}>{p.label}</button>) : null}
        <button type="button" className="chip" onClick={() => onExt({ left: 0, right: 0, top: 0, bottom: 0 })} aria-label="Reset extents"><RotateCcw size={12} /></button>
      </div>
      <div className="flex flex-wrap items-center justify-center gap-1.5">
        {field('left', 'Left')}
        {field('right', 'Right')}
        {field('top', 'Top')}
        {field('bottom', 'Bottom')}
      </div>
      <div ref={wrap} className="relative flex min-h-0 w-full flex-1 items-center justify-center">
        {size && total && fit ? (
          <div
            className="relative overflow-hidden rounded-[8.57px] border border-white/[0.12]"
            style={{
              width: fit.width,
              height: fit.height,
              backgroundImage: 'conic-gradient(var(--surface-2) 25%, var(--surface) 0 50%, var(--surface-2) 0 75%, var(--surface) 0)',
              backgroundSize: '16px 16px',
            }}
          >
            <img
              src={image}
              alt="Image to extend"
              draggable={false}
              className="absolute"
              style={{
                left: `${(total.ext.left / total.width) * 100}%`,
                top: `${(total.ext.top / total.height) * 100}%`,
                width: `${(size.w / total.width) * 100}%`,
                height: `${(size.h / total.height) * 100}%`,
              }}
            />
          </div>
        ) : null}
      </div>
      <span className={tooBig ? 'text-[12px] text-electric-yellow' : 'tabular text-[12px] text-steel'}>
        {total ? (tooBig ? `${total.width} x ${total.height} px is over the ${MAX_SIDE} px limit. Extend less.` : `New size ${total.width} x ${total.height} px. The checkered area will be painted.`) : ''}
      </span>
    </div>
  );
}
