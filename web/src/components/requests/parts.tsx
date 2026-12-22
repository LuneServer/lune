import type { ReactNode } from 'react';
import type { MediaRequest } from '../../lib/api';
import type { RequestTone, StatusText } from '../../lib/requestStatus';
import { LuneMark } from '../LuneMark';

const FOCUS = 'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55';

/** The one main action on a row, and the quieter one beside it. */
export const PRIMARY_BUTTON = `inline-flex items-center justify-center gap-2 h-11 px-5 rounded-full bg-ink text-canvas text-sm font-semibold whitespace-nowrap hover:opacity-90 transition-opacity cursor-pointer aria-disabled:opacity-60 ${FOCUS}`;
export const TONAL_BUTTON = `inline-flex items-center justify-center gap-2 h-11 px-4 rounded-full bg-tone/[0.08] hover:bg-tone/[0.14] text-ink text-sm font-semibold whitespace-nowrap transition-colors cursor-pointer aria-disabled:opacity-60 ${FOCUS}`;
export const TEXT_BUTTON = `underline decoration-tone/40 underline-offset-2 hover:text-ink hover:decoration-current rounded-sm cursor-pointer lune-hit ${FOCUS}`;

const TONE: Record<RequestTone, string> = {
  healthy: 'bg-healthy',
  telemetry: 'bg-telemetry',
  warning: 'bg-warning',
  danger: 'bg-danger',
  idle: 'bg-tone/45',
};

/** A small colour dot; the words beside it always carry the meaning. */
export function ToneDot({ tone }: { tone: RequestTone }) {
  return <span aria-hidden="true" className={`w-2 h-2 shrink-0 rounded-full ${TONE[tone]}`} />;
}

export function StatusLine({ status, className = '' }: { status: StatusText; className?: string }) {
  return (
    <div className={`flex items-start gap-2 text-sm font-medium text-ink ${className}`}>
      <span className="flex h-5 items-center">
        <ToneDot tone={status.tone} />
      </span>
      {status.label}
    </div>
  );
}

export function RequestPoster({ req, className }: { req: Pick<MediaRequest, 'poster_url'>; className: string }) {
  return (
    <div
      className={`shrink-0 aspect-[2/3] overflow-hidden bg-elevated shadow-[inset_0_0_0_1px_color-mix(in_srgb,var(--lune-tone)_10%,transparent)] grid place-items-center ${className}`}
    >
      {req.poster_url ? (
        <img src={req.poster_url} alt="" loading="lazy" decoding="async" className="w-full h-full object-cover" />
      ) : (
        <LuneMark alt="" className="w-5 h-5 opacity-30" />
      )}
    </div>
  );
}

/** "Fargo 2014 · Series": the title wraps rather than being cut off. */
export function RequestTitle({ title, meta }: { title: string; meta: string }) {
  return (
    <h3 className="text-[15px] font-semibold leading-snug tracking-[-0.01em] text-ink break-words">
      {title}
      {meta && <span className="ml-2 text-[13px] font-normal tracking-normal text-ink-secondary tabular-nums">{meta}</span>}
    </h3>
  );
}

export function RowsSkeleton({ count = 4 }: { count?: number }) {
  return (
    <div aria-busy="true" aria-label="Loading requests" className="divide-y divide-tone/[0.08]">
      {Array.from({ length: count }, (_, i) => (
        <div key={i} className="flex items-center gap-3.5 py-3.5 motion-safe:animate-pulse">
          <div className="w-[52px] aspect-[2/3] rounded-[9px] bg-tone/[0.07]" />
          <div className="flex-1 space-y-2">
            <div className="h-4 w-40 max-w-full rounded-full bg-tone/[0.07]" />
            <div className="h-3 w-28 rounded-full bg-tone/[0.06]" />
          </div>
        </div>
      ))}
    </div>
  );
}

/** Nothing in a list: one calm sentence and at most one way on. */
export function ListEmpty({ children, action }: { children: ReactNode; action?: ReactNode }) {
  return (
    <div className="py-14 flex flex-col items-center gap-4 text-center">
      <p className="text-[15px] text-ink-secondary max-w-md">{children}</p>
      {action}
    </div>
  );
}
