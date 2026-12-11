import { TIER_COLOR, TIER_ORDER, type Grade } from '@graymatterlabs/core';
import clsx from 'clsx';
import { ArrowRight, Check, ChevronRight, Copy, Cpu, FileText, Gauge, ImageIcon, ImagePlus, Lightbulb, MessagesSquare, Minimize2, Paperclip, Plus, RotateCcw, ScrollText, Sparkles, Timer, X, type LucideIcon } from 'lucide-react';
import { useEffect, useState, type CSSProperties, type ReactNode } from 'react';
import { fmtSpeed } from '../lib/format.ts';
import type { CatalogModel } from '../lib/types.ts';
import { CapabilityBadges, GradeBadge } from './ui.tsx';
import ReactMarkdown, { type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';

/** Seconds since `since`, ticking while `live`. */
function useElapsed(since: number | undefined, live: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!live) return;
    const t = setInterval(() => setNow(Date.now()), 250);
    return () => clearInterval(t);
  }, [live]);
  return since ? Math.max(0, Math.floor((now - since) / 1000)) : 0;
}

export function CopyButton({ text, label = 'Copy' }: { text: string; label?: string }) {
  const [done, setDone] = useState(false);
  return (
    <button
      type="button"
      className="btn btn-sm btn-ghost"
      aria-label={label}
      onClick={() => void navigator.clipboard.writeText(text).then(() => (setDone(true), setTimeout(() => setDone(false), 1200)))}
    >
      {done ? <Check size={13} /> : <Copy size={13} />}
    </button>
  );
}

/**
 * A reasoning model's thoughts: open and ticking while it thinks, folded to "Thought for Ns" once the answer starts.
 * Clicking the header opens it again.
 */
export function ThinkingTrace({ text, since, until, live }: { text: string; since?: number; until?: number; live: boolean }) {
  const [open, setOpen] = useState<boolean | null>(null);
  const shown = open ?? live;
  const s = useElapsed(since, live);
  const secs = until && since ? Math.max(1, Math.round((until - since) / 1000)) : null;
  return (
    <div className="flex flex-col">
      <button type="button" onClick={() => setOpen(!shown)} aria-expanded={shown} className="flex w-fit items-center gap-1.5 py-1 text-[12.5px] text-steel hover:text-silver">
        <ChevronRight size={13} className={`transition-transform duration-200 ${shown ? 'rotate-90' : ''}`} />
        {live ? <span className="shimmer-text">Thinking</span> : <span>{secs ? `Thought for ${secs}s` : 'Thoughts'}</span>}
        {live ? <span className="tabular text-ash">{s}s</span> : null}
      </button>
      <div className={`grid transition-[grid-template-rows] duration-300 ease-out ${shown ? 'grid-rows-[1fr]' : 'grid-rows-[0fr]'}`}>
        <div className="min-h-0 overflow-hidden">
          <div className="scroll-fade mt-1 ml-[6px] max-h-[260px] overflow-y-auto border-l border-white/[0.08] py-1 pl-4 text-[13px] leading-[1.65] whitespace-pre-wrap text-steel">
            {text.trim()}
          </div>
        </div>
      </div>
    </div>
  );
}

/** A fenced code block: language, line numbers and a copy button. ponytail: no syntax colours; add shiki if people ask. */
function CodeBlock({ lang, code }: { lang: string; code: string }) {
  const lines = code.replace(/\n$/, '').split('\n');
  return (
    <div className="my-1 overflow-hidden rounded-[12px] border border-white/[0.08] bg-carbon">
      <div className="flex items-center justify-between border-b border-white/[0.06] py-1 pr-1 pl-3">
        <span className="micro text-ash">{lang || 'text'}</span>
        <CopyButton text={code} label="Copy code" />
      </div>
      <pre className="overflow-x-auto py-3 text-[12.5px] leading-[1.6]">
        <code className="grid grid-cols-[auto_1fr] font-mono">
          {lines.map((l, i) => (
            <span key={i} className="contents">
              <span className="pr-4 pl-3 text-right text-graphite tabular select-none">{i + 1}</span>
              <span className="pr-4 whitespace-pre text-silver">{l || ' '}</span>
            </span>
          ))}
        </code>
      </pre>
    </div>
  );
}

const MD: Components = {
  pre: ({ children }) => <>{children}</>,
  code: ({ className, children }) => {
    const text = String(children ?? '');
    const lang = (className ?? '').match(/language-([\w+#-]+)/)?.[1];
    // Fenced blocks carry a language class or a newline; everything else is inline code.
    if (lang || text.includes('\n')) return <CodeBlock lang={lang ?? ''} code={text} />;
    return <code className="rounded-[5px] bg-white/[0.07] px-1.5 py-0.5 font-mono text-[0.88em] text-white">{children}</code>;
  },
  a: ({ href, children }) => (
    <a href={href} target="_blank" rel="noreferrer noopener" className="text-white underline decoration-white/30 underline-offset-2 hover:decoration-white">
      {children}
    </a>
  ),
  table: ({ children }) => (
    <div className="overflow-x-auto">
      <table>{children}</table>
    </div>
  ),
};

/** An assistant reply as Markdown. Raw HTML in the model's output stays text. A caret trails the text while it streams. */
export function Markdown({ text, streaming }: { text: string; streaming?: boolean }): ReactNode {
  return (
    <div className={`chat-md ${streaming ? 'is-streaming' : ''}`}>
      <ReactMarkdown remarkPlugins={[remarkGfm]} components={MD}>
        {text}
      </ReactMarkdown>
    </div>
  );
}

/** Small facts about one reply, as chips: which model, how long until the first word, speed, length. */
export function ReplyChips({ model, ttfMs, tps, words }: { model?: string; ttfMs?: number; tps?: number; words: number }) {
  const chips: [LucideIcon, string, string][] = [];
  if (model) chips.push([Cpu, model, 'Model']);
  if (ttfMs !== undefined) chips.push([Timer, `${(ttfMs / 1000).toFixed(ttfMs < 10_000 ? 1 : 0)}s to first word`, 'Time to first word']);
  if (tps) chips.push([Gauge, `${tps.toFixed(1)} tok/s`, 'Speed']);
  chips.push([FileText, `${words} ${words === 1 ? 'word' : 'words'}`, 'Length']);
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      {chips.map(([Icon, text, title]) => (
        <span key={title} title={title} className="inline-flex h-[22px] items-center gap-1.5 rounded-full border border-white/[0.07] bg-white/[0.03] px-2 text-[11px] text-steel tabular">
          <Icon size={11} strokeWidth={1.8} className="text-ash" />
          {text}
        </span>
      ))}
    </div>
  );
}

export interface SlashCommand {
  id: string;
  /** What the row shows in bold; defaults to "/id". */
  name?: string;
  label: string;
  hint: string;
  icon: LucideIcon;
  disabled?: boolean;
}

export const SLASH_ICONS = { image: ImageIcon, new: Plus, retry: RotateCcw, copy: Copy, file: Paperclip, picture: ImagePlus, chat: MessagesSquare };

/** The / and @ menus above the prompt box. Arrow keys move, Enter or Tab picks, Escape closes. */
export function SlashMenu({ title = 'Commands', items, active, onPick, onHover }: { title?: string; items: SlashCommand[]; active: number; onPick: (c: SlashCommand) => void; onHover: (i: number) => void }) {
  if (!items.length) return null;
  return (
    <div role="listbox" aria-label={title} className="enter absolute bottom-[calc(100%+8px)] left-0 z-20 w-[340px] overflow-hidden rounded-[14px] border border-[var(--glass-edge)] bg-[var(--popup)] p-1.5 shadow-[0_24px_60px_rgba(0,0,0,0.2)] backdrop-blur-xl">
      <div className="micro px-2 pt-1 pb-1.5 text-ash">{title}</div>
      {items.map((c, i) => (
        <button
          key={c.id}
          type="button"
          role="option"
          aria-selected={i === active}
          disabled={c.disabled}
          onMouseEnter={() => onHover(i)}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => onPick(c)}
          className={clsx('flex w-full items-center gap-3 rounded-[9px] px-2 py-1.5 text-left transition-colors duration-100 disabled:opacity-35', i === active && !c.disabled && 'bg-white/[0.07]')}
        >
          <span className="grid h-7 w-7 flex-none place-items-center rounded-[7px] border border-white/[0.08] bg-white/[0.03] text-silver">
            <c.icon size={13} />
          </span>
          <span className="flex min-w-0 flex-col">
            <span className="truncate text-[13px] text-white">{c.name ?? `/${c.id}`} <span className="text-steel">{c.label}</span></span>
            <span className="truncate text-[11.5px] text-ash">{c.hint}</span>
          </span>
        </button>
      ))}
    </div>
  );
}

export type SelectionAction = 'explain' | 'simplify' | 'shorten' | 'image' | 'copy';
const SELECTION_ACTIONS: [SelectionAction, string, LucideIcon][] = [
  ['explain', 'Explain', Lightbulb],
  ['simplify', 'Simplify', Sparkles],
  ['shorten', 'Shorten', Minimize2],
  ['image', 'Make image', ImageIcon],
  ['copy', 'Copy', Copy],
];

/** Floating bar over text picked in a reply: hands the passage back to the model, or to Studio as a prompt. */
export function SelectionBar({ at, busy, onAction }: { at: { x: number; y: number }; busy: boolean; onAction: (a: SelectionAction) => void }) {
  return (
    <div
      role="toolbar"
      aria-label="Selected text"
      style={{ left: at.x, top: at.y }}
      className="enter fixed z-30 flex -translate-x-1/2 -translate-y-[calc(100%+8px)] items-center gap-0.5 rounded-[11px] border border-[var(--glass-edge)] bg-[var(--popup)] p-1 shadow-[0_16px_40px_rgba(0,0,0,0.2)] backdrop-blur-xl"
      onMouseDown={(e) => e.preventDefault()}
    >
      {SELECTION_ACTIONS.map(([id, label, Icon]) => (
        <button
          key={id}
          type="button"
          disabled={busy && id !== 'copy' && id !== 'image'}
          onClick={() => onAction(id)}
          className="flex h-7 items-center gap-1.5 rounded-[7px] px-2 text-[12px] text-silver transition-colors duration-100 hover:bg-white/[0.08] hover:text-white disabled:opacity-35"
        >
          <Icon size={12} /> {label}
        </button>
      ))}
    </div>
  );
}

const GB = 1024;
const owned = (c: CatalogModel) => !!c.local || Object.values(c.installed).some(Boolean);
const rank = (g?: Grade) => (g ? TIER_ORDER.indexOf(g.tier) * 1e6 - (g.speed?.value ?? 0) : Infinity);

/**
 * The chat model this PC will run, with its fit as a meter, and up to two installed models that grade better or run
 * faster as one-click alternatives.
 */
export function ModelCard({ model, models, onUse }: { model: CatalogModel; models: CatalogModel[]; onUse: (id: string, variant: string) => void }) {
  const g = model.grades[model.recommended];
  if (!g) return null;
  const fit = g.budgetMB ? Math.min(1, g.needMB / g.budgetMB) : 0;
  const alts = models
    .filter((c) => c.manifest.id !== model.manifest.id && owned(c) && rank(c.grades[c.recommended]) < rank(g))
    .sort((a, b) => rank(a.grades[a.recommended]) - rank(b.grades[b.recommended]))
    .slice(0, 2);
  return (
    <div className="w-full max-w-[460px] overflow-hidden rounded-[16px] border border-white/[0.08] bg-white/[0.02] text-left">
      <div className="flex flex-col gap-3 p-4">
        <div className="flex items-center justify-between gap-3">
          <span className="micro text-ash">Answering on this PC</span>
          <GradeBadge tier={g.tier} basis={g.basis} />
        </div>
        <div className="flex flex-col gap-1">
          <span className="text-[15px] text-white">{model.manifest.name}</span>
          <CapabilityBadges tasks={model.manifest.tasks} />
          <span className="text-[12.5px] leading-[1.5] text-steel">{g.reason}</span>
        </div>
        <div className="flex flex-col gap-1.5">
          <div className="flex justify-between text-[11px] text-ash tabular">
            <span>Memory</span>
            <span>{(g.needMB / GB).toFixed(1)} of {(g.budgetMB / GB).toFixed(1)} GB{fmtSpeed(g) ? ` · ${fmtSpeed(g)}` : ''}</span>
          </div>
          <div className="flex gap-[3px]" aria-hidden>
            {Array.from({ length: 20 }, (_, i) => (
              <span key={i} className="fit-seg h-[6px] flex-1 rounded-[2px]" style={{ '--i': i, background: i < Math.round(fit * 20) ? TIER_COLOR[g.tier] : 'var(--s3)' } as CSSProperties} />
            ))}
          </div>
        </div>
      </div>
      {alts.length ? (
        <div className="flex flex-col border-t border-white/[0.06] p-1.5">
          <span className="micro px-2.5 pt-1.5 pb-1 text-ash">Also on this PC</span>
          {alts.map((c) => {
            const ag = c.grades[c.recommended];
            return (
              <button key={c.manifest.id} type="button" onClick={() => onUse(c.manifest.id, c.recommended)} className="group flex items-center gap-2.5 rounded-[10px] px-2.5 py-2 text-left hover:bg-white/[0.05]">
                <span className="min-w-0 flex-1 truncate text-[13px] text-silver group-hover:text-white">{c.manifest.name}</span>
                <GradeBadge tier={ag.tier} compact />
                {fmtSpeed(ag) ? <span className="text-[11px] text-ash tabular">{fmtSpeed(ag)}</span> : null}
                <ArrowRight size={13} className="text-ash transition-transform duration-150 group-hover:translate-x-0.5 group-hover:text-white" />
              </button>
            );
          })}
        </div>
      ) : null}
    </div>
  );
}

/** A bot's instructions as a context card: what the model is told before every turn. */
export function ContextCard({ title, text }: { title: string; text: string }) {
  const [open, setOpen] = useState(false);
  const long = text.length > 220;
  return (
    <div className="w-full max-w-[460px] rounded-[16px] border border-white/[0.08] bg-white/[0.02] p-4 text-left">
      <div className="mb-2 flex items-center gap-2">
        <span className="grid h-6 w-6 place-items-center rounded-[6px] border border-white/[0.08] bg-white/[0.03] text-silver"><ScrollText size={12} /></span>
        <span className="text-[12.5px] text-white">{title}</span>
        <span className="micro ml-auto text-ash">Sent every turn</span>
      </div>
      <p className="text-[12.5px] leading-[1.6] whitespace-pre-wrap text-steel">{open || !long ? text : `${text.slice(0, 220)}...`}</p>
      {long ? <button type="button" className="mt-1.5 text-[12px] text-silver hover:text-white" onClick={() => setOpen(!open)}>{open ? 'Show less' : 'Show all'}</button> : null}
    </div>
  );
}

/** Starter prompts for an empty chat; picking one fills the prompt box for the person to finish. */
export const STARTERS: [LucideIcon, string, string][] = [
  [Lightbulb, 'Explain something', 'Explain how '],
  [FileText, 'Draft a message', 'Write a short, friendly message to '],
  [Sparkles, 'Brainstorm ideas', 'Give me 10 ideas for '],
  [ImageIcon, 'Describe an image', 'Describe a detailed scene I can turn into an image: '],
];
export function Starters({ onPick }: { onPick: (text: string) => void }) {
  return (
    <div className="flex flex-wrap justify-center gap-2">
      {STARTERS.map(([Icon, label, text]) => (
        <button key={label} type="button" onClick={() => onPick(text)} className="flex h-8 items-center gap-2 rounded-full border border-white/[0.08] bg-white/[0.02] px-3 text-[12.5px] text-silver transition-colors duration-150 hover:border-white/20 hover:text-white">
          <Icon size={13} className="text-ash" /> {label}
        </button>
      ))}
    </div>
  );
}

/** Something attached with @: a text file or an earlier chat goes in as text, an image as a picture the model sees. */
export interface Source {
  kind: 'file' | 'chat' | 'image';
  name: string;
  /** Text for file and chat sources; a data URL for images. */
  data: string;
}

/** One attachment in the prompt box or a sent message. */
export function SourceChip({ s, onRemove }: { s: Source; onRemove?: () => void }) {
  const Icon = s.kind === 'chat' ? MessagesSquare : FileText;
  return (
    <span className="inline-flex h-[30px] max-w-[260px] items-center gap-2 rounded-[9px] border border-white/[0.1] bg-white/[0.04] pr-1.5 pl-1 text-[12px] text-silver">
      {s.kind === 'image' ? (
        <img src={s.data} alt="" className="h-[22px] w-[22px] rounded-[5px] object-cover" />
      ) : (
        <span className="grid h-[22px] w-[22px] flex-none place-items-center rounded-[5px] bg-white/[0.06]"><Icon size={12} /></span>
      )}
      <span className="truncate text-white">{s.name}</span>
      {s.kind !== 'image' ? <span className="flex-none text-ash tabular">{s.data.split('\n').length} lines</span> : null}
      {onRemove ? (
        <button type="button" aria-label={`Remove ${s.name}`} onClick={onRemove} className="grid h-5 w-5 flex-none place-items-center rounded-full text-ash hover:bg-white/10 hover:text-white">
          <X size={11} />
        </button>
      ) : null}
    </span>
  );
}

const BLOCK = /<(file|chat) name="([^"]*)">\n([\s\S]*?)\n<\/\1>\s*/g;

/** The text sent for a message: attached files and chats first as tagged blocks, then what the person wrote. */
export function withSources(text: string, sources: Source[]): string {
  const blocks = sources.filter((s) => s.kind !== 'image').map((s) => `<${s.kind} name="${s.name.replace(/"/g, "'")}">\n${s.data}\n</${s.kind}>`);
  return blocks.length ? `${blocks.join('\n\n')}\n\n${text}` : text;
}

/** A sent message: attachments as chips, then plain text with "> " lines (a passage picked from an answer) as a quote. */
export function UserText({ text, images }: { text: string; images?: string[] }) {
  const attached: Source[] = [...text.matchAll(BLOCK)].map((m) => ({ kind: m[1] as 'file' | 'chat', name: m[2], data: m[3] }));
  const blocks: { quote: boolean; lines: string[] }[] = [];
  for (const line of text.replace(BLOCK, '').split('\n')) {
    const quote = line.startsWith('> ');
    const last = blocks.at(-1);
    if (last && last.quote === quote) last.lines.push(quote ? line.slice(2) : line);
    else blocks.push({ quote, lines: [quote ? line.slice(2) : line] });
  }
  return (
    <>
      {attached.length || images?.length ? (
        <span className="mb-2 flex flex-wrap gap-1.5">
          {images?.map((url, i) => <img key={i} src={url} alt="Attached" className="h-[88px] max-w-[160px] rounded-[9px] border border-white/10 object-cover" />)}
          {attached.map((s, i) => <SourceChip key={i} s={s} />)}
        </span>
      ) : null}
      {blocks.map((b, i) =>
        b.quote ? (
          <span key={i} className="my-1 block border-l-2 border-white/20 pl-3 text-silver">{b.lines.join('\n')}</span>
        ) : (
          <span key={i}>{b.lines.join('\n').replace(/\n+$/, '')}</span>
        ),
      )}
    </>
  );
}
