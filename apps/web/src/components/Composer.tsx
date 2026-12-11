import clsx from 'clsx';
import { BorderBeam } from 'border-beam';
import { ArrowUp, ImagePlus, Square, X } from 'lucide-react';
import { useRef, type KeyboardEvent, type ReactNode } from 'react';
import { fileToDataUrl } from '../lib/format.ts';
import { useApp } from '../lib/store.ts';
import { MicButton, useDictation, VoiceGlow } from './Voice.tsx';

/** The prompt console: Carbon shell, hairline outline, chips row, orange orb. Cmd/Ctrl+Enter sends. */
export function Composer(o: {
  value: string;
  onChange: (v: string) => void;
  onSubmit: () => void;
  placeholder: string;
  busy?: boolean;
  onStop?: () => void;
  chips?: ReactNode;
  image?: string | null;
  onImage?: (dataUrl: string | null) => void;
  imageRequired?: boolean;
  submitLabel?: string;
  enterSends?: boolean;
  /** Sees keys first, such as a menu over the box; calling preventDefault stops the box handling them. */
  onKey?: (e: KeyboardEvent<HTMLTextAreaElement>) => void;
  /** Shown above the box, positioned against it. */
  above?: ReactNode;
  /** Attached items, shown in the box above the text. */
  attachments?: ReactNode;
  /** Files dropped on the box, when the screen takes any kind of file. */
  onFiles?: (files: File[]) => void;
}) {
  const fileRef = useRef<HTMLInputElement>(null);
  const canSend = !!o.value.trim() && (!o.imageRequired || !!o.image);
  const pick = async (f?: File | null) => {
    if (f && f.type.startsWith('image/')) o.onImage?.(await fileToDataUrl(f));
  };
  const voice = useApp((s) => s.voice);
  const theme = useApp((s) => s.theme);
  const dict = useDictation((t) => o.onChange(o.value.trim() ? `${o.value.trimEnd()} ${t}` : t));
  return (
    // Beam runs around the console while a reply or a job is in flight; Voice Glow while dictating.
    <div className="relative">
    {o.above}
    <BorderBeam active={!!o.busy} colorVariant="sunset" theme={theme}>
    <VoiceGlow d={dict}>
    <div
      className="glass rounded-[22px] bg-[var(--glass-strong)] p-3 transition-[border-color] duration-150 focus-within:border-white/30"
      onDragOver={(e) => (o.onImage || o.onFiles) && e.preventDefault()}
      onDrop={(e) => {
        if (o.onFiles) {
          e.preventDefault();
          return o.onFiles([...e.dataTransfer.files]);
        }
        if (!o.onImage) return;
        e.preventDefault();
        void pick(e.dataTransfer.files[0]);
      }}
    >
      {o.attachments ? <div className="mb-2 flex flex-wrap gap-1.5">{o.attachments}</div> : null}
      <div className="flex gap-3">
        {o.onImage ? (
          o.image ? (
            <div className="thumb relative h-[64px] w-[64px] flex-none">
              <img src={o.image} alt="Input" className="h-full w-full object-cover" />
              <button type="button" aria-label="Remove image" onClick={() => o.onImage!(null)} className="absolute right-1 top-1 grid h-5 w-5 place-items-center rounded-full bg-black/70 text-snow">
                <X size={12} />
              </button>
            </div>
          ) : (
            <button
              type="button"
              onClick={() => fileRef.current?.click()}
              className={clsx('grid h-[64px] w-[64px] flex-none place-items-center rounded-[8.57px] border border-dashed text-steel transition-colors duration-150 hover:text-white', o.imageRequired ? 'border-white/40' : 'border-white/15')}
              aria-label="Add an input image"
            >
              <ImagePlus size={18} strokeWidth={1.6} />
            </button>
          )
        ) : null}
        <textarea
          value={o.value}
          onChange={(e) => o.onChange(e.target.value)}
          onKeyDown={(e) => {
            o.onKey?.(e);
            if (e.defaultPrevented) return;
            const send = o.enterSends ? e.key === 'Enter' && !e.shiftKey : e.key === 'Enter' && (e.metaKey || e.ctrlKey);
            if (send && canSend && !o.busy) {
              e.preventDefault();
              o.onSubmit();
            }
          }}
          placeholder={o.placeholder}
          rows={2}
          className="min-h-[52px] w-full resize-none bg-transparent text-[14px] leading-[1.6] text-white outline-none focus-visible:outline-none placeholder:text-steel"
          aria-label="Prompt"
        />
      </div>
      <div className="mt-2 flex items-center justify-between gap-3">
        <div className="flex min-w-0 flex-wrap items-center gap-2">{o.chips}</div>
        <div className="flex flex-none items-center gap-1">
        {voice ? <MicButton d={dict} /> : null}
        {o.busy && o.onStop ? (
          <button type="button" className="orb orb-quiet" onClick={o.onStop} aria-label="Stop">
            <Square size={13} fill="currentColor" />
          </button>
        ) : (
          <button type="button" className="orb" disabled={!canSend || o.busy} onClick={o.onSubmit} aria-label={o.submitLabel ?? 'Generate'} title={o.enterSends ? 'Enter' : 'Ctrl/Cmd + Enter'}>
            <ArrowUp size={17} strokeWidth={2.2} />
          </button>
        )}
        </div>
      </div>
      <input ref={fileRef} type="file" accept="image/*" hidden onChange={(e) => void pick(e.target.files?.[0])} />
    </div>
    </VoiceGlow>
    </BorderBeam>
    </div>
  );
}
