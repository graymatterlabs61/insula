import { Dialog } from '@base-ui/react/dialog';
import { LORA_ARCH_LABEL, loraCompatible, type LoraArch } from '@graymatterlabs/core';
import clsx from 'clsx';
import { Check, FolderOpen, Search, X } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { useApp, type StudioParams } from '../lib/store.ts';
import type { LoraEntry, ModelManifest } from '../lib/types.ts';
import { SliderField } from './ui.tsx';

export const MAX = 8;
export const mb = (b: number) => (b >= 1e9 ? `${(b / 1e9).toFixed(1)} GB` : `${Math.max(1, Math.round(b / 1e6))} MB`);

export function useLoras(): LoraEntry[] | null {
  const api = useApp((s) => s.api);
  const [list, setList] = useState<LoraEntry[] | null>(null);
  useEffect(() => {
    if (!api) return;
    let live = true;
    const load = () => void api.loras().then((l) => live && setList(l)).catch(() => live && setList([]));
    load();
    const off = api.subscribe((type) => type === 'library.changed' && load());
    return () => {
      live = false;
      off();
    };
  }, [api]);
  return list;
}

/** Browse LoRAs by category, toggle them on, set weights and add trigger words. */
export function LoraModal({ p, set, model, open, onOpenChange }: { p: StudioParams; set: (x: Partial<StudioParams>) => void; model: ModelManifest | undefined; open: boolean; onOpenChange: (v: boolean) => void }) {
  const all = useLoras();
  const [cat, setCat] = useState<'fits' | 'all' | 'unknown' | LoraArch | `app:${string}`>('fits');
  const [q, setQ] = useState('');
  const fit = (l: LoraEntry) => loraCompatible(l.arch, model?.arch);
  const archs = useMemo(() => [...new Set((all ?? []).map((l) => l.arch).filter(Boolean))] as LoraArch[], [all]);
  const apps = useMemo(() => [...new Set((all ?? []).map((l) => l.app).filter(Boolean))] as string[], [all]);
  const shown = (all ?? [])
    .filter((l) => (cat === 'all' ? true : cat === 'fits' ? fit(l) !== false : cat === 'unknown' ? l.arch === null : cat.startsWith('app:') ? l.app === cat.slice(4) : l.arch === cat))
    .filter((l) => !q.trim() || `${l.name} ${l.triggers.join(' ')}`.toLowerCase().includes(q.trim().toLowerCase()));
  const toggle = (l: LoraEntry) => {
    if (p.loras.some((x) => x.path === l.path)) set({ loras: p.loras.filter((x) => x.path !== l.path) });
    else if (p.loras.length < MAX) set({ loras: [...p.loras, { path: l.path, name: l.name, weight: 0.8 }] });
  };
  const addTrigger = (t: string) => {
    if (!p.prompt.toLowerCase().includes(t.toLowerCase())) set({ prompt: p.prompt.trim() ? `${p.prompt.trim()}, ${t}` : t });
  };
  type Cat = { id: typeof cat; label: string; n: number };
  const cats: Cat[] = ([
    { id: 'fits', label: model ? `Fits ${model.name}` : 'Fits this model', n: (all ?? []).filter((l) => fit(l) !== false).length },
    { id: 'all', label: 'All LoRAs', n: (all ?? []).length },
    ...archs.map((a) => ({ id: a, label: LORA_ARCH_LABEL[a], n: (all ?? []).filter((l) => l.arch === a).length })),
    { id: 'unknown', label: 'Base model unknown', n: (all ?? []).filter((l) => l.arch === null).length },
    ...apps.map((a) => ({ id: `app:${a}` as const, label: `From ${a}`, n: (all ?? []).filter((l) => l.app === a).length })),
  ] as Cat[]).filter((c) => c.n > 0 || c.id === 'fits');

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Backdrop className="backdrop" />
        <Dialog.Popup className="dialog flex h-[min(680px,calc(100vh-48px))] w-[min(1000px,calc(100vw-32px))] flex-col overflow-hidden p-0">
          <div className="flex flex-wrap items-center gap-3 border-b border-white/[0.06] px-6 py-4">
            <Dialog.Title className="display mr-auto text-[20px]">LoRA</Dialog.Title>
            <label className="flex w-[240px] items-center gap-2 rounded-[12px] border border-white/[0.08] bg-white/[0.02] px-3">
              <Search size={13} className="text-steel" />
              <input className="h-9 w-full bg-transparent text-[13px] outline-none placeholder:text-ash" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search LoRAs" aria-label="Search LoRAs" />
            </label>
            <Dialog.Close className="btn btn-sm btn-ghost h-8 w-8 p-0" aria-label="Close"><X size={15} /></Dialog.Close>
          </div>
          <div className="grid min-h-0 flex-1 grid-cols-[220px_minmax(0,1fr)] max-md:grid-cols-1">
            <nav className="flex flex-col gap-0.5 border-r border-white/[0.06] p-3 max-md:hidden" aria-label="LoRA categories">
              {cats.map((c) => (
                <button key={c.id} type="button" onClick={() => setCat(c.id)} className={clsx('flex items-center justify-between rounded-[12px] px-3 py-2 text-left text-[13px] transition-colors duration-150', cat === c.id ? 'bg-white/[0.08] text-white shadow-[inset_0_0_0_1px_rgba(255,255,255,0.08)]' : 'text-fog hover:bg-white/[0.04]')}>
                  <span className="truncate">{c.label}</span>
                  <span className="tabular text-[11px] text-steel">{c.n}</span>
                </button>
              ))}
            </nav>
            <div className="min-h-0 overflow-y-auto p-4">
              {all === null ? <p className="py-10 text-center text-[13px] text-steel">Looking in your loras folders...</p> : null}
              {all !== null && shown.length === 0 ? (
                <div className="flex flex-col items-center gap-2 py-12 text-center">
                  <FolderOpen size={22} className="text-steel" />
                  <p className="max-w-[360px] text-[13px] text-steel">{all.length ? 'No LoRAs in this group.' : 'No LoRAs found. Put .safetensors LoRAs in your models/loras folder. Insula also looks in the loras folders of ComfyUI, A1111, Forge and similar apps.'}</p>
                </div>
              ) : null}
              <div className="grid grid-cols-[repeat(auto-fill,minmax(180px,1fr))] gap-3">
                {shown.map((l) => {
                  const f = fit(l);
                  const on = p.loras.some((x) => x.path === l.path);
                  return (
                    <button
                      key={l.path}
                      type="button"
                      disabled={f === false}
                      aria-pressed={on}
                      aria-label={`${l.name}${f === false ? `, made for ${LORA_ARCH_LABEL[l.arch!]}` : ''}`}
                      onClick={() => toggle(l)}
                      className={clsx('relative flex aspect-[4/3] flex-col justify-end gap-1 overflow-hidden rounded-[14px] border p-3 text-left transition-[border-color,transform] duration-150 active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-40', on ? 'border-white/60' : 'border-white/[0.08] hover:border-white/25')}
                      style={{ background: `linear-gradient(160deg, hsl(${[...l.name].reduce((a, c) => a + c.charCodeAt(0), 0) % 360} 45% 40% / 0.5), var(--surface-2) 70%)` }}
                    >
                      {on ? <span className="absolute right-2 top-2 grid h-5 w-5 place-items-center rounded-full bg-[var(--on-bg)] text-[var(--on-fg)]"><Check size={12} strokeWidth={3} /></span> : null}
                      <span className="truncate text-[14px] text-white">{l.name}</span>
                      <span className="truncate text-[11.5px] text-silver">{l.arch ? LORA_ARCH_LABEL[l.arch] : 'Base model unknown'} · {mb(l.sizeBytes)}{l.app ? ` · ${l.app}` : ''}</span>
                      {f === false ? <span className="text-[11px] text-steel">Made for another model</span> : f === null && l.arch ? <span className="text-[11px] text-steel">Fit unknown</span> : null}
                    </button>
                  );
                })}
              </div>
            </div>
          </div>
          {p.loras.length ? (
            <div className="flex max-h-[220px] flex-col gap-3 overflow-y-auto border-t border-white/[0.06] px-6 py-4" aria-label="Selected LoRAs">
              {p.loras.map((sel) => {
                const e = all?.find((l) => l.path === sel.path);
                return (
                  <div key={sel.path} className="grid grid-cols-[minmax(0,180px)_minmax(0,1fr)_auto] items-center gap-4 max-md:grid-cols-1">
                    <span className="truncate text-[13px] text-white">{sel.name}</span>
                    <SliderField label="Weight" value={sel.weight} min={-2} max={2} step={0.05} onChange={(v) => set({ loras: p.loras.map((x) => (x.path === sel.path ? { ...x, weight: v } : x)) })} format={(v) => v.toFixed(2)} />
                    <div className="flex flex-wrap gap-1.5">
                      {(e?.triggers ?? []).slice(0, 3).map((t) => (
                        <button key={t} type="button" className="chip h-6 px-2 text-[11px]" onClick={() => addTrigger(t)} title="Add to prompt">{t}</button>
                      ))}
                    </div>
                  </div>
                );
              })}
            </div>
          ) : null}
          <div className="flex items-center justify-between border-t border-white/[0.06] px-6 py-3">
            <span className="text-[12px] text-steel">{p.loras.length} of {MAX} selected</span>
            <Dialog.Close className="btn btn-primary">Done</Dialog.Close>
          </div>
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
