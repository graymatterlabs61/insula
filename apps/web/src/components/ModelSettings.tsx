import { Popover } from '@base-ui/react/popover';
import { loraCompatible, MODEL_LORA_FAMILY, TIER_COLOR, TIER_ORDER, type Tier } from '@graymatterlabs/core';
import clsx from 'clsx';
import { Check, ChevronDown, Dice5, Download, LayoutGrid, List, Search, X } from 'lucide-react';
import { useMemo, useState, type RefObject } from 'react';
import { toast } from './rare/Toast.tsx';
import { fmtNeed, fmtSpeed } from '../lib/format.ts';
import { useApp, type StudioParams } from '../lib/store.ts';
import type { CatalogModel, JobMode, LoraEntry } from '../lib/types.ts';
import { providerOf } from '../lib/providers.ts';
import { MAX as LORA_MAX, mb, useLoras } from './LoraModal.tsx';
import { FromBadge, GradeBadge, ProviderLogo, SliderField, Switch } from './ui.tsx';

const RATIOS: [string, number][] = [['1:1', 1], ['4:5', 4 / 5], ['3:4', 3 / 4], ['2:3', 2 / 3], ['9:16', 9 / 16], ['5:4', 5 / 4], ['4:3', 4 / 3], ['3:2', 3 / 2], ['16:9', 16 / 9], ['21:9', 21 / 9]];

/** Width and height for a ratio at the model's default pixel count, in multiples of 64. */
export function sizeFor(m: CatalogModel['manifest'], ratio: number): { w: number; h: number } {
  const d = m.sd?.defaults;
  const area = (d?.width ?? 1024) * (d?.height ?? 1024);
  const r64 = (n: number) => Math.max(256, Math.round(n / 64) * 64);
  const w = r64(Math.sqrt(area * ratio));
  return { w, h: r64(w / ratio) };
}

export function ratioLabel(w: number, h: number): string {
  const r = w / h;
  return RATIOS.reduce((best, x) => (Math.abs(x[1] - r) < Math.abs(best[1] - r) ? x : best))[0];
}

/** Why a model cannot run the chosen mode, or null when it can. Video: a picture in the prompt box makes it image to video. */
export function modeProblem(m: CatalogModel['manifest'], mode: JobMode, withImage = false): string | null {
  const edit = m.tasks.includes('edit' as never);
  const gen = m.tasks.includes('t2i' as never) || m.tasks.includes('i2i' as never);
  if (mode === 'video') {
    if (m.modality !== 'video') return 'Not a video model';
    if (withImage) return m.tasks.includes('i2v' as never) ? null : 'Text to video only. Remove the picture to use it.';
    return m.tasks.includes('t2v' as never) ? null : 'Needs a starting picture. Add one with +.';
  }
  if (mode === 'edit') return edit ? null : 'Not an edit model. Pick Qwen Image Edit or FLUX.1 Kontext.';
  if (!gen) return edit ? 'Edit-only model. Switch to Edit.' : 'Cannot make images';
  return null;
}

const isInstalled = (c: CatalogModel) => Object.values(c.installed ?? {}).some(Boolean);
const gb = (b: number) => `${(b / 1e9).toFixed(b >= 1e10 ? 0 : 1)} GB`;

export function ModelSettings({
  kind, p, set, models, model, open, onOpenChange, anchor, jobMode,
}: {
  kind: 'image' | 'video';
  p: StudioParams;
  /** The mode the job will actually run in. Edit resolves to edit, transform or inpaint by model and mask. */
  jobMode?: JobMode;
  set: (x: Partial<StudioParams>) => void;
  models: CatalogModel[];
  model: CatalogModel | undefined;
  open: boolean;
  onOpenChange: (v: boolean) => void;
  /** The prompt box: the panel sits right above it at the same width. */
  anchor: RefObject<HTMLElement | null>;
}) {
  const api = useApp((s) => s.api)!;
  const settings = useApp((s) => s.settings);
  const downloads = useApp((s) => s.downloads);
  const [q, setQ] = useState('');
  const [runsWell, setRunsWell] = useState(false);
  const [maker, setMaker] = useState<string | null>(null);
  const [view, setView] = useState<'grid' | 'list'>(() => (localStorage.getItem('insula.modelView') === 'list' ? 'list' : 'grid'));
  const mode: JobMode = kind === 'video' ? 'video' : (jobMode ?? p.mode);
  // Edit takes an edit model or any image model (that one restyles the picture instead).
  const problemOf = (m: CatalogModel) => (kind === 'image' && p.mode === 'edit' ? modeProblem(m.manifest, 'edit') && modeProblem(m.manifest, 'transform') : modeProblem(m.manifest, mode, !!p.initImage));
  // Unfiltered models show only in the 18+ view of Image. Video never: its frames cannot be checked yet.
  const adultView = useApp((s) => s.adult) && kind === 'image';
  const showUnfiltered = !!settings?.showUnfiltered && adultView;
  const hidden = models.filter((m) => m.manifest.content === 'unfiltered' && !showUnfiltered).length;
  const makers = useMemo(() => [...new Map(models.map((m) => [providerOf(m).id, providerOf(m)])).values()].sort((a, b) => a.label.localeCompare(b.label)), [models]);

  const list = useMemo(() => {
    const t = q.trim().toLowerCase();
    return models
      .filter((m) => showUnfiltered || m.manifest.content !== 'unfiltered')
      .filter((m) => !t || `${m.manifest.name} ${m.manifest.publisher} ${providerOf(m).label} ${m.manifest.description ?? ''}`.toLowerCase().includes(t))
      .filter((m) => !maker || providerOf(m).id === maker)
      .filter((m) => !runsWell || ['best', 'good'].includes(m.grades[m.recommended].tier))
      .map((m) => ({ m, problem: problemOf(m), tier: m.grades[m.recommended].tier as Tier, here: isInstalled(m) }))
      .sort((a, b) => Number(!!a.problem) - Number(!!b.problem) || TIER_ORDER.indexOf(a.tier) - TIER_ORDER.indexOf(b.tier) || a.m.manifest.name.localeCompare(b.m.manifest.name));
    // problemOf reads only kind, p.mode and mode.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [models, q, maker, runsWell, mode, p.mode, kind, showUnfiltered]);
  const groups = [
    { title: 'On this PC', items: list.filter((x) => x.here) },
    { title: 'Available to download', items: list.filter((x) => !x.here) },
  ].filter((x) => x.items.length);
  const setViewSaved = (v: 'grid' | 'list') => (setView(v), localStorage.setItem('insula.modelView', v));
  const allLoras = useLoras();
  const [loraOn, setLoraOn] = useState(false);
  // LoRAs made for this model's family. Wan LoRAs grade as "fit unknown" (2.1 vs 2.2), so a family match is enough here.
  const works = (l: LoraEntry, arch: string | undefined) => loraCompatible(l.arch, arch) === true || (!!l.arch && l.arch === MODEL_LORA_FAMILY[arch ?? '']);
  const pick = (c: CatalogModel) =>
    set({
      modelId: c.manifest.id, variantId: c.recommended, steps: null, cfg: null, width: null, height: null,
      // Drop LoRAs the new model cannot use, so a hidden selection never rides along.
      loras: p.loras.filter((x) => {
        const e = allLoras?.find((l) => l.path === x.path);
        return !e || loraCompatible(e.arch, c.manifest.arch) !== false;
      }),
    });

  const download = async (c: CatalogModel) => {
    try {
      await api.startDownload(c.manifest.id, c.recommended);
      toast(`Downloading ${c.manifest.name}. Progress is under the bell.`);
    } catch (e) {
      toast.error((e as Error).message);
    }
  };

  const m = model?.manifest;
  const vid = model && p.variantId && model.grades[p.variantId] ? p.variantId : model?.recommended;
  const g = model && vid ? model.grades[vid] : undefined;
  const d = m?.sd?.defaults;
  const w = p.width ?? d?.width ?? 1024;
  const h = p.height ?? d?.height ?? 1024;
  const canvasMode = mode === 'inpaint' || mode === 'uncrop';
  // One row per LoRA: ComfyUI Desktop often holds the same file in two loras folders.
  // The selected copy wins, so its checkbox shows as on.
  const fits: LoraEntry[] = [];
  for (const l of m ? (allLoras ?? []).filter((x) => works(x, m.arch)) : []) {
    const i = fits.findIndex((x) => x.name === l.name && x.sizeBytes === l.sizeBytes);
    if (i < 0) fits.push(l);
    else if (p.loras.some((x) => x.path === l.path)) fits[i] = l;
  }
  const loraShown = loraOn || p.loras.length > 0;
  const toggleLora = (l: LoraEntry) => {
    if (p.loras.some((x) => x.path === l.path)) set({ loras: p.loras.filter((x) => x.path !== l.path) });
    else if (p.loras.length < LORA_MAX) set({ loras: [...p.loras, { path: l.path, name: l.name, weight: 0.8 }] });
  };
  const addTrigger = (t: string) => {
    if (!p.prompt.toLowerCase().includes(t.toLowerCase())) set({ prompt: p.prompt.trim() ? `${p.prompt.trim()}, ${t}` : t });
  };

  return (
    <Popover.Root open={open} onOpenChange={(v) => onOpenChange(v)}>
      <Popover.Portal>
        <Popover.Positioner anchor={anchor} side="top" sideOffset={10} collisionPadding={12} className="z-40">
        <Popover.Popup className="popup flex w-[var(--anchor-width)] flex-col overflow-hidden rounded-[22px] p-0" style={{ height: 'min(560px, var(--available-height))' }}>
          <div className="flex items-center justify-between border-b border-white/[0.06] py-2.5 pl-5 pr-3">
            <Popover.Title className="text-[14px] font-medium text-white">Model and settings</Popover.Title>
            <div className="flex items-center gap-1.5">
              <Popover.Close className="btn btn-primary btn-sm h-8">Done</Popover.Close>
              <Popover.Close className="btn btn-sm btn-ghost h-8 w-8 p-0" aria-label="Close"><X size={15} /></Popover.Close>
            </div>
          </div>
          <div className="grid min-h-0 flex-1 grid-cols-[minmax(0,1fr)_300px] max-md:grid-cols-1">
            <section className="flex min-h-0 flex-col gap-2.5 border-r border-white/[0.06] p-3" aria-label="Models">
              <div className="flex flex-wrap items-center gap-2">
                <label className="flex min-w-[140px] flex-1 items-center gap-2 rounded-full border border-white/[0.08] bg-white/[0.02] px-3">
                  <Search size={14} className="text-steel" />
                  <input className="h-9 w-full bg-transparent text-[13px] outline-none placeholder:text-ash" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search models" aria-label="Search models" />
                </label>
                <Popover.Root>
                  <Popover.Trigger className="chip h-9 px-3" aria-label="Filter by provider">
                    {maker ? makers.find((x) => x.id === maker)?.label : 'Providers'} <ChevronDown size={13} />
                  </Popover.Trigger>
                  <Popover.Portal>
                    <Popover.Positioner sideOffset={8} align="start" collisionPadding={12} className="z-50">
                      <Popover.Popup className="popup flex max-h-[360px] w-[240px] flex-col overflow-y-auto p-1.5">
                        {[null, ...makers].map((x) => (
                          <Popover.Close key={x?.id ?? 'all'} className={clsx('flex h-10 items-center gap-2.5 rounded-[10px] px-2.5 text-left text-[13px] hover:bg-white/[0.06]', maker === (x?.id ?? null) ? 'text-white' : 'text-silver')} onClick={() => setMaker(x?.id ?? null)}>
                            {x ? <ProviderLogo p={x} size={26} /> : <span className="w-[26px]" />}
                            <span className="flex-1 truncate">{x?.label ?? 'All providers'}</span>
                            {maker === (x?.id ?? null) ? <Check size={13} /> : null}
                          </Popover.Close>
                        ))}
                      </Popover.Popup>
                    </Popover.Positioner>
                  </Popover.Portal>
                </Popover.Root>
                <button type="button" className="chip h-9 px-3" data-on={runsWell} onClick={() => setRunsWell(!runsWell)}>Runs well here</button>
                <div className="flex items-center rounded-full bg-white/[0.04] p-1" role="radiogroup" aria-label="Model view">
                  {([['grid', LayoutGrid], ['list', List]] as const).map(([v, Icon]) => (
                    <button key={v} type="button" role="radio" aria-checked={view === v} aria-label={v === 'grid' ? 'Grid view' : 'List view'} onClick={() => setViewSaved(v)} className={clsx('grid h-7 w-7 place-items-center rounded-full transition-colors duration-150', view === v ? 'bg-white/[0.1] text-white' : 'text-steel hover:text-silver')}>
                      <Icon size={14} />
                    </button>
                  ))}
                </div>
              </div>
              <div className="-mx-1 flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-1 pb-2">
                {groups.map((grp) => (
                  <div key={grp.title} className="flex flex-col gap-2">
                    <span className="micro px-1">{grp.title} <span className="tabular text-ash">{grp.items.length}</span></span>
                    <div className={view === 'grid' ? 'grid grid-cols-[repeat(auto-fill,minmax(168px,1fr))] gap-2' : 'flex flex-col gap-1'}>
                      {grp.items.map(({ m: c, problem, tier }) => {
                        const on = model?.manifest.id === c.manifest.id;
                        const dl = Object.values(downloads).find((x) => x.modelId === c.manifest.id && (x.status === 'running' || x.status === 'queued'));
                        const prov = providerOf(c);
                        const badges = (
                          <>
                            {c.local ? <FromBadge app={c.local.app} /> : null}
                            {c.manifest.content === 'unfiltered' ? <span className="badge">Unfiltered</span> : null}
                            {c.manifest.license.commercial_use === 'no' ? <span className="badge">Non-commercial</span> : null}
                            <GradeBadge tier={tier} basis={c.grades[c.recommended].basis} />
                          </>
                        );
                        const get = !isInstalled(c) && !problem ? (
                          dl ? (
                            <span className="tabular flex-none text-[11px] text-steel">{dl.total ? Math.round((dl.received / dl.total) * 100) : 0}%</span>
                          ) : (
                            <button type="button" className="btn btn-sm flex-none" onClick={() => void download(c)} aria-label={`Download ${c.manifest.name}`}>
                              <Download size={12} /> {gb(c.sizes[c.recommended] ?? 0)}
                            </button>
                          )
                        ) : null;
                        const label = `${c.manifest.name}${problem ? `, ${problem}` : ''}`;
                        return view === 'grid' ? (
                          <div key={c.manifest.id} className={clsx('relative flex flex-col gap-2 rounded-[14px] border p-2.5 transition-colors duration-150', on ? 'border-white/30 bg-white/[0.06]' : 'border-white/[0.06] bg-white/[0.015] hover:bg-white/[0.04]', problem && 'opacity-50')}>
                            <button type="button" className="flex flex-col items-start gap-2 text-left disabled:cursor-not-allowed" disabled={!!problem} aria-label={label} onClick={() => pick(c)}>
                              <span className="flex w-full items-center gap-2">
                                <ProviderLogo p={prov} size={32} />
                                <span className="flex min-w-0 flex-col">
                                  <span className="flex items-center gap-1.5 truncate text-[13px] text-white">
                                    <span className="h-1.5 w-1.5 flex-none rounded-full" style={{ background: TIER_COLOR[tier] }} aria-hidden />
                                    <span className="truncate">{c.manifest.name}</span>
                                    {on ? <Check size={13} className="flex-none" /> : null}
                                  </span>
                                  <span className="truncate text-[11.5px] text-steel">{prov.label}</span>
                                </span>
                              </span>
                              <span className="line-clamp-1 text-[11.5px] leading-[1.45] text-steel">{problem ?? c.manifest.description ?? c.manifest.publisher}</span>
                            </button>
                            <span className="flex flex-wrap items-center gap-1.5">{badges}<span className="ml-auto">{get}</span></span>
                          </div>
                        ) : (
                          <div key={c.manifest.id} className={clsx('flex items-center gap-2.5 rounded-[12px] border px-2 py-1.5 transition-colors duration-150', on ? 'border-white/30 bg-white/[0.06]' : 'border-transparent hover:bg-white/[0.035]', problem && 'opacity-50')}>
                            <button type="button" className="flex min-w-0 flex-1 items-center gap-2.5 text-left disabled:cursor-not-allowed" disabled={!!problem} aria-label={label} onClick={() => pick(c)}>
                              <ProviderLogo p={prov} size={32} />
                              <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                                <span className="flex items-center gap-2">
                                  <span className="truncate text-[13px] text-white">{c.manifest.name}</span>
                                  {on ? <Check size={13} className="flex-none" /> : null}
                                  <span className="ml-auto flex flex-none items-center gap-1.5">{badges}</span>
                                </span>
                                <span className="truncate text-[12px] text-steel">{problem ?? c.manifest.description ?? c.manifest.publisher}</span>
                              </span>
                            </button>
                            {get}
                          </div>
                        );
                      })}
                    </div>
                  </div>
                ))}
                {list.length === 0 ? <p className="px-2 py-6 text-center text-[13px] text-steel">No models match.</p> : null}
                {hidden ? (
                  <button type="button" className="mt-2 w-full px-2 text-left text-[12px] text-ash hover:text-silver" onClick={() => (onOpenChange(false), useApp.getState().go('settings'))}>
                    {hidden} Unfiltered {hidden === 1 ? 'model is' : 'models are'} hidden. {!settings?.showUnfiltered ? 'Show them in Settings.' : kind === 'video' ? 'Insula cannot check video frames yet.' : 'Switch to 18+ at the top to see them.'}
                  </button>
                ) : null}
              </div>
            </section>

            <section className="flex min-h-0 flex-col gap-4 overflow-y-auto p-4" aria-label="Settings">
              {m && g ? (
                <div className="card flex flex-col gap-2 p-3">
                  <div className="flex items-center justify-between gap-2">
                    <span className="truncate text-[14px] font-medium text-white">{m.name}</span>
                    <GradeBadge tier={g.tier} basis={g.basis} />
                  </div>
                  <div className="tabular grid grid-cols-2 gap-2 text-[12px]">
                    <div className="flex flex-col"><span className="text-steel">Memory</span><span>{fmtNeed(g)}</span></div>
                    <div className="flex flex-col"><span className="text-steel">Speed</span><span>{fmtSpeed(g) ?? 'n/a'}</span></div>
                  </div>
                  <p className="text-[12px] leading-[1.5] text-fog">{g.reason}</p>
                  {m.variants.length > 1 ? (
                    <div className="flex flex-wrap gap-1.5" role="radiogroup" aria-label="Quality variant">
                      {m.variants.map((v) => (
                        <button key={v.id} type="button" role="radio" aria-checked={vid === v.id} className="chip" data-on={vid === v.id} onClick={() => set({ variantId: v.id })}>
                          <span className="h-1.5 w-1.5 rounded-full" style={{ background: TIER_COLOR[model!.grades[v.id].tier as Tier] }} />
                          {v.label ?? v.id}
                        </button>
                      ))}
                    </div>
                  ) : null}
                </div>
              ) : (
                <p className="text-[13px] text-steel">Pick a model on the left.</p>
              )}

              {m && fits.length ? (
                <div className="flex flex-col gap-2">
                  <div className="flex items-center justify-between">
                    <span className="micro">LoRA <span className="tabular text-ash">{p.loras.length ? `${p.loras.length} on` : `${fits.length} fit`}</span></span>
                    <Switch checked={loraShown} onChange={(v) => (setLoraOn(v), !v && set({ loras: [] }))} label="Use LoRA" />
                  </div>
                  {loraShown ? (
                    <div className="flex max-h-[240px] flex-col gap-1 overflow-y-auto" role="group" aria-label="LoRAs for this model">
                      {fits.map((l) => {
                        const sel = p.loras.find((x) => x.path === l.path);
                        return (
                          <div key={l.path} className={clsx('flex flex-col gap-2 rounded-[12px] border px-2.5 py-2 transition-colors duration-150', sel ? 'border-white/25 bg-white/[0.05]' : 'border-white/[0.06] hover:bg-white/[0.03]')}>
                            <button type="button" role="checkbox" aria-checked={!!sel} disabled={!sel && p.loras.length >= LORA_MAX} className="flex items-center gap-2.5 text-left disabled:opacity-40" onClick={() => toggleLora(l)}>
                              <span className={clsx('grid h-4 w-4 flex-none place-items-center rounded-[5px] border', sel ? 'border-[var(--on-bg)] bg-[var(--on-bg)] text-[var(--on-fg)]' : 'border-white/30')}>{sel ? <Check size={11} strokeWidth={3} /> : null}</span>
                              <span className="min-w-0 flex-1 truncate text-[13px] text-white">{l.name}</span>
                              <span className="tabular flex-none text-[11px] text-steel">{mb(l.sizeBytes)}</span>
                            </button>
                            {sel ? (
                              <>
                                <SliderField label="Weight" value={sel.weight} min={-2} max={2} step={0.05} onChange={(v) => set({ loras: p.loras.map((x) => (x.path === l.path ? { ...x, weight: v } : x)) })} format={(v) => v.toFixed(2)} />
                                {l.triggers.length ? (
                                  <div className="flex flex-wrap gap-1.5">
                                    {l.triggers.slice(0, 3).map((t) => <button key={t} type="button" className="chip h-6 px-2 text-[11px]" onClick={() => addTrigger(t)} title="Add to prompt">+ {t}</button>)}
                                  </div>
                                ) : null}
                              </>
                            ) : null}
                          </div>
                        );
                      })}
                    </div>
                  ) : null}
                </div>
              ) : null}

              {m && !canvasMode && mode !== 'upscale' ? (
                <div className="flex flex-col gap-2">
                  <span className="micro">Aspect ratio</span>
                  <div className="grid grid-cols-5 gap-1.5" role="radiogroup" aria-label="Aspect ratio">
                    {RATIOS.map(([label, r]) => {
                      const sz = sizeFor(m, r);
                      const on = ratioLabel(w, h) === label;
                      return (
                        <button key={label} type="button" role="radio" aria-checked={on} className={clsx('flex h-11 flex-col items-center justify-center gap-0.5 rounded-[10px] border text-[12px] transition-colors duration-150', on ? 'border-white/40 bg-white/[0.08] text-white' : 'border-white/[0.08] text-silver hover:bg-white/[0.04]')} onClick={() => set({ width: sz.w, height: sz.h })}>
                          <span className="block border border-current" style={{ width: Math.round(12 * Math.min(1, r)), height: Math.round(12 * Math.min(1, 1 / r)) }} aria-hidden />
                          {label}
                        </button>
                      );
                    })}
                  </div>
                  <span className="tabular text-[11.5px] text-ash">{w} x {h} px</span>
                </div>
              ) : null}

              <div className="flex flex-col gap-4">
                {kind === 'image' ? <SliderField label="Variations" value={p.batch} min={1} max={4} onChange={(v) => set({ batch: v })} /> : null}
                {kind === 'video' ? <SliderField label="Frames" value={p.frames} min={9} max={121} step={4} onChange={(v) => set({ frames: v })} format={(v) => `${v} (${(v / (d?.fps ?? 16)).toFixed(1)} s)`} /> : null}
                <SliderField label="Steps" value={p.steps ?? d?.steps ?? 20} min={1} max={60} onChange={(v) => set({ steps: v })} />
                <SliderField label="Guidance" value={p.cfg ?? d?.cfg ?? 1} min={0} max={12} step={0.5} onChange={(v) => set({ cfg: v })} format={(v) => v.toFixed(1)} />
                {mode === 'transform' || mode === 'upscale' ? (
                  <SliderField label={mode === 'upscale' ? 'Detail added' : 'Strength'} value={p.strength} min={0.05} max={1} step={0.05} onChange={(v) => set({ strength: v })} format={(v) => `${Math.round(v * 100)}%`} />
                ) : null}
                <div className="flex flex-col gap-1.5">
                  <span className="micro">Seed</span>
                  <div className="flex gap-2">
                    <input className="input tabular" inputMode="numeric" value={p.seed < 0 ? '' : p.seed} placeholder="Random" onChange={(e) => set({ seed: e.target.value === '' ? -1 : Number(e.target.value.replace(/\D/g, '')) })} aria-label="Seed" />
                    <button type="button" className="btn btn-sm h-9" onClick={() => set({ seed: Math.floor(Math.random() * 2 ** 31) })} aria-label="Random seed"><Dice5 size={14} /></button>
                  </div>
                </div>
                <label className="flex flex-col gap-1.5">
                  <span className="micro">Avoid</span>
                  <textarea className="input h-[68px] resize-none py-2 leading-[1.5]" value={p.negative} onChange={(e) => set({ negative: e.target.value })} placeholder="Things to keep out of the image" aria-label="Negative prompt" />
                </label>
              </div>
              {m && model?.local ? <span className="mt-auto break-all text-[11.5px] text-ash">{model.local.path} · License unknown, check where it came from · Outputs are labeled as AI-generated.</span> : null}
              {m && !model?.local ? <span className="mt-auto text-[11.5px] text-ash">{m.license.id} · {m.license.commercial_use === 'no' ? 'Non-commercial model license' : m.license.commercial_use === 'conditional' ? 'License conditions apply' : 'Commercial use allowed'} · Outputs are labeled as AI-generated.</span> : null}
            </section>
          </div>
        </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  );
}
