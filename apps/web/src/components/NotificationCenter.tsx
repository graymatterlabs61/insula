import { Popover } from '@base-ui/react/popover';
import clsx from 'clsx';
import { Brush, Check, Download, Expand, RotateCcw, Wand2, X } from 'lucide-react';
import { NotificationBell } from './rare/NotificationBell.tsx';
import { ImageIcon, UpscaleIcon, VideoIcon } from './icons.tsx';
import { useMemo, useState, type ComponentType } from 'react';
import { toast } from './rare/Toast.tsx';
import { timeAgo } from '../lib/format.ts';
import { useApp } from '../lib/store.ts';
import type { Job, Output } from '../lib/types.ts';

const MODE: Record<string, { label: string; icon: ComponentType<{ size?: number; strokeWidth?: number }> }> = {
  generate: { label: 'Image', icon: ImageIcon },
  transform: { label: 'Transform', icon: Wand2 },
  edit: { label: 'Edit', icon: Wand2 },
  inpaint: { label: 'Inpaint', icon: Brush },
  uncrop: { label: 'Uncrop', icon: Expand },
  upscale: { label: 'Enhance', icon: UpscaleIcon },
  video: { label: 'Video', icon: VideoIcon },
};

interface Entry {
  key: string;
  job: Job | null;
  outputs: Output[];
  prompt: string;
  mode: string;
  at: string;
}

const gb = (b: number) => (b / 1e9).toFixed(b >= 1e10 ? 0 : 1);

/** Progress ring for a running job: a stroke-dashoffset on one circle, no layout animation. */
function Ring({ value }: { value: number | null }) {
  const r = 15;
  const c = 2 * Math.PI * r;
  return (
    <span className="relative grid h-11 w-11 place-items-center">
      <svg viewBox="0 0 36 36" className={clsx('absolute inset-0 -rotate-90', value === null && 'animate-spin')} aria-hidden>
        <circle cx="18" cy="18" r={r} fill="none" stroke="var(--s3)" strokeWidth="2.5" />
        <circle cx="18" cy="18" r={r} fill="none" stroke="var(--coral)" strokeWidth="2.5" strokeLinecap="round" strokeDasharray={c} strokeDashoffset={value === null ? c * 0.75 : c * (1 - value)} />
      </svg>
      {value !== null ? <span className="tabular text-[10px] text-white">{Math.round(value * 100)}</span> : null}
    </span>
  );
}

function Activity({ onPick }: { onPick: (o: Output | null, job: Job | null) => void }) {
  const api = useApp((s) => s.api)!;
  const jobs = useApp((s) => s.jobs);
  const outputs = useApp((s) => s.outputs);
  const entries = useMemo(() => {
    const byJob = new Map<string, Output[]>();
    for (const o of outputs) if (o.jobId) byJob.set(o.jobId, [...(byJob.get(o.jobId) ?? []), o]);
    const list: Entry[] = Object.values(jobs).map((j) => ({ key: j.id, job: j, outputs: byJob.get(j.id) ?? [], prompt: j.input.prompt, mode: j.input.mode, at: j.createdAt }));
    for (const [jobId, outs] of byJob) {
      if (jobs[jobId]) continue;
      list.push({ key: jobId, job: null, outputs: outs, prompt: outs[0].recipe.prompt, mode: outs[0].recipe.mode, at: outs[0].createdAt });
    }
    return list.sort((a, b) => b.at.localeCompare(a.at)).slice(0, 60);
  }, [jobs, outputs]);

  if (!entries.length) return <p className="px-4 py-10 text-center text-[13px] text-steel">Nothing yet. Everything you make shows up here, while it runs and after.</p>;
  return (
    <ul className="flex flex-col gap-0.5 p-2">
      {entries.map((e) => {
        const m = MODE[e.mode] ?? MODE.generate;
        const Icon = m.icon;
        const st = e.job?.status ?? 'completed';
        const live = st === 'queued' || st === 'running';
        const p = e.job?.progress;
        const frac = p?.step && p.total ? p.step / p.total : null;
        const thumb = e.outputs[0];
        const sub = live
          ? st === 'queued' ? 'Waiting in line' : frac !== null ? `Generating, step ${p!.step} of ${p!.total}` : 'Loading the model'
          : st === 'failed' ? (e.job?.error ?? 'Failed')
          : st === 'cancelled' ? 'Cancelled'
          : `${timeAgo(e.at)} · ${m.label}`;
        return (
          <li key={e.key}>
            <div className="group flex items-center gap-3 rounded-[12px] px-2 py-2 transition-colors duration-150 hover:bg-white/[0.04]">
              <span className="grid h-11 w-11 flex-none place-items-center rounded-[10px] bg-white/[0.05] text-silver">
                <Icon size={17} strokeWidth={1.6} />
              </span>
              <button type="button" className="min-w-0 flex-1 text-left" onClick={() => onPick(thumb ?? null, e.job)} disabled={!thumb}>
                <span className="block truncate text-[13px] text-white">{e.prompt || m.label}</span>
                <span className={clsx('block truncate text-[11.5px]', st === 'failed' ? 'text-ember' : 'text-steel')}>{sub}</span>
              </button>
              {live ? (
                <>
                  <button type="button" className="btn btn-sm btn-ghost h-7 w-7 p-0 opacity-0 group-hover:opacity-100 focus-visible:opacity-100" aria-label="Cancel" onClick={() => void api.cancelJob(e.key)}>
                    <X size={13} />
                  </button>
                  <Ring value={frac} />
                </>
              ) : thumb ? (
                <button type="button" className="relative h-11 w-11 flex-none" onClick={() => onPick(thumb, e.job)} aria-label="Open">
                  {thumb.kind === 'video' ? (
                    <span className="grid h-full w-full place-items-center rounded-[8px] bg-white/[0.06]"><VideoIcon size={15} /></span>
                  ) : (
                    <img src={api.fileUrl(thumb)} alt="" className="h-full w-full rounded-[8px] object-cover" loading="lazy" />
                  )}
                  <span className="absolute -bottom-1 -right-1 grid h-4 w-4 place-items-center rounded-full bg-vector-green text-black ring-2 ring-[var(--bg)]">
                    <Check size={10} strokeWidth={3} />
                  </span>
                </button>
              ) : st === 'failed' ? (
                <span className="grid h-6 w-6 place-items-center rounded-full bg-ember/20 text-ember"><X size={13} /></span>
              ) : null}
            </div>
          </li>
        );
      })}
    </ul>
  );
}

function Downloads() {
  const api = useApp((s) => s.api)!;
  const downloads = useApp((s) => s.downloads);
  const catalog = useApp((s) => s.catalog);
  const order = { running: 0, queued: 1, failed: 2, cancelled: 3, done: 4 } as const;
  const list = Object.values(downloads).sort((a, b) => order[a.status] - order[b.status]);
  if (!list.length) {
    return (
      <div className="flex flex-col items-center gap-3 px-4 py-10 text-center">
        <p className="text-[13px] text-steel">No downloads. Models you get from Library show their progress here.</p>
        <Popover.Close className="btn btn-sm" onClick={() => useApp.getState().go('library')}>Open Library</Popover.Close>
      </div>
    );
  }
  return (
    <ul className="flex flex-col gap-1 p-2">
      {list.map((d) => {
        const m = catalog.find((c) => c.manifest.id === d.modelId)?.manifest;
        const name = m?.name ?? d.modelId;
        const frac = d.total ? Math.min(1, d.received / d.total) : 0;
        const live = d.status === 'running' || d.status === 'queued';
        return (
          <li key={d.id} className="flex flex-col gap-2 rounded-[12px] px-3 py-2.5 hover:bg-white/[0.03]">
            <div className="flex items-center gap-3">
              <span className="grid h-9 w-9 flex-none place-items-center rounded-[10px] bg-white/[0.05] text-silver">
                {d.status === 'done' ? <Check size={15} className="text-vector-green" /> : <Download size={15} />}
              </span>
              <div className="min-w-0 flex-1">
                <span className="block truncate text-[13px] text-white">{name} <span className="text-steel">{m?.variants.find((v) => v.id === d.variantId)?.label ?? d.variantId}</span></span>
                <span className={clsx('tabular block truncate text-[11.5px]', d.status === 'failed' ? 'text-ember' : 'text-steel')}>
                  {d.status === 'done' ? `Ready · ${gb(d.total)} GB` : d.status === 'failed' ? (d.error ?? 'Failed') : d.status === 'cancelled' ? 'Cancelled' : d.status === 'queued' ? 'Waiting' : `${gb(d.received)} of ${gb(d.total)} GB · ${Math.round(frac * 100)}%`}
                </span>
              </div>
              {live ? (
                <button type="button" className="btn btn-sm" aria-label={`Cancel download ${name}`} onClick={() => void api.cancelDownload(d.id).then(() => toast(`Stopped ${name}`))}>
                  Cancel
                </button>
              ) : d.status === 'failed' || d.status === 'cancelled' ? (
                <button type="button" className="btn btn-sm" aria-label={`Retry download ${name}`} onClick={() => void api.startDownload(d.modelId, d.variantId).catch((e) => toast.error((e as Error).message))}>
                  <RotateCcw size={12} /> Retry
                </button>
              ) : null}
            </div>
            {live ? (
              <div className="h-1 overflow-hidden rounded-full bg-white/[0.08]">
                <div className="h-full origin-left rounded-full bg-signal-orange transition-transform duration-300 ease-[cubic-bezier(0.23,1,0.32,1)]" style={{ transform: `scaleX(${frac})` }} />
              </div>
            ) : null}
          </li>
        );
      })}
    </ul>
  );
}

/** Header bell: Activity (every generation, live and finished) and Downloads (models, with cancel). */
export function NotificationCenter() {
  const jobs = useApp((s) => s.jobs);
  const downloads = useApp((s) => s.downloads);
  const [tab, setTab] = useState<'activity' | 'downloads'>('activity');
  const busy = Object.values(jobs).filter((j) => j.status === 'queued' || j.status === 'running').length + Object.values(downloads).filter((d) => d.status === 'running' || d.status === 'queued').length;

  const pick = (o: Output | null, job: Job | null) => {
    if (!o) return;
    const video = (job?.input.mode ?? o.recipe.mode) === 'video';
    useApp.setState({ viewerId: o.id });
    useApp.getState().go(video ? 'video' : 'studio');
  };

  return (
    <Popover.Root>
      {/* The bell swings when something new starts; its badge counts what is running. */}
      <Popover.Trigger render={<NotificationBell count={busy} size={36} color="brand" className="justify-center" />} />
      <Popover.Portal>
        <Popover.Positioner sideOffset={10} align="end" collisionPadding={12}>
          <Popover.Popup className="popup w-[400px] max-w-[calc(100vw-24px)] overflow-hidden p-0">
            <div className="flex flex-col gap-3 px-4 pt-4">
              <span className="display text-[17px]">Notifications</span>
              <div className="grid grid-cols-2 gap-1 rounded-full bg-white/[0.04] p-1" role="tablist" aria-label="Notification type">
                {(['activity', 'downloads'] as const).map((t) => (
                  <button
                    key={t}
                    type="button"
                    role="tab"
                    aria-selected={tab === t}
                    onClick={() => setTab(t)}
                    className={clsx('flex h-8 items-center justify-center gap-2 rounded-full text-[12.5px] font-medium transition-colors duration-150', tab === t ? 'bg-white/[0.09] text-white' : 'text-steel hover:text-silver')}
                  >
                    {t === 'activity' ? <ImageIcon size={13} /> : <Download size={13} />}
                    {t === 'activity' ? 'Activity' : 'Downloads'}
                  </button>
                ))}
              </div>
            </div>
            <div className="max-h-[440px] overflow-y-auto">{tab === 'activity' ? <Activity onPick={pick} /> : <Downloads />}</div>
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  );
}
