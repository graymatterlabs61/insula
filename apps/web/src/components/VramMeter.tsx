import NumberFlow from '@number-flow/react';
import { useApp } from '../lib/store.ts';

/** Live device memory: a thin bar plus a 60-sample sparkline. Updates are data, not animation. */
export function VramMeter({ wide }: { wide?: boolean }) {
  const vram = useApp((s) => s.vram);
  const hw = useApp((s) => s.hardware);
  const last = vram[vram.length - 1];
  const total = last?.totalMB ?? hw?.device?.memTotalMB ?? 0;
  if (!total) return wide ? <span className="text-[13px] text-fog">No GPU to monitor. Models run on the CPU.</span> : <span className="badge self-center">CPU only</span>;
  const used = last?.usedMB ?? 0;
  const pts = vram.slice(-60);
  const W = wide ? 280 : 64;
  const H = wide ? 56 : 18;
  const path = pts.map((p, i) => `${(i / Math.max(1, 59)) * W},${H - (p.usedMB / total) * H}`).join(' ');
  return (
    <div className={wide ? 'flex flex-col gap-3' : 'flex items-center gap-2.5'} aria-label="GPU memory">
      <svg width={W} height={H} className="overflow-visible text-white" aria-hidden>
        <line x1={0} x2={W} y1={H} y2={H} stroke="currentColor" strokeOpacity={0.12} />
        {pts.length >= 4 ? (
          <polyline points={path} fill="none" stroke="currentColor" strokeOpacity={0.85} strokeWidth={wide ? 1.5 : 1.25} strokeLinejoin="round" />
        ) : (
          // Before the sparkline has history, show current use as a fill so the meter never reads as a stray line.
          <rect x={0} y={H - 3} width={Math.max(2, (used / total) * W)} height={3} rx={1.5} fill="currentColor" fillOpacity={0.85} />
        )}
      </svg>
      <span className="tabular text-[12px] text-silver">
        <NumberFlow value={used / 1024} format={{ maximumFractionDigits: 1, minimumFractionDigits: 1 }} /> / {(total / 1024).toFixed(0)} GB
      </span>
    </div>
  );
}
