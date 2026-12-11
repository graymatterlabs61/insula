import clsx from 'clsx';
import { Tooltip } from '@base-ui/react/tooltip';
import { MessageSquare, Moon, PanelLeftOpen, Sun } from 'lucide-react';
import { ChatPanel, setPanel } from './ChatPanel.tsx';
import { CpuIcon, GalleryIcon, ImageIcon, ModelsIcon, SettingsIcon, VideoIcon } from './icons.tsx';
import { NotificationCenter } from './NotificationCenter.tsx';
import type { ComponentType, ReactNode } from 'react';
import { pickDefaults, setTheme, useApp, type Screen } from '../lib/store.ts';
import { shortGpu } from '../lib/format.ts';
import { Logo } from './ui.tsx';
import { VramMeter } from './VramMeter.tsx';

const NAV: { id: Screen; label: string; icon: ComponentType<{ size?: number; strokeWidth?: number }>; group: 0 | 1 | 2 }[] = [
  { id: 'chat', label: 'Chat', icon: MessageSquare, group: 0 },
  { id: 'studio', label: 'Image', icon: ImageIcon, group: 0 },
  { id: 'video', label: 'Video', icon: VideoIcon, group: 0 },
  { id: 'library', label: 'Library', icon: ModelsIcon, group: 1 },
  { id: 'gallery', label: 'Gallery', icon: GalleryIcon, group: 1 },
  { id: 'machine', label: 'Machine', icon: CpuIcon, group: 1 },
  { id: 'settings', label: 'Settings', icon: SettingsIcon, group: 2 },
];

function RailItem({ n }: { n: (typeof NAV)[number] }) {
  const screen = useApp((s) => s.screen);
  const go = useApp((s) => s.go);
  const Icon = n.icon;
  const on = screen === n.id;
  return (
    <Tooltip.Root>
      <Tooltip.Trigger
        render={<button type="button" />}
        onClick={() => go(n.id)}
        aria-label={n.label}
        aria-current={on ? 'page' : undefined}
        className={clsx(
          'relative grid h-11 w-11 place-items-center rounded-[14px] transition-[background-color,color,transform] duration-150 active:scale-[0.97]',
          on ? 'bg-[var(--on-bg)] text-[var(--on-fg)] shadow-[0_6px_16px_rgba(0,0,0,0.12)]' : 'text-fog hover:bg-white/[0.06] hover:text-white',
        )}
      >
        <Icon size={18} strokeWidth={1.7} />
      </Tooltip.Trigger>
      <Tooltip.Portal>
        <Tooltip.Positioner side="right" sideOffset={12}>
          <Tooltip.Popup className="popup px-2.5 py-1.5 text-[12px] text-silver">{n.label}</Tooltip.Popup>
        </Tooltip.Positioner>
      </Tooltip.Portal>
    </Tooltip.Root>
  );
}

/** Icon rail: logo, the makers that work today, then tools, then Settings in its own block.
 *  Roadmap makers (Audio, 3D) live as Library filters and in the command menu, not here. */
function Rail() {
  const go = useApp((s) => s.go);
  return (
    <nav className="flex w-[64px] flex-none flex-col gap-3 max-md:hidden" aria-label="Main">
      <div className="glass flex flex-1 flex-col items-center gap-1.5 rounded-[22px] py-3">
        <button type="button" className="mb-1 grid h-11 w-11 place-items-center rounded-[14px] active:scale-[0.97]" onClick={() => go('studio')} aria-label="Insula home" title="Insula by Gray Matter Labs">
          <Logo size={28} />
        </button>
        <div className="mb-1 h-px w-7 bg-white/[0.1]" />
        {NAV.filter((n) => n.group === 0).map((n) => <RailItem key={n.id} n={n} />)}
        <div className="my-1.5 h-px w-7 bg-white/[0.1]" />
        {NAV.filter((n) => n.group === 1).map((n) => <RailItem key={n.id} n={n} />)}
      </div>
      <div className="glass flex flex-col items-center rounded-[22px] py-2.5">
        {NAV.filter((n) => n.group === 2).map((n) => <RailItem key={n.id} n={n} />)}
      </div>
    </nav>
  );
}

/** Phones: the rail becomes a bottom bar with the same items. */
function BottomBar() {
  const screen = useApp((s) => s.screen);
  const go = useApp((s) => s.go);
  return (
    <nav className="glass fixed inset-x-0 bottom-0 z-20 flex rounded-none border-x-0 border-b-0 pb-[env(safe-area-inset-bottom)] md:hidden" aria-label="Main">
      {NAV.map((n) => {
        const Icon = n.icon;
        const on = screen === n.id;
        return (
          <button key={n.id} type="button" onClick={() => go(n.id)} aria-current={on ? 'page' : undefined} className={clsx('relative flex h-[60px] flex-1 flex-col items-center justify-center gap-1 text-[10px] font-medium transition-colors duration-150 active:scale-[0.96]', on ? 'text-white' : 'text-steel')}>
            {on ? <span className="absolute inset-x-[30%] top-0 h-[2px] rounded-full bg-signal-orange" /> : null}
            <Icon size={19} strokeWidth={1.6} />
            {n.label}
          </button>
        );
      })}
    </nav>
  );
}

function ThemeToggle() {
  const theme = useApp((s) => s.theme);
  const next = theme === 'dark' ? 'light' : 'dark';
  return (
    <button type="button" className="orb orb-quiet h-9 w-9" onClick={() => setTheme(next)} aria-label={`Switch to ${next} theme`} title={`Switch to ${next} theme`}>
      {theme === 'dark' ? <Sun size={16} strokeWidth={1.8} /> : <Moon size={16} strokeWidth={1.8} />}
    </button>
  );
}

/** Image and Video: the example wall or the user's own outputs. */
function WallTabs() {
  const tab = useApp((s) => s.wall);
  const set = useApp((s) => s.set);
  return (
    <div className="seg" role="tablist" aria-label="Views">
      <button type="button" role="tab" aria-selected={tab === 'discover'} onClick={() => set({ wall: 'discover' })}>Discover</button>
      <button type="button" role="tab" aria-selected={tab === 'mine'} onClick={() => set({ wall: 'mine' })}>My creations</button>
    </div>
  );
}

const ADULT_SCREENS: Screen[] = ['chat', 'studio', 'video', 'gallery'];

/** Normal / 18+. Appears once 18+ is turned on in Settings (after the age confirmation there), and starts on Normal every launch.
 *  18+ shows Unfiltered models and the 18+ creations; Normal hides both and sends jobs under normal rules. */
function AdultSwitch() {
  const screen = useApp((s) => s.screen);
  const adult = useApp((s) => s.adult);
  const unlocked = useApp((s) => s.unlocked);
  const set = useApp((s) => s.set);
  // ponytail: video frames cannot be checked yet, so the server refuses 18+ video; the switch says so instead of failing later.
  const video = screen === 'video';
  // Back to Normal: drop an Unfiltered chat model so the next message never goes to it.
  const toNormal = () => {
    const st = useApp.getState();
    const chat = st.catalog.find((c) => c.manifest.id === st.chatModelId);
    set({ adult: false, ...(chat?.manifest.content === 'unfiltered' ? { chatModelId: null } : {}) });
    pickDefaults();
  };
  return (
    <div className={clsx('seg seg-adult', unlocked && 'unlock')} role="tablist" aria-label="Content" onAnimationEnd={() => set({ unlocked: false })}>
      <button type="button" role="tab" aria-selected={!adult || video} onClick={toNormal}>Normal</button>
      <button type="button" role="tab" aria-selected={adult && !video} disabled={video} title={video ? '18+ video needs frame checks, which come in a later version' : 'Show Unfiltered models and 18+ creations'} onClick={() => set({ adult: true })}>18+</button>
    </div>
  );
}

export function Shell({ children, title, subtitle }: { children: ReactNode; title: string; subtitle?: string }) {
  const hw = useApp((s) => s.hardware);
  const screen = useApp((s) => s.screen);
  const panelOpen = useApp((s) => s.panelOpen);
  const settings = useApp((s) => s.settings);
  const withPanel = screen === 'chat';
  const wall = screen === 'studio' || screen === 'video';
  const adultShown = !!settings && (settings.showUnfiltered || settings.safety.adultEnabled) && ADULT_SCREENS.includes(screen);
  return (
    <div className="flex h-full gap-3 p-3 max-md:gap-0 max-md:p-0 max-md:pb-[calc(60px+env(safe-area-inset-bottom))]">
      <div className="wash" aria-hidden><i /><i /><i /><i /></div>
      <Rail />
      <BottomBar />
      {withPanel && panelOpen ? <ChatPanel /> : null}
      <div className="flex min-w-0 flex-1 flex-col gap-3 max-md:gap-0">
        <header className="glass relative flex h-[60px] flex-none items-center justify-between gap-4 rounded-[22px] pl-5 pr-3 max-md:gap-2 max-md:rounded-none max-md:border-x-0 max-md:border-t-0 max-md:px-4">
          <div className="flex min-w-0 items-center gap-3">
            {withPanel && !panelOpen ? (
              <button type="button" className="btn btn-sm btn-ghost h-8 w-8 p-0" aria-label="Show panel" onClick={() => setPanel(true)}>
                <PanelLeftOpen size={15} />
              </button>
            ) : null}
            <span className="display truncate text-[18px]">{title}</span>
            {subtitle ? <span className="hidden truncate text-[12px] text-steel md:inline">{subtitle}</span> : null}
          </div>
          <div className="flex items-center gap-2">
            {hw?.device ? <span className="hidden text-[12px] text-fog lg:inline" title={hw.device.name}>{shortGpu(hw.device.name)}</span> : null}
            <span className="contents max-md:hidden"><VramMeter /></span>
            <ThemeToggle />
            <NotificationCenter />
          </div>
        </header>
        {wall || adultShown ? (
          <div className="relative flex flex-none items-center gap-3 px-4 max-md:pt-2">
            {wall ? <WallTabs /> : null}
            {adultShown ? <div className="ml-auto lg:absolute lg:left-1/2 lg:-translate-x-1/2"><AdultSwitch /></div> : null}
          </div>
        ) : null}
        <main className="min-h-0 flex-1 overflow-hidden">{children}</main>
      </div>
    </div>
  );
}
