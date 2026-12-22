import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react';
import { Bookmark, Heart, LayoutGrid, List, Shuffle } from 'lucide-react';
import type { MediaItemSummary } from '../lib/api';
import { Ambient } from './detail/Ambient';
import { BAR_PILL } from './detail/DetailTabs';
import { MediaCard } from './MediaCard';
import { MediaListRow } from './MediaListRow';
import { LoadError } from './library/GridPage';
import { ListRowsSkeleton, PosterGridSkeleton } from './LoadingSkeleton';

interface Props {
  tab: 'watchlist' | 'favorites';
  onTabChange: (tab: 'watchlist' | 'favorites') => void;
  watchlistItems: MediaItemSummary[];
  favoriteItems: MediaItemSummary[];
  viewMode: 'poster' | 'list';
  onViewModeChange: (mode: 'poster' | 'list') => void;
  onSelectItem: (item: MediaItemSummary) => void;
  onRemoveWatchlist: (item: MediaItemSummary) => void;
  onRemoveFavorite: (item: MediaItemSummary) => void;
  browseLabel?: string;
  onBrowse?: () => void;
  loading?: boolean;
  /** The list on show couldn't be loaded. */
  failed?: boolean;
  onRetry: () => void;
}

/**
 * Personal saved lists: Watchlist (for what to watch next) and Favorites, kept separate from
 * History. Takes the ambient tint of the poster you are resting on, matching Home and Library.
 */
export function MyListPage({
  tab,
  onTabChange,
  watchlistItems,
  favoriteItems,
  viewMode,
  onViewModeChange,
  onSelectItem,
  onRemoveWatchlist,
  onRemoveFavorite,
  browseLabel,
  onBrowse,
  loading = false,
  failed = false,
  onRetry,
}: Props) {
  const items = tab === 'favorites' ? favoriteItems : watchlistItems;
  const [tintItem, setTintItem] = useState<MediaItemSummary | null>(null);
  const tabBaseId = useId();
  const tabListRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setTintItem(null);
  }, [tab]);

  function onTabKeyDown(e: KeyboardEvent<HTMLDivElement>) {
    const tabs = ['watchlist', 'favorites'] as const;
    const idx = tabs.indexOf(tab);
    let next = -1;
    if (e.key === 'ArrowRight') next = (idx + 1) % tabs.length;
    else if (e.key === 'ArrowLeft') next = (idx - 1 + tabs.length) % tabs.length;
    else if (e.key === 'Home') next = 0;
    else if (e.key === 'End') next = tabs.length - 1;
    if (next < 0) return;
    e.preventDefault();
    onTabChange(tabs[next]);
    tabListRef.current?.querySelectorAll<HTMLButtonElement>('[role="tab"]')[next]?.focus();
  }

  const activeItem =
    (tintItem && items.some((it) => it.id === tintItem.id) ? tintItem : null) ?? items[0] ?? null;
  const ambientSrc = activeItem?.poster_url || activeItem?.backdrop_url;

  const count = items.length;
  const subtitle =
    loading && count === 0
      ? 'Loading…'
      : failed
        ? ''
      : tab === 'favorites'
        ? count === 0
          ? 'No favourites saved yet'
          : `${count} ${count === 1 ? 'favourite' : 'favourites'}`
        : count === 0
          ? 'Nothing saved to watch yet'
          : `${count} ${count === 1 ? 'title' : 'titles'} saved to watch`;

  function shuffle() {
    if (items.length === 0) return;
    const pick = items[Math.floor(Math.random() * items.length)];
    onSelectItem(pick);
  }

  const removeHandler = tab === 'favorites' ? onRemoveFavorite : onRemoveWatchlist;
  const removeLabel = tab === 'favorites' ? 'Remove from favourites' : 'Remove from watchlist';

  return (
    <div className="relative space-y-7">
      <Ambient src={ambientSrc} />

      <header className="relative flex flex-wrap items-end justify-between gap-x-6 gap-y-4">
        <div className="min-w-0">
          <h1 className="text-[34px] sm:text-[44px] font-bold tracking-[-0.04em] leading-none text-ink">
            My List
          </h1>
          <p className="mt-2 text-[15px] text-ink-secondary tabular-nums">{subtitle}</p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <div
            ref={tabListRef}
            role="tablist"
            aria-label="My List sections"
            onKeyDown={onTabKeyDown}
            className="lune-glass inline-flex items-center gap-0.5 p-1 rounded-full"
          >
            <button
              id={`${tabBaseId}-tab-watchlist`}
              type="button"
              role="tab"
              aria-selected={tab === 'watchlist'}
              aria-controls={`${tabBaseId}-panel`}
              tabIndex={tab === 'watchlist' ? 0 : -1}
              onClick={() => onTabChange('watchlist')}
              className={`lune-hit inline-flex items-center gap-1.5 h-8 px-4 rounded-full text-sm transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink/50 ${
                tab === 'watchlist'
                  ? 'bg-ink text-canvas font-semibold'
                  : 'text-ink-secondary font-medium hover:text-ink'
              }`}
            >
              <Bookmark className="w-3.5 h-3.5" aria-hidden="true" />
              Watchlist
              {watchlistItems.length > 0 && (
                <span className="tabular-nums opacity-65">{watchlistItems.length}</span>
              )}
            </button>
            <button
              id={`${tabBaseId}-tab-favorites`}
              type="button"
              role="tab"
              aria-selected={tab === 'favorites'}
              aria-controls={`${tabBaseId}-panel`}
              tabIndex={tab === 'favorites' ? 0 : -1}
              onClick={() => onTabChange('favorites')}
              className={`lune-hit inline-flex items-center gap-1.5 h-8 px-4 rounded-full text-sm transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink/50 ${
                tab === 'favorites'
                  ? 'bg-ink text-canvas font-semibold'
                  : 'text-ink-secondary font-medium hover:text-ink'
              }`}
            >
              <Heart className="w-3.5 h-3.5" aria-hidden="true" />
              Favourites
              {favoriteItems.length > 0 && (
                <span className="tabular-nums opacity-65">{favoriteItems.length}</span>
              )}
            </button>
          </div>

          {items.length > 1 && (
            <button type="button" onClick={shuffle} className={BAR_PILL}>
              <Shuffle className="w-4 h-4" aria-hidden="true" />
              Pick one
            </button>
          )}

          {items.length > 0 && (
            <div
              role="group"
              aria-label="View layout"
              className="lune-glass inline-flex items-center gap-1 p-1 rounded-full"
            >
              <button
                type="button"
                aria-pressed={viewMode === 'poster'}
                aria-label="Poster grid"
                title="Poster grid"
                onClick={() => onViewModeChange('poster')}
                className={`lune-hit w-8 h-8 rounded-full grid place-items-center transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink/50 ${
                  viewMode === 'poster'
                    ? 'bg-ink text-canvas'
                    : 'text-ink-secondary hover:text-ink'
                }`}
              >
                <LayoutGrid className="w-4 h-4" aria-hidden="true" />
              </button>
              <button
                type="button"
                aria-pressed={viewMode === 'list'}
                aria-label="List view"
                title="List view"
                onClick={() => onViewModeChange('list')}
                className={`lune-hit w-8 h-8 rounded-full grid place-items-center transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink/50 ${
                  viewMode === 'list'
                    ? 'bg-ink text-canvas'
                    : 'text-ink-secondary hover:text-ink'
                }`}
              >
                <List className="w-4 h-4" aria-hidden="true" />
              </button>
            </div>
          )}
        </div>
      </header>

      <div
        id={`${tabBaseId}-panel`}
        role="tabpanel"
        aria-labelledby={`${tabBaseId}-tab-${tab}`}
        tabIndex={0}
        className="relative focus-visible:outline-none"
      >
        {loading && items.length === 0 ? (
          viewMode === 'list' ? <ListRowsSkeleton count={6} /> : <PosterGridSkeleton count={10} />
        ) : failed ? (
          <LoadError
            title={tab === 'favorites' ? 'Couldn’t load your favourites' : 'Couldn’t load your watchlist'}
            onRetry={onRetry}
          />
        ) : items.length === 0 ? (
          <div className="py-20 flex flex-col items-center text-center">
            <div className="w-12 h-12 rounded-full bg-tone/[0.07] border border-tone/[0.08] grid place-items-center text-ink-secondary mb-4">
              {tab === 'favorites' ? (
                <Heart className="w-5 h-5" aria-hidden="true" />
              ) : (
                <Bookmark className="w-5 h-5" aria-hidden="true" />
              )}
            </div>
            <h2 className="text-lg font-semibold tracking-[-0.02em] text-ink">
              {tab === 'favorites' ? 'No favourites yet' : 'Your watchlist is empty'}
            </h2>
            <p className="mt-1.5 text-[15px] text-ink-secondary max-w-md leading-relaxed">
              {tab === 'favorites'
                ? 'Mark films, series, or episodes as a favourite from their page to keep them close.'
                : 'Save anything you want to watch later from a library preview or title page.'}
            </p>
            {onBrowse && browseLabel && (
              <button
                type="button"
                onClick={onBrowse}
                className="mt-6 inline-flex items-center justify-center h-11 px-6 rounded-full bg-ink hover:opacity-90 text-canvas font-semibold text-[15px] transition-opacity cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink/50 focus-visible:ring-offset-2 focus-visible:ring-offset-canvas"
              >
                {browseLabel}
              </button>
            )}
          </div>
        ) : viewMode === 'list' ? (
          <div className="flex flex-col">
            {items.map((item) => (
              <MediaListRow
                key={item.id}
                item={item}
                onSelect={onSelectItem}
                onRemove={removeHandler}
                removeLabel={removeLabel}
                onPreview={setTintItem}
              />
            ))}
          </div>
        ) : (
          <div className="lune-poster-grid">
            {items.map((item) => (
              <MediaCard
                key={item.id}
                item={item}
                onSelect={onSelectItem}
                onPreview={setTintItem}
                onRemove={removeHandler}
                removeLabel={removeLabel}
              />
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
