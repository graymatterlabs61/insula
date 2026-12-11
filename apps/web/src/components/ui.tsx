import { Slider as BSlider } from '@base-ui/react/slider';
import { Switch as BSwitch } from '@base-ui/react/switch';
import { Tooltip } from '@base-ui/react/tooltip';
import clsx from 'clsx';
import { useId, type ReactNode } from 'react';
import { TIER_COLOR, TIER_LABEL, TIER_ORDER, type Tier } from '@graymatterlabs/core';
import { MODALITY_LABEL } from '../lib/format.ts';
import type { Provider } from '../lib/providers.ts';
import type { CatalogModel, ModelManifest } from '../lib/types.ts';

// Shell mark: five tapered rays fanning over a curved hinge, black on a Signal Orange tile (the theme accent). Keep in sync with the favicon in index.html.
const RAYS: [number, number][] = [[-58, 12.5], [-29, 16], [0, 18], [29, 16], [58, 12.5]];
const ray = (L: number) => `M-0.55,-2 L-2.2,-${L - 2.2} A2.2 2.2 0 0 1 2.2,-${L - 2.2} L0.55,-2 Z`;
const LOGO_BASE = 'M7.3,22.6 C11,24.1 21,24.1 24.7,22.6 A2.1 2.1 0 0 1 26.8,24.7 A2.1 2.1 0 0 1 24.7,26.8 L7.3,26.8 A2.1 2.1 0 0 1 5.2,24.7 A2.1 2.1 0 0 1 7.3,22.6 Z';

export function Logo({ size = 28 }: { size?: number }) {
  const id = useId();
  return (
    <svg width={size} height={size} viewBox="0 0 32 32" aria-hidden>
      <defs>
        <linearGradient id={`${id}t`} x1="0" y1="0" x2="0" y2="1"><stop offset="0" stopColor="#ff7354" /><stop offset="1" stopColor="#ff5c3c" /></linearGradient>
        <linearGradient id={`${id}b`} x1="0" y1="0" x2="0" y2="1"><stop offset="0" stopColor="#0a0a0a" /><stop offset="1" stopColor="#292929" /></linearGradient>
      </defs>
      <rect x="0.5" y="0.5" width="31" height="31" rx="8.5" fill={`url(#${id}t)`} />
      <g transform="translate(16 23.4)" fill="#000000">
        {RAYS.map(([a, L]) => <path key={a} d={ray(L)} transform={`rotate(${a})`} />)}
      </g>
      <path d={LOGO_BASE} fill={`url(#${id}b)`} />
    </svg>
  );
}

export function GradeBadge({ tier, basis, compact }: { tier: Tier; basis?: 'estimated' | 'measured'; compact?: boolean }) {
  return (
    <span className="grade" data-tier={tier} style={{ ['--g' as string]: TIER_COLOR[tier] }} title={basis === 'measured' ? 'Measured on this machine' : 'Estimated'}>
      {TIER_LABEL[tier]}
      {!compact && basis === 'measured' ? <span className="opacity-70">· measured</span> : null}
    </span>
  );
}

/** Insula's signature: how a set of models grades on this machine, as one segmented gauge that settles left to right. */
export function FitBar({ models, legend = true }: { models: CatalogModel[]; legend?: boolean }) {
  const ready = models.filter((c) => c.manifest.status === 'ready' && c.manifest.modality !== 'safety' && c.grades[c.recommended]);
  const counts = TIER_ORDER.map((t) => ({ t, n: ready.filter((c) => c.grades[c.recommended].tier === t).length }));
  const total = ready.length || 1;
  return (
    <div className="flex flex-col gap-3">
      <div className="flex h-2 gap-[3px]" role="img" aria-label={counts.filter((c) => c.n).map((c) => `${TIER_LABEL[c.t]} ${c.n}`).join(', ')}>
        {counts.filter((c) => c.n).map(({ t, n }, i) => (
          <div key={t} className="fit-seg rounded-full" style={{ flexGrow: n / total, background: TIER_COLOR[t], ['--i' as string]: i }} title={`${TIER_LABEL[t]}: ${n}`} />
        ))}
      </div>
      {legend ? (
        <div className="flex flex-wrap gap-x-4 gap-y-1.5 text-[12px] text-silver">
          {counts.map(({ t, n }) => <span key={t} className="flex items-center gap-1.5"><span className="h-1.5 w-1.5 rounded-full" style={{ background: TIER_COLOR[t] }} />{TIER_LABEL[t]} <span className="tabular text-white">{n}</span></span>)}
        </div>
      ) : null}
    </div>
  );
}

export function ContentBadge({ m }: { m: ModelManifest }) {
  if (m.content === 'filtered') return <span className="badge">Filtered</span>;
  if (m.content === 'unfiltered') return <span className="badge badge-orange">Unfiltered</span>;
  return <span className="badge">Unknown tuning</span>;
}

export function LicenseBadge({ m }: { m: ModelManifest }) {
  const c = m.license.commercial_use;
  return <span className={clsx('badge', c === 'no' && 'badge-warn')}>{c === 'no' ? 'Non-commercial' : c === 'conditional' ? 'Conditions apply' : 'Commercial OK'}</span>;
}

/** The maker's mark on a tile. The SVG is used as a mask, so it takes the text color; no markup from the file is injected. */
export function ProviderLogo({ p, size = 40 }: { p: Provider; size?: number }) {
  const mask = p.logo ? `url("${p.logo}") center / contain no-repeat` : undefined;
  return (
    <span className="grid flex-none place-items-center rounded-[12px] border border-white/[0.08] bg-white/[0.04] text-white" style={{ width: size, height: size }} title={p.label} aria-hidden>
      {mask ? <span className="block bg-current" style={{ width: size * 0.5, height: size * 0.5, mask, WebkitMask: mask }} /> : <span className="text-[13px] font-medium text-silver">{p.label.slice(0, 1).toUpperCase()}</span>}
    </span>
  );
}

/** For models Insula found on this computer: where they came from, in place of a license it cannot know. */
export function FromBadge({ app }: { app: string }) {
  return <span className="badge" title={app === 'Insula' ? 'A file in your Insula models folder' : `Found in ${app}'s folder`}>{app === 'Insula' ? 'Your file' : `From ${app}`}</span>;
}

const CAPS = [['tools', 'Tools'], ['reasoning', 'Thinking'], ['vision', 'Vision'], ['embedding', 'Embedding']] as const;

/** What a chat-family model can do beyond plain chat, always in the same order. */
export function CapabilityBadges({ tasks }: { tasks: readonly string[] }) {
  const caps = CAPS.filter(([t]) => tasks.includes(t));
  if (!caps.length) return null;
  return <span className="inline-flex flex-wrap items-center gap-1.5">{caps.map(([t, label]) => <span key={t} className="badge">{label}</span>)}</span>;
}

export function Switch({ checked, onChange, disabled, label }: { checked: boolean; onChange: (v: boolean) => void; disabled?: boolean; label: string }) {
  return (
    <BSwitch.Root className="switch" checked={checked} onCheckedChange={onChange} disabled={disabled} aria-label={label}>
      <BSwitch.Thumb className="switch-thumb" />
    </BSwitch.Root>
  );
}

export function SliderField({ label, value, min, max, step = 1, onChange, format }: { label: string; value: number; min: number; max: number; step?: number; onChange: (v: number) => void; format?: (v: number) => string }) {
  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex items-center justify-between">
        <span className="micro">{label}</span>
        <span className="tabular text-[12px] text-silver">{format ? format(value) : value}</span>
      </div>
      <BSlider.Root value={value} min={min} max={max} step={step} onValueChange={(v) => onChange(Array.isArray(v) ? v[0] : v)} aria-label={label}>
        <BSlider.Control className="slider-control">
          <BSlider.Track className="slider-track">
            <BSlider.Indicator className="slider-indicator" />
            <BSlider.Thumb className="slider-thumb" />
          </BSlider.Track>
        </BSlider.Control>
      </BSlider.Root>
    </div>
  );
}

export function Tip({ label, children }: { label: string; children: ReactNode }) {
  return (
    <Tooltip.Root>
      <Tooltip.Trigger render={<span className="inline-flex" />}>{children}</Tooltip.Trigger>
      <Tooltip.Portal>
        <Tooltip.Positioner sideOffset={8}>
          <Tooltip.Popup className="popup px-2.5 py-1.5 text-[12px] text-silver">{label}</Tooltip.Popup>
        </Tooltip.Positioner>
      </Tooltip.Portal>
    </Tooltip.Root>
  );
}

export function EmptyState({ title, body, children }: { title: string; body: string; children?: ReactNode }) {
  return (
    <div className="flex flex-col items-center justify-center gap-3 px-6 py-16 text-center">
      <h3 className="display text-[28px] leading-tight">{title}</h3>
      <p className="max-w-[440px] text-fog">{body}</p>
      {children}
    </div>
  );
}

export function modelsFor(catalog: CatalogModel[], modality: ModelManifest['modality'], task?: string) {
  return catalog.filter((c) => c.manifest.modality === modality && (!task || c.manifest.tasks.includes(task as never)));
}

export function SectionTitle({ kicker, title, children }: { kicker?: string; title: string; children?: ReactNode }) {
  return (
    <div className="flex flex-wrap items-end justify-between gap-4">
      <div className="flex flex-col gap-2.5">
        {kicker ? <span className="micro">{kicker}</span> : null}
        <h1 className="display text-[34px] leading-[1.1]">{title}</h1>
      </div>
      {children}
    </div>
  );
}

export { MODALITY_LABEL };
