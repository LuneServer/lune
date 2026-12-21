import { useEffect, useRef, useState, type FormEvent, type RefObject } from 'react';
import {
  Clapperboard,
  Flower2,
  FolderOpen,
  FolderPlus,
  MoreHorizontal,
  Music,
  Pencil,
  Plus,
  RefreshCw,
  RotateCcw,
  Trash2,
  Tv,
  X,
} from 'lucide-react';
import {
  api,
  ApiError,
  scanPercent,
  type CollectionsConfig,
  type Library,
  type MediaFolder,
  type RatingSource,
  type RatingsStatus,
} from '../../lib/api';
import { formatServerError } from '../../lib/errorMessage';
import { registerMenuTrigger } from '../../lib/useDialogFocus';
import { ConfirmDialog } from '../ConfirmDialog';
import { CompactRowsSkeleton } from '../LoadingSkeleton';
import { Switch } from '../Switch';
import { FormDialog } from './FormDialog';
import { MediaFolderInput } from './MediaFolderInput';
import { formatRelativeScanTime } from './maintenanceFormat';
import { PANEL, StatusDot, TONAL_PILL } from './ui';

/** A library's kind as a word, shown only when the name doesn't already say it. */
const KIND_WORD: Record<Library['kind'], string> = {
  movies: 'Movies',
  shows: 'TV',
  anime: 'Anime',
  music: 'Music',
  other: 'Other',
};

function LibraryKindIcon({ kind }: { kind: Library['kind'] }) {
  switch (kind) {
    case 'movies':
      return <Clapperboard className="w-5 h-5" aria-hidden="true" />;
    case 'shows':
      return <Tv className="w-5 h-5" aria-hidden="true" />;
    case 'anime':
      return <Flower2 className="w-5 h-5" aria-hidden="true" />;
    case 'music':
      return <Music className="w-5 h-5" aria-hidden="true" />;
    default:
      return <FolderOpen className="w-5 h-5" aria-hidden="true" />;
  }
}

function libraryPaths(lib: Library): string[] {
  if (lib.paths && lib.paths.length > 0) return lib.paths;
  return lib.root_path ? [lib.root_path] : [];
}

function parseIgnoreText(text: string): string[] {
  return text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
}

function formatIgnoreText(patterns?: string[]): string {
  return patterns && patterns.length > 0 ? patterns.join('\n') : '';
}

// Guesses a library type from a folder name ("TV Shows" -> shows) for the folder picker.
function guessKind(folderName: string): Library['kind'] | null {
  const n = folderName.toLowerCase();
  if (n.includes('anime')) return 'anime';
  if (/\b(tv|shows?|series)\b/.test(n)) return 'shows';
  if (/\b(movies?|films?)\b/.test(n)) return 'movies';
  if (/\b(music|audio)\b/.test(n)) return 'music';
  return null;
}

interface Props {
  libraries: Library[];
  loading?: boolean;
  addOpen?: boolean;
  onOpenAdd?: () => void;
  onCloseAdd?: () => void;
  addTriggerRef?: RefObject<HTMLButtonElement | null>;
  onLibrariesChanged: () => void;
  onRefreshTelemetry: () => void;
  onCollectionsConfigChange?: (enabled: boolean) => void;
  onRatingsSourcesChange?: (sources: RatingSource[]) => void;
}

export function ConsoleLibraries({
  libraries,
  loading = false,
  addOpen = false,
  onOpenAdd,
  onCloseAdd,
  addTriggerRef,
  onLibrariesChanged,
  onRefreshTelemetry,
  onCollectionsConfigChange,
  onRatingsSourcesChange,
}: Props) {
  // Add library dialog state
  const [name, setName] = useState('');
  const [kind, setKind] = useState<Library['kind']>('movies');
  const [paths, setPaths] = useState<string[]>(['']);
  const [showAddIgnores, setShowAddIgnores] = useState(false);
  const [ignoreText, setIgnoreText] = useState('');
  const [nameErr, setNameErr] = useState('');
  const [pathErr, setPathErr] = useState('');
  const [formErr, setFormErr] = useState('');
  const [creating, setCreating] = useState(false);
  const addNameInputRef = useRef<HTMLInputElement>(null);

  // Per-row state
  const [busyID, setBusyID] = useState('');
  const [expandedErrors, setExpandedErrors] = useState<Set<string>>(new Set());
  const [menuFor, setMenuFor] = useState('');
  const [confirmRescanFor, setConfirmRescanFor] = useState('');
  const [confirmDeleteLib, setConfirmDeleteLib] = useState<Library | null>(null);
  const [deleteErr, setDeleteErr] = useState('');
  const [editingID, setEditingID] = useState('');
  const [editName, setEditName] = useState('');
  const [editPaths, setEditPaths] = useState<string[]>(['']);
  const [editIgnoreText, setEditIgnoreText] = useState('');
  const [savingEdit, setSavingEdit] = useState(false);
  const [editNameErr, setEditNameErr] = useState('');
  const [editPathErr, setEditPathErr] = useState('');
  const [editErr, setEditErr] = useState('');
  const menuRef = useRef<HTMLDivElement>(null);
  const menuButtonRef = useRef<HTMLButtonElement>(null);
  const menuPanelRef = useRef<HTMLDivElement>(null);

  // Collections settings
  const [collectionsCfg, setCollectionsCfg] = useState<CollectionsConfig | null>(null);
  const [savingCollections, setSavingCollections] = useState(false);
  const [collectionsErr, setCollectionsErr] = useState('');

  // External ratings settings (compact summary with in-place expand)
  const [ratingsStatus, setRatingsStatus] = useState<RatingsStatus | null>(null);
  const [ratingsExpanded, setRatingsExpanded] = useState(false);
  const [mdblistKeyInput, setMdblistKeyInput] = useState('');
  const [savingRatings, setSavingRatings] = useState(false);
  const [testingMDBList, setTestingMDBList] = useState(false);
  const [ratingsMsg, setRatingsMsg] = useState('');
  const [ratingsErr, setRatingsErr] = useState('');

  useEffect(() => {
    let active = true;
    api
      .adminGetCollectionsConfig()
      .then((cfg) => {
        if (active) setCollectionsCfg(cfg);
      })
      .catch(() => {});
    api
      .adminGetRatings()
      .then((st) => {
        if (active) setRatingsStatus(st);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, []);

  function resetAddForm() {
    setName('');
    setKind('movies');
    setPaths(['']);
    setIgnoreText('');
    setShowAddIgnores(false);
    setNameErr('');
    setPathErr('');
    setFormErr('');
  }

  const addDirty =
    name.trim() !== '' ||
    paths.some((p) => p.trim() !== '') ||
    ignoreText.trim() !== '';

  async function saveRatingsConfig(opts: {
    imdb_enabled: boolean;
    mdblist_api_key?: string;
    clear_mdblist_api_key?: boolean;
  }) {
    if (savingRatings) return;
    setSavingRatings(true);
    setRatingsErr('');
    setRatingsMsg('');
    try {
      const updated = await api.adminUpdateRatingsConfig(opts);
      setRatingsStatus(updated);
      setMdblistKeyInput('');
      onRatingsSourcesChange?.(updated.available_sources);
      const startsSync =
        Boolean(opts.mdblist_api_key) || (opts.imdb_enabled && !ratingsStatus?.config.imdb_enabled);
      setRatingsMsg(
        startsSync ? 'Ratings settings saved. Refreshing ratings in the background.' : 'Ratings settings saved.',
      );
    } catch (err) {
      setRatingsErr(
        err instanceof ApiError ? formatServerError(err.message, 'Couldn’t save ratings settings.') : 'Couldn’t save ratings settings.',
      );
    } finally {
      setSavingRatings(false);
    }
  }

  async function handleTestMDBList() {
    if (testingMDBList) return;
    setTestingMDBList(true);
    setRatingsErr('');
    setRatingsMsg('');
    try {
      const res = await api.adminTestMDBList(mdblistKeyInput.trim() || undefined);
      if (res.ok) {
        setRatingsMsg(res.message || 'Connected to MDBList.');
      } else {
        setRatingsErr(res.message || 'Couldn’t connect to MDBList.');
      }
    } catch (err) {
      setRatingsErr(
        err instanceof ApiError ? formatServerError(err.message, 'Couldn’t test the MDBList key.') : 'Couldn’t test the MDBList key.',
      );
    } finally {
      setTestingMDBList(false);
    }
  }

  async function updateCollectionsConfig(patch: Partial<CollectionsConfig>) {
    if (savingCollections) return;
    setSavingCollections(true);
    setCollectionsErr('');
    try {
      const updated = await api.adminSaveCollectionsConfig(patch);
      setCollectionsCfg(updated);
      onCollectionsConfigChange?.(updated.enabled);
      onRefreshTelemetry();
    } catch (err) {
      setCollectionsErr(
        err instanceof ApiError ? formatServerError(err.message, 'Couldn’t save collections settings.') : 'Couldn’t save collections settings.',
      );
    } finally {
      setSavingCollections(false);
    }
  }

  useEffect(() => {
    if (!menuFor) return;
    registerMenuTrigger(menuPanelRef.current, menuButtonRef.current);
    const onPointerDown = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) setMenuFor('');
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setMenuFor('');
        menuButtonRef.current?.focus();
      }
    };
    window.addEventListener('mousedown', onPointerDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('mousedown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [menuFor]);

  const hasRunningScan = libraries.some((l) => l.scan?.running);
  const onLibrariesChangedRef = useRef(onLibrariesChanged);
  onLibrariesChangedRef.current = onLibrariesChanged;

  useEffect(() => {
    if (!hasRunningScan) return;
    const timer = window.setInterval(() => {
      onLibrariesChangedRef.current();
    }, 2500);
    return () => window.clearInterval(timer);
  }, [hasRunningScan]);

  const watchedScansRef = useRef<Set<string>>(new Set());
  useEffect(() => {
    const watched = watchedScansRef.current;
    if (watched.size === 0) return;
    for (const lib of libraries) {
      if (!watched.has(lib.id) || !lib.scan || lib.scan.running) continue;
      watched.delete(lib.id);
      if (lib.scan.errors > 0) {
        setExpandedErrors((prev) => new Set(prev).add(lib.id));
      }
    }
  }, [libraries]);

  async function startScan(id: string, force: boolean) {
    try {
      const st = await api.scanLibrary(id, false, force);
      if (st.running) watchedScansRef.current.add(id);
    } catch (err) {
      if (!(err instanceof ApiError)) throw err;
    }
    onLibrariesChanged();
    onRefreshTelemetry();
  }

  function toggleErrors(id: string) {
    setExpandedErrors((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  function handlePickAddFolder(index: number, folder: MediaFolder) {
    setPaths((prev) => prev.map((p, i) => (i === index ? folder.path : p)));
    setPathErr('');
    if (index === 0 && !name.trim()) {
      setName(folder.name.charAt(0).toUpperCase() + folder.name.slice(1));
      setNameErr('');
      const guessed = guessKind(folder.name);
      if (guessed) setKind(guessed);
    }
  }

  function updateAddPath(index: number, value: string) {
    setPaths((prev) => prev.map((p, i) => (i === index ? value : p)));
    if (pathErr) setPathErr('');
  }

  function addExtraPathRow() {
    setPaths((prev) => [...prev, '']);
  }

  function removeAddPathRow(index: number) {
    setPaths((prev) => (prev.length <= 1 ? prev : prev.filter((_, i) => i !== index)));
  }

  async function handleAddLibrary(e: FormEvent) {
    e.preventDefault();
    if (creating) return;
    const cleanedName = name.trim();
    const cleanedPaths = paths.map((p) => p.trim()).filter(Boolean);
    let invalid = false;
    if (!cleanedName) {
      setNameErr('Give this library a name.');
      invalid = true;
    } else {
      setNameErr('');
    }
    if (cleanedPaths.length === 0) {
      setPathErr('Choose or type at least one folder.');
      invalid = true;
    } else {
      setPathErr('');
    }
    if (invalid) return;

    setFormErr('');
    setCreating(true);
    let lib: Library;
    try {
      const ignorePatterns = parseIgnoreText(ignoreText);
      lib = await api.createLibrary({
        name: cleanedName,
        kind,
        root_path: cleanedPaths[0],
        paths: cleanedPaths,
        ignore_patterns: ignorePatterns,
      });
      resetAddForm();
      onCloseAdd?.();
      onLibrariesChanged();
      onRefreshTelemetry();
    } catch (err) {
      const msg =
        err instanceof ApiError
          ? formatServerError(err.message, 'Couldn’t add this library.')
          : 'Couldn’t add this library.';
      if (/path|folder|dir/i.test(msg)) setPathErr(msg);
      else if (/name/i.test(msg)) setNameErr(msg);
      else setFormErr(msg);
      return;
    } finally {
      setCreating(false);
    }

    setBusyID(lib.id);
    try {
      await startScan(lib.id, false).catch(() => undefined);
    } finally {
      setBusyID('');
    }
  }

  function startEditLibrary(lib: Library) {
    setMenuFor('');
    setConfirmRescanFor('');
    setEditingID(lib.id);
    setEditName(lib.name);
    const curPaths = libraryPaths(lib);
    setEditPaths(curPaths.length > 0 ? curPaths : ['']);
    setEditIgnoreText(formatIgnoreText(lib.ignore_patterns));
    setEditNameErr('');
    setEditPathErr('');
    setEditErr('');
  }

  function cancelEditLibrary() {
    setEditingID('');
    setEditNameErr('');
    setEditPathErr('');
    setEditErr('');
  }

  async function handleSaveEdit(libId: string, andScan: boolean) {
    if (savingEdit) return;
    const cleanedName = editName.trim();
    const cleanedPaths = editPaths.map((p) => p.trim()).filter(Boolean);
    let invalid = false;
    if (!cleanedName) {
      setEditNameErr('Give this library a name.');
      invalid = true;
    } else {
      setEditNameErr('');
    }
    if (cleanedPaths.length === 0) {
      setEditPathErr('Keep at least one folder in this library.');
      invalid = true;
    } else {
      setEditPathErr('');
    }
    if (invalid) return;

    setSavingEdit(true);
    setEditErr('');
    try {
      await api.updateLibrary(libId, {
        name: cleanedName,
        paths: cleanedPaths,
        ignore_patterns: parseIgnoreText(editIgnoreText),
      });
      setEditingID('');
      onLibrariesChanged();
      onRefreshTelemetry();
    } catch (err) {
      const msg =
        err instanceof ApiError
          ? formatServerError(err.message, 'Couldn’t save changes.')
          : 'Couldn’t save changes.';
      if (/path|folder|dir/i.test(msg)) setEditPathErr(msg);
      else if (/name/i.test(msg)) setEditNameErr(msg);
      else setEditErr(msg);
      return;
    } finally {
      setSavingEdit(false);
    }

    if (andScan) {
      await handleScan(libId, false);
    }
  }

  const foldersRefreshKey = libraries
    .flatMap((l) => libraryPaths(l))
    .join('|');
  const addIgnoreCount = parseIgnoreText(ignoreText).length;

  async function handleScan(id: string, force = false) {
    setBusyID(id);
    try {
      await startScan(id, force);
    } finally {
      setBusyID('');
    }
  }

  async function handleDeleteLibrary(id: string) {
    setBusyID(id);
    setDeleteErr('');
    try {
      await api.deleteLibrary(id);
      setConfirmDeleteLib(null);
      if (editingID === id) cancelEditLibrary();
      onLibrariesChanged();
      onRefreshTelemetry();
    } catch (err) {
      setDeleteErr(
        err instanceof ApiError
          ? formatServerError(err.message, 'Couldn’t remove this library.')
          : 'Couldn’t remove this library.',
      );
    } finally {
      setBusyID('');
    }
  }

  const ratingsSummary = (() => {
    if (!ratingsStatus) return 'IMDb ratings are built in, and you can add an MDBList key for Rotten Tomatoes and Metacritic.';
    const imdbCount = ratingsStatus.stats.imdb;
    const hasMDB = ratingsStatus.config.has_mdblist_api_key;
    if (ratingsStatus.config.imdb_enabled) {
      const imdbPart = imdbCount > 0 ? `IMDb is on, ${imdbCount} ${imdbCount === 1 ? 'title' : 'titles'} matched.` : 'IMDb is on.';
      if (hasMDB) {
        const extra = [
          ratingsStatus.stats.rt_critic > 0 ? `${ratingsStatus.stats.rt_critic} Rotten Tomatoes` : '',
          ratingsStatus.stats.metacritic > 0 ? `${ratingsStatus.stats.metacritic} Metacritic` : '',
        ].filter(Boolean);
        return extra.length > 0
          ? `${imdbPart} MDBList is connected (${extra.join(' · ')}).`
          : `${imdbPart} MDBList is connected.`;
      }
      return `${imdbPart} Add a free MDBList key for Rotten Tomatoes and Metacritic.`;
    }
    return hasMDB
      ? 'IMDb ratings are off. MDBList is connected for Rotten Tomatoes and Metacritic.'
      : 'Ratings are turned off.';
  })();

  return (
    <div className="space-y-6">
      {/* Existing Libraries (first) */}
      <div className={`${PANEL} px-5 sm:px-6 py-2.5`}>
        {loading && libraries.length === 0 ? (
          <div className="py-3">
            <CompactRowsSkeleton count={3} />
          </div>
        ) : libraries.length === 0 ? (
          <div className="py-10 text-center space-y-3">
            <p className="text-sm text-ink-secondary">No libraries yet. Add a folder of films or shows to get started.</p>
            {onOpenAdd && (
              <button
                type="button"
                onClick={onOpenAdd}
                className="inline-flex items-center gap-1.5 rounded-full bg-accent hover:bg-accent-hover text-on-accent font-semibold text-sm h-11 px-5 transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
              >
                <Plus className="w-4 h-4" aria-hidden="true" />
                Add library
              </button>
            )}
          </div>
        ) : (
          <div className="divide-y divide-tone/[0.08]">
            {libraries.map((lib) => {
              const scanning = !!lib.scan?.running;
              const pct = scanPercent(lib.scan);
              const allPaths = libraryPaths(lib);
              const ignoreCount = lib.ignore_patterns?.length ?? 0;
              const isEditing = editingID === lib.id;
              const scannedAgo = lib.scan?.finished_at ? formatRelativeScanTime(lib.scan.finished_at) : '';

              return (
                <div key={lib.id} className="py-4 flex flex-wrap items-center gap-x-3.5 gap-y-3">
                  {/* Kind icon + name + paths */}
                  <div className="flex items-center gap-3.5 min-w-0 flex-1">
                    <span className="w-11 h-11 rounded-xl bg-tone/[0.07] grid place-items-center shrink-0 text-ink">
                      <LibraryKindIcon kind={lib.kind} />
                    </span>
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="text-[15px] font-semibold text-ink">{lib.name}</span>
                        {!lib.name.toLowerCase().includes(KIND_WORD[lib.kind].toLowerCase()) && (
                          <span className="px-2 py-0.5 rounded-md bg-tone/[0.08] text-xs font-medium text-ink-secondary">
                            {KIND_WORD[lib.kind]}
                          </span>
                        )}
                        <span className="text-sm tabular-nums text-ink-secondary">
                          {lib.item_count} {lib.item_count === 1 ? 'item' : 'items'}
                        </span>
                        {ignoreCount > 0 && (
                          <span className="px-2 py-0.5 rounded-md bg-tone/[0.08] text-xs font-medium text-ink-secondary tabular-nums">
                            {ignoreCount} ignore {ignoreCount === 1 ? 'rule' : 'rules'}
                          </span>
                        )}
                      </div>
                      {allPaths.length > 0 && (
                        <div className="mt-0.5 space-y-0.5">
                          {allPaths.map((p) => (
                            <div key={p} title={p} className="font-mono text-xs text-ink-secondary truncate">
                              {p}
                            </div>
                          ))}
                        </div>
                      )}
                      {lib.scan && lib.scan.errors > 0 && lib.scan.last_error && !expandedErrors.has(lib.id) && (
                        <button
                          type="button"
                          onClick={() => toggleErrors(lib.id)}
                          className="mt-1 block max-w-full text-left text-xs font-mono text-danger hover:underline truncate cursor-pointer"
                        >
                          {lib.scan.last_error}
                        </button>
                      )}
                    </div>
                  </div>

                  {/* Scan status */}
                  <div className="w-full sm:w-auto lg:w-48 flex items-center gap-2 text-[13px] text-ink-secondary tabular-nums shrink-0 pl-[58px] sm:pl-0">
                    {scanning ? (
                      <>
                        <StatusDot tone="live" pulse />
                        <span className="text-telemetry font-medium">
                          {pct === null ? 'Scanning…' : `Scanning ${pct}%`}
                        </span>
                      </>
                    ) : lib.scan && lib.scan.errors > 0 ? (
                      <button
                        type="button"
                        onClick={() => toggleErrors(lib.id)}
                        className="inline-flex items-center gap-2 text-warning hover:underline cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55 rounded"
                      >
                        <StatusDot tone="warning" />
                        <span>
                          {lib.scan.errors} scan {lib.scan.errors === 1 ? 'error' : 'errors'}
                          {expandedErrors.has(lib.id) ? ' ▴' : ' ▾'}
                        </span>
                      </button>
                    ) : scannedAgo ? (
                      <>
                        <StatusDot tone="healthy" />
                        <span>Scanned {scannedAgo}</span>
                      </>
                    ) : (
                      <>
                        <StatusDot tone="idle" />
                        <span>Not scanned yet</span>
                      </>
                    )}
                  </div>

                  {/* Actions */}
                  <div className="flex items-center gap-2 shrink-0 pl-[58px] sm:pl-0">
                    <button
                      type="button"
                      disabled={busyID === lib.id || scanning}
                      onClick={() => handleScan(lib.id, false)}
                      className={TONAL_PILL}
                    >
                      <RefreshCw
                        className={`w-4 h-4 ${busyID === lib.id || scanning ? 'motion-safe:animate-spin' : ''}`}
                        aria-hidden="true"
                      />
                      {scanning ? (pct === null ? 'Scanning…' : `Scanning… ${pct}%`) : 'Scan now'}
                    </button>

                    <div className="relative" ref={menuFor === lib.id ? menuRef : undefined}>
                      <button
                        ref={menuFor === lib.id ? menuButtonRef : undefined}
                        type="button"
                        aria-label={`More actions for ${lib.name}`}
                        aria-haspopup="menu"
                        aria-expanded={menuFor === lib.id}
                        title="More actions"
                        onClick={() => setMenuFor((v) => (v === lib.id ? '' : lib.id))}
                        className={`inline-flex items-center justify-center w-11 h-11 rounded-full transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55 ${
                          menuFor === lib.id || isEditing
                            ? 'bg-tone/12 text-ink'
                            : 'text-ink-secondary hover:text-ink hover:bg-tone/10'
                        }`}
                      >
                        <MoreHorizontal className="w-[18px] h-[18px]" aria-hidden="true" />
                      </button>
                      {menuFor === lib.id && (
                        <div
                          ref={menuPanelRef}
                          role="menu"
                          className="absolute right-0 top-12 z-30 w-60 rounded-[22px] bg-surface/95 backdrop-blur-xl backdrop-saturate-150 border border-tone/12 shadow-2xl p-1.5"
                        >
                          <button
                            type="button"
                            role="menuitem"
                            onClick={() => (isEditing ? cancelEditLibrary() : startEditLibrary(lib))}
                            className="w-full flex items-center gap-2.5 h-10 px-3 rounded-[14px] text-sm font-medium text-ink hover:bg-tone/10 transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
                          >
                            <Pencil className="w-4 h-4 text-ink-secondary shrink-0" aria-hidden="true" />
                            Edit folders and name
                          </button>
                          <button
                            type="button"
                            role="menuitem"
                            disabled={busyID === lib.id || scanning}
                            onClick={() => {
                              setMenuFor('');
                              setConfirmRescanFor(lib.id);
                            }}
                            className="w-full flex items-center gap-2.5 h-10 px-3 rounded-[14px] text-sm font-medium text-ink hover:bg-tone/10 transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
                          >
                            <RotateCcw className="w-4 h-4 text-ink-secondary shrink-0" aria-hidden="true" />
                            Re-scan every file
                          </button>
                          <div className="my-1 border-t border-tone/[0.08]" role="separator" />
                          <button
                            type="button"
                            role="menuitem"
                            disabled={busyID === lib.id}
                            onClick={() => {
                              setMenuFor('');
                              setDeleteErr('');
                              setConfirmDeleteLib(lib);
                            }}
                            className="w-full flex items-center gap-2.5 h-10 px-3 rounded-[14px] text-sm font-medium text-danger hover:bg-danger/10 transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
                          >
                            <Trash2 className="w-4 h-4 shrink-0" aria-hidden="true" />
                            Remove library…
                          </button>
                        </div>
                      )}
                    </div>
                  </div>

                  {/* Inline Edit Panel */}
                  {isEditing && (
                    <div
                      role="region"
                      aria-label={`Edit ${lib.name}`}
                      className="basis-full rounded-2xl border border-tone/12 bg-canvas p-4 space-y-4"
                    >
                      <div className="space-y-1.5">
                        <label htmlFor={`edit-lib-name-${lib.id}`} className="block text-[13px] font-medium text-ink">
                          Library name
                        </label>
                        <input
                          id={`edit-lib-name-${lib.id}`}
                          type="text"
                          maxLength={64}
                          aria-invalid={Boolean(editNameErr)}
                          value={editName}
                          onChange={(e) => {
                            setEditName(e.target.value);
                            if (editNameErr) setEditNameErr('');
                          }}
                          className="w-full max-w-sm rounded-xl bg-surface border border-tone/12 h-11 px-3.5 text-sm text-ink focus:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
                        />
                        {editNameErr && <p className="text-xs text-danger">{editNameErr}</p>}
                      </div>

                      <div className="space-y-2">
                        <div className="text-[13px] font-medium text-ink">Folders</div>
                        <div className="space-y-2">
                          {editPaths.map((p, idx) => (
                            <div key={idx} className="flex items-center gap-2">
                              <MediaFolderInput
                                value={p}
                                onChange={(val) => {
                                  setEditPaths((prev) => prev.map((cur, i) => (i === idx ? val : cur)));
                                  if (editPathErr) setEditPathErr('');
                                }}
                                onPick={(folder) => {
                                  setEditPaths((prev) => prev.map((cur, i) => (i === idx ? folder.path : cur)));
                                  if (editPathErr) setEditPathErr('');
                                }}
                                placeholderLeaf={lib.kind}
                                refreshKey={foldersRefreshKey}
                                allowLibraryId={lib.id}
                                ariaLabel={`Folder ${idx + 1} for ${lib.name}`}
                                className="flex-1 min-w-0 max-w-xl"
                              />
                              {editPaths.length > 1 && (
                                <button
                                  type="button"
                                  aria-label="Remove folder"
                                  title="Remove folder"
                                  onClick={() =>
                                    setEditPaths((prev) => (prev.length <= 1 ? prev : prev.filter((_, i) => i !== idx)))
                                  }
                                  className="inline-flex items-center justify-center w-11 h-11 rounded-full text-ink-secondary hover:text-danger hover:bg-danger/10 transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
                                >
                                  <X className="w-4 h-4" />
                                </button>
                              )}
                            </div>
                          ))}
                        </div>
                        {editPathErr && <p className="text-xs text-danger">{editPathErr}</p>}
                        <button
                          type="button"
                          onClick={() => setEditPaths((prev) => [...prev, ''])}
                          className="inline-flex items-center gap-1.5 rounded-full bg-tone/[0.08] hover:bg-tone/[0.14] text-sm font-medium text-ink h-11 px-4 transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
                        >
                          <Plus className="w-3.5 h-3.5" aria-hidden="true" />
                          Add folder
                        </button>
                      </div>

                      <div className="space-y-1.5">
                        <label htmlFor={`edit-lib-ignores-${lib.id}`} className="block text-[13px] font-medium text-ink">
                          Files and folders to skip
                        </label>
                        <textarea
                          id={`edit-lib-ignores-${lib.id}`}
                          rows={4}
                          value={editIgnoreText}
                          onChange={(e) => setEditIgnoreText(e.target.value)}
                          placeholder={'Extras/\nFeaturettes/\n*.sample.mkv\n!keep.mkv'}
                          className="w-full max-w-xl rounded-xl bg-surface border border-tone/12 px-3.5 py-2 text-sm font-mono text-ink placeholder:text-ink-secondary focus:outline-none focus-visible:ring-2 resize-y focus-visible:ring-tone/55"
                        />
                        <p className="text-[13px] text-ink-secondary">
                          One pattern per line. Any <code className="font-mono">.luneignore</code> files inside your
                          folders are also respected.
                        </p>
                      </div>

                      {editErr && (
                        <div className="rounded-2xl bg-danger/10 border border-danger/30 px-3 py-2 text-sm text-danger">
                          {editErr}
                        </div>
                      )}

                      <div className="flex flex-wrap items-center gap-2">
                        <button
                          type="button"
                          disabled={savingEdit}
                          onClick={() => void handleSaveEdit(lib.id, false)}
                          className="rounded-full bg-accent hover:bg-accent-hover disabled:opacity-50 text-sm font-semibold text-on-accent h-11 px-5 transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
                        >
                          {savingEdit ? 'Saving…' : 'Save changes'}
                        </button>
                        <button
                          type="button"
                          disabled={savingEdit || scanning}
                          onClick={() => void handleSaveEdit(lib.id, true)}
                          className={TONAL_PILL}
                        >
                          Save &amp; scan
                        </button>
                        <button
                          type="button"
                          disabled={savingEdit}
                          onClick={cancelEditLibrary}
                          className="rounded-full text-sm font-medium text-ink-secondary hover:text-ink hover:bg-tone/10 h-11 px-4 transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
                        >
                          Cancel
                        </button>
                      </div>
                    </div>
                  )}

                  {/* Inline Re-scan Confirmation */}
                  {confirmRescanFor === lib.id && !scanning && (
                    <div
                      role="alertdialog"
                      aria-label={`Re-scan every file in ${lib.name}`}
                      className="basis-full rounded-2xl border border-tone/12 bg-canvas p-4 space-y-3"
                    >
                      <p className="text-sm text-ink-secondary leading-relaxed">
                        <span className="font-medium text-ink">Re-scan every file in {lib.name}?</span> Lune will
                        re-read every video file and look up details on TMDB again, which can take a while for large
                        libraries. Any edits or matches you made by hand are kept.
                      </p>
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => {
                            setConfirmRescanFor('');
                            void handleScan(lib.id, true);
                          }}
                          className="rounded-full bg-accent hover:bg-accent-hover text-sm font-semibold text-on-accent px-4 transition-colors cursor-pointer h-11 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
                        >
                          Re-scan every file
                        </button>
                        <button
                          type="button"
                          onClick={() => setConfirmRescanFor('')}
                          className="rounded-full text-sm font-medium text-ink-secondary hover:text-ink hover:bg-tone/10 px-4 transition-colors cursor-pointer h-11 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
                        >
                          Cancel
                        </button>
                      </div>
                    </div>
                  )}

                  {/* Live Scan Progress Bar */}
                  {scanning && (
                    <div
                      className="basis-full h-1 rounded-full bg-elevated overflow-hidden"
                      role="progressbar"
                      aria-label={`Scanning ${lib.name}`}
                      aria-valuemin={0}
                      aria-valuemax={100}
                      aria-valuenow={pct ?? undefined}
                    >
                      <div
                        className={`h-full rounded-full bg-telemetry ${
                          pct === null ? 'w-1/3 motion-safe:animate-pulse' : 'transition-[width] duration-500'
                        }`}
                        style={pct === null ? undefined : { width: `${pct}%` }}
                      />
                    </div>
                  )}

                  {/* Expanded Scan Errors */}
                  {lib.scan && lib.scan.errors > 0 && expandedErrors.has(lib.id) && (
                    <div className="basis-full rounded-2xl bg-canvas border border-warning/25 p-3.5 space-y-2">
                      <div className="text-sm font-medium text-warning">
                        {lib.scan.errors} {lib.scan.errors === 1 ? 'file' : 'files'} couldn’t be read during the last scan
                      </div>
                      {lib.scan.error_samples && lib.scan.error_samples.length > 0 ? (
                        <ul className="space-y-1.5">
                          {lib.scan.error_samples.map((e, i) => (
                            <li key={i} className="text-[13px] font-mono leading-relaxed">
                              {e.path && <div className="text-ink-secondary break-all">{e.path}</div>}
                              <div className="text-danger break-words">{e.message}</div>
                            </li>
                          ))}
                        </ul>
                      ) : lib.scan.last_error ? (
                        <div className="text-[13px] font-mono text-danger break-words">{lib.scan.last_error}</div>
                      ) : (
                        <div className="text-[13px] text-ink-secondary">
                          No details were recorded for that scan. Run a scan again to see which files had trouble.
                        </div>
                      )}
                      {lib.scan.error_samples && lib.scan.errors > lib.scan.error_samples.length && (
                        <div className="text-[13px] text-ink-secondary">
                          Showing the first {lib.scan.error_samples.length} of {lib.scan.errors}.
                        </div>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Collections Card */}
      <div className={`${PANEL} p-5 sm:p-6`}>
        <h2 className="text-[17px] font-semibold tracking-[-0.01em] text-ink">Collections</h2>
        <div className="divide-y divide-tone/[0.08] mt-1">
          <div className="py-4 flex items-start sm:items-center justify-between gap-4">
            <div className="min-w-0 flex-1">
              <div className="text-sm font-medium text-ink">Show collections</div>
              <p className="text-[13px] text-ink-secondary mt-0.5">
                Group films into sagas or your own sets.
              </p>
            </div>
            <Switch
              checked={Boolean(collectionsCfg?.enabled)}
              loading={!collectionsCfg}
              disabled={savingCollections}
              onChange={(enabled) => updateCollectionsConfig({ enabled })}
              label="Show collections"
            />
          </div>

          <div className="pt-4 flex items-start sm:items-center justify-between gap-4">
            <div className="min-w-0 flex-1">
              <div className="text-sm font-medium text-ink">Create them from TMDB</div>
              <p className="text-[13px] text-ink-secondary mt-0.5">
                Films in a known series are grouped when they are scanned.
              </p>
            </div>
            <Switch
              checked={Boolean(collectionsCfg?.auto_tmdb_collections && collectionsCfg?.enabled)}
              loading={!collectionsCfg}
              disabled={savingCollections || !collectionsCfg?.enabled}
              onChange={(auto_tmdb_collections) => updateCollectionsConfig({ auto_tmdb_collections })}
              label="Create collections from TMDB"
            />
          </div>
        </div>

        {collectionsErr && (
          <div className="mt-4 rounded-2xl bg-danger/10 border border-danger/30 px-3 py-2 text-sm text-danger">
            {collectionsErr}
          </div>
        )}
      </div>

      {/* Ratings Card (compact summary matching mockup, opens settings in place) */}
      <div className={`${PANEL} p-5 sm:p-6 space-y-4`}>
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="min-w-0 flex-1">
            <h2 className="text-[17px] font-semibold tracking-[-0.01em] text-ink">Ratings</h2>
            <p className="text-[13px] text-ink-secondary mt-0.5 leading-relaxed">{ratingsSummary}</p>
            {(ratingsStatus?.last_sync?.imdb_error || ratingsStatus?.last_sync?.mdblist_error) && (
              <p className="text-[13px] text-danger mt-1">
                Last refresh failed:{' '}
                {[ratingsStatus.last_sync.imdb_error, ratingsStatus.last_sync.mdblist_error].filter(Boolean).join(' · ')}
              </p>
            )}
          </div>
          <button
            type="button"
            aria-expanded={ratingsExpanded}
            onClick={() => setRatingsExpanded((v) => !v)}
            className={TONAL_PILL}
          >
            {ratingsExpanded
              ? 'Done'
              : ratingsStatus?.config.has_mdblist_api_key
                ? 'Manage ratings'
                : 'Set up MDBList'}
          </button>
        </div>

        {ratingsExpanded && ratingsStatus && (
          <div className="pt-4 border-t border-tone/[0.08] space-y-4">
            <div className="flex items-start sm:items-center justify-between gap-4">
              <div className="min-w-0 flex-1">
                <div className="text-sm font-medium text-ink">IMDb ratings</div>
                <p className="text-[13px] text-ink-secondary mt-0.5">
                  Included automatically without an API key ({ratingsStatus.stats.imdb} titles matched).
                  {ratingsStatus.last_sync
                    ? ` Last refreshed ${formatRelativeScanTime(ratingsStatus.last_sync.finished_at)}.`
                    : ''}
                </p>
              </div>
              <Switch
                checked={ratingsStatus.config.imdb_enabled}
                disabled={savingRatings}
                onChange={(imdb_enabled) => saveRatingsConfig({ imdb_enabled })}
                label="IMDb ratings"
              />
            </div>

            <div className="pt-4 border-t border-tone/[0.08] space-y-2.5">
              <div>
                <div className="text-sm font-medium text-ink">MDBList API key</div>
                <p className="text-[13px] text-ink-secondary mt-0.5">
                  Optional. Adds Rotten Tomatoes and Metacritic scores for everyone. Free keys allow up to 1,000
                  lookups a day.
                  {ratingsStatus.config.has_mdblist_api_key && (
                    <span>
                      {' '}
                      ({ratingsStatus.stats.rt_critic} critics · {ratingsStatus.stats.rt_audience} audience ·{' '}
                      {ratingsStatus.stats.metacritic} Metacritic)
                    </span>
                  )}
                </p>
              </div>

              {ratingsStatus.config.mdblist_from_env ? (
                <div className="text-xs text-ink-secondary">
                  Set through the <code className="font-mono">LUNE_MDBLIST_API_KEY</code> environment variable.
                </div>
              ) : (
                <div className="flex flex-wrap items-center gap-2">
                  <input
                    type="password"
                    value={mdblistKeyInput}
                    onChange={(e) => {
                      setMdblistKeyInput(e.target.value);
                      if (ratingsErr) setRatingsErr('');
                    }}
                    placeholder={
                      ratingsStatus.config.has_mdblist_api_key
                        ? '•••••••• (saved — paste a new key to replace)'
                        : 'Paste MDBList API key'
                    }
                    autoComplete="off"
                    className="flex-1 min-w-[220px] rounded-xl bg-canvas border border-tone/12 h-11 px-3.5 text-sm text-ink placeholder:text-ink-secondary focus:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
                  />
                  <button
                    type="button"
                    disabled={savingRatings || !mdblistKeyInput.trim()}
                    onClick={() =>
                      saveRatingsConfig({
                        imdb_enabled: ratingsStatus.config.imdb_enabled,
                        mdblist_api_key: mdblistKeyInput.trim(),
                      })
                    }
                    className="inline-flex items-center rounded-full bg-accent hover:bg-accent-hover disabled:opacity-45 text-on-accent text-sm font-semibold h-11 px-4 transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
                  >
                    Save key
                  </button>
                  <button
                    type="button"
                    disabled={testingMDBList || (!mdblistKeyInput.trim() && !ratingsStatus.config.has_mdblist_api_key)}
                    onClick={handleTestMDBList}
                    className={TONAL_PILL}
                  >
                    {testingMDBList ? 'Testing…' : 'Test'}
                  </button>
                  {ratingsStatus.config.has_mdblist_api_key && (
                    <button
                      type="button"
                      disabled={savingRatings}
                      onClick={() =>
                        saveRatingsConfig({
                          imdb_enabled: ratingsStatus.config.imdb_enabled,
                          clear_mdblist_api_key: true,
                        })
                      }
                      className="rounded-full bg-danger/10 hover:bg-danger/20 disabled:opacity-45 text-sm font-medium text-danger px-4 transition-colors cursor-pointer h-11 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
                    >
                      Remove key
                    </button>
                  )}
                </div>
              )}
            </div>

            {ratingsMsg && (
              <div role="status" className="rounded-2xl bg-canvas border border-tone/12 px-3.5 py-2.5 text-sm text-ink-secondary">
                {ratingsMsg}
              </div>
            )}
            {ratingsErr && (
              <div className="rounded-2xl bg-danger/10 border border-danger/30 px-3.5 py-2.5 text-sm text-danger">
                {ratingsErr}
              </div>
            )}
          </div>
        )}
      </div>

      {/* Add Library Form Dialog */}
      <FormDialog
        open={addOpen}
        title="Add library"
        description="Choose a folder on this server and Lune will scan it for films or shows."
        dirty={addDirty}
        busy={creating}
        initialFocusRef={addNameInputRef}
        returnFocusRef={addTriggerRef}
        onClose={() => onCloseAdd?.()}
        onDiscard={() => {
          resetAddForm();
          onCloseAdd?.();
        }}
      >
        {({ requestClose }) => (
        <form onSubmit={handleAddLibrary} noValidate className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-12 gap-3">
            <div className="sm:col-span-7 space-y-1.5">
              <label htmlFor="add-library-name" className="block text-[13px] font-medium text-ink">
                Name
              </label>
              <input
                ref={addNameInputRef}
                id="add-library-name"
                type="text"
                aria-invalid={Boolean(nameErr)}
                aria-describedby={nameErr ? 'add-library-name-err' : undefined}
                placeholder={
                  kind === 'anime'
                    ? 'e.g. Anime'
                    : kind === 'shows'
                      ? 'e.g. TV Shows'
                      : kind === 'music'
                        ? 'e.g. Music'
                        : 'e.g. Movies'
                }
                value={name}
                onChange={(e) => {
                  setName(e.target.value);
                  if (nameErr) setNameErr('');
                }}
                className="w-full rounded-xl bg-canvas border border-tone/12 h-11 px-3.5 text-base sm:text-sm text-ink placeholder:text-ink-secondary focus:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
              />
              {nameErr && (
                <p id="add-library-name-err" className="text-xs text-danger">
                  {nameErr}
                </p>
              )}
            </div>

            <div className="sm:col-span-5 space-y-1.5">
              <label htmlFor="add-library-kind" className="block text-[13px] font-medium text-ink">
                Type
              </label>
              <select
                id="add-library-kind"
                value={kind}
                onChange={(e) => setKind(e.target.value as Library['kind'])}
                className="w-full rounded-xl bg-canvas border border-tone/12 h-11 px-3.5 text-base sm:text-sm text-ink focus:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
              >
                <option value="movies">Movies</option>
                <option value="shows">TV shows</option>
                <option value="anime">Anime</option>
                <option value="music">Music</option>
                <option value="other">Other</option>
              </select>
            </div>
          </div>

          <div className="space-y-2">
            <div className="text-[13px] font-medium text-ink">Folders</div>
            <div className="space-y-2">
              {paths.map((p, idx) => (
                <div key={idx} className="flex items-center gap-2">
                  <MediaFolderInput
                    value={p}
                    onChange={(v) => updateAddPath(idx, v)}
                    onPick={(folder) => handlePickAddFolder(idx, folder)}
                    placeholderLeaf={kind}
                    refreshKey={foldersRefreshKey}
                    ariaLabel={idx === 0 ? 'Library folder' : `Additional library folder ${idx + 1}`}
                    className="flex-1 min-w-0"
                  />
                  {paths.length > 1 && (
                    <button
                      type="button"
                      onClick={() => removeAddPathRow(idx)}
                      aria-label="Remove folder"
                      title="Remove folder"
                      className="inline-flex items-center justify-center w-11 h-11 rounded-full text-ink-secondary hover:text-danger hover:bg-danger/10 transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55 shrink-0"
                    >
                      <X className="w-4 h-4" />
                    </button>
                  )}
                </div>
              ))}
            </div>
            {pathErr && <p className="text-xs text-danger">{pathErr}</p>}

            <div className="flex flex-wrap items-center gap-2 pt-1">
              <button
                type="button"
                onClick={addExtraPathRow}
                className="inline-flex items-center gap-1.5 rounded-full bg-tone/[0.08] hover:bg-tone/[0.14] text-sm font-medium text-ink h-10 px-3.5 transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
              >
                <Plus className="w-3.5 h-3.5" aria-hidden="true" />
                Add another folder
              </button>
              <button
                type="button"
                aria-expanded={showAddIgnores}
                onClick={() => setShowAddIgnores((v) => !v)}
                className={`inline-flex items-center gap-1.5 rounded-full text-sm font-medium h-10 px-3.5 transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55 ${
                  showAddIgnores || addIgnoreCount > 0
                    ? 'bg-tone/12 text-ink'
                    : 'bg-tone/[0.08] text-ink hover:bg-tone/[0.14]'
                }`}
              >
                Skip rules{addIgnoreCount > 0 ? ` (${addIgnoreCount})` : ''}
              </button>
            </div>
          </div>

          {showAddIgnores && (
            <div className="rounded-2xl bg-canvas border border-tone/12 p-3.5 space-y-1.5">
              <label htmlFor="add-library-ignores" className="block text-[13px] font-medium text-ink">
                Files and folders to skip (optional)
              </label>
              <textarea
                id="add-library-ignores"
                rows={3}
                value={ignoreText}
                onChange={(e) => setIgnoreText(e.target.value)}
                placeholder={'Extras/\nFeaturettes/\n*.sample.mkv\n!keep.mkv'}
                className="w-full rounded-xl bg-surface border border-tone/12 px-3.5 py-2 text-sm font-mono text-ink placeholder:text-ink-secondary focus:outline-none focus-visible:ring-2 resize-y focus-visible:ring-tone/55"
              />
              <p className="text-[13px] text-ink-secondary">
                One pattern per line. Any <code className="font-mono">.luneignore</code> files inside your folders are
                also respected.
              </p>
            </div>
          )}

          {formErr && (
            <div className="rounded-2xl bg-danger/10 border border-danger/30 px-3.5 py-2.5 text-sm text-danger">
              {formErr}
            </div>
          )}

          <div className="flex flex-wrap items-center justify-end gap-2 pt-2 border-t border-tone/[0.08]">
            <button
              type="button"
              disabled={creating}
              onClick={requestClose}
              className="rounded-full text-sm font-medium text-ink-secondary hover:text-ink hover:bg-tone/10 h-11 px-4 transition-colors cursor-pointer disabled:opacity-40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={creating}
              className="inline-flex items-center justify-center gap-1.5 rounded-full bg-accent hover:bg-accent-hover disabled:opacity-50 text-on-accent font-semibold text-sm h-11 px-5 transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
            >
              <FolderPlus className="w-4 h-4" aria-hidden="true" />
              {creating ? 'Adding…' : 'Add and scan'}
            </button>
          </div>
        </form>
        )}
      </FormDialog>

      {/* Confirm Remove Library Dialog */}
      <ConfirmDialog
        open={confirmDeleteLib !== null}
        title={confirmDeleteLib ? `Remove ${confirmDeleteLib.name}?` : 'Remove library?'}
        description={
          confirmDeleteLib ? (
            <>
              <p>
                This removes <span className="font-medium text-ink">{confirmDeleteLib.name}</span> from Lune. Its
                titles will leave collections, and watch progress and list entries for them will be lost for everyone
                on this server.
              </p>
              <p>Your media files on disk will not be touched.</p>
            </>
          ) : null
        }
        tone="danger"
        confirmLabel="Remove library"
        busyLabel="Removing…"
        busy={Boolean(confirmDeleteLib && busyID === confirmDeleteLib.id)}
        error={deleteErr}
        onConfirm={() => {
          if (confirmDeleteLib) void handleDeleteLibrary(confirmDeleteLib.id);
        }}
        onClose={() => {
          setConfirmDeleteLib(null);
          setDeleteErr('');
        }}
      />
    </div>
  );
}
