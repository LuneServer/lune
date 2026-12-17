import { useCallback, useContext, useEffect, useId, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import {
  ArrowUpDown,
  Check,
  CheckCircle2,
  ChevronDown,
  Clock,
  Inbox,
  LayoutGrid,
  List,
  Loader2,
  Plus,
  Search,
  SlidersHorizontal,
  X,
  XCircle,
} from 'lucide-react';
import {
  api,
  ApiError,
  type DiscoverItem,
  type DiscoverSort,
  type MediaRequest,
  type RequestStatus,
} from '../lib/api';
import { minRatingOptions, primaryRatingSource, RatingSourcesContext } from '../lib/ratingSources';
import { viewCache } from '../lib/cache';
import { Ambient } from './detail/Ambient';
import { DetailMenu, MenuGroup, MenuItem } from './detail/DetailMenu';
import { BAR_PILL } from './detail/DetailTabs';
import { FadeInImg } from './FadeInImg';
import { LuneMark } from './LuneMark';
import { POSTER_PILL } from './MediaCard';
import { PosterRatingBadge, RatingBadges } from './RatingBadges';
import { RequestConfirmDialog } from './RequestConfirmDialog';
import { LibraryIcon } from './shell/nav';

interface Props {
  isAdmin: boolean;
  currentUserId: string;
  onSelectItem: (itemId: string) => void;
  onSelectSeries: (libraryId: string, title: string) => void;
}

type PageTab = 'discover' | 'mine' | 'all';
type DiscoverTab = 'trending' | 'movies' | 'tv' | 'anime';
type AvailabilityFilter = 'all' | 'requestable' | 'available';

const DISCOVER_CATEGORIES: { id: DiscoverTab; label: string }[] = [
  { id: 'trending', label: 'Trending' },
  { id: 'movies', label: 'Movies' },
  { id: 'tv', label: 'TV Shows' },
  { id: 'anime', label: 'Anime' },
];

const SORTS: { value: DiscoverSort; label: string; short: string }[] = [
  { value: 'popularity', label: 'Most popular', short: 'Popular' },
  { value: 'rating', label: 'Top rated', short: 'Top rated' },
  { value: 'newest', label: 'Newest', short: 'Newest' },
  { value: 'upcoming', label: 'Upcoming', short: 'Upcoming' },
];

const MOVIE_GENRES: { id: number; name: string }[] = [
  { id: 28, name: 'Action' },
  { id: 12, name: 'Adventure' },
  { id: 16, name: 'Animation' },
  { id: 35, name: 'Comedy' },
  { id: 80, name: 'Crime' },
  { id: 99, name: 'Documentary' },
  { id: 18, name: 'Drama' },
  { id: 10751, name: 'Family' },
  { id: 14, name: 'Fantasy' },
  { id: 36, name: 'History' },
  { id: 27, name: 'Horror' },
  { id: 10402, name: 'Music' },
  { id: 9648, name: 'Mystery' },
  { id: 10749, name: 'Romance' },
  { id: 878, name: 'Sci-Fi' },
  { id: 53, name: 'Thriller' },
  { id: 10752, name: 'War' },
  { id: 37, name: 'Western' },
];

const TV_GENRES: { id: number; name: string }[] = [
  { id: 10759, name: 'Action & Adventure' },
  { id: 16, name: 'Animation' },
  { id: 35, name: 'Comedy' },
  { id: 80, name: 'Crime' },
  { id: 99, name: 'Documentary' },
  { id: 18, name: 'Drama' },
  { id: 10751, name: 'Family' },
  { id: 10762, name: 'Kids' },
  { id: 9648, name: 'Mystery' },
  { id: 10765, name: 'Sci-Fi & Fantasy' },
  { id: 10768, name: 'War & Politics' },
  { id: 37, name: 'Western' },
];

const ANIME_GENRES = TV_GENRES.filter((g) => g.id !== 16);

const LANGUAGE_OPTIONS: { code: string; label: string }[] = [
  { code: 'en', label: 'English' },
  { code: 'ja', label: 'Japanese' },
  { code: 'ko', label: 'Korean' },
  { code: 'fr', label: 'French' },
  { code: 'es', label: 'Spanish' },
  { code: 'de', label: 'German' },
  { code: 'zh', label: 'Chinese' },
  { code: 'it', label: 'Italian' },
];

const DISCOVER_YEARS: number[] = (() => {
  const maxYear = new Date().getFullYear() + 1;
  const years: number[] = [];
  for (let y = maxYear; y >= 1970; y--) {
    years.push(y);
  }
  return years;
})();

/** Appended pages in a row that may add nothing before infinite scroll stops early. */
const MAX_EMPTY_DISCOVER_PAGES = 3;

const CHIP =
  'inline-flex items-center gap-1.5 h-9 px-4 shrink-0 rounded-full border text-sm whitespace-nowrap transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink/50';
const CHIP_OFF = 'bg-tone/[0.06] border-tone/[0.08] text-ink-secondary font-medium hover:bg-tone/[0.12] hover:text-ink';
const CHIP_ON = 'bg-tone/[0.16] border-tone/[0.24] text-ink font-semibold';
const CANVAS_PILL =
  'relative inline-flex items-center gap-2 h-10 px-4 rounded-full bg-tone/[0.08] hover:bg-tone/[0.14] border border-tone/[0.1] text-sm font-semibold text-ink disabled:opacity-50 transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink/50';

function chip(on: boolean) {
  return `${CHIP} ${on ? CHIP_ON : CHIP_OFF}`;
}

function smallChip(on: boolean) {
  return `${chip(on)} !h-8 !px-3.5`;
}

function genresForTab(tab: DiscoverTab): { id: number; name: string }[] {
  if (tab === 'tv') return TV_GENRES;
  if (tab === 'anime') return ANIME_GENRES;
  return MOVIE_GENRES;
}

function formatRelativeDate(iso: string): string {
  const ts = Date.parse(iso);
  if (Number.isNaN(ts)) return '';
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (diffSec < 60) return 'just now';
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h ago`;
  const diffDay = Math.floor(diffHr / 24);
  if (diffDay < 30) return `${diffDay}d ago`;
  return new Date(ts).toLocaleDateString();
}

function mediaTypeLabel(mediaType: 'movie' | 'tv', isAnime: boolean): string {
  if (isAnime) return 'Anime';
  return mediaType === 'movie' ? 'Movie' : 'Series';
}

function mediaLibKind(mediaType: 'movie' | 'tv', isAnime: boolean): 'anime' | 'movies' | 'shows' {
  if (isAnime) return 'anime';
  return mediaType === 'movie' ? 'movies' : 'shows';
}

function StatusBadge({ status }: { status: RequestStatus }) {
  switch (status) {
    case 'available':
      return (
        <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-healthy/15 border border-healthy/20 text-ink text-xs font-medium">
          <CheckCircle2 className="w-3.5 h-3.5 text-healthy" aria-hidden="true" />
          Available
        </span>
      );
    case 'approved':
      return (
        <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-tone/[0.1] border border-tone/[0.12] text-ink text-xs font-medium">
          <Check className="w-3.5 h-3.5 text-ink-secondary" aria-hidden="true" />
          Approved
        </span>
      );
    case 'processing':
      return (
        <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-telemetry/15 border border-telemetry/25 text-ink text-xs font-medium">
          <Loader2 className="w-3.5 h-3.5 text-telemetry motion-safe:animate-spin" aria-hidden="true" />
          Processing
        </span>
      );
    case 'pending':
      return (
        <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-warning/15 border border-warning/25 text-ink text-xs font-medium">
          <Clock className="w-3.5 h-3.5 text-warning" aria-hidden="true" />
          Pending
        </span>
      );
    case 'declined':
      return (
        <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-danger/15 border border-danger/25 text-ink text-xs font-medium">
          <XCircle className="w-3.5 h-3.5 text-danger" aria-hidden="true" />
          Declined
        </span>
      );
    case 'failed':
      return (
        <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-danger/15 border border-danger/25 text-ink text-xs font-medium">
          <XCircle className="w-3.5 h-3.5 text-danger" aria-hidden="true" />
          Failed
        </span>
      );
  }
}

function FilterGroup({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div role="group" aria-label={label}>
      <div className="px-1 pb-2 text-[13px] font-medium text-ink-secondary">{label}</div>
      <div className="flex flex-wrap gap-1.5">{children}</div>
    </div>
  );
}

export function RequestsPage({
  isAdmin,
  currentUserId,
  onSelectItem,
  onSelectSeries,
}: Props) {
  const initialCache = useRef(viewCache.getRequestsState()).current;
  const tabBaseId = useId();
  const tabListRef = useRef<HTMLDivElement>(null);

  // The server filters and sorts by each title's effective score (this source, else TMDB),
  // like library grids, so the options are worded in this source's scale.
  const { enabled: enabledRatingSources, available: availableRatingSources } =
    useContext(RatingSourcesContext);
  const ratingSource = primaryRatingSource(enabledRatingSources, availableRatingSources);
  const canRestoreDiscover = Boolean(
    initialCache &&
      initialCache.discoverItems.length > 0 &&
      initialCache.ratingSource === ratingSource,
  );

  const [activeTab, setActiveTab] = useState<PageTab>(() =>
    initialCache && (initialCache.activeTab !== 'all' || isAdmin)
      ? initialCache.activeTab
      : 'discover',
  );

  // Discover state
  const [discoverTab, setDiscoverTab] = useState<DiscoverTab>(
    initialCache?.discoverTab ?? 'trending',
  );
  const [sort, setSort] = useState<DiscoverSort>(initialCache?.sort ?? 'popularity');
  const [genre, setGenre] = useState<number>(initialCache?.genre ?? 0);
  const [year, setYear] = useState<number>(initialCache?.year ?? 0);
  const [dateFrom, setDateFrom] = useState<string>(initialCache?.dateFrom ?? '');
  const [dateTo, setDateTo] = useState<string>(initialCache?.dateTo ?? '');
  const [minRating, setMinRating] = useState<number>(initialCache?.minRating ?? 0);
  const [language, setLanguage] = useState<string>(initialCache?.language ?? '');
  const [availability, setAvailability] = useState<AvailabilityFilter>(
    initialCache?.availability ?? 'all',
  );
  const [viewMode, setViewMode] = useState<'poster' | 'list'>(() => {
    try {
      return localStorage.getItem('lune_view_mode') === 'list' ? 'list' : 'poster';
    } catch {
      return 'poster';
    }
  });
  const [sortOpen, setSortOpen] = useState(false);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [tintItem, setTintItem] = useState<DiscoverItem | null>(null);
  const [searchInput, setSearchInput] = useState(initialCache?.searchInput ?? '');
  const [debouncedQuery, setDebouncedQuery] = useState(initialCache?.debouncedQuery ?? '');
  const [discoverItems, setDiscoverItems] = useState<DiscoverItem[]>(() =>
    canRestoreDiscover ? initialCache!.discoverItems : [],
  );
  const discoverItemsRef = useRef(discoverItems);
  discoverItemsRef.current = discoverItems;
  const [nextPage, setNextPage] = useState(() =>
    canRestoreDiscover ? initialCache!.nextPage : 2,
  );
  const [serverHasMore, setServerHasMore] = useState(() =>
    canRestoreDiscover ? initialCache!.serverHasMore : false,
  );
  const [discoverLoading, setDiscoverLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [loadMoreFailed, setLoadMoreFailed] = useState(false);
  const [discoverErr, setDiscoverErr] = useState('');
  const loadMoreInFlightRef = useRef(false);
  const emptyPageStreakRef = useRef(0);
  const loadMoreSentinelRef = useRef<HTMLDivElement>(null);

  const availableGenres = useMemo(() => genresForTab(discoverTab), [discoverTab]);
  const ratingOptions = useMemo(() => minRatingOptions(ratingSource), [ratingSource]);

  const sheetFilterCount = useMemo(() => {
    let count = 0;
    if (!debouncedQuery) {
      if (year > 0 || dateFrom !== '' || dateTo !== '') count++;
      if (minRating > 0) count++;
      if (language !== '' && discoverTab !== 'anime') count++;
    }
    if (availability === 'available') count++;
    return count;
  }, [debouncedQuery, year, dateFrom, dateTo, minRating, language, discoverTab, availability]);

  const activeFilterCount = useMemo(() => {
    let count = sheetFilterCount;
    if (!debouncedQuery) {
      if (sort !== 'popularity') count++;
      if (genre > 0) count++;
    }
    if (availability === 'requestable') count++;
    return count;
  }, [sheetFilterCount, debouncedQuery, sort, genre, availability]);

  const filteredDiscoverItems = useMemo(() => {
    if (availability === 'requestable') {
      return discoverItems.filter((item) => !item.in_library);
    }
    if (availability === 'available') {
      return discoverItems.filter((item) => item.in_library);
    }
    return discoverItems;
  }, [discoverItems, availability]);

  function handleSelectDiscoverTab(nextTab: DiscoverTab) {
    setSearchInput('');
    setDebouncedQuery('');
    const nextGenres = genresForTab(nextTab);
    if (genre > 0 && !nextGenres.some((g) => g.id === genre)) {
      setGenre(0);
    }
    if (nextTab === 'anime' && language !== '') {
      setLanguage('');
    }
    setDiscoverTab(nextTab);
  }

  function handleSortChange(nextSort: DiscoverSort) {
    setSort(nextSort);
    if (nextSort !== 'popularity' && discoverTab === 'trending') {
      setDiscoverTab('movies');
    }
  }

  function handleGenreChange(nextGenre: number) {
    setGenre(nextGenre);
    if (nextGenre > 0 && discoverTab === 'trending') {
      setDiscoverTab('movies');
    }
  }

  function handleYearChange(nextYear: number) {
    setYear(nextYear);
    if (nextYear > 0) {
      setDateFrom('');
      setDateTo('');
      if (discoverTab === 'trending') {
        setDiscoverTab('movies');
      }
    }
  }

  function handleDateRangeChange(nextFrom: string, nextTo: string) {
    setDateFrom(nextFrom);
    setDateTo(nextTo);
    if (nextFrom || nextTo) {
      setYear(0);
      if (discoverTab === 'trending') {
        setDiscoverTab('movies');
      }
    }
  }

  const dateFilterLabel = useMemo(() => {
    const fmt = (iso: string) => {
      if (iso.endsWith('-01-01') || iso.endsWith('-12-31')) return iso.slice(0, 4);
      const d = new Date(`${iso}T00:00:00`);
      if (Number.isNaN(d.getTime())) return iso;
      return d.toLocaleDateString(undefined, { month: 'short', year: 'numeric' });
    };
    if (dateFrom && dateTo) {
      const a = fmt(dateFrom);
      const b = fmt(dateTo);
      return a === b ? a : `${a}–${b}`;
    }
    if (dateFrom) return `${fmt(dateFrom)}+`;
    if (dateTo) return `≤ ${fmt(dateTo)}`;
    if (year > 0) return String(year);
    return '';
  }, [year, dateFrom, dateTo]);

  function handleMinRatingChange(nextMinRating: number) {
    setMinRating(nextMinRating);
    if (nextMinRating > 0 && discoverTab === 'trending') {
      setDiscoverTab('movies');
    }
  }

  function handleLanguageChange(nextLanguage: string) {
    setLanguage(nextLanguage);
    if (nextLanguage !== '' && discoverTab === 'trending') {
      setDiscoverTab('movies');
    }
  }

  function handleResetFilters() {
    setSort('popularity');
    setGenre(0);
    setYear(0);
    setDateFrom('');
    setDateTo('');
    setMinRating(0);
    setLanguage('');
    setAvailability('all');
  }

  // Confirm request modal
  const [confirmItem, setConfirmItem] = useState<DiscoverItem | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [submitErr, setSubmitErr] = useState('');

  const handleSetViewMode = (mode: 'poster' | 'list') => {
    setViewMode(mode);
    try {
      localStorage.setItem('lune_view_mode', mode);
    } catch {
      // ignore storage errors
    }
  };

  // Requests list state
  const [requests, setRequests] = useState<MediaRequest[]>(() => initialCache?.requests ?? []);
  const [pendingCount, setPendingCount] = useState(() => initialCache?.pendingCount ?? 0);
  const [requestsLoading, setRequestsLoading] = useState(false);
  const [requestsErr, setRequestsErr] = useState('');
  const [busyId, setBusyId] = useState<string | null>(null);
  const [decliningId, setDecliningId] = useState<string | null>(null);
  const [declineNote, setDeclineNote] = useState('');

  const searchAbortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setDebouncedQuery(searchInput.trim());
    }, 300);
    return () => window.clearTimeout(timer);
  }, [searchInput]);

  const loadDiscover = useCallback(
    async (targetPage: number, append: boolean) => {
      if (append) {
        if (loadMoreInFlightRef.current) return;
        loadMoreInFlightRef.current = true;
        setLoadingMore(true);
        setLoadMoreFailed(false);
      } else {
        searchAbortRef.current?.abort();
        loadMoreInFlightRef.current = false;
        emptyPageStreakRef.current = 0;
        setDiscoverLoading(true);
        setLoadingMore(false);
        setLoadMoreFailed(false);
        setDiscoverErr('');
      }

      const controller = new AbortController();
      searchAbortRef.current = controller;

      try {
        const res = await api.discoverRequests(
          {
            tab: debouncedQuery ? undefined : discoverTab,
            q: debouncedQuery || undefined,
            page: targetPage,
            ...(debouncedQuery
              ? {}
              : {
                  sort: sort !== 'popularity' ? sort : undefined,
                  genre: genre > 0 ? genre : undefined,
                  year: !dateFrom && !dateTo && year > 0 ? year : undefined,
                  date_from: dateFrom || undefined,
                  date_to: dateTo || undefined,
                  min_rating: minRating > 0 ? minRating : undefined,
                  language: discoverTab !== 'anime' && language ? language : undefined,
                }),
          },
          controller.signal,
        );
        if (controller.signal.aborted) return;
        const results = Array.isArray(res.results) ? res.results : [];
        const resolvedPage = res.page || targetPage;
        const resolvedTotalPages = res.total_pages || 1;
        let unique = results;
        if (append) {
          const seen = new Set(discoverItemsRef.current.map((it) => `${it.media_type}:${it.tmdb_id}`));
          unique = results.filter((it) => !seen.has(`${it.media_type}:${it.tmdb_id}`));
        }
        emptyPageStreakRef.current = append && unique.length === 0 ? emptyPageStreakRef.current + 1 : 0;
        const more = res.has_more ?? resolvedPage < resolvedTotalPages;
        setNextPage(res.next_page ?? resolvedPage + 1);
        setServerHasMore(more && emptyPageStreakRef.current < MAX_EMPTY_DISCOVER_PAGES);
        setDiscoverItems((prev) => {
          if (!append) return results;
          const seen = new Set(prev.map((it) => `${it.media_type}:${it.tmdb_id}`));
          const fresh = results.filter((it) => !seen.has(`${it.media_type}:${it.tmdb_id}`));
          return fresh.length > 0 ? [...prev, ...fresh] : prev;
        });
      } catch (err) {
        if (controller.signal.aborted) return;
        if (append) {
          setLoadMoreFailed(true);
        } else {
          setDiscoverErr(err instanceof ApiError ? err.message : 'Unable to load titles right now.');
        }
      } finally {
        if (!controller.signal.aborted) {
          if (append) loadMoreInFlightRef.current = false;
          setDiscoverLoading(false);
          setLoadingMore(false);
        }
      }
    },
    [discoverTab, debouncedQuery, sort, genre, year, dateFrom, dateTo, minRating, language, ratingSource],
  );

  const discoverQueryKey = JSON.stringify([
    discoverTab,
    debouncedQuery,
    sort,
    genre,
    year,
    dateFrom,
    dateTo,
    minRating,
    language,
    ratingSource,
  ]);
  const restoredDiscoverKeyRef = useRef<string | null>(
    canRestoreDiscover ? discoverQueryKey : null,
  );

  useEffect(() => {
    viewCache.setRequestsState({
      activeTab,
      discoverTab,
      sort,
      genre,
      year,
      dateFrom,
      dateTo,
      minRating,
      language,
      availability,
      searchInput,
      debouncedQuery,
      discoverItems,
      nextPage,
      serverHasMore,
      ratingSource,
      requests,
      pendingCount,
    });
  }, [
    activeTab,
    discoverTab,
    sort,
    genre,
    year,
    dateFrom,
    dateTo,
    minRating,
    language,
    availability,
    searchInput,
    debouncedQuery,
    discoverItems,
    nextPage,
    serverHasMore,
    ratingSource,
    requests,
    pendingCount,
  ]);

  useEffect(() => {
    if (activeTab !== 'discover') return;
    if (restoredDiscoverKeyRef.current === discoverQueryKey) return;
    restoredDiscoverKeyRef.current = null;
    loadDiscover(1, false);
    return () => {
      searchAbortRef.current?.abort();
      loadMoreInFlightRef.current = false;
    };
  }, [activeTab, discoverQueryKey, loadDiscover]);

  const discoverHasMore = activeTab === 'discover' && serverHasMore;

  const loadMoreDiscover = useCallback(() => {
    if (!discoverHasMore || discoverLoading || loadingMore || loadMoreInFlightRef.current) return;
    loadDiscover(nextPage, true);
  }, [discoverHasMore, discoverLoading, loadingMore, loadDiscover, nextPage]);

  useEffect(() => {
    const el = loadMoreSentinelRef.current;
    if (!el || !discoverHasMore || discoverLoading || loadingMore || loadMoreFailed) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) loadMoreDiscover();
      },
      { rootMargin: '1200px 0px' },
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [
    discoverHasMore,
    discoverLoading,
    loadingMore,
    loadMoreFailed,
    loadMoreDiscover,
    filteredDiscoverItems.length,
    viewMode,
  ]);

  const loadRequests = useCallback(
    async (scope: 'mine' | 'all', signal?: AbortSignal) => {
      setRequestsLoading(true);
      setRequestsErr('');
      try {
        const res = await api.listRequests({ scope, limit: 100 }, signal);
        if (signal?.aborted) return;
        setRequests(Array.isArray(res.requests) ? res.requests : []);
        setPendingCount(res.pending_count ?? 0);
      } catch (err) {
        if (signal?.aborted) return;
        setRequestsErr(err instanceof ApiError ? err.message : 'Failed to load requests.');
      } finally {
        if (!signal?.aborted) setRequestsLoading(false);
      }
    },
    [],
  );

  useEffect(() => {
    if (activeTab === 'discover') {
      if (isAdmin) {
        api
          .listRequests({ scope: 'all', status: 'pending', limit: 1 })
          .then((res) => setPendingCount(res.pending_count))
          .catch(() => {});
      }
      return;
    }
    const controller = new AbortController();
    loadRequests(activeTab === 'all' ? 'all' : 'mine', controller.signal);
    return () => controller.abort();
  }, [activeTab, isAdmin, loadRequests]);

  async function handleSubmitRequest() {
    if (!confirmItem || submitting) return;
    setSubmitting(true);
    setSubmitErr('');
    try {
      const created = await api.createRequest({
        media_type: confirmItem.media_type,
        tmdb_id: confirmItem.tmdb_id,
        is_anime: confirmItem.is_anime,
      });
      setDiscoverItems((prev) =>
        prev.map((it) =>
          it.tmdb_id === confirmItem.tmdb_id && it.media_type === confirmItem.media_type
            ? { ...it, request_id: created.id, request_status: created.status }
            : it,
        ),
      );
      setConfirmItem(null);
    } catch (err) {
      setSubmitErr(err instanceof ApiError ? err.message : 'Could not submit request.');
    } finally {
      setSubmitting(false);
    }
  }

  async function handleCancelRequest(req: MediaRequest) {
    setBusyId(req.id);
    setRequestsErr('');
    try {
      await api.deleteRequest(req.id);
      setRequests((prev) => prev.filter((r) => r.id !== req.id));
      if (req.status === 'pending') {
        setPendingCount((c) => Math.max(0, c - 1));
      }
      setDiscoverItems((prev) =>
        prev.map((it) =>
          it.request_id === req.id ? { ...it, request_id: undefined, request_status: '' } : it,
        ),
      );
    } catch (err) {
      setRequestsErr(err instanceof ApiError ? err.message : 'Failed to cancel request.');
    } finally {
      setBusyId(null);
    }
  }

  async function handleApprove(req: MediaRequest) {
    setBusyId(req.id);
    setRequestsErr('');
    try {
      const updated = await api.adminApproveRequest(req.id);
      setRequests((prev) => prev.map((r) => (r.id === req.id ? updated : r)));
      if (req.status === 'pending') {
        setPendingCount((c) => Math.max(0, c - 1));
      }
    } catch (err) {
      setRequestsErr(err instanceof ApiError ? err.message : 'Failed to approve request.');
    } finally {
      setBusyId(null);
    }
  }

  async function handleDecline(req: MediaRequest) {
    setBusyId(req.id);
    setRequestsErr('');
    try {
      const updated = await api.adminDeclineRequest(req.id, declineNote.trim() || undefined);
      setRequests((prev) => prev.map((r) => (r.id === req.id ? updated : r)));
      if (req.status === 'pending') {
        setPendingCount((c) => Math.max(0, c - 1));
      }
      setDecliningId(null);
      setDeclineNote('');
    } catch (err) {
      setRequestsErr(err instanceof ApiError ? err.message : 'Failed to decline request.');
    } finally {
      setBusyId(null);
    }
  }

  function handleOpenLibraryItem(item: DiscoverItem) {
    if (item.media_type === 'tv' && item.library_id && item.library_series_title) {
      onSelectSeries(item.library_id, item.library_series_title);
    } else if (item.library_item_id) {
      onSelectItem(item.library_item_id);
    }
  }

  const tabs: { id: PageTab; label: string; badge?: number }[] = [
    { id: 'discover', label: 'Discover' },
    { id: 'mine', label: 'My Requests' },
    ...(isAdmin ? [{ id: 'all' as const, label: 'All Requests', badge: pendingCount > 0 ? pendingCount : undefined }] : []),
  ];

  function onTabKeyDown(e: KeyboardEvent<HTMLDivElement>) {
    const idx = tabs.findIndex((t) => t.id === activeTab);
    let next = -1;
    if (e.key === 'ArrowRight') next = (idx + 1) % tabs.length;
    else if (e.key === 'ArrowLeft') next = (idx - 1 + tabs.length) % tabs.length;
    else if (e.key === 'Home') next = 0;
    else if (e.key === 'End') next = tabs.length - 1;
    if (next < 0) return;
    e.preventDefault();
    setActiveTab(tabs[next].id);
    tabListRef.current?.querySelectorAll<HTMLButtonElement>('[role="tab"]')[next]?.focus();
  }

  const activeAmbientItem =
    activeTab === 'discover'
      ? (tintItem &&
          filteredDiscoverItems.some(
            (it) => it.tmdb_id === tintItem.tmdb_id && it.media_type === tintItem.media_type,
          )
          ? tintItem
          : filteredDiscoverItems[0]) ?? null
      : null;
  const ambientSrc =
    activeTab === 'discover' ? activeAmbientItem?.poster_url || activeAmbientItem?.backdrop_url : undefined;
  const overWash = activeTab === 'discover' && Boolean(ambientSrc);
  const pillClass = overWash ? BAR_PILL : CANVAS_PILL;
  const switchClass = overWash ? 'lune-glass' : 'bg-tone/[0.07] border border-tone/[0.08]';
  const sortInfo = SORTS.find((s) => s.value === sort) ?? SORTS[0];
  const showMixedTypes = discoverTab === 'trending' || Boolean(debouncedQuery);

  // Active sheet filters surfaced as removable chips at the front of the quick-filter row.
  const activeSheetChips: { key: string; label: string; clear: () => void }[] = [];
  if (availability === 'available') {
    activeSheetChips.push({ key: 'avail', label: 'In Library', clear: () => setAvailability('all') });
  }
  if (!debouncedQuery) {
    if (dateFilterLabel) {
      activeSheetChips.push({
        key: 'date',
        label: dateFilterLabel,
        clear: () => {
          setYear(0);
          setDateFrom('');
          setDateTo('');
        },
      });
    }
    if (minRating > 0) {
      const scoreLabel = ratingOptions.find((o) => Number(o.value) === minRating)?.label ?? `${minRating}+`;
      activeSheetChips.push({ key: 'rating', label: scoreLabel, clear: () => setMinRating(0) });
    }
    if (language && discoverTab !== 'anime') {
      const langLabel = LANGUAGE_OPTIONS.find((l) => l.code === language)?.label ?? language;
      activeSheetChips.push({ key: 'lang', label: langLabel, clear: () => setLanguage('') });
    }
  }

  const datePresets = useMemo(() => {
    const now = new Date();
    const yNow = now.getFullYear();
    const todayISO = now.toISOString().slice(0, 10);
    const d90 = new Date(now.getTime() - 90 * 86400_000).toISOString().slice(0, 10);
    return [
      { label: 'Last 90d', from: d90, to: todayISO },
      { label: `${yNow}`, from: `${yNow}-01-01`, to: `${yNow}-12-31` },
      { label: '2020s', from: '2020-01-01', to: '2029-12-31' },
      { label: '2010s', from: '2010-01-01', to: '2019-12-31' },
    ];
  }, []);

  return (
    <div className="relative space-y-5 sm:space-y-7">
      {overWash && <Ambient src={ambientSrc} />}

      <header className="relative flex flex-wrap items-end justify-between gap-x-6 gap-y-3 sm:gap-y-4">
        <div className="min-w-0">
          <h1 className="text-[34px] sm:text-[44px] font-bold tracking-[-0.04em] leading-none text-ink">
            Requests
          </h1>
          <p className="mt-1.5 sm:mt-2 text-sm sm:text-[15px] text-ink-secondary">
            Discover titles to add to this server and track their status.
          </p>
        </div>

        <div
          ref={tabListRef}
          role="tablist"
          aria-label="Requests sections"
          onKeyDown={onTabKeyDown}
          className={`${switchClass} inline-flex items-center gap-0.5 p-1 rounded-full max-w-full overflow-x-auto no-scrollbar`}
        >
          {tabs.map((t) => {
            const selected = activeTab === t.id;
            return (
              <button
                key={t.id}
                id={`${tabBaseId}-tab-${t.id}`}
                type="button"
                role="tab"
                aria-selected={selected}
                aria-controls={`${tabBaseId}-panel`}
                tabIndex={selected ? 0 : -1}
                onClick={() => setActiveTab(t.id)}
                className={`inline-flex items-center gap-1.5 h-8 px-4 rounded-full text-sm whitespace-nowrap shrink-0 transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink/50 ${
                  selected ? 'bg-ink text-canvas font-semibold' : 'text-ink-secondary font-medium hover:text-ink'
                }`}
              >
                {t.label}
                {t.badge !== undefined && (
                  <span
                    className={`min-w-5 h-5 px-1.5 -mr-1 rounded-full text-[11px] font-bold tabular-nums grid place-items-center ${
                      selected ? 'bg-canvas/20 text-canvas' : 'bg-warning text-[#0c0d12]'
                    }`}
                  >
                    {t.badge}
                  </span>
                )}
              </button>
            );
          })}
        </div>
      </header>

      <div
        id={`${tabBaseId}-panel`}
        role="tabpanel"
        aria-labelledby={`${tabBaseId}-tab-${activeTab}`}
        tabIndex={0}
        className="relative focus-visible:outline-none"
      >
        {/* Discover Tab */}
        {activeTab === 'discover' && (
          <div className="space-y-4 sm:space-y-6">
            {/* Search, Category switch, Sort and Filters */}
            <div className="relative z-20 flex flex-wrap items-center justify-between gap-2.5 sm:gap-3">
              <div className="flex flex-wrap items-center gap-2 sm:gap-2.5 w-full xl:w-auto xl:flex-1 min-w-0">
                <div className="relative w-full sm:w-72 md:w-80">
                  <Search
                    className="w-4 h-4 text-ink-secondary pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2"
                    aria-hidden="true"
                  />
                  <input
                    type="search"
                    value={searchInput}
                    onChange={(e) => setSearchInput(e.target.value)}
                    placeholder="Search movies, TV, or anime…"
                    aria-label="Search titles to request"
                    className="w-full h-10 rounded-full bg-tone/[0.07] border border-tone/[0.12] focus:border-tone/40 pl-10 pr-4 text-base sm:text-sm text-ink placeholder:text-ink-secondary focus:outline-none focus-visible:ring-2 focus-visible:ring-ink/50 transition-colors"
                  />
                </div>

                <div
                  role="group"
                  aria-label="Discover category"
                  className={`${switchClass} inline-flex items-center gap-0.5 p-1 rounded-full max-w-full overflow-x-auto no-scrollbar`}
                >
                  {DISCOVER_CATEGORIES.map((cat) => {
                    const isSelected = !debouncedQuery && discoverTab === cat.id;
                    return (
                      <button
                        key={cat.id}
                        type="button"
                        aria-pressed={isSelected}
                        onClick={() => handleSelectDiscoverTab(cat.id)}
                        className={`h-8 px-3.5 rounded-full text-sm whitespace-nowrap shrink-0 transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink/50 ${
                          isSelected
                            ? 'bg-tone/[0.16] text-ink font-semibold'
                            : 'text-ink-secondary font-medium hover:text-ink'
                        }`}
                      >
                        {cat.label}
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="flex items-center gap-2">
                {!debouncedQuery && (
                  <DetailMenu
                    open={sortOpen}
                    onOpenChange={setSortOpen}
                    align="end"
                    trigger={
                      <>
                        <ArrowUpDown className="w-4 h-4" aria-hidden="true" />
                        <span>
                          <span className="sr-only">Sort: </span>
                          {sortInfo.short}
                        </span>
                        <ChevronDown className="w-4 h-4 -mr-1 text-ink-secondary" aria-hidden="true" />
                      </>
                    }
                    triggerClassName={`${pillClass} ${sortOpen ? 'bg-tone/12' : ''}`}
                  >
                    <MenuGroup label="Sort by">
                      {SORTS.map((s) => (
                        <MenuItem
                          key={s.value}
                          icon={null}
                          trailing={sort === s.value ? <Check className="w-4 h-4 text-ink" /> : undefined}
                          onSelect={() => {
                            handleSortChange(s.value);
                            setSortOpen(false);
                          }}
                        >
                          {s.label}
                        </MenuItem>
                      ))}
                    </MenuGroup>
                    <MenuGroup label="Show as">
                      <MenuItem
                        icon={<LayoutGrid />}
                        trailing={viewMode === 'poster' ? <Check className="w-4 h-4 text-ink" /> : undefined}
                        onSelect={() => {
                          handleSetViewMode('poster');
                          setSortOpen(false);
                        }}
                      >
                        Posters
                      </MenuItem>
                      <MenuItem
                        icon={<List />}
                        trailing={viewMode === 'list' ? <Check className="w-4 h-4 text-ink" /> : undefined}
                        onSelect={() => {
                          handleSetViewMode('list');
                          setSortOpen(false);
                        }}
                      >
                        List
                      </MenuItem>
                    </MenuGroup>
                  </DetailMenu>
                )}

                <DetailMenu
                  open={filtersOpen}
                  onOpenChange={setFiltersOpen}
                  popup="dialog"
                  label="Discover filters"
                  align="end"
                  panelClassName="sm:w-[360px]"
                  trigger={
                    <>
                      <SlidersHorizontal className="w-4 h-4" aria-hidden="true" />
                      Filters
                      {sheetFilterCount > 0 && (
                        <span className="min-w-5 h-5 px-1.5 -mr-1 rounded-full bg-ink text-canvas text-[11px] font-bold tabular-nums grid place-items-center">
                          {sheetFilterCount}
                        </span>
                      )}
                    </>
                  }
                  triggerClassName={`${pillClass} ${filtersOpen ? 'bg-tone/12' : ''}`}
                >
                  <div className="p-2.5 flex flex-col gap-4">
                    <FilterGroup label="Availability">
                      {([
                        ['all', 'All'],
                        ['requestable', 'Not in Library'],
                        ['available', 'In Library'],
                      ] as const).map(([v, label]) => (
                        <button
                          key={v}
                          type="button"
                          aria-pressed={availability === v}
                          onClick={() => setAvailability(v)}
                          className={smallChip(availability === v)}
                        >
                          {label}
                        </button>
                      ))}
                    </FilterGroup>

                    {!debouncedQuery && (
                      <>
                        <FilterGroup label="Score">
                          {ratingOptions.map((o) => {
                            const val = Number(o.value);
                            const on = minRating === val;
                            return (
                              <button
                                key={o.value}
                                type="button"
                                aria-pressed={on}
                                onClick={() => handleMinRatingChange(on ? 0 : val)}
                                className={smallChip(on)}
                              >
                                {o.label}
                              </button>
                            );
                          })}
                        </FilterGroup>

                        <FilterGroup label="Release">
                          {datePresets.map((p) => {
                            const on = dateFrom === p.from && dateTo === p.to;
                            return (
                              <button
                                key={p.label}
                                type="button"
                                aria-pressed={on}
                                onClick={() =>
                                  on
                                    ? handleDateRangeChange('', '')
                                    : handleDateRangeChange(p.from, p.to)
                                }
                                className={smallChip(on)}
                              >
                                {p.label}
                              </button>
                            );
                          })}
                          <div className="w-full pt-1.5 space-y-2">
                            <div className="grid grid-cols-2 gap-2">
                              <label className="block min-w-0">
                                <span className="block text-xs text-ink-secondary mb-1">From</span>
                                <input
                                  type="date"
                                  aria-label="Release date from"
                                  value={dateFrom}
                                  max={dateTo || undefined}
                                  onChange={(e) => handleDateRangeChange(e.target.value, dateTo)}
                                  className="date-field w-full rounded-[10px] bg-tone/[0.06] border border-tone/[0.12] px-2.5 py-1.5 text-base sm:text-xs tabular-nums text-ink focus:outline-none focus-visible:ring-2 focus-visible:ring-ink/50 focus:border-tone/40"
                                />
                              </label>
                              <label className="block min-w-0">
                                <span className="block text-xs text-ink-secondary mb-1">To</span>
                                <input
                                  type="date"
                                  aria-label="Release date to"
                                  value={dateTo}
                                  min={dateFrom || undefined}
                                  onChange={(e) => handleDateRangeChange(dateFrom, e.target.value)}
                                  className="date-field w-full rounded-[10px] bg-tone/[0.06] border border-tone/[0.12] px-2.5 py-1.5 text-base sm:text-xs tabular-nums text-ink focus:outline-none focus-visible:ring-2 focus-visible:ring-ink/50 focus:border-tone/40"
                                />
                              </label>
                            </div>
                            <label className="block">
                              <span className="block text-xs text-ink-secondary mb-1">Or single year</span>
                              <select
                                aria-label="Filter by year"
                                value={year > 0 ? String(year) : ''}
                                onChange={(e) => handleYearChange(e.target.value ? Number(e.target.value) : 0)}
                                className="w-full h-9 rounded-[10px] bg-tone/[0.06] border border-tone/[0.12] px-2.5 text-base sm:text-xs tabular-nums text-ink focus:outline-none focus-visible:ring-2 focus-visible:ring-ink/50 focus:border-tone/40 cursor-pointer"
                              >
                                <option value="">Any year</option>
                                {DISCOVER_YEARS.map((y) => (
                                  <option key={y} value={y}>
                                    {y}
                                  </option>
                                ))}
                              </select>
                            </label>
                          </div>
                        </FilterGroup>

                        {discoverTab !== 'anime' && (
                          <FilterGroup label="Language">
                            {LANGUAGE_OPTIONS.map((lang) => (
                              <button
                                key={lang.code}
                                type="button"
                                aria-pressed={language === lang.code}
                                onClick={() =>
                                  handleLanguageChange(language === lang.code ? '' : lang.code)
                                }
                                className={smallChip(language === lang.code)}
                              >
                                {lang.label}
                              </button>
                            ))}
                          </FilterGroup>
                        )}
                      </>
                    )}

                    {activeFilterCount > 0 && (
                      <button
                        type="button"
                        onClick={handleResetFilters}
                        className="self-start inline-flex items-center gap-1.5 h-8 px-3 -ml-1 rounded-full text-sm font-medium text-ink-secondary hover:text-ink hover:bg-tone/10 transition-colors cursor-pointer"
                      >
                        <X className="w-4 h-4" aria-hidden="true" />
                        Clear all filters
                      </button>
                    )}
                  </div>
                </DetailMenu>
              </div>
            </div>

            {/* Quick-filter chip row: Not in Library, active sheet filters, then one-tap genres */}
            <div className="relative z-10 -mx-4 sm:-mx-6 lg:mx-0">
              <div
                role="toolbar"
                aria-label="Quick filters"
                className="lune-chip-row no-scrollbar flex items-center gap-2 overflow-x-auto px-4 sm:px-6 lg:px-0 py-1"
              >
                <button
                  type="button"
                  aria-pressed={availability === 'requestable'}
                  onClick={() =>
                    setAvailability((prev) => (prev === 'requestable' ? 'all' : 'requestable'))
                  }
                  className={chip(availability === 'requestable')}
                >
                  Not in Library
                </button>
                {activeSheetChips.map((a) => (
                  <button
                    key={a.key}
                    type="button"
                    onClick={a.clear}
                    aria-label={`Remove filter: ${a.label}`}
                    className={`${chip(true)} pr-3`}
                  >
                    {a.label}
                    <X className="w-3.5 h-3.5" aria-hidden="true" />
                  </button>
                ))}
                {!debouncedQuery && availableGenres.length > 0 && (
                  <>
                    <span aria-hidden="true" className="w-px h-5 mx-1 shrink-0 bg-tone/15" />
                    <button
                      type="button"
                      aria-pressed={genre === 0}
                      onClick={() => handleGenreChange(0)}
                      className={chip(genre === 0)}
                    >
                      All
                    </button>
                    {availableGenres.map((g) => (
                      <button
                        key={g.id}
                        type="button"
                        aria-pressed={genre === g.id}
                        onClick={() => handleGenreChange(genre === g.id ? 0 : g.id)}
                        className={chip(genre === g.id)}
                      >
                        {g.name}
                      </button>
                    ))}
                  </>
                )}
              </div>
            </div>

            {discoverErr && (
              <div role="alert" className="rounded-2xl bg-danger/10 border border-danger/25 px-4 py-3 text-sm text-danger">
                {discoverErr}
              </div>
            )}

            {(discoverLoading || (loadingMore && filteredDiscoverItems.length === 0)) &&
            filteredDiscoverItems.length === 0 ? (
              <div className="lune-poster-grid">
                {Array.from({ length: 10 }).map((_, i) => (
                  <div key={i} className="motion-safe:animate-pulse">
                    <div className="aspect-[2/3] w-full rounded-2xl bg-tone/[0.07]" />
                    <div className="pt-2.5 space-y-1.5">
                      <div className="h-4 w-3/4 rounded-full bg-tone/[0.07]" />
                      <div className="h-3 w-1/3 rounded-full bg-tone/[0.06]" />
                    </div>
                  </div>
                ))}
              </div>
            ) : filteredDiscoverItems.length === 0 ? (
              <div className="py-16 flex flex-col items-center text-center">
                <div className="w-12 h-12 rounded-full bg-tone/[0.07] border border-tone/[0.08] grid place-items-center text-ink-secondary mb-4">
                  <Inbox className="w-5 h-5" aria-hidden="true" />
                </div>
                <h2 className="text-lg font-semibold tracking-[-0.02em] text-ink">No titles found</h2>
                <p className="mt-1.5 text-[15px] text-ink-secondary max-w-md leading-relaxed">
                  {discoverItems.length > 0 && availability === 'requestable'
                    ? 'Every title loaded so far is already in your library.'
                    : debouncedQuery
                      ? `No results matched “${debouncedQuery}”. Try another title or spelling.`
                      : activeFilterCount > 0
                        ? 'No titles match the current filters.'
                        : 'No titles are available in this category right now.'}
                </p>
                {activeFilterCount > 0 && (
                  <button type="button" onClick={handleResetFilters} className={`${CANVAS_PILL} mt-6`}>
                    Clear filters
                  </button>
                )}
                {discoverItems.length > 0 && discoverHasMore && (
                  <div
                    ref={loadMoreSentinelRef}
                    className="flex justify-center pt-4 text-xs text-ink-secondary"
                  >
                    {loadMoreFailed ? (
                      <button type="button" onClick={() => loadMoreDiscover()} className={CANVAS_PILL}>
                        Couldn’t load more titles — Retry
                      </button>
                    ) : (
                      <span
                        aria-live="polite"
                        className={`inline-flex items-center gap-2 transition-opacity ${
                          loadingMore ? 'opacity-100' : 'opacity-0'
                        }`}
                      >
                        <Loader2 className="w-3.5 h-3.5 motion-safe:animate-spin" aria-hidden="true" />
                        Loading more…
                      </span>
                    )}
                  </div>
                )}
              </div>
            ) : (
              <div
                aria-busy={discoverLoading}
                className={`space-y-6 transition-opacity duration-150 ${
                  discoverLoading ? 'opacity-50 pointer-events-none' : ''
                }`}
              >
                {viewMode === 'list' ? (
                  <div className="flex flex-col">
                    {filteredDiscoverItems.map((item) => {
                      const key = `${item.media_type}:${item.tmdb_id}`;
                      const typeLabel = mediaTypeLabel(item.media_type, item.is_anime);
                      const libKind = mediaLibKind(item.media_type, item.is_anime);
                      const canNavigate =
                        item.in_library &&
                        Boolean(
                          (item.media_type === 'tv' &&
                            item.library_id &&
                            item.library_series_title) ||
                            item.library_item_id,
                        );
                      const openAction = () => {
                        if (canNavigate) {
                          handleOpenLibraryItem(item);
                        } else if (!item.in_library && !item.request_status) {
                          setSubmitErr('');
                          setConfirmItem(item);
                        }
                      };

                      const listClickable = canNavigate || (!item.in_library && !item.request_status);
                      const thumbInner = item.poster_url ? (
                        <img
                          src={item.poster_url}
                          alt={listClickable ? item.title : ''}
                          loading="lazy"
                          decoding="async"
                          className="w-full h-full object-cover"
                        />
                      ) : (
                        <LuneMark alt="" className="w-5 h-5 opacity-30" />
                      );

                      return (
                        <div
                          key={key}
                          onPointerEnter={(e) => e.pointerType === 'mouse' && setTintItem(item)}
                          className="flex flex-wrap sm:flex-nowrap items-center gap-4 border-t border-tone/[0.06] first:border-t-0 hover:bg-tone/[0.04] rounded-2xl px-3 py-3 transition-colors"
                        >
                          {listClickable ? (
                            <button
                              type="button"
                              onClick={openAction}
                              className="w-12 h-[72px] rounded-xl overflow-hidden bg-tone/[0.07] shrink-0 flex items-center justify-center shadow-sm cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink/50"
                            >
                              {thumbInner}
                            </button>
                          ) : (
                            <div className="w-12 h-[72px] rounded-xl overflow-hidden bg-tone/[0.07] shrink-0 flex items-center justify-center shadow-sm">
                              {thumbInner}
                            </div>
                          )}

                          <div className="min-w-0 flex-1 space-y-1">
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="text-[15px] font-semibold tracking-[-0.01em] text-ink truncate">
                                {item.title}
                              </span>
                              <span className="text-xs text-ink-secondary tabular-nums">
                                {item.year ?? 'TBA'}
                              </span>
                              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-tone/[0.07] text-[11px] font-medium text-ink-secondary">
                                <LibraryIcon kind={libKind} className="w-3 h-3" />
                                {typeLabel}
                              </span>
                              <RatingBadges
                                rating={item.rating}
                                externalRatings={item.external_ratings}
                                ratingVotes={item.rating_votes}
                              />
                            </div>
                            {item.overview && (
                              <p className="text-sm text-ink-secondary line-clamp-2 leading-relaxed">
                                {item.overview}
                              </p>
                            )}
                          </div>

                          <div className="shrink-0">
                            {item.in_library ? (
                              <button
                                type="button"
                                disabled={!canNavigate}
                                onClick={() => handleOpenLibraryItem(item)}
                                className="inline-flex items-center gap-1.5 h-9 rounded-full bg-healthy/15 hover:bg-healthy/25 text-healthy text-xs font-semibold px-3.5 transition-colors cursor-pointer disabled:cursor-default"
                              >
                                <CheckCircle2 className="w-3.5 h-3.5" aria-hidden="true" />
                                Available
                              </button>
                            ) : item.request_status ? (
                              <StatusBadge status={item.request_status} />
                            ) : (
                              <button
                                type="button"
                                onClick={() => {
                                  setSubmitErr('');
                                  setConfirmItem(item);
                                }}
                                className="inline-flex items-center gap-1.5 h-9 rounded-full bg-ink hover:opacity-90 text-canvas text-xs font-semibold px-4 transition-opacity cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink/50"
                              >
                                <Plus className="w-3.5 h-3.5" aria-hidden="true" />
                                Request
                              </button>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                ) : (
                  <div className="lune-poster-grid">
                    {filteredDiscoverItems.map((item) => {
                      const key = `${item.media_type}:${item.tmdb_id}`;
                      const typeLabel = mediaTypeLabel(item.media_type, item.is_anime);
                      const libKind = mediaLibKind(item.media_type, item.is_anime);
                      const canNavigate =
                        item.in_library &&
                        Boolean(
                          (item.media_type === 'tv' &&
                            item.library_id &&
                            item.library_series_title) ||
                            item.library_item_id,
                        );
                      const clickable = canNavigate || (!item.in_library && !item.request_status);

                      return (
                        <div
                          key={key}
                          onPointerEnter={(e) => e.pointerType === 'mouse' && setTintItem(item)}
                          onFocus={() => setTintItem(item)}
                          className="min-w-0"
                        >
                          <button
                            type="button"
                            disabled={!clickable}
                            onClick={() => {
                              if (canNavigate) {
                                handleOpenLibraryItem(item);
                              } else if (!item.in_library && !item.request_status) {
                                setSubmitErr('');
                                setConfirmItem(item);
                              }
                            }}
                            className={`${clickable ? 'group cursor-pointer' : 'cursor-default'} block w-full text-left rounded-2xl focus-visible:outline-none`}
                          >
                            <div className="lune-poster">
                              {item.poster_url ? (
                                <FadeInImg
                                  src={item.poster_url}
                                  alt=""
                                  loading="lazy"
                                  decoding="async"
                                  className="w-full h-full object-cover"
                                />
                              ) : (
                                <div className="w-full h-full flex flex-col items-center justify-center p-5 text-center">
                                  <LuneMark alt="" className="w-10 h-10 opacity-30 mb-3" />
                                  <span className="text-xs font-medium text-ink-secondary line-clamp-3">
                                    {item.title}
                                  </span>
                                </div>
                              )}

                              <div className="absolute top-2.5 inset-x-2.5 flex items-center justify-between gap-1">
                                {showMixedTypes ? (
                                  <span className={`${POSTER_PILL} inline-flex items-center gap-1`}>
                                    <LibraryIcon kind={libKind} className="w-2.5 h-2.5" />
                                    {typeLabel}
                                  </span>
                                ) : (
                                  <span />
                                )}
                                <PosterRatingBadge
                                  rating={item.rating}
                                  externalRatings={item.external_ratings}
                                  ratingVotes={item.rating_votes}
                                />
                              </div>

                              {(item.in_library || item.request_status) && (
                                <div className="absolute bottom-2.5 left-2.5">
                                  {item.in_library ? (
                                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-black/70 backdrop-blur-md border border-white/15 text-[11px] font-semibold text-[#30D158]">
                                      <CheckCircle2 className="w-3 h-3" aria-hidden="true" />
                                      In Library
                                    </span>
                                  ) : item.request_status ? (
                                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-black/70 backdrop-blur-md border border-white/15 text-[11px] font-semibold text-white">
                                      {item.request_status === 'processing' && (
                                        <Loader2 className="w-3 h-3 motion-safe:animate-spin text-[#64D2FF]" aria-hidden="true" />
                                      )}
                                      {item.request_status === 'pending' && (
                                        <Clock className="w-3 h-3 text-[#F5C451]" aria-hidden="true" />
                                      )}
                                      {item.request_status === 'approved' && (
                                        <Check className="w-3 h-3 text-white" aria-hidden="true" />
                                      )}
                                      {(item.request_status === 'declined' || item.request_status === 'failed') && (
                                        <XCircle className="w-3 h-3 text-[#FF6961]" aria-hidden="true" />
                                      )}
                                      {item.request_status.charAt(0).toUpperCase() + item.request_status.slice(1)}
                                    </span>
                                  ) : null}
                                </div>
                              )}
                            </div>

                            <div className="pt-2.5 px-0.5 min-w-0">
                              <div className="text-[13.5px] font-semibold tracking-[-0.01em] text-ink truncate">
                                {item.title}
                              </div>
                              <div className="mt-0.5 flex items-center justify-between gap-2 text-xs text-ink-secondary tabular-nums">
                                <span>{item.year ?? 'TBA'}</span>
                                {!item.in_library && !item.request_status && (
                                  <span className="inline-flex items-center gap-0.5 font-medium text-ink-secondary group-hover:text-ink transition-colors">
                                    <Plus className="w-3 h-3" aria-hidden="true" />
                                    Request
                                  </span>
                                )}
                              </div>
                            </div>
                          </button>
                        </div>
                      );
                    })}
                  </div>
                )}

                {discoverHasMore && (
                  <div
                    ref={loadMoreSentinelRef}
                    className="flex justify-center py-8 text-xs text-ink-secondary"
                  >
                    {loadMoreFailed ? (
                      <button type="button" onClick={() => loadMoreDiscover()} className={CANVAS_PILL}>
                        Couldn’t load more titles — Retry
                      </button>
                    ) : (
                      <span
                        aria-live="polite"
                        className={`inline-flex items-center gap-2 transition-opacity ${
                          loadingMore ? 'opacity-100' : 'opacity-0'
                        }`}
                      >
                        <Loader2 className="w-3.5 h-3.5 motion-safe:animate-spin" aria-hidden="true" />
                        Loading more…
                      </span>
                    )}
                  </div>
                )}
              </div>
            )}
          </div>
        )}

        {/* My Requests / All Requests Tab */}
        {(activeTab === 'mine' || activeTab === 'all') && (
          <div className="space-y-4">
            {requestsErr && (
              <div role="alert" className="rounded-2xl bg-danger/10 border border-danger/25 px-4 py-3 text-sm text-danger">
                {requestsErr}
              </div>
            )}

            {requestsLoading ? (
              <div className="py-16 flex items-center justify-center gap-2 text-sm text-ink-secondary">
                <Loader2 className="w-4 h-4 motion-safe:animate-spin" aria-hidden="true" />
                Loading requests…
              </div>
            ) : requests.length === 0 ? (
              <div className="py-20 flex flex-col items-center text-center">
                <div className="w-12 h-12 rounded-full bg-tone/[0.07] border border-tone/[0.08] grid place-items-center text-ink-secondary mb-4">
                  <Inbox className="w-5 h-5" aria-hidden="true" />
                </div>
                <h2 className="text-lg font-semibold tracking-[-0.02em] text-ink">
                  {activeTab === 'all' ? 'No requests yet' : 'You haven’t requested any titles yet'}
                </h2>
                <p className="mt-1.5 text-[15px] text-ink-secondary max-w-md leading-relaxed">
                  Browse trending titles or search for a movie, show, or anime to request it for this server.
                </p>
                <button
                  type="button"
                  onClick={() => setActiveTab('discover')}
                  className="mt-6 inline-flex items-center justify-center h-11 px-6 rounded-full bg-ink hover:opacity-90 text-canvas font-semibold text-[15px] transition-opacity cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink/50"
                >
                  Explore Discover
                </button>
              </div>
            ) : (
              <div className="rounded-[24px] bg-surface border border-tone/[0.08] divide-y divide-tone/[0.06] overflow-hidden">
                {requests.map((req) => {
                  const isOwnPending = req.user_id === currentUserId && req.status === 'pending';
                  const isBusy = busyId === req.id;
                  const isDeclining = decliningId === req.id;

                  return (
                    <div key={req.id} className="p-4 sm:p-5 flex flex-col gap-3">
                      <div className="flex flex-wrap items-center justify-between gap-4">
                        <div className="flex items-center gap-3.5 min-w-0 flex-1">
                          <div className="w-11 shrink-0 aspect-[2/3] rounded-lg overflow-hidden bg-elevated flex items-center justify-center">
                            {req.poster_url ? (
                              <img
                                src={req.poster_url}
                                alt=""
                                loading="lazy"
                                className="w-full h-full object-cover"
                              />
                            ) : (
                              <LuneMark alt="" className="w-5 h-5 opacity-30" />
                            )}
                          </div>

                          <div className="min-w-0 flex-1">
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="text-[15px] font-semibold text-ink truncate">
                                {req.title}
                              </span>
                              {req.year && (
                                <span className="text-xs tabular-nums text-ink-secondary">{req.year}</span>
                              )}
                              <span className="px-2 py-0.5 rounded-full bg-tone/[0.07] text-xs font-medium text-ink-secondary">
                                {mediaTypeLabel(req.media_type, req.is_anime)}
                              </span>
                              <StatusBadge status={req.status} />
                            </div>

                            <div className="text-xs text-ink-secondary mt-1 flex flex-wrap items-center gap-x-3 gap-y-0.5 tabular-nums">
                              {activeTab === 'all' && (
                                <span>
                                  Requested by <span className="text-ink font-medium">{req.display_name || req.username}</span>
                                </span>
                              )}
                              <span>{formatRelativeDate(req.created_at)}</span>
                            </div>

                            {req.status_note && (
                              <p className="text-xs text-ink-secondary mt-2 bg-tone/[0.05] border border-tone/[0.08] rounded-xl px-3 py-2">
                                {req.status_note}
                              </p>
                            )}
                          </div>
                        </div>

                        <div className="flex items-center gap-2 shrink-0">
                          {isAdmin && req.status === 'pending' && (
                            <>
                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={() => handleApprove(req)}
                                className="inline-flex items-center gap-1.5 h-9 rounded-full bg-ink hover:opacity-90 disabled:opacity-50 text-canvas font-semibold text-xs px-4 transition-opacity cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink/50"
                              >
                                {isBusy ? (
                                  <Loader2 className="w-3.5 h-3.5 motion-safe:animate-spin" aria-hidden="true" />
                                ) : (
                                  <Check className="w-3.5 h-3.5" aria-hidden="true" />
                                )}
                                Approve
                              </button>
                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={() => {
                                  setDecliningId(isDeclining ? null : req.id);
                                  setDeclineNote('');
                                }}
                                className="inline-flex items-center gap-1.5 h-9 rounded-full bg-tone/[0.07] hover:bg-danger/12 border border-tone/[0.1] hover:border-danger/35 text-xs font-medium text-ink-secondary hover:text-danger px-4 transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink/50"
                              >
                                <X className="w-3.5 h-3.5" aria-hidden="true" />
                                Decline
                              </button>
                            </>
                          )}

                          {isOwnPending && !isAdmin && (
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => handleCancelRequest(req)}
                              className="inline-flex items-center gap-1.5 h-9 rounded-full bg-tone/[0.07] hover:bg-danger/12 border border-tone/[0.1] hover:border-danger/35 text-xs font-medium text-ink-secondary hover:text-danger px-4 transition-colors cursor-pointer disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink/50"
                            >
                              {isBusy ? (
                                <Loader2 className="w-3.5 h-3.5 motion-safe:animate-spin" aria-hidden="true" />
                              ) : (
                                <X className="w-3.5 h-3.5" aria-hidden="true" />
                              )}
                              Cancel
                            </button>
                          )}
                        </div>
                      </div>

                      {isAdmin && isDeclining && (
                        <div className="flex flex-wrap items-center gap-2 pt-3 border-t border-tone/[0.06]">
                          <input
                            type="text"
                            value={declineNote}
                            onChange={(e) => setDeclineNote(e.target.value)}
                            placeholder="Optional reason for declining…"
                            aria-label="Reason for declining"
                            className="flex-1 min-w-[200px] h-9 rounded-full bg-tone/[0.06] border border-tone/[0.12] px-4 text-base sm:text-sm text-ink placeholder:text-ink-secondary focus:outline-none focus-visible:ring-2 focus-visible:ring-ink/50 focus:border-tone/40"
                          />
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => handleDecline(req)}
                            className="h-9 rounded-full bg-danger hover:bg-danger/90 text-white font-semibold text-xs px-4 transition-colors cursor-pointer disabled:opacity-50"
                          >
                            Confirm decline
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setDecliningId(null);
                              setDeclineNote('');
                            }}
                            className="h-9 rounded-full px-3.5 text-xs font-medium text-ink-secondary hover:text-ink hover:bg-tone/10 transition-colors cursor-pointer"
                          >
                            Cancel
                          </button>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}
      </div>

      {confirmItem && (
        <RequestConfirmDialog
          item={confirmItem}
          typeLabel={mediaTypeLabel(confirmItem.media_type, confirmItem.is_anime)}
          submitting={submitting}
          error={submitErr}
          onClose={() => {
            if (submitting) return;
            setConfirmItem(null);
            setSubmitErr('');
          }}
          onSubmit={handleSubmitRequest}
        />
      )}
    </div>
  );
}
