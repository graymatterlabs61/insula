import { toast } from '../components/rare/Toast.tsx';
import { create } from 'zustand';
import { useApp } from './store.ts';
import type { FoundApp } from './types.ts';

/** The Library's tab. Found models are under Installed (Get new leaves them out), so "See them" opens that tab. */
export const useLibraryView = create<{ view: 'new' | 'installed' }>(() => ({ view: 'new' }));

const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;
const listOf = (xs: string[]) => (xs.length < 2 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`);

/** "3 models and 12 LoRAs", leaving out a zero. */
export function foundCounts(models: number, loras: number): string {
  return [models ? plural(models, 'model') : '', loras ? plural(loras, 'LoRA') : ''].filter(Boolean).join(' and ');
}

/** Tells the user once when Insula finds more models or LoRAs in other apps' folders than it told them about before. */
export function announceFound(found: FoundApp[] | undefined) {
  const on = (found ?? []).filter((a) => a.enabled && (a.models || a.loras));
  if (!on.length) return;
  const models = on.reduce((s, a) => s + a.models, 0);
  const loras = on.reduce((s, a) => s + a.loras, 0);
  try {
    if (Number(localStorage.getItem('insula.found') ?? 0) >= models + loras) return;
    localStorage.setItem('insula.found', String(models + loras));
  } catch {
    /* storage blocked: still tell them this once */
  }
  toast(`Found ${foundCounts(models, loras)} in ${listOf(on.map((a) => a.app))}`, {
    description: 'They are ready to use where they are. Nothing was copied.',
    action: { label: 'See them', onClick: () => (useLibraryView.setState({ view: 'installed' }), useApp.getState().go('library')) },
  });
}
