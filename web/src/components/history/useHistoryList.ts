import { useCallback, useEffect, useRef, useState } from 'react';
import { api, type HistoryFilters } from '../../lib/api';
import { newestPlays, type HistoryList } from '../../lib/historyPages';

const PAGE = 50;
/** What a list was asked for: the filters are compared by identity. */
interface Asked {
  filters: HistoryFilters;
  playsOnly: boolean;
}

/**
 * The viewer's own plays, newest first, a page at a time. `initial` is the list as it was when the
 * page was left: it shows at once while the same rows are fetched again.
 */
export function useHistoryList(filters: HistoryFilters, playsOnly: boolean, initial?: HistoryList) {
  const [list, setList] = useState<HistoryList & { asked: Asked }>(() => ({
    ...(initial ?? { entries: [], total: 0 }),
    asked: { filters, playsOnly },
  }));
  const [loading, setLoading] = useState(true);
  const [loaded, setLoaded] = useState(Boolean(initial));
  const [failed, setFailed] = useState(false);
  const [more, setMore] = useState<'idle' | 'loading' | 'failed'>('idle');
  const [attempt, setAttempt] = useState(0);
  // Bumped whenever the list restarts, so a page still in flight can't be added to the new one.
  const generation = useRef(0);
  const restored = useRef(initial?.entries.length ?? 0);

  useEffect(() => {
    const gen = ++generation.current;
    const count = Math.max(PAGE, restored.current);
    restored.current = 0;
    setLoading(true);
    setFailed(false);
    setMore('idle');
    newestPlays((page) => api.listPlaybackHistory(filters, { ...page, plays_only: playsOnly, item_state: true }), count)
      .then((fresh) => {
        if (gen !== generation.current) return;
        setList({ ...fresh, asked: { filters, playsOnly } });
        setLoaded(true);
      })
      .catch(() => gen === generation.current && setFailed(true))
      .finally(() => gen === generation.current && setLoading(false));
  }, [filters, playsOnly, attempt]);

  const { entries, total, asOf } = list;
  const loadMore = useCallback(() => {
    const gen = generation.current;
    setMore('loading');
    api
      .listPlaybackHistory(filters, {
        limit: PAGE,
        offset: entries.length,
        plays_only: playsOnly,
        as_of: asOf,
        item_state: true,
      })
      .then((h) => {
        if (gen !== generation.current) return;
        setList((prev) => {
          const seen = new Set(prev.entries.map((e) => e.id));
          const added = h.entries.filter((e) => !seen.has(e.id));
          // An empty page means plays have been removed since: this is the end.
          return { ...prev, entries: [...prev.entries, ...added], total: added.length > 0 ? h.total : prev.entries.length };
        });
        setMore('idle');
      })
      .catch(() => gen === generation.current && setMore('failed'));
  }, [filters, playsOnly, entries.length, asOf]);

  return {
    entries,
    total,
    asOf,
    /** The filters these entries match: the ones before while new ones load. */
    filters: list.asked.filters,
    /** The entries answer what is asked for now. */
    current: list.asked.filters === filters && list.asked.playsOnly === playsOnly,
    loading,
    loaded,
    failed,
    more,
    hasMore: entries.length < total,
    loadMore,
    retry: useCallback(() => setAttempt((n) => n + 1), []),
  };
}
