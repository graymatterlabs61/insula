import { Drawer } from '@base-ui/react/drawer';
import NumberFlow from '@number-flow/react';
import clsx from 'clsx';
import { Download, ExternalLink, FolderPlus, HardDrive, Info, Lock, LockOpen, RefreshCw, Search, ShieldCheck, Sparkles, X } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { toast } from '../components/rare/Toast.tsx';
import { runsWell, TIER_COLOR, TIER_ORDER } from '@graymatterlabs/core';
import { CapabilityBadges, ContentBadge, FromBadge, GradeBadge, LicenseBadge, MODALITY_LABEL, Switch } from '../components/ui.tsx';
import { fmtGB, fmtNeed, fmtSpeed } from '../lib/format.ts';
import { foundCounts, useLibraryView } from '../lib/found.ts';
import { refreshCatalog, refreshSettings, useApp } from '../lib/store.ts';
import type { CatalogModel, FoundApp, LibraryResp } from '../lib/types.ts';

const VIA: Record<string, string> = {
  'default folder': 'its usual folder',
  'ComfyUI Desktop settings': 'ComfyUI Desktop settings',
  'extra_model_paths.yaml': 'ComfyUI extra_model_paths.yaml',
  'extra_models_config.yaml': 'ComfyUI Desktop extra models config',
  'LM Studio settings': 'LM Studio settings',
  OLLAMA_MODELS: 'the OLLAMA_MODELS variable',
};

const LOOKS_FOR = 'ComfyUI, A1111 and Forge, Fooocus, SwarmUI, Stability Matrix, Pinokio, LM Studio, Ollama, Jan, GPT4All and text-generation-webui';

/** Other apps whose model folders Insula uses, each with a switch. */
function FoundApps({ found, onChanged }: { found: FoundApp[] | undefined; onChanged: () => Promise<void> }) {
  const api = useApp((s) => s.api)!;
  const settings = useApp((s) => s.settings);
  const [busy, setBusy] = useState<string | null>(null);
  if (!settings) return null;
  if (!settings.findOtherApps) {
    return (
      <p className="text-[13px] text-steel">
        Insula is not looking in other apps' model folders.{' '}
        <button type="button" className="text-silver underline decoration-white/30 underline-offset-4 hover:text-white" onClick={() => useApp.getState().go('settings')}>Turn it on in Settings</button>.
      </p>
    );
  }
  if (!found?.length) return <p className="text-[13px] text-steel">Insula looked for the model folders of {LOOKS_FOR} and found none. If your models are somewhere else, use Add folder.</p>;
  const toggle = async (app: string, on: boolean) => {
    setBusy(app);
    try {
      const hidden = settings.hiddenApps.filter((x) => x !== app);
      await api.patchSettings({ hiddenApps: on ? hidden : [...hidden, app] });
      await api.scanLibrary();
      await Promise.all([refreshSettings(), refreshCatalog(), onChanged()]);
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(null);
    }
  };
  return (
    <section className="flex flex-col gap-3" aria-label="Found on this PC">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <span className="micro">Found on this PC</span>
        <span className="text-[12px] text-steel">Insula uses these where they are. Nothing is copied or moved.</span>
      </div>
      <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
        {found.map((a) => (
          <div key={a.app} className={clsx('card flex min-w-0 flex-col gap-2 p-[17px] transition-opacity duration-200', !a.enabled && 'opacity-60')}>
            <div className="flex items-center justify-between gap-3">
              <span className="text-[15px] font-medium text-white">{a.app}</span>
              <Switch label={`Use models from ${a.app}`} checked={a.enabled} disabled={busy === a.app} onChange={(v) => void toggle(a.app, v)} />
            </div>
            <span className="tabular text-[12.5px] text-silver">{a.enabled ? foundCounts(a.models, a.loras) || 'No models Insula can use yet' : 'Turned off'}</span>
            {a.folders.map((f) => (
              <span key={f.path} className="truncate text-[12px] text-steel" title={`${f.path}, found through ${VIA[f.via] ?? f.via}`}>{f.path}</span>
            ))}
          </div>
        ))}
      </div>
    </section>
  );
}

const SKIP_LABEL: Record<string, string> = { loop: 'folder loops', depth: 'too deep', limit: 'over the size limit', unreadable: 'unreadable' };

const KIND_ORDER = ['llm', 'image', 'video', 'upscale', 'audio', '3d', 'safety'];

function DownloadButton({ c, variantId }: { c: CatalogModel; variantId: string }) {
  const api = useApp((s) => s.api)!;
  const dl = useApp((s) => Object.values(s.downloads).find((d) => d.modelId === c.manifest.id && d.variantId === variantId && (d.status === 'running' || d.status === 'queued')));
  const installed = c.installed[variantId];
  const settings = useApp((s) => s.settings);
  const m = c.manifest;
  if (m.status === 'roadmap') return <span className="badge"><Lock size={10} className="mr-1" /> {m.roadmap_release}</span>;
  if (installed) return <span className="badge">Installed</span>;
  if (m.content === 'unfiltered' && m.modality !== 'llm' && !settings?.safety.packInstalled) return <span className="badge badge-orange" title="Needs the Safety Pack">Locked</span>;
  if (dl) {
    const pct = dl.total ? dl.received / dl.total : 0;
    return (
      <button type="button" className="btn btn-sm min-w-[120px]" onClick={() => void api.cancelDownload(dl.id)} title="Cancel download">
        <span className="tabular"><NumberFlow value={pct} format={{ style: 'percent', maximumFractionDigits: 0 }} /></span>
        <span className="h-[2px] w-12 overflow-hidden rounded-full bg-white/10"><span className="block h-full origin-left bg-white" style={{ transform: `scaleX(${pct})`, transition: 'transform 240ms var(--ease-out)' }} /></span>
      </button>
    );
  }
  return (
    <button
      type="button"
      className="btn btn-sm"
      onClick={async (e) => {
        e.stopPropagation();
        try {
          const d = await (m.tags.includes('untested') ? api.hfDownload : api.startDownload)(m.id, variantId);
          useApp.setState((s) => ({ downloads: { ...s.downloads, [d.id]: d } }));
        } catch (err) {
          toast.error((err as Error).message);
        }
      }}
    >
      <Download size={13} /> Get · {fmtGB(c.sizes[variantId])}
    </button>
  );
}

const TASK_LABEL: Record<string, string> = {
  chat: 'Chat', vision: 'Vision', reasoning: 'Thinking', tools: 'Tools', embedding: 'Embedding', t2i: 'Text to image', i2i: 'Image to image', edit: 'Edit', upscale: 'Upscale',
  t2v: 'Text to video', i2v: 'Image to video', tts: 'Voice', asr: 'Transcribe', music: 'Music', 't2-3d': 'Text to 3D', 'i2-3d': 'Image to 3D', classify: 'Classify',
};

/** Download size buckets, by the recommended variant. */
const SIZES = [
  { id: 'tiny', label: 'Tiny', hint: '≤4 GB', test: (gb: number) => gb <= 4 },
  { id: 'small', label: 'Small', hint: '4 to 10 GB', test: (gb: number) => gb > 4 && gb <= 10 },
  { id: 'medium', label: 'Medium', hint: '10 to 20 GB', test: (gb: number) => gb > 10 && gb <= 20 },
  { id: 'big', label: 'Big', hint: '>20 GB', test: (gb: number) => gb > 20 },
] as const;

const SORTS = { recommended: 'Recommended', small: 'Smallest first', big: 'Largest first', name: 'Name' } as const;

const sizeGB = (c: CatalogModel) => (c.sizes[c.recommended] ?? 0) / 1e9;
const fits = (c: CatalogModel, hasGpu: boolean) => runsWell(c.grades[c.recommended], hasGpu);
const tierRank = (c: CatalogModel) => TIER_ORDER.indexOf(c.grades[c.recommended].tier);
/** Ready models first, then the best fit for this machine, then by kind. */
const byRecommended = (a: CatalogModel, b: CatalogModel) =>
  Number(b.manifest.status === 'ready') - Number(a.manifest.status === 'ready') || tierRank(a) - tierRank(b) || KIND_ORDER.indexOf(a.manifest.modality) - KIND_ORDER.indexOf(b.manifest.modality);
/** Normal view shows filtered and unknown models; the 18+ view shows Unfiltered ones, and only when Settings allows them. */
const contentOk = (c: CatalogModel, content: 'mainstream' | 'unfiltered', showUnfiltered: boolean) =>
  content === 'unfiltered' ? showUnfiltered && c.manifest.content === 'unfiltered' : c.manifest.content !== 'unfiltered';
const isOwned = (c: CatalogModel) => !!c.local || Object.values(c.installed).some(Boolean);

/** One plain line on whether the model fits this machine. */
function fitLine(g: CatalogModel['grades'][string], card: string): string {
  if (g.tier === 'best' || g.tier === 'good') return `Fits your ${card}`;
  if (g.tier === 'slow') return `Runs on your ${card}, slowly`;
  if (g.tier === 'cpu') return 'Runs on the processor, slowly';
  return `Needs more than your ${card}`;
}

function ModelCard({ c, card, onOpen }: { c: CatalogModel; card: string; onOpen: () => void }) {
  const m = c.manifest;
  const g = c.grades[c.recommended];
  const files = m.common_files.length + (m.variants.find((x) => x.id === c.recommended)?.files.length ?? 0);
  const untested = m.tags.includes('untested');
  return (
    <div
      role="button"
      tabIndex={0}
      onClick={onOpen}
      onKeyDown={(e) => e.key === 'Enter' && onOpen()}
      className={clsx('card group flex cursor-pointer flex-col gap-3 p-5 transition-[border-color,transform] duration-200 hover:border-white/20 active:scale-[0.995]', g.tier === 'none' && 'opacity-60')}
    >
      <div className="flex items-start justify-between gap-3">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <h3 className="text-[17px] font-medium leading-snug text-white">{m.name}</h3>
          {m.modality === 'llm' ? <CapabilityBadges tasks={m.tasks} /> : <span className="badge">{TASK_LABEL[m.tasks[0]] ?? MODALITY_LABEL[m.modality]}</span>}
          {g.tier === 'best' ? <GradeBadge tier="best" compact /> : null}
          {m.content === 'unfiltered' ? <ContentBadge m={m} /> : null}
          {untested ? <span className="badge badge-warn">Untested</span> : null}
        </div>
        <div className="-mr-1.5 -mt-1 flex flex-none">
          <button type="button" className="btn btn-sm btn-ghost px-1.5" aria-label={`About ${m.name}`} onClick={(e) => { e.stopPropagation(); onOpen(); }}><Info size={15} /></button>
          {!c.local ? <a className="btn btn-sm btn-ghost px-1.5" href={m.source} target="_blank" rel="noreferrer" aria-label={`${m.name} source`} onClick={(e) => e.stopPropagation()}><ExternalLink size={15} /></a> : null}
        </div>
      </div>
      <p className="line-clamp-2 text-[13px] leading-[1.55] text-fog">
        {untested ? `Insula hasn't checked this model. Files come straight from ${m.source.replace('https://huggingface.co/', '')}.` : (m.description ?? (c.local ? `From ${c.local.app}` : m.publisher))}
      </p>
      <span className="flex items-center gap-2 text-[12.5px] text-silver">
        <span className="h-1.5 w-1.5 flex-none rounded-full" style={{ background: TIER_COLOR[g.tier] }} />
        {fitLine(g, card)}
      </span>
      <div className="mt-auto flex items-center justify-between gap-2 pt-1">
        <div className="tabular flex items-center gap-2.5 text-[12px] text-steel">
          <span className="badge">{fmtGB(c.sizes[c.recommended] ?? 0)}</span>
          {c.local ? <FromBadge app={c.local.app} /> : <span>{files} {files === 1 ? 'file' : 'files'}</span>}
        </div>
        <DownloadButton c={c} variantId={c.recommended} />
      </div>
    </div>
  );
}

function ModelDrawer({ c, onClose }: { c: CatalogModel | null; onClose: () => void }) {
  const go = useApp((s) => s.go);
  const m = c?.manifest;
  return (
    <Drawer.Root open={!!c} onOpenChange={(o) => !o && onClose()} swipeDirection="right">
      <Drawer.Portal>
        <Drawer.Backdrop className="backdrop" />
        <Drawer.Viewport>
          <Drawer.Popup className="drawer p-6">
            {c && m ? (
              <Drawer.Content className="flex flex-col gap-6">
                <div className="flex items-start justify-between gap-4">
                  <div className="flex flex-col gap-2">
                    <span className="micro">{m.publisher} · {MODALITY_LABEL[m.modality]}</span>
                    <Drawer.Title className="display text-[34px] leading-[1.05]">{m.name}</Drawer.Title>
                  </div>
                  <Drawer.Close className="btn btn-sm btn-ghost" aria-label="Close"><X size={15} /></Drawer.Close>
                </div>
                <Drawer.Description className="text-[14px] leading-[1.6] text-fog">{m.description}</Drawer.Description>
                <div className="flex flex-wrap gap-2"><ContentBadge m={m} />{c.local ? <FromBadge app={c.local.app} /> : <LicenseBadge m={m} />}{m.gated ? <span className="badge badge-warn">Gated</span> : null}{m.verified ? <span className="badge">Sizes verified</span> : null}</div>
                {m.content_note ? <p className="-mt-3 text-[12.5px] text-steel">{m.content_note}</p> : null}

                <section className="flex flex-col gap-3">
                  <span className="micro">How each version runs here</span>
                  <div className="flex flex-col gap-2">
                    {m.variants.map((v) => {
                      const g = c.grades[v.id];
                      return (
                        <div key={v.id} className={clsx('card flex flex-col gap-2 p-4', v.id === c.recommended && 'border-white/25')}>
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-[13px] font-medium">{v.label ?? v.id}{v.id === c.recommended ? <span className="ml-2 text-[11px] text-steel">Recommended</span> : null}</span>
                            <GradeBadge tier={g.tier} basis={g.basis} />
                          </div>
                          <div className="tabular flex flex-wrap gap-x-4 text-[12px] text-silver">
                            <span>{fmtNeed(g)}</span>
                            {fmtSpeed(g) ? <span>{fmtSpeed(g)}</span> : null}
                            <span className="text-steel">{fmtGB(c.sizes[v.id])} {c.local ? 'on disk' : 'download'}</span>
                          </div>
                          <p className="text-[12.5px] text-fog">{g.reason}</p>
                          {g.plan.length ? <p className="text-[12px] text-steel">{g.plan.join(' · ')}</p> : null}
                          <div className="flex justify-end"><DownloadButton c={c} variantId={v.id} /></div>
                        </div>
                      );
                    })}
                  </div>
                </section>

                <section className="flex flex-col gap-2">
                  <span className="micro">{c.local ? 'Files it uses' : 'Files and where they go'}</span>
                  {c.local ? <p className="break-all text-[12px] text-steel">{c.local.path}</p> : null}
                  <div className="card divide-y divide-white/[0.06]">
                    {[...m.common_files, ...m.variants.find((v) => v.id === c.recommended)!.files].map((f) => (
                      <div key={`${f.role}:${f.path}`} className="flex items-center justify-between gap-3 px-4 py-2.5 text-[12px]">
                        <span className="truncate text-silver" title={c.local ? f.path : `${f.repo}/${f.path}`}>{c.local ? `${f.dest}/${f.path}` : `models/${f.dest}/${f.path.split('/').pop()}`}</span>
                        <span className="tabular flex-none text-steel">{fmtGB(f.bytes)}</span>
                      </div>
                    ))}
                  </div>
                </section>

                <section className="flex flex-col gap-2 text-[12.5px] text-fog">
                  <span className="micro">License</span>
                  <p>{c.local ? m.license.note : `${m.license.id}${m.license.note ? `. ${m.license.note}` : ''}`}</p>
                  <div className="flex gap-2">
                    {!c.local ? <a className="btn btn-sm" href={m.license.url} target="_blank" rel="noreferrer">License <ExternalLink size={12} /></a> : null}
                    {!c.local ? <a className="btn btn-sm" href={m.source} target="_blank" rel="noreferrer">Source <ExternalLink size={12} /></a> : null}
                    {/* An Untested download shows up under Installed as a found file; that card has Use it. */}
                    {m.status === 'ready' && m.modality !== 'safety' && !m.tags.includes('untested') && !m.tasks.includes('asr') && (m.modality !== 'llm' || m.tasks.includes('chat')) ? (
                      <button
                        type="button"
                        className="btn btn-sm btn-outline ml-auto"
                        onClick={() => {
                          if (m.modality === 'llm') useApp.setState({ chatModelId: m.id });
                          else if (m.modality === 'video') useApp.getState().setVideo({ modelId: m.id, variantId: c.recommended });
                          else useApp.getState().setStudio({ modelId: m.id, variantId: c.recommended, mode: m.tasks.includes('edit') ? 'edit' : 'generate' });
                          onClose();
                          go(m.modality === 'llm' ? 'chat' : m.modality === 'video' ? 'video' : 'studio');
                        }}
                      >
                        Use it
                      </button>
                    ) : null}
                  </div>
                </section>
              </Drawer.Content>
            ) : null}
          </Drawer.Popup>
        </Drawer.Viewport>
      </Drawer.Portal>
    </Drawer.Root>
  );
}

export function Library() {
  const api = useApp((s) => s.api)!;
  const catalog = useApp((s) => s.catalog);
  const settings = useApp((s) => s.settings);
  const hardware = useApp((s) => s.hardware);
  const view = useLibraryView((s) => s.view);
  const setView = (v: typeof view) => useLibraryView.setState({ view: v });
  const [content, setContent] = useState<'mainstream' | 'unfiltered'>('mainstream');
  const [size, setSize] = useState<'all' | 'fits' | (typeof SIZES)[number]['id']>('all');
  const [task, setTask] = useState<string>('all');
  const [sort, setSort] = useState<keyof typeof SORTS>('recommended');
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState<CatalogModel | null>(null);
  const [lib, setLib] = useState<LibraryResp | null>(null);
  const [scanning, setScanning] = useState(false);

  useEffect(() => {
    void api.library().then(setLib);
  }, [api]);

  // Untested shelf: trending on Hugging Face, or hits for a 3+ letter search after a pause. Re-fetched when the
  // catalog refreshes (a download finished), so a downloaded model shows Installed.
  const [hf, setHf] = useState<{ models: CatalogModel[]; error: string | null } | null>(null);
  const hfQuery = query.trim().length >= 3 ? query.trim() : '';
  useEffect(() => {
    if (view !== 'new') return;
    let live = true;
    const t = setTimeout(() => {
      api.hfModels(hfQuery || undefined).then(
        (r) => live && setHf(r),
        () => live && setHf({ models: [], error: "Can't reach Hugging Face right now." }),
      );
    }, hfQuery ? 400 : 0);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [api, view, hfQuery, catalog]);

  const gpuGB = Math.round((hardware?.device?.memTotalMB ?? 0) / 1024);
  const ramGB = Math.round((hardware?.profile.ramTotalMB ?? 0) / 1024);
  const budgetGB = Math.round((hardware?.budgetMB ?? 0) / 1024);
  const card = !hardware?.device ? 'computer' : hardware.device.kind === 'unified' ? `${gpuGB} GB of memory` : `${gpuGB} GB card`;
  const showUnfiltered = !!settings?.showUnfiltered;
  const hasGpu = !!hardware?.device;

  const models = catalog.filter((c) => c.manifest.modality !== 'safety');
  const owned = models.filter(isOwned);
  // The best model per kind that runs well here and is not installed yet: what a new user should try first.
  const startHere = useMemo(() => {
    const pool = models.filter((c) => !isOwned(c) && contentOk(c, content, showUnfiltered) && fits(c, hasGpu)).sort(byRecommended);
    return (['llm', 'image', 'video'] as const).map((k) => pool.find((c) => c.manifest.modality === k)).filter((c) => !!c);
  }, [models, content, showUnfiltered, hasGpu]);
  const showStart = view === 'new' && !query.trim() && size === 'all' && task === 'all' && startHere.length > 0;
  // Everything but the task chips, so each chip can show how many models it would leave.
  const base = useMemo(() => {
    const q = query.trim().toLowerCase();
    const bucket = SIZES.find((x) => x.id === size);
    return models
      .filter((c) => (view === 'installed' ? isOwned(c) : !isOwned(c)))
      .filter((c) => contentOk(c, content, showUnfiltered))
      .filter((c) => size === 'all' || (size === 'fits' ? fits(c, hasGpu) : bucket!.test(sizeGB(c))))
      .filter((c) => !q || [c.manifest.name, c.manifest.publisher, c.manifest.description ?? '', ...c.manifest.tasks.map((t) => TASK_LABEL[t] ?? t)].some((s) => s.toLowerCase().includes(q)));
  }, [models, view, content, showUnfiltered, size, query, hasGpu]);
  const taskCounts = useMemo(() => {
    const n: Record<string, number> = {};
    for (const c of base) for (const t of new Set(c.manifest.tasks)) n[t] = (n[t] ?? 0) + 1;
    return Object.entries(n).sort((a, b) => b[1] - a[1]);
  }, [base]);
  const visible = useMemo(() => {
    const order: Record<keyof typeof SORTS, (a: CatalogModel, b: CatalogModel) => number> = {
      recommended: byRecommended,
      small: (a, b) => sizeGB(a) - sizeGB(b),
      big: (a, b) => sizeGB(b) - sizeGB(a),
      name: (a, b) => a.manifest.name.localeCompare(b.manifest.name),
    };
    return base.filter((c) => task === 'all' || c.manifest.tasks.includes(task as never)).sort(order[sort]);
  }, [base, task, sort]);
  // Superseded models (catalog tag "older") go below the rest, as their own section.
  const older = visible.filter((c) => c.manifest.tags.includes('older'));
  const current = visible.filter((c) => !c.manifest.tags.includes('older'));
  const shelf = (hf?.models ?? []).filter((c) => contentOk(c, content, showUnfiltered));
  const s = lib?.summary;

  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto flex max-w-[1280px] flex-col gap-5 px-8 py-8">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-center gap-4">
            <h1 className="display text-[28px] leading-none">Models</h1>
            <div className="flex gap-1 rounded-[12px] border border-white/[0.08] p-1" role="tablist" aria-label="Which models">
              <button type="button" role="tab" aria-selected={view === 'new'} className="chip" data-on={view === 'new'} onClick={() => setView('new')}><Sparkles size={13} /> Get new</button>
              <button type="button" role="tab" aria-selected={view === 'installed'} className="chip" data-on={view === 'installed'} onClick={() => setView('installed')}><HardDrive size={13} /> Installed <span className="tabular text-steel">{owned.length}</span></button>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <label className="relative">
              <Search size={14} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-steel" />
              <input className="input h-9 w-[260px] pl-9" type="search" placeholder="Search models..." value={query} onChange={(e) => setQuery(e.target.value)} aria-label="Search models" />
            </label>
            <button type="button" className="btn btn-sm btn-ghost h-9 w-9 px-0" aria-label="Rescan folders" title="Rescan folders" disabled={scanning} onClick={async () => { setScanning(true); await api.scanLibrary(); setLib(await api.library()); await refreshCatalog(); setScanning(false); }}>
              <RefreshCw size={15} className={scanning ? 'animate-spin' : undefined} />
            </button>
            <button type="button" className="btn btn-sm h-9" onClick={() => useApp.getState().go('machine')}><FolderPlus size={13} /> Add folder</button>
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex gap-1 rounded-[12px] border border-white/[0.08] p-1" role="radiogroup" aria-label="Model tuning">
            <button type="button" role="radio" aria-checked={content === 'mainstream'} className="chip" data-on={content === 'mainstream'} onClick={() => setContent('mainstream')}><ShieldCheck size={13} /> Mainstream</button>
            <button
              type="button"
              role="radio"
              aria-checked={content === 'unfiltered'}
              className="chip"
              data-on={content === 'unfiltered'}
              // Unfiltered stays behind the 18+ confirmation in Settings.
              onClick={() => (showUnfiltered ? setContent('unfiltered') : useApp.getState().go('settings'))}
              title={showUnfiltered ? undefined : 'Turn on Show Unfiltered models in Settings'}
            >
              <LockOpen size={13} /> Unfiltered
            </button>
          </div>
          {hardware ? (
            <span className="tabular flex items-center gap-2 rounded-[10px] border border-white/[0.08] px-3 py-1.5 text-[12.5px] text-silver">
              <HardDrive size={13} className="text-steel" /> {hardware.device ? `${gpuGB} GB GPU · ` : ''}{ramGB} GB RAM
            </span>
          ) : null}
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-1 rounded-[12px] border border-white/[0.08] p-1" role="radiogroup" aria-label="Size">
          <button type="button" role="radio" aria-checked={size === 'all'} className="chip" data-on={size === 'all'} onClick={() => setSize('all')}>All</button>
          <button type="button" role="radio" aria-checked={size === 'fits'} className="chip" data-on={size === 'fits'} onClick={() => setSize('fits')}>Fits my PC <span className="text-steel">≤{budgetGB} GB</span></button>
          {SIZES.map((x) => (
            <button key={x.id} type="button" role="radio" aria-checked={size === x.id} className="chip" data-on={size === x.id} onClick={() => setSize(x.id)}>{x.label} <span className="text-steel">{x.hint}</span></button>
          ))}
        </div>
          <label className="flex items-center gap-2 text-[13px] text-steel">
            Sort
            <select className="input h-9 w-auto pr-8" value={sort} onChange={(e) => setSort(e.target.value as keyof typeof SORTS)}>
              {Object.entries(SORTS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
            </select>
          </label>
        </div>

        <div className="flex">
          <div className="flex flex-wrap items-center gap-1 rounded-[12px] border border-white/[0.08] p-1" role="radiogroup" aria-label="Task">
            <button type="button" role="radio" aria-checked={task === 'all'} className="chip" data-on={task === 'all'} onClick={() => setTask('all')}>All <span className="tabular text-steel">{base.length}</span></button>
            {taskCounts.map(([t, n]) => (
              <button key={t} type="button" role="radio" aria-checked={task === t} className="chip" data-on={task === t} onClick={() => setTask(t)}>{TASK_LABEL[t] ?? t} <span className="tabular text-steel">{n}</span></button>
            ))}
          </div>
        </div>

        {showStart ? (
          <section className="flex flex-col gap-3" aria-label="Start here">
            <h2 className="text-[17px] font-medium">Start here</h2>
            <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
              {startHere.map((c) => <ModelCard key={c.manifest.id} c={c} card={card} onOpen={() => setOpen(c)} />)}
            </div>
          </section>
        ) : null}

        {visible.length ? (
          <>
            {[current, older].map((list, i) =>
              list.length ? (
                <section key={i} className="flex flex-col gap-3" aria-label={i ? 'Older models' : 'Models'}>
                  {i ? <h2 className="mt-4 text-[17px] font-medium text-silver">Older models</h2> : showStart ? <h2 className="mt-4 text-[17px] font-medium">All models</h2> : null}
                  <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
                    {list.map((c) => <ModelCard key={c.manifest.id} c={c} card={card} onOpen={() => setOpen(c)} />)}
                  </div>
                </section>
              ) : null,
            )}
          </>
        ) : (
          <p className="card px-5 py-8 text-center text-[13px] text-steel">
            {view === 'installed' && !owned.length ? 'Nothing installed yet. Get a model, or add the folder where your models already are.' : 'No models match these filters.'}
          </p>
        )}

        {view === 'new' && (shelf.length || hf?.error) ? (
          <section className="flex flex-col gap-3" aria-label="Fresh on Hugging Face">
            <h2 className="mt-4 text-[17px] font-medium">Fresh on Hugging Face · Untested</h2>
            {hf?.error ? <p className="text-[13px] text-steel">{hf.error}</p> : null}
            <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
              {shelf.map((c) => <ModelCard key={c.manifest.id} c={c} card={card} onOpen={() => setOpen(c)} />)}
            </div>
          </section>
        ) : null}

        {view === 'installed' ? (
          <>
            <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
              {[
                { k: 'Models on disk', v: s?.models ?? 0 },
                { k: 'Space used', v: (s?.bytes ?? 0) / 1e9, suffix: ' GB', d: 1 },
                { k: 'Run well here', v: owned.filter((c) => fits(c, hasGpu)).length, suffix: ` of ${owned.length}` },
                { k: 'Duplicates', v: s?.duplicates ?? 0 },
              ].map((x) => (
                <div key={x.k} className="card flex flex-col gap-1.5 p-[17px]">
                  <span className="micro">{x.k}</span>
                  <span className="display tabular text-[28px] leading-none">
                    <NumberFlow value={x.v} format={{ maximumFractionDigits: x.d ?? 0 }} />
                    {x.suffix ? <span className="text-[15px] text-steel">{x.suffix}</span> : null}
                  </span>
                </div>
              ))}
            </div>

            {s && s.skipped > 0 ? (
              <p className="text-[13px] text-steel">
                The last scan skipped {s.skipped} {s.skipped === 1 ? 'place' : 'places'}
                {s.skippedReasons ? ` (${Object.entries(s.skippedReasons).map(([r, n]) => `${n} ${SKIP_LABEL[r] ?? r}`).join(', ')})` : ''}
                . Models inside them will not show up until the folder is smaller or readable.
              </p>
            ) : null}

            <FoundApps found={s?.found} onChanged={async () => setLib(await api.library())} />

            {lib?.notUsable?.length ? (
              <section className="flex flex-col gap-3" aria-label="Found but not usable">
                <span className="micro">Found, but Insula cannot run these yet</span>
                <div className="card divide-y divide-white/[0.06]">
                  {lib.notUsable.slice(0, 50).map((f) => (
                    <div key={f.path} className="flex flex-col gap-0.5 px-4 py-2.5 text-[12px] sm:flex-row sm:items-center sm:justify-between sm:gap-4">
                      <span className="truncate text-silver" title={f.path}>{f.name}<span className="ml-2 text-steel">{f.app === 'Insula' ? 'Your file' : f.app}</span></span>
                      <span className="text-steel sm:text-right">{f.reason}</span>
                    </div>
                  ))}
                </div>
              </section>
            ) : null}

            {lib && lib.unmatched.length ? (
              <section className="flex flex-col gap-3">
                <span className="micro">Found on disk, not in the catalog</span>
                <div className="card divide-y divide-white/[0.06]">
                  {lib.unmatched.slice(0, 50).map((f) => (
                    <div key={f.path} className="flex items-center justify-between gap-3 px-4 py-2.5 text-[12px]">
                      <span className="truncate text-silver" title={f.path}>{f.name}</span>
                      <span className="flex flex-none items-center gap-3 text-steel"><span className="badge">{f.category}</span><span className="tabular">{fmtGB(f.size)}</span></span>
                    </div>
                  ))}
                </div>
              </section>
            ) : null}
          </>
        ) : null}
      </div>
      <ModelDrawer c={open} onClose={() => setOpen(null)} />
    </div>
  );
}
