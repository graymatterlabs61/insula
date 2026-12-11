import { Download, FolderPlus, RefreshCw, RotateCcw } from 'lucide-react';
import { useEffect, useState } from 'react';
import { toast } from '../components/rare/Toast.tsx';
import { FitBar, SectionTitle } from '../components/ui.tsx';
import { VramMeter } from '../components/VramMeter.tsx';
import { refreshAll, useApp } from '../lib/store.ts';
import type { EnginesResp } from '../lib/types.ts';

export function Machine() {
  const api = useApp((s) => s.api)!;
  const hw = useApp((s) => s.hardware);
  const catalog = useApp((s) => s.catalog);
  const settings = useApp((s) => s.settings);
  const [engines, setEngines] = useState<EnginesResp | null>(null);
  const [folders, setFolders] = useState<Awaited<ReturnType<typeof api.folders>> | null>(null);
  const [path, setPath] = useState('');
  const [installing, setInstalling] = useState<string | null>(null);

  const load = async () => {
    const [e, f] = await Promise.all([api.engines(), api.folders()]);
    setEngines(e);
    setFolders(f);
  };
  useEffect(() => {
    void load();
  }, [api]);

  if (!hw) return null;
  const d = hw.device;
  const p = hw.profile;

  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto flex max-w-[1100px] flex-col gap-8 px-8 py-8">
        <SectionTitle kicker="Machine" title={d ? d.name : 'No GPU found'}>
          <button type="button" className="btn" onClick={async () => { await api.rescan(); await refreshAll(); toast('Hardware rescanned'); }}><RefreshCw size={13} /> Rescan</button>
        </SectionTitle>

        <div className="panel grid gap-6 p-6 md:grid-cols-[1.2fr_1fr]">
          <div className="flex flex-col gap-5">
            <div className="grid grid-cols-2 gap-4 text-[13px] md:grid-cols-3">
              {[
                ['Memory for models', `${(hw.budgetMB / 1024).toFixed(1)} GB`],
                ['GPU memory', d ? `${(d.memTotalMB / 1024).toFixed(1)} GB${d.kind === 'unified' ? ' unified' : ''}` : 'None'],
                ['Backend', d ? `${d.backend.toUpperCase()}${d.backendStatus === 'experimental' ? ' (experimental)' : ''}` : 'CPU'],
                ['CPU', `${p.cpu.model}`],
                ['Cores', `${p.cpu.cores} cores, ${p.cpu.threads} threads`],
                ['System RAM', `${(p.ramTotalMB / 1024).toFixed(0)} GB (${(p.ramFreeMB / 1024).toFixed(1)} free)`],
              ].map(([k, v]) => (
                <div key={k} className="flex flex-col gap-1"><span className="micro">{k}</span><span className="text-white">{v}</span></div>
              ))}
            </div>
            {p.notes.map((n) => <p key={n} className="text-[12.5px] text-fog">{n}</p>)}
          </div>
          <div className="flex flex-col gap-3">
            <span className="micro">Live GPU memory</span>
            <VramMeter wide />
          </div>
        </div>

        <section className="flex flex-col gap-3">
          <span className="micro">What the catalog can do here</span>
          <FitBar models={catalog} />
        </section>

        <section className="flex flex-col gap-3">
          <span className="micro">Engines</span>
          <div className="grid gap-3 md:grid-cols-2">
            {engines?.engines.map((e) => (
              <div key={e.id} className="card flex flex-col gap-2 p-[17px]">
                <div className="flex items-center justify-between">
                  <span className="text-[14px]">{e.id === 'llama' ? 'llama.cpp (chat)' : 'stable-diffusion.cpp (image, video)'}</span>
                  <span className="flex items-center gap-2 text-[12px] text-silver">
                    <span className="h-2 w-2 rounded-full" style={{ background: e.state === 'ready' ? 'var(--ok)' : e.state === 'starting' ? 'var(--warn)' : e.state === 'error' ? 'var(--coral)' : 'var(--faint)' }} />
                    {e.state}
                  </span>
                </div>
                {e.message ? <p className="text-[12px] text-fog">{e.message}</p> : null}
                {e.id === 'llama' || e.id === 'sd' ? (
                  <div className="flex justify-end gap-2">
                    {!engines.bins[e.id] && engines.lock?.[e.id] ? (
                      <button type="button" className="btn btn-sm btn-outline" disabled={installing === e.id} onClick={async () => {
                        setInstalling(e.id);
                        try { await api.installEngine(e.id); toast(`Installed ${e.id === 'llama' ? 'llama.cpp' : 'stable-diffusion.cpp'} ${engines.lock?.[e.id as 'llama' | 'sd']}`); } catch (err) { toast.error((err as Error).message); }
                        setInstalling(null);
                        await load();
                      }}><Download size={12} /> {installing === e.id ? 'Installing…' : 'Install'}</button>
                    ) : null}
                    <button type="button" className="btn btn-sm" onClick={async () => { try { await api.restartEngine(e.id); } catch (err) { toast.error((err as Error).message); } await load(); }}><RotateCcw size={12} /> Restart</button>
                  </div>
                ) : null}
              </div>
            ))}
          </div>
          {engines?.lock ? <p className="text-[12px] text-steel">Pinned: llama.cpp {engines.lock.llama ?? 'not pinned'}, stable-diffusion.cpp {engines.lock.sd ?? 'not pinned'}. Build for this machine: {engines.key}.</p> : null}
        </section>

        <section className="flex flex-col gap-3" aria-label="Measure this machine">
          <span className="micro">Measure this machine</span>
          <p className="text-[13px] leading-[1.55] text-fog">
            Grades start as estimates. Every image you make records real timings here, and a benchmark measures every installed model in one go. Share the file it writes so the same GPU shows measured numbers for everyone.
          </p>
          <div className="card flex flex-wrap items-center justify-between gap-3 px-4 py-3">
            <code className="tabular text-[13px] text-white">npx insula-studio bench</code>
            {d ? (
              <a className="btn btn-sm btn-outline" href="/api/measurements/export" download="insula-measurements.json">Export measurements</a>
            ) : null}
          </div>
          {hw?.measurementWarnings?.length ? (
            <ul className="flex flex-col gap-1 text-[12px] text-steel">{hw.measurementWarnings.map((w) => <li key={w}>{w}</li>)}</ul>
          ) : null}
        </section>

        <section className="flex flex-col gap-3">
          <span className="micro">Model folders</span>
          <p className="text-[13px] text-fog">Insula reads models where they already are. Nothing is moved or copied.</p>
          <div className="card divide-y divide-white/[0.06]">
            {folders?.roots.map((r) => (
              <div key={r.path} className="flex items-center justify-between gap-3 px-4 py-3 text-[13px]">
                <span className="truncate text-silver">{r.path}</span>
                <span className="flex items-center gap-2"><span className="badge">{r.auto ? `From ${r.source}` : r.source}</span>{r.auto ? <button type="button" className="btn btn-sm btn-ghost" onClick={() => useApp.getState().go('library')}>Manage</button> : r.source !== 'Insula' ? <button type="button" className="btn btn-sm btn-ghost" onClick={async () => { await api.forget(r.path); await load(); }}>Remove</button> : null}</span>
              </div>
            ))}
          </div>
          {!settings?.findOtherApps && folders?.candidates.filter((c) => !c.adopted).length ? (
            <div className="flex flex-col gap-2">
              <span className="text-[12px] text-steel">Found on this machine</span>
              {folders.candidates.filter((c) => !c.adopted).map((c) => (
                <div key={c.path} className="card flex items-center justify-between gap-3 px-4 py-3 text-[13px]">
                  <span className="truncate">{c.source}<span className="ml-2 text-steel">{c.path}</span></span>
                  <button type="button" className="btn btn-sm btn-outline" onClick={async () => { try { await api.adopt(c.path, c.source); await load(); await refreshAll(); toast(`Using models from ${c.source}`); } catch (e) { toast.error((e as Error).message); } }}>Use these models</button>
                </div>
              ))}
            </div>
          ) : null}
          <form className="flex gap-2" onSubmit={async (e) => { e.preventDefault(); if (!path.trim()) return; try { await api.adopt(path.trim()); setPath(''); await load(); await refreshAll(); } catch (err) { toast.error((err as Error).message); } }}>
            <input className="input" value={path} onChange={(e) => setPath(e.target.value)} placeholder={'Add any folder, e.g. D:\\AI\\models'} aria-label="Folder path" />
            <button type="submit" className="btn"><FolderPlus size={13} /> Add</button>
          </form>
        </section>
      </div>
    </div>
  );
}
