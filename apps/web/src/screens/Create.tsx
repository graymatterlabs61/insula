import { Dialog } from '@base-ui/react/dialog';
import { Tooltip } from '@base-ui/react/tooltip';
import { TIER_COLOR, TIER_ORDER, type Tier } from '@graymatterlabs/core';
import clsx from 'clsx';
import {
  ArrowLeft, ChevronDown, ChevronLeft, ChevronRight, Copy, CornerDownRight, Download, Expand, Layers, Pencil, Plus, Shuffle, Sparkles, Type, X,
} from 'lucide-react';
import type { ComponentType } from 'react';
import { UpscaleIcon, VideoIcon } from '../components/icons.tsx';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { BorderBeam } from 'border-beam';
import { toast } from '../components/rare/Toast.tsx';
import { LoraModal } from '../components/LoraModal.tsx';
import { MicButton, useDictation, VoiceGlow } from '../components/Voice.tsx';
import { MaskCanvas } from '../components/MaskCanvas.tsx';
import { DeleteButton } from '../components/rare/DeleteButton.tsx';
import { GridReveal } from '../components/rare/GridReveal.tsx';
import { ModelSettings, modeProblem, ratioLabel } from '../components/ModelSettings.tsx';
import { UncropFrame } from '../components/UncropFrame.tsx';
import { FitBar, GradeBadge, ProviderLogo } from '../components/ui.tsx';
import { providerOf } from '../lib/providers.ts';
import { fileToDataUrl, fmtSpeed, shortGpu } from '../lib/format.ts';
import { toPngDataUrl } from '../lib/image.ts';
import { useApp } from '../lib/store.ts';
import type { CatalogModel, Job, JobMode, Output } from '../lib/types.ts';

type ImageMode = 'generate' | 'edit' | 'uncrop' | 'upscale';
const IMAGE_MODES: { id: ImageMode; label: string; icon: ComponentType<{ size?: number; strokeWidth?: number }>; hint: string; placeholder: string }[] = [
  { id: 'generate', label: 'Create', icon: Type, hint: 'Describe an image, or start from any example on Discover', placeholder: 'Describe the image you imagine' },
  { id: 'edit', label: 'Edit', icon: Pencil, hint: 'Add an image, then say what to change', placeholder: 'What should change? "Make it night", "remove the cup"' },
  { id: 'uncrop', label: 'Uncrop', icon: Expand, hint: 'Add an image to extend it past its edges', placeholder: 'Describe the wider scene' },
  { id: 'upscale', label: 'Upscale', icon: UpscaleIcon, hint: 'Add an image to upscale and sharpen it', placeholder: 'Describe the picture, to guide the added detail' },
];
const EXAMPLES = ['A lighthouse on a cliff at blue hour, waves below, photograph', 'Isometric tiny bakery at night, warm windows, soft rain', 'Portrait of an old fisherman, Kodak Portra, shallow depth of field'];
const isInstalled = (c: CatalogModel) => Object.values(c.installed ?? {}).some(Boolean);
const runsWell = (c: CatalogModel) => ['best', 'good'].includes(c.grades[c.recommended]?.tier);
// ponytail: "fresh" = created in the last 10 s when the grid renders; good enough to wave in a result that just landed.

function Tip({ label, children }: { label: string; children: React.ReactElement }) {
  return (
    <Tooltip.Root>
      <Tooltip.Trigger render={children} />
      <Tooltip.Portal>
        <Tooltip.Positioner sideOffset={8}>
          <Tooltip.Popup className="popup px-2.5 py-1.5 text-[12px] text-silver">{label}</Tooltip.Popup>
        </Tooltip.Positioner>
      </Tooltip.Portal>
    </Tooltip.Root>
  );
}

/** Best model for a mode: one that can run it, best grade here, installed, starter. Never Unfiltered. */
function bestFor(models: CatalogModel[], mode: JobMode, withImage = false): CatalogModel | undefined {
  const score = (m: CatalogModel) => TIER_ORDER.indexOf(m.grades[m.recommended]?.tier as Tier) * 4 + (isInstalled(m) ? 0 : 2) + (m.manifest.tags?.includes('starter') ? 0 : 1);
  return models.filter((m) => m.manifest.content !== 'unfiltered' && !modeProblem(m.manifest, mode, withImage)).sort((a, b) => score(a) - score(b))[0];
}

/** Edit is one tab for three jobs: a painted mask inpaints, an edit model follows the instruction, any other model restyles. */
function editMode(chosen: CatalogModel | undefined, models: CatalogModel[], masked: boolean): JobMode {
  if (masked) return 'inpaint';
  if (chosen && !modeProblem(chosen.manifest, 'edit')) return 'edit';
  if (chosen && !modeProblem(chosen.manifest, 'transform')) return 'transform';
  return bestFor(models, 'edit') ? 'edit' : 'transform';
}

function Viewer({ list, kind }: { list: Output[]; kind: 'image' | 'video' }) {
  const api = useApp((s) => s.api)!;
  const viewerId = useApp((s) => s.viewerId);
  const i = list.findIndex((o) => o.id === viewerId);
  const o = i >= 0 ? list[i] : null;
  const close = () => useApp.setState({ viewerId: null });
  const step = (d: number) => list[i + d] && useApp.setState({ viewerId: list[i + d].id });
  useEffect(() => {
    if (!o) return;
    const k = (e: KeyboardEvent) => (e.key === 'ArrowLeft' ? step(-1) : e.key === 'ArrowRight' ? step(1) : null);
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  });
  if (!o) return null;
  const r = o.recipe;
  const url = api.fileUrl(o);
  const st = useApp.getState();
  const use = async (mode: ImageMode) => {
    st.setStudio({ initImage: await toPngDataUrl(url), mode, mask: null, uncrop: { left: 0, right: 0, top: 0, bottom: 0 } });
    close();
    st.go('studio');
  };
  const remix = () => {
    const target = r.mode === 'video' ? st.setVideo : st.setStudio;
    target({ prompt: r.prompt, negative: r.negative ?? '', modelId: r.modelId, variantId: r.variantId, width: r.width, height: r.height, steps: r.steps, cfg: r.cfg, seed: -1, mode: r.mode === 'video' ? 'video' : 'generate', loras: (r.loras ?? []).map((l) => ({ ...l, name: l.path.split(/[\\/]/).pop()!.replace(/\.safetensors$/i, '') })) });
    close();
  };
  const remove = async () => {
    await api.deleteOutput(o.id);
    useApp.setState((s) => ({ outputs: s.outputs.filter((x) => x.id !== o.id), viewerId: list[i + 1]?.id ?? list[i - 1]?.id ?? null }));
  };
  const canvas = ['edit', 'transform', 'inpaint', 'uncrop'].includes(r.mode);
  return (
    <Dialog.Root open onOpenChange={(v) => !v && close()}>
      <Dialog.Portal>
        <Dialog.Backdrop className="backdrop" />
        <Dialog.Popup className="dialog grid h-[calc(100vh-48px)] w-[calc(100vw-48px)] grid-cols-[minmax(0,1fr)_320px] overflow-hidden p-0 max-lg:grid-cols-1">
          <div className="relative flex min-h-0 items-center justify-center bg-carbon p-6">
            {o.kind === 'video' ? (
              <video key={o.id} src={url} className="max-h-full max-w-full rounded-[14px]" autoPlay loop muted playsInline controls />
            ) : (
              <img key={o.id} src={url} alt={r.prompt} className="reveal max-h-full max-w-full rounded-[14px] object-contain shadow-[var(--tile-shadow)]" />
            )}
            <button type="button" className="orb orb-quiet absolute left-4 top-1/2 -translate-y-1/2" disabled={i <= 0} onClick={() => step(-1)} aria-label="Previous"><ChevronLeft size={18} /></button>
            <button type="button" className="orb orb-quiet absolute right-4 top-1/2 -translate-y-1/2" disabled={i >= list.length - 1} onClick={() => step(1)} aria-label="Next"><ChevronRight size={18} /></button>
            {canvas ? (
              <div className="absolute left-4 top-4 flex gap-1.5">
                <button type="button" className="chip bg-[var(--glass-strong)]" onClick={close}><ArrowLeft size={12} /> Back to canvas</button>
                <button type="button" className="chip bg-[var(--glass-strong)]" onClick={() => void use(r.mode === 'uncrop' ? 'uncrop' : 'edit')}><CornerDownRight size={12} /> Continue from this</button>
              </div>
            ) : null}
          </div>
          <aside className="flex min-h-0 flex-col gap-5 overflow-y-auto border-l border-white/[0.08] p-5">
            <div className="flex items-center justify-between">
              <Dialog.Title className="micro">{r.mode === 'video' ? 'Video' : 'Image'} · {o.width} x {o.height}</Dialog.Title>
              <Dialog.Close className="btn btn-sm btn-ghost h-8 w-8 p-0" aria-label="Close"><X size={15} /></Dialog.Close>
            </div>
            <div className="flex flex-col gap-2">
              <p className="whitespace-pre-wrap text-[14px] leading-[1.6] text-white">{r.prompt}</p>
              <button type="button" className="btn btn-sm self-start" onClick={() => void navigator.clipboard.writeText(r.prompt).then(() => toast('Prompt copied'))}><Copy size={12} /> Copy prompt</button>
            </div>
            <dl className="tabular grid grid-cols-2 gap-x-3 gap-y-2.5 text-[12px]">
              {[
                ['Model', r.modelName],
                ['Variant', r.variantId],
                ['Seed', String(r.seed)],
                ['Steps', String(r.steps)],
                ['Guidance', String(r.cfg)],
                ['Time', r.seconds ? `${r.seconds.toFixed(1)} s` : 'n/a'],
                ...(r.loras?.length ? [['LoRA', r.loras.map((l) => `${l.path.split(/[\\/]/).pop()} ${l.weight}`).join(', ')]] : []),
              ].map(([k, v]) => (
                <div key={k} className="flex flex-col">
                  <dt className="text-steel">{k}</dt>
                  <dd className="truncate text-silver" title={v}>{v}</dd>
                </div>
              ))}
            </dl>
            <div className="grid grid-cols-2 gap-2">
              <button type="button" className="btn" onClick={remix}><Shuffle size={13} /> Remix</button>
              <a className="btn" href={url} download={`insula-${o.id}.${o.kind === 'video' ? 'webm' : 'png'}`}><Download size={13} /> Download</a>
              {kind === 'image' ? (
                <>
                  <button type="button" className="btn" onClick={() => void use('edit')}><Pencil size={13} /> Edit</button>
                  <button type="button" className="btn" onClick={() => void use('uncrop')}><Expand size={13} /> Uncrop</button>
                  <button type="button" className="btn" onClick={() => void use('upscale')}><UpscaleIcon size={13} /> Upscale</button>
                  <button type="button" className="btn" onClick={async () => (st.setVideo({ initImage: await toPngDataUrl(url) }), close(), st.go('video'))}><VideoIcon size={13} /> Animate</button>
                </>
              ) : null}
            </div>
            <DeleteButton className="mt-auto" onConfirm={() => void remove()} />
          </aside>
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

/** Masonry in reading order: tile i goes to column i % n, so each row runs left to right before the next starts.
 *  Narrow boxes drop columns (150px floor) instead of squeezing tiles. */
function Masonry({ cols, tiles }: { cols: number; tiles: ReactNode[] }) {
  const [width, setWidth] = useState(0);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => setWidth(e.contentRect.width));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const n = width ? Math.max(1, Math.min(cols, Math.floor((width + 14) / 164))) : cols;
  return (
    <div ref={box} className="flex items-start gap-3.5">
      {Array.from({ length: n }, (_, c) => (
        <div key={c} className="flex min-w-0 flex-1 flex-col gap-3.5">
          {tiles.filter((_, i) => i % n === c)}
        </div>
      ))}
    </div>
  );
}

function Grid({ kind, list }: { kind: 'image' | 'video'; list: Output[] }) {
  const api = useApp((s) => s.api)!;
  const jobs = useApp((s) => s.jobs);
  const [cols, setCols] = useState(() => Math.min(5, Number(localStorage.getItem('insula.cols') ?? 5) || 5));
  const st = useApp.getState();
  const catalog = useApp((s) => s.catalog);
  const running = Object.values(jobs).filter((j) => (j.status === 'queued' || j.status === 'running') && (j.input.mode === 'video') === (kind === 'video'));
  const ratio = (j: Job) => (j.input.width ?? 1024) / (j.input.height ?? 1024);
  // The grade's seconds per image paces the grid (all of a batch lands together); 20 s when the model has no grade yet.
  const pace = (j: Job) => {
    const m = catalog.find((c) => c.manifest.id === j.input.modelId);
    return (m?.grades[j.input.variantId ?? m.recommended]?.speed?.value ?? 20) * 1000 * (j.input.batch ?? 1);
  };
  const nth: Record<string, number> = {};
  const caption = (o: Output) => (
    <figcaption className="pointer-events-none absolute inset-x-0 bottom-0 flex flex-col gap-2 rounded-b-[18px] bg-gradient-to-t from-black/80 via-black/35 to-transparent p-3 opacity-0 transition-opacity duration-150 group-hover:opacity-100 group-focus-within:opacity-100">
      <span className="line-clamp-2 text-[12px] text-snow/90">{o.recipe.prompt}</span>
      {kind === 'image' ? (
        <span className="pointer-events-auto flex flex-wrap gap-1.5">
          <button type="button" className="chip chip-photo h-7 px-2.5 text-[11.5px]" onClick={() => void action(o, 'animate')}><VideoIcon size={11} /> Animate</button>
          <button type="button" className="chip chip-photo h-7 px-2.5 text-[11.5px]" onClick={() => void action(o, 'edit')}><Pencil size={11} /> Edit</button>
          <button type="button" className="chip chip-photo h-7 px-2.5 text-[11.5px]" onClick={() => void action(o, 'upscale')}><UpscaleIcon size={11} /> Upscale</button>
        </span>
      ) : null}
    </figcaption>
  );
  const action = async (o: Output, what: 'edit' | 'upscale' | 'animate') => {
    const img = await toPngDataUrl(api.fileUrl(o));
    if (what === 'animate') return (st.setVideo({ initImage: img }), st.go('video'));
    st.setStudio({ initImage: img, mode: what, mask: null });
  };
  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-center justify-between">
        <span className="tabular text-[12px] text-steel">{list.length} {kind === 'video' ? (list.length === 1 ? 'clip' : 'clips') : list.length === 1 ? 'image' : 'images'}</span>
        <label className="flex items-center gap-2 text-[12px] text-steel">
          <Layers size={13} />
          <input type="range" min={2} max={5} step={1} value={cols} onChange={(e) => (setCols(Number(e.target.value)), localStorage.setItem('insula.cols', e.target.value))} aria-label="Columns" className="w-28 accent-[var(--coral)]" />
          <span className="tabular w-3 text-silver">{cols}</span>
        </label>
      </div>
      <Masonry
        cols={cols}
        tiles={[
          // Each slot of a running job is a grid that keeps splitting, with no numbers. The finished picture takes the
          // same key and the same first child, so React keeps that canvas and the grid resolves into the image.
          ...running.flatMap((j) =>
            Array.from({ length: j.input.batch ?? 1 }, (_, i) => (
              <figure key={`${j.id}:${i}`} className="group relative">
                <GridReveal src={null} aspect={ratio(j)} estimatedDuration={pace(j)} className="tile-img rounded-[18px]" />
                <button type="button" className="chip chip-photo absolute right-2 top-2 h-7 px-2.5 text-[11.5px] opacity-0 transition-opacity duration-150 group-hover:opacity-100 focus-visible:opacity-100" onClick={() => void api.cancelJob(j.id)}>Cancel</button>
              </figure>
            )),
          ),
          ...list.map((o) => {
            const job = o.jobId ? jobs[o.jobId] : undefined;
            const view = () => useApp.setState({ viewerId: o.id });
            if (job && o.kind === 'image') {
              const i = (nth[job.id] = (nth[job.id] ?? -1) + 1);
              return (
                <figure key={`${job.id}:${i}`} className="group relative">
                  <GridReveal src={api.fileUrl(o)} alt={o.recipe.prompt} aspect={ratio(job)} className="tile-img rounded-[18px]" />
                  <button type="button" className="absolute inset-0 rounded-[18px]" onClick={view} aria-label={o.recipe.prompt} />
                  {caption(o)}
                </figure>
              );
            }
            return (
              <figure key={o.id} className="group relative">
                <button type="button" className="tile-img w-full" onClick={view} aria-label={o.recipe.prompt}>
                  {o.kind === 'video' ? (
                    <video src={api.fileUrl(o)} className="block w-full" muted loop playsInline onMouseEnter={(e) => void e.currentTarget.play()} onMouseLeave={(e) => e.currentTarget.pause()} />
                  ) : (
                    <img src={api.fileUrl(o)} alt={o.recipe.prompt} className="reveal block w-full" loading="lazy" style={{ aspectRatio: `${o.width} / ${o.height}` }} />
                  )}
                </button>
                {caption(o)}
              </figure>
            );
          }),
        ]}
      />
    </div>
  );
}

type Example = NonNullable<CatalogModel['manifest']['examples']>[number] & { key: string; m: CatalogModel };

/** The Discover wall: outputs made with each model in Insula, with their real recipes. Empty until manifests ship examples. */
function Discover({ models, fallback, onUse }: { models: CatalogModel[]; fallback: ReactNode; onUse: (x: Example) => void }) {
  const [chip, setChip] = useState('all');
  const items = useMemo(() => models.flatMap((m) => (m.manifest.examples ?? []).map((e, i): Example => ({ ...e, key: `${m.manifest.id}:${i}`, m }))), [models]);
  if (!items.length) return fallback;
  const styles = [...new Set(items.map((x) => x.style).filter((s): s is string => !!s))];
  const chips: [string, string][] = [['all', 'All'], ['well', 'Runs well here'], ...styles.map((s): [string, string] => [s, s[0].toUpperCase() + s.slice(1)])];
  const shown = items.filter((x) => chip === 'all' || (chip === 'well' ? runsWell(x.m) : x.style === chip));
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap gap-2" role="toolbar" aria-label="Filter examples">
        {chips.map(([id, label]) => <button key={id} type="button" className="chip" data-on={chip === id} aria-pressed={chip === id} onClick={() => setChip(id)}>{label}</button>)}
      </div>
      <Masonry
        cols={5}
        tiles={shown.map((x) => (
          <figure key={x.key} className="group relative">
            <button type="button" className="tile-img w-full" onClick={() => onUse(x)} aria-label={`Make one like this: ${x.prompt}`}>
              {x.m.manifest.modality === 'video' ? (
                <video src={x.url} aria-label={x.prompt} className="block w-full" style={{ aspectRatio: `${x.width} / ${x.height}` }} muted loop playsInline preload="metadata" onMouseEnter={(e) => void e.currentTarget.play()} onMouseLeave={(e) => e.currentTarget.pause()} />
              ) : (
                <img src={x.url} alt={x.prompt} loading="lazy" className="block w-full" style={{ aspectRatio: `${x.width} / ${x.height}` }} />
              )}
            </button>
            <figcaption className="pointer-events-none absolute inset-x-0 bottom-0 flex flex-col gap-2 rounded-b-[18px] bg-gradient-to-t from-black/80 via-black/35 to-transparent p-3 opacity-0 transition-opacity duration-150 group-hover:opacity-100 group-focus-within:opacity-100">
              <span className="line-clamp-2 text-[12px] text-snow/90">{x.prompt}</span>
              <span className="flex items-center justify-between gap-2">
                <span className="chip chip-photo h-7 px-2.5 text-[11.5px]"><Sparkles size={11} /> Make one like this</span>
                <span className="truncate text-[11px] text-snow/75">{x.m.manifest.name}</span>
              </span>
            </figcaption>
          </figure>
        ))}
      />
    </div>
  );
}

/** First screen: say what runs on this machine and how fast, then hand over a prompt. The grade is the product. */
function Empty({ kind, onPrompt, models, model, g }: { kind: 'image' | 'video'; onPrompt: (s: string) => void; models: CatalogModel[]; model?: CatalogModel; g?: CatalogModel['grades'][string] }) {
  const gpu = useApp((s) => s.hardware?.device?.name);
  const device = gpu ? shortGpu(gpu) : 'this CPU';
  const speed = g ? fmtSpeed(g) : '';
  return (
    <div className="mx-auto flex max-w-[720px] flex-col gap-10 pt-[7vh] max-md:pt-6">
      <div className="flex flex-col gap-4">
        <span className="micro">On {device}</span>
        <h2 className="display text-[clamp(32px,4.4vw,54px)] leading-[1.02]">{kind === 'video' ? 'Put your images in motion.' : 'Your first image is one prompt away.'}</h2>
        {model && g ? (
          <p className="flex flex-wrap items-center gap-x-2.5 gap-y-1.5 text-[15px] leading-[1.55] text-fog">
            <span><span className="text-white">{model.manifest.name}</span> runs here{speed ? <> at <span className="tabular text-white">{speed}</span></> : null}.</span>
            <GradeBadge tier={g.tier} basis={g.basis} />
          </p>
        ) : null}
      </div>
      <div className="flex flex-col gap-3">
        <div className="flex items-baseline justify-between gap-4">
          <span className="micro">{models.length} {kind} models, graded for this machine</span>
          <button type="button" className="text-[12px] text-silver underline decoration-white/25 underline-offset-4 transition-colors duration-150 hover:text-white hover:decoration-white" onClick={() => useApp.getState().go('library')}>Compare in Library</button>
        </div>
        <FitBar models={models} />
      </div>
      {kind === 'image' ? (
        <div className="flex flex-col gap-3">
          <span className="micro">Or start from one of these</span>
          <div className="flex flex-wrap gap-2">
            {EXAMPLES.map((e) => <button key={e} type="button" className="chip h-9 px-3.5" onClick={() => onPrompt(e)}>{e.split(',')[0]}</button>)}
          </div>
        </div>
      ) : null}
    </div>
  );
}

/** Image and Video: the wall fills the screen; the prompt box floats at the bottom. */
export function Create({ kind }: { kind: 'image' | 'video' }) {
  const api = useApp((s) => s.api)!;
  const catalog = useApp((s) => s.catalog);
  const p = useApp((s) => (kind === 'video' ? s.video : s.studio));
  const set = kind === 'video' ? useApp.getState().setVideo : useApp.getState().setStudio;
  const outputs = useApp((s) => s.outputs);
  const jobs = useApp((s) => s.jobs);
  const viewerId = useApp((s) => s.viewerId);
  const tab = useApp((s) => s.wall);
  // 18+ view (header switch). Video stays Normal: its frames cannot be checked yet.
  const adult = useApp((s) => s.adult) && kind === 'image';
  const theme = useApp((s) => s.theme);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [loraOpen, setLoraOpen] = useState(false);
  const [enhancing, setEnhancing] = useState(false);
  const voice = useApp((s) => s.voice);
  const dict = useDictation((t) => {
    const cur = (kind === 'video' ? useApp.getState().video : useApp.getState().studio).prompt;
    set({ prompt: cur.trim() ? `${cur.trimEnd()} ${t}` : t });
  });
  // Video has no mode tabs: a picture in the prompt box makes it image to video, none makes it text to video.
  const i2v = kind === 'video' && !!p.initImage;
  const fileRef = useRef<HTMLInputElement>(null);
  const promptRef = useRef<HTMLDivElement>(null);
  const lastCanvasJob = useRef<string | null>(null);

  // The tab the prompt box shows, and the job that tab runs right now.
  const ui = (p.mode === 'transform' || p.mode === 'inpaint' ? 'edit' : p.mode) as ImageMode;
  const allModels = useMemo(() => catalog.filter((c) => c.manifest.modality === (kind === 'video' ? 'video' : 'image') && c.manifest.status !== 'roadmap'), [catalog, kind]);
  // Normal hides Unfiltered models, so a pick made in 18+ never carries over.
  const models = useMemo(() => (adult ? allModels : allModels.filter((c) => c.manifest.content !== 'unfiltered')), [allModels, adult]);
  const chosen = models.find((m) => m.manifest.id === p.modelId);
  const mode: JobMode = kind === 'video' ? 'video' : ui === 'edit' ? editMode(chosen, models, !!p.mask && !!p.initImage) : ui;
  // A model that cannot take the picture (or needs one) gives way to the best one that can; the user's pick comes back when it fits again.
  const model = chosen && !modeProblem(chosen.manifest, mode, i2v) ? chosen : bestFor(models, mode, i2v);
  const vid = model && p.variantId && model.grades[p.variantId] ? p.variantId : model?.recommended;
  const g = model && vid ? model.grades[vid] : undefined;
  const d = model?.manifest.sd?.defaults;
  // Each view shows its own creations: 18+ ones never appear in Normal.
  const list = useMemo(() => outputs.filter((o) => (o.kind === 'video') === (kind === 'video') && !!o.recipe.adult === adult), [outputs, kind, adult]);
  const canvasJob = kind === 'image' && (mode === 'inpaint' || mode === 'uncrop');
  const showCanvas = kind === 'image' && !!p.initImage && (ui === 'edit' || ui === 'uncrop');
  const needsImage = kind === 'image' && ui !== 'generate';
  const busy = Object.values(jobs).some((j) => (j.status === 'queued' || j.status === 'running') && (j.input.mode === 'video') === (kind === 'video'));
  const missing = model && !isInstalled(model);

  // After an edit or uncrop finishes, open its result so "Back to canvas" and "Continue from this" are right there.
  useEffect(() => {
    const id = lastCanvasJob.current;
    if (!id) return;
    const done = outputs.find((o) => o.jobId === id);
    if (done) {
      lastCanvasJob.current = null;
      useApp.setState({ viewerId: done.id });
    }
  }, [outputs]);

  const pickImage = async (f?: File | null) => {
    if (f && f.type.startsWith('image/')) {
      set({ initImage: await fileToDataUrl(f), mask: null });
    }
  };

  const pickMode = (id: ImageMode) => {
    // Opening Edit with a model that cannot follow instructions: switch to an edit model already on this PC, if one runs well.
    const editor = id === 'edit' && (!chosen || modeProblem(chosen.manifest, 'edit')) ? models.find((m) => !modeProblem(m.manifest, 'edit') && isInstalled(m) && runsWell(m) && m.manifest.content !== 'unfiltered') : undefined;
    set({ mode: id, ...(editor ? { modelId: editor.manifest.id, variantId: editor.recommended } : {}) });
  };

  const fromExample = (x: Example) => {
    set({ mode: kind === 'video' ? 'video' : 'generate', prompt: x.prompt, negative: x.negative ?? '', modelId: x.m.manifest.id, variantId: x.variant ?? x.m.recommended, width: x.width, height: x.height, steps: x.steps, cfg: x.cfg, seed: x.seed, initImage: null, mask: null, loras: [] });
    promptRef.current?.querySelector('textarea')?.focus();
  };

  const submit = async () => {
    if (!model || !p.prompt.trim()) return;
    if (needsImage && !p.initImage) return void toast.error('Add a picture first.');
    try {
      const init = canvasJob && p.initImage ? await toPngDataUrl(p.initImage) : p.initImage;
      const job = await api.submitJob({
        mode, modelId: model.manifest.id, variantId: vid,
        prompt: p.prompt.trim(), negative: p.negative || undefined,
        width: canvasJob ? undefined : (p.width ?? d?.width), height: canvasJob ? undefined : (p.height ?? d?.height),
        steps: p.steps ?? undefined, cfg: p.cfg ?? undefined, seed: p.seed, batch: kind === 'image' ? p.batch : undefined,
        strength: canvasJob ? undefined : mode === 'upscale' ? 1 - p.strength * 0.7 : p.strength,
        initImage: needsImage || i2v ? (init ?? undefined) : undefined, frames: kind === 'video' ? p.frames : undefined,
        mask: mode === 'inpaint' ? (p.mask ?? undefined) : undefined,
        uncrop: mode === 'uncrop' ? p.uncrop : undefined,
        loras: p.loras.length ? p.loras.map((l) => ({ path: l.path, weight: l.weight })) : undefined,
        adult,
      });
      if (showCanvas) lastCanvasJob.current = job.id;
      useApp.setState((s) => ({ jobs: { ...s.jobs, [job.id]: job }, activeJobId: job.id, wall: 'mine' }));
      toast.loading(kind === 'video' ? 'Making your video' : 'Generating', { id: job.id, description: p.prompt.trim().slice(0, 90) });
    } catch (e) {
      toast.error((e as Error).message);
    }
  };

  const enhance = async () => {
    if (!p.prompt.trim()) return;
    setEnhancing(true);
    try {
      set({ prompt: await api.enhance(p.prompt) });
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setEnhancing(false);
    }
  };

  const tier = g?.tier as Tier | undefined;
  const empty = <Empty kind={kind} onPrompt={(s) => set({ prompt: s })} models={models} model={model} g={g} />;

  return (
    <div className="relative flex h-full flex-col">
      <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-[230px] pt-1 max-md:px-4">
        {showCanvas ? (
          <div className="h-[calc(100vh-340px)] min-h-[320px]">
            {ui === 'edit' ? <MaskCanvas image={p.initImage!} mask={p.mask} onMask={(mask) => set({ mask })} /> : <UncropFrame image={p.initImage!} ext={p.uncrop} onExt={(uncrop) => set({ uncrop })} />}
          </div>
        ) : tab === 'discover' ? (
          <Discover models={models} fallback={empty} onUse={fromExample} />
        ) : list.length || busy ? (
          <Grid kind={kind} list={list} />
        ) : (
          empty
        )}
      </div>

      <div className="pointer-events-none absolute inset-x-0 bottom-0 flex justify-center px-5 pb-5 pt-14">
        <BorderBeam active={busy} colorVariant="sunset" theme={theme} className="pointer-events-auto w-full max-w-[940px] rounded-[24px]">
        <VoiceGlow d={dict}>
        <div
          ref={promptRef}
          className="glass pointer-events-auto flex bg-[var(--glass-strong)] w-full max-w-[940px] flex-col gap-3 rounded-[24px] p-3"
          onDragOver={(e) => e.preventDefault()}
          onDrop={(e) => {
            e.preventDefault();
            void pickImage(e.dataTransfer.files?.[0]);
          }}
        >
          <div className="flex items-start gap-3">
            <Tip label={p.initImage ? 'Replace picture' : kind === 'video' ? 'Start from a picture (optional)' : 'Add a picture'}>
              <button type="button" className={clsx('relative grid h-11 w-11 flex-none place-items-center overflow-hidden border text-silver transition-colors duration-150 hover:bg-white/[0.08] hover:text-white', p.initImage ? 'rounded-[12px] border-white/20' : 'rounded-full border-white/[0.12] bg-white/[0.04]')} onClick={() => fileRef.current?.click()} aria-label="Add an input image">
                {p.initImage ? <img src={p.initImage} alt="" className="absolute inset-0 h-full w-full object-cover" /> : <Plus size={18} />}
              </button>
            </Tip>
            {p.initImage ? (
              <button type="button" className="btn btn-sm btn-ghost -ml-2 h-6 w-6 p-0" aria-label="Remove image" onClick={() => set({ initImage: null, mask: null })}><X size={12} /></button>
            ) : null}
            <div className="flex min-w-0 flex-1 flex-col gap-2">
              {p.loras.length ? (
                <div className="flex flex-wrap gap-1.5">
                  {p.loras.map((l) => (
                    <span key={l.path} className="chip h-7 gap-1.5 px-2.5 text-[12px]">
                      <button type="button" onClick={() => setLoraOpen(true)} className="max-w-[160px] truncate">{l.name} <span className="tabular text-steel">{l.weight.toFixed(1)}</span></button>
                      <button type="button" aria-label={`Remove ${l.name}`} onClick={() => set({ loras: p.loras.filter((x) => x.path !== l.path) })}><X size={11} /></button>
                    </span>
                  ))}
                </div>
              ) : null}
              <textarea
                // Grows with wrapped text up to 5 lines (1.5em line-height x 5 + py-2.5), then scrolls.
                // ponytail: field-sizing is Chromium-only; elsewhere `rows` still grows on newlines.
                className="max-h-[calc(7.5em+20px)] min-h-[44px] w-full resize-none overflow-y-auto bg-transparent py-2.5 text-[15px] leading-[1.5] text-white outline-none [field-sizing:content] placeholder:text-ash"
                rows={Math.min(5, Math.max(1, p.prompt.split('\n').length))}
                value={p.prompt}
                onChange={(e) => set({ prompt: e.target.value })}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
                    e.preventDefault();
                    void submit();
                  }
                }}
                placeholder={kind === 'video' ? (i2v ? 'How should it move? "She turns and smiles, hair in the wind"' : 'A paper boat drifting down a rain-soaked street, camera tracking low') : mode === 'inpaint' ? 'What goes in the painted area?' : IMAGE_MODES.find((m) => m.id === ui)!.placeholder}
                aria-label="Prompt"
              />
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {kind === 'image' ? (
              <div className="modes" role="tablist" aria-label="Mode">
                {IMAGE_MODES.map((m) => {
                  const Icon = m.icon;
                  return (
                    <Tip key={m.id} label={m.hint}>
                      <button type="button" role="tab" className="mode" aria-selected={ui === m.id} aria-label={m.label} onClick={() => pickMode(m.id)}>
                        <Icon size={15} strokeWidth={1.8} />
                        <span>{m.label}</span>
                      </button>
                    </Tip>
                  );
                })}
              </div>
            ) : null}

            <button type="button" className="chip h-9 pl-1.5" onClick={() => setSettingsOpen(true)} aria-label="Model">
              {model ? <ProviderLogo p={providerOf(model)} size={26} /> : null}
              {tier ? <span className="h-1.5 w-1.5 rounded-full" style={{ background: TIER_COLOR[tier] }} /> : null}
              <span className="max-w-[200px] truncate text-white">{model?.manifest.name ?? 'Choose a model'}</span>
              {!canvasJob && model ? <span className="tabular text-steel">/ {ratioLabel(p.width ?? d?.width ?? 1024, p.height ?? d?.height ?? 1024)}</span> : null}
              <ChevronDown size={13} className="opacity-60" />
            </button>
            {model?.manifest.modality === 'image' || model?.manifest.modality === 'video' ? (
              <button type="button" className="chip h-9" onClick={() => setLoraOpen(true)} aria-label="Add LoRA">
                <Layers size={13} /> LoRA {p.loras.length ? <span className="badge">{p.loras.length}</span> : null}
              </button>
            ) : null}
            <Tip label="Improve the prompt with your local chat model">
              <button type="button" className="chip h-9 w-9 justify-center p-0" onClick={() => void enhance()} disabled={enhancing || !p.prompt.trim()} aria-label="Enhance prompt">
                <Sparkles size={14} className={enhancing ? 'animate-pulse' : undefined} />
              </button>
            </Tip>

            <span className="ml-auto flex items-center gap-3">
              {g && !missing ? <span className="tabular hidden text-[12px] text-steel sm:inline">{fmtSpeed(g)}</span> : null}
              {voice ? <MicButton d={dict} /> : null}
              {missing ? (
                <button type="button" className="btn btn-primary h-10" onClick={() => void api.startDownload(model!.manifest.id, vid!).then(() => toast(`Downloading ${model!.manifest.name}. Progress is under the bell.`)).catch((e) => toast.error((e as Error).message))}>
                  <Download size={14} /> Download model
                </button>
              ) : (
                <button type="button" className="btn btn-primary h-10 px-5" onClick={() => void submit()} disabled={!p.prompt.trim() || !model} aria-label="Generate" title="Ctrl/Cmd + Enter">
                  Generate
                </button>
              )}
            </span>
          </div>
        </div>
        </VoiceGlow>
        </BorderBeam>
      </div>

      <input ref={fileRef} type="file" accept="image/*" hidden onChange={(e) => void pickImage(e.target.files?.[0])} />
      <ModelSettings kind={kind} p={p} set={set} models={allModels} model={model} jobMode={mode} open={settingsOpen} onOpenChange={setSettingsOpen} anchor={promptRef} />
      <LoraModal p={p} set={set} model={model?.manifest} open={loraOpen} onOpenChange={setLoraOpen} />
      {viewerId ? <Viewer list={list} kind={kind} /> : null}
    </div>
  );
}

