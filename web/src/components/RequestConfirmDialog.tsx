import { useEffect, useId, useRef, useState } from 'react';
import { Loader2, Plus, X } from 'lucide-react';
import type { DiscoverItem } from '../lib/api';
import { tmdbSrcSet } from '../lib/artworkUrl';
import { useBodyScrollLock } from '../lib/useBodyScrollLock';
import { LuneMark } from './LuneMark';
import { MetaLine } from './MetaLine';
import { RatingBadges } from './RatingBadges';
import { LibraryIcon } from './shell/nav';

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
 * Request confirmation sheet for a Discover title. Sized to its content: the header (poster, title,
 * meta, ratings) and the action footer never scroll; only once the sheet reaches its maximum height
 * does the overview scroll between them. Bottom sheet on phones (safe-area padded), centred dialog
 * from `sm`.
 */
export function RequestConfirmDialog({ item, typeLabel, submitting, error, onClose, onSubmit }: Props) {
  const titleId = useId();
  const overviewId = useId();
  const panelRef = useRef<HTMLDivElement>(null);
  const submitRef = useRef<HTMLButtonElement>(null);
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

  useEffect(() => {
    setBackdropFailed(false);
  }, [item.media_type, item.tmdb_id]);

  const showOriginal = Boolean(item.original_title && item.original_title !== item.title);
  const libKind = item.is_anime ? 'anime' : item.media_type === 'movie' ? 'movies' : 'shows';

  return (
    <div
      className="fixed inset-0 z-50 bg-black/55 backdrop-blur-sm flex items-end sm:items-center justify-center sm:p-6"
      onClick={() => closeRef.current()}
    >
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={item.overview ? overviewId : undefined}
        onClick={(e) => e.stopPropagation()}
        className="relative w-full sm:max-w-xl flex flex-col overflow-hidden max-h-[calc(100dvh-env(safe-area-inset-top)-0.75rem)] sm:max-h-[min(680px,88dvh)] rounded-t-[24px] sm:rounded-[24px] bg-surface border-t sm:border border-tone/12 shadow-[0_28px_60px_-18px_rgba(0,0,0,0.6)]"
      >
        {/* Grabber (phones) */}
        <div aria-hidden="true" className="sm:hidden relative flex justify-center pt-2.5">
          <span className="h-1 w-10 rounded-full bg-tone/25" />
        </div>

        <button
          type="button"
          disabled={submitting}
          onClick={onClose}
          aria-label="Close"
          className="absolute top-3 right-3 z-10 w-11 h-11 rounded-full bg-surface/80 hover:bg-tone/12 border border-tone/12 text-ink-secondary hover:text-ink grid place-items-center transition-colors cursor-pointer disabled:opacity-40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink/50"
        >
          <X className="w-4 h-4" />
        </button>

        {/* Header: always visible */}
        <div className="relative shrink-0 flex gap-4 sm:gap-5 px-5 sm:px-6 pt-4 sm:pt-6 pb-4">
          {item.backdrop_url && !backdropFailed && (
            <div
              aria-hidden="true"
              className="absolute inset-x-0 bottom-0 -top-4 sm:top-0 overflow-hidden pointer-events-none [mask-image:linear-gradient(to_bottom,black_0%,black_35%,transparent_100%)]"
            >
              <img
                src={item.backdrop_url}
                srcSet={tmdbSrcSet(item.backdrop_url, [
                  ['w780', 780],
                  ['w1280', 1280],
                ])}
                sizes="(max-width: 640px) 100vw, 576px"
                alt=""
                onError={() => setBackdropFailed(true)}
                className="w-full h-full object-cover opacity-25"
              />
            </div>
          )}
          <div className="relative w-[88px] sm:w-28 shrink-0 self-start aspect-[2/3] rounded-[14px] overflow-hidden bg-elevated shadow-[0_14px_28px_-14px_rgba(0,0,0,0.55)] flex items-center justify-center">
            {item.poster_url ? (
              <img src={item.poster_url} alt="" className="w-full h-full object-cover" />
            ) : (
              <LuneMark alt="" className="w-8 h-8 opacity-30" />
            )}
          </div>

          <div className="relative min-w-0 flex-1 flex flex-col justify-end gap-1.5 pr-10 sm:pr-8">
            <h2
              id={titleId}
              className="text-[22px] sm:text-[26px] font-bold tracking-[-0.03em] leading-[1.08] text-ink line-clamp-3 break-words"
            >
              {item.title}
            </h2>
            {showOriginal && (
              <div className="text-xs text-ink-secondary truncate" title={item.original_title}>
                {item.original_title}
              </div>
            )}
            <MetaLine
              className="pt-1 text-xs tabular-nums text-ink-secondary"
              items={[
                <RatingBadges
                  key="r"
                  rating={item.rating}
                  externalRatings={item.external_ratings}
                  ratingVotes={item.rating_votes}
                />,
                <span key="t" className="inline-flex items-center gap-1 text-ink font-medium">
                  <LibraryIcon kind={libKind} className="w-3.5 h-3.5" />
                  {typeLabel}
                </span>,
                item.year ? String(item.year) : 'TBA',
              ]}
            />
          </div>
        </div>

        {/* Overview: shown in full; scrolls only once the sheet reaches its maximum height */}
        <div className="relative min-h-0 overflow-y-auto overscroll-contain px-5 sm:px-6 pb-5">
          {item.overview ? (
            <p id={overviewId} className="text-[15px] leading-relaxed text-ink/85 whitespace-pre-line">
              {item.overview}
            </p>
          ) : (
            <p className="text-sm text-ink-secondary">No synopsis available.</p>
          )}
        </div>

        {/* Footer: always visible */}
        <div className="relative shrink-0 border-t border-tone/[0.08] px-5 sm:px-6 pt-3.5 pb-[max(0.875rem,env(safe-area-inset-bottom))] sm:pb-5 space-y-3">
          {error && (
            <div role="alert" className="rounded-xl bg-danger/10 border border-danger/25 px-3.5 py-2.5 text-sm text-danger">
              {error}
            </div>
          )}
          <div className="flex items-center gap-2.5 sm:justify-end">
            <button
              type="button"
              disabled={submitting}
              onClick={onClose}
              className="flex-1 sm:flex-none inline-flex items-center justify-center rounded-full h-11 px-5 text-sm font-medium text-ink-secondary hover:text-ink hover:bg-tone/10 transition-colors cursor-pointer disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink/50"
            >
              Cancel
            </button>
            <button
              ref={submitRef}
              type="button"
              disabled={submitting}
              onClick={onSubmit}
              className="flex-[2] sm:flex-none inline-flex items-center justify-center gap-2 rounded-full h-11 px-6 bg-ink hover:opacity-90 disabled:opacity-50 text-canvas text-[15px] font-semibold transition-opacity cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink/50 focus-visible:ring-offset-2 focus-visible:ring-offset-surface"
            >
              {submitting ? <Loader2 className="w-4 h-4 motion-safe:animate-spin" aria-hidden="true" /> : <Plus className="w-4 h-4" aria-hidden="true" />}
              {submitting ? 'Requesting…' : `Request ${typeLabel}`}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
