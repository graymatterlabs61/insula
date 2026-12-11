import { Dialog } from '@base-ui/react/dialog';
import clsx from 'clsx';
import { ChevronRight, CornerLeftUp, Folder, HardDrive, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { useApp } from '../lib/store.ts';
import type { DirListing } from '../lib/types.ts';

/**
 * Browse folders on this machine through Insula's server (the browser cannot hand out real paths).
 * Lists folders only. Typing a path works too, including one that does not exist yet.
 */
export function FolderPicker({ open, onOpenChange, title, start, onPick }: { open: boolean; onOpenChange: (v: boolean) => void; title: string; start?: string; onPick: (path: string) => void }) {
  const api = useApp((s) => s.api)!;
  const [listing, setListing] = useState<DirListing | null>(null);
  const [path, setPath] = useState(start ?? '');
  const [error, setError] = useState<string | null>(null);

  // The first listing arrives after the dialog opens; a path typed before then wins over it.
  const typed = useRef(false);
  const load = async (p?: string, first = false) => {
    try {
      const l = await api.dirs(p);
      setListing(l);
      if (!(first && typed.current)) setPath(l.path);
      setError(null);
    } catch (e) {
      setError((e as Error).message);
    }
  };
  useEffect(() => {
    typed.current = false;
    if (open) void load(start, true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Backdrop className="backdrop" />
        <Dialog.Popup className="dialog flex h-[min(560px,calc(100vh-48px))] w-[min(640px,calc(100vw-32px))] flex-col overflow-hidden p-0">
          <div className="flex items-center justify-between border-b border-white/[0.06] px-5 py-4">
            <Dialog.Title className="display text-[18px]">{title}</Dialog.Title>
            <Dialog.Close className="btn btn-sm btn-ghost h-8 w-8 p-0" aria-label="Close"><X size={15} /></Dialog.Close>
          </div>
          <div className="flex flex-col gap-3 px-5 pt-4">
            <form className="flex gap-2" onSubmit={(e) => (e.preventDefault(), void load(path))}>
              <input className="input tabular" value={path} onChange={(e) => ((typed.current = true), setPath(e.target.value))} aria-label="Folder path" spellCheck={false} />
              <button type="submit" className="btn">Go</button>
            </form>
            <div className="flex flex-wrap gap-1.5">
              {listing?.roots.map((r) => (
                <button key={r} type="button" className="chip" data-on={listing.path.startsWith(r)} onClick={() => void load(r)}>
                  <HardDrive size={12} /> {r}
                </button>
              ))}
            </div>
            {error ? <p className="text-[12.5px] text-ember">{error}</p> : null}
          </div>
          <div className="mt-3 min-h-0 flex-1 overflow-y-auto border-y border-white/[0.06] px-2 py-2">
            {listing?.parent ? (
              <button type="button" className="flex w-full items-center gap-2.5 rounded-[10px] px-3 py-2 text-left text-[13px] text-silver hover:bg-white/[0.04]" onClick={() => void load(listing.parent!)}>
                <CornerLeftUp size={14} className="text-steel" /> Up one level
              </button>
            ) : null}
            {listing?.dirs.map((d) => (
              <button key={d.path} type="button" className={clsx('group flex w-full items-center gap-2.5 rounded-[10px] px-3 py-2 text-left text-[13px] text-white hover:bg-white/[0.04]')} onClick={() => void load(d.path)}>
                <Folder size={14} className="flex-none text-steel" />
                <span className="truncate">{d.name}</span>
                <ChevronRight size={13} className="ml-auto text-ash opacity-0 group-hover:opacity-100" />
              </button>
            ))}
            {listing && listing.dirs.length === 0 ? <p className="px-3 py-4 text-[12.5px] text-steel">No folders inside. You can still use this one.</p> : null}
          </div>
          <div className="flex items-center justify-between gap-3 px-5 py-3">
            <span className="tabular min-w-0 truncate text-[12px] text-steel" title={path}>{path}</span>
            <div className="flex flex-none gap-2">
              <Dialog.Close className="btn">Cancel</Dialog.Close>
              <button type="button" className="btn btn-primary" disabled={!path.trim()} onClick={() => onPick(path.trim())}>Use this folder</button>
            </div>
          </div>
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
