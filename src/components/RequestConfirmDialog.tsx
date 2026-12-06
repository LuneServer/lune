import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { Film, Loader2, Plus, Sparkles, Tv, X } from 'lucide-react';
import type { DiscoverItem } from '../lib/api';
import { useBodyScrollLock } from '../lib/useBodyScrollLock';
import { LuneMark } from './LuneMark';
import { RatingBadges } from './RatingBadges';

interface Props {
  item: DiscoverItem;
  typeLabel: string;
  submitting: boolean;
  error: string;
  onClose: () => void;
  onSubmit: () => void;
}

const FOCUSABLE =
  'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

/**
 * Request confirmation sheet for a Discover title. Sized to its content: the header
 * (poster, title, meta, ratings) and the action footer never scroll; only the overview
 * does, and it starts clamped to a few lines with a More toggle when it is longer.
 * Bottom sheet on phones (safe-area padded), centred card from `sm`.
 */
export function RequestConfirmDialog({ item, typeLabel, submitting, error, onClose, onSubmit }: Props) {
  const titleId = useId();
  const overviewId = useId();
  const panelRef = useRef<HTMLDivElement>(null);
  const submitRef = useRef<HTMLButtonElement>(null);
  const overviewRef = useRef<HTMLParagraphElement>(null);
  const [expanded, setExpanded] = useState(false);
  const [overflows, setOverflows] = useState(false);
  const [backdropFailed, setBackdropFailed] = useState(false);

  useBodyScrollLock(true);

  // Close via a ref so the key handler always sees the latest `submitting`.
  const closeRef = useRef(onClose);
  closeRef.current = submitting ? () => {} : onClose;

  // Initial focus, focus trap, Escape, and focus restore on close.
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    submitRef.current?.focus({ preventScroll: true });
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        closeRef.current();
        return;
      }
      if (e.key !== 'Tab' || !panelRef.current) return;
      const nodes = Array.from(panelRef.current.querySelectorAll<HTMLElement>(FOCUSABLE));
      if (nodes.length === 0) return;
      const first = nodes[0];
      const last = nodes[nodes.length - 1];
      const active = document.activeElement;
      if (e.shiftKey && (active === first || !panelRef.current.contains(active))) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && (active === last || !panelRef.current.contains(active))) {
        e.preventDefault();
        first.focus();
      }
    };
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('keydown', onKeyDown);
      previous?.focus?.({ preventScroll: true });
    };
  }, []);

  // A new title starts collapsed.
  useEffect(() => {
    setExpanded(false);
    setBackdropFailed(false);
  }, [item.media_type, item.tmdb_id]);

  // Only offer "More" when the clamped overview actually hides text (re-checked on resize).
  useLayoutEffect(() => {
    const el = overviewRef.current;
    if (!el || expanded) return;
    const measure = () => setOverflows(el.scrollHeight > el.clientHeight + 1);
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [item.overview, expanded]);

  const showOriginal = Boolean(item.original_title && item.original_title !== item.title);
  const TypeIcon = item.is_anime ? Sparkles : item.media_type === 'movie' ? Film : Tv;

  return (
    <div
      className="fixed inset-0 z-50 bg-black/55 backdrop-blur-md flex items-end sm:items-center justify-center sm:p-6"
      onClick={() => closeRef.current()}
    >
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={item.overview ? overviewId : undefined}
        onClick={(e) => e.stopPropagation()}
        className="relative w-full sm:max-w-xl flex flex-col overflow-hidden max-h-[calc(100dvh-env(safe-area-inset-top)-0.75rem)] sm:max-h-[min(680px,88dvh)] rounded-t-3xl sm:rounded-2xl bg-surface/95 backdrop-blur-xl backdrop-saturate-150 border-t sm:border border-tone/12 shadow-2xl"
      >
        {/* Faint backdrop wash behind the header */}
        {item.backdrop_url && !backdropFailed && (
          <div aria-hidden="true" className="absolute inset-x-0 top-0 h-40 sm:h-48 overflow-hidden pointer-events-none">
            <img
              src={item.backdrop_url}
              alt=""
              onError={() => setBackdropFailed(true)}
              className="w-full h-full object-cover opacity-35"
            />
            <div className="absolute inset-0 bg-gradient-to-b from-surface/30 via-surface/75 to-surface" />
          </div>
        )}

        {/* Grabber (phones) */}
        <div aria-hidden="true" className="sm:hidden relative flex justify-center pt-2.5">
          <span className="h-1 w-10 rounded-full bg-tone/25" />
        </div>

        <button
          type="button"
          disabled={submitting}
          onClick={onClose}
          aria-label="Close"
          className="absolute top-3 right-3 z-10 w-8 h-8 rounded-full bg-canvas/60 backdrop-blur-xl border border-tone/12 text-ink-secondary hover:text-ink hover:border-tone/30 flex items-center justify-center transition-colors cursor-pointer disabled:opacity-40"
        >
          <X className="w-4 h-4" />
        </button>

        {/* Header: always visible */}
        <div className="relative shrink-0 flex gap-4 sm:gap-5 px-4 sm:px-6 pt-3 sm:pt-6 pb-4">
          <div className="w-[88px] sm:w-28 shrink-0 aspect-[2/3] rounded-xl overflow-hidden bg-elevated border border-tone/[0.08] shadow-lg flex items-center justify-center">
            {item.poster_url ? (
              <img src={item.poster_url} alt="" className="w-full h-full object-cover" />
            ) : (
              <LuneMark alt="" className="w-8 h-8 opacity-30" />
            )}
          </div>

          <div className="min-w-0 flex-1 flex flex-col justify-end gap-1.5 pr-8 sm:pr-6">
            <div className="text-[10px] font-semibold uppercase tracking-[0.12em] text-ink-muted">
              Request
            </div>
            <h2
              id={titleId}
              className="text-lg sm:text-xl font-semibold tracking-[-0.01em] leading-snug text-ink line-clamp-3 break-words"
            >
              {item.title}
            </h2>
            {showOriginal && (
              <div className="text-xs text-ink-muted truncate" title={item.original_title}>
                {item.original_title}
              </div>
            )}
            <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1.5 pt-0.5 text-xs tabular-nums text-ink-secondary">
              <RatingBadges
                rating={item.rating}
                externalRatings={item.external_ratings}
                ratingVotes={item.rating_votes}
              />
              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-elevated border border-tone/[0.08] text-[11px] font-medium text-ink">
                <TypeIcon className={`w-3 h-3 ${item.is_anime ? 'text-telemetry' : ''}`} />
                {typeLabel}
              </span>
              <span>{item.year ?? 'TBA'}</span>
            </div>
          </div>
        </div>

        {/* Overview: the only part that scrolls */}
        <div className="relative flex-1 min-h-0 overflow-y-auto overscroll-contain px-4 sm:px-6 pb-4">
          {item.overview ? (
            <>
              <p
                id={overviewId}
                ref={overviewRef}
                className={`text-sm leading-relaxed text-ink-secondary whitespace-pre-line ${
                  expanded ? '' : 'line-clamp-4'
                }`}
              >
                {item.overview}
              </p>
              {(overflows || expanded) && (
                <button
                  type="button"
                  aria-expanded={expanded}
                  aria-controls={overviewId}
                  onClick={() => setExpanded((v) => !v)}
                  className="mt-1.5 text-xs font-semibold text-ink hover:text-ink-secondary transition-colors cursor-pointer"
                >
                  {expanded ? 'Less' : 'More'}
                </button>
              )}
            </>
          ) : (
            <p className="text-sm text-ink-muted italic">No synopsis available.</p>
          )}
        </div>

        {/* Footer: always visible */}
        <div className="relative shrink-0 border-t border-tone/[0.08] bg-canvas/30 px-4 sm:px-6 pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] sm:pb-4 space-y-3">
          {error && (
            <div role="alert" className="rounded-lg bg-danger/10 border border-danger/30 px-3.5 py-2.5 text-xs text-danger">
              {error}
            </div>
          )}
          <div className="flex items-center gap-2.5 sm:justify-end">
            <button
              type="button"
              disabled={submitting}
              onClick={onClose}
              className="flex-1 sm:flex-none inline-flex items-center justify-center rounded-full h-11 sm:h-10 bg-surface hover:bg-elevated border border-hairline hover:border-tone/25 text-sm font-medium text-ink px-5 transition-colors cursor-pointer disabled:opacity-50"
            >
              Cancel
            </button>
            <button
              ref={submitRef}
              type="button"
              disabled={submitting}
              onClick={onSubmit}
              className="flex-[2] sm:flex-none inline-flex items-center justify-center gap-1.5 rounded-full h-11 sm:h-10 bg-accent hover:bg-accent-hover disabled:opacity-50 text-on-accent text-sm font-semibold px-5 shadow-md transition-colors cursor-pointer"
            >
              {submitting ? <Loader2 className="w-4 h-4 animate-spin" /> : <Plus className="w-4 h-4" />}
              {submitting ? 'Requesting…' : `Request ${typeLabel}`}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
