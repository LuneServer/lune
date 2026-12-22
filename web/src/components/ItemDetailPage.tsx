import { lazy, Suspense, useEffect, useMemo, useState } from 'react';
import {
  ArrowLeft,
  Play,
  RotateCcw,
  Check,
  Subtitles,
  RefreshCw,
  Bookmark,
  BookmarkCheck,
  Heart,
  Search,
  Download,
  Link2,
  Info,
  ChevronLeft,
  ChevronRight,
  ChevronDown,
  Trash2,
  Pencil,
  ImageIcon,
  FolderKanban,
  Users,
  Loader2,
} from 'lucide-react';
import {
  api,
  ApiError,
  formatDuration,
  formatTimeLeft,
  formatResolution,
  type AudioTrack,
  type ChapterInfo,
  type DiscoverFilter,
  type ImageCandidate,
  type ImageLockField,
  type ItemEditableField,
  type ItemMetadataEdit,
  isImageLock,
  withCacheBust,
  type MediaItemDetail,
  type MediaItemSummary,
  type MetadataSearchResult,
  type PlaybackLaunchOptions,
  type SeriesDetail,
  type SeriesSummary,
  type SimilarMediaResponse,
} from '../lib/api';
import { formatEpisodeCode } from '../lib/episodeFormat';
import { actionErrorMessage, formatServerError, watchedErrorMessage } from '../lib/errorMessage';
import { dedupeInFlight, getCacheEpoch, viewCache } from '../lib/cache';
import { prefetchPlayer } from '../lib/prefetch';
import { ChunkErrorBoundary } from './ChunkErrorBoundary';
import { isEpisodeItem, useActiveRatingSources } from '../lib/ratingSources';
import { RatingBadges, hasVisibleRating } from './RatingBadges';
import { formatHDRLabel } from '../lib/hdr';
import { copyText } from '../lib/clipboard';
import {
  MetadataEditorModal,
  castFieldValue,
  parseCastField,
  parseListField,
  type MetadataFieldDef,
} from './MetadataEditorModal';

const IdentifyModal = lazy(() => import('./IdentifyModal').then((m) => ({ default: m.IdentifyModal })));
const MediaInfoModal = lazy(() => import('./MediaInfoModal').then((m) => ({ default: m.MediaInfoModal })));
const ImageEditorModal = lazy(() => import('./ImageEditorModal').then((m) => ({ default: m.ImageEditorModal })));
const SubtitleManagerModal = lazy(() =>
  import('./SubtitleManagerModal').then((m) => ({ default: m.SubtitleManagerModal })),
);
import { MetaLine } from './MetaLine';
import { Ambient } from './detail/Ambient';
import {
  ACTION_LABEL,
  ACTION_PILL,
  ACTION_ROW,
  DetailHero,
  DetailHeroSkeleton,
  GLASS_CHIP,
  HeroSynopsis,
  MetaBox,
  PHONE_HIDDEN_META,
  PRIMARY_PILL,
  PillProgress,
  TitleUnavailable,
  heroTitleClass,
} from './detail/DetailHero';
import { DetailMenu, MenuGroup, MenuItem } from './detail/DetailMenu';
import { BAR_PILL, DetailTabs, type DetailTab } from './detail/DetailTabs';
import { EPISODE_GRID, EpisodeCard } from './detail/EpisodeCard';
import {
  CastPanel,
  DetailBlock,
  ExternalChip,
  FactList,
  DiscoverLinks,
  SOFT_CHIP,
  SimilarPanel,
} from './detail/DetailPanels';
import { LoadError } from './library/GridPage';

const ITEM_EDITOR_FIELDS: MetadataFieldDef<ItemEditableField>[] = [
  { key: 'title', label: 'Title', kind: 'text' },
  { key: 'sort_title', label: 'Sort title', kind: 'text', placeholder: 'Derived from the title' },
  { key: 'original_title', label: 'Original title', kind: 'text' },
  { key: 'edition', label: 'Edition', kind: 'text', placeholder: "e.g. Director's Cut, Extended, IMAX" },
  { key: 'year', label: 'Year', kind: 'year' },
  { key: 'release_date', label: 'Release date', kind: 'date', placeholder: 'YYYY-MM-DD' },
  { key: 'content_rating', label: 'Content rating', kind: 'text', placeholder: 'e.g. PG-13' },
  { key: 'rating', label: 'Rating (0–10)', kind: 'rating' },
  { key: 'tagline', label: 'Tagline', kind: 'text' },
  { key: 'overview', label: 'Overview', kind: 'textarea' },
  { key: 'genres', label: 'Genres', kind: 'list' },
  { key: 'studios', label: 'Studios', kind: 'list' },
  { key: 'directors', label: 'Directors', kind: 'list' },
  { key: 'writers', label: 'Writers', kind: 'list' },
  { key: 'cast', label: 'Cast', kind: 'cast' },
];

function itemEditorValues(d: MediaItemDetail): Record<ItemEditableField, string> {
  return {
    title: d.title ?? '',
    sort_title: d.sort_title ?? '',
    original_title: d.original_title ?? '',
    edition: d.edition ?? '',
    year: d.year ? String(d.year) : '',
    release_date: d.release_date ?? '',
    content_rating: d.content_rating ?? '',
    rating: d.rating ? String(d.rating) : '',
    tagline: d.tagline ?? '',
    overview: d.overview ?? '',
    genres: d.genres.join(', '),
    studios: d.studios.join(', '),
    directors: d.directors.join(', '),
    writers: d.writers.join(', '),
    cast: castFieldValue(d.cast),
  };
}

/** Turns the editor's changed text values into an API edit (empty numbers clear them). */
function itemEditFromChanges(changed: Partial<Record<ItemEditableField, string>>): ItemMetadataEdit {
  const edit: ItemMetadataEdit = {};
  for (const [key, raw] of Object.entries(changed) as [ItemEditableField, string][]) {
    const v = raw.trim();
    switch (key) {
      case 'year':
        edit.year = v ? Number(v) : 0;
        break;
      case 'rating':
        edit.rating = v ? Number(v) : 0;
        break;
      case 'genres':
      case 'studios':
      case 'directors':
      case 'writers':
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
  itemId: string;
  initialItem?: MediaItemSummary;
  isAdmin?: boolean;
  collectionsEnabled?: boolean;
  refreshKey?: number;
  backLabel: string;
  onBack: () => void;
  onGoHome?: () => void;
  onPlay: (item: MediaItemSummary, opts?: PlaybackLaunchOptions) => void;
  /** Opens a Watch Together room for this item and takes you to its lobby (absent when off). */
  onWatchTogether?: (item: MediaItemSummary, opts: PlaybackLaunchOptions) => Promise<void>;
  onSelectItem: (item: MediaItemSummary) => void;
  onSelectSeries: (libraryId: string, title: string, initialSeries?: SeriesSummary) => void;
  onSelectCollection?: (collectionId: string) => void;
  onDiscover: (filter: DiscoverFilter) => void;
  onMetadataUpdated: () => void;
}

const LANG_NAMES: Record<string, string> = {
  en: 'English',
  ja: 'Japanese',
  fr: 'French',
  es: 'Spanish',
  de: 'German',
  it: 'Italian',
  ko: 'Korean',
  pt: 'Portuguese',
  zh: 'Chinese',
  ru: 'Russian',
  ar: 'Arabic',
  und: 'Unknown',
};

function formatAudioTrackLabel(tr: AudioTrack): string {
  const lang = LANG_NAMES[(tr.language ?? '').toLowerCase()] || (tr.language ? tr.language.toUpperCase() : 'Track');
  const layout =
    tr.channel_layout ||
    (tr.channels === 2 ? 'Stereo' : tr.channels === 6 ? '5.1' : tr.channels === 8 ? '7.1' : tr.channels ? `${tr.channels}ch` : '');
  const parts = [lang, tr.codec.toUpperCase(), layout].filter(Boolean);
  if (tr.title && !tr.title.toLowerCase().includes(lang.toLowerCase())) {
    parts.push(tr.title);
  }
  if (tr.default) parts.push('Default');
  return parts.join(' · ');
}

function formatReleaseDate(raw?: string): string {
  if (!raw) return '';
  const m = raw.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return raw;
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  if (Number.isNaN(d.getTime())) return raw;
  return d.toLocaleDateString(undefined, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    timeZone: 'UTC',
  });
}

function formatChapterTimecode(ms: number): string {
  const totalSec = Math.max(0, Math.floor((ms || 0) / 1000));
  const h = Math.floor(totalSec / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const s = totalSec % 60;
  if (h > 0) {
    return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  }
  return `${m}:${String(s).padStart(2, '0')}`;
}

function formatChapterKindBadge(kind: ChapterInfo['kind']): string | null {
  switch (kind) {
    case 'intro':
      return 'OP';
    case 'outro':
      return 'ED';
    case 'recap':
      return 'RECAP';
    case 'preview':
      return 'PREVIEW';
    default:
      return null;
  }
}

function ChapterCard({
  chapter,
  bustSuffix,
  onSelect,
}: {
  chapter: ChapterInfo;
  bustSuffix: string;
  onSelect: () => void;
}) {
  const [imgError, setImgError] = useState(false);
  // Server still URLs already carry ?v=<mtime>; join any extra bust param with '&'.
  const src = chapter.thumbnail_url
    ? `${chapter.thumbnail_url}${bustSuffix && chapter.thumbnail_url.includes('?') ? bustSuffix.replace('?', '&') : bustSuffix}`
    : '';
  const showImage = Boolean(src) && !imgError;
  const timecode = formatChapterTimecode(chapter.start_ms);
  const kindBadge = formatChapterKindBadge(chapter.kind);
  const title = chapter.title || `Chapter ${chapter.index + 1}`;

  useEffect(() => {
    setImgError(false);
  }, [src]);

  return (
    <button
      type="button"
      onClick={onSelect}
      className="group min-w-0 text-left cursor-pointer rounded-[18px] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink/60 focus-visible:ring-offset-2 focus-visible:ring-offset-canvas"
    >
      <div className="relative aspect-video w-full rounded-[18px] overflow-hidden bg-tone/[0.06] shadow-[0_14px_30px_-14px_rgba(0,0,0,0.5)]">
        {showImage ? (
          <img
            src={src}
            alt=""
            loading="lazy"
            decoding="async"
            onError={() => setImgError(true)}
            className="w-full h-full object-cover transition-transform duration-300 group-hover:scale-[1.03] motion-reduce:transition-none motion-reduce:group-hover:scale-100"
          />
        ) : (
          <div className="w-full h-full grid place-items-center text-ink-secondary">
            <Play className="w-5 h-5 fill-current opacity-60 group-hover:opacity-100 transition-opacity" aria-hidden="true" />
          </div>
        )}
        {kindBadge && (
          <span data-theme="dark" className="lune-glass absolute top-2.5 left-2.5 px-2 py-0.5 rounded-full text-[11px] font-semibold tracking-wide text-ink">
            {kindBadge}
          </span>
        )}
      </div>
      <div className="mt-2.5 flex items-baseline gap-2 min-w-0">
        <span className="text-sm font-semibold text-ink truncate group-hover:underline underline-offset-4 decoration-1">{title}</span>
        <span className="ml-auto text-[13px] tabular-nums text-ink-muted shrink-0">{timecode}</span>
      </div>
    </button>
  );
}

/** Previous / Next episode: in the hero's top row, or on phones beside the season's name. */
function EpisodeStepper({
  prev,
  next,
  onSelect,
  className = '',
}: {
  prev: MediaItemSummary | null;
  next: MediaItemSummary | null;
  onSelect: (item: MediaItemSummary) => void;
  className?: string;
}) {
  return (
    <div className={`flex items-center gap-2 ${className}`}>
      {prev && (
        <button
          type="button"
          onClick={() => onSelect(prev)}
          title={`Previous: ${prev.title}`}
          aria-label={`Previous episode: ${prev.title}`}
          className={GLASS_CHIP}
        >
          <ChevronLeft className="w-4 h-4" aria-hidden="true" />
          <span className="hidden md:inline">Previous</span>
        </button>
      )}
      {next && (
        <button
          type="button"
          onClick={() => onSelect(next)}
          title={`Next: ${next.title}`}
          aria-label={`Next episode: ${next.title}`}
          className={GLASS_CHIP}
        >
          <span className="hidden md:inline">Next</span>
          <ChevronRight className="w-4 h-4" aria-hidden="true" />
        </button>
      )}
    </div>
  );
}

export function ItemDetailPage({
  itemId,
  initialItem,
  isAdmin = false,
  collectionsEnabled = false,
  refreshKey = 0,
  backLabel,
  onBack,
  onGoHome,
  onPlay,
  onWatchTogether,
  onSelectItem,
  onSelectSeries,
  onSelectCollection,
  onDiscover,
  onMetadataUpdated,
}: Props) {
  const cachedDetail = viewCache.getItemDetail(itemId) ?? null;
  const activeRatingSources = useActiveRatingSources();
  const [detail, setDetail] = useState<MediaItemDetail | null>(cachedDetail);
  const [seriesDetail, setSeriesDetail] = useState<SeriesDetail | null>(() => {
    const libId = cachedDetail?.library_id || initialItem?.library_id || '';
    const sTitle = cachedDetail?.series_title || initialItem?.series_title || '';
    return libId && sTitle ? viewCache.getSeriesDetail(libId, sTitle) ?? null : null;
  });
  const [similar, setSimilar] = useState<SimilarMediaResponse | null>(
    () => viewCache.getItemSimilar(itemId) ?? null,
  );
  const [loading, setLoading] = useState(!cachedDetail && !initialItem);
  const [error, setError] = useState('');
  // Why the title couldn't be fetched: the server says it is gone (or off limits), or anything else, worth a retry.
  const [loadFailure, setLoadFailure] = useState<'missing' | 'failed' | null>(null);
  const [missingMessage, setMissingMessage] = useState('');
  const [attempt, setAttempt] = useState(0);
  // Settled either way, so an episode's hero knows whether its series has wide artwork to offer.
  const [seriesSettled, setSeriesSettled] = useState(false);

  // Pre-play track selections
  const [selectedAudioIdx, setSelectedAudioIdx] = useState<number | undefined>(
    () => cachedDetail?.selected_audio_index ?? cachedDetail?.audio_tracks?.[0]?.index,
  );
  const [selectedSubIdx, setSelectedSubIdx] = useState<number | null>(() =>
    cachedDetail?.selected_subtitle_index !== undefined ? cachedDetail.selected_subtitle_index : null,
  );

  // Menus & modals
  const [showMoreMenu, setShowMoreMenu] = useState(false);
  const [showMediaInfo, setShowMediaInfo] = useState(false);
  const [showRematch, setShowRematch] = useState(false);
  const [showEditor, setShowEditor] = useState(false);
  const [showImages, setShowImages] = useState(false);
  const [showSubtitles, setShowSubtitles] = useState(false);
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
  const [copiedStreamURL, setCopiedStreamURL] = useState(false);
  const [tab, setTab] = useState('');
  const [showTracks, setShowTracks] = useState(false);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [artBust, setArtBust] = useState(0);
  // The art the hero actually shows (after any load failures), so the ambient wash matches it.
  const [heroArt, setHeroArt] = useState<string | undefined>();

  const [refreshing, setRefreshing] = useState(false);
  const [togglingMark, setTogglingMark] = useState<'watchlist' | 'favorite' | 'watched' | null>(null);

  useEffect(() => {
    const cached = viewCache.getItemDetail(itemId) ?? null;
    const cachedSim = viewCache.getItemSimilar(itemId) ?? null;
    const libId = cached?.library_id || initialItem?.library_id || '';
    const sTitle = cached?.series_title || initialItem?.series_title || '';
    setDetail(cached);
    setSeriesDetail(libId && sTitle ? viewCache.getSeriesDetail(libId, sTitle) ?? null : null);
    setSimilar(cachedSim);
    setLoading(!cached && !initialItem);
    setError('');
    if (cached) {
      setSelectedAudioIdx(cached.selected_audio_index ?? cached.audio_tracks?.[0]?.index);
      setSelectedSubIdx(
        cached.selected_subtitle_index !== undefined ? cached.selected_subtitle_index : null,
      );
    }
    setShowMoreMenu(false);
    setShowMediaInfo(false);
    setShowRematch(false);
    setCopiedStreamURL(false);
  }, [itemId, initialItem]);

  useEffect(() => {
    const controller = new AbortController();
    let active = true;
    const force = refreshKey > 0;
    const epoch = getCacheEpoch();
    setLoadFailure(null);

    if (!force && viewCache.isItemDetailFresh(itemId)) {
      setLoading(false);
    } else {
      const req = force
        ? api.getItem(itemId, controller.signal)
        : dedupeInFlight(`item:${itemId}`, () => api.getItem(itemId));
      req
        .then((d) => {
          if (!active) return;
          viewCache.setItemDetail(itemId, d, epoch);
          setDetail(d);
          setSelectedAudioIdx(d.selected_audio_index ?? d.audio_tracks?.[0]?.index);
          setSelectedSubIdx(
            d.selected_subtitle_index !== undefined ? d.selected_subtitle_index : null,
          );
        })
        .catch((err) => {
          if (!active || controller.signal.aborted) return;
          const missing = err instanceof ApiError && (err.status === 404 || err.status === 403);
          setLoadFailure(missing ? 'missing' : 'failed');
          if (missing) setMissingMessage(formatServerError(err, ''));
        })
        .finally(() => {
          if (active) setLoading(false);
        });
    }

    if (force || !viewCache.isItemSimilarFresh(itemId)) {
      const simReq = force
        ? api.getSimilarItems(itemId, 12, controller.signal)
        : dedupeInFlight(`similar:${itemId}`, () => api.getSimilarItems(itemId, 12));
      simReq
        .then((res) => {
          if (!active) return;
          viewCache.setItemSimilar(itemId, res, epoch);
          setSimilar(res);
        })
        .catch(() => {});
    }

    return () => {
      active = false;
      controller.abort();
    };
  }, [itemId, refreshKey, attempt]);

  // For episode pages, fetch sibling episodes in the same season for Prev/Next & "More from Season X"
  const activeSeriesTitle = detail?.series_title || initialItem?.series_title || '';
  const activeLibraryId = detail?.library_id || initialItem?.library_id || '';
  useEffect(() => {
    if (!activeSeriesTitle || !activeLibraryId) {
      setSeriesDetail(null);
      return;
    }
    const cached = viewCache.getSeriesDetail(activeLibraryId, activeSeriesTitle);
    if (cached) {
      setSeriesDetail(cached);
    }
    if (refreshKey === 0 && viewCache.isSeriesDetailFresh(activeLibraryId, activeSeriesTitle)) {
      return;
    }
    const controller = new AbortController();
    let active = true;
    const epoch = getCacheEpoch();
    api
      .getSeriesDetail(activeLibraryId, activeSeriesTitle, controller.signal)
      .then((sd) => {
        if (!active) return;
        viewCache.setSeriesDetail(activeLibraryId, activeSeriesTitle, sd, epoch);
        setSeriesDetail(sd);
      })
      .catch(() => {})
      .finally(() => {
        if (active) setSeriesSettled(true);
      });
    return () => {
      active = false;
      controller.abort();
    };
  }, [activeLibraryId, activeSeriesTitle, refreshKey, attempt]);

  const { currentSeason, prevEpisode, nextEpisode } = useMemo(() => {
    if (!seriesDetail) {
      return { currentSeason: null, prevEpisode: null, nextEpisode: null };
    }
    const flat = seriesDetail.seasons.flatMap((s) => s.episodes);
    const idx = flat.findIndex((e) => e.item.id === itemId);
    const prev = idx > 0 ? flat[idx - 1].item : null;
    const next = idx >= 0 && idx < flat.length - 1 ? flat[idx + 1].item : null;
    const season =
      seriesDetail.seasons.find((s) => s.episodes.some((e) => e.item.id === itemId)) ?? null;
    return { currentSeason: season, prevEpisode: prev, nextEpisode: next };
  }, [seriesDetail, itemId]);

  async function handleQuickRefresh() {
    setShowMoreMenu(false);
    setRefreshing(true);
    setError('');
    try {
      const updated = await api.refreshItem(itemId, {});
      viewCache.setItemDetail(itemId, updated);
      setDetail(updated);
      setArtBust(Date.now());
      onMetadataUpdated();
    } catch (err) {
      setError(actionErrorMessage('Couldn’t refresh the metadata.', err));
    } finally {
      setRefreshing(false);
    }
  }

  function applyUpdatedDetail(updated: MediaItemDetail) {
    viewCache.setItemDetail(itemId, updated);
    setDetail(updated);
    setArtBust(Date.now());
    onMetadataUpdated();
  }

  const imageHandlers = {
    loadOptions: () => api.listItemImages(itemId),
    onChoose: async (kind: ImageLockField, c: ImageCandidate) =>
      applyUpdatedDetail(await api.chooseItemImage(itemId, kind, c.file_path)),
    onUpload: async (kind: ImageLockField, file: File) =>
      applyUpdatedDetail(await api.uploadItemImage(itemId, kind, file)),
    onReset: async (kind: ImageLockField) => applyUpdatedDetail(await api.resetItemImage(itemId, kind)),
  };

  async function handleSaveMetadata(
    changed: Partial<Record<ItemEditableField, string>>,
    locked: ItemEditableField[],
  ) {
    const updated = await api.updateItemMetadata(itemId, {
      ...itemEditFromChanges(changed),
      locked_fields: locked,
    });
    viewCache.setItemDetail(itemId, updated);
    setDetail(updated);
    onMetadataUpdated();
  }

  async function handleSelectIdentifyCandidate(candidate: MetadataSearchResult) {
    setRefreshing(true);
    setError('');
    try {
      const updated = await api.refreshItem(itemId, {
        title: candidate.title,
        year: candidate.year,
        tmdb_id: candidate.tmdb_id,
      });
      viewCache.setItemDetail(itemId, updated);
      setDetail(updated);
      setArtBust(Date.now());
      onMetadataUpdated();
    } finally {
      setRefreshing(false);
    }
  }

  async function toggleWatchlist() {
    if (!detail || togglingMark) return;
    setTogglingMark('watchlist');
    try {
      const next = detail.in_watchlist
        ? (await api.removeFromWatchlist(detail.id), { ...detail, in_watchlist: false })
        : (await api.addToWatchlist(detail.id), { ...detail, in_watchlist: true });
      viewCache.setItemDetail(detail.id, next);
      setDetail(next);
      onMetadataUpdated();
    } catch (err) {
      setError(
        actionErrorMessage(
          detail.in_watchlist ? 'Couldn’t remove this from your watchlist.' : 'Couldn’t add this to your watchlist.',
          err,
        ),
      );
    } finally {
      setTogglingMark(null);
    }
  }

  async function toggleFavorite() {
    if (!detail || togglingMark) return;
    setTogglingMark('favorite');
    try {
      const next = detail.is_favorite
        ? (await api.removeFromFavorites(detail.id), { ...detail, is_favorite: false })
        : (await api.addToFavorites(detail.id), { ...detail, is_favorite: true });
      viewCache.setItemDetail(detail.id, next);
      setDetail(next);
      onMetadataUpdated();
    } catch (err) {
      setError(
        actionErrorMessage(
          detail.is_favorite ? 'Couldn’t remove this from your favourites.' : 'Couldn’t add this to your favourites.',
          err,
        ),
      );
    } finally {
      setTogglingMark(null);
    }
  }

  async function toggleWatched() {
    if (!detail || togglingMark) return;
    setTogglingMark('watched');
    setShowMoreMenu(false);
    setError('');
    const currentlyWatched = Boolean(detail.progress?.completed);
    try {
      let next: MediaItemDetail;
      if (currentlyWatched) {
        await api.clearProgress(detail.id);
        next = { ...detail, progress: undefined };
      } else {
        const prog = await api.updateProgress(detail.id, detail.duration_ms || 1, true);
        next = { ...detail, progress: prog, in_watchlist: false };
      }
      viewCache.setItemDetail(detail.id, next);
      setDetail(next);
      onMetadataUpdated();
    } catch (err) {
      setError(watchedErrorMessage('this', !currentlyWatched, err));
    } finally {
      setTogglingMark(null);
    }
  }

  async function handleClearResume() {
    if (!detail) return;
    setShowMoreMenu(false);
    try {
      await api.clearProgress(detail.id);
      const next = { ...detail, progress: undefined };
      viewCache.setItemDetail(detail.id, next);
      setDetail(next);
      onMetadataUpdated();
    } catch (err) {
      setError(actionErrorMessage('Couldn’t reset your watch progress.', err));
    }
  }

  async function handleDownloadOriginal() {
    if (!detail || busyAction) return;
    setBusyAction('download');
    setShowMoreMenu(false);
    try {
      const link = await api.createDirectLink(detail.id);
      const a = document.createElement('a');
      a.href = link.download_url;
      a.download = link.filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
    } catch (err) {
      setError(actionErrorMessage('Couldn’t start the download.', err));
    } finally {
      setBusyAction(null);
    }
  }

  async function handleCopyStreamURL() {
    if (!detail || busyAction) return;
    setBusyAction('copy');
    try {
      const link = await api.createDirectLink(detail.id);
      const fullURL = new URL(link.stream_url, window.location.origin).toString();
      if (!(await copyText(fullURL))) throw new Error('Your browser blocked it');
      setCopiedStreamURL(true);
      window.setTimeout(() => {
        setCopiedStreamURL(false);
        setShowMoreMenu(false);
      }, 1200);
    } catch (err) {
      // The menu stays open while copying; close it so the message isn't behind it.
      setShowMoreMenu(false);
      setError(actionErrorMessage('Couldn’t copy the stream URL.', err));
    } finally {
      setBusyAction(null);
    }
  }

  function launchOptions(startOverrideMS?: number): PlaybackLaunchOptions {
    const selectedSub =
      selectedSubIdx !== null
        ? (detail?.subtitles ?? []).find((s) => s.index === selectedSubIdx)
        : undefined;
    const burnStreamIdx =
      selectedSub?.requires_burn_in && selectedSub.stream_index !== undefined
        ? selectedSub.stream_index
        : undefined;
    return {
      ...(selectedAudioIdx !== undefined ? { audioStreamIndex: selectedAudioIdx } : {}),
      subtitleIndex: selectedSubIdx,
      ...(burnStreamIdx !== undefined ? { burnSubtitleStreamIndex: burnStreamIdx } : {}),
      ...(startOverrideMS !== undefined ? { startPositionMS: startOverrideMS } : {}),
    };
  }

  function launchPlayback(startOverrideMS?: number) {
    if (!activeItem) return;
    onPlay(activeItem, launchOptions(startOverrideMS));
  }

  const [togetherBusy, setTogetherBusy] = useState(false);
  async function launchTogether(startMS: number) {
    if (!activeItem || !onWatchTogether) return;
    setTogetherBusy(true);
    setError('');
    try {
      await onWatchTogether(activeItem, launchOptions(startMS));
    } catch (e) {
      setError(actionErrorMessage('Couldn’t start Watch Together.', e));
      setTogetherBusy(false);
    }
  }

  const activeItem = detail ?? initialItem;

  if (loading && !activeItem) {
    return <DetailHeroSkeleton backLabel={backLabel} onBack={onBack} />;
  }

  if (loadFailure === 'missing' || (!activeItem && loadFailure !== 'failed')) {
    return <TitleUnavailable backLabel={backLabel} onBack={onBack} message={missingMessage} onGoHome={onGoHome} />;
  }

  if (!activeItem) {
    return (
      <div className="px-4 sm:px-6 lg:px-12 py-6">
        <button type="button" onClick={onBack} className={`${BAR_PILL} max-md:hidden`}>
          <ArrowLeft className="w-4 h-4" aria-hidden="true" />
          {backLabel}
        </button>
        <LoadError
          title="Couldn’t load this title"
          onRetry={() => {
            setLoading(true);
            setAttempt((n) => n + 1);
          }}
        />
      </div>
    );
  }

  const progress = detail?.progress;
  const isWatched = Boolean(progress?.completed);
  const hasResume = Boolean(
    progress && !progress.completed && progress.position_ms > 5_000 && activeItem.duration_ms > 0,
  );
  const remainingMS = hasResume && progress ? Math.max(0, activeItem.duration_ms - progress.position_ms) : activeItem.duration_ms;
  const progressPct =
    hasResume && progress && activeItem.duration_ms > 0
      ? Math.min(100, Math.round((progress.position_ms / activeItem.duration_ms) * 100))
      : 0;

  const endsAt =
    remainingMS > 0
      ? new Date(Date.now() + remainingMS).toLocaleTimeString([], {
          hour: '2-digit',
          minute: '2-digit',
        })
      : '';

  const isEpisode = activeItem.kind === 'episode';
  const formattedRelease = formatReleaseDate(detail?.release_date);
  const directors = detail?.directors ?? [];
  const writers = detail?.writers ?? [];
  const studios = detail?.studios ?? [];
  const genres = detail?.genres ?? [];
  const cast = detail?.cast ?? [];
  const chapters = detail?.chapters ?? [];
  const audioTracks = detail?.audio_tracks ?? [];
  const subtitleTracks = detail?.subtitles ?? [];
  const tmdbURL = detail?.tmdb_id
    ? isEpisode
      ? `https://www.themoviedb.org/tv/${detail.tmdb_id}`
      : `https://www.themoviedb.org/movie/${detail.tmdb_id}`
    : '';
  const imdbURL = detail?.imdb_id ? `https://www.imdb.com/title/${detail.imdb_id}/` : '';

  const resLabel = formatResolution(activeItem.video_width, activeItem.video_height, true);
  const hdrLabel = formatHDRLabel(activeItem.video_hdr);

  const similarItems = similar?.items ?? [];
  const similarSeries = similar?.series ?? [];
  const hasSimilar = similarItems.length > 0 || similarSeries.length > 0;

  const bustSuffix = artBust ? `?v=${artBust}` : '';
  const posterSrc = activeItem.poster_url ? withCacheBust(activeItem.poster_url, artBust) : '';
  const backdropSrc = activeItem.backdrop_url ? withCacheBust(activeItem.backdrop_url, artBust) : '';

  const seasonEpisodes = currentSeason?.episodes ?? [];
  const seasonName = currentSeason
    ? currentSeason.season_number === 0
      ? 'Specials'
      : `Season ${currentSeason.season_number}`
    : '';
  const episodeCode = formatEpisodeCode(activeItem);

  // The hero shows three lines of synopsis; Details repeats it only when that cut it short.
  const longOverview = (activeItem.overview?.length ?? 0) > 240;

  const tabs: DetailTab[] = [];
  if (isEpisode && seasonEpisodes.length > 1) tabs.push({ id: 'episodes', label: 'Episodes' });
  if (cast.length > 0 || directors.length > 0 || writers.length > 0) tabs.push({ id: 'cast', label: 'Cast & crew', shortLabel: 'Cast' });
  if (hasSimilar) tabs.push({ id: 'similar', label: 'More like this', shortLabel: 'Similar' });
  if (chapters.length > 0) tabs.push({ id: 'chapters', label: 'Chapters', count: chapters.length });
  tabs.push({ id: 'details', label: 'Details' });
  const activeTab = tabs.some((t) => t.id === tab) ? tab : tabs[0].id;

  const lockedMeta = detail?.locked_fields?.filter((f) => !isImageLock(f)).length ?? 0;
  const lockedImages = detail?.locked_fields?.filter(isImageLock).length ?? 0;
  const closeMenuThen = (fn: () => void) => () => {
    setShowMoreMenu(false);
    fn();
  };

  const seasonLink = activeTab === 'episodes' && seriesDetail && (
    <button
      type="button"
      onClick={() => onSelectSeries(seriesDetail.library_id, seriesDetail.title)}
      className={BAR_PILL}
    >
      {seasonName}
      <span className="text-ink-muted font-medium">· All seasons</span>
      <ChevronRight className="w-4 h-4 text-ink-muted" aria-hidden="true" />
    </button>
  );
  // A season of one has no Episodes tab, so there the arrows show on every tab.
  const phoneStepper = (activeTab === 'episodes' || tabs[0].id !== 'episodes') && (prevEpisode || nextEpisode) && (
    <EpisodeStepper className="md:hidden ml-auto" prev={prevEpisode} next={nextEpisode} onSelect={onSelectItem} />
  );

  const hasTrackChoice = Boolean(detail && ((detail.versions?.length ?? 0) > 1 || audioTracks.length > 1 || subtitleTracks.length > 0));
  const trackSelectClass =
    'appearance-none w-full h-10 rounded-[12px] bg-tone/[0.08] hover:bg-tone/[0.13] pl-3 pr-9 text-base sm:text-sm text-ink tabular-nums truncate transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55 [&>option]:bg-surface [&>option]:text-ink';

  return (
    <div className="relative">
      <Ambient
        src={[
          heroArt,
          backdropSrc,
          isEpisode ? seriesDetail?.backdrop_url : undefined,
          posterSrc,
          isEpisode ? seriesDetail?.poster_url : undefined,
        ]}
      />

      <DetailHero
        art={[
          backdropSrc,
          isEpisode ? seriesDetail?.backdrop_url : undefined,
        ]}
        posters={
          (detail || loadFailure) && (!isEpisode || !activeSeriesTitle || seriesDetail || seriesSettled)
            ? [posterSrc, isEpisode ? seriesDetail?.poster_url : undefined]
            : undefined
        }
        backLabel={backLabel}
        onBack={onBack}
        onArtChange={setHeroArt}
        topRight={
          (prevEpisode || nextEpisode) && (
            <EpisodeStepper prev={prevEpisode} next={nextEpisode} onSelect={onSelectItem} />
          )
        }
      >
        <div>
          <h1 className={heroTitleClass(activeItem.title)}>{activeItem.title}</h1>
          {activeItem.original_title && activeItem.original_title !== activeItem.title && (
            <div className="mt-1 text-sm text-white/70">{activeItem.original_title}</div>
          )}
        </div>

        <MetaLine
          className="text-[15px] tabular-nums text-white/80"
          items={[
            isEpisode && activeItem.series_title && (
              <button
                type="button"
                onClick={() => onSelectSeries(activeItem.library_id, activeItem.series_title!)}
                className="font-semibold text-ink hover:underline underline-offset-4 decoration-1 cursor-pointer"
              >
                {activeItem.series_title}
                {episodeCode && <span className="font-medium text-white/80"> {episodeCode}</span>}
              </button>
            ),
            hasVisibleRating(activeItem.rating, activeItem.external_ratings, activeRatingSources, {
              votes: activeItem.rating_votes,
              episode: isEpisodeItem(activeItem),
            }) && (
              <RatingBadges
                rating={activeItem.rating}
                externalRatings={activeItem.external_ratings}
                ratingVotes={activeItem.rating_votes}
                episode={isEpisodeItem(activeItem)}
                sources={activeRatingSources}
              />
            ),
            !isEpisode && activeItem.year && <span>{activeItem.year}</span>,
            !isEpisode && genres.length > 0 && (
              <span className={PHONE_HIDDEN_META}>
                <DiscoverLinks names={genres.slice(0, 2)} kind="genre" onDiscover={onDiscover} />
              </span>
            ),
            activeItem.duration_ms > 0 && <span>{formatDuration(activeItem.duration_ms)}</span>,
            endsAt && <span>Ends at {endsAt}</span>,
            detail?.content_rating && <MetaBox>{detail.content_rating}</MetaBox>,
            activeItem.edition && <MetaBox>{activeItem.edition}</MetaBox>,
          ]}
        />

        <HeroSynopsis text={activeItem.overview} />

        <div className={ACTION_ROW}>
          <button
            type="button"
            onPointerEnter={() => prefetchPlayer()}
            onFocus={() => prefetchPlayer()}
            onClick={() => launchPlayback()}
            className={PRIMARY_PILL}
          >
            <Play className="w-[17px] h-[17px] fill-current shrink-0" aria-hidden="true" />
            <span className="truncate">
              {hasResume ? 'Resume' : 'Play'}
              {hasResume && <span className="hidden sm:inline font-medium text-[#0c0d12]/60"> · {formatTimeLeft(remainingMS)}</span>}
            </span>
            <PillProgress pct={progressPct} />
          </button>

          {onWatchTogether && (
            <button
              type="button"
              disabled={togetherBusy}
              onClick={() => void launchTogether(hasResume && progress ? progress.position_ms : 0)}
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

          {detail && (
            <button
              type="button"
              disabled={togglingMark === 'watchlist'}
              onClick={toggleWatchlist}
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

          {hasTrackChoice && detail && (
            <DetailMenu
              open={showTracks}
              onOpenChange={setShowTracks}
              popup="dialog"
              label="Audio and subtitles"
              icon={<Subtitles className="w-[18px] h-[18px]" aria-hidden="true" />}
            >
              <div className="p-2.5 space-y-3.5">
                {detail.versions && detail.versions.length > 1 && (
                  <label className="block">
                    <span className="block mb-1.5 text-[13px] text-ink-muted">Version</span>
                    <span className="relative block">
                      <select
                        value={detail.id}
                        onChange={(e) => {
                          const target = detail.versions?.find((v) => v.id === e.target.value);
                          if (!target || target.id === detail.id) return;
                          onSelectItem({
                            ...activeItem,
                            id: target.id,
                            edition: target.edition,
                            version_label: target.version_label,
                            container: target.container ?? activeItem.container,
                            video_codec: target.video_codec ?? activeItem.video_codec,
                            video_width: target.video_width ?? activeItem.video_width,
                            video_height: target.video_height ?? activeItem.video_height,
                            video_hdr: target.video_hdr ?? activeItem.video_hdr,
                            audio_codec: target.audio_codec ?? activeItem.audio_codec,
                            audio_channels: target.audio_channels ?? activeItem.audio_channels,
                            duration_ms: target.duration_ms ?? activeItem.duration_ms,
                          });
                        }}
                        className={trackSelectClass}
                      >
                        {detail.versions.map((v) => (
                          <option key={v.id} value={v.id}>
                            {v.version_label || v.edition || formatResolution(v.video_width, v.video_height, true) || 'Default'}
                          </option>
                        ))}
                      </select>
                      <ChevronDown className="w-4 h-4 text-ink-muted pointer-events-none absolute right-3 top-1/2 -translate-y-1/2" aria-hidden="true" />
                    </span>
                  </label>
                )}
                {audioTracks.length > 1 && (
                  <label className="block">
                    <span className="block mb-1.5 text-[13px] text-ink-muted">Audio</span>
                    <span className="relative block">
                      <select
                        value={selectedAudioIdx ?? audioTracks[0].index}
                        onChange={(e) => {
                          const nextIdx = Number(e.target.value);
                          setSelectedAudioIdx(nextIdx);
                          if (detail?.kind === 'episode' && detail.series_title) {
                            const tr = audioTracks.find((t) => t.index === nextIdx);
                            if (tr) {
                              const libId = detail.library_id;
                              const sTitle = detail.series_title;
                              api
                                .setSeriesTrackPreference({
                                  library_id: libId,
                                  series_title: sTitle,
                                  audio_language: tr.language ?? '',
                                  audio_title: tr.title ?? '',
                                })
                                .then((pref) => {
                                  viewCache.setSeriesTrackPref(libId, sTitle, pref);
                                })
                                .catch(() => {
                                  viewCache.deleteSeriesTrackPref(libId, sTitle);
                                });
                            }
                          }
                        }}
                        className={trackSelectClass}
                      >
                        {audioTracks.map((tr) => (
                          <option key={tr.index} value={tr.index}>
                            {formatAudioTrackLabel(tr)}
                          </option>
                        ))}
                      </select>
                      <ChevronDown className="w-4 h-4 text-ink-muted pointer-events-none absolute right-3 top-1/2 -translate-y-1/2" aria-hidden="true" />
                    </span>
                  </label>
                )}
                {subtitleTracks.length > 0 && (
                  <label className="block">
                    <span className="block mb-1.5 text-[13px] text-ink-muted">Subtitles</span>
                    <span className="relative block">
                      <select
                        value={selectedSubIdx === null ? '' : String(selectedSubIdx)}
                        onChange={(e) => {
                          const nextIdx = e.target.value === '' ? null : Number(e.target.value);
                          setSelectedSubIdx(nextIdx);
                          if (detail?.kind === 'episode' && detail.series_title) {
                            const libId = detail.library_id;
                            const sTitle = detail.series_title;
                            if (nextIdx === null) {
                              api
                                .setSeriesTrackPreference({
                                  library_id: libId,
                                  series_title: sTitle,
                                  subtitle_mode: 'off',
                                })
                                .then((pref) => {
                                  viewCache.setSeriesTrackPref(libId, sTitle, pref);
                                })
                                .catch(() => {
                                  viewCache.deleteSeriesTrackPref(libId, sTitle);
                                });
                            } else {
                              const sub = subtitleTracks.find((s) => s.index === nextIdx);
                              if (sub) {
                                api
                                  .setSeriesTrackPreference({
                                    library_id: libId,
                                    series_title: sTitle,
                                    subtitle_mode: 'track',
                                    subtitle_language: sub.language ?? '',
                                    subtitle_title: sub.label ?? '',
                                    subtitle_forced: Boolean(sub.forced),
                                  })
                                  .then((pref) => {
                                    viewCache.setSeriesTrackPref(libId, sTitle, pref);
                                  })
                                  .catch(() => {
                                    viewCache.deleteSeriesTrackPref(libId, sTitle);
                                  });
                              }
                            }
                          }
                        }}
                        className={trackSelectClass}
                      >
                        <option value="">Subtitles off</option>
                        {subtitleTracks.map((sub) => (
                          <option key={sub.index} value={String(sub.index)}>
                            {sub.label}
                            {sub.requires_burn_in ? ' (burned in)' : ''}
                          </option>
                        ))}
                      </select>
                      <ChevronDown className="w-4 h-4 text-ink-muted pointer-events-none absolute right-3 top-1/2 -translate-y-1/2" aria-hidden="true" />
                    </span>
                  </label>
                )}
              </div>
            </DetailMenu>
          )}


          {detail && (
            <DetailMenu open={showMoreMenu} onOpenChange={setShowMoreMenu} busy={refreshing}>
              {hasResume && (
                <MenuGroup>
                  <MenuItem icon={<RotateCcw />} onSelect={closeMenuThen(() => launchPlayback(0))}>
                    Play from the beginning
                  </MenuItem>
                </MenuGroup>
              )}
              <MenuGroup>
                <MenuItem
                  icon={<Heart className={detail.is_favorite ? 'fill-current' : ''} />}
                  disabled={togglingMark === 'favorite'}
                  onSelect={closeMenuThen(() => void toggleFavorite())}
                >
                  {detail.is_favorite ? 'Remove from favourites' : 'Add to favourites'}
                </MenuItem>
                <MenuItem icon={<Check />} disabled={togglingMark === 'watched'} onSelect={() => void toggleWatched()}>
                  {isWatched ? 'Mark as unwatched' : 'Mark as watched'}
                </MenuItem>
                {hasResume && (
                  <MenuItem icon={<Trash2 />} tone="quiet" onSelect={() => void handleClearResume()}>
                    Reset watch progress
                  </MenuItem>
                )}
              </MenuGroup>
              <MenuGroup>
                <MenuItem icon={<Info />} onSelect={closeMenuThen(() => setShowMediaInfo(true))}>
                  Media info
                </MenuItem>
                <MenuItem icon={<Download />} disabled={busyAction === 'download'} onSelect={() => void handleDownloadOriginal()}>
                  Download original
                </MenuItem>
                <MenuItem
                  icon={copiedStreamURL ? <Check className="text-healthy" /> : <Link2 />}
                  disabled={busyAction === 'copy'}
                  onSelect={() => void handleCopyStreamURL()}
                >
                  {copiedStreamURL ? 'Stream URL copied' : 'Copy stream URL'}
                </MenuItem>
              </MenuGroup>
              {isAdmin && (
                <MenuGroup label="Admin">
                  <MenuItem
                    icon={<RefreshCw className={refreshing ? 'animate-spin' : ''} />}
                    disabled={refreshing}
                    onSelect={() => void handleQuickRefresh()}
                  >
                    Refresh metadata
                  </MenuItem>
                  <MenuItem icon={<Search />} onSelect={closeMenuThen(() => setShowRematch(true))}>
                    Re-match metadata
                  </MenuItem>
                  <MenuItem
                    icon={<Pencil />}
                    trailing={lockedMeta > 0 ? `${lockedMeta} locked` : undefined}
                    onSelect={closeMenuThen(() => setShowEditor(true))}
                  >
                    Edit metadata
                  </MenuItem>
                  <MenuItem
                    icon={<ImageIcon />}
                    trailing={lockedImages > 0 ? `${lockedImages} locked` : undefined}
                    onSelect={closeMenuThen(() => setShowImages(true))}
                  >
                    Edit images
                  </MenuItem>
                  <MenuItem
                    icon={<Subtitles />}
                    trailing={subtitleTracks.length > 0 ? subtitleTracks.length : undefined}
                    onSelect={closeMenuThen(() => setShowSubtitles(true))}
                  >
                    Manage subtitles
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
          <LoadError title="Couldn’t load this title" onRetry={() => setAttempt((n) => n + 1)} />
        ) : (
        <DetailTabs
          tabs={tabs}
          active={activeTab}
          onChange={setTab}
          right={
            (seasonLink || phoneStepper) && (
              <>
                {seasonLink}
                {phoneStepper}
              </>
            )
          }
        >
          {activeTab === 'episodes' && (
            <div className={EPISODE_GRID}>
              {seasonEpisodes.map(({ item: ep, progress: epProg }) => {
                const isCurrent = ep.id === itemId;
                return (
                  <EpisodeCard
                    key={ep.id}
                    ep={ep}
                    progress={epProg}
                    current={isCurrent}
                    tag={isCurrent ? 'Now viewing' : seriesDetail?.next_up?.id === ep.id ? 'Up next' : undefined}
                    onPlay={() => (isCurrent ? launchPlayback() : onPlay(ep))}
                    onOpen={() => onSelectItem(ep)}
                  />
                );
              })}
            </div>
          )}

          {activeTab === 'cast' && (
            <CastPanel
              cast={cast}
              onDiscover={onDiscover}
              crew={[
                {
                  label: directors.length === 1 ? 'Director' : 'Directors',
                  value: directors.length > 0 && <DiscoverLinks names={directors} kind="person" onDiscover={onDiscover} />,
                },
                {
                  label: writers.length === 1 ? 'Writer' : 'Writers',
                  value: writers.length > 0 && <DiscoverLinks names={writers} kind="person" onDiscover={onDiscover} />,
                },
              ]}
            />
          )}

          {activeTab === 'similar' && (
            <SimilarPanel
              items={similarItems}
              series={similarSeries}
              onSelectItem={onSelectItem}
              onSelectSeries={onSelectSeries}
            />
          )}

          {activeTab === 'chapters' &&
            (chapters.some((ch) => Boolean(ch.thumbnail_url)) ? (
              <div className="grid gap-x-5 gap-y-6 grid-cols-[repeat(auto-fill,minmax(min(100%,220px),1fr))]">
                {chapters.map((ch) => (
                  <ChapterCard key={ch.index} chapter={ch} bustSuffix={bustSuffix} onSelect={() => launchPlayback(ch.start_ms)} />
                ))}
              </div>
            ) : (
              <div className="flex flex-wrap gap-2">
                {chapters.map((ch) => (
                  <button
                    key={ch.index}
                    type="button"
                    onClick={() => launchPlayback(ch.start_ms)}
                    className={`${SOFT_CHIP} tabular-nums`}
                  >
                    <Play className="w-3 h-3 fill-current text-ink-secondary" aria-hidden="true" />
                    {ch.title || `Chapter ${ch.index + 1}`}
                    <span className="text-ink-muted font-normal">{formatDuration(ch.start_ms)}</span>
                  </button>
                ))}
              </div>
            ))}

          {activeTab === 'details' && (
            <div className="grid gap-x-16 gap-y-12 lg:grid-cols-[minmax(0,1fr)_minmax(0,24rem)]">
              <div className="space-y-10 min-w-0">
                {(detail?.tagline || longOverview) && (
                  <DetailBlock title={isEpisode ? 'About this episode' : 'About'}>
                    {detail?.tagline && <p className="text-xl font-semibold tracking-[-0.015em] text-ink">{detail.tagline}</p>}
                    {longOverview && (
                      <p className="text-[15px] leading-relaxed text-ink-secondary max-w-[68ch]">{activeItem.overview}</p>
                    )}
                  </DetailBlock>
                )}
                <FactList
                  facts={[
                    { label: isEpisode ? 'Aired' : 'Released', value: formattedRelease },
                    {
                      label: studios.length === 1 ? 'Studio' : 'Studios',
                      value: studios.length > 0 && <DiscoverLinks names={studios} kind="studio" onDiscover={onDiscover} />,
                    },
                    {
                      label: 'Genres',
                      value: genres.length > 0 && (
                        <DiscoverLinks names={genres} kind="genre" onDiscover={onDiscover} />
                      ),
                    },
                  ]}
                />
                {collectionsEnabled && detail?.collections && detail.collections.length > 0 && onSelectCollection && (
                  <DetailBlock title="Part of">
                    <div className="flex flex-wrap gap-2">
                      {detail.collections.map((col) => (
                        <button key={col.id} type="button" onClick={() => onSelectCollection(col.id)} className={SOFT_CHIP}>
                          <FolderKanban className="w-4 h-4 text-ink-secondary" aria-hidden="true" />
                          {col.name}
                          <span className="text-ink-muted font-normal tabular-nums">{col.item_count}</span>
                        </button>
                      ))}
                    </div>
                  </DetailBlock>
                )}
              </div>

              <div className="space-y-10 min-w-0">
                <DetailBlock title="Video & audio">
                  <FactList
                    className="sm:grid-cols-2 lg:grid-cols-1"
                    facts={[
                      {
                        label: 'Video',
                        value: [resLabel, hdrLabel, activeItem.video_codec?.toUpperCase()].filter(Boolean).join(' · '),
                      },
                      {
                        label: 'Audio',
                        value:
                          audioTracks.length > 0
                            ? audioTracks.length === 1
                              ? formatAudioTrackLabel(audioTracks[0])
                              : `${audioTracks.length} tracks${activeItem.dual_audio ? ' · Dual audio' : ''}`
                            : [activeItem.audio_codec?.toUpperCase(), activeItem.dual_audio ? 'Dual audio' : ''].filter(Boolean).join(' · '),
                      },
                      {
                        label: 'Subtitles',
                        value: subtitleTracks.length > 0 && `${subtitleTracks.length} ${subtitleTracks.length === 1 ? 'track' : 'tracks'}`,
                      },
                      { label: 'Container', value: activeItem.container?.toUpperCase() },
                    ]}
                  />
                  {detail && (
                    <button type="button" onClick={() => setShowMediaInfo(true)} className={SOFT_CHIP}>
                      <Info className="w-4 h-4 text-ink-secondary" aria-hidden="true" />
                      Full media info
                    </button>
                  )}
                </DetailBlock>
                {(imdbURL || tmdbURL) && (
                  <DetailBlock title="Elsewhere">
                    <div className="flex flex-wrap gap-2">
                      {imdbURL && <ExternalChip href={imdbURL} label="IMDb" />}
                      {tmdbURL && <ExternalChip href={tmdbURL} label="TMDB" />}
                    </div>
                  </DetailBlock>
                )}
              </div>
            </div>
          )}
        </DetailTabs>
        )}
      </div>

      <ChunkErrorBoundary resetKey={`${itemId}:${showMediaInfo}:${showRematch}:${showImages}:${showSubtitles}`} compact>
        <Suspense fallback={null}>
        {showMediaInfo && detail && (
          <MediaInfoModal detail={detail} onClose={() => setShowMediaInfo(false)} />
        )}

        {showRematch && isAdmin && (
          <IdentifyModal
            kind={activeItem.kind === 'episode' ? 'tv' : 'movie'}
            heading={activeItem.series_title || activeItem.title}
            subtitle={
              activeItem.kind === 'episode'
                ? 'Choose the exact TV or Anime series from TMDB to re-match this episode.'
                : 'Choose the exact movie from TMDB to update metadata and artwork.'
            }
            initialQuery={activeItem.series_title || activeItem.title}
            initialYear={activeItem.year}
            currentTMDBID={detail?.tmdb_id}
            lockedFields={detail?.locked_fields}
            onSelectCandidate={handleSelectIdentifyCandidate}
            onClose={() => setShowRematch(false)}
          />
        )}

        {showImages && isAdmin && detail && (
          <ImageEditorModal
            heading={detail.kind === 'episode' && detail.series_title ? `${detail.series_title} · ${detail.title}` : detail.title}
            subtitle={
              detail.kind === 'episode'
                ? "TMDB choices come from the show's artwork."
                : undefined
            }
            posterURL={detail.poster_url ? withCacheBust(detail.poster_url, artBust) : undefined}
            backdropURL={detail.backdrop_url ? withCacheBust(detail.backdrop_url, artBust) : undefined}
            locked={{
              poster: Boolean(detail.locked_fields?.includes('poster')),
              backdrop: Boolean(detail.locked_fields?.includes('backdrop')),
            }}
            {...imageHandlers}
            onClose={() => setShowImages(false)}
          />
        )}

        {showSubtitles && isAdmin && detail && (
          <SubtitleManagerModal
            itemId={detail.id}
            heading={detail.kind === 'episode' && detail.series_title ? `${detail.series_title} · ${detail.title}` : detail.title}
            subtitles={subtitleTracks}
            onSubtitlesChanged={(nextSubs) => {
              const nextDetail = { ...detail, subtitles: nextSubs };
              setDetail(nextDetail);
              viewCache.setItemDetail(detail.id, nextDetail);
              if (selectedSubIdx !== null && !nextSubs.some((s) => s.index === selectedSubIdx)) {
                setSelectedSubIdx(null);
              }
            }}
            onClose={() => setShowSubtitles(false)}
          />
        )}
        </Suspense>
      </ChunkErrorBoundary>

      {showEditor && isAdmin && detail && (
        <MetadataEditorModal
          eyebrow="Edit metadata"
          heading={detail.kind === 'episode' && detail.series_title ? `${detail.series_title} · ${detail.title}` : detail.title}
          subtitle="Edited fields are locked so library scans and TMDB refreshes keep your values."
          fields={ITEM_EDITOR_FIELDS}
          initial={itemEditorValues(detail)}
          initialLocked={(detail.locked_fields ?? []).filter((f): f is ItemEditableField => !isImageLock(f))}
          suggestions={{ genres: genreSuggestions }}
          onSave={handleSaveMetadata}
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
