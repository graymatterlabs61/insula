import { Dialog } from '@base-ui/react/dialog';
import { Command } from 'cmdk';
import { useEffect } from 'react';
import { refreshAll, useApp, type Screen } from '../lib/store.ts';

const GO: { id: Screen; label: string }[] = [
  { id: 'studio', label: 'Studio' }, { id: 'chat', label: 'Chat' }, { id: 'video', label: 'Video' }, { id: 'library', label: 'Library' },
  { id: 'gallery', label: 'Gallery' }, { id: 'machine', label: 'Machine' }, { id: 'settings', label: 'Settings' }, { id: 'audio', label: 'Audio' }, { id: '3d', label: '3D' },
];

/** Cmd/Ctrl+K. Opened from the keyboard many times a day, so it appears instantly with no animation. */
export function CommandMenu() {
  const open = useApp((s) => s.paletteOpen);
  const catalog = useApp((s) => s.catalog);
  const hw = useApp((s) => s.hardware);
  const api = useApp((s) => s.api);
  const set = useApp((s) => s.set);
  const go = useApp((s) => s.go);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        set({ paletteOpen: !useApp.getState().paletteOpen });
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [set]);

  const close = () => set({ paletteOpen: false });
  const run = (fn: () => void) => () => {
    close();
    fn();
  };
  const item = 'menu-item';

  return (
    <Dialog.Root open={open} onOpenChange={(o) => set({ paletteOpen: o })}>
      <Dialog.Portal>
        <Dialog.Backdrop className="backdrop" />
        <Dialog.Popup className="fixed left-1/2 top-[18vh] w-[min(600px,calc(100vw-32px))] -translate-x-1/2 overflow-hidden rounded-[17px] border border-[var(--glass-edge)] bg-[var(--popup)] shadow-[0_30px_80px_rgba(0,0,0,0.25)] backdrop-blur-2xl outline-none">
          <Dialog.Title className="sr-only">Command menu</Dialog.Title>
          <Command label="Command menu" loop>
            <Command.Input autoFocus placeholder="Go to, switch model, new chat..." className="h-12 w-full border-b border-white/[0.08] bg-transparent px-4 text-[14px] text-white outline-none placeholder:text-steel" />
            <Command.List className="max-h-[360px] overflow-y-auto p-1.5">
              <Command.Empty className="px-3 py-6 text-center text-[13px] text-steel">Nothing matches.</Command.Empty>
              <Command.Group heading="Go to" className="[&_[cmdk-group-heading]]:micro [&_[cmdk-group-heading]]:px-2.5 [&_[cmdk-group-heading]]:py-1.5">
                {GO.map((g) => (
                  <Command.Item key={g.id} className={item} onSelect={run(() => go(g.id))}>{g.label}</Command.Item>
                ))}
              </Command.Group>
              <Command.Group heading="Actions" className="[&_[cmdk-group-heading]]:micro [&_[cmdk-group-heading]]:px-2.5 [&_[cmdk-group-heading]]:py-1.5">
                <Command.Item className={item} onSelect={run(() => (useApp.setState({ activeThreadId: null }), go('chat')))}>New chat</Command.Item>
                <Command.Item className={item} onSelect={run(() => void api?.rescan().then(refreshAll))}>Rescan hardware</Command.Item>
              </Command.Group>
              <Command.Group heading="Use model" className="[&_[cmdk-group-heading]]:micro [&_[cmdk-group-heading]]:px-2.5 [&_[cmdk-group-heading]]:py-1.5">
                {catalog
                  .filter((c) => c.manifest.status === 'ready' && ['llm', 'image', 'video'].includes(c.manifest.modality) && (c.manifest.modality !== 'llm' || c.manifest.tasks.includes('chat')))
                  .map((c) => (
                    <Command.Item
                      key={c.manifest.id}
                      className={item}
                      value={`use ${c.manifest.name}`}
                      onSelect={run(() => {
                        const m = c.manifest;
                        if (m.modality === 'llm') (useApp.setState({ chatModelId: m.id }), go('chat'));
                        else if (m.modality === 'video') (useApp.getState().setVideo({ modelId: m.id, variantId: c.recommended }), go('video'));
                        else (useApp.getState().setStudio({ modelId: m.id, variantId: c.recommended, mode: m.tasks.includes('edit') ? 'edit' : 'generate' }), go('studio'));
                      })}
                    >
                      {c.manifest.name}
                    </Command.Item>
                  ))}
              </Command.Group>
            </Command.List>
          </Command>
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
