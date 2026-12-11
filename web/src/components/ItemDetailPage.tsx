import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  ArrowLeft,
  Play,
  RotateCcw,
  Check,
  Volume2,
  Subtitles,
  RefreshCw,
  Bookmark,
  BookmarkCheck,
  Heart,
  ExternalLink,
  Languages,
  Settings,
  Search,
  MoreHorizontal,
  Download,
  Link2,
  Info,
  ChevronLeft,
  ChevronRight,
  ChevronDown,
  Trash2,
  Pencil,
  ImageIcon,
  Layers,
  FolderKanban,
  Users,
  Loader2,
} from 'lucide-react';
import {
  api,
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
import { viewCache } from '../lib/cache';
import { isEpisodeItem, useActiveRatingSources } from '../lib/ratingSources';
import { RatingBadges, hasVisibleRating } from './RatingBadges';
import { CastShelf } from './CastShelf';
import { IdentifyModal } from './IdentifyModal';
import { LuneMark } from './LuneMark';
import { MediaCard } from './MediaCard';
import { MediaInfoModal } from './MediaInfoModal';
import { ImageEditorModal } from './ImageEditorModal';
import { SubtitleManagerModal } from './SubtitleManagerModal';
import { formatHDRLabel } from '../lib/hdr';
import { copyText } from '../lib/clipboard';
import {
  MetadataEditorModal,
  castFieldValue,
  parseCastField,
  parseListField,
  type MetadataFieldDef,
} from './MetadataEditorModal';
import { MediaShelf, SHELF_CARD_CLASS } from './MediaShelf';
import { SeriesCard } from './SeriesCard';
import { MetaLine } from './MetaLine';
import { ExternalLinkChip } from './ExternalLinkChip';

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
      className="group w-[228px] sm:w-[252px] shrink-0 snap-start text-left flex flex-col rounded-xl bg-surface border border-tone/[0.08] hover:border-tone/25 hover:-translate-y-0.5 overflow-hidden transition-all duration-200 cursor-pointer"
    >
      <div className="relative aspect-video w-full bg-gradient-to-br from-elevated via-surface to-canvas overflow-hidden">
        {showImage ? (
          <>
            <img
              src={src}
              alt={title}
              loading="lazy"
              decoding="async"
              onError={() => setImgError(true)}
              className="w-full h-full object-cover group-hover:scale-[1.03] transition-transform duration-300"
            />
            <span className="absolute bottom-2 left-2 px-1.5 py-0.5 rounded bg-black/75 backdrop-blur-sm text-[10px] font-medium text-white tabular-nums">
              {timecode}
            </span>
          </>
        ) : (
          <div className="w-full h-full flex flex-col items-center justify-center gap-1 bg-canvas/70 text-ink-secondary">
            <Play className="w-4 h-4 fill-current opacity-60 group-hover:opacity-100 transition-opacity" />
            <span className="text-xs font-medium tabular-nums text-ink">{timecode}</span>
          </div>
        )}
        {kindBadge && (
          <span className="absolute top-2 left-2 px-1.5 py-0.5 rounded bg-black/75 backdrop-blur-sm border border-white/12 text-[10px] font-semibold tracking-wider text-telemetry">
            {kindBadge}
          </span>
        )}
      </div>
      <div className="p-2.5">
        <div className="text-xs font-medium text-ink truncate">{title}</div>
      </div>
    </button>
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

  // Pre-play track selections
  const [selectedAudioIdx, setSelectedAudioIdx] = useState<number | undefined>(
    () => cachedDetail?.selected_audio_index ?? cachedDetail?.audio_tracks?.[0]?.index,
  );
  const [selectedSubIdx, setSelectedSubIdx] = useState<number | null>(() =>
    cachedDetail?.selected_subtitle_index !== undefined ? cachedDetail.selected_subtitle_index : null,
  );

  // Menus & modals
  const [showMoreMenu, setShowMoreMenu] = useState(false);
  const [showAdminMenu, setShowAdminMenu] = useState(false);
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
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [artBust, setArtBust] = useState(0);

  const [refreshing, setRefreshing] = useState(false);
  const [togglingMark, setTogglingMark] = useState<'watchlist' | 'favorite' | 'watched' | null>(null);

  const moreMenuRef = useRef<HTMLDivElement>(null);
  const adminMenuRef = useRef<HTMLDivElement>(null);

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
    setShowAdminMenu(false);
    setShowMediaInfo(false);
    setShowRematch(false);
    setCopiedStreamURL(false);
  }, [itemId, initialItem]);

  useEffect(() => {
    if (!showAdminMenu && !showMoreMenu) return;
    const onPointerDown = (e: MouseEvent) => {
      if (showAdminMenu && adminMenuRef.current && !adminMenuRef.current.contains(e.target as Node)) {
        setShowAdminMenu(false);
      }
      if (showMoreMenu && moreMenuRef.current && !moreMenuRef.current.contains(e.target as Node)) {
        setShowMoreMenu(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setShowAdminMenu(false);
        setShowMoreMenu(false);
      }
    };
    window.addEventListener('mousedown', onPointerDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('mousedown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [showAdminMenu, showMoreMenu]);

  useEffect(() => {
    const controller = new AbortController();
    let active = true;
    const force = refreshKey > 0;

    if (!force && viewCache.isItemDetailFresh(itemId)) {
      setLoading(false);
    } else {
      api
        .getItem(itemId, controller.signal)
        .then((d) => {
          if (!active) return;
          viewCache.setItemDetail(itemId, d);
          setDetail(d);
          setSelectedAudioIdx(d.selected_audio_index ?? d.audio_tracks?.[0]?.index);
          setSelectedSubIdx(
            d.selected_subtitle_index !== undefined ? d.selected_subtitle_index : null,
          );
        })
        .catch((err) => {
          if (active && !controller.signal.aborted) {
            setError(err instanceof Error ? err.message : 'Unable to load item');
          }
        })
        .finally(() => {
          if (active) setLoading(false);
        });
    }

    if (force || !viewCache.isItemSimilarFresh(itemId)) {
      api
        .getSimilarItems(itemId, 12, controller.signal)
        .then((res) => {
          if (!active) return;
          viewCache.setItemSimilar(itemId, res);
          setSimilar(res);
        })
        .catch(() => {});
    }

    return () => {
      active = false;
      controller.abort();
    };
  }, [itemId, refreshKey]);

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
    api
      .getSeriesDetail(activeLibraryId, activeSeriesTitle, controller.signal)
      .then((sd) => {
        if (!active) return;
        viewCache.setSeriesDetail(activeLibraryId, activeSeriesTitle, sd);
        setSeriesDetail(sd);
      })
      .catch(() => {});
    return () => {
      active = false;
      controller.abort();
    };
  }, [activeLibraryId, activeSeriesTitle, refreshKey]);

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
    setShowAdminMenu(false);
    setRefreshing(true);
    setError('');
    try {
      const updated = await api.refreshItem(itemId, {});
      viewCache.setItemDetail(itemId, updated);
      setDetail(updated);
      setArtBust(Date.now());
      onMetadataUpdated();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to refresh metadata');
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
      setError(err instanceof Error ? err.message : 'Failed to update watchlist');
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
      setError(err instanceof Error ? err.message : 'Failed to update favorite');
    } finally {
      setTogglingMark(null);
    }
  }

  async function toggleWatched() {
    if (!detail || togglingMark) return;
    setTogglingMark('watched');
    setShowMoreMenu(false);
    try {
      const currentlyWatched = Boolean(detail.progress?.completed);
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
      setError(err instanceof Error ? err.message : 'Failed to update watched state');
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
      setError(err instanceof Error ? err.message : 'Failed to clear resume position');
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
      setError(err instanceof Error ? err.message : 'Failed to start download');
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
      if (!(await copyText(fullURL))) throw new Error('Your browser blocked copying the stream URL');
      setCopiedStreamURL(true);
      window.setTimeout(() => {
        setCopiedStreamURL(false);
        setShowMoreMenu(false);
      }, 1200);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to copy stream URL');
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
  const [togetherErr, setTogetherErr] = useState('');
  async function launchTogether(startMS: number) {
    if (!activeItem || !onWatchTogether) return;
    setTogetherBusy(true);
    setTogetherErr('');
    try {
      await onWatchTogether(activeItem, launchOptions(startMS));
    } catch (e) {
      setTogetherErr(e instanceof Error ? e.message : 'Couldn’t start Watch Together. Try again.');
      setTogetherBusy(false);
    }
  }

  const activeItem = detail ?? initialItem;

  if (loading && !activeItem) {
    return (
      <div className="max-w-[1600px] mx-auto px-4 sm:px-6 lg:px-12 py-16 text-center text-xs text-ink-secondary">
        Loading media details…
      </div>
    );
  }

  if (!activeItem) {
    return (
      <div className="max-w-[1600px] mx-auto px-4 sm:px-6 lg:px-12 py-16 text-center space-y-4">
        <div className="text-sm text-danger">{error || 'Media item not found.'}</div>
        <button
          type="button"
          onClick={onBack}
          className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-surface text-xs text-ink cursor-pointer"
        >
          <ArrowLeft className="w-3.5 h-3.5" />
          {backLabel}
        </button>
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

  const formattedRelease = formatReleaseDate(detail?.release_date);
  const directors = detail?.directors ?? [];
  const writers = detail?.writers ?? [];
  const studios = detail?.studios ?? [];
  const cast = detail?.cast ?? [];
  const audioTracks = detail?.audio_tracks ?? [];
  const subtitleTracks = detail?.subtitles ?? [];
  const tmdbURL = detail?.tmdb_id
    ? activeItem.kind === 'episode'
      ? `https://www.themoviedb.org/tv/${detail.tmdb_id}`
      : `https://www.themoviedb.org/movie/${detail.tmdb_id}`
    : '';
  const imdbURL = detail?.imdb_id ? `https://www.imdb.com/title/${detail.imdb_id}/` : '';

  const resLabel = formatResolution(activeItem.video_width, activeItem.video_height, true);

  const similarItems = similar?.items ?? [];
  const similarSeries = similar?.series ?? [];
  const hasSimilar = similarItems.length > 0 || similarSeries.length > 0;

  const bustSuffix = artBust ? `?v=${artBust}` : '';
  const posterSrc = activeItem.poster_url ? withCacheBust(activeItem.poster_url, artBust) : '';
  const backdropSrc = activeItem.backdrop_url ? withCacheBust(activeItem.backdrop_url, artBust) : '';

  return (
    <div className="relative">
      {/* Hero band: backdrop, title, actions. Cinema-dark in both themes (a light fade over dark
          artwork turns it a muddy grey); credits and shelves below follow the theme. */}
      <div data-theme="dark" className="bg-canvas text-ink">
      {/* Full-bleed Widescreen Backdrop Banner */}
      <div className="relative h-[42vh] min-h-[280px] sm:h-[64vh] sm:min-h-[440px] sm:max-h-[660px] w-full overflow-hidden">
        {backdropSrc ? (
          <img
            src={backdropSrc}
            alt=""
            className="w-full h-full object-cover object-[50%_20%]"
          />
        ) : (
          <div className="w-full h-full bg-gradient-to-br from-elevated/60 via-surface/40 to-canvas" />
        )}
        <div className="absolute inset-0 lune-scrim-bottom" />
        <div className="absolute inset-0 bg-gradient-to-b from-canvas/45 via-transparent via-25% to-transparent" />
        {/* Fades fully to the canvas at the sidebar edge so its hairline reads the same in light and dark. */}
        <div className="absolute inset-0 lune-scrim-left" />

        <div className="absolute top-4 sm:top-6 inset-x-0 max-w-[1600px] mx-auto px-4 sm:px-6 lg:px-12 flex items-center justify-between gap-3">
          <button
            type="button"
            onClick={onBack}
            className="inline-flex items-center gap-2 h-8 px-3 rounded-full bg-canvas/60 backdrop-blur-xl backdrop-saturate-150 border border-tone/12 text-xs font-medium text-ink hover:border-tone/30 transition-colors cursor-pointer"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            {backLabel}
          </button>

          {(prevEpisode || nextEpisode) && (
            <div className="flex items-center gap-1.5">
              {prevEpisode && (
                <button
                  type="button"
                  onClick={() => onSelectItem(prevEpisode)}
                  title={`Previous: ${prevEpisode.title}`}
                  className="inline-flex items-center gap-1 h-8 px-2.5 rounded-full bg-canvas/60 backdrop-blur-xl backdrop-saturate-150 border border-tone/12 text-xs font-medium text-ink-secondary hover:text-ink hover:border-tone/30 transition-colors cursor-pointer"
                >
                  <ChevronLeft className="w-3.5 h-3.5" />
                  <span className="hidden sm:inline">Prev</span>
                </button>
              )}
              {nextEpisode && (
                <button
                  type="button"
                  onClick={() => onSelectItem(nextEpisode)}
                  title={`Next: ${nextEpisode.title}`}
                  className="inline-flex items-center gap-1 h-8 px-2.5 rounded-full bg-canvas/60 backdrop-blur-xl backdrop-saturate-150 border border-tone/12 text-xs font-medium text-ink-secondary hover:text-ink hover:border-tone/30 transition-colors cursor-pointer"
                >
                  <span className="hidden sm:inline">Next</span>
                  <ChevronRight className="w-3.5 h-3.5" />
                </button>
              )}
            </div>
          )}
        </div>
      </div>

      {/* Main Content Overlapping Hero */}
      <div className="relative max-w-[1600px] mx-auto px-4 sm:px-6 lg:px-12 -mt-28 sm:-mt-72 pb-8 sm:pb-10">
        <div className="flex flex-col sm:flex-row gap-5 sm:gap-8 items-start">
          {/* Poster */}
          <div className="relative sm:hidden w-36 shrink-0 aspect-[2/3] rounded-2xl overflow-hidden bg-surface border border-tone/12 shadow-[0_20px_50px_rgba(0,0,0,0.35)] flex items-center justify-center">
            {posterSrc ? (
              <img src={posterSrc} alt={activeItem.title} className="w-full h-full object-cover" />
            ) : (
              <LuneMark alt="Lune" className="w-14 h-14 opacity-40" />
            )}
            {isWatched && (
              <div
                title="Watched"
                className="absolute top-3 right-3 w-7 h-7 rounded-full bg-black/65 border border-white/25 text-white flex items-center justify-center shadow-md"
              >
                <Check className="w-4 h-4 stroke-[3]" />
              </div>
            )}
            {progressPct > 0 && (
              <div className="absolute bottom-0 inset-x-0 h-1.5 bg-black/65">
                <div className="h-full bg-white" style={{ width: `${progressPct}%` }} />
              </div>
            )}
          </div>

          {/* Primary Metadata & Actions */}
          <div className="w-full sm:w-auto flex-1 pt-2 sm:pt-0 space-y-5 min-w-0">
            <div>
              {activeItem.series_title && (
                <button
                  type="button"
                  onClick={() => onSelectSeries(activeItem.library_id, activeItem.series_title!)}
                  className="inline-flex items-center gap-1 text-xs tabular-nums font-semibold uppercase tracking-[0.06em] text-ink-secondary hover:text-ink mb-2 cursor-pointer"
                >
                  <span>{activeItem.series_title}</span>
                  {activeItem.season_number != null && activeItem.episode_number != null && (
                    <span>
                      · S{String(activeItem.season_number).padStart(2, '0')}E
                      {String(activeItem.episode_number).padStart(2, '0')}
                    </span>
                  )}
                </button>
              )}
              <h1 className="text-3xl sm:text-5xl lg:text-6xl font-bold text-ink tracking-[-0.03em] leading-[1.04] break-words">
                {activeItem.title}
              </h1>
              {activeItem.original_title && activeItem.original_title !== activeItem.title && (
                <div className="text-xs text-ink-secondary/80 mt-0.5">{activeItem.original_title}</div>
              )}
              {detail?.tagline && (
                <p className="text-sm italic text-ink-secondary mt-1.5">{detail.tagline}</p>
              )}

              {(() => {
                const metaParts: ReactNode[] = [];
                if (hasVisibleRating(activeItem.rating, activeItem.external_ratings, activeRatingSources, {
                    votes: activeItem.rating_votes,
                    episode: isEpisodeItem(activeItem),
                  })) {
                  metaParts.push(
                    <RatingBadges
                      key="rating"
                      rating={activeItem.rating}
                      externalRatings={activeItem.external_ratings}
                      ratingVotes={activeItem.rating_votes}
                      episode={isEpisodeItem(activeItem)}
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
                if (activeItem.edition) {
                  metaParts.push(
                    <span
                      key="edition"
                      className="px-2 py-0.5 rounded bg-surface/90 border border-tone/22 text-[12px] font-semibold text-ink tracking-wide"
                    >
                      {activeItem.edition}
                    </span>,
                  );
                }
                if (activeItem.year) {
                  metaParts.push(<span key="year">{activeItem.year}</span>);
                }
                if (activeItem.duration_ms > 0) {
                  metaParts.push(<span key="dur">{formatDuration(activeItem.duration_ms)}</span>);
                }
                if (endsAt) {
                  metaParts.push(<span key="ends">Ends at {endsAt}</span>);
                }
                if (resLabel) {
                  metaParts.push(
                    <span
                      key="res"
                      className="px-1.5 py-0.5 rounded bg-surface border border-tone/14 text-[11px] font-semibold text-ink"
                    >
                      {resLabel}
                    </span>,
                  );
                }
                const hdrLabel = formatHDRLabel(activeItem.video_hdr);
                if (hdrLabel) {
                  metaParts.push(
                    <span
                      key="hdr"
                      className="px-1.5 py-0.5 rounded bg-surface border border-tone/18 text-[11px] font-semibold text-ink"
                    >
                      {hdrLabel}
                    </span>,
                  );
                }
                if (activeItem.dual_audio) {
                  metaParts.push(
                    <span
                      key="dual"
                      className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-telemetry/12 border border-telemetry/30 text-[11px] font-semibold text-telemetry"
                    >
                      <Languages className="w-3 h-3" />
                      DUAL
                    </span>,
                  );
                }
                if (metaParts.length === 0) return null;
                return <MetaLine className="mt-3 text-sm tabular-nums text-ink-secondary" items={metaParts} />;
              })()}

              {((detail?.genres?.length ?? 0) > 0 || imdbURL || tmdbURL) && (
                <div className="flex flex-wrap gap-2 mt-3.5">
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
                  {imdbURL && <ExternalLinkChip href={imdbURL} label="IMDb" />}
                  {tmdbURL && <ExternalLinkChip href={tmdbURL} label="TMDB" />}
                </div>
              )}
            </div>

            {activeItem.overview && (
              <p className="text-base text-ink-secondary leading-relaxed max-w-3xl">{activeItem.overview}</p>
            )}

            {/* Primary Action Row */}
            <div className="flex flex-wrap items-center gap-2.5 pt-1">
              <button
                type="button"
                onClick={() => launchPlayback()}
                className="inline-flex items-center gap-2 max-w-full min-w-0 rounded-full h-12 bg-accent hover:bg-accent-hover text-on-accent font-semibold text-[15px] px-5 sm:px-6 shadow-md transition-colors cursor-pointer tabular-nums"
              >
                <Play className="w-4 h-4 fill-current shrink-0" />
                <span className="truncate">
                  {hasResume ? `Resume · ${formatTimeLeft(remainingMS)}` : 'Play'}
                </span>
              </button>

              {hasResume && (
                <button
                  type="button"
                  onClick={() => launchPlayback(0)}
                  title="Play from the beginning"
                  className="inline-flex items-center gap-1.5 rounded-full bg-surface hover:bg-elevated border border-hairline hover:border-tone/25 text-sm font-medium text-ink px-4 h-12 transition-colors cursor-pointer"
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                  <span className="hidden sm:inline">Start Over</span>
                </button>
              )}

              {onWatchTogether && (
                <button
                  type="button"
                  disabled={togetherBusy}
                  onClick={() => void launchTogether(hasResume && progress ? progress.position_ms : 0)}
                  title="Watch in sync with other people on this server"
                  className="inline-flex items-center gap-2 rounded-full bg-surface hover:bg-elevated border border-hairline hover:border-tone/25 disabled:opacity-60 text-sm font-medium text-ink px-4 h-12 transition-colors cursor-pointer"
                >
                  {togetherBusy ? <Loader2 className="w-4 h-4 animate-spin" /> : <Users className="w-4 h-4" />}
                  <span className="hidden sm:inline">Watch Together</span>
                </button>
              )}

              {detail && (
                <>
                  <button
                    type="button"
                    disabled={togglingMark === 'watchlist'}
                    onClick={toggleWatchlist}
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
                    onClick={toggleFavorite}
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
                    disabled={togglingMark === 'watched'}
                    onClick={toggleWatched}
                    title={isWatched ? 'Mark as unwatched' : 'Mark as watched'}
                    aria-label={isWatched ? 'Mark as unwatched' : 'Mark as watched'}
                    aria-pressed={isWatched}
                    className={`inline-flex items-center justify-center w-12 h-12 rounded-full border transition-colors cursor-pointer ${
                      isWatched
                        ? 'bg-tone/12 border-tone/35 text-ink'
                        : 'bg-surface border-hairline hover:border-tone/30 text-ink-secondary hover:text-ink'
                    }`}
                  >
                    <Check className="w-4 h-4" />
                  </button>

                  {/* User More Menu (Media Info, Download, Copy Stream URL) */}
                  <div ref={moreMenuRef} className="relative">
                    <button
                      type="button"
                      aria-label="More options"
                      aria-expanded={showMoreMenu}
                      title="More options"
                      onClick={() => {
                        setShowAdminMenu(false);
                        setShowMoreMenu((v) => !v);
                      }}
                      className={`inline-flex items-center justify-center w-12 h-12 rounded-full border transition-colors cursor-pointer ${
                        showMoreMenu
                          ? 'bg-tone/12 border-tone/30 text-ink'
                          : 'bg-surface border-hairline hover:border-tone/30 text-ink-secondary hover:text-ink'
                      }`}
                    >
                      <MoreHorizontal className="w-4 h-4" />
                    </button>

                    {showMoreMenu && (
                      <div className="fixed inset-x-4 bottom-4 sm:inset-x-auto sm:bottom-auto sm:absolute sm:right-0 sm:top-14 z-50 sm:z-30 sm:w-56 rounded-xl bg-surface/95 backdrop-blur-xl backdrop-saturate-150 border border-tone/12 shadow-2xl p-1.5 space-y-0.5">
                        <button
                          type="button"
                          onClick={() => {
                            setShowMoreMenu(false);
                            setShowMediaInfo(true);
                          }}
                          className="w-full flex items-center gap-2.5 px-2.5 py-2 rounded-lg text-sm font-medium text-ink hover:bg-tone/10 transition-colors cursor-pointer"
                        >
                          <Info className="w-3.5 h-3.5 text-ink-secondary" />
                          Media Info
                        </button>
                        <button
                          type="button"
                          disabled={busyAction === 'download'}
                          onClick={handleDownloadOriginal}
                          className="w-full flex items-center gap-2.5 px-2.5 py-2 rounded-lg text-sm font-medium text-ink hover:bg-tone/10 transition-colors cursor-pointer disabled:opacity-50"
                        >
                          <Download className="w-3.5 h-3.5 text-ink-secondary" />
                          Download Original
                        </button>
                        <button
                          type="button"
                          disabled={busyAction === 'copy'}
                          onClick={handleCopyStreamURL}
                          className="w-full flex items-center gap-2.5 px-2.5 py-2 rounded-lg text-sm font-medium text-ink hover:bg-tone/10 transition-colors cursor-pointer disabled:opacity-50"
                        >
                          {copiedStreamURL ? (
                            <Check className="w-3.5 h-3.5 text-healthy" />
                          ) : (
                            <Link2 className="w-3.5 h-3.5 text-ink-secondary" />
                          )}
                          {copiedStreamURL ? 'Stream URL Copied' : 'Copy Stream URL'}
                        </button>
                        {hasResume && (
                          <>
                            <div className="my-1 border-t border-tone/[0.08]" />
                            <button
                              type="button"
                              onClick={handleClearResume}
                              className="w-full flex items-center gap-2.5 px-2.5 py-2 rounded-lg text-sm font-medium text-ink-secondary hover:text-ink hover:bg-tone/10 transition-colors cursor-pointer"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                              Reset Watch Progress
                            </button>
                          </>
                        )}
                      </div>
                    )}
                  </div>
                </>
              )}

              {isAdmin && (
                <div ref={adminMenuRef} className="relative">
                  <button
                    type="button"
                    aria-label="Admin options"
                    aria-expanded={showAdminMenu}
                    title="Admin options"
                    onClick={() => {
                      setShowMoreMenu(false);
                      setShowAdminMenu((v) => !v);
                    }}
                    className={`inline-flex items-center justify-center w-12 h-12 rounded-full border transition-colors cursor-pointer ${
                      showAdminMenu || showRematch || showEditor || showImages
                        ? 'bg-tone/12 border-tone/30 text-ink'
                        : 'bg-surface border-hairline hover:border-tone/30 text-ink-secondary hover:text-ink'
                    }`}
                  >
                    <Settings className={`w-4 h-4 ${refreshing ? 'animate-spin' : ''}`} />
                  </button>

                  {showAdminMenu && (
                    <div className="fixed inset-x-4 bottom-4 sm:inset-x-auto sm:bottom-auto sm:absolute sm:right-0 sm:top-14 z-50 sm:z-30 sm:w-52 rounded-xl bg-surface/95 backdrop-blur-xl backdrop-saturate-150 border border-tone/12 shadow-2xl p-1.5 space-y-0.5">
                      <div className="px-2.5 py-1 text-[11px] font-semibold uppercase tracking-[0.12em] text-ink-muted">
                        Admin Options
                      </div>
                      <button
                        type="button"
                        disabled={refreshing}
                        onClick={handleQuickRefresh}
                        className="w-full flex items-center gap-2.5 px-2.5 py-2 rounded-lg text-sm font-medium text-ink hover:bg-tone/10 transition-colors cursor-pointer disabled:opacity-50"
                      >
                        <RefreshCw className={`w-3.5 h-3.5 text-ink-secondary ${refreshing ? 'animate-spin' : ''}`} />
                        Refresh Metadata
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
                        Re-Match Metadata
                      </button>
                      <button
                        type="button"
                        disabled={!detail}
                        onClick={() => {
                          setShowAdminMenu(false);
                          setShowEditor(true);
                        }}
                        className="w-full flex items-center gap-2.5 px-2.5 py-2 rounded-lg text-sm font-medium text-ink hover:bg-tone/10 transition-colors cursor-pointer disabled:opacity-50"
                      >
                        <Pencil className="w-3.5 h-3.5 text-ink-secondary" />
                        Edit Metadata
                        {(detail?.locked_fields?.filter((f) => !isImageLock(f)).length ?? 0) > 0 && (
                          <span className="ml-auto text-[11px] tabular-nums text-ink-muted">
                            {detail?.locked_fields?.filter((f) => !isImageLock(f)).length} locked
                          </span>
                        )}
                      </button>
                      <button
                        type="button"
                        disabled={!detail}
                        onClick={() => {
                          setShowAdminMenu(false);
                          setShowImages(true);
                        }}
                        className="w-full flex items-center gap-2.5 px-2.5 py-2 rounded-lg text-sm font-medium text-ink hover:bg-tone/10 transition-colors cursor-pointer disabled:opacity-50"
                      >
                        <ImageIcon className="w-3.5 h-3.5 text-ink-secondary" />
                        Edit Images
                        {(detail?.locked_fields?.filter(isImageLock).length ?? 0) > 0 && (
                          <span className="ml-auto text-[11px] tabular-nums text-ink-muted">
                            {detail?.locked_fields?.filter(isImageLock).length} locked
                          </span>
                        )}
                      </button>
                      <button
                        type="button"
                        disabled={!detail}
                        onClick={() => {
                          setShowAdminMenu(false);
                          setShowSubtitles(true);
                        }}
                        className="w-full flex items-center gap-2.5 px-2.5 py-2 rounded-lg text-sm font-medium text-ink hover:bg-tone/10 transition-colors cursor-pointer disabled:opacity-50"
                      >
                        <Subtitles className="w-3.5 h-3.5 text-ink-secondary" />
                        Manage Subtitles
                        {subtitleTracks.length > 0 && (
                          <span className="ml-auto text-[11px] tabular-nums text-ink-muted">
                            {subtitleTracks.length}
                          </span>
                        )}
                      </button>
                    </div>
                  )}
                </div>
              )}
            </div>
            {togetherErr && (
              <p role="alert" className="text-sm text-danger">
                {togetherErr}
              </p>
            )}

            {/* Pre-play version, audio & subtitle choice: one compact row, only when there is a choice to make */}
            {detail && ((detail.versions?.length ?? 0) > 1 || audioTracks.length > 1 || subtitleTracks.length > 0) && (
              <div className="flex flex-wrap items-center gap-2.5">
                {detail.versions && detail.versions.length > 1 && (
                  <label className="relative inline-flex items-center">
                    <span className="sr-only">Version or Edition</span>
                    <Layers className="w-4 h-4 text-ink-secondary pointer-events-none absolute left-3.5" aria-hidden="true" />
                    <select
                      aria-label="Version or Edition"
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
                      className="appearance-none h-10 max-w-[20rem] rounded-full bg-surface hover:bg-elevated border border-tone/12 hover:border-tone/25 pl-10 pr-9 text-base sm:text-sm text-ink tabular-nums truncate focus:outline-none focus:border-tone/45 transition-colors cursor-pointer"
                    >
                      {detail.versions.map((v) => (
                        <option key={v.id} value={v.id}>
                          {v.version_label || v.edition || formatResolution(v.video_width, v.video_height, true) || 'Default'}
                        </option>
                      ))}
                    </select>
                    <ChevronDown className="w-4 h-4 text-ink-muted pointer-events-none absolute right-3" aria-hidden="true" />
                  </label>
                )}
                {audioTracks.length > 1 && (
                  <label className="relative inline-flex items-center">
                    <span className="sr-only">Audio</span>
                    <Volume2 className="w-4 h-4 text-ink-secondary pointer-events-none absolute left-3.5" aria-hidden="true" />
                    <select
                      value={selectedAudioIdx ?? audioTracks[0].index}
                      onChange={(e) => {
                        const nextIdx = Number(e.target.value);
                        setSelectedAudioIdx(nextIdx);
                        if (detail?.kind === 'episode' && detail.series_title) {
                          const tr = audioTracks.find((t) => t.index === nextIdx);
                          if (tr) {
                            api
                              .setSeriesTrackPreference({
                                library_id: detail.library_id,
                                series_title: detail.series_title,
                                audio_language: tr.language ?? '',
                                audio_title: tr.title ?? '',
                              })
                              .catch(() => {});
                          }
                        }
                      }}
                      className="appearance-none h-10 max-w-[18rem] rounded-full bg-surface hover:bg-elevated border border-tone/12 hover:border-tone/25 pl-10 pr-9 text-base sm:text-sm text-ink tabular-nums truncate focus:outline-none focus:border-tone/45 transition-colors cursor-pointer"
                    >
                      {audioTracks.map((tr) => (
                        <option key={tr.index} value={tr.index}>
                          {formatAudioTrackLabel(tr)}
                        </option>
                      ))}
                    </select>
                    <ChevronDown className="w-4 h-4 text-ink-muted pointer-events-none absolute right-3" aria-hidden="true" />
                  </label>
                )}
                {subtitleTracks.length > 0 && (
                  <label className="relative inline-flex items-center">
                    <span className="sr-only">Subtitles</span>
                    <Subtitles className="w-4 h-4 text-ink-secondary pointer-events-none absolute left-3.5" aria-hidden="true" />
                    <select
                      value={selectedSubIdx === null ? '' : String(selectedSubIdx)}
                      onChange={(e) => {
                        const nextIdx = e.target.value === '' ? null : Number(e.target.value);
                        setSelectedSubIdx(nextIdx);
                        if (detail?.kind === 'episode' && detail.series_title) {
                          if (nextIdx === null) {
                            api
                              .setSeriesTrackPreference({
                                library_id: detail.library_id,
                                series_title: detail.series_title,
                                subtitle_mode: 'off',
                              })
                              .catch(() => {});
                          } else {
                            const sub = subtitleTracks.find((s) => s.index === nextIdx);
                            if (sub) {
                              api
                                .setSeriesTrackPreference({
                                  library_id: detail.library_id,
                                  series_title: detail.series_title,
                                  subtitle_mode: 'track',
                                  subtitle_language: sub.language ?? '',
                                  subtitle_title: sub.label ?? '',
                                  subtitle_forced: Boolean(sub.forced),
                                })
                                .catch(() => {});
                            }
                          }
                        }
                      }}
                      className="appearance-none h-10 max-w-[18rem] rounded-full bg-surface hover:bg-elevated border border-tone/12 hover:border-tone/25 pl-10 pr-9 text-base sm:text-sm text-ink tabular-nums truncate focus:outline-none focus:border-tone/45 transition-colors cursor-pointer"
                    >
                      <option value="">Subtitles off</option>
                      {subtitleTracks.map((sub) => (
                        <option key={sub.index} value={String(sub.index)}>
                          {sub.label}
                          {sub.requires_burn_in ? ' (burned in)' : ''}
                        </option>
                      ))}
                    </select>
                    <ChevronDown className="w-4 h-4 text-ink-muted pointer-events-none absolute right-3" aria-hidden="true" />
                  </label>
                )}
              </div>
            )}

            {error && (
              <div className="max-w-xl rounded-lg bg-danger/10 border border-danger/30 px-3.5 py-2.5 text-sm text-danger">
                {error}
              </div>
            )}

          </div>
        </div>
      </div>
      </div>

      <div className="relative max-w-[1600px] mx-auto px-4 sm:px-6 lg:px-12 pt-8 sm:pt-10 pb-16 space-y-8 sm:space-y-10">
          <div className="space-y-5 min-w-0 empty:hidden">
            {/* Key Credits Summary (Clickable Directors, Writers, Studios, Release Date) */}
            {(directors.length > 0 || writers.length > 0 || studios.length > 0 || formattedRelease) && (
              <dl className="grid grid-cols-1 sm:grid-cols-2 gap-x-8 gap-y-2.5 max-w-3xl pt-1 text-sm">
                {directors.length > 0 && (
                  <div className="flex flex-col gap-0.5">
                    <dt className="text-[11px] font-semibold uppercase tracking-[0.14em] text-ink-muted">
                      {directors.length === 1 ? 'Director' : 'Directors'}
                    </dt>
                    <dd className="text-ink/90 leading-snug flex flex-wrap gap-x-1.5 gap-y-0.5">
                      {directors.map((name, i) => (
                        <span key={name} className="inline-flex items-baseline">
                          <button
                            type="button"
                            onClick={() => onDiscover({ kind: 'person', value: name })}
                            className="hover:underline cursor-pointer"
                          >
                            {name}
                          </button>
                          {i < directors.length - 1 && (
                            <span className="text-ink-muted" aria-hidden="true">,</span>
                          )}
                        </span>
                      ))}
                    </dd>
                  </div>
                )}
                {writers.length > 0 && (
                  <div className="flex flex-col gap-0.5">
                    <dt className="text-[11px] font-semibold uppercase tracking-[0.14em] text-ink-muted">
                      {writers.length === 1 ? 'Writer' : 'Writers'}
                    </dt>
                    <dd className="text-ink/90 leading-snug flex flex-wrap gap-x-1.5 gap-y-0.5">
                      {writers.map((name, i) => (
                        <span key={name} className="inline-flex items-baseline">
                          <button
                            type="button"
                            onClick={() => onDiscover({ kind: 'person', value: name })}
                            className="hover:underline cursor-pointer"
                          >
                            {name}
                          </button>
                          {i < writers.length - 1 && (
                            <span className="text-ink-muted" aria-hidden="true">,</span>
                          )}
                        </span>
                      ))}
                    </dd>
                  </div>
                )}
                {studios.length > 0 && (
                  <div className="flex flex-col gap-0.5">
                    <dt className="text-[11px] font-semibold uppercase tracking-[0.14em] text-ink-muted">
                      {studios.length === 1 ? 'Studio' : 'Studios'}
                    </dt>
                    <dd className="text-ink/90 leading-snug flex flex-wrap gap-x-1.5 gap-y-0.5">
                      {studios.map((name, i) => (
                        <span key={name} className="inline-flex items-baseline">
                          <button
                            type="button"
                            onClick={() => onDiscover({ kind: 'studio', value: name })}
                            className="hover:underline cursor-pointer"
                          >
                            {name}
                          </button>
                          {i < studios.length - 1 && (
                            <span className="text-ink-muted" aria-hidden="true">,</span>
                          )}
                        </span>
                      ))}
                    </dd>
                  </div>
                )}
                {formattedRelease && (
                  <div className="flex flex-col gap-0.5">
                    <dt className="text-[11px] font-semibold uppercase tracking-[0.14em] text-ink-muted">
                      {activeItem.kind === 'episode' ? 'Aired' : 'Released'}
                    </dt>
                    <dd className="text-ink/90 leading-snug tabular-nums">{formattedRelease}</dd>
                  </div>
                )}
              </dl>
            )}

            {/* Collections (only when Collections are enabled and item belongs to 1+) */}
            {collectionsEnabled && detail?.collections && detail.collections.length > 0 && onSelectCollection && (
              <div className="flex flex-wrap items-center gap-2 pt-0.5">
                <span className="text-[11px] font-semibold uppercase tracking-[0.14em] text-ink-muted mr-1">
                  Part of
                </span>
                {detail.collections.map((col) => (
                  <button
                    key={col.id}
                    type="button"
                    onClick={() => onSelectCollection(col.id)}
                    className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-surface hover:bg-elevated border border-tone/12 hover:border-tone/25 text-xs font-medium text-ink transition-colors cursor-pointer"
                  >
                    <FolderKanban className="w-3.5 h-3.5 text-ink-secondary" aria-hidden="true" />
                    <span>{col.name}</span>
                    <span className="text-ink-muted tabular-nums">({col.item_count})</span>
                  </button>
                ))}
              </div>
            )}

            {/* Media Info Modal Trigger */}
            {detail && (
              <div className="pt-1">
                <button
                  type="button"
                  onClick={() => setShowMediaInfo(true)}
                  className="inline-flex items-center gap-2 h-10 px-4 rounded-full bg-surface hover:bg-elevated border border-tone/[0.08] hover:border-tone/25 text-sm font-medium text-ink-secondary hover:text-ink transition-colors cursor-pointer"
                >
                  <Info className="w-3.5 h-3.5" aria-hidden="true" />
                  Media Info
                </button>
              </div>
            )}
          </div>

        {/* Clickable MKV Chapters (Jump straight to timestamp) */}
        {detail?.chapters && detail.chapters.length > 0 && (
          detail.chapters.some((ch) => Boolean(ch.thumbnail_url)) ? (
            <MediaShelf
              itemCount={detail.chapters.length}
              header={
                <h2 className="text-lg font-semibold tracking-[-0.02em] text-ink">
                  Chapters{' '}
                  <span className="text-sm font-normal text-ink-muted tabular-nums ml-1">
                    {detail.chapters.length}
                  </span>
                </h2>
              }
            >
              {detail.chapters.map((ch) => (
                <ChapterCard
                  key={ch.index}
                  chapter={ch}
                  bustSuffix={bustSuffix}
                  onSelect={() => launchPlayback(ch.start_ms)}
                />
              ))}
            </MediaShelf>
          ) : (
            <section className="space-y-3">
              <h2 className="text-lg font-semibold tracking-[-0.02em] text-ink">
                Chapters{' '}
                <span className="text-sm font-normal text-ink-muted tabular-nums ml-1">
                  {detail.chapters.length}
                </span>
              </h2>
              <div className="flex flex-wrap gap-2">
                {detail.chapters.map((ch) => (
                  <button
                    key={ch.index}
                    type="button"
                    onClick={() => launchPlayback(ch.start_ms)}
                    className="inline-flex items-center gap-2 px-3 py-1.5 rounded-xl bg-surface hover:bg-elevated border border-tone/[0.08] hover:border-tone/25 text-sm tabular-nums transition-colors cursor-pointer"
                  >
                    <Play className="w-3 h-3 fill-current text-ink-secondary" />
                    <span className="font-medium text-ink">{ch.title || `Chapter ${ch.index + 1}`}</span>
                    <span className="text-ink-muted">{formatDuration(ch.start_ms)}</span>
                  </button>
                ))}
              </div>
            </section>
          )
        )}

        {/* More from This Season Shelf (Episodes Only) */}
        {currentSeason && currentSeason.episodes.length > 1 && seriesDetail && (
          <MediaShelf
            itemCount={currentSeason.episodes.length}
            startIndex={currentSeason.episodes.findIndex((e) => e.item.id === itemId)}
            header={
              <button
                type="button"
                onClick={() => onSelectSeries(seriesDetail.library_id, seriesDetail.title)}
                className="group inline-flex items-center gap-1 text-lg font-semibold tracking-[-0.02em] text-ink hover:text-ink transition-colors cursor-pointer"
              >
                <span>
                  More from {seriesDetail.title}{' '}
                  {currentSeason.season_number === 0 ? 'Specials' : `Season ${currentSeason.season_number}`}
                </span>
                <ChevronRight className="w-4 h-4 text-ink-secondary group-hover:translate-x-0.5 transition-transform" />
              </button>
            }
          >
            {currentSeason.episodes.map(({ item: ep, progress: epProg }) => {
              const isCurrent = ep.id === itemId;
              const epWatched = Boolean(epProg?.completed);
              const epPct =
                epProg && epProg.duration_ms > 0
                  ? Math.min(100, Math.round((epProg.position_ms / epProg.duration_ms) * 100))
                  : 0;
              return (
                <button
                  key={ep.id}
                  type="button"
                  onClick={() => (isCurrent ? launchPlayback() : onSelectItem(ep))}
                  className={`group w-[228px] sm:w-[252px] shrink-0 snap-start text-left flex flex-col rounded-xl bg-surface border overflow-hidden transition-all duration-200 cursor-pointer ${
                    isCurrent
                      ? 'border-tone/40 ring-1 ring-tone/20'
                      : 'border-tone/[0.08] hover:border-tone/25 hover:-translate-y-0.5'
                  }`}
                >
                  <div className="relative aspect-video w-full bg-gradient-to-br from-elevated via-surface to-canvas overflow-hidden">
                    {ep.backdrop_url ? (
                      <img
                        src={ep.backdrop_url}
                        alt={ep.title}
                        loading="lazy"
                        className="w-full h-full object-cover group-hover:scale-[1.03] transition-transform duration-300"
                      />
                    ) : (
                      <div className="w-full h-full flex items-center justify-center">
                        <LuneMark alt="" className="w-8 h-8 opacity-30" />
                      </div>
                    )}
                    {isCurrent && (
                      <span className="absolute top-2 left-2 px-1.5 py-0.5 rounded bg-white text-[#09090B] text-[11px] font-semibold">
                        Viewing
                      </span>
                    )}
                    {epWatched && (
                      <span
                        title="Watched"
                        className="absolute top-2 right-2 inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-black/65 border border-white/20 text-[13px] font-semibold text-white backdrop-blur-md"
                      >
                        <Check className="w-3 h-3" strokeWidth={3} aria-hidden="true" />
                        Watched
                      </span>
                    )}
                    {epPct > 0 && !epWatched && (
                      <div className="absolute bottom-0 inset-x-0 h-1 bg-black/65">
                        <div className="h-full bg-white" style={{ width: `${epPct}%` }} />
                      </div>
                    )}
                  </div>
                  <div className="p-2.5 space-y-0.5">
                    <div className="text-sm font-medium text-ink truncate">
                      {ep.episode_number != null ? `${ep.episode_number}. ${ep.title}` : ep.title}
                    </div>
                    <div className="text-[13px] text-ink-muted tabular-nums">
                      {ep.duration_ms > 0 ? formatDuration(ep.duration_ms) : ''}
                    </div>
                  </div>
                </button>
              );
            })}
          </MediaShelf>
        )}

        {/* Cast & Crew Horizontal Shelf */}
        {cast.length > 0 && (
          <CastShelf
            title="Cast"
            people={cast}
            onSelectPerson={(name) => onDiscover({ kind: 'person', value: name })}
          />
        )}

        {/* Local "More Like This" Shelf */}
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
                <MediaCard item={it} onSelect={onSelectItem} />
              </div>
            ))}
          </MediaShelf>
        )}
      </div>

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

      {showEditor && isAdmin && detail && (
        <MetadataEditorModal
          eyebrow="Edit Metadata"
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
    </div>
  );
}
