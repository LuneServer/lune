import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import {
  ArrowLeft,
  Play,
  Check,
  CheckCheck,
  Info,
  Sparkles,
  Languages,
  ExternalLink,
  Bookmark,
  BookmarkCheck,
  Heart,
  Settings,
  RefreshCw,
  Search,
  Pencil,
  ImageIcon,
  Loader2,
  Users,
  RotateCcw,
} from 'lucide-react';
import {
  api,
  type DiscoverFilter,
  type MediaItemSummary,
  type MetadataSearchResult,
  type PlaybackProgress,
  type PlaybackLaunchOptions,
  type ImageCandidate,
  type ImageLockField,
  type SeriesDetail,
  type SeriesEditableField,
  type SeriesImagesResult,
  type SeriesMetadataEdit,
  type SeriesTrackPreference,
  isImageLock,
  withCacheBust,
  type SeriesSummary,
  type SimilarMediaResponse,
} from '../lib/api';
import { viewCache } from '../lib/cache';
import { useActiveRatingSources } from '../lib/ratingSources';
import { RatingBadges, hasVisibleRating } from './RatingBadges';
import { CastShelf } from './CastShelf';
import { IdentifyModal } from './IdentifyModal';
import { LuneMark } from './LuneMark';
import { MediaCard } from './MediaCard';
import { MediaShelf, SHELF_CARD_CLASS } from './MediaShelf';
import { ImageEditorModal } from './ImageEditorModal';
import {
  MetadataEditorModal,
  castFieldValue,
  parseCastField,
  parseListField,
  type MetadataFieldDef,
} from './MetadataEditorModal';
import { SeriesCard } from './SeriesCard';
import { MetaLine } from './MetaLine';
import { ExternalLinkChip } from './ExternalLinkChip';

const SERIES_EDITOR_FIELDS: MetadataFieldDef<SeriesEditableField>[] = [
  {
    key: 'title',
    label: 'Series title',
    kind: 'text',
    unlockNote: 'Unlocking renames the series back to the title it had before. Releases spelled differently keep merging into it either way.',
  },
  { key: 'original_title', label: 'Original title', kind: 'text' },
  { key: 'year', label: 'Year', kind: 'year' },
  { key: 'content_rating', label: 'Content rating', kind: 'text', placeholder: 'e.g. TV-14' },
  { key: 'rating', label: 'Rating (0–10)', kind: 'rating' },
  { key: 'tagline', label: 'Tagline', kind: 'text' },
  { key: 'overview', label: 'Overview', kind: 'textarea' },
  { key: 'genres', label: 'Genres', kind: 'list' },
  { key: 'studios', label: 'Studios', kind: 'list' },
  { key: 'cast', label: 'Cast', kind: 'cast' },
];

function seriesEditorValues(d: SeriesDetail): Record<SeriesEditableField, string> {
  return {
    title: d.title ?? '',
    original_title: d.original_title ?? '',
    year: d.year ? String(d.year) : '',
    content_rating: d.content_rating ?? '',
    rating: d.rating ? String(d.rating) : '',
    tagline: d.tagline ?? '',
    overview: d.overview ?? '',
    genres: d.genres.join(', '),
    studios: d.studios.join(', '),
    cast: castFieldValue(d.cast),
  };
}

/** Turns the editor's changed text values into a series edit (empty numbers clear them). */
function seriesEditFromChanges(
  changed: Partial<Record<SeriesEditableField, string>>,
): Omit<SeriesMetadataEdit, 'library_id' | 'title'> {
  const edit: Omit<SeriesMetadataEdit, 'library_id' | 'title'> = {};
  for (const [key, raw] of Object.entries(changed) as [SeriesEditableField, string][]) {
    const v = raw.trim();
    switch (key) {
      case 'title':
        edit.new_title = v;
        break;
      case 'year':
        edit.year = v ? Number(v) : 0;
        break;
      case 'rating':
        edit.rating = v ? Number(v) : 0;
        break;
      case 'genres':
      case 'studios':
        edit[key] = parseListField(v);
        break;
      case 'cast':
        edit.cast = parseCastField(v);
        break;
      default:
        edit[key] = v;
    }
  }
  return edit;
}

interface Props {
  libraryId: string;
  title: string;
  initialSeries?: SeriesSummary;
  isAdmin?: boolean;
  backLabel: string;
  onBack: () => void;
  onSelectEpisode: (ep: MediaItemSummary) => void;
  onPlayEpisode: (ep: MediaItemSummary) => void;
  /** Opens a Watch Together room for the series' next-up episode (absent when off). */
  onWatchTogether?: (item: MediaItemSummary, opts: PlaybackLaunchOptions) => Promise<void>;
  onSelectSeries: (libraryId: string, title: string, initialSeries?: SeriesSummary) => void;
  onDiscover: (filter: DiscoverFilter) => void;
  onMetadataUpdated: () => void;
}

export function SeriesDetailPage({
  libraryId,
  title,
  initialSeries,
  isAdmin = false,
  backLabel,
  onBack,
  onSelectEpisode,
  onPlayEpisode,
  onWatchTogether,
  onSelectSeries,
  onDiscover,
  onMetadataUpdated,
}: Props) {
  const cachedSeries = viewCache.getSeriesDetail(libraryId, title) ?? null;
  const activeRatingSources = useActiveRatingSources();
  const [detail, setDetail] = useState<SeriesDetail | null>(cachedSeries);
  const [similar, setSimilar] = useState<SimilarMediaResponse | null>(() =>
    cachedSeries?.representative_item_id
      ? viewCache.getItemSimilar(cachedSeries.representative_item_id) ?? null
      : null,
  );
  const [selectedSeason, setSelectedSeason] = useState<number | null>(() => {
    if (!cachedSeries) return null;
    if (cachedSeries.next_up?.season_number != null) return cachedSeries.next_up.season_number;
    return cachedSeries.seasons.length > 0 ? cachedSeries.seasons[0].season_number : null;
  });
  const [loading, setLoading] = useState(!cachedSeries);
  const [togglingId, setTogglingId] = useState('');
  const [togglingMark, setTogglingMark] = useState<'watchlist' | 'favorite' | 'series-watched' | 'season-watched' | null>(null);
  const [togetherBusy, setTogetherBusy] = useState(false);
  const [togetherErr, setTogetherErr] = useState('');
  const [error, setError] = useState('');

  // Admin menu & re-match
  const [showAdminMenu, setShowAdminMenu] = useState(false);
  const [showRematch, setShowRematch] = useState(false);
  const [showEditor, setShowEditor] = useState(false);
  const [showImages, setShowImages] = useState(false);
  // The library's existing genres, offered while editing so admins reuse them.
  const [genreSuggestions, setGenreSuggestions] = useState<string[]>([]);
  const editorLibraryId = detail?.library_id;
  useEffect(() => {
    if (!showEditor || !editorLibraryId) return;
    const controller = new AbortController();
    api
      .getLibraryFacets(editorLibraryId, controller.signal)
      .then((f) => setGenreSuggestions(f.genres))
      .catch(() => {});
    return () => controller.abort();
  }, [showEditor, editorLibraryId]);
  const [refreshing, setRefreshing] = useState(false);
  const [artBust, setArtBust] = useState(0);
  const [trackPref, setTrackPref] = useState<SeriesTrackPreference | null>(null);
  const [clearingTrackPref, setClearingTrackPref] = useState(false);
  const adminMenuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const controller = new AbortController();
    api
      .getSeriesTrackPreference(libraryId, title, controller.signal)
      .then((pref) => setTrackPref(pref.has_override ? pref : null))
      .catch(() => {});
    return () => controller.abort();
  }, [libraryId, title]);

  async function handleResetTrackPref() {
    if (clearingTrackPref) return;
    setClearingTrackPref(true);
    try {
      await api.clearSeriesTrackPreference(libraryId, title);
      setTrackPref(null);
    } catch {
      // ignore
    } finally {
      setClearingTrackPref(false);
    }
  }

  const loadSeries = useCallback(
    async (signal?: AbortSignal) => {
      const d = await api.getSeriesDetail(libraryId, title, signal);
      viewCache.setSeriesDetail(libraryId, title, d);
      setDetail(d);
      setSelectedSeason((cur) => {
        if (cur !== null && d.seasons.some((s) => s.season_number === cur)) return cur;
        if (d.next_up?.season_number != null) return d.next_up.season_number;
        return d.seasons.length > 0 ? d.seasons[0].season_number : null;
      });
      return d;
    },
    [libraryId, title],
  );

  useEffect(() => {
    const cached = viewCache.getSeriesDetail(libraryId, title) ?? null;
    setDetail(cached);
    setSimilar(
      cached?.representative_item_id
        ? viewCache.getItemSimilar(cached.representative_item_id) ?? null
        : null,
    );
    if (cached) {
      setSelectedSeason((cur) => {
        if (cur !== null && cached.seasons.some((s) => s.season_number === cur)) return cur;
        if (cached.next_up?.season_number != null) return cached.next_up.season_number;
        return cached.seasons.length > 0 ? cached.seasons[0].season_number : null;
      });
    }
    setLoading(!cached);
    setError('');
    setShowAdminMenu(false);
    setShowRematch(false);
    setShowEditor(false);
    setShowImages(false);

    const controller = new AbortController();
    let active = true;

    const loadSimilar = (repId: string) => {
      if (viewCache.isItemSimilarFresh(repId)) return;
      api
        .getSimilarItems(repId, 12, controller.signal)
        .then((res) => {
          if (!active) return;
          viewCache.setItemSimilar(repId, res);
          setSimilar(res);
        })
        .catch(() => {});
    };

    if (cached && viewCache.isSeriesDetailFresh(libraryId, title)) {
      if (cached.representative_item_id) {
        loadSimilar(cached.representative_item_id);
      }
      return () => {
        active = false;
        controller.abort();
      };
    }

    loadSeries(controller.signal)
      .then((d) => {
        if (!active || !d?.representative_item_id) return;
        loadSimilar(d.representative_item_id);
      })
      .catch(() => {})
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
      controller.abort();
    };
  }, [libraryId, title, loadSeries]);

  useEffect(() => {
    if (!showAdminMenu) return;
    const onPointerDown = (e: MouseEvent) => {
      if (adminMenuRef.current && !adminMenuRef.current.contains(e.target as Node)) {
        setShowAdminMenu(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setShowAdminMenu(false);
    };
    window.addEventListener('mousedown', onPointerDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('mousedown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [showAdminMenu]);

  async function handleToggleWatched(ep: MediaItemSummary, progress?: PlaybackProgress) {
    setTogglingId(ep.id);
    try {
      const nextCompleted = !progress?.completed;
      await api.updateProgress(ep.id, nextCompleted ? ep.duration_ms || 1 : 0, nextCompleted);
      await loadSeries();
      onMetadataUpdated();
    } finally {
      setTogglingId('');
    }
  }

  async function handleToggleSeriesMark(kind: 'watchlist' | 'favorite') {
    if (!detail?.representative_item_id || togglingMark) return;
    setTogglingMark(kind);
    try {
      const id = detail.representative_item_id;
      let next: SeriesDetail;
      if (kind === 'watchlist') {
        if (detail.in_watchlist) {
          await api.removeFromWatchlist(id);
          next = { ...detail, in_watchlist: false };
        } else {
          await api.addToWatchlist(id);
          next = { ...detail, in_watchlist: true };
        }
      } else {
        if (detail.is_favorite) {
          await api.removeFromFavorites(id);
          next = { ...detail, is_favorite: false };
        } else {
          await api.addToFavorites(id);
          next = { ...detail, is_favorite: true };
        }
      }
      viewCache.setSeriesDetail(detail.library_id, detail.title, next);
      setDetail(next);
      onMetadataUpdated();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update list');
    } finally {
      setTogglingMark(null);
    }
  }

  async function handleBulkWatched(completed: boolean, seasonNumber?: number) {
    if (!detail || togglingMark) return;
    setTogglingMark(seasonNumber === undefined ? 'series-watched' : 'season-watched');
    setError('');
    try {
      await api.setSeriesWatched({
        library_id: detail.library_id,
        title: detail.title,
        ...(seasonNumber !== undefined ? { season_number: seasonNumber } : {}),
        completed,
      });
      await loadSeries();
      onMetadataUpdated();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update watched state');
    } finally {
      setTogglingMark(null);
    }
  }

  async function handleRefreshSeries(overrideTitle?: string, overrideYear?: number, tmdbID?: string) {
    if (!detail) return;
    setShowAdminMenu(false);
    setRefreshing(true);
    setError('');
    try {
      const res = await api.refreshSeries({
        library_id: detail.library_id,
        title: detail.title,
        ...(overrideTitle ? { override_title: overrideTitle } : {}),
        ...(overrideYear ? { override_year: overrideYear } : {}),
        ...(tmdbID ? { tmdb_id: tmdbID } : {}),
      });
      setArtBust(Date.now());
      onMetadataUpdated();
      const nextTitle = res.title || overrideTitle;
      if (nextTitle && nextTitle.toLowerCase() !== detail.title.toLowerCase()) {
        onSelectSeries(detail.library_id, nextTitle);
      } else {
        await loadSeries();
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to refresh series metadata');
      throw err;
    } finally {
      setRefreshing(false);
    }
  }

  async function afterSeriesImageChange(_res: SeriesImagesResult) {
    setArtBust(Date.now());
    onMetadataUpdated();
    await loadSeries();
  }

  const seriesImageHandlers = detail
    ? {
        loadOptions: () => api.listSeriesImages(detail.library_id, detail.title),
        onChoose: async (kind: ImageLockField, c: ImageCandidate) =>
          afterSeriesImageChange(await api.chooseSeriesImage(detail.library_id, detail.title, kind, c.file_path)),
        onUpload: async (kind: ImageLockField, file: File) =>
          afterSeriesImageChange(await api.uploadSeriesImage(detail.library_id, detail.title, kind, file)),
        onReset: async (kind: ImageLockField) =>
          afterSeriesImageChange(await api.resetSeriesImage(detail.library_id, detail.title, kind)),
      }
    : null;

  async function handleSaveSeriesMetadata(
    changed: Partial<Record<SeriesEditableField, string>>,
    locked: SeriesEditableField[],
  ) {
    if (!detail) return;
    const res = await api.updateSeriesMetadata({
      library_id: detail.library_id,
      title: detail.title,
      ...seriesEditFromChanges(changed),
      locked_fields: locked,
    });
    onMetadataUpdated();
    // A rename (or unlocking a renamed title) moves the series to a new title.
    if (res.title !== detail.title) {
      onSelectSeries(detail.library_id, res.title);
    } else {
      await loadSeries();
    }
  }

  async function handleSelectIdentifyCandidate(candidate: MetadataSearchResult) {
    await handleRefreshSeries(candidate.title, candidate.year, candidate.tmdb_id);
  }

  const activeSeason =
    detail?.seasons.find((s) => s.season_number === selectedSeason) ?? detail?.seasons[0];

  const nextUpLabel = detail?.next_up
    ? `S${String(detail.next_up.season_number ?? 0).padStart(2, '0')}E${String(detail.next_up.episode_number ?? 0).padStart(2, '0')} · ${detail.next_up.title}`
    : '';
  const nextUpCode = nextUpLabel.split(' · ')[0];
  // The server reports the episode part-way through as next_up when there is one.
  const nextUpProgress = detail?.next_up
    ? detail.seasons.flatMap((s) => s.episodes).find((ep) => ep.item.id === detail.next_up!.id)?.progress
    : undefined;
  const nextUpResuming = Boolean(nextUpProgress && nextUpProgress.position_ms > 0 && !nextUpProgress.completed);

  const backdropURL = withCacheBust(detail?.backdrop_url || initialSeries?.backdrop_url || '', artBust);
  const posterURL = withCacheBust(detail?.poster_url || initialSeries?.poster_url || '', artBust);
  const displayTitle = detail?.title || initialSeries?.title || title;
  const originalTitle = detail?.original_title || initialSeries?.original_title;
  const displayYear = detail?.year ?? initialSeries?.year;
  const seasonCount = detail?.season_count ?? initialSeries?.season_count ?? 0;
  const episodeCount = detail?.episode_count ?? initialSeries?.episode_count ?? 0;
  const watchedCount = detail?.watched_count ?? 0;
  const allWatched = episodeCount > 0 && watchedCount >= episodeCount;
  const activeSeasonAllWatched = Boolean(
    activeSeason &&
      activeSeason.episodes.length > 0 &&
      activeSeason.episodes.every((e) => Boolean(e.progress?.completed)),
  );
  const isAnime = (detail?.library_kind || initialSeries?.library_kind) === 'anime';
  const isDualAudio = Boolean(detail?.dual_audio ?? initialSeries?.dual_audio);

  const similarSeries = similar?.series ?? [];
  const similarItems = similar?.items ?? [];
  const hasSimilar = similarSeries.length > 0 || similarItems.length > 0;

  return (
    <div className="relative">
      {/* Hero band: backdrop, title, actions, progress. Cinema-dark in both themes (a light fade
          over dark artwork turns it a muddy grey); seasons and shelves below follow the theme. */}
      <div data-theme="dark" className="bg-canvas text-ink">
      {/* Full-bleed Atmospheric Series Backdrop */}
      <div className="relative h-[42vh] min-h-[280px] sm:h-[64vh] sm:min-h-[440px] sm:max-h-[660px] w-full overflow-hidden">
        {backdropURL ? (
          <img
            src={backdropURL}
            alt=""
            className="w-full h-full object-cover object-[50%_20%]"
          />
        ) : (
          <div className="w-full h-full bg-gradient-to-br from-elevated/60 via-surface/40 to-canvas" />
        )}
        <div className="absolute inset-0 lune-scrim-bottom" />
        <div className="absolute inset-0 bg-gradient-to-b from-canvas/45 via-transparent via-25% to-transparent" />
        <div className="absolute inset-0 hidden sm:block lune-scrim-left-soft" />

        <div className="absolute top-4 sm:top-6 inset-x-0 max-w-[1600px] mx-auto px-4 sm:px-6 lg:px-12">
          <button
            type="button"
            onClick={onBack}
            className="inline-flex items-center gap-2 h-8 px-3 rounded-full bg-canvas/60 backdrop-blur-xl backdrop-saturate-150 border border-tone/12 text-xs font-medium text-ink hover:border-tone/30 transition-colors cursor-pointer"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            {backLabel}
          </button>
        </div>
      </div>

      {/* Main Content */}
      <div className="relative max-w-[1600px] mx-auto px-4 sm:px-6 lg:px-12 -mt-28 sm:-mt-72 pb-8 sm:pb-10">
        <div className="flex flex-col sm:flex-row gap-5 sm:gap-8 items-start">
          <div className="sm:hidden w-36 shrink-0 aspect-[2/3] rounded-2xl overflow-hidden bg-surface border border-tone/12 shadow-[0_20px_50px_rgba(0,0,0,0.35)] flex items-center justify-center">
            {posterURL ? (
              <img src={posterURL} alt={displayTitle} className="w-full h-full object-cover" />
            ) : (
              <LuneMark alt="Lune" className="w-12 h-12 opacity-40" />
            )}
          </div>

          <div className="w-full sm:w-auto flex-1 pt-2 sm:pt-0 space-y-4 min-w-0">
            <div>
              <div
                className={`inline-flex items-center gap-1.5 text-xs tabular-nums font-semibold uppercase tracking-[0.06em] mb-2 ${
                  'text-ink-secondary'
                }`}
              >
                {isAnime && <Sparkles className="w-3.5 h-3.5" />}
                {isAnime ? 'Anime Series' : 'Series'}
              </div>
              <h1 className="text-3xl sm:text-5xl lg:text-6xl font-bold text-ink tracking-[-0.03em] leading-[1.04] break-words">
                {displayTitle}
              </h1>
              {originalTitle && originalTitle !== displayTitle && (
                <div className="text-sm text-ink-secondary mt-1">{originalTitle}</div>
              )}
              {(() => {
                const metaParts: ReactNode[] = [];
                const seriesRating = detail?.rating ?? initialSeries?.rating;
                const seriesExternalRatings = detail?.external_ratings ?? initialSeries?.external_ratings;
                const seriesRatingVotes = detail?.rating_votes ?? initialSeries?.rating_votes;
                if (
                  hasVisibleRating(seriesRating, seriesExternalRatings, activeRatingSources, {
                    votes: seriesRatingVotes,
                  })
                ) {
                  metaParts.push(
                    <RatingBadges
                      key="rating"
                      rating={seriesRating}
                      externalRatings={seriesExternalRatings}
                      ratingVotes={seriesRatingVotes}
                      sources={activeRatingSources}
                    />,
                  );
                }
                if (detail?.content_rating) {
                  metaParts.push(
                    <span
                      key="cert"
                      className="px-1.5 py-0.5 rounded bg-surface/90 border border-tone/18 text-[13px] font-semibold text-ink tracking-wide"
                    >
                      {detail.content_rating}
                    </span>,
                  );
                }
                if (displayYear) metaParts.push(<span key="year">{displayYear}</span>);
                if (seasonCount > 0) {
                  metaParts.push(
                    <span key="seasons">
                      {seasonCount} {seasonCount === 1 ? 'Season' : 'Seasons'}
                    </span>,
                  );
                }
                if (episodeCount > 0) {
                  metaParts.push(
                    <span key="episodes">
                      {episodeCount} {episodeCount === 1 ? 'Episode' : 'Episodes'}
                    </span>,
                  );
                }
                if (watchedCount > 0 && episodeCount > 0) {
                  metaParts.push(
                    <span key="watched">
                      {watchedCount}/{episodeCount} Watched
                    </span>,
                  );
                }
                if (detail?.studios && detail.studios.length > 0) {
                  const shownStudios = detail.studios.slice(0, 2);
                  metaParts.push(
                    <span key="studios" className="inline-flex flex-wrap items-baseline gap-x-1.5 gap-y-0.5">
                      {shownStudios.map((st, idx) => (
                        <span key={st} className="inline-flex items-baseline">
                          <button
                            type="button"
                            onClick={() => onDiscover({ kind: 'studio', value: st })}
                            className="hover:text-ink hover:underline cursor-pointer"
                          >
                            {st}
                          </button>
                          {idx < shownStudios.length - 1 && (
                            <span className="text-ink-muted" aria-hidden="true">,</span>
                          )}
                        </span>
                      ))}
                    </span>,
                  );
                }
                if (isDualAudio) {
                  metaParts.push(
                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-telemetry/12 border border-telemetry/30 text-[13px] font-medium text-telemetry">
                      <Languages className="w-3 h-3" />
                      Dual Audio
                    </span>,
                  );
                }
                return <MetaLine className="mt-2.5 text-sm tabular-nums text-ink-secondary" items={metaParts} />;
              })()}

              {((detail?.genres?.length ?? 0) > 0 || detail?.imdb_id || detail?.tmdb_id) && (
                <div className="flex flex-wrap gap-2 mt-3">
                  {(detail?.genres ?? []).map((g) => (
                    <button
                      key={g}
                      type="button"
                      onClick={() => onDiscover({ kind: 'genre', value: g })}
                      className="px-2.5 py-0.5 rounded-full bg-surface hover:bg-elevated border border-tone/10 hover:border-tone/25 text-sm text-ink-secondary hover:text-ink transition-colors cursor-pointer"
                    >
                      {g}
                    </button>
                  ))}
                  {detail?.imdb_id && (
                    <ExternalLinkChip href={`https://www.imdb.com/title/${detail.imdb_id}/`} label="IMDb" />
                  )}
                  {detail?.tmdb_id && (
                    <ExternalLinkChip href={`https://www.themoviedb.org/tv/${detail.tmdb_id}`} label="TMDB" />
                  )}
                </div>
              )}
            </div>

            {detail?.overview && (
              <p className="text-base text-ink-secondary leading-relaxed max-w-3xl">
                {detail.overview}
              </p>
            )}

            {/* Action Row */}
            <div className="flex flex-wrap items-center gap-2.5 pt-1">
              {detail?.next_up && (
                <>
                  <button
                    type="button"
                    onClick={() => onPlayEpisode(detail.next_up!)}
                    title={`${nextUpResuming ? 'Resume' : 'Play'} ${nextUpLabel}`}
                    className="inline-flex items-center gap-2 max-w-full min-w-0 rounded-full h-12 bg-accent hover:bg-accent-hover text-on-accent font-semibold text-[15px] px-5 sm:px-6 shadow-md transition-colors cursor-pointer"
                  >
                    <Play className="w-4 h-4 fill-current shrink-0" />
                    <span className="truncate">
                      {nextUpResuming ? 'Resume' : 'Play'} {nextUpCode}
                    </span>
                  </button>

                  {onWatchTogether && (
                    <button
                      type="button"
                      disabled={togetherBusy}
                      onClick={() => {
                        if (!detail.next_up || togetherBusy) return;
                        setTogetherBusy(true);
                        setTogetherErr('');
                        const startPositionMS = nextUpResuming && nextUpProgress ? nextUpProgress.position_ms : 0;
                        void onWatchTogether(detail.next_up, { startPositionMS })
                          .catch((e: unknown) =>
                            setTogetherErr(e instanceof Error ? e.message : 'Couldn’t start Watch Together. Try again.'),
                          )
                          .finally(() => setTogetherBusy(false));
                      }}
                      title="Watch in sync with other people on this server"
                      className="inline-flex items-center gap-2 rounded-full bg-surface hover:bg-elevated border border-hairline hover:border-tone/25 disabled:opacity-60 text-sm font-medium text-ink px-4 h-12 transition-colors cursor-pointer"
                    >
                      {togetherBusy ? <Loader2 className="w-4 h-4 animate-spin" /> : <Users className="w-4 h-4" />}
                      <span className="hidden sm:inline">Watch Together</span>
                    </button>
                  )}
                </>
              )}

              {detail?.representative_item_id && (
                <>
                  <button
                    type="button"
                    disabled={togglingMark === 'watchlist'}
                    onClick={() => handleToggleSeriesMark('watchlist')}
                    className={`inline-flex items-center gap-2 rounded-full border text-sm font-medium px-4 h-12 transition-colors cursor-pointer ${
                      detail.in_watchlist
                        ? 'bg-tone/12 border-tone/35 text-ink'
                        : 'bg-surface border-hairline hover:border-tone/30 text-ink'
                    }`}
                  >
                    {detail.in_watchlist ? (
                      <BookmarkCheck className="w-4 h-4 text-ink" />
                    ) : (
                      <Bookmark className="w-4 h-4" />
                    )}
                    <span className="hidden sm:inline">{detail.in_watchlist ? 'In Watchlist' : 'Watchlist'}</span>
                  </button>

                  <button
                    type="button"
                    disabled={togglingMark === 'favorite'}
                    onClick={() => handleToggleSeriesMark('favorite')}
                    title={detail.is_favorite ? 'Remove from favorites' : 'Add to favorites'}
                    className={`inline-flex items-center gap-2 rounded-full border text-sm font-medium px-4 h-12 transition-colors cursor-pointer ${
                      detail.is_favorite
                        ? 'bg-danger/15 border-danger/50 text-danger'
                        : 'bg-surface border-hairline hover:border-danger/50 text-ink'
                    }`}
                  >
                    <Heart className={`w-4 h-4 ${detail.is_favorite ? 'fill-current' : ''}`} />
                    <span className="hidden md:inline">{detail.is_favorite ? 'Favorited' : 'Favorite'}</span>
                  </button>

                  <button
                    type="button"
                    disabled={togglingMark === 'series-watched'}
                    onClick={() => handleBulkWatched(!allWatched)}
                    title={allWatched ? 'Mark entire series unwatched' : 'Mark entire series watched'}
                    aria-label={allWatched ? 'Mark entire series unwatched' : 'Mark entire series watched'}
                    aria-pressed={allWatched}
                    className={`inline-flex items-center justify-center w-12 h-12 rounded-full border transition-colors cursor-pointer ${
                      allWatched
                        ? 'bg-tone/12 border-tone/35 text-ink'
                        : 'bg-surface border-hairline hover:border-tone/30 text-ink-secondary hover:text-ink'
                    }`}
                  >
                    <CheckCheck className="w-4 h-4" />
                  </button>
                </>
              )}

              {isAdmin && detail && (
                <div ref={adminMenuRef} className="relative">
                  <button
                    type="button"
                    aria-label="Admin options"
                    aria-expanded={showAdminMenu}
                    title="Admin options"
                    onClick={() => setShowAdminMenu((v) => !v)}
                    className={`inline-flex items-center justify-center w-12 h-12 rounded-full border transition-colors cursor-pointer ${
                      showAdminMenu || showRematch || showEditor || showImages
                        ? 'bg-tone/12 border-tone/30 text-ink'
                        : 'bg-surface border-hairline hover:border-tone/30 text-ink-secondary hover:text-ink'
                    }`}
                  >
                    <Settings className={`w-4 h-4 ${refreshing ? 'animate-spin' : ''}`} />
                  </button>

                  {showAdminMenu && (
                    <div className="fixed inset-x-4 bottom-4 sm:inset-x-auto sm:bottom-auto sm:absolute sm:right-0 sm:top-14 z-50 sm:z-30 sm:w-56 rounded-xl bg-surface/95 backdrop-blur-xl backdrop-saturate-150 border border-tone/12 shadow-2xl p-1.5 space-y-0.5">
                      <div className="px-2.5 py-1 text-[11px] font-semibold uppercase tracking-[0.12em] text-ink-muted">
                        Admin Options
                      </div>
                      <button
                        type="button"
                        disabled={refreshing}
                        onClick={() => {
                          handleRefreshSeries().catch(() => {});
                        }}
                        className="w-full flex items-center gap-2.5 px-2.5 py-2 rounded-lg text-sm font-medium text-ink hover:bg-tone/10 transition-colors cursor-pointer disabled:opacity-50"
                      >
                        <RefreshCw className={`w-3.5 h-3.5 text-ink-secondary ${refreshing ? 'animate-spin' : ''}`} />
                        Refresh Series Metadata
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setShowAdminMenu(false);
                          setShowRematch((v) => !v);
                        }}
                        className="w-full flex items-center gap-2.5 px-2.5 py-2 rounded-lg text-sm font-medium text-ink hover:bg-tone/10 transition-colors cursor-pointer"
                      >
                        <Search className="w-3.5 h-3.5 text-ink-secondary" />
                        Re-Match Series
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setShowAdminMenu(false);
                          setShowEditor(true);
                        }}
                        className="w-full flex items-center gap-2.5 px-2.5 py-2 rounded-lg text-sm font-medium text-ink hover:bg-tone/10 transition-colors cursor-pointer"
                      >
                        <Pencil className="w-3.5 h-3.5 text-ink-secondary" />
                        Edit Series Metadata
                        {(detail.locked_fields?.filter((f) => !isImageLock(f)).length ?? 0) > 0 && (
                          <span className="ml-auto text-[11px] tabular-nums text-ink-muted">
                            {detail.locked_fields?.filter((f) => !isImageLock(f)).length} locked
                          </span>
                        )}
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setShowAdminMenu(false);
                          setShowImages(true);
                        }}
                        className="w-full flex items-center gap-2.5 px-2.5 py-2 rounded-lg text-sm font-medium text-ink hover:bg-tone/10 transition-colors cursor-pointer"
                      >
                        <ImageIcon className="w-3.5 h-3.5 text-ink-secondary" />
                        Edit Series Images
                        {(detail.locked_fields?.filter(isImageLock).length ?? 0) > 0 && (
                          <span className="ml-auto text-[11px] tabular-nums text-ink-muted">
                            {detail.locked_fields?.filter(isImageLock).length} locked
                          </span>
                        )}
                      </button>
                    </div>
                  )}
                </div>
              )}

            </div>

            {togetherErr && <p className="text-sm text-danger">{togetherErr}</p>}

            {trackPref && (trackPref.audio_language || trackPref.audio_title || trackPref.subtitle_mode) && (
              <div className="inline-flex flex-wrap items-center gap-2 rounded-full bg-surface/80 border border-tone/12 px-3.5 py-1.5 text-xs text-ink-secondary">
                <Languages className="w-3.5 h-3.5 text-telemetry shrink-0" />
                <span>
                  Remembered tracks:{' '}
                  {[
                    trackPref.audio_language || trackPref.audio_title
                      ? `Audio ${(trackPref.audio_title || trackPref.audio_language || '').toUpperCase()}`
                      : null,
                    trackPref.subtitle_mode === 'off'
                      ? 'Subtitles Off'
                      : trackPref.subtitle_mode === 'track'
                        ? `Subtitles ${trackPref.subtitle_title || (trackPref.subtitle_language || '').toUpperCase() || 'On'}`
                        : null,
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                </span>
                <button
                  type="button"
                  disabled={clearingTrackPref}
                  onClick={handleResetTrackPref}
                  className="inline-flex items-center gap-1 text-ink hover:text-telemetry font-medium transition-colors cursor-pointer disabled:opacity-50"
                >
                  <RotateCcw className="w-3 h-3" />
                  Reset
                </button>
              </div>
            )}

            {error && (
              <div className="max-w-xl rounded-lg bg-danger/10 border border-danger/30 px-3.5 py-2.5 text-sm text-danger">
                {error}
              </div>
            )}
          </div>

          {/* Your progress + next episode (lg+). Hidden until something has been watched: before
              that it says "0 of N" and repeats the Play button. */}
          {detail && episodeCount > 0 && (watchedCount > 0 || nextUpResuming) && (
            <div className="hidden lg:flex flex-col gap-3 w-[300px] shrink-0 self-end p-[18px] rounded-2xl bg-surface/80 backdrop-blur-xl border border-tone/10">
              <div className="flex items-center justify-between text-[13px] tabular-nums">
                <span className="text-ink-secondary">Your progress</span>
                <span className="font-semibold text-ink">
                  {watchedCount} of {episodeCount}
                </span>
              </div>
              <div
                role="progressbar"
                aria-label="Episodes watched"
                aria-valuemin={0}
                aria-valuemax={episodeCount}
                aria-valuenow={watchedCount}
                className="h-1 rounded-full bg-tone/15 overflow-hidden"
              >
                <div className="h-full rounded-full bg-accent" style={{ width: `${(watchedCount / episodeCount) * 100}%` }} />
              </div>
              {detail.next_up && (
                <button
                  type="button"
                  onClick={() => onSelectEpisode(detail.next_up!)}
                  className="flex items-center gap-3 text-left rounded-xl -m-1.5 p-1.5 hover:bg-tone/[0.06] transition-colors cursor-pointer"
                >
                  <span className="w-24 shrink-0 aspect-video rounded-lg overflow-hidden bg-elevated">
                    {detail.next_up.backdrop_url && (
                      <img src={detail.next_up.backdrop_url} alt="" loading="lazy" className="w-full h-full object-cover" />
                    )}
                  </span>
                  <span className="flex flex-col gap-0.5 min-w-0">
                    <span className="text-sm text-ink-secondary tabular-nums">
                      {nextUpResuming ? 'Continue' : 'Up next'} · {nextUpCode}
                    </span>
                    <span className="text-sm font-semibold text-ink truncate">{detail.next_up.title}</span>
                  </span>
                </button>
              )}
            </div>
          )}
        </div>
      </div>
      </div>

      <div className="relative max-w-[1600px] mx-auto px-4 sm:px-6 lg:px-12 pt-8 sm:pt-10 pb-16 space-y-8 sm:space-y-10">
        {/* Seasons & Rich Episode Cards */}
        <section className="space-y-5">
          {loading || !detail ? (
            <div className="text-sm text-ink-secondary py-10 text-center">Loading episodes…</div>
          ) : (
            <>
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div
                  role="group"
                  aria-label="Season"
                  className="inline-flex items-center h-8 p-0.5 rounded-full bg-surface border border-tone/[0.08] overflow-x-auto no-scrollbar max-w-full"
                >
                  {detail.seasons.map((s) => (
                    <button
                      key={s.season_number}
                      type="button"
                      aria-pressed={activeSeason?.season_number === s.season_number}
                      onClick={() => setSelectedSeason(s.season_number)}
                      className={`h-full px-3.5 rounded-full text-xs font-semibold whitespace-nowrap shrink-0 transition-colors cursor-pointer ${
                        activeSeason?.season_number === s.season_number
                          ? 'bg-accent text-on-accent'
                          : 'text-ink-secondary hover:text-ink'
                      }`}
                    >
                      {s.season_number === 0
                        ? isAnime
                          ? 'Specials & OVAs'
                          : 'Specials'
                        : `Season ${s.season_number}`}
                      {/* Without the separator a screen reader reads "Season 1" + "3" as "Season 13". */}
                      <span className="sr-only">, </span>
                      <span className="tabular-nums text-[11px] opacity-60 ml-1.5">{s.episodes.length}</span>
                      <span className="sr-only">{s.episodes.length === 1 ? ' episode' : ' episodes'}</span>
                    </button>
                  ))}
                </div>

                {activeSeason && (
                  <button
                    type="button"
                    disabled={togglingMark === 'season-watched'}
                    onClick={() => handleBulkWatched(!activeSeasonAllWatched, activeSeason.season_number)}
                    className="inline-flex items-center gap-2 h-8 px-3.5 rounded-full border border-tone/12 hover:border-tone/25 text-xs font-medium text-ink-secondary hover:text-ink transition-colors cursor-pointer disabled:opacity-50"
                  >
                    <Check className="w-3.5 h-3.5" />
                    {activeSeasonAllWatched ? 'Mark Season Unwatched' : 'Mark Season Watched'}
                  </button>
                )}
              </div>

              <div className="space-y-3">
                {activeSeason?.episodes.map(({ item: ep, progress }) => {
                  const watched = Boolean(progress?.completed);
                  const isNext = detail.next_up?.id === ep.id;
                  const pct =
                    progress && progress.duration_ms > 0
                      ? Math.min(100, Math.round((progress.position_ms / progress.duration_ms) * 100))
                      : 0;
                  const runtimeMin = ep.duration_ms > 0 ? Math.round(ep.duration_ms / 60_000) : 0;
                  const epTitle =
                    ep.episode_number != null ? `${ep.episode_number}. ${ep.title}` : ep.title;

                  return (
                    <div
                      key={ep.id}
                      role="button"
                      tabIndex={0}
                      onClick={() => onSelectEpisode(ep)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault();
                          onSelectEpisode(ep);
                        }
                      }}
                      className={`group rounded-2xl border transition-colors flex flex-col sm:flex-row items-stretch sm:items-center gap-1 sm:gap-2 p-2 sm:p-2.5 -mx-2 sm:-mx-2.5 cursor-pointer ${
                        isNext
                          ? 'bg-tone/[0.04] border-tone/15'
                          : 'border-transparent hover:bg-tone/[0.04] hover:border-tone/[0.08]'
                      }`}
                    >
                      {/* 16:9 Episode Still Thumbnail */}
                      <div className="relative sm:w-60 md:w-64 shrink-0 aspect-video rounded-xl bg-gradient-to-br from-elevated via-surface to-canvas overflow-hidden">
                        {ep.backdrop_url ? (
                          <img
                            src={ep.backdrop_url}
                            alt={ep.title}
                            loading="lazy"
                            className="w-full h-full object-cover group-hover:scale-[1.03] transition-transform duration-300"
                          />
                        ) : (
                          <div className="w-full h-full flex items-center justify-center">
                            <LuneMark alt="" className="w-9 h-9 opacity-30" />
                          </div>
                        )}

                        {/* Centered Play trigger on thumbnail */}
                        <button
                          type="button"
                          title={`Play ${ep.title}`}
                          onClick={(e) => {
                            e.stopPropagation();
                            onPlayEpisode(ep);
                          }}
                          className="absolute inset-0 flex items-center justify-center bg-black/20 group-hover:bg-black/35 transition-colors cursor-pointer"
                        >
                          <div className="w-12 h-12 rounded-full bg-black/55 group-hover:bg-white text-white group-hover:text-[#09090B] border border-white/25 group-hover:border-white flex items-center justify-center backdrop-blur-md transition-all shadow-lg">
                            <Play className="w-5 h-5 fill-current ml-0.5" />
                          </div>
                        </button>

                        {/* Top-right Watched checkmark badge */}
                        {watched && (
                          <span
                            title="Watched"
                            className="absolute top-2.5 right-2.5 inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-black/65 border border-white/20 text-[13px] font-semibold text-white backdrop-blur-md"
                          >
                            <Check className="w-3 h-3" strokeWidth={3} aria-hidden="true" />
                            Watched
                          </span>
                        )}

                        {/* Bottom resume progress bar */}
                        {pct > 0 && !watched && (
                          <div className="absolute bottom-0 inset-x-0 h-1 bg-black/65">
                            <div className="h-full bg-white" style={{ width: `${pct}%` }} />
                          </div>
                        )}
                      </div>

                      {/* Middle Episode Metadata & Synopsis */}
                      <div className="flex-1 px-2 py-2 sm:px-3 flex flex-col justify-center gap-1.5 min-w-0">
                        <div className="text-base font-semibold text-ink truncate">
                          {epTitle}
                        </div>

                        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[13px] tabular-nums text-ink-secondary">
                          {hasVisibleRating(ep.rating, ep.external_ratings, activeRatingSources, {
                            votes: ep.rating_votes,
                            episode: true,
                          }) && (
                            <RatingBadges
                              rating={ep.rating}
                              externalRatings={ep.external_ratings}
                              ratingVotes={ep.rating_votes}
                              episode
                              sources={activeRatingSources}
                            />
                          )}
                          {runtimeMin > 0 && <span>{runtimeMin}m</span>}
                          {ep.absolute_episode_number != null &&
                            ep.absolute_episode_number !== ep.episode_number && (
                              <span className="text-ink">#{ep.absolute_episode_number}</span>
                            )}
                          {ep.dual_audio && (
                            <span className="text-[11px] font-medium text-telemetry">DUAL AUDIO</span>
                          )}

                        </div>

                        {ep.overview ? (
                          <p className="text-sm text-ink-secondary leading-relaxed line-clamp-2 max-w-3xl">
                            {ep.overview}
                          </p>
                        ) : null}
                      </div>

                      {/* Right Quick Actions */}
                      <div className="px-2 pb-1 sm:p-0 sm:pr-1 flex sm:flex-row items-center justify-end gap-1 shrink-0 sm:opacity-0 sm:group-hover:opacity-100 sm:focus-within:opacity-100 transition-opacity">
                        <button
                          type="button"
                          title="Episode Details"
                          onClick={(e) => {
                            e.stopPropagation();
                            onSelectEpisode(ep);
                          }}
                          className="p-2 rounded-lg text-ink-secondary hover:text-ink hover:bg-elevated transition-colors cursor-pointer"
                        >
                          <Info className="w-4 h-4" />
                        </button>
                        <button
                          type="button"
                          disabled={togglingId === ep.id}
                          title={watched ? 'Mark as unwatched' : 'Mark as watched'}
                          onClick={(e) => {
                            e.stopPropagation();
                            handleToggleWatched(ep, progress);
                          }}
                          className={`p-2 rounded-lg transition-colors cursor-pointer ${
                            watched
                              ? 'text-ink hover:bg-tone/10'
                              : 'text-ink-secondary hover:text-ink hover:bg-elevated'
                          }`}
                        >
                          <Check className="w-4 h-4" />
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            </>
          )}
        </section>

        {detail?.cast && detail.cast.length > 0 && (
          <CastShelf
            title="Series Cast"
            people={detail.cast}
            onSelectPerson={(name) => onDiscover({ kind: 'person', value: name })}
          />
        )}

        {hasSimilar && (
          <MediaShelf
            itemCount={similarSeries.length + similarItems.length}
            header={
              <h2 className="text-lg font-semibold tracking-[-0.02em] text-ink">More Like This</h2>
            }
          >
            {similarSeries.map((s) => (
              <div key={`${s.library_id}:${s.title}`} className={SHELF_CARD_CLASS}>
                <SeriesCard
                  series={s}
                  onSelect={(ser) => onSelectSeries(ser.library_id, ser.title, ser)}
                />
              </div>
            ))}
            {similarItems.map((it) => (
              <div key={it.id} className={SHELF_CARD_CLASS}>
                <MediaCard item={it} onSelect={onSelectEpisode} />
              </div>
            ))}
          </MediaShelf>
        )}
      </div>

      {showRematch && isAdmin && (
        <IdentifyModal
          kind="tv"
          heading={displayTitle}
          subtitle={`Choose the exact TV or Anime series from TMDB to apply across all ${episodeCount} episodes.`}
          initialQuery={displayTitle}
          initialYear={displayYear}
          currentTMDBID={detail?.tmdb_id}
          lockedFields={detail?.locked_fields}
          onSelectCandidate={handleSelectIdentifyCandidate}
          onClose={() => setShowRematch(false)}
        />
      )}

      {showEditor && isAdmin && detail && (
        <MetadataEditorModal
          eyebrow="Edit Series Metadata"
          heading={detail.title}
          subtitle={`Applies to the series across all ${episodeCount} episodes. Locked fields replace TMDB's values and survive scans and re-matches.`}
          fields={SERIES_EDITOR_FIELDS}
          initial={seriesEditorValues(detail)}
          initialLocked={(detail.locked_fields ?? []).filter((f): f is SeriesEditableField => !isImageLock(f))}
          suggestions={{ genres: genreSuggestions }}
          onSave={handleSaveSeriesMetadata}
          onClose={() => setShowEditor(false)}
          onEditImages={() => {
            setShowEditor(false);
            setShowImages(true);
          }}
        />
      )}

      {showImages && isAdmin && detail && seriesImageHandlers && (
        <ImageEditorModal
          heading={detail.title}
          subtitle="Series artwork shows on the series page, in library grids and on series cards."
          posterURL={detail.poster_url ? withCacheBust(detail.poster_url, artBust) : undefined}
          backdropURL={detail.backdrop_url ? withCacheBust(detail.backdrop_url, artBust) : undefined}
          locked={{
            poster: Boolean(detail.locked_fields?.includes('poster')),
            backdrop: Boolean(detail.locked_fields?.includes('backdrop')),
          }}
          {...seriesImageHandlers}
          onClose={() => setShowImages(false)}
        />
      )}
    </div>
  );
}
