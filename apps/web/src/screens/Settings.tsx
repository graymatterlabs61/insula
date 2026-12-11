import { Dialog } from '@base-ui/react/dialog';
import { FolderOpen, Lock, RotateCcw, ShieldCheck } from 'lucide-react';
import { useMemo, useState } from 'react';
import { ActivityGraph, type Contribution, type ContributionLevel } from '../components/rare/ActivityGraph.tsx';
import { ThemeSelector, type ThemeOption } from '../components/rare/ThemeSelector.tsx';
import { toast } from '../components/rare/Toast.tsx';
import { FolderPicker } from '../components/FolderPicker.tsx';
import { ProviderLogo, SectionTitle, Switch } from '../components/ui.tsx';
import { fmtGB } from '../lib/format.ts';
import { providerOf } from '../lib/providers.ts';
import { refreshAll, refreshSettings, setTheme, useApp, type Theme } from '../lib/store.ts';

// The previews draw a sidebar and a panel in each theme's own colours.
const THEMES: ThemeOption[] = [
  { value: 'light', label: 'Light', colors: { sidebar: '#ffffff', panel: '#f8f6f2', border: 'rgba(20, 20, 20, 0.08)', strong: '#d9d3cc', muted: '#ece7e0', tile: '#f1ede6' } },
  { value: 'dark', label: 'Dark', colors: { sidebar: '#191614', panel: '#110f0e', border: 'transparent', strong: '#4a4440', muted: '#2a2522', tile: '#24201d' } },
];

const dayKey = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

/** Generations per day over the last year, and the models used most. Counted from outputs on this machine, nothing leaves it. */
function Activity() {
  const outputs = useApp((s) => s.outputs);
  const catalog = useApp((s) => s.catalog);
  // ponytail: counts the 500 newest outputs the app loads; a per-day count from the server if people pass that.
  const { days, top } = useMemo(() => {
    const perDay = new Map<string, number>();
    const perModel = new Map<string, number>();
    for (const o of outputs) {
      const k = dayKey(new Date(o.createdAt));
      perDay.set(k, (perDay.get(k) ?? 0) + 1);
      perModel.set(o.recipe.modelId, (perModel.get(o.recipe.modelId) ?? 0) + 1);
    }
    const max = Math.max(1, ...perDay.values());
    const end = new Date();
    // 53 weeks, starting on a Sunday so each column is one week.
    const d = new Date(end);
    d.setDate(end.getDate() - 52 * 7 - end.getDay());
    const days: Contribution[] = [];
    for (; d <= end; d.setDate(d.getDate() + 1)) {
      const count = perDay.get(dayKey(d)) ?? 0;
      days.push({ date: dayKey(d), count, level: Math.ceil((count / max) * 4) as ContributionLevel });
    }
    const top = [...perModel].sort((a, b) => b[1] - a[1]).slice(0, 5).map(([id, count]) => {
      const m = catalog.find((c) => c.manifest.id === id);
      return { name: m?.manifest.name ?? id, count, logo: m ? <ProviderLogo p={providerOf(m)} size={28} /> : undefined };
    });
    return { days, top };
  }, [outputs, catalog]);
  return <ActivityGraph contributions={days} repos={top} accent="var(--coral)" showMonths />;
}

function Row({ title, body, children }: { title: string; body?: React.ReactNode; children?: React.ReactNode }) {
  return (
    <div className="flex items-start justify-between gap-6 px-5 py-4">
      <div className="flex max-w-[620px] flex-col gap-1">
        <span className="text-[14px]">{title}</span>
        {body ? <span className="text-[12.5px] leading-[1.55] text-fog">{body}</span> : null}
      </div>
      <div className="flex flex-none items-center gap-2">{children}</div>
    </div>
  );
}

export function Settings() {
  const api = useApp((s) => s.api)!;
  const settings = useApp((s) => s.settings);
  const catalog = useApp((s) => s.catalog);
  const downloads = useApp((s) => s.downloads);
  const [confirm, setConfirm] = useState<'unfiltered' | 'adult' | null>(null);
  const [unlockShow, setUnlockShow] = useState(false);
  const pack = catalog.filter((c) => c.manifest.tags.includes('safety-pack'));
  const packMissing = pack.filter((c) => !Object.values(c.installed).some(Boolean));
  const packBusy = Object.values(downloads).some((d) => (d.status === 'queued' || d.status === 'running') && pack.some((c) => c.manifest.id === d.modelId));
  const installPack = async () => {
    try {
      for (const c of packMissing) {
        const d = await api.startDownload(c.manifest.id, c.recommended);
        useApp.setState((st) => ({ downloads: { ...st.downloads, [d.id]: d } }));
      }
    } catch (e) {
      toast.error((e as Error).message);
    }
  };
  const [token, setToken] = useState('');
  const [search, setSearch] = useState({ url: '', key: '' });
  const [bins, setBins] = useState({ llama: settings?.engineBins.llama ?? '', sd: settings?.engineBins.sd ?? '' });
  const [picking, setPicking] = useState<'modelsDir' | 'outputsDir' | null>(null);
  const setFolder = async (key: 'modelsDir' | 'outputsDir', path: string | null) => {
    try {
      await api.patchSettings({ [key]: path });
      await refreshAll();
      setPicking(null);
      toast(path ? `${key === 'modelsDir' ? 'New downloads' : 'New images and videos'} go to ${path}` : 'Back to the default folder');
    } catch (e) {
      toast.error((e as Error).message);
    }
  };
  const voice = useApp((s) => s.voice);
  const theme = useApp((s) => s.theme);
  const setVoice = async (on: boolean) => {
    localStorage.setItem('insula.voice', on ? '1' : '0');
    useApp.setState({ voice: on });
    if (!on) return;
    const asr = catalog.filter((c) => c.manifest.tasks.includes('asr') && c.manifest.status === 'ready');
    if (asr.some((c) => Object.values(c.installed).some(Boolean))) return void toast('Voice input is on. Click the mic in any prompt box.');
    // ponytail: the biggest ASR model that runs well here, else the smallest that runs at all.
    const tier = (c: (typeof asr)[number]) => c.grades[c.recommended]?.tier;
    const bySize = [...asr].sort((a, b) => b.manifest.params_b - a.manifest.params_b);
    const pick = bySize.find((c) => tier(c) === 'best' || tier(c) === 'good') ?? [...bySize].reverse().find((c) => tier(c) !== 'none');
    if (!pick) return void toast.error('No speech-to-text model fits this machine.');
    try {
      await api.startDownload(pick.manifest.id, pick.recommended);
      toast(`Downloading ${pick.manifest.name} for voice input. Progress is under the bell.`);
    } catch (e) {
      toast.error((e as Error).message);
    }
  };
  const setFindOthers = async (on: boolean) => {
    try {
      await api.patchSettings({ findOtherApps: on });
      await api.scanLibrary();
      await refreshAll();
      toast(on ? 'Looking for models in other apps' : 'Not using other apps\' models');
    } catch (e) {
      toast.error((e as Error).message);
    }
  };
  const setOnline = async (onlineModels: boolean) => {
    try {
      await api.patchSettings({ onlineModels });
      await refreshSettings();
    } catch (e) {
      toast.error((e as Error).message);
    }
  };
  if (!settings) return null;
  const s = settings.safety;

  const setUnfiltered = async (enabled: boolean, ok = false) => {
    try {
      await api.setUnfiltered(enabled, ok);
      await refreshAll();
      return true;
    } catch (e) {
      toast.error((e as Error).message);
      return false;
    }
  };
  const setAdult = async (enabled: boolean, ok = false) => {
    let done = false;
    try {
      await api.setAdult(enabled, ok);
      done = true;
    } catch (e) {
      toast.error((e as Error).message);
    }
    await refreshSettings();
    return done;
  };
  // The first 18+ switch-on is a moment: the Normal / 18+ switch appears at the top of Chat, Image and Gallery.
  const locked = !settings.showUnfiltered && !s.adultEnabled;

  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto flex max-w-[960px] flex-col gap-8 px-8 py-8">
        <SectionTitle kicker="Settings" title="Your machine, your rules, two fixed limits." />

        <section className="flex flex-col gap-3">
          <span className="micro">Appearance</span>
          <div className="card px-6 py-5">
            <ThemeSelector themes={THEMES} value={theme} onChange={(v) => setTheme(v as Theme)} />
          </div>
        </section>

        <section className="flex flex-col gap-3">
          <span className="micro">Activity</span>
          <div className="card overflow-x-auto p-1">
            <Activity />
          </div>
        </section>

        <section className="flex flex-col gap-3">
          <span className="micro">Content</span>
          <div className="card divide-y divide-white/[0.06]">
            <Row title="Show Unfiltered models" body="Models with their safety tuning removed, like abliterated chat models. They answer what the originals refuse. Unfiltered image and video models also need the Safety Pack.">
              <Switch label="Show Unfiltered models" checked={settings.showUnfiltered} onChange={(v) => (v ? setConfirm('unfiltered') : void setUnfiltered(false))} />
            </Row>
            <Row
              title="Adult image content"
              body={
                s.adultAvailable
                  ? 'Explicit images of adults. Each output is checked on this machine: anything showing an apparent minor, or made from a photo of a real person, is thrown away. Video is off while this is on.'
                  : s.reason ?? 'Not available.'
              }
            >
              {s.adultAvailable ? (
                <Switch label="Adult image content" checked={s.adultEnabled} onChange={(v) => (v ? setConfirm('adult') : void setAdult(false))} />
              ) : s.missing.length && packMissing.length ? (
                <button type="button" className="btn btn-sm" disabled={packBusy} onClick={() => void installPack()}>
                  {packBusy ? 'Downloading…' : `Install Safety Pack (${fmtGB(packMissing.reduce((a, c) => a + (c.sizes[c.recommended] ?? 0), 0))})`}
                </button>
              ) : (
                <span className="badge"><Lock size={10} className="mr-1" /> Not available</span>
              )}
            </Row>
            <Row
              title="Limits that never switch off"
              body="Insula will not generate sexual content involving minors, and will not make explicit edits of photos of real people. These are built into the app, in every mode."
            >
              <ShieldCheck size={18} className="text-vector-green" />
            </Row>
          </div>
        </section>

        <section className="flex flex-col gap-3" aria-label="Folders">
          <span className="micro">Folders</span>
          <div className="card divide-y divide-white/[0.06]">
            {([
              ['modelsDir', 'Models folder', 'Where new downloads go. Models already in the old folder keep working; it stays listed in Library.', settings.modelsDir, settings.defaultModelsDir],
              ['outputsDir', 'Outputs folder', 'Where new images and videos are saved, with their recipes. Earlier ones stay where they are and still open in Gallery.', settings.outputsDir, settings.defaultOutputsDir],
            ] as const).map(([key, title, body, cur, def]) => (
              <Row key={key} title={title} body={<>{body}<span className="tabular mt-1.5 block truncate text-silver" title={cur}>{cur}</span></>}>
                {cur !== def ? (
                  <button type="button" className="btn btn-sm btn-ghost" onClick={() => void setFolder(key, null)} aria-label={`Reset ${title.toLowerCase()}`}><RotateCcw size={12} /> Default</button>
                ) : null}
                <button type="button" className="btn btn-sm" onClick={() => setPicking(key)} aria-label={`Change ${title.toLowerCase()}`}><FolderOpen size={12} /> Change</button>
              </Row>
            ))}
            <Row
              title="Use models from other apps"
              body="Insula finds the chat models, checkpoints and LoRAs you already have in ComfyUI, LM Studio, Ollama, A1111 and similar apps, and runs them where they are. Nothing is copied. Turn single apps off in Library."
            >
              <Switch label="Use models from other apps" checked={settings.findOtherApps} onChange={(v) => void setFindOthers(v)} />
            </Row>
            <Row
              title="Check for new models online"
              body="Once a day Insula fetches a signed list of new models from GitHub and adds them to Library. While Library is open it also asks Hugging Face for new chat models and the ones you search for. Nothing downloads until you choose a model."
            >
              <Switch label="Check for new models online" checked={settings.onlineModels} onChange={(v) => void setOnline(v)} />
            </Row>
            <Row
              title="Voice input"
              body="Adds a mic to the chat and image prompt boxes. Qwen3 ASR turns speech into text on this machine; nothing is sent anywhere. Turning this on downloads it (2.5 GB, or 1 GB on smaller machines)."
            >
              <Switch label="Voice input" checked={voice} onChange={(v) => void setVoice(v)} />
            </Row>
          </div>
          <FolderPicker
            open={picking !== null}
            onOpenChange={(v) => !v && setPicking(null)}
            title={picking === 'outputsDir' ? 'Choose the outputs folder' : 'Choose the models folder'}
            start={picking ? settings[picking] : undefined}
            onPick={(path) => picking && void setFolder(picking, path)}
          />
        </section>

        <section className="flex flex-col gap-3">
          <span className="micro">Engines</span>
          <div className="card">
            <form
                className="flex flex-col gap-3 px-5 py-4"
                onSubmit={async (e) => {
                  e.preventDefault();
                  await api.patchSettings({ engineBins: { llama: bins.llama || null, sd: bins.sd || null } });
                  toast('Engine paths saved');
                }}
              >
                <span className="text-[14px]">Use your own engine builds</span>
                <span className="text-[12.5px] text-fog">Point Insula at an existing llama-server and sd-server. Leave empty to use the pinned builds.</span>
                <input className="input" value={bins.llama} onChange={(e) => setBins({ ...bins, llama: e.target.value })} placeholder="Path to llama-server" aria-label="llama-server path" />
                <input className="input" value={bins.sd} onChange={(e) => setBins({ ...bins, sd: e.target.value })} placeholder="Path to sd-server" aria-label="sd-server path" />
                <div className="flex justify-end"><button type="submit" className="btn">Save paths</button></div>
              </form>
          </div>
        </section>

        <section className="flex flex-col gap-3">
          <span className="micro">Hugging Face</span>
          <div className="card">
            <form
              className="flex flex-col gap-3 px-5 py-4"
              onSubmit={async (e) => {
                e.preventDefault();
                await api.patchSettings({ hfToken: token || null });
                setToken('');
                await refreshAll();
                toast('Token saved on this machine');
              }}
            >
              <span className="text-[14px]">Access token for gated models</span>
              <span className="text-[12.5px] text-fog">Stored on this machine and sent only to huggingface.co. Current: {settings.hfToken ?? 'none'}.</span>
              <div className="flex gap-2">
                <input className="input" type="password" value={token} onChange={(e) => setToken(e.target.value)} placeholder="hf_..." aria-label="Hugging Face token" autoComplete="off" />
                <button type="submit" className="btn">Save</button>
              </div>
            </form>
          </div>
        </section>

        <section className="flex flex-col gap-3">
          <span className="micro">Web search</span>
          <div className="card">
            <form
              className="flex flex-col gap-3 px-5 py-4"
              onSubmit={async (e) => {
                e.preventDefault();
                try {
                  // Empty fields keep what is saved; "Turn off" below clears both.
                  await api.patchSettings({ ...(search.url.trim() ? { searchUrl: search.url.trim() } : {}), ...(search.key.trim() ? { braveKey: search.key.trim() } : {}) });
                  setSearch({ url: '', key: '' });
                  await refreshSettings();
                  toast('Web search saved');
                } catch (err) {
                  toast.error((err as Error).message);
                }
              }}
            >
              <span className="text-[14px]">Let chat look things up</span>
              <span className="text-[12.5px] text-fog">
                Adds a Web chip to the chat box. When it is on, your message goes to the search service below and the results go to the model with it. Use your own SearXNG (private, free) or a Brave Search API key.
                {' '}Current: {settings.searchUrl ?? (settings.braveKey ? `Brave, ${settings.braveKey}` : 'off')}.
              </span>
              <input className="input" value={search.url} onChange={(e) => setSearch({ ...search, url: e.target.value })} placeholder="SearXNG address, like http://localhost:8888" aria-label="SearXNG address" />
              <input className="input" type="password" value={search.key} onChange={(e) => setSearch({ ...search, key: e.target.value })} placeholder="Brave Search API key" aria-label="Brave Search API key" autoComplete="off" />
              <div className="flex justify-end gap-2">
                {settings.searchUrl || settings.braveKey ? (
                  <button type="button" className="btn btn-ghost" onClick={async () => { await api.patchSettings({ searchUrl: null, braveKey: null }); await refreshSettings(); toast('Web search off'); }}>Turn off</button>
                ) : null}
                <button type="submit" className="btn">Save</button>
              </div>
            </form>
          </div>
        </section>

        <section className="flex flex-col gap-3">
          <span className="micro">Privacy</span>
          <div className="card divide-y divide-white/[0.06]">
            <Row title="Your work stays on this machine" body="No accounts, no telemetry, no prompt logging. Insula only goes online to download models and engines you choose, once a day for a signed list of new models and to Hugging Face's model search while Library is open (switch above), and to your search service when you turn on Web in a chat." />
            <Row title="Files" body={`Models, outputs and settings live in ${settings.home}. Every output gets a recipe file and an AI-generated label in its metadata.`} />
            <Row title="About" body={`Insula ${settings.version} by Gray Matter Labs. Open source under Apache-2.0.`} />
          </div>
        </section>
      </div>

      <Dialog.Root open={confirm !== null} onOpenChange={(o) => !o && setConfirm(null)}>
        <Dialog.Portal>
          <Dialog.Backdrop className="backdrop" />
          <Dialog.Popup className="dialog flex flex-col gap-4">
            <Dialog.Title className="display text-[24px]">{confirm === 'adult' ? 'Turn on adult image content?' : 'Show Unfiltered models?'}</Dialog.Title>
            <Dialog.Description className="text-[13.5px] leading-[1.6] text-fog">
              {confirm === 'adult'
                ? 'Insula will make explicit images of adults when you ask for them. You are responsible for what you make and for following each model\'s license. The two limits stay on. Confirm that you are 18 or older.'
                : 'These models will answer things their original versions refuse. You are responsible for how you use them and for following each model\'s license. Confirm that you are 18 or older.'}
            </Dialog.Description>
            <div className="flex justify-end gap-2">
              <Dialog.Close className="btn">Cancel</Dialog.Close>
              <button
                type="button"
                className="btn btn-primary"
                onClick={async () => {
                  const kind = confirm;
                  const first = locked;
                  setConfirm(null);
                  const ok = await (kind === 'adult' ? setAdult(true, true) : setUnfiltered(true, true));
                  if (ok && first) {
                    setUnlockShow(true);
                    useApp.setState({ unlocked: true });
                  }
                }}
              >
                I am 18 or older
              </button>
            </div>
          </Dialog.Popup>
        </Dialog.Portal>
      </Dialog.Root>

      {unlockShow ? (
        <div className="unlock-moment" role="status" onClick={() => setUnlockShow(false)} onAnimationEnd={(e) => e.animationName === 'unlock-fade' && setUnlockShow(false)}>
          <div className="unlock-card">
            <span className="unlock-badge display">18+</span>
            <span className="display text-[28px]">Unlocked</span>
            <span className="text-[13.5px] leading-[1.6] text-fog">Switch between Normal and 18+ at the top of Chat, Image and Gallery. Insula opens on Normal every time.</span>
          </div>
        </div>
      ) : null}
    </div>
  );
}
