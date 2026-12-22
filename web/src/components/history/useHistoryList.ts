import { useCallback, useEffect, useRef, useState } from 'react';
import { api, type HistoryFilters, type PlaybackHistoryEntry } from '../../lib/api';

const PAGE = 50;
/** The most the server returns at once. */
const MAX_PAGE = 200;

export interface HistoryList {
  entries: PlaybackHistoryEntry[];
  total: number;
  asOf?: string;
}

/**
 * The viewer's own plays, newest first, a page at a time. `initial` is the list as it was when the
 * page was left: it shows at once, and what has changed since is fetched over it.
 */
export function useHistoryList(filters: HistoryFilters, playsOnly: boolean, initial?: HistoryList) {
  const [list, setList] = useState<HistoryList>(initial ?? { entries: [], total: 0 });
  const [loading, setLoading] = useState(true);
  const [loaded, setLoaded] = useState(Boolean(initial));
  const [failed, setFailed] = useState(false);
  const [more, setMore] = useState<'idle' | 'loading' | 'failed'>('idle');
  const [attempt, setAttempt] = useState(0);
  // Bumped whenever the list restarts, so a page still in flight can't be added to the new one.
  const generation = useRef(0);
  const restored = useRef(initial?.entries);

  useEffect(() => {
    const gen = ++generation.current;
    const before = restored.current;
    restored.current = undefined;
    setLoading(true);
    setFailed(false);
    setMore('idle');
    api
      .listPlaybackHistory(filters, {
        limit: Math.min(MAX_PAGE, Math.max(PAGE, before?.length ?? 0)),
        plays_only: playsOnly,
        item_state: true,
      })
      .then((h) => {
        if (gen !== generation.current) return;
        const oldest = h.entries[h.entries.length - 1]?.started_at;
        const older = (before ?? []).filter((e) => oldest !== undefined && e.started_at < oldest);
        setList({ entries: [...h.entries, ...older], total: h.total, asOf: h.as_of });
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
    ...list,
    loading,
    loaded,
    failed,
    more,
    hasMore: entries.length < total,
    loadMore,
    retry: useCallback(() => setAttempt((n) => n + 1), []),
  };
}
