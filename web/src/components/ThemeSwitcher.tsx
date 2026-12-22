import { useState } from 'react';
import { Monitor, Moon, Sun } from 'lucide-react';
import { useTheme, type ThemePreference } from '../lib/theme';
import { DetailMenu, MenuItem } from './detail/DetailMenu';

interface Props {
  /** 'compact' shows icon-only segmented pill on sm+ and a cycle icon on mobile; 'labeled' shows text labels too */
  variant?: 'compact' | 'labeled';
  /** Expand labeled variant to fill its container width */
  fullWidth?: boolean;
}

const OPTIONS: { id: ThemePreference; label: string; title: string; icon: typeof Monitor }[] = [
  { id: 'system', label: 'System', title: 'Match device setting', icon: Monitor },
  { id: 'light', label: 'Light', title: 'Light mode', icon: Sun },
  { id: 'dark', label: 'Dark', title: 'Dark mode', icon: Moon },
];

export function ThemeSwitcher({ variant = 'compact', fullWidth = false }: Props) {
  const { theme, setTheme, cycleTheme } = useTheme();
  const current = OPTIONS.find((o) => o.id === theme) ?? OPTIONS[0];
  const CurrentIcon = current.icon;

  const handleRadioKeyDown = (idx: number, e: React.KeyboardEvent<HTMLButtonElement>) => {
    let nextIdx: number | null = null;
    if (e.key === 'ArrowRight' || e.key === 'ArrowDown') nextIdx = (idx + 1) % OPTIONS.length;
    else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') nextIdx = (idx - 1 + OPTIONS.length) % OPTIONS.length;
    else if (e.key === 'Home') nextIdx = 0;
    else if (e.key === 'End') nextIdx = OPTIONS.length - 1;
    if (nextIdx !== null) {
      e.preventDefault();
      setTheme(OPTIONS[nextIdx].id);
      const radios = e.currentTarget.parentElement?.querySelectorAll<HTMLButtonElement>('[role="radio"]');
      radios?.[nextIdx]?.focus();
    }
  };

  if (variant === 'labeled') {
    return (
      <div
        role="radiogroup"
        aria-label="Appearance"
        className={`${fullWidth ? 'grid grid-cols-3 w-full' : 'inline-flex'} items-center rounded-full bg-tone/[0.06] border border-tone/10 p-1 gap-0.5`}
      >
        {OPTIONS.map((opt, idx) => {
          const Icon = opt.icon;
          const active = theme === opt.id;
          return (
            <button
              key={opt.id}
              type="button"
              role="radio"
              aria-checked={active}
              tabIndex={active ? 0 : -1}
              title={opt.title}
              onClick={() => setTheme(opt.id)}
              onKeyDown={(e) => handleRadioKeyDown(idx, e)}
              className={`inline-flex items-center justify-center gap-1.5 min-h-11 px-3 rounded-full text-xs font-semibold transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55 ${
                active
                  ? 'bg-tone/14 text-ink shadow-xs'
                  : 'text-ink-secondary hover:text-ink'
              }`}
            >
              <Icon className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
              <span>{opt.label}</span>
            </button>
          );
        })}
      </div>
    );
  }

  return (
    <>
      {/* Mobile single-tap cycle button */}
      <button
        type="button"
        onClick={cycleTheme}
        title={`Appearance: ${current.label} (click to switch)`}
        aria-label={`Appearance: ${current.label}`}
        className="sm:hidden w-11 h-11 grid place-items-center rounded-full text-ink-secondary hover:text-ink hover:bg-tone/[0.08] transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
      >
        <CurrentIcon className="w-4 h-4" aria-hidden="true" />
      </button>

      {/* Desktop 3-way segmented pill */}
      <div
        role="radiogroup"
        aria-label="Appearance"
        className="hidden sm:inline-flex items-center rounded-full bg-tone/[0.06] border border-tone/10 p-1 gap-0.5"
      >
        {OPTIONS.map((opt, idx) => {
          const Icon = opt.icon;
          const active = theme === opt.id;
          return (
            <button
              key={opt.id}
              type="button"
              role="radio"
              aria-checked={active}
              tabIndex={active ? 0 : -1}
              aria-label={opt.title}
              title={opt.title}
              onClick={() => setTheme(opt.id)}
              onKeyDown={(e) => handleRadioKeyDown(idx, e)}
              className={`w-11 h-11 grid place-items-center rounded-full transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55 ${
                active
                  ? 'bg-tone/14 text-ink'
                  : 'text-ink-secondary hover:text-ink'
              }`}
            >
              <Icon className="w-3.5 h-3.5" aria-hidden="true" />
            </button>
          );
        })}
      </div>
    </>
  );
}

/** One round button for the pages before Home; it opens the same three choices. */
export function ThemeButton() {
  const { theme, resolvedTheme, setTheme } = useTheme();
  const [open, setOpen] = useState(false);
  const Icon = resolvedTheme === 'light' ? Sun : Moon;
  return (
    <DetailMenu
      open={open}
      onOpenChange={setOpen}
      label="Theme"
      align="end"
      panelClassName="sm:w-48"
      trigger={
        <>
          <Icon className="w-[18px] h-[18px]" aria-hidden="true" />
          <span className="sr-only">Theme</span>
        </>
      }
      triggerClassName="w-11 h-11 rounded-full grid place-items-center bg-tone/[0.08] hover:bg-tone/[0.14] text-ink-secondary hover:text-ink transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
    >
      {OPTIONS.map((opt) => {
        const OptIcon = opt.icon;
        return (
          <MenuItem
            key={opt.id}
            icon={<OptIcon />}
            checked={theme === opt.id}
            onSelect={() => {
              setTheme(opt.id);
              setOpen(false);
            }}
          >
            {opt.label}
          </MenuItem>
        );
      })}
    </DetailMenu>
  );
}
