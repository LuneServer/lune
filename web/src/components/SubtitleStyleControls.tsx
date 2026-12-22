import { Check } from 'lucide-react';
import type { SubtitleStyle } from '../lib/api';
import {
  SUBTITLE_COLORS,
  SUBTITLE_SIZES,
  subtitleBoxClass,
  subtitleTextStyle,
} from '../lib/subtitleStyle';

interface Props {
  value: SubtitleStyle;
  onChange: (next: SubtitleStyle) => void;
  /** Show a live sample cue (used in Preferences, where no video is playing). */
  showPreview?: boolean;
  /** Dense layout for the in-player popover. */
  compact?: boolean;
}

export function SubtitleStyleControls({ value, onChange, showPreview, compact }: Props) {
  const heading = compact
    ? 'text-[11px] font-semibold uppercase tracking-[0.06em] text-white/70 mb-2'
    : 'text-[13px] font-medium text-ink-secondary mb-1.5';
  const set = (patch: Partial<SubtitleStyle>) => onChange({ ...value, ...patch });

  return (
    <div className={compact ? 'space-y-4' : 'space-y-3.5'}>
      {showPreview && (
        <div
          data-theme="dark"
          aria-hidden="true"
          className="relative h-24 rounded-xl overflow-hidden border border-hairline bg-[radial-gradient(ellipse_at_30%_20%,#3a4a6b,transparent_60%),linear-gradient(160deg,#1b2233,#0b0d14_70%)] flex items-end justify-center pb-3"
        >
          <div className={subtitleBoxClass(value)} style={subtitleTextStyle(value)}>
            The moon looks closer tonight.
          </div>
        </div>
      )}

      <div>
        <div className={heading}>{compact ? 'Text Size' : 'Text size'}</div>
        <div className={compact ? 'grid grid-cols-3 gap-1.5' : 'grid grid-cols-3 gap-1.5'}>
          {SUBTITLE_SIZES.map((sz) => (
            <button
              key={sz.id}
              type="button"
              onClick={() => set({ size: sz.id })}
              aria-pressed={value.size === sz.id}
              className={
                compact
                  ? `min-h-11 rounded-full text-[13px] font-semibold transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/70 ${
                      value.size === sz.id
                        ? 'bg-white text-[#0c0d12]'
                        : 'bg-white/[0.08] text-white/80 hover:text-white hover:bg-white/[0.14]'
                    }`
                  : `min-h-11 rounded-full text-sm font-medium transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55 ${
                      value.size === sz.id
                        ? 'bg-accent text-on-accent'
                        : 'bg-tone/[0.06] text-ink-secondary hover:text-ink'
                    }`
              }
            >
              {sz.label}
            </button>
          ))}
        </div>
      </div>

      <div>
        <div className={heading}>Colour</div>
        <div className="flex items-center gap-2">
          {SUBTITLE_COLORS.map((c) => {
            const active = value.color === c.id;
            return (
              <button
                key={c.id}
                type="button"
                onClick={() => set({ color: c.id })}
                title={c.label}
                aria-label={c.label}
                aria-pressed={active}
                className={`relative w-11 h-11 rounded-full grid place-items-center cursor-pointer focus-visible:outline-none focus-visible:ring-2 ${
                  compact ? 'focus-visible:ring-white/70 hover:bg-white/[0.08]' : 'focus-visible:ring-tone/55'
                }`}
              >
                <span
                  className={`relative w-7 h-7 rounded-full border transition-transform ${
                    active ? 'border-tone scale-110 ring-2 ring-white/65' : 'border-tone/25'
                  }`}
                  style={{ background: c.swatch }}
                >
                  {active && <Check className="absolute inset-0 m-auto w-3.5 h-3.5 text-black/80" aria-hidden="true" />}
                </span>
              </button>
            );
          })}
        </div>
      </div>

      <div className="grid grid-cols-2 gap-2">
        <ToggleChip compact={compact} label="Background" on={value.background} onClick={() => set({ background: !value.background })} />
        <ToggleChip compact={compact} label="Outline" on={value.outline} onClick={() => set({ outline: !value.outline })} />
      </div>
    </div>
  );
}

function ToggleChip({
  label,
  on,
  onClick,
  compact,
}: {
  label: string;
  on: boolean;
  onClick: () => void;
  compact?: boolean;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      onClick={onClick}
      className={
        compact
          ? `flex items-center justify-between gap-2 px-3.5 min-h-11 rounded-full text-[13px] font-semibold transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/70 ${
              on
                ? 'bg-white/[0.16] text-white ring-1 ring-white/30'
                : 'bg-white/[0.08] text-white/80 hover:text-white hover:bg-white/[0.12]'
            }`
          : `flex items-center justify-between gap-2 px-2.5 min-h-11 rounded-full text-sm font-medium transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55 ${
              on ? 'bg-tone/14 text-ink ring-1 ring-tone/35' : 'bg-tone/[0.06] text-ink-secondary hover:text-ink'
            }`
      }
    >
      <span>{label}</span>
      <span
        aria-hidden="true"
        className={`relative inline-block w-6 h-3.5 rounded-full transition-colors ${on ? 'bg-accent' : 'bg-tone/25'}`}
      >
        <span
          className={`absolute top-0.5 w-2.5 h-2.5 rounded-full shadow-sm transition-all ${on ? 'left-3 bg-on-accent' : 'left-0.5 bg-white'}`}
        />
      </span>
    </button>
  );
}
