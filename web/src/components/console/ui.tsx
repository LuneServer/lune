import type { ReactNode } from 'react';
import { Switch } from '../Switch';

/** A Console group: a solid panel on the canvas (never glass), 24px radius, hairline edge. */
export const PANEL = 'rounded-[24px] bg-surface border border-tone/[0.08]';

/** Secondary pill and the quiet text link used for "go to section" actions. */
export const TONAL_PILL =
  'inline-flex items-center justify-center gap-1.5 h-11 px-4 rounded-full bg-tone/[0.08] hover:bg-tone/[0.14] text-sm font-semibold text-ink whitespace-nowrap transition-colors cursor-pointer disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55';
export const TEXT_LINK =
  'inline-flex items-center gap-1 min-h-11 -my-2 px-1 text-sm font-medium text-ink-secondary hover:text-ink transition-colors cursor-pointer rounded-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55';

/** Panel title row: a sentence-case title (optionally a one-line explanation) and actions on the right. */
export function PanelHeader({
  title,
  detail,
  actions,
  id,
  stackOnMobile = false,
}: {
  title: ReactNode;
  detail?: ReactNode;
  actions?: ReactNode;
  id?: string;
  /** Stack actions below title/detail on phones when the action is a wider status label. */
  stackOnMobile?: boolean;
}) {
  return (
    <div
      className={`flex ${stackOnMobile ? 'flex-col sm:flex-row' : ''} items-start justify-between gap-2 sm:gap-4 mb-4`}
    >
      <div className="min-w-0">
        <h2 id={id} className="text-[17px] font-semibold tracking-[-0.01em] text-ink">
          {title}
        </h2>
        {detail && <p className="text-sm text-ink-secondary mt-0.5">{detail}</p>}
      </div>
      {actions && <div className="flex items-center gap-2 shrink-0">{actions}</div>}
    </div>
  );
}

const DOT = {
  healthy: 'bg-healthy',
  warning: 'bg-warning',
  danger: 'bg-danger',
  live: 'bg-telemetry',
  idle: 'bg-tone/30',
} as const;

/** Status as a dot plus words; the dot alone never carries the meaning. */
export function StatusDot({ tone, pulse = false }: { tone: keyof typeof DOT; pulse?: boolean }) {
  return (
    <span aria-hidden="true" className="relative inline-flex w-2.5 h-2.5 shrink-0">
      {pulse && <span className={`absolute inset-0 rounded-full ${DOT[tone]} opacity-60 motion-safe:animate-ping`} />}
      <span className={`relative w-2.5 h-2.5 rounded-full ${DOT[tone]}`} />
    </span>
  );
}

/** A yes/no setting as a row: title (and an optional explanation) on the left, the shared Switch on the right. */
export function SwitchRow({
  label,
  description,
  checked,
  onChange,
  disabled,
  children,
}: {
  label: ReactNode;
  description?: ReactNode;
  checked: boolean;
  onChange: (next: boolean) => void;
  disabled?: boolean;
  /** Shown under the row while it's on (or always), e.g. a library picker. */
  children?: ReactNode;
}) {
  return (
    <div className="py-3">
      <div className="flex items-center justify-between gap-6">
        <div className="min-w-0">
          <div className="text-sm font-medium text-ink">{label}</div>
          {description && <div className="text-[13px] text-ink-secondary mt-0.5 leading-relaxed">{description}</div>}
        </div>
        <Switch checked={checked} onChange={onChange} disabled={disabled} label={typeof label === 'string' ? label : 'Toggle'} />
      </div>
      {children}
    </div>
  );
}

/** Over a list that couldn't be refreshed: what is shown is from earlier. */
export function StaleNote({ what, onRetry }: { what: string; onRetry: () => void }) {
  return (
    <p role="alert" className="text-[13px] text-ink-secondary">
      Couldn’t refresh {what}, so they may be out of date.{' '}
      <button type="button" onClick={onRetry} className={TEXT_LINK}>
        Try again
      </button>
    </p>
  );
}
