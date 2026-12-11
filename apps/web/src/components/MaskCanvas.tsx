import clsx from 'clsx';
import { Brush, Eraser, FlipHorizontal2, Trash2 } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { loadImage, useFit } from '../lib/image.ts';

/**
 * Paint what should change. The mask lives in an offscreen canvas at the image's real size: white repaints,
 * transparent keeps. The visible layer is the same mask tinted orange over the photo.
 */
export function MaskCanvas({ image, mask, onMask }: { image: string; mask: string | null; onMask: (png: string | null) => void }) {
  const wrap = useRef<HTMLDivElement>(null);
  const view = useRef<HTMLCanvasElement>(null);
  const off = useRef<HTMLCanvasElement | null>(null);
  const last = useRef<{ x: number; y: number } | null>(null);
  const [size, setSize] = useState<{ w: number; h: number } | null>(null);
  const [brush, setBrush] = useState(40);
  const [erase, setErase] = useState(false);
  const [cursor, setCursor] = useState<{ x: number; y: number; r: number } | null>(null);
  const [painted, setPainted] = useState(!!mask);
  const fit = useFit(wrap, size?.w, size?.h);

  useEffect(() => {
    let live = true;
    void loadImage(image).then(async (img) => {
      if (!live) return;
      const w = img.naturalWidth, h = img.naturalHeight;
      const c = document.createElement('canvas');
      c.width = w;
      c.height = h;
      if (mask) c.getContext('2d')!.drawImage(await loadImage(mask), 0, 0, w, h);
      off.current = c;
      setBrush(Math.max(8, Math.round(Math.min(w, h) * 0.06)));
      setSize({ w, h });
    });
    return () => {
      live = false;
    };
    // The mask prop only seeds the canvas when the image changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [image]);

  const redraw = () => {
    const v = view.current, m = off.current;
    if (!v || !m) return;
    const ctx = v.getContext('2d')!;
    ctx.clearRect(0, 0, v.width, v.height);
    ctx.globalCompositeOperation = 'source-over';
    ctx.drawImage(m, 0, 0);
    ctx.globalCompositeOperation = 'source-in';
    ctx.fillStyle = 'rgba(255, 92, 60, 0.55)';
    ctx.fillRect(0, 0, v.width, v.height);
    ctx.globalCompositeOperation = 'source-over';
  };
  // The visible canvas mounts once the frame has been measured; draw any existing mask then, and after resizes.
  useEffect(redraw, [size, fit?.width, fit?.height]);

  const toImage = (e: React.PointerEvent) => {
    const r = view.current!.getBoundingClientRect();
    return { x: ((e.clientX - r.left) * size!.w) / r.width, y: ((e.clientY - r.top) * size!.h) / r.height, scale: r.width / size!.w };
  };
  const stroke = (from: { x: number; y: number }, to: { x: number; y: number }) => {
    const ctx = off.current!.getContext('2d')!;
    ctx.globalCompositeOperation = erase ? 'destination-out' : 'source-over';
    ctx.strokeStyle = '#fff';
    ctx.lineWidth = brush;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.beginPath();
    ctx.moveTo(from.x, from.y);
    ctx.lineTo(to.x + 0.01, to.y);
    ctx.stroke();
    ctx.globalCompositeOperation = 'source-over';
    redraw();
  };
  const commit = () => {
    const m = off.current!;
    const a = m.getContext('2d')!.getImageData(0, 0, m.width, m.height).data;
    let any = false;
    for (let i = 3; i < a.length; i += 4) if (a[i] > 8) { any = true; break; }
    setPainted(any);
    onMask(any ? m.toDataURL('image/png') : null);
  };
  const invert = () => {
    const m = off.current!;
    const t = document.createElement('canvas');
    t.width = m.width;
    t.height = m.height;
    const tc = t.getContext('2d')!;
    tc.fillStyle = '#fff';
    tc.fillRect(0, 0, t.width, t.height);
    tc.globalCompositeOperation = 'destination-out';
    tc.drawImage(m, 0, 0);
    const mc = m.getContext('2d')!;
    mc.clearRect(0, 0, m.width, m.height);
    mc.drawImage(t, 0, 0);
    redraw();
    commit();
  };
  const clear = () => {
    off.current!.getContext('2d')!.clearRect(0, 0, size!.w, size!.h);
    redraw();
    commit();
  };

  return (
    <div className="flex h-full w-full flex-col items-center gap-3">
      <div className="flex flex-wrap items-center justify-center gap-1.5" role="toolbar" aria-label="Mask tools">
        <button type="button" className="chip" data-on={!erase} onClick={() => setErase(false)} aria-pressed={!erase}><Brush size={12} /> Paint</button>
        <button type="button" className="chip" data-on={erase} onClick={() => setErase(true)} aria-pressed={erase}><Eraser size={12} /> Erase</button>
        <label className="chip gap-2">
          <span className="text-steel">Size</span>
          <input type="range" min={4} max={Math.max(64, Math.round((size?.w ?? 512) / 4))} value={brush} onChange={(e) => setBrush(Number(e.target.value))} aria-label="Brush size" className="w-24 accent-white" />
        </label>
        <button type="button" className="chip" onClick={invert} disabled={!size}><FlipHorizontal2 size={12} /> Invert</button>
        <button type="button" className="chip" onClick={clear} disabled={!size || !painted}><Trash2 size={12} /> Clear</button>
      </div>
      <div ref={wrap} className="relative flex min-h-0 w-full flex-1 items-center justify-center">
        {size && fit ? (
          <div className="relative" style={{ width: fit.width, height: fit.height }}>
            <img src={image} alt="Image to inpaint" className="absolute inset-0 h-full w-full rounded-[8.57px] border border-white/[0.08] object-contain" draggable={false} />
            <canvas
              ref={view}
              width={size.w}
              height={size.h}
              aria-label="Paint over the part to change"
              className={clsx('absolute inset-0 h-full w-full touch-none rounded-[8.57px]', 'cursor-none')}
              onPointerDown={(e) => {
                e.currentTarget.setPointerCapture(e.pointerId);
                const p = toImage(e);
                last.current = p;
                stroke(p, p);
              }}
              onPointerMove={(e) => {
                const p = toImage(e);
                const r = view.current!.getBoundingClientRect();
                setCursor({ x: e.clientX - r.left, y: e.clientY - r.top, r: (brush * p.scale) / 2 });
                if (last.current && e.buttons) {
                  stroke(last.current, p);
                  last.current = p;
                }
              }}
              onPointerUp={() => {
                if (last.current) commit();
                last.current = null;
              }}
              onPointerLeave={() => setCursor(null)}
            />
            {cursor ? (
              <span
                aria-hidden
                className="pointer-events-none absolute left-0 top-0 rounded-full border border-snow/90 shadow-[0_0_0_1px_rgba(0,0,0,0.6)]"
                style={{ width: cursor.r * 2, height: cursor.r * 2, transform: `translate(${cursor.x - cursor.r}px, ${cursor.y - cursor.r}px)` }}
              />
            ) : null}
          </div>
        ) : null}
      </div>
      <span className="text-[12px] text-steel">{painted ? 'Orange areas will be repainted. Everything else stays.' : 'Describe the change below, or paint over a part to change only that.'}</span>
    </div>
  );
}
