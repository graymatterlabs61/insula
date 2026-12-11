import { useRef, useState } from 'react';

/** Before/after with clip-path, dragged with pointer capture. */
export function CompareSlider({ before, after, alt }: { before: string; after: string; alt: string }) {
  const [pos, setPos] = useState(50);
  const ref = useRef<HTMLDivElement>(null);
  const move = (x: number) => {
    const r = ref.current!.getBoundingClientRect();
    setPos(Math.max(0, Math.min(100, ((x - r.left) / r.width) * 100)));
  };
  return (
    <div
      ref={ref}
      className="relative h-full w-full touch-none select-none overflow-hidden rounded-[8.57px]"
      onPointerDown={(e) => {
        (e.target as HTMLElement).setPointerCapture(e.pointerId);
        move(e.clientX);
      }}
      onPointerMove={(e) => e.buttons === 1 && move(e.clientX)}
      onKeyDown={(e) => {
        if (e.key === 'ArrowLeft') setPos((p) => Math.max(0, p - 5));
        if (e.key === 'ArrowRight') setPos((p) => Math.min(100, p + 5));
      }}
      role="slider"
      aria-label="Compare before and after"
      aria-valuenow={Math.round(pos)}
      aria-valuemin={0}
      aria-valuemax={100}
      tabIndex={0}
    >
      <img src={after} alt={`${alt}, enhanced`} className="absolute inset-0 h-full w-full object-contain" draggable={false} />
      <img src={before} alt={`${alt}, original`} className="absolute inset-0 h-full w-full object-contain" style={{ clipPath: `inset(0 ${100 - pos}% 0 0)` }} draggable={false} />
      <div className="absolute inset-y-0 w-px bg-snow" style={{ left: `${pos}%` }}>
        <div className="absolute left-1/2 top-1/2 grid h-8 w-8 -translate-x-1/2 -translate-y-1/2 place-items-center rounded-full border border-snow bg-black/70 text-[10px] text-snow">⇆</div>
      </div>
      <span className="micro absolute left-3 top-3 rounded-full bg-black/60 px-2 py-1 text-snow">Before</span>
      <span className="micro absolute right-3 top-3 rounded-full bg-black/60 px-2 py-1 text-snow">After</span>
    </div>
  );
}
