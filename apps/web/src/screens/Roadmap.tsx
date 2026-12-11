import { GradeBadge, SectionTitle } from '../components/ui.tsx';
import { fmtNeed } from '../lib/format.ts';
import { useApp } from '../lib/store.ts';

const COPY = {
  audio: {
    title: 'Music and voice are next.',
    body: 'Audio arrives in v1.2: songs with vocals from a prompt and lyrics, and natural text-to-speech. Here is how the first models will run on this machine.',
  },
  '3d': {
    title: 'From one image to a 3D mesh.',
    body: '3D arrives in v1.2 through an optional ComfyUI engine that Insula attaches to, so your current setup keeps working. Here is how the first model will run on this machine.',
  },
};

export function Roadmap({ kind }: { kind: 'audio' | '3d' }) {
  const catalog = useApp((s) => s.catalog);
  const items = catalog.filter((c) => c.manifest.modality === kind);
  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto flex max-w-[960px] flex-col gap-8 px-8 py-12">
        <SectionTitle kicker={`${kind === 'audio' ? 'Audio' : '3D'} · coming in v1.2`} title={COPY[kind].title} />
        <div className="spectrum-rule w-24" />
        <p className="max-w-[620px] text-[15px] leading-[1.6] text-fog">{COPY[kind].body}</p>
        <div className="grid gap-3 md:grid-cols-2">
          {items.map((c) => {
            const g = c.grades[c.recommended];
            return (
              <div key={c.manifest.id} className="card flex flex-col gap-3 p-[17px]">
                <div className="flex items-center justify-between"><GradeBadge tier={g.tier} basis={g.basis} /><span className="badge">{c.manifest.engine === 'comfyui' ? 'ComfyUI engine' : 'Native engine'}</span></div>
                <h3 className="display text-[19px]">{c.manifest.name}</h3>
                <p className="text-[13px] text-fog">{c.manifest.description}</p>
                <span className="tabular text-[12px] text-silver">{fmtNeed(g)}</span>
                {c.manifest.license.note ? <span className="text-[12px] text-electric-yellow">{c.manifest.license.note}</span> : null}
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
