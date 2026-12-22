import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react';
import {
  Play,
  CheckCheck,
  ChevronDown,
  Bookmark,
  BookmarkCheck,
  Heart,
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
  ApiError,
  formatTimeLeft,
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
import { dedupeInFlight, getCacheEpoch, seriesCacheKey, viewCache } from '../lib/cache';
import { formatEpisodeCode } from '../lib/episodeFormat';
import { actionErrorMessage, formatServerError, watchedErrorMessage } from '../lib/errorMessage';
import { prefetchPlayer } from '../lib/prefetch';
import { ChunkErrorBoundary } from './ChunkErrorBoundary';
import { useActiveRatingSources } from '../lib/ratingSources';
import { RatingBadges, hasVisibleRating } from './RatingBadges';
import {
  MetadataEditorModal,
  castFieldValue,
  parseCastField,
  parseListField,
  type MetadataFieldDef,
} from './MetadataEditorModal';

const IdentifyModal = lazy(() => import('./IdentifyModal').then((m) => ({ default: m.IdentifyModal })));
const ImageEditorModal = lazy(() => import('./ImageEditorModal').then((m) => ({ default: m.ImageEditorModal })));
import { MetaLine } from './MetaLine';
import { Ambient } from './detail/Ambient';
import { initialSeriesSeason, seriesPlayTarget } from './detail/seriesPlay';
import {
  ACTION_LABEL,
  ACTION_PILL,
  ACTION_ROW,
  DetailHero,
  HeroSynopsis,
  TitleUnavailable,
  MetaBox,
  PHONE_HIDDEN_META,
  PRIMARY_PILL,
  PillProgress,
  heroTitleClass,
} from './detail/DetailHero';
import { DetailMenu, MenuGroup, MenuItem } from './detail/DetailMenu';
import { BAR_PILL, DetailTabs, type DetailTab } from './detail/DetailTabs';
import { EPISODE_GRID, EpisodeCard, EpisodeCardSkeleton } from './detail/EpisodeCard';
import { CastPanel, DetailBlock, ExternalChip, FactList, DiscoverLinks, SOFT_CHIP, SimilarPanel } from './detail/DetailPanels';
import { LoadError } from './library/GridPage';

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
  onGoHome?: () => void;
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
  onGoHome,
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
  const [selectedSeason, setSelectedSeason] = useState<number | null>(() => initialSeriesSeason(cachedSeries));
  const [loading, setLoading] = useState(!cachedSeries);
  // Episodes whose watched mark is being saved, and the ones where saving it failed.
  const [togglingIds, setTogglingIds] = useState<ReadonlySet<string>>(() => new Set());
  const [episodeErrors, setEpisodeErrors] = useState<Record<string, string>>({});
  const [seasonError, setSeasonError] = useState<{ season: number; message: string } | null>(null);
  const loadSeq = useRef(0);
  const [togglingMark, setTogglingMark] = useState<'watchlist' | 'favorite' | 'series-watched' | 'season-watched' | null>(null);
  const [togetherBusy, setTogetherBusy] = useState(false);
  const [error, setError] = useState('');
  // Why the series couldn't be fetched: the server says it is gone (or off limits), or anything else, worth a retry.
  const [loadFailure, setLoadFailure] = useState<'missing' | 'failed' | null>(null);
  const [missingMessage, setMissingMessage] = useState('');
  const [attempt, setAttempt] = useState(0);

  // Admin menu & re-match
  const [showMenu, setShowMenu] = useState(false);
  const [tab, setTab] = useState('');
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
  // The art the hero actually shows (after any load failures), so the ambient wash matches it.
  const [heroArt, setHeroArt] = useState<string | undefined>();
  const [trackPref, setTrackPref] = useState<SeriesTrackPreference | null>(() => {
    const cached = viewCache.getSeriesTrackPref(libraryId, title);
    return cached?.has_override ? cached : null;
  });
  const [clearingTrackPref, setClearingTrackPref] = useState(false);
  const [trackPrefError, setTrackPrefError] = useState('');

  useEffect(() => {
    const cached = viewCache.getSeriesTrackPref(libraryId, title);
    setTrackPref(cached?.has_override ? cached : null);
    if (cached && viewCache.isSeriesTrackPrefFresh(libraryId, title)) return;
    let active = true;
    const epoch = getCacheEpoch();
    const key = `series-track:${seriesCacheKey(libraryId, title)}`;
    dedupeInFlight(key, () => api.getSeriesTrackPreference(libraryId, title))
      .then((pref) => {
        viewCache.setSeriesTrackPref(libraryId, title, pref, epoch);
        if (active) setTrackPref(pref.has_override ? pref : null);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [libraryId, title]);

  async function handleResetTrackPref() {
    if (clearingTrackPref) return;
    setClearingTrackPref(true);
    setTrackPrefError('');
    try {
      await api.clearSeriesTrackPreference(libraryId, title);
      viewCache.deleteSeriesTrackPref(libraryId, title);
      setTrackPref(null);
    } catch (err) {
      setTrackPrefError(actionErrorMessage('Couldn’t forget these tracks.', err));
    } finally {
      setClearingTrackPref(false);
    }
  }

  const loadSeries = useCallback(
    async (signal?: AbortSignal, force = false) => {
      const epoch = getCacheEpoch();
      const key = `series:${seriesCacheKey(libraryId, title)}`;
      const seq = ++loadSeq.current;
      const d = force
        ? await api.getSeriesDetail(libraryId, title, signal)
        : await dedupeInFlight(key, () => api.getSeriesDetail(libraryId, title));
      // Several marks can be saving at once; an answer overtaken by a newer request is already out of date.
      if (seq !== loadSeq.current) return d;
      viewCache.setSeriesDetail(libraryId, title, d, epoch);
      setDetail(d);
      setSelectedSeason((cur) => {
        if (cur !== null && d.seasons.some((s) => s.season_number === cur)) return cur;
        return initialSeriesSeason(d);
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
    setSelectedSeason(initialSeriesSeason(cached));
    setLoading(!cached);
    setError('');
    setLoadFailure(null);
    setShowMenu(false);
    setShowRematch(false);
    setShowEditor(false);
    setShowImages(false);

    const controller = new AbortController();
    let active = true;

    const loadSimilar = (repId: string) => {
      if (viewCache.isItemSimilarFresh(repId)) return;
      const simEpoch = getCacheEpoch();
      api
        .getSimilarItems(repId, 12, controller.signal)
        .then((res) => {
          if (!active) return;
          viewCache.setItemSimilar(repId, res, simEpoch);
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
      .catch((err) => {
        if (!active) return;
        const missing = err instanceof ApiError && (err.status === 404 || err.status === 403);
        setLoadFailure(missing ? 'missing' : 'failed');
        if (missing) setMissingMessage(formatServerError(err, ''));
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
      controller.abort();
    };
  }, [libraryId, title, loadSeries, attempt]);

  async function handleToggleWatched(ep: MediaItemSummary, progress?: PlaybackProgress) {
    const nextCompleted = !progress?.completed;
    setTogglingIds((ids) => new Set(ids).add(ep.id));
    setEpisodeErrors(({ [ep.id]: _cleared, ...rest }) => rest);
    try {
      await api.updateProgress(ep.id, nextCompleted ? ep.duration_ms || 1 : 0, nextCompleted);
      await loadSeries(undefined, true);
      onMetadataUpdated();
    } catch (err) {
      setEpisodeErrors((errors) => ({ ...errors, [ep.id]: watchedErrorMessage('this', nextCompleted, err) }));
    } finally {
      setTogglingIds((ids) => {
        const next = new Set(ids);
        next.delete(ep.id);
        return next;
      });
    }
  }

  async function handleToggleSeriesMark(kind: 'watchlist' | 'favorite') {
    if (!detail?.representative_item_id || togglingMark) return;
    setTogglingMark(kind);
    setError('');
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
      const list = kind === 'watchlist' ? 'watchlist' : 'favourites';
      const listed = kind === 'watchlist' ? detail.in_watchlist : detail.is_favorite;
      setError(
        actionErrorMessage(`Couldn’t ${listed ? 'remove this series from' : 'add this series to'} your ${list}.`, err),
      );
    } finally {
      setTogglingMark(null);
    }
  }

  async function handleBulkWatched(completed: boolean, seasonNumber?: number) {
    if (!detail || togglingMark) return;
    setTogglingMark(seasonNumber === undefined ? 'series-watched' : 'season-watched');
    setError('');
    setSeasonError(null);
    setEpisodeErrors({});
    try {
      await api.setSeriesWatched({
        library_id: detail.library_id,
        title: detail.title,
        ...(seasonNumber !== undefined ? { season_number: seasonNumber } : {}),
        completed,
      });
      await loadSeries(undefined, true);
      onMetadataUpdated();
    } catch (err) {
      // The season button is down by the episodes, so its message goes there; the series one is in the menu above.
      if (seasonNumber === undefined) setError(watchedErrorMessage('the series', completed, err));
      else setSeasonError({ season: seasonNumber, message: watchedErrorMessage('the season', completed, err) });
    } finally {
      setTogglingMark(null);
    }
  }

  async function handleRefreshSeries(overrideTitle?: string, overrideYear?: number, tmdbID?: string) {
    if (!detail) return;
    setShowMenu(false);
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
        await loadSeries(undefined, true);
      }
    } catch (err) {
      setError(actionErrorMessage('Couldn’t refresh the series metadata.', err));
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
      await loadSeries(undefined, true);
    }
  }

  async function handleSelectIdentifyCandidate(candidate: MetadataSearchResult) {
    await handleRefreshSeries(candidate.title, candidate.year, candidate.tmdb_id);
  }

  const activeSeason =
    detail?.seasons.find((s) => s.season_number === selectedSeason) ?? detail?.seasons[0];

  const { target: playTarget, progress: playProgress, resuming: playResuming } = seriesPlayTarget(detail);
  const playCode = formatEpisodeCode(playTarget);
  const playPct =
    playResuming && playProgress && playProgress.duration_ms > 0
      ? Math.min(100, Math.round((playProgress.position_ms / playProgress.duration_ms) * 100))
      : 0;
  const playLeft =
    playResuming && playProgress ? formatTimeLeft(Math.max(0, playProgress.duration_ms - playProgress.position_ms)) : '';

  const backdropURL = withCacheBust(detail?.backdrop_url || initialSeries?.backdrop_url || '', artBust);
  const posterURL = withCacheBust(detail?.poster_url || initialSeries?.poster_url || '', artBust);
  const displayTitle = detail?.title || initialSeries?.title || title;
  const originalTitle = detail?.original_title || initialSeries?.original_title;
  const displayYear = detail?.year ?? initialSeries?.year;
  const seasonCount = detail?.season_count ?? initialSeries?.season_count ?? 0;
  const episodeCount = detail?.episode_count ?? initialSeries?.episode_count ?? 0;
  const watchedCount = detail?.watched_count ?? 0;
  const allWatched = episodeCount > 0 && watchedCount >= episodeCount;
  const seasonWatched = activeSeason?.episodes.filter((e) => e.progress?.completed).length ?? 0;
  const activeSeasonAllWatched = Boolean(
    activeSeason && activeSeason.episodes.length > 0 && seasonWatched === activeSeason.episodes.length,
  );
  const isAnime = (detail?.library_kind || initialSeries?.library_kind) === 'anime';
  const isDualAudio = Boolean(detail?.dual_audio ?? initialSeries?.dual_audio);
  const seasonAction = activeSeasonAllWatched ? 'Mark season unwatched' : 'Mark season watched';
  const seasonLabel = (n: number) => (n === 0 ? (isAnime ? 'Specials & OVAs' : 'Specials') : `Season ${n}`);

  const similarSeries = similar?.series ?? [];
  const similarItems = similar?.items ?? [];
  const hasSimilar = similarSeries.length > 0 || similarItems.length > 0;
  const cast = detail?.cast ?? [];
  const studios = detail?.studios ?? [];
  const genres = detail?.genres ?? [];

  const seriesRating = detail?.rating ?? initialSeries?.rating;
  const seriesExternalRatings = detail?.external_ratings ?? initialSeries?.external_ratings;
  const seriesRatingVotes = detail?.rating_votes ?? initialSeries?.rating_votes;

  // The hero shows three lines of synopsis; Details repeats it only when that cut it short.
  const longOverview = (detail?.overview?.length ?? 0) > 240;

  const tabs: DetailTab[] = [{ id: 'episodes', label: 'Episodes' }];
  if (cast.length > 0) tabs.push({ id: 'cast', label: 'Cast & crew', shortLabel: 'Cast' });
  if (hasSimilar) tabs.push({ id: 'similar', label: 'More like this', shortLabel: 'Similar' });
  tabs.push({ id: 'details', label: 'Details' });
  const activeTab = tabs.some((t) => t.id === tab) ? tab : tabs[0].id;

  const lockedMeta = detail?.locked_fields?.filter((f) => !isImageLock(f)).length ?? 0;
  const lockedImages = detail?.locked_fields?.filter(isImageLock).length ?? 0;
  const closeMenuThen = (fn: () => void) => () => {
    setShowMenu(false);
    fn();
  };

  if (loadFailure === 'missing') {
    return <TitleUnavailable backLabel={backLabel} onBack={onBack} message={missingMessage} onGoHome={onGoHome} />;
  }

  const rememberedTracks = trackPref
    ? [
        trackPref.audio_language || trackPref.audio_title
          ? `Audio ${(trackPref.audio_title || trackPref.audio_language || '').toUpperCase()}`
          : null,
        trackPref.subtitle_mode === 'off'
          ? 'Subtitles off'
          : trackPref.subtitle_mode === 'track'
            ? `Subtitles ${trackPref.subtitle_title || (trackPref.subtitle_language || '').toUpperCase() || 'on'}`
            : null,
      ]
        .filter(Boolean)
        .join(' · ')
    : '';

  return (
    <div className="relative">
      <Ambient src={[heroArt, backdropURL, playTarget?.backdrop_url, posterURL]} />

      <DetailHero
        art={[backdropURL, playTarget?.backdrop_url]}
        posters={detail || loadFailure ? [posterURL] : undefined}
        backLabel={backLabel}
        onBack={onBack}
        onArtChange={setHeroArt}
      >
        <div>
          <h1 className={heroTitleClass(displayTitle)}>{displayTitle}</h1>
          {originalTitle && originalTitle !== displayTitle && (
            <div className="mt-1 text-sm text-white/70">{originalTitle}</div>
          )}
        </div>

        <MetaLine
          className="text-[15px] tabular-nums text-white/80"
          items={[
            hasVisibleRating(seriesRating, seriesExternalRatings, activeRatingSources, { votes: seriesRatingVotes }) && (
              <RatingBadges
                rating={seriesRating}
                externalRatings={seriesExternalRatings}
                ratingVotes={seriesRatingVotes}
                sources={activeRatingSources}
              />
            ),
            displayYear && <span>{displayYear}</span>,
            seasonCount > 0 && (
              <span>
                {seasonCount} {seasonCount === 1 ? 'season' : 'seasons'}
              </span>
            ),
            genres.length > 0 && (
              <span className={PHONE_HIDDEN_META}>
                <DiscoverLinks names={genres.slice(0, 2)} kind="genre" onDiscover={onDiscover} />
              </span>
            ),
            isDualAudio && <span>Dual audio</span>,
            detail?.content_rating && <MetaBox>{detail.content_rating}</MetaBox>,
          ]}
        />

        <HeroSynopsis text={detail?.overview || initialSeries?.overview} />

        <div className={ACTION_ROW}>
          {playTarget && (
            <button
              type="button"
              onPointerEnter={() => prefetchPlayer()}
              onFocus={() => prefetchPlayer()}
              onClick={() => onPlayEpisode(playTarget)}
              title={`${playResuming ? 'Resume' : 'Play'} ${playCode} · ${playTarget.title}`}
              className={PRIMARY_PILL}
            >
              <Play className="w-[17px] h-[17px] fill-current shrink-0" aria-hidden="true" />
              <span className="truncate">
                {playResuming ? 'Resume' : 'Play'} {playCode}
                {playLeft && <span className="hidden sm:inline font-medium text-[#0c0d12]/60"> · {playLeft}</span>}
              </span>
              <PillProgress pct={playPct} />
            </button>
          )}

          {onWatchTogether && playTarget && (
            <button
              type="button"
              disabled={togetherBusy}
              onClick={() => {
                if (togetherBusy) return;
                setTogetherBusy(true);
                setError('');
                const startPositionMS = playResuming && playProgress ? playProgress.position_ms : 0;
                void onWatchTogether(playTarget, { startPositionMS })
                  .catch((e: unknown) => setError(actionErrorMessage('Couldn’t start Watch Together.', e)))
                  .finally(() => setTogetherBusy(false));
              }}
              title="Watch in sync with other people on this server"
              className={ACTION_PILL}
            >
              {togetherBusy ? (
                <Loader2 className="w-[18px] h-[18px] animate-spin" aria-hidden="true" />
              ) : (
                <Users className="w-[18px] h-[18px]" aria-hidden="true" />
              )}
              <span className={ACTION_LABEL}>Watch Together</span>
            </button>
          )}

          {detail?.representative_item_id && (
            <button
              type="button"
              disabled={togglingMark === 'watchlist'}
              onClick={() => handleToggleSeriesMark('watchlist')}
              aria-pressed={detail.in_watchlist}
              title={detail.in_watchlist ? 'In watchlist' : 'Watchlist'}
              className={ACTION_PILL}
            >
              {detail.in_watchlist ? (
                <BookmarkCheck className="w-[18px] h-[18px]" aria-hidden="true" />
              ) : (
                <Bookmark className="w-[18px] h-[18px]" aria-hidden="true" />
              )}
              <span className={ACTION_LABEL}>{detail.in_watchlist ? 'In watchlist' : 'Watchlist'}</span>
            </button>
          )}

          {detail && (detail.representative_item_id || isAdmin) && (
            <DetailMenu open={showMenu} onOpenChange={setShowMenu} busy={refreshing}>
              {detail.representative_item_id && (
                <MenuGroup>
                  <MenuItem
                    icon={<Heart className={detail.is_favorite ? 'fill-current' : ''} />}
                    disabled={togglingMark === 'favorite'}
                    onSelect={closeMenuThen(() => void handleToggleSeriesMark('favorite'))}
                  >
                    {detail.is_favorite ? 'Remove from favourites' : 'Add to favourites'}
                  </MenuItem>
                  <MenuItem
                    icon={<CheckCheck />}
                    disabled={togglingMark === 'series-watched'}
                    onSelect={closeMenuThen(() => void handleBulkWatched(!allWatched))}
                  >
                    {allWatched ? 'Mark series unwatched' : 'Mark series watched'}
                  </MenuItem>
                </MenuGroup>
              )}
              {isAdmin && (
                <MenuGroup label="Admin">
                  <MenuItem
                    icon={<RefreshCw className={refreshing ? 'animate-spin' : ''} />}
                    disabled={refreshing}
                    onSelect={() => {
                      handleRefreshSeries().catch(() => {});
                    }}
                  >
                    Refresh series metadata
                  </MenuItem>
                  <MenuItem icon={<Search />} onSelect={closeMenuThen(() => setShowRematch(true))}>
                    Re-match series
                  </MenuItem>
                  <MenuItem
                    icon={<Pencil />}
                    trailing={lockedMeta > 0 ? `${lockedMeta} locked` : undefined}
                    onSelect={closeMenuThen(() => setShowEditor(true))}
                  >
                    Edit series metadata
                  </MenuItem>
                  <MenuItem
                    icon={<ImageIcon />}
                    trailing={lockedImages > 0 ? `${lockedImages} locked` : undefined}
                    onSelect={closeMenuThen(() => setShowImages(true))}
                  >
                    Edit series images
                  </MenuItem>
                </MenuGroup>
              )}
            </DetailMenu>
          )}
        </div>

        {error && (
          <p role="alert" className="text-sm font-medium text-[#ff8a80]">
            {error}
          </p>
        )}
      </DetailHero>

      <div className="relative px-4 sm:px-6 lg:px-12 sm:pt-2 [:root[data-theme='light']_&]:pt-5 sm:[:root[data-theme='light']_&]:pt-7 pb-16">
        {!detail && loadFailure === 'failed' ? (
          <LoadError title="Couldn’t load this series" onRetry={() => setAttempt((n) => n + 1)} />
        ) : (
        <DetailTabs
          tabs={tabs}
          active={activeTab}
          onChange={setTab}
          right={
            activeTab === 'episodes' &&
            detail &&
            activeSeason && (
              <>
                {watchedCount > 0 && (
                  <span className="hidden sm:inline mr-1 text-sm tabular-nums text-ink-muted">
                    {watchedCount} of {episodeCount} watched
                  </span>
                )}
                {/* On phones the count is this season's, beside its name. */}
                {seasonWatched > 0 && (
                  <span className="sm:hidden order-1 ml-auto text-[13px] tabular-nums text-ink-secondary">
                    {seasonWatched} of {activeSeason.episodes.length} watched
                  </span>
                )}
                {detail.seasons.length > 1 ? (
                  <label className={`${BAR_PILL} pr-9 has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-ink/50`}>
                    <span className="sr-only">Season</span>
                    <select
                      value={activeSeason.season_number}
                      onChange={(e) => setSelectedSeason(Number(e.target.value))}
                      className="absolute inset-0 z-10 opacity-0 cursor-pointer"
                    >
                      {detail.seasons.map((s) => (
                        <option key={s.season_number} value={s.season_number}>
                          {seasonLabel(s.season_number)} ({s.episodes.length})
                        </option>
                      ))}
                    </select>
                    <span aria-hidden="true">{seasonLabel(activeSeason.season_number)}</span>
                    <ChevronDown className="w-4 h-4 text-ink-muted absolute right-3 pointer-events-none" aria-hidden="true" />
                  </label>
                ) : (
                  <span className="text-sm font-semibold text-ink-secondary px-1">{seasonLabel(activeSeason.season_number)}</span>
                )}
                <button
                  type="button"
                  aria-disabled={togglingMark === 'season-watched' || undefined}
                  onClick={() => handleBulkWatched(!activeSeasonAllWatched, activeSeason.season_number)}
                  // The phone shows only the icon; otherwise this is the text on the button.
                  aria-label={seasonAction}
                  title={seasonAction}
                  className={`${BAR_PILL} aria-disabled:opacity-50 max-sm:order-2 max-sm:w-10 max-sm:px-0 max-sm:justify-center ${seasonWatched > 0 ? '' : 'max-sm:ml-auto'}`}
                >
                  <CheckCheck className="w-4 h-4" aria-hidden="true" />
                  <span className="hidden sm:inline">{seasonAction}</span>
                </button>
              </>
            )
          }
        >
          {activeTab === 'episodes' &&
            (loading || !detail ? (
              <div aria-busy="true" aria-label="Loading episodes" className={EPISODE_GRID}>
                {Array.from({ length: 4 }, (_, i) => (
                  <EpisodeCardSkeleton key={i} />
                ))}
              </div>
            ) : (
              <>
              {seasonError && seasonError.season === activeSeason?.season_number && (
                <p role="alert" className="mb-4 max-sm:mb-5 text-sm font-medium text-danger">
                  {seasonError.message}
                </p>
              )}
              <div className={EPISODE_GRID}>
                {activeSeason?.episodes.map(({ item: ep, progress }) => {
                  const isNext = detail.next_up?.id === ep.id;
                  const resuming = Boolean(progress && progress.position_ms > 0 && !progress.completed);
                  return (
                    <EpisodeCard
                      key={ep.id}
                      ep={ep}
                      progress={progress}
                      tag={isNext ? (resuming ? 'Continue' : 'Up next') : undefined}
                      onPlay={() => onPlayEpisode(ep)}
                      onOpen={() => onSelectEpisode(ep)}
                      onToggleWatched={() => void handleToggleWatched(ep, progress)}
                      toggling={togglingIds.has(ep.id)}
                      error={episodeErrors[ep.id]}
                    />
                  );
                })}
              </div>
              </>
            ))}

          {activeTab === 'cast' && <CastPanel cast={cast} onDiscover={onDiscover} />}

          {activeTab === 'similar' && (
            <SimilarPanel
              items={similarItems}
              series={similarSeries}
              onSelectItem={onSelectEpisode}
              onSelectSeries={onSelectSeries}
            />
          )}

          {activeTab === 'details' && (
            <div className="grid gap-x-16 gap-y-12 lg:grid-cols-[minmax(0,1fr)_minmax(0,24rem)]">
              <div className="space-y-10 min-w-0">
                {(detail?.tagline || longOverview) && (
                  <DetailBlock title="About">
                    {detail?.tagline && <p className="text-xl font-semibold tracking-[-0.015em] text-ink">{detail.tagline}</p>}
                    {longOverview && (
                      <p className="text-[15px] leading-relaxed text-ink-secondary max-w-[68ch]">{detail?.overview}</p>
                    )}
                  </DetailBlock>
                )}
                <FactList
                  facts={[
                    {
                      label: 'Episodes',
                      value: episodeCount > 0 && (watchedCount > 0 ? `${episodeCount} · ${watchedCount} watched` : episodeCount),
                    },
                    {
                      label: studios.length === 1 ? 'Studio' : 'Studios',
                      value: studios.length > 0 && <DiscoverLinks names={studios} kind="studio" onDiscover={onDiscover} />,
                    },
                    {
                      label: 'Genres',
                      value: genres.length > 0 && <DiscoverLinks names={genres} kind="genre" onDiscover={onDiscover} />,
                    },
                  ]}
                />
              </div>

              <div className="space-y-10 min-w-0">
                {rememberedTracks && (
                  <DetailBlock title="Remembered tracks">
                    <p className="text-[15px] text-ink-secondary">
                      {rememberedTracks}. New episodes start with these.
                    </p>
                    <button type="button" disabled={clearingTrackPref} onClick={handleResetTrackPref} className={SOFT_CHIP}>
                      <RotateCcw className="w-4 h-4 text-ink-secondary" aria-hidden="true" />
                      Forget these tracks
                    </button>
                    {trackPrefError && (
                      <p role="alert" className="text-sm font-medium text-danger">
                        {trackPrefError}
                      </p>
                    )}
                  </DetailBlock>
                )}
                {(detail?.imdb_id || detail?.tmdb_id) && (
                  <DetailBlock title="Elsewhere">
                    <div className="flex flex-wrap gap-2">
                      {detail?.imdb_id && <ExternalChip href={`https://www.imdb.com/title/${detail.imdb_id}/`} label="IMDb" />}
                      {detail?.tmdb_id && <ExternalChip href={`https://www.themoviedb.org/tv/${detail.tmdb_id}`} label="TMDB" />}
                    </div>
                  </DetailBlock>
                )}
              </div>
            </div>
          )}
        </DetailTabs>
        )}
      </div>

      <ChunkErrorBoundary resetKey={`${libraryId}:${title}:${showRematch}:${showImages}`} compact>
        <Suspense fallback={null}>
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
        </Suspense>
      </ChunkErrorBoundary>

      {showEditor && isAdmin && detail && (
        <MetadataEditorModal
          eyebrow="Edit series metadata"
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
    </div>
  );
}
