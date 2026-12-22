import type { ReactNode } from 'react';
import { Check, ChevronDown } from 'lucide-react';
import { FormError } from '../FormField';
import { Switch } from '../Switch';

export const ROW_BUTTON =
  'inline-flex items-center justify-center gap-2 min-h-11 px-4 rounded-full bg-tone/[0.08] hover:bg-tone/[0.14] text-sm font-semibold text-ink whitespace-nowrap transition-colors cursor-pointer disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55';

const TEXT_BUTTON =
  'inline-flex items-center min-h-11 px-3 -mr-3 rounded-full text-sm font-semibold text-ink-secondary hover:text-ink hover:bg-tone/[0.08] transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55';

/** A heading over rows separated by hairlines. */
export function SettingsGroup({ title, footer, children }: { title?: string; footer?: ReactNode; children: ReactNode }) {
  return (
    <section>
      {title && <h4 className="text-[17px] font-semibold tracking-[-0.01em] text-ink">{title}</h4>}
      <div className="divide-y divide-tone/[0.08]">{children}</div>
      {footer && <p className="text-[13px] text-ink-secondary leading-relaxed pb-1">{footer}</p>}
    </section>
  );
}

/** One setting: what it is on the left, its control on the right, and why it couldn't be saved underneath. */
export function SettingRow({
  title,
  description,
  control,
  wideControl = false,
  error,
  children,
}: {
  title: ReactNode;
  description?: ReactNode;
  control?: ReactNode;
  /** A list or picker: goes under the text on a phone, full width. */
  wideControl?: boolean;
  error?: string;
  children?: ReactNode;
}) {
  return (
    <div className="py-3.5">
      <div
        className={
          wideControl
            ? 'flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2.5 sm:gap-6'
            : 'flex items-center justify-between gap-4 sm:gap-6'
        }
      >
        <div className="min-w-0 flex-1">
          <div className="text-[15px] font-semibold text-ink">{title}</div>
          {description && <div className="text-[13px] text-ink-secondary mt-0.5 leading-snug">{description}</div>}
        </div>
        {control && <div className="shrink-0">{control}</div>}
      </div>
      {children && <div className="mt-3">{children}</div>}
      <FormError className="mt-2.5">{error}</FormError>
    </div>
  );
}

export function ToggleRow({
  title,
  description,
  checked,
  onChange,
  error,
}: {
  title: string;
  description?: ReactNode;
  checked: boolean;
  onChange: (v: boolean) => void;
  error?: string;
}) {
  return (
    <SettingRow
      title={title}
      description={description}
      error={error}
      control={<Switch checked={checked} onChange={onChange} label={title} />}
    />
  );
}

export function SelectRow<V extends string>({
  title,
  description,
  label = title,
  value,
  options,
  disabled,
  onChange,
  error,
}: {
  title: string;
  description?: ReactNode;
  /** Name for screen readers where the visible title is too short on its own. */
  label?: string;
  value: V;
  options: { value: V; label: string }[];
  disabled?: boolean;
  onChange: (v: V) => void;
  error?: string;
}) {
  return (
    <SettingRow
      wideControl
      title={title}
      description={description}
      error={error}
      control={
        <div className="relative w-full sm:w-60">
          <select
            value={value}
            disabled={disabled}
            onChange={(e) => onChange(e.target.value as V)}
            aria-label={label}
            className="appearance-none w-full h-11 rounded-xl bg-canvas border border-tone/12 pl-3.5 pr-10 text-base sm:text-sm text-ink focus:outline-none focus-visible:ring-2 focus-visible:ring-tone/55 cursor-pointer disabled:opacity-60 disabled:cursor-default"
          >
            {options.map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </select>
          <ChevronDown
            className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 w-4 h-4 text-ink-secondary"
            aria-hidden="true"
          />
        </div>
      }
    />
  );
}

/** Pick any number of small choices, with one button to turn them all off. */
export function ChipsRow<V extends string>({
  title,
  description,
  options,
  selected,
  clearLabel,
  onChange,
  error,
  children,
}: {
  title: string;
  description: string;
  options: { id: V; label: string; example: string }[];
  selected: V[];
  clearLabel: string;
  onChange: (toggle: V | null) => void;
  error?: string;
  children?: ReactNode;
}) {
  return (
    <SettingRow
      title={title}
      description={description}
      error={error}
      control={
        options.some((o) => selected.includes(o.id)) ? (
          <button type="button" onClick={() => onChange(null)} className={TEXT_BUTTON}>
            {clearLabel}
          </button>
        ) : undefined
      }
    >
      <div className="flex flex-wrap gap-2">
        {options.map((o) => {
          const active = selected.includes(o.id);
          return (
            <button
              key={o.id}
              type="button"
              aria-pressed={active}
              onClick={() => onChange(o.id)}
              className={`inline-flex items-center gap-1.5 min-h-11 px-3.5 rounded-full border text-sm transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55 ${
                active
                  ? 'bg-tone/14 border-tone/35 text-ink font-semibold'
                  : 'bg-tone/[0.05] border-tone/10 text-ink-secondary hover:text-ink'
              }`}
            >
              {active && <Check className="w-3.5 h-3.5 text-ink shrink-0" aria-hidden="true" />}
              <span>{o.label}</span>
              <span className="text-xs text-ink-secondary tabular-nums">{o.example}</span>
            </button>
          );
        })}
      </div>
      {children}
    </SettingRow>
  );
}

export function PresetCard({
  active,
  title,
  detail,
  onClick,
}: {
  active: boolean;
  title: string;
  detail: string;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      aria-pressed={active}
      onClick={onClick}
      className={`rounded-2xl border px-4 py-3 text-left transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55 ${
        active
          ? 'bg-tone/12 border-tone/35 text-ink'
          : 'bg-tone/[0.04] border-tone/[0.08] text-ink-secondary hover:text-ink hover:bg-tone/[0.07]'
      }`}
    >
      <div className="text-[15px] font-semibold flex items-center justify-between gap-2">
        <span>{title}</span>
        {active && <Check className="w-4 h-4 text-ink shrink-0" aria-hidden="true" />}
      </div>
      <div className="text-[13px] text-ink-secondary mt-0.5">{detail}</div>
    </button>
  );
}
