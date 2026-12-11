import { Drawer } from '@base-ui/react/drawer';
import { Copy, Shuffle, X } from 'lucide-react';
import { useMemo, useState } from 'react';
import { VirtuosoGrid } from 'react-virtuoso';
import { DeleteButton } from '../components/rare/DeleteButton.tsx';
import { toast } from '../components/rare/Toast.tsx';
import { EmptyState } from '../components/ui.tsx';
import { timeAgo } from '../lib/format.ts';
import { useApp } from '../lib/store.ts';
import type { Output } from '../lib/types.ts';

function Detail({ o, onClose }: { o: Output | null; onClose: () => void }) {
  const api = useApp((s) => s.api)!;
  const remix = () => {
    if (!o) return;
    const r = o.recipe;
    const target = r.mode === 'video' ? useApp.getState().setVideo : useApp.getState().setStudio;
    target({ prompt: r.prompt, negative: r.negative ?? '', modelId: r.modelId, variantId: r.variantId, width: r.width, height: r.height, steps: r.steps, cfg: r.cfg, seed: -1, mode: r.mode === 'video' ? 'video' : 'generate', loras: (r.loras ?? []).map((l) => ({ ...l, name: l.path.split(/[\\/]/).pop()!.replace(/\.safetensors$/i, '') })) });
    onClose();
    useApp.getState().go(r.mode === 'video' ? 'video' : 'studio');
  };
  return (
    <Drawer.Root open={!!o} onOpenChange={(v) => !v && onClose()} swipeDirection="right">
      <Drawer.Portal>
        <Drawer.Backdrop className="backdrop" />
        <Drawer.Viewport>
          <Drawer.Popup className="drawer p-6">
            {o ? (
              <Drawer.Content className="flex flex-col gap-5">
                <div className="flex items-center justify-between">
                  <Drawer.Title className="micro">{o.recipe.modelName} · {timeAgo(o.createdAt)}</Drawer.Title>
                  <Drawer.Close className="btn btn-sm btn-ghost" aria-label="Close"><X size={15} /></Drawer.Close>
                </div>
                {o.kind === 'video' ? (
                  <video src={api.fileUrl(o)} className="w-full rounded-[8.57px] border border-white/[0.08]" controls autoPlay loop muted />
                ) : (
                  <img src={api.fileUrl(o)} alt={o.recipe.prompt} className="w-full rounded-[8.57px] border border-white/[0.08]" />
                )}
                <Drawer.Description className="whitespace-pre-wrap text-[14px] leading-[1.6] text-silver">{o.recipe.prompt}</Drawer.Description>
                <div className="tabular grid grid-cols-3 gap-3 text-[12px]">
                  {[
                    ['Seed', o.recipe.seed], ['Steps', o.recipe.steps], ['Guidance', o.recipe.cfg],
                    ['Size', `${o.width}×${o.height}`], ['Version', o.recipe.variantId], ['Time', o.recipe.seconds ? `${o.recipe.seconds.toFixed(1)} s` : 'n/a'],
                  ].map(([k, v]) => (
                    <div key={String(k)} className="card flex flex-col gap-0.5 p-3"><span className="micro">{k}</span><span className="text-white">{String(v)}</span></div>
                  ))}
                </div>
                <div className="flex flex-wrap gap-2">
                  <button type="button" className="btn btn-outline" onClick={remix}><Shuffle size={13} /> Remix</button>
                  <button type="button" className="btn" onClick={() => void navigator.clipboard.writeText(o.recipe.prompt).then(() => toast('Prompt copied'))}><Copy size={13} /> Copy prompt</button>
                  <span className="ml-auto" />
                  <DeleteButton
                    onConfirm={async () => {
                      await api.deleteOutput(o.id);
                      useApp.setState((s) => ({ outputs: s.outputs.filter((x) => x.id !== o.id) }));
                      onClose();
                    }}
                  />
                </div>
                <p className="text-[11.5px] text-ash">Saved at ~/Insula/{o.path} with a recipe file next to it. Labeled as AI-generated in its metadata.</p>
              </Drawer.Content>
            ) : null}
          </Drawer.Popup>
        </Drawer.Viewport>
      </Drawer.Portal>
    </Drawer.Root>
  );
}

export function Gallery() {
  const api = useApp((s) => s.api)!;
  const all = useApp((s) => s.outputs);
  const adult = useApp((s) => s.adult);
  // Normal hides 18+ creations; 18+ shows only them.
  const outputs = useMemo(() => all.filter((o) => !!o.recipe.adult === adult), [all, adult]);
  const [open, setOpen] = useState<Output | null>(null);
  if (!outputs.length) {
    return (
      <EmptyState title="Nothing here yet." body="Everything you make lands here with its full recipe, so you can remix it later.">
        <button type="button" className="btn btn-outline" onClick={() => useApp.getState().go('studio')}>Make an image</button>
      </EmptyState>
    );
  }
  return (
    <div className="h-full px-6 py-6">
      <VirtuosoGrid
        style={{ height: '100%' }}
        totalCount={outputs.length}
        listClassName="grid grid-cols-2 gap-3 md:grid-cols-4 xl:grid-cols-6"
        itemContent={(i) => {
          const o = outputs[i];
          return (
            <button type="button" onClick={() => setOpen(o)} className="thumb group relative aspect-square w-full transition-[border-color] duration-150 hover:border-white/30" aria-label={o.recipe.prompt}>
              {o.kind === 'video' ? <video src={api.fileUrl(o)} muted className="h-full w-full object-cover" /> : <img src={api.fileUrl(o)} alt="" loading="lazy" className="h-full w-full object-cover" />}
              <span className="absolute inset-x-0 bottom-0 truncate bg-gradient-to-t from-black/80 to-transparent px-2.5 pb-2 pt-6 text-left text-[11px] text-snow/90 opacity-0 transition-opacity duration-150 group-hover:opacity-100">{o.recipe.prompt}</span>
            </button>
          );
        }}
      />
      <Detail o={open} onClose={() => setOpen(null)} />
    </div>
  );
}
