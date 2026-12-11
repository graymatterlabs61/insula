import { Tooltip } from '@base-ui/react/tooltip';
import { StrictMode, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { Toaster, toast } from './components/rare/Toast.tsx';
import './styles.css';
import { CommandMenu } from './components/CommandMenu.tsx';
import { FirstRun } from './components/FirstRun.tsx';
import { Shell } from './components/Shell.tsx';
import { Logo } from './components/ui.tsx';
import { connectApi } from './lib/api.ts';
import { announceFound } from './lib/found.ts';
import { refreshAll, refreshCatalog, refreshSettings, useApp, type Screen } from './lib/store.ts';
import type { Job, Output, VramSample } from './lib/types.ts';
import { Chat } from './screens/Chat.tsx';
import { Gallery } from './screens/Gallery.tsx';
import { Library } from './screens/Library.tsx';
import { Machine } from './screens/Machine.tsx';
import { Create } from './screens/Create.tsx';
import { Roadmap } from './screens/Roadmap.tsx';
import { Settings } from './screens/Settings.tsx';

const TITLES: Record<Screen, [string, string]> = {
  studio: ['Image', 'Create, edit, uncrop and upscale'],
  chat: ['Chat', 'Local language models'],
  video: ['Video', 'Text and image to video'],
  audio: ['Audio', 'Coming in v1.2'],
  '3d': ['3D', 'Coming in v1.2'],
  library: ['Library', 'Models, grades and downloads'],
  gallery: ['Gallery', 'Everything you made, with recipes'],
  machine: ['Machine', 'Hardware, engines and folders'],
  settings: ['Settings', 'Content, engines, privacy'],
};

function useServerEvents() {
  const api = useApp((s) => s.api);
  useEffect(() => {
    if (!api) return;
    return api.subscribe((type, p) => {
      const set = useApp.setState;
      if (type === 'job.progress') set((s) => (s.jobs[p.id] ? { jobs: { ...s.jobs, [p.id]: { ...s.jobs[p.id], status: 'running', progress: p } } } : {}));
      else if (type === 'job.done') {
        const outs = (p.outputs as Output[]).map((o) => ({ ...o, recipe: o.recipe }));
        const video = outs[0]?.kind === 'video';
        if (outs[0]) {
          toast.success(video ? 'Video ready' : outs.length > 1 ? `${outs.length} images ready` : 'Image ready', {
            id: p.id,
            description: outs[0].recipe.prompt.slice(0, 90),
            action: { label: 'View', onClick: () => (useApp.setState({ viewerId: outs[0].id }), useApp.getState().go(video ? 'video' : 'studio')) },
          });
        }
        set((s) => ({
          jobs: s.jobs[p.id] ? { ...s.jobs, [p.id]: { ...s.jobs[p.id], status: 'completed' } as Job } : s.jobs,
          outputs: [...outs, ...s.outputs.filter((o) => !outs.some((n) => n.id === o.id))],
          activeJobId: s.activeJobId === p.id ? null : s.activeJobId,
          selectedOutputId: s.activeJobId === p.id ? (outs[0]?.id ?? null) : s.selectedOutputId,
        }));
      } else if (type === 'job.failed' || type === 'job.cancelled') {
        if (type === 'job.failed') toast.error(p.error ?? 'Generation failed.', { id: p.id });
        else toast.dismiss(p.id);
        set((s) => ({
          jobs: s.jobs[p.id] ? { ...s.jobs, [p.id]: { ...s.jobs[p.id], status: type === 'job.failed' ? 'failed' : 'cancelled', error: p.error } as Job } : s.jobs,
          activeJobId: s.activeJobId === p.id ? null : s.activeJobId,
        }));
        if (p.code === 'oom') void refreshCatalog();
      } else if (type === 'hardware.sample') {
        const samples = p as VramSample[];
        if (samples[0]) set((s) => ({ vram: [...s.vram.slice(-119), samples[0]] }));
      } else if (type === 'download.progress' || type === 'download.done' || type === 'download.failed') {
        set((s) => ({ downloads: { ...s.downloads, [p.id]: p } }));
        if (type === 'download.done') {
          const done = useApp.getState().catalog.find((c) => c.manifest.id === p.modelId)?.manifest;
          toast(`Downloaded ${done?.name ?? p.modelId}`);
          void refreshCatalog();
          // A finished Safety Pack file can change what Settings offers.
          if (done?.modality === 'safety') void refreshSettings();
        }
        if (type === 'download.failed' && p.error) toast.error(p.error);
      } else if (type === 'outputs.changed') {
        void api.outputs().then((outputs) => useApp.setState({ outputs }));
      } else if (type === 'library.changed') {
        void refreshCatalog();
        announceFound(p?.found);
      }
    });
  }, [api]);
}

function App() {
  const api = useApp((s) => s.api);
  const screen = useApp((s) => s.screen);
  const [offline, setOffline] = useState(false);
  useServerEvents();
  const connect = () => {
    setOffline(false);
    connectApi()
      .then(async (a) => {
        useApp.setState({ api: a });
        await refreshAll();
        a.library().then((l) => announceFound(l.summary.found)).catch(() => {});
      })
      .catch(() => setOffline(true));
  };
  useEffect(() => {
    connect();
    const onHash = () => {
      const h = location.hash.replace('#/', '') as Screen;
      if (TITLES[h]) useApp.setState({ screen: h });
    };
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);
  if (!api && offline) {
    return (
      <div className="grid h-full place-items-center px-6" role="alert">
        <div className="flex max-w-[420px] flex-col items-center gap-4 text-center">
          <Logo size={32} />
          <h1 className="display text-[26px] leading-tight">Insula isn't running.</h1>
          <p className="text-fog">This page talks to the Insula server on your machine, and it didn't answer. Start it again, then retry.</p>
          <code className="tabular rounded-[10px] border border-white/[0.1] px-3 py-2 text-[13px] text-white">npx insula-studio</code>
          <button type="button" className="btn btn-outline" onClick={connect}>Retry</button>
        </div>
      </div>
    );
  }
  if (!api) {
    return (
      <div className="grid h-full place-items-center" role="status">
        <div className="flex w-[220px] flex-col items-center gap-4">
          <Logo size={32} />
          <div className="h-[3px] w-full overflow-hidden rounded-full bg-white/[0.06]"><div className="gauge-sweep" /></div>
          <span className="micro">Reading your machine</span>
        </div>
      </div>
    );
  }
  const [title, subtitle] = TITLES[screen];
  return (
    <Tooltip.Provider delay={400} closeDelay={0}>
      <Shell title={title} subtitle={subtitle}>
        {screen === 'studio' ? <Create kind="image" /> : null}
        {screen === 'video' ? <Create kind="video" /> : null}
        {screen === 'chat' ? <Chat /> : null}
        {screen === 'library' ? <Library /> : null}
        {screen === 'gallery' ? <Gallery /> : null}
        {screen === 'machine' ? <Machine /> : null}
        {screen === 'settings' ? <Settings /> : null}
        {screen === 'audio' ? <Roadmap kind="audio" /> : null}
        {screen === '3d' ? <Roadmap kind="3d" /> : null}
      </Shell>
      <CommandMenu />
      <FirstRun />
      <Toaster position="top-right" offset={{ top: 84, right: 28 }} mobileOffset={{ top: 60 }} />
    </Tooltip.Provider>
  );
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
