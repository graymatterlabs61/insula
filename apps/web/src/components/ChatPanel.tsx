import { Dialog } from '@base-ui/react/dialog';
import clsx from 'clsx';
import { Bot as BotIcon, PanelLeftClose, Pencil, Plus, Search, SquarePen, Trash2 } from 'lucide-react';
import { useMemo, useState } from 'react';
import { toast } from './rare/Toast.tsx';
import { splitParts } from '../lib/format.ts';
import { refreshChats, useApp, type ChatThread } from '../lib/store.ts';
import type { Bot } from '../lib/types.ts';

const DAY = 86_400_000;
function bucket(iso: string | undefined): string {
  if (!iso) return 'Today';
  const d = new Date(iso);
  const start = new Date();
  start.setHours(0, 0, 0, 0);
  const t = d.getTime();
  if (t >= start.getTime()) return 'Today';
  if (t >= start.getTime() - DAY) return 'Yesterday';
  if (t >= start.getTime() - 7 * DAY) return 'Previous 7 days';
  if (t >= start.getTime() - 30 * DAY) return 'Previous 30 days';
  return 'Older';
}
const BUCKETS = ['Today', 'Yesterday', 'Previous 7 days', 'Previous 30 days', 'Older'];

export function startChat(bot?: Bot) {
  const s = useApp.getState();
  const t: ChatThread = {
    id: crypto.randomUUID(),
    title: bot ? bot.name : 'New chat',
    modelId: bot?.modelId ?? s.chatModelId,
    system: bot?.instructions,
    botName: bot?.name,
    createdAt: new Date().toISOString(),
    messages: [],
  };
  useApp.setState({ threads: [t, ...s.threads.filter((x) => x.messages.length > 0)], activeThreadId: t.id, ...(bot?.modelId ? { chatModelId: bot.modelId } : {}) });
  s.go('chat');
}

function BotDialog({ bot, open, onOpenChange }: { bot: Bot | null; open: boolean; onOpenChange: (v: boolean) => void }) {
  const api = useApp((s) => s.api)!;
  const settings = useApp((s) => s.settings);
  const [name, setName] = useState(bot?.name ?? '');
  const [instructions, setInstructions] = useState(bot?.instructions ?? '');
  const save = async () => {
    const bots = settings?.bots ?? [];
    const next: Bot = { id: bot?.id ?? crypto.randomUUID(), name: name.trim(), instructions: instructions.trim() };
    try {
      await api.patchSettings({ bots: bot ? bots.map((b) => (b.id === bot.id ? next : b)) : [...bots, next] });
      useApp.setState({ settings: await api.settings() });
      onOpenChange(false);
    } catch (e) {
      toast.error((e as Error).message);
    }
  };
  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Backdrop className="backdrop" />
        <Dialog.Popup className="dialog flex w-[460px] max-w-[calc(100vw-32px)] flex-col gap-4 p-6">
          <Dialog.Title className="display text-[20px]">{bot ? 'Edit bot' : 'New bot'}</Dialog.Title>
          <Dialog.Description className="text-[13px] text-fog">A bot is a set of instructions every chat with it starts from. It runs on your chat model, on this machine.</Dialog.Description>
          <label className="flex flex-col gap-1.5">
            <span className="micro">Name</span>
            <input className="input" value={name} onChange={(e) => setName(e.target.value)} maxLength={60} placeholder="Translator" autoFocus />
          </label>
          <label className="flex flex-col gap-1.5">
            <span className="micro">Instructions</span>
            <textarea className="input h-[150px] resize-none py-2 leading-[1.5]" value={instructions} onChange={(e) => setInstructions(e.target.value)} maxLength={8000} placeholder="Translate everything I send into plain Hindi. Keep names as they are." />
          </label>
          <div className="flex justify-end gap-2">
            <Dialog.Close className="btn">Cancel</Dialog.Close>
            <button type="button" className="btn btn-primary" disabled={!name.trim() || !instructions.trim()} onClick={() => void save()}>Save bot</button>
          </div>
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

/** Context panel for Chat: new chat, bots, and every saved chat grouped by day. */
export function ChatPanel() {
  const api = useApp((s) => s.api)!;
  const threads = useApp((s) => s.threads);
  const history = useApp((s) => s.chatHistory);
  const activeId = useApp((s) => s.activeThreadId);
  const settings = useApp((s) => s.settings);
  const [q, setQ] = useState('');
  const [editing, setEditing] = useState<Bot | null | 'new'>(null);

  const items = useMemo(() => {
    const live = threads.filter((t) => t.messages.length > 0).map((t) => ({ id: t.id, title: t.title, at: t.createdAt }));
    const saved = history.filter((h) => !live.some((t) => t.id === h.id)).map((h) => ({ id: h.id, title: h.title, at: h.createdAt }));
    const all = [...live, ...saved].filter((x) => !q.trim() || x.title.toLowerCase().includes(q.trim().toLowerCase()));
    const groups = new Map<string, typeof all>();
    for (const x of all) groups.set(bucket(x.at), [...(groups.get(bucket(x.at)) ?? []), x]);
    return BUCKETS.filter((b) => groups.has(b)).map((b) => [b, groups.get(b)!] as const);
  }, [threads, history, q]);

  const open = async (id: string) => {
    if (threads.some((t) => t.id === id)) return useApp.setState({ activeThreadId: id });
    const h = history.find((x) => x.id === id);
    try {
      const msgs = await api.chatMessages(id);
      const system = msgs[0]?.role === 'system' ? splitParts(msgs[0].content).text : undefined;
      const messages = msgs.filter((m) => m.role !== 'system').map((m) => {
        const { text, images } = splitParts(m.content);
        return { role: m.role, content: text, ...(images.length ? { images } : {}) };
      });
      const t: ChatThread = { id, title: h?.title ?? 'Chat', modelId: h?.modelId ?? null, system, createdAt: h?.createdAt, messages };
      useApp.setState((s) => ({ threads: [t, ...s.threads], activeThreadId: id }));
    } catch (e) {
      toast.error((e as Error).message);
    }
  };

  const remove = async (id: string, title: string) => {
    try {
      await api.deleteChat(id);
      useApp.setState((s) => ({ threads: s.threads.filter((t) => t.id !== id), activeThreadId: s.activeThreadId === id ? null : s.activeThreadId, chatHistory: s.chatHistory.filter((c) => c.id !== id) }));
      toast(`Deleted "${title.slice(0, 40)}"`);
    } catch (e) {
      toast.error((e as Error).message);
    }
  };

  const removeBot = async (b: Bot) => {
    await api.patchSettings({ bots: (settings?.bots ?? []).filter((x) => x.id !== b.id) });
    useApp.setState({ settings: await api.settings() });
  };

  return (
    <aside className="flex w-[272px] flex-none flex-col gap-4 overflow-hidden glass rounded-[22px] p-3 max-md:hidden" aria-label="Chats">
      <div className="flex items-center justify-between px-1.5 pt-1">
        <span className="display text-[17px]">Chats</span>
        <button type="button" className="btn btn-sm btn-ghost h-8 w-8 p-0" aria-label="Hide panel" onClick={() => setPanel(false)}>
          <PanelLeftClose size={15} />
        </button>
      </div>

      <button type="button" className="btn w-full justify-start" onClick={() => startChat()}>
        <SquarePen size={14} /> New chat
      </button>

      <section className="flex flex-col gap-1" aria-label="Bots">
        <div className="flex items-center justify-between px-1.5">
          <span className="micro">Bots</span>
          <button type="button" className="btn btn-sm btn-ghost h-7 w-7 p-0" aria-label="New bot" onClick={() => setEditing('new')}>
            <Plus size={14} />
          </button>
        </div>
        {(settings?.bots ?? []).length === 0 ? <p className="px-1.5 text-[12px] leading-[1.5] text-ash">Save instructions you reuse, like a translator or an editor.</p> : null}
        {(settings?.bots ?? []).map((b) => (
          <div key={b.id} className="group flex items-center gap-1 rounded-[12px] pr-1 hover:bg-white/[0.04]">
            <button type="button" className="flex min-w-0 flex-1 items-center gap-2.5 px-2 py-2 text-left text-[13px] text-silver" onClick={() => startChat(b)}>
              <BotIcon size={15} className="flex-none text-steel" />
              <span className="truncate">{b.name}</span>
            </button>
            <button type="button" className="btn btn-sm btn-ghost h-7 w-7 p-0 opacity-0 group-hover:opacity-100 focus-visible:opacity-100" aria-label={`Edit ${b.name}`} onClick={() => setEditing(b)}>
              <Pencil size={12} />
            </button>
            <button type="button" className="btn btn-sm btn-ghost h-7 w-7 p-0 opacity-0 group-hover:opacity-100 focus-visible:opacity-100" aria-label={`Delete ${b.name}`} onClick={() => void removeBot(b)}>
              <Trash2 size={12} />
            </button>
          </div>
        ))}
      </section>

      <section className="flex min-h-0 flex-1 flex-col gap-2" aria-label="History">
        <div className="flex items-center justify-between px-1.5">
          <span className="micro">History</span>
          <button type="button" className="text-[11px] text-ash hover:text-silver" onClick={() => void refreshChats()}>Refresh</button>
        </div>
        <label className="flex items-center gap-2 rounded-[12px] border border-white/[0.08] bg-white/[0.02] px-3">
          <Search size={13} className="text-steel" />
          <input className="h-9 w-full bg-transparent text-[13px] text-white outline-none placeholder:text-ash" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search chats" aria-label="Search chats" />
        </label>
        <div className="-mx-1 min-h-0 flex-1 overflow-y-auto px-1">
          {items.length === 0 ? <p className="px-1.5 py-2 text-[12px] text-ash">{q ? 'No chats match.' : 'Chats are saved on this machine and listed here.'}</p> : null}
          {items.map(([label, list]) => (
            <div key={label} className="mb-3 flex flex-col gap-0.5">
              <span className="px-2 pb-1 text-[11px] text-ash">{label}</span>
              {list.map((c) => (
                <div key={c.id} className={clsx('group flex items-center rounded-[12px] pr-1 transition-colors duration-150', c.id === activeId ? 'bg-white/[0.08] shadow-[inset_0_0_0_1px_rgba(255,255,255,0.08)]' : 'hover:bg-white/[0.04]')}>
                  <button type="button" className={clsx('min-w-0 flex-1 truncate px-3 py-2 text-left text-[13px]', c.id === activeId ? 'text-white' : 'text-fog')} onClick={() => void open(c.id)} aria-current={c.id === activeId ? 'true' : undefined}>
                    {c.title}
                  </button>
                  <button type="button" className="btn btn-sm btn-ghost h-7 w-7 p-0 opacity-0 group-hover:opacity-100 focus-visible:opacity-100" aria-label={`Delete chat ${c.title}`} onClick={() => void remove(c.id, c.title)}>
                    <Trash2 size={12} />
                  </button>
                </div>
              ))}
            </div>
          ))}
        </div>
      </section>

      {editing ? <BotDialog key={editing === 'new' ? 'new' : editing.id} bot={editing === 'new' ? null : editing} open onOpenChange={(v) => !v && setEditing(null)} /> : null}
    </aside>
  );
}

export function setPanel(open: boolean) {
  try {
    localStorage.setItem('insula.panel', open ? '1' : '0');
  } catch {
    /* private mode */
  }
  useApp.setState({ panelOpen: open });
}
