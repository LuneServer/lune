import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api, ApiError, type DiscoverItem, type RatingSource, type RequestStatus } from '../../lib/api';
import { viewCache } from '../../lib/cache';
import { genreForTab, NO_FILTERS, type BrowseFilters, type DiscoverTab } from '../../lib/requestStatus';

/** Appended pages in a row that may add nothing before infinite scroll stops early. */
const MAX_EMPTY_PAGES = 3;

export interface Browse {
  tab: DiscoverTab;
  setTab: (tab: DiscoverTab) => void;
  filters: BrowseFilters;
  setFilters: (patch: Partial<BrowseFilters>) => void;
  search: string;
  setSearch: (text: string) => void;
  /** The search in effect, once typing pauses. A search ignores every filter but availability. */
  query: string;
  /** Titles to show, after "Hide what we have" and "Only what we have". */
  items: DiscoverItem[];
  /** Loaded titles before that. */
  loadedCount: number;
  loading: boolean;
  failed: boolean;
  retry: () => void;
  hasMore: boolean;
  loadingMore: boolean;
  loadMoreFailed: boolean;
  loadMore: () => void;
  /** Changes with everything that starts a new list. */
  key: string;
  /** Records on its poster that a title was asked for, changed or cancelled ('' clears it). */
  mark: (mediaType: string, tmdbId: number, status: RequestStatus | '', requestId?: string) => void;
}

const titleKey = (it: DiscoverItem) => `${it.media_type}:${it.tmdb_id}`;

/**
 * Titles to ask for, from TMDB through the server: tabs, search, filters and endless scrolling. The
 * list lives above the page's tabs, and in the view cache, so coming back finds it as it was.
 */
export function useBrowse({
  active,
  ratingSource,
  onRefused,
}: {
  active: boolean;
  ratingSource: RatingSource;
  /** The server no longer lets this person ask for titles. */
  onRefused: () => void;
}): Browse {
  const cached = useRef(viewCache.getRequestsState()).current;
  const [tab, setTabState] = useState<DiscoverTab>(cached?.discoverTab ?? 'trending');
  const [filters, setFiltersState] = useState<BrowseFilters>(cached?.filters ?? NO_FILTERS);
  const [search, setSearch] = useState(cached?.searchInput ?? '');
  const [query, setQuery] = useState(cached?.debouncedQuery ?? '');

  // Trending on its own mixes films and series; "mixed" keeps it that way once filtered.
  const filtered =
    filters.sort !== 'popularity' ||
    filters.genre > 0 ||
    filters.year > 0 ||
    filters.dateFrom !== '' ||
    filters.dateTo !== '' ||
    filters.minRating > 0 ||
    filters.language !== '';
  const { availability, ...sent } = filters;
  const key = JSON.stringify([tab, query, sent, ratingSource]);

  const restored = cached?.discoverItems?.length && cached.discoverKey === key ? cached : undefined;
  const [items, setItems] = useState<DiscoverItem[]>(restored?.discoverItems ?? []);
  const [nextPage, setNextPage] = useState(restored?.nextPage ?? 2);
  const [serverHasMore, setServerHasMore] = useState(restored?.serverHasMore ?? false);
  const [loading, setLoading] = useState(!restored);
  const [failed, setFailed] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [loadMoreFailed, setLoadMoreFailed] = useState(false);

  /** The list on screen (or loading) answers this key; anything else needs a new one. */
  const loadedKey = useRef(restored ? key : '');
  const itemsRef = useRef(items);
  itemsRef.current = items;
  const controller = useRef<AbortController | null>(null);
  const appending = useRef(false);
  const emptyPages = useRef(0);
  const onRefusedRef = useRef(onRefused);
  onRefusedRef.current = onRefused;

  useEffect(() => {
    const timer = window.setTimeout(() => setQuery(search.trim()), search.trim() ? 300 : 0);
    return () => window.clearTimeout(timer);
  }, [search]);

  const load = useCallback(
    async (page: number, append: boolean) => {
      if (append && appending.current) return;
      controller.current?.abort();
      const ctl = new AbortController();
      controller.current = ctl;
      appending.current = append;
      setLoadMoreFailed(false);
      setLoadingMore(append);
      if (!append) {
        emptyPages.current = 0;
        setLoading(true);
        setFailed(false);
      }
      try {
        const f = filters;
        const res = await api.discoverRequests(
          query
            ? { q: query, page }
            : {
                tab: tab === 'trending' && filtered ? 'mixed' : tab,
                page,
                sort: f.sort !== 'popularity' ? f.sort : undefined,
                genre: f.genre || undefined,
                year: !f.dateFrom && !f.dateTo ? f.year || undefined : undefined,
                date_from: f.dateFrom || undefined,
                date_to: f.dateTo || undefined,
                min_rating: f.minRating || undefined,
                language: tab !== 'anime' ? f.language || undefined : undefined,
              },
          ctl.signal,
        );
        if (ctl.signal.aborted) return;
        const results = Array.isArray(res.results) ? res.results : [];
        const seen = new Set(append ? itemsRef.current.map(titleKey) : []);
        const fresh = results.filter((it) => !seen.has(titleKey(it)) && seen.add(titleKey(it)));
        emptyPages.current = append && fresh.length === 0 ? emptyPages.current + 1 : 0;
        const current = res.page || page;
        setNextPage(res.next_page ?? current + 1);
        setServerHasMore((res.has_more ?? current < (res.total_pages || 1)) && emptyPages.current < MAX_EMPTY_PAGES);
        setItems((prev) => (append ? (fresh.length > 0 ? [...prev, ...fresh] : prev) : fresh));
      } catch (err) {
        if (ctl.signal.aborted) return;
        if (err instanceof ApiError && err.status === 403) onRefusedRef.current();
        if (append) {
          setLoadMoreFailed(true);
        } else {
          // Titles from before would look like the answer to this search.
          setItems([]);
          setServerHasMore(false);
          setFailed(true);
        }
      } finally {
        if (!ctl.signal.aborted) {
          appending.current = false;
          setLoading(false);
          setLoadingMore(false);
        }
      }
    },
    // `key` covers tab, query, the filters the server applies and the rating source.
    [key],
  );

  useEffect(() => {
    if (!active || loadedKey.current === key) return;
    loadedKey.current = key;
    void load(1, false);
  }, [active, key, load]);

  useEffect(
    () => () => {
      // Unfinished when the page closed: start again next time.
      controller.current?.abort();
      loadedKey.current = '';
    },
    [],
  );

  useEffect(() => {
    viewCache.patchRequestsState({
      discoverTab: tab,
      filters,
      searchInput: search,
      debouncedQuery: query,
      discoverItems: loading || failed ? [] : items,
      discoverKey: key,
      nextPage,
      serverHasMore,
    });
  }, [tab, filters, search, query, items, key, nextPage, serverHasMore, loading, failed]);

  const setFilters = useCallback((patch: Partial<BrowseFilters>) => setFiltersState((prev) => ({ ...prev, ...patch })), []);
  const setTab = useCallback((next: DiscoverTab) => {
    setSearch('');
    setQuery('');
    setTabState(next);
    setFiltersState((prev) => ({ ...prev, genre: genreForTab(prev.genre, next) }));
  }, []);
  const mark = useCallback((mediaType: string, tmdbId: number, status: RequestStatus | '', requestId?: string) => {
    setItems((prev) =>
      prev.map((it) =>
        it.media_type === mediaType && it.tmdb_id === tmdbId ? { ...it, request_status: status, request_id: requestId } : it,
      ),
    );
  }, []);

  const shown = useMemo(
    () => (availability === 'all' ? items : items.filter((it) => it.in_library === (availability === 'available'))),
    [items, availability],
  );

  return {
    tab,
    setTab,
    filters,
    setFilters,
    search,
    setSearch,
    query,
    items: shown,
    loadedCount: items.length,
    loading,
    failed,
    retry: () => void load(1, false),
    hasMore: serverHasMore,
    loadingMore,
    loadMoreFailed,
    loadMore: useCallback(() => {
      if (serverHasMore && !loading) void load(nextPage, true);
    }, [serverHasMore, loading, load, nextPage]),
    key: `${key}|${availability}`,
    mark,
  };
}
