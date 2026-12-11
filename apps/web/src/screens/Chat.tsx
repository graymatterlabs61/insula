import { Globe, ImageIcon, Paperclip, RotateCcw } from 'lucide-react';
import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { toast } from '../components/rare/Toast.tsx';
import { startChat } from '../components/ChatPanel.tsx';
import {
  ContextCard, CopyButton, Markdown, ModelCard, ReplyChips, SelectionBar, SlashMenu, SLASH_ICONS, SourceChip, Starters, ThinkingTrace, UserText, withSources,
  type SelectionAction, type SlashCommand, type Source,
} from '../components/ChatParts.tsx';
import { Composer } from '../components/Composer.tsx';
import { AiStatus } from '../components/rare/AiStatus.tsx';
import { ModelPicker, type PickerModel } from '../components/rare/ModelPicker.tsx';
import { StreamingResponse } from '../components/rare/StreamingResponse.tsx';
import { WebSearch } from '../components/rare/WebSearch.tsx';
import { modelsFor, ProviderLogo } from '../components/ui.tsx';
import { fmtNeed, fmtSpeed } from '../lib/format.ts';
import { providerOf } from '../lib/providers.ts';
import { shrinkImage, splitParts } from '../lib/format.ts';
import type { CatalogModel } from '../lib/types.ts';
import { bestModel, refreshChats, useApp, type ChatThread } from '../lib/store.ts';
import type { ChatMsg } from '../lib/types.ts';

type Turn = ChatThread['messages'][number];
/** A turn as the engine takes it: plain text, or text and images in parts. */
const toApi = (m: Pick<Turn, 'role' | 'content' | 'images'>): ChatMsg =>
  m.images?.length ? { role: m.role, content: [{ type: 'text', text: m.content }, ...m.images.map((url) => ({ type: 'image_url' as const, image_url: { url } }))] } : { role: m.role, content: m.content };
/** Text files bigger than this would crowd out the conversation in a 16K-token context. */
const MAX_FILE_CHARS = 40_000;

const newThread = (modelId: string | null): ChatThread => ({ id: crypto.randomUUID(), title: 'New chat', modelId, createdAt: new Date().toISOString(), messages: [] });
const quote = (t: string) => t.split('\n').map((l) => `> ${l}`).join('\n');
const ASK: Record<'explain' | 'simplify' | 'shorten', string> = {
  explain: 'Explain this part of your answer in more detail:',
  simplify: 'Say this more simply, in plain words:',
  shorten: 'Make this shorter and keep the meaning:',
};

// A GFM table: a header row followed by a |---| separator row.
const TABLE = /^\s*\|.*\|\s*\n\s*\|?\s*:?-{3,}/m;

const step = (v: number, cuts: number[]) => 1 + cuts.filter((c) => v >= c).length;

/** A chat model as the picker shows it: grouped by maker, with this machine's speed and the model's size as 1 to 5 bars. */
function toPicker(m: CatalogModel): PickerModel {
  const g = m.grades[m.recommended];
  const p = providerOf(m);
  const tps = g?.speed?.unit === 'tok/s' ? g.speed.value : null;
  return {
    id: m.manifest.id,
    name: m.manifest.name,
    provider: p.label,
    icon: <ProviderLogo p={p} size={16} />,
    description: [m.manifest.content === 'unfiltered' ? 'Unfiltered' : null, g ? fmtNeed(g) : null, g ? fmtSpeed(g) : null].filter(Boolean).join(' · '),
    speed: tps === null ? undefined : step(tps, [8, 20, 40, 80]),
    intelligence: step(m.manifest.params_b, [3, 7, 14, 30]),
  };
}

export function Chat() {
  const api = useApp((s) => s.api)!;
  const catalog = useApp((s) => s.catalog);
  const settings = useApp((s) => s.settings);
  const adult = useApp((s) => s.adult);
  const chatModelId = useApp((s) => s.chatModelId);
  const threads = useApp((s) => s.threads);
  const activeId = useApp((s) => s.activeThreadId);
  const [draft, setDraft] = useState('');
  const [streaming, setStreaming] = useState(false);
  const [picked, setPicked] = useState<{ text: string; at: { x: number; y: number } } | null>(null);
  const [menu, setMenu] = useState({ index: 0, closed: false });
  const [sources, setSources] = useState<Source[]>([]);
  // Web search is per send and off by default; the chip shows only once a search provider is set.
  const [web, setWeb] = useState(false);
  const canSearch = !!(settings?.searchUrl || settings?.braveKey);
  const history = useApp((s) => s.chatHistory);
  const fileRef = useRef<HTMLInputElement>(null);
  const imageRef = useRef<HTMLInputElement>(null);
  const abortRef = useRef<AbortController | null>(null);
  const endRef = useRef<HTMLDivElement>(null);
  const models = modelsFor(catalog, 'llm', 'chat');
  const showUnfiltered = !!settings?.showUnfiltered && adult;
  // The stored pick can go stale (a bot's removed model, a local model that left) or be Unfiltered while Normal is on.
  // Then the best visible chat model stands in, so the chip never says "Choose a model" while one can run,
  // and Normal never sends to a hidden Unfiltered model.
  const usable = models.filter((m) => m.manifest.status !== 'roadmap' && (showUnfiltered || m.manifest.content !== 'unfiltered'));
  const model = usable.find((m) => m.manifest.id === chatModelId) ?? bestModel(usable);
  const modelId = model?.manifest.id ?? null;
  const thread = threads.find((t) => t.id === activeId) ?? null;
  const last = thread?.messages[thread.messages.length - 1];
  const lastReply = [...(thread?.messages ?? [])].reverse().find((m) => m.role === 'assistant' && m.content);

  useEffect(() => {
    endRef.current?.scrollIntoView({ block: 'end' });
  }, [thread?.messages.length, last?.content, last?.reasoning]);

  const update = (id: string, fn: (t: ChatThread) => ChatThread) => useApp.setState((s) => ({ threads: s.threads.map((t) => (t.id === id ? fn(t) : t)) }));

  const send = async (text: string, base?: ChatThread, images?: string[], title?: string) => {
    let t = base ?? thread;
    if (!t) {
      t = newThread(modelId);
      useApp.setState((s) => ({ threads: [t!, ...s.threads], activeThreadId: t!.id }));
    }
    const history: Turn[] = [...t.messages.map(({ role, content, images }) => ({ role, content, images })), { role: 'user', content: text, ...(images?.length ? { images } : {}) }];
    // A bot's instructions go first, as the system message, on every turn.
    const toSend: ChatMsg[] = [...(t.system ? [{ role: 'system' as const, content: t.system }] : []), ...history.map(toApi)];
    const id = t.id;
    update(id, (x) => ({ ...x, title: x.messages.length ? x.title : (title ?? text).slice(0, 60), messages: [...history, { role: 'assistant', content: '', startedAt: Date.now() }] }));
    setDraft('');
    setStreaming(true);
    const ac = new AbortController();
    abortRef.current = ac;
    const patchLast = (fn: (m: ChatThread['messages'][number]) => ChatThread['messages'][number]) =>
      update(id, (x) => ({ ...x, messages: x.messages.map((m, i) => (i === x.messages.length - 1 ? fn(m) : m)) }));
    try {
      await api.chat({ modelId: modelId ?? undefined, messages: toSend, chatId: id, search: web && canSearch }, (e) => {
        if (e.type === 'search') patchLast((m) => ({ ...m, search: { query: e.query ?? '', done: false, sources: [] } }));
        if (e.type === 'sources') patchLast((m) => ({ ...m, search: { query: e.query ?? m.search?.query ?? '', done: true, sources: e.sources ?? [], error: e.error } }));
        if (e.type === 'start' && e.model) patchLast((m) => ({ ...m, model: e.model }));
        if (e.type === 'delta' && e.reasoning) patchLast((m) => ({ ...m, reasoning: (m.reasoning ?? '') + e.reasoning, thinkStart: m.thinkStart ?? Date.now(), firstAt: m.firstAt ?? Date.now() }));
        if (e.type === 'delta' && e.content) patchLast((m) => ({ ...m, content: m.content + e.content, thinkEnd: m.reasoning && !m.thinkEnd ? Date.now() : m.thinkEnd, firstAt: m.firstAt ?? Date.now() }));
        if (e.type === 'done') patchLast((m) => ({ ...m, tps: e.tokensPerSecond }));
        if (e.type === 'error') patchLast((m) => ({ ...m, error: e.error }));
      }, ac.signal);
    } catch (e) {
      if ((e as Error).name !== 'AbortError') {
        patchLast((m) => ({ ...m, error: (e as Error).message }));
        toast.error((e as Error).message);
      }
    } finally {
      setStreaming(false);
      abortRef.current = null;
      void refreshChats();
    }
  };

  const regenerate = () => {
    if (!thread) return;
    const lastUser = [...thread.messages].reverse().find((m) => m.role === 'user');
    if (!lastUser) return;
    const cut = thread.messages.slice(0, thread.messages.lastIndexOf(lastUser));
    const t = { ...thread, messages: cut };
    update(thread.id, () => t);
    void send(lastUser.content, t, lastUser.images);
  };

  const toImage = (text: string) => {
    useApp.getState().setStudio({ prompt: text.slice(0, 1200), mode: 'generate' });
    useApp.getState().go('studio');
  };

  const submit = () => {
    const text = draft.trim();
    const img = text.match(/^\/image\s+([\s\S]+)/);
    if (img) {
      setDraft('');
      return toImage(img[1]);
    }
    const images = sources.filter((s) => s.kind === 'image').map((s) => s.data);
    setSources([]);
    void send(withSources(text, sources), undefined, images, text);
  };

  // Attachments: text files and earlier chats go in as text; images only for a model that can see.
  const canSee = !!model?.manifest.tasks.includes('vision');
  const addFiles = async (files: File[]) => {
    for (const f of files) {
      if (f.type.startsWith('image/')) {
        if (!canSee) {
          toast.error(`${model?.manifest.name ?? 'This model'} cannot see images. Pick a model with vision to attach ${f.name}.`);
          continue;
        }
        const data = await shrinkImage(f).catch(() => null);
        if (!data) toast.error(`Insula could not read ${f.name} as an image.`);
        else setSources((s) => [...s, { kind: 'image', name: f.name, data }]);
        continue;
      }
      const text = await f.text().catch(() => null);
      if (text === null || text.includes('\u0000')) toast.error(`${f.name} is not a text file. Attach text, Markdown, CSV or code.`);
      else if (text.length > MAX_FILE_CHARS) toast.error(`${f.name} is too long for the model to read at once (${Math.round(text.length / 1000)}K characters; up to ${MAX_FILE_CHARS / 1000}K fit). Attach a part of it.`);
      else setSources((s) => [...s, { kind: 'file', name: f.name, data: text }]);
    }
  };
  const attachChat = async (id: string, title: string) => {
    try {
      const msgs = await api.chatMessages(id);
      const text = msgs
        .filter((m) => m.role !== 'system')
        .map((m) => `${m.role === 'user' ? 'Me' : 'Assistant'}: ${splitParts(m.content).text}`)
        .join('\n\n');
      if (text.length > MAX_FILE_CHARS) return toast.error(`"${title}" is too long to attach (${Math.round(text.length / 1000)}K characters).`);
      setSources((s) => [...s, { kind: 'chat', name: title, data: text }]);
    } catch (e) {
      toast.error((e as Error).message);
    }
  };

  // The / menu opens while the box holds only "/" and a partial command; the @ menu while the last word starts with "@".
  const slash = draft.match(/^\/(\w*)$/)?.[1];
  const at = slash === undefined ? draft.match(/(?:^|\s)@([^\s@]*)$/)?.[1] : undefined;
  const commands: SlashCommand[] =
    slash !== undefined
      ? [
          { id: 'image', label: 'Make an image', hint: 'Sends what you type after it to Studio', icon: SLASH_ICONS.image },
          { id: 'new', label: 'New chat', hint: 'Start over with an empty chat', icon: SLASH_ICONS.new },
          { id: 'retry', label: 'Retry', hint: 'Write the last answer again', icon: SLASH_ICONS.retry, disabled: !lastReply || streaming },
          { id: 'copy', label: 'Copy answer', hint: 'Copy the last answer', icon: SLASH_ICONS.copy, disabled: !lastReply },
        ].filter((c) => c.id.startsWith(slash))
      : at !== undefined
        ? [
            { id: 'file', name: 'File', label: 'from your computer', hint: 'Text, Markdown, CSV or code the model reads with your message', icon: SLASH_ICONS.file },
            {
              id: 'picture', name: 'Image', label: 'for the model to look at', icon: SLASH_ICONS.picture,
              hint: canSee ? 'A photo or screenshot' : `${model?.manifest.name ?? 'This model'} cannot see images`, disabled: !canSee,
            },
            ...history
              .filter((h) => h.id !== thread?.id && h.title.toLowerCase().includes(at.toLowerCase()))
              .slice(0, 5)
              .map((h) => ({ id: `chat:${h.id}`, name: h.title, label: '', hint: 'Earlier chat', icon: SLASH_ICONS.chat })),
          ].filter((c) => !at || c.id.startsWith('chat:') || (c.name ?? '').toLowerCase().startsWith(at.toLowerCase()))
        : [];
  const menuOpen = (slash !== undefined || at !== undefined) && !menu.closed && commands.length > 0;
  const menuKey = slash !== undefined ? `/${slash}` : at !== undefined ? `@${at}` : '';
  useEffect(() => setMenu({ index: 0, closed: false }), [menuKey]);

  const run = (c: SlashCommand) => {
    if (c.disabled) return;
    if (at !== undefined) {
      setDraft(draft.replace(/@[^\s@]*$/, ''));
      if (c.id === 'file') fileRef.current?.click();
      else if (c.id === 'picture') imageRef.current?.click();
      else void attachChat(c.id.slice(5), c.name ?? 'Chat');
      return;
    }
    if (c.id === 'image') return setDraft('/image ');
    setDraft('');
    if (c.id === 'new') startChat();
    if (c.id === 'retry') regenerate();
    if (c.id === 'copy' && lastReply) void navigator.clipboard.writeText(lastReply.content).then(() => toast.success('Answer copied'));
  };

  const onKey = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    // Backspace in an empty box takes off the last attachment.
    if (e.key === 'Backspace' && !draft && sources.length) return setSources((s) => s.slice(0, -1));
    if (!menuOpen) return;
    const n = commands.length;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      setMenu((m) => ({ ...m, index: (m.index + (e.key === 'ArrowDown' ? 1 : n - 1)) % n }));
    } else if (e.key === 'Enter' || e.key === 'Tab') {
      e.preventDefault();
      run(commands[Math.min(menu.index, n - 1)]);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      setMenu((m) => ({ ...m, closed: true }));
    }
  };

  // Text picked inside a reply gets a floating bar of follow-up actions.
  const onSelect = () => {
    const sel = window.getSelection();
    const text = sel?.toString().trim();
    const node = sel?.anchorNode;
    const el = node instanceof Element ? node : node?.parentElement;
    if (!sel || !text || !sel.rangeCount || !el?.closest('[data-reply]')) return setPicked(null);
    const r = sel.getRangeAt(0).getBoundingClientRect();
    setPicked({ text, at: { x: Math.min(Math.max(r.left + r.width / 2, 200), window.innerWidth - 200), y: Math.max(r.top, 56) } });
  };
  const act = (a: SelectionAction) => {
    if (!picked) return;
    const text = picked.text;
    window.getSelection()?.removeAllRanges();
    setPicked(null);
    if (a === 'copy') return void navigator.clipboard.writeText(text).then(() => toast.success('Copied'));
    if (a === 'image') return toImage(text);
    void send(`${ASK[a]}\n\n${quote(text)}`);
  };

  const focusBox = (text: string) => {
    setDraft(text);
    requestAnimationFrame(() => {
      const ta = document.querySelector<HTMLTextAreaElement>('textarea[aria-label="Prompt"]');
      ta?.focus();
      ta?.setSelectionRange(text.length, text.length);
    });
  };

  return (
    <div className="flex h-full flex-col">
      <section className="flex min-h-0 flex-1 flex-col">
        <div className="min-h-0 flex-1 overflow-y-auto" onMouseUp={onSelect} onKeyUp={onSelect} onScroll={() => picked && setPicked(null)}>
          <div className="mx-auto flex w-full max-w-[760px] flex-col gap-6 px-6 py-8">
            {!thread || thread.messages.length === 0 ? (
              <div className="flex flex-col items-center gap-4 py-12 text-center">
                <span className="micro">{thread?.botName ? 'Bot' : 'Chat'}</span>
                <h2 className="display text-[45px] leading-[1.05]">{thread?.botName ?? 'Ask anything. It stays here.'}</h2>
                <p className="max-w-[460px] text-fog">Runs on your own hardware. Type @ to attach a file or an earlier chat, / for commands, or pick text in an answer to explain it.</p>
                {thread?.system ? <ContextCard title="Bot instructions" text={thread.system} /> : null}
                {model ? <ModelCard model={model} models={models} onUse={(id) => useApp.setState({ chatModelId: id })} /> : null}
                {!thread?.system ? <Starters onPick={focusBox} /> : null}
              </div>
            ) : (
              thread.messages.map((m, i) => {
                const live = streaming && i === thread.messages.length - 1;
                return m.role === 'user' ? (
                  <div key={i} className="enter ml-auto max-w-[85%] rounded-[17px] border border-white/[0.08] bg-carbon px-4 py-2.5 text-[14px] leading-[1.6] whitespace-pre-wrap">
                    <UserText text={m.content} images={m.images} />
                  </div>
                ) : (
                  <div key={i} className="enter group flex flex-col gap-2.5" data-reply>
                    {m.search && (m.search.sources.length || !m.search.done) ? (
                      <WebSearch query={m.search.query} sources={m.search.sources} status={m.search.done ? 'done' : 'searching'} />
                    ) : null}
                    {m.search?.error ? <p className="text-[12.5px] text-fog">Web search: {m.search.error}</p> : null}
                    {m.reasoning ? <ThinkingTrace text={m.reasoning} since={m.thinkStart} until={m.thinkEnd} live={live && !m.content} /> : null}
                    {m.content ? (
                      // ponytail: Rare's renderer has no tables, so a reply with one keeps the GFM renderer.
                      TABLE.test(m.content) ? <Markdown text={m.content} streaming={live} /> : <StreamingResponse text={m.content} status={live ? 'streaming' : 'done'} speed={40} actions={false} className="text-[14.5px]" />
                    ) : live && !m.reasoning ? (
                      m.search && !m.search.done ? <AiStatus state="researching" label="Searching the web" detail={m.search.query} /> : <AiStatus state="thinking" label="Waiting for the model" />
                    ) : null}
                    {m.error ? <p className="text-[12.5px] text-ember">{m.error}</p> : null}
                    {m.content && !live ? (
                      <div className="flex flex-col gap-2">
                        <ReplyChips model={m.model} ttfMs={m.firstAt && m.startedAt ? m.firstAt - m.startedAt : undefined} tps={m.tps} words={m.content.trim().split(/\s+/).length} />
                        <div className="flex items-center gap-1 text-steel">
                          <CopyButton text={m.content} />
                          {i === thread.messages.length - 1 ? (
                            <button type="button" className="btn btn-sm btn-ghost" onClick={regenerate} aria-label="Regenerate"><RotateCcw size={13} /></button>
                          ) : null}
                          <button type="button" className="btn btn-sm btn-ghost" onClick={() => toImage(m.content)}><ImageIcon size={13} /> Make this an image</button>
                        </div>
                      </div>
                    ) : null}
                  </div>
                );
              })
            )}
            <div ref={endRef} />
          </div>
        </div>
        {picked ? <SelectionBar at={picked.at} busy={streaming} onAction={act} /> : null}
        <div className="mx-auto w-full max-w-[800px] px-6 pb-6">
          <Composer
            value={draft}
            onChange={setDraft}
            onSubmit={submit}
            busy={streaming}
            onStop={() => abortRef.current?.abort()}
            placeholder="Message your local model. @ to attach, / for commands"
            submitLabel="Send"
            enterSends
            onKey={onKey}
            onFiles={(f) => void addFiles(f)}
            attachments={sources.length ? sources.map((s, i) => <SourceChip key={`${s.name}-${i}`} s={s} onRemove={() => setSources((x) => x.filter((_, j) => j !== i))} />) : null}
            above={
              menuOpen ? (
                <SlashMenu
                  title={at !== undefined ? 'Attach' : 'Commands'}
                  items={commands}
                  active={Math.min(menu.index, commands.length - 1)}
                  onPick={run}
                  onHover={(i) => setMenu((m) => ({ ...m, index: i }))}
                />
              ) : null
            }
            chips={
              <>
                {usable.length ? <ModelPicker models={usable.map(toPicker)} value={modelId ?? undefined} onChange={(id) => useApp.setState({ chatModelId: id })} /> : null}
                <button type="button" className="btn btn-sm btn-ghost text-steel" onClick={() => setDraft((d) => (d && !d.endsWith(' ') ? `${d} @` : `${d}@`))} aria-label="Attach">
                  <Paperclip size={13} /> Attach
                </button>
                {canSearch ? (
                  <button type="button" className={`btn btn-sm ${web ? '' : 'btn-ghost text-steel'}`} onClick={() => setWeb((v) => !v)} aria-pressed={web} title="Look this up on the web first">
                    <Globe size={13} /> Web
                  </button>
                ) : null}
              </>
            }
          />
          <input ref={fileRef} type="file" multiple hidden accept=".txt,.md,.markdown,.csv,.tsv,.json,.jsonl,.xml,.yaml,.yml,.toml,.ini,.log,.html,.css,.js,.jsx,.ts,.tsx,.py,.rb,.go,.rs,.java,.kt,.c,.h,.cpp,.hpp,.cs,.php,.swift,.sh,.ps1,.sql,text/*" onChange={(e) => (void addFiles([...(e.target.files ?? [])]), (e.target.value = ''))} />
          <input ref={imageRef} type="file" multiple hidden accept="image/*" onChange={(e) => (void addFiles([...(e.target.files ?? [])]), (e.target.value = ''))} />
        </div>
      </section>
    </div>
  );
}
