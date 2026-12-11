import { Dialog } from '@base-ui/react/dialog';
import { useEffect, useState } from 'react';
import { TIER_COLOR } from '@graymatterlabs/core';
import { GradeBadge, Logo } from './ui.tsx';
import { fmtGB, fmtSpeed } from '../lib/format.ts';
import { useApp } from '../lib/store.ts';
import type { CatalogModel } from '../lib/types.ts';

const KEY = 'insula.firstRunDone';

function starter(catalog: CatalogModel[], modality: 'llm' | 'image'): CatalogModel | undefined {
  const ok = catalog.filter((c) => c.manifest.modality === modality && c.manifest.status === 'ready' && c.manifest.content !== 'unfiltered' && c.manifest.tasks.includes(modality === 'image' ? 't2i' : 'chat'));
  const tierIdx = (c: CatalogModel) => ['best', 'good', 'slow', 'cpu', 'none'].indexOf(c.grades[c.recommended].tier);
  // Best and Good both "run well": among those, prefer the curated starters, then the better tier, then smaller downloads.
  const rank = (c: CatalogModel) => (tierIdx(c) <= 1 ? 0 : tierIdx(c) * 10) - (c.manifest.tags.includes('starter') ? 5 : 0) + tierIdx(c) * 0.5 + c.sizes[c.recommended] / 1e11;
  return ok.filter((c) => c.grades[c.recommended].tier !== 'none').sort((a, b) => rank(a) - rank(b))[0];
}

/** First launch: what this machine is, what runs, and a starter pack sized to it. Shown once. */
export function FirstRun() {
  const hw = useApp((s) => s.hardware);
  const catalog = useApp((s) => s.catalog);
  const api = useApp((s) => s.api);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (hw && catalog.length && !localStorage.getItem(KEY) && !navigator.webdriver) setOpen(true);
  }, [hw, catalog.length]);
  if (!hw || !catalog.length) return null;
  const ready = catalog.filter((c) => c.manifest.status === 'ready' && c.manifest.modality !== 'safety');
  const good = ready.filter((c) => ['best', 'good'].includes(c.grades[c.recommended].tier)).length;
  const pack = [starter(catalog, 'llm'), starter(catalog, 'image')].filter(Boolean) as CatalogModel[];
  const total = pack.reduce((s, c) => s + c.sizes[c.recommended], 0);
  const finish = () => {
    localStorage.setItem(KEY, '1');
    setOpen(false);
  };
  return (
    <Dialog.Root open={open} onOpenChange={(o) => !o && finish()}>
      <Dialog.Portal>
        <Dialog.Backdrop className="backdrop" />
        <Dialog.Popup className="dialog flex w-[min(620px,calc(100vw-32px))] flex-col gap-6 p-8">
          <div className="flex items-center gap-3"><Logo size={26} /><span className="micro">Welcome to Insula</span></div>
          <div className="flex flex-col gap-3">
            <Dialog.Title className="display text-[34px] leading-[1.1]">{hw.device ? hw.device.name : 'No GPU found'}, {(hw.budgetMB / 1024).toFixed(0)} GB for models.</Dialog.Title>
            <Dialog.Description className="text-[14px] leading-[1.6] text-fog">
              {good} of {ready.length} catalog models run well here. Every model in the Library shows its grade before you download it, and your own runs replace the estimates with real numbers.
            </Dialog.Description>
          </div>
          <div className="flex flex-col gap-2">
            <span className="micro">Starter pack for this machine</span>
            {pack.length === 0 ? <p className="text-[13px] text-fog">Nothing in the catalog fits this machine yet. You can still browse the Library and use models you already have.</p> : null}
            {pack.map((c) => {
              const g = c.grades[c.recommended];
              return (
                <div key={c.manifest.id} className="card flex items-center justify-between gap-3 px-4 py-3">
                  <div className="flex items-center gap-3">
                    <span className="h-2 w-2 rounded-full" style={{ background: TIER_COLOR[g.tier] }} />
                    <div className="flex flex-col"><span className="text-[14px]">{c.manifest.name}</span><span className="tabular text-[12px] text-steel">{fmtGB(c.sizes[c.recommended])} · {fmtSpeed(g)}</span></div>
                  </div>
                  <GradeBadge tier={g.tier} />
                </div>
              );
            })}
          </div>
          <div className="flex items-center justify-between gap-3">
            <button type="button" className="btn btn-ghost" onClick={finish}>Skip for now</button>
            <button
              type="button"
              className="btn btn-primary"
              disabled={!pack.length}
              onClick={async () => {
                for (const c of pack) {
                  const d = await api!.startDownload(c.manifest.id, c.recommended).catch(() => null);
                  if (d) useApp.setState((s) => ({ downloads: { ...s.downloads, [d.id]: d } }));
                }
                finish();
                useApp.getState().go('library');
              }}
            >
              Download starter pack ({fmtGB(total)})
            </button>
          </div>
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
