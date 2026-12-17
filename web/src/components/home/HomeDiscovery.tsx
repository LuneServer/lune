import { useEffect, useRef, useState } from 'react';
import { api, type MediaItemSummary, type SeriesSummary } from '../../lib/api';
import { MediaShelf, SHELF_CARD_CLASS } from '../MediaShelf';
import { MediaCard } from '../MediaCard';
import { SeriesCard } from '../SeriesCard';
import { itemTitleKeys, seriesTitleKeys } from './titleKeys';

export type DiscoveryTitle = { kind: 'item'; item: MediaItemSummary } | { kind: 'series'; series: SeriesSummary };

export interface HomeDiscovery {
  /** TMDB trending titles that are on this server and that this profile can open. */
  trending: DiscoveryTitle[];
  /** Highly rated films this profile hasn't watched, in a daily rotation. */
  unwatched: MediaItemSummary[];
  /** Trending lookup finished (or failed), so an empty list means "nothing", not "loading". */
  trendingSettled: boolean;
  /** Unwatched lookup finished (or failed), so an empty list means "nothing", not "loading". */
  unwatchedSettled: boolean;
}

/** Same order all day, a different order tomorrow: a small seeded shuffle keyed on the date. */
function dailyShuffle<T>(list: T[]): T[] {
  const d = new Date();
  let seed = d.getFullYear() * 400 + d.getMonth() * 32 + d.getDate();
  const out = [...list];
  for (let i = out.length - 1; i > 0; i--) {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    const j = seed % (i + 1);
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

/**
 * Trending matches are looked up through the normal catalog endpoints, so library access and age
 * limits decide what shows; a title this profile can't open is dropped.
 */
async function loadTrending(signal: AbortSignal): Promise<DiscoveryTitle[]> {
  const res = await api.discoverRequests({ tab: 'trending' }, signal);
  const owned = res.results.filter((r) => r.in_library);
  const settled = await Promise.allSettled(
    owned.map(async (r): Promise<DiscoveryTitle | null> => {
      if (r.media_type === 'movie' && r.library_item_id) {
        return { kind: 'item', item: await api.getItem(r.library_item_id, signal) };
      }
      if (r.media_type === 'tv' && r.library_id && r.library_series_title) {
        const { series } = await api.listSeries({ library_id: r.library_id, q: r.library_series_title }, signal);
        const match = series.find((x) => x.title === r.library_series_title);
        return match ? { kind: 'series', series: match } : null;
      }
      return null;
    }),
  );
  return settled.flatMap((s) => (s.status === 'fulfilled' && s.value ? [s.value] : []));
}

/**
 * Home's discovery sources, loaded once per mount. `trending` needs TMDB Discover, which the server
 * only offers when Requests is on and the profile may request (never Kids profiles).
 */
export function useHomeDiscovery(enabled: boolean, trendingAllowed: boolean, profileId?: string): HomeDiscovery {
  const [state, setState] = useState<HomeDiscovery>({
    trending: [],
    unwatched: [],
    trendingSettled: false,
    unwatchedSettled: false,
  });
  const profileRef = useRef(profileId);
  useEffect(() => {
    if (!enabled) return;
    // Coming back to Home keeps the last lists on screen while they refresh; a different profile
    // starts empty, so one profile never briefly sees another's picks (a Kids profile above all).
    if (profileRef.current !== profileId) {
      profileRef.current = profileId;
      setState({ trending: [], unwatched: [], trendingSettled: false, unwatchedSettled: false });
    }
    const ctrl = new AbortController();
    // Settle each source independently so a slow library query never holds Trending on skeletons
    // (and a slow TMDB lookup never holds the carousel's unwatched fallback).
    void api
      .listItems({ kind: 'movie', watched: 'unwatched', sort: 'rating', limit: 30 }, ctrl.signal)
      .then((res) => dailyShuffle(res.items))
      .catch(() => [] as MediaItemSummary[])
      .then((u) => {
        if (!ctrl.signal.aborted) {
          setState((prev) => ({ ...prev, unwatched: u, unwatchedSettled: true }));
        }
      });
    const trendingPromise = trendingAllowed
      ? loadTrending(ctrl.signal).catch(() => [] as DiscoveryTitle[])
      : Promise.resolve([] as DiscoveryTitle[]);
    void trendingPromise.then((t) => {
      if (!ctrl.signal.aborted) {
        setState((prev) => ({ ...prev, trending: t, trendingSettled: true }));
      }
    });
    return () => ctrl.abort();
    // A profile switch on Home reloads: picks and trending follow each profile's history and limits.
  }, [enabled, trendingAllowed, profileId]);
  return state;
}

interface RowsProps {
  /** Trending titles left after dropping what the carousel already shows. */
  trending: DiscoveryTitle[];
  /** Trending is still loading: hold the row's place so the rows below don't jump when it arrives. */
  loading: boolean;
  onSelectItem: (item: MediaItemSummary) => void;
  onSelectSeries: (series: SeriesSummary) => void;
}

const heading = 'text-lg font-semibold tracking-[-0.02em] text-ink';

/** The title keys (see titleKeys.ts) of a trending title. */
export function discoveryTitleKeys(t: DiscoveryTitle): string[] {
  return t.kind === 'item' ? itemTitleKeys(t.item) : seriesTitleKeys(t.series);
}

/**
 * "Trending this week": TMDB's trending titles that are on this server. Hidden when there are none,
 * or when the server can't offer trending (Requests off). The unwatched picks are not a row; they only
 * fill the carousel when nothing is in progress.
 */
export function HomeDiscoveryRows({ trending, loading, onSelectItem, onSelectSeries }: RowsProps) {
  if (loading && trending.length === 0) {
    // Placeholder posters only: no shelf, so no scroll arrows for a row that can't scroll yet.
    return (
      <section aria-busy="true" className="space-y-3">
        <div className="min-h-8 flex items-center">
          <h2 className={heading}>Trending this week</h2>
        </div>
        <div className="flex gap-3 sm:gap-4 lg:gap-5 overflow-hidden" aria-hidden="true">
          {Array.from({ length: 8 }, (_, i) => (
            <div key={i} className={SHELF_CARD_CLASS}>
              <div className="aspect-[2/3] rounded-xl bg-tone/[0.06] animate-pulse" />
            </div>
          ))}
        </div>
      </section>
    );
  }
  if (trending.length === 0) return null;
  return (
    <MediaShelf itemCount={trending.length} header={<h2 className={heading}>Trending this week</h2>}>
      {trending.map((t) =>
        t.kind === 'item' ? (
          <div key={`item:${t.item.id}`} className={SHELF_CARD_CLASS}>
            <MediaCard item={t.item} onSelect={onSelectItem} />
          </div>
        ) : (
          <div key={`series:${t.series.library_id}:${t.series.title}`} className={SHELF_CARD_CLASS}>
            <SeriesCard series={t.series} onSelect={onSelectSeries} />
          </div>
        ),
      )}
    </MediaShelf>
  );
}
