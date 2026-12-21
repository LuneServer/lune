import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Download, FolderPlus, MoreHorizontal, Pencil, Plus, RefreshCw, RotateCcw, Square, Trash2, X } from 'lucide-react';
import {
  api,
  ApiError,
  scanPercent,
  type ArtworkStatus,
  type CollectionsConfig,
  type Library,
  type MediaFolder,
  type RatingSource,
  type RatingsStatus,
} from '../../lib/api';
import { formatBackdropEstimate } from '../../lib/artworkEstimate';
import { MediaFolderInput } from './MediaFolderInput';
import { Switch } from '../Switch';
import { CompactRowsSkeleton } from '../LoadingSkeleton';

/** A library's kind as a word, shown only when the name doesn't already say it. */
const KIND_WORD: Record<Library['kind'], string> = {
  movies: 'Movies',
  shows: 'TV',
  anime: 'Anime',
  music: 'Music',
  other: 'Other',
};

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
  onLibrariesChanged: () => void;
  onRefreshTelemetry: () => void;
  onCollectionsConfigChange?: (enabled: boolean) => void;
  onRatingsSourcesChange?: (sources: RatingSource[]) => void;
}

export function ConsoleLibraries({
  libraries,
  loading = false,
  onLibrariesChanged,
  onRefreshTelemetry,
  onCollectionsConfigChange,
  onRatingsSourcesChange,
}: Props) {
  const [name, setName] = useState('');
  const [kind, setKind] = useState<Library['kind']>('movies');
  const [paths, setPaths] = useState<string[]>(['']);
  const [showAddIgnores, setShowAddIgnores] = useState(false);
  const [ignoreText, setIgnoreText] = useState('');
  const [formErr, setFormErr] = useState('');
  const [creating, setCreating] = useState(false);
  const [busyID, setBusyID] = useState('');
  const [expandedErrors, setExpandedErrors] = useState<Set<string>>(new Set());
  // Library whose ⋯ menu is open, library awaiting "Re-scan all files" confirmation, and inline editor state.
  const [menuFor, setMenuFor] = useState('');
  const [confirmRescanFor, setConfirmRescanFor] = useState('');
  const [editingID, setEditingID] = useState('');
  const [editName, setEditName] = useState('');
  const [editPaths, setEditPaths] = useState<string[]>(['']);
  const [editIgnoreText, setEditIgnoreText] = useState('');
  const [savingEdit, setSavingEdit] = useState(false);
  const [editErr, setEditErr] = useState('');
  const menuRef = useRef<HTMLDivElement>(null);

  // Collections feature configuration (off by default)
  const [collectionsCfg, setCollectionsCfg] = useState<CollectionsConfig | null>(null);
  const [savingCollections, setSavingCollections] = useState(false);
  const [collectionsErr, setCollectionsErr] = useState('');

  // Artwork / full-resolution backdrop downloads (off by default)
  const [artworkStatus, setArtworkStatus] = useState<ArtworkStatus | null>(null);
  const [savingArtwork, setSavingArtwork] = useState(false);
  const [startingBackfill, setStartingBackfill] = useState(false);
  const [cancelingBackfill, setCancelingBackfill] = useState(false);
  const [artworkErr, setArtworkErr] = useState('');

  // External ratings configuration (IMDb zero-config + optional MDBList API key)
  const [ratingsStatus, setRatingsStatus] = useState<RatingsStatus | null>(null);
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

  // Load and refresh the backdrop storage estimate on mount and whenever library item counts change.
  const totalLibraryItems = libraries.reduce((sum, l) => sum + l.item_count, 0);
  useEffect(() => {
    let active = true;
    api
      .adminGetArtwork()
      .then((st) => {
        if (active) setArtworkStatus(st);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [totalLibraryItems]);

  // Poll backfill progress while a background backdrop download is active using chained
  // setTimeout so slow responses never overlap.
  const backfillRunning = Boolean(artworkStatus?.backfill.running);
  useEffect(() => {
    if (!backfillRunning) return;
    let active = true;
    let timer: number | undefined;
    const schedule = () => {
      timer = window.setTimeout(() => {
        api
          .adminGetArtwork()
          .then((st) => {
            if (!active) return;
            setArtworkStatus(st);
            if (st.backfill.running) {
              schedule();
            }
          })
          .catch(() => {
            if (active) schedule();
          });
      }, 1500);
    };
    schedule();
    return () => {
      active = false;
      if (timer !== undefined) window.clearTimeout(timer);
    };
  }, [backfillRunning]);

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
      // The server syncs on its own after a new key or after IMDb is turned on.
      const startsSync =
        Boolean(opts.mdblist_api_key) || (opts.imdb_enabled && !ratingsStatus?.config.imdb_enabled);
      setRatingsMsg(
        startsSync ? 'Ratings settings saved. Syncing in the background.' : 'Ratings settings saved.',
      );
    } catch (err) {
      setRatingsErr(err instanceof ApiError ? err.message : 'Failed to save ratings settings');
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
        setRatingsErr(res.message || 'MDBList connection failed.');
      }
    } catch (err) {
      setRatingsErr(err instanceof ApiError ? err.message : 'Failed to test MDBList API key');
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
      setCollectionsErr(err instanceof ApiError ? err.message : 'Failed to save collections settings');
    } finally {
      setSavingCollections(false);
    }
  }

  async function updateFullResBackdrops(full_res_backdrops: boolean) {
    if (savingArtwork) return;
    setSavingArtwork(true);
    setArtworkErr('');
    try {
      const updated = await api.adminUpdateArtworkConfig({ full_res_backdrops });
      setArtworkStatus(updated);
    } catch (err) {
      setArtworkErr(err instanceof ApiError ? err.message : 'Failed to save artwork settings');
    } finally {
      setSavingArtwork(false);
    }
  }

  async function handleStartBackdropBackfill() {
    if (startingBackfill || artworkStatus?.backfill.running) return;
    setStartingBackfill(true);
    setArtworkErr('');
    try {
      const updated = await api.adminStartBackdropBackfill();
      setArtworkStatus(updated);
    } catch (err) {
      setArtworkErr(err instanceof ApiError ? err.message : 'Failed to start backdrop backfill');
    } finally {
      setStartingBackfill(false);
    }
  }

  async function handleCancelBackdropBackfill() {
    if (cancelingBackfill || !artworkStatus?.backfill.running) return;
    setCancelingBackfill(true);
    setArtworkErr('');
    try {
      const updated = await api.adminCancelBackdropBackfill();
      setArtworkStatus(updated);
    } catch (err) {
      setArtworkErr(err instanceof ApiError ? err.message : 'Failed to cancel backdrop backfill');
    } finally {
      setCancelingBackfill(false);
    }
  }

  useEffect(() => {
    if (!menuFor) return;
    const onPointerDown = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) setMenuFor('');
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setMenuFor('');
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

  // Scans started from this page run asynchronously; once the polled status
  // reports one finished, auto-expand its error panel if it reported errors.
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

  // Start a scan without waiting for it to finish, then refetch libraries
  // straight away so the "scanning" pill shows and status polling starts.
  async function startScan(id: string, force: boolean) {
    try {
      const st = await api.scanLibrary(id, false, force);
      if (st.running) watchedScansRef.current.add(id);
    } catch (err) {
      // A scan already in progress is fine: refetching surfaces its status.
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

  // Picking a folder fills the path, and the name and type too while no name was typed (for the primary folder).
  function handlePickAddFolder(index: number, folder: MediaFolder) {
    setPaths((prev) => prev.map((p, i) => (i === index ? folder.path : p)));
    if (index === 0 && !name.trim()) {
      setName(folder.name.charAt(0).toUpperCase() + folder.name.slice(1));
      const guessed = guessKind(folder.name);
      if (guessed) setKind(guessed);
    }
  }

  function updateAddPath(index: number, value: string) {
    setPaths((prev) => prev.map((p, i) => (i === index ? value : p)));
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
    const cleanedPaths = paths.map((p) => p.trim()).filter(Boolean);
    if (cleanedPaths.length === 0) {
      setFormErr('Please enter at least one folder path.');
      return;
    }
    setFormErr('');
    setCreating(true);
    let lib: Library;
    try {
      const ignorePatterns = parseIgnoreText(ignoreText);
      lib = await api.createLibrary({
        name,
        kind,
        root_path: cleanedPaths[0],
        paths: cleanedPaths,
        ignore_patterns: ignorePatterns,
      });
      setName('');
      setPaths(['']);
      setIgnoreText('');
      setShowAddIgnores(false);
      onLibrariesChanged();
      onRefreshTelemetry();
    } catch (err) {
      setFormErr(err instanceof ApiError ? err.message : 'Failed to register library');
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
    setEditErr('');
  }

  function cancelEditLibrary() {
    setEditingID('');
    setEditErr('');
  }

  async function handleSaveEdit(libId: string, andScan: boolean) {
    if (savingEdit) return;
    const cleanedName = editName.trim();
    const cleanedPaths = editPaths.map((p) => p.trim()).filter(Boolean);
    if (!cleanedName) {
      setEditErr('Library name is required.');
      return;
    }
    if (cleanedPaths.length === 0) {
      setEditErr('At least one folder path is required.');
      return;
    }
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
      setEditErr(err instanceof ApiError ? err.message : 'Failed to update library');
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
    try {
      await api.deleteLibrary(id);
      onLibrariesChanged();
      onRefreshTelemetry();
    } finally {
      setBusyID('');
    }
  }


  return (
    <div className="space-y-6">
    <div className="rounded-[24px] bg-surface border border-tone/[0.08] p-5 sm:p-6 space-y-5">
      <div>
        <h2 className="text-[17px] font-semibold tracking-[-0.01em] text-ink">Media libraries</h2>
        <p className="text-sm text-ink-secondary mt-0.5">
          Mounted directories are watched automatically for new files and rescanned periodically.
        </p>
      </div>

      <form onSubmit={handleAddLibrary} className="space-y-3">
        <div className="grid grid-cols-1 md:grid-cols-12 gap-3">
          <input
            type="text"
            required
            placeholder={
              kind === 'anime'
                ? 'Library name (e.g. Anime)'
                : kind === 'shows'
                  ? 'Library name (e.g. TV Shows)'
                  : kind === 'music'
                    ? 'Library name (e.g. Music)'
                    : 'Library name (e.g. Movies)'
            }
            value={name}
            onChange={(e) => setName(e.target.value)}
            className="md:col-span-3 rounded-xl bg-canvas border border-tone/12 h-11 px-3.5 text-base sm:text-sm text-ink placeholder:text-ink-secondary focus:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
          />
          <select
            value={kind}
            onChange={(e) => setKind(e.target.value as Library['kind'])}
            className="md:col-span-2 rounded-xl bg-canvas border border-tone/12 h-11 px-3.5 text-base sm:text-sm text-ink focus:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
          >
            <option value="movies">Movies</option>
            <option value="shows">TV shows</option>
            <option value="anime">Anime</option>
            <option value="music">Music</option>
            <option value="other">Other</option>
          </select>
          <MediaFolderInput
            value={paths[0] ?? ''}
            onChange={(v) => updateAddPath(0, v)}
            onPick={(folder) => handlePickAddFolder(0, folder)}
            placeholderLeaf={kind}
            refreshKey={foldersRefreshKey}
            className="md:col-span-5"
          />
          <button
            type="submit"
            disabled={creating}
            className="md:col-span-2 inline-flex items-center justify-center gap-1.5 rounded-full bg-accent hover:bg-accent-hover disabled:opacity-50 disabled:pointer-events-none text-on-accent font-semibold text-sm h-11 px-4 transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
          >
            <FolderPlus className="w-4 h-4" />
            {creating ? 'Adding…' : 'Add and scan'}
          </button>
        </div>

        {paths.slice(1).map((extraPath, idx) => {
          const rowIndex = idx + 1;
          return (
            <div key={rowIndex} className="grid grid-cols-1 md:grid-cols-12 gap-3 items-center">
              <div className="hidden md:block md:col-span-5 text-right text-[13px] text-ink-secondary pr-1">
                Additional folder
              </div>
              <div className="md:col-span-5">
                <MediaFolderInput
                  value={extraPath}
                  onChange={(v) => updateAddPath(rowIndex, v)}
                  onPick={(folder) => handlePickAddFolder(rowIndex, folder)}
                  placeholderLeaf={kind}
                  refreshKey={foldersRefreshKey}
                  ariaLabel={`Additional library folder ${rowIndex + 1}`}
                />
              </div>
              <div className="md:col-span-2 flex items-center">
                <button
                  type="button"
                  onClick={() => removeAddPathRow(rowIndex)}
                  aria-label="Remove folder"
                  title="Remove folder"
                  className="inline-flex items-center gap-1.5 rounded-full text-ink-secondary hover:text-danger hover:bg-danger/10 h-11 px-4 text-sm transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
                >
                  <X className="w-4 h-4" />
                  <span className="md:hidden">Remove</span>
                </button>
              </div>
            </div>
          );
        })}

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={addExtraPathRow}
            className="inline-flex items-center gap-1.5 rounded-full bg-tone/[0.08] hover:bg-tone/[0.14] text-sm font-medium text-ink h-11 px-4 transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
          >
            <Plus className="w-3.5 h-3.5" />
            Add folder
          </button>
          <button
            type="button"
            onClick={() => setShowAddIgnores((v) => !v)}
            className={`inline-flex items-center gap-1.5 rounded-full text-sm font-medium h-11 px-4 transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55 ${
              showAddIgnores || addIgnoreCount > 0
                ? 'bg-tone/12 text-ink'
                : 'bg-tone/[0.08] text-ink hover:bg-tone/[0.14]'
            }`}
          >
            Ignore patterns{addIgnoreCount > 0 ? ` (${addIgnoreCount})` : ''}
          </button>
        </div>

        {showAddIgnores && (
          <div className="rounded-2xl bg-canvas border border-tone/12 p-3 space-y-1.5">
            <label htmlFor="add-library-ignores" className="block text-[13px] font-medium text-ink">
              Ignore patterns (optional)
            </label>
            <textarea
              id="add-library-ignores"
              rows={3}
              value={ignoreText}
              onChange={(e) => setIgnoreText(e.target.value)}
              placeholder={'Extras/\nFeaturettes/\n*.sample.mkv\n!keep.mkv'}
              className="w-full rounded-xl bg-canvas border border-tone/12 px-3.5 py-2 text-sm font-mono text-ink placeholder:text-ink-secondary focus:outline-none focus-visible:ring-2 resize-y focus-visible:ring-tone/55"
            />
            <p className="text-[13px] text-ink-secondary">
              One gitignore-style glob per line (case-insensitive, supports <code className="font-mono">**</code> and{' '}
              <code className="font-mono">!</code> negation). <code className="font-mono">.luneignore</code> files inside
              media folders are also applied automatically.
            </p>
          </div>
        )}
      </form>

      {formErr && (
        <div className="rounded-2xl bg-danger/10 border border-danger/30 px-3 py-2 text-sm text-danger">
          {formErr}
        </div>
      )}

      <div className="divide-y divide-tone/[0.08]">
        {loading && libraries.length === 0 ? (
          <CompactRowsSkeleton count={3} />
        ) : libraries.length === 0 ? (
          <p className="text-sm text-ink-secondary py-4">No libraries configured yet.</p>
        ) : (
          libraries.map((lib) => {
            const scanning = !!lib.scan?.running;
            const pct = scanPercent(lib.scan);
            const allPaths = libraryPaths(lib);
            const ignoreCount = lib.ignore_patterns?.length ?? 0;
            const isEditing = editingID === lib.id;
            return (
            <div key={lib.id} className="py-3.5 flex flex-wrap items-center justify-between gap-3">
              <div className="min-w-0">
                <div className="flex items-center gap-2 flex-wrap">
                  <span className="font-medium text-sm text-ink">{lib.name}</span>
                  {!lib.name.toLowerCase().includes(KIND_WORD[lib.kind].toLowerCase()) && (
                    <span className="px-2 py-0.5 rounded-md bg-tone/[0.08] text-xs font-medium text-ink-secondary">
                      {KIND_WORD[lib.kind]}
                    </span>
                  )}
                  <span className="text-sm tabular-nums text-ink-secondary">{lib.item_count} items</span>
                  {ignoreCount > 0 && (
                    <span className="px-2 py-0.5 rounded-md bg-tone/[0.08] text-xs font-medium text-ink-secondary tabular-nums">
                      {ignoreCount} ignore {ignoreCount === 1 ? 'rule' : 'rules'}
                    </span>
                  )}
                  {lib.scan?.running && (
                    <span className="px-2 py-0.5 rounded-full bg-telemetry/15 text-xs font-medium tabular-nums text-telemetry">
                      {pct === null ? 'Scanning' : `Scanning ${pct}%`}
                    </span>
                  )}
                  {lib.scan && lib.scan.errors > 0 && (
                    <button
                      type="button"
                      title="Show scan error details"
                      onClick={() => toggleErrors(lib.id)}
                      className="px-2 py-0.5 rounded-full bg-warning/15 hover:bg-warning/25 text-xs font-medium tabular-nums text-warning transition-colors cursor-pointer"
                    >
                      {lib.scan.errors} {lib.scan.errors === 1 ? 'error' : 'errors'}
                      {expandedErrors.has(lib.id) ? ' ▴' : ' ▾'}
                    </button>
                  )}
                </div>
                {allPaths.length > 0 && (
                  <div className="mt-0.5 space-y-0.5">
                    {allPaths.map((p, i) => (
                      <div
                        key={p}
                        title={p}
                        className={`font-mono text-ink-secondary truncate ${i === 0 ? 'text-sm' : 'text-[13px]'}`}
                      >
                        {p}
                      </div>
                    ))}
                  </div>
                )}
                {lib.scan && lib.scan.errors > 0 && lib.scan.last_error && !expandedErrors.has(lib.id) && (
                  <button
                    type="button"
                    onClick={() => toggleErrors(lib.id)}
                    className="mt-1 block max-w-full text-left text-[13px] font-mono text-danger hover:underline truncate cursor-pointer"
                  >
                    {lib.scan.last_error}
                  </button>
                )}
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={busyID === lib.id || scanning}
                  onClick={() => handleScan(lib.id, false)}
                  className="inline-flex items-center gap-1.5 rounded-full bg-tone/[0.08] hover:bg-tone/[0.14] text-sm font-medium text-ink h-11 px-4 transition-colors cursor-pointer disabled:opacity-60 disabled:cursor-not-allowed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
                >
                  <RefreshCw
                    className={`w-3.5 h-3.5 ${busyID === lib.id || scanning ? 'animate-spin' : ''}`}
                  />
                  {scanning ? (pct === null ? 'Scanning…' : `Scanning… ${pct}%`) : 'Scan now'}
                </button>
                <button
                  type="button"
                  onClick={() => (isEditing ? cancelEditLibrary() : startEditLibrary(lib))}
                  className={`inline-flex items-center gap-1.5 rounded-full text-sm font-medium h-11 px-4 transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55 ${
                    isEditing
                      ? 'bg-tone/12 text-ink'
                      : 'bg-tone/[0.08] text-ink hover:bg-tone/[0.14]'
                  }`}
                >
                  <Pencil className="w-3.5 h-3.5" aria-hidden="true" />
                  Edit
                </button>
                <div className="relative" ref={menuFor === lib.id ? menuRef : undefined}>
                  <button
                    type="button"
                    aria-label={`More actions for ${lib.name}`}
                    aria-haspopup="menu"
                    aria-expanded={menuFor === lib.id}
                    title="More actions"
                    onClick={() => setMenuFor((v) => (v === lib.id ? '' : lib.id))}
                    className={`inline-flex items-center justify-center w-11 h-11 rounded-full transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55 ${
                      menuFor === lib.id ? 'bg-tone/12 text-ink' : 'text-ink-secondary hover:text-ink hover:bg-tone/10'
                    }`}
                  >
                    <MoreHorizontal className="w-4 h-4" />
                  </button>
                  {menuFor === lib.id && (
                    <div
                      role="menu"
                      className="absolute left-0 top-9 z-30 w-56 rounded-xl bg-surface/95 backdrop-blur-xl backdrop-saturate-150 border border-tone/12 shadow-2xl p-1.5"
                    >
                      <button
                        type="button"
                        role="menuitem"
                        disabled={busyID === lib.id || scanning}
                        onClick={() => {
                          setMenuFor('');
                          setConfirmRescanFor(lib.id);
                        }}
                        className="w-full flex items-center gap-2.5 px-4 py-2 rounded-full text-sm font-medium text-ink hover:bg-tone/10 transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
                      >
                        <RotateCcw className="w-3.5 h-3.5 text-ink-secondary" />
                        Re-scan all files…
                      </button>
                    </div>
                  )}
                </div>
                <button
                  type="button"
                  disabled={busyID === lib.id}
                  onClick={() => handleDeleteLibrary(lib.id)}
                  className="inline-flex items-center justify-center w-11 h-11 rounded-full text-ink-secondary hover:text-danger hover:bg-danger/10 transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
                >
                  <Trash2 className="w-4 h-4" />
                </button>
              </div>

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
                      value={editName}
                      onChange={(e) => setEditName(e.target.value)}
                      className="w-full max-w-sm rounded-xl bg-canvas border border-tone/12 h-11 px-3.5 text-sm text-ink focus:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
                    />
                  </div>

                  <div className="space-y-2">
                    <div className="text-[13px] font-medium text-ink">Folders</div>
                    <div className="space-y-2">
                      {editPaths.map((p, idx) => (
                        <div key={idx} className="flex items-center gap-2">
                          <MediaFolderInput
                            value={p}
                            onChange={(val) =>
                              setEditPaths((prev) => prev.map((cur, i) => (i === idx ? val : cur)))
                            }
                            onPick={(folder) =>
                              setEditPaths((prev) => prev.map((cur, i) => (i === idx ? folder.path : cur)))
                            }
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
                              className="inline-flex items-center justify-center w-10 h-11 rounded-full text-ink-secondary hover:text-danger hover:bg-danger/10 transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
                            >
                              <X className="w-4 h-4" />
                            </button>
                          )}
                        </div>
                      ))}
                    </div>
                    <button
                      type="button"
                      onClick={() => setEditPaths((prev) => [...prev, ''])}
                      className="inline-flex items-center gap-1.5 rounded-full bg-tone/[0.08] hover:bg-tone/[0.14] text-sm font-medium text-ink h-11 px-4 transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
                    >
                      <Plus className="w-3.5 h-3.5" />
                      Add folder
                    </button>
                  </div>

                  <div className="space-y-1.5">
                    <label htmlFor={`edit-lib-ignores-${lib.id}`} className="block text-[13px] font-medium text-ink">
                      Ignore patterns
                    </label>
                    <textarea
                      id={`edit-lib-ignores-${lib.id}`}
                      rows={4}
                      value={editIgnoreText}
                      onChange={(e) => setEditIgnoreText(e.target.value)}
                      placeholder={'Extras/\nFeaturettes/\n*.sample.mkv\n!keep.mkv'}
                      className="w-full max-w-xl rounded-xl bg-canvas border border-tone/12 px-3.5 py-2 text-sm font-mono text-ink placeholder:text-ink-secondary focus:outline-none focus-visible:ring-2 resize-y focus-visible:ring-tone/55"
                    />
                    <p className="text-[13px] text-ink-secondary">
                      One glob per line, rooted at each library folder. <code className="font-mono">.luneignore</code>{' '}
                      files inside media folders are also applied automatically.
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
                      className="rounded-full bg-accent hover:bg-accent-hover disabled:opacity-50 text-sm font-semibold text-on-accent h-11 px-4 transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
                    >
                      {savingEdit ? 'Saving…' : 'Save changes'}
                    </button>
                    <button
                      type="button"
                      disabled={savingEdit || scanning}
                      onClick={() => void handleSaveEdit(lib.id, true)}
                      className="rounded-full bg-tone/[0.08] hover:bg-tone/[0.14] disabled:opacity-50 text-sm font-medium text-ink h-11 px-4 transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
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

              {confirmRescanFor === lib.id && !scanning && (
                <div
                  role="alertdialog"
                  aria-label={`Re-scan all files in ${lib.name}`}
                  className="basis-full rounded-2xl border border-tone/12 bg-canvas p-3 space-y-2.5"
                >
                  <p className="text-sm text-ink-secondary">
                    <span className="font-medium text-ink">Re-scan all files in {lib.name}?</span> Every file is probed
                    again and looked up on TMDB again, which can take hours for a large library. Fields you edited and
                    matches you chose are kept. Normal scans already pick up new files and changed .nfo, artwork and
                    subtitle files.
                  </p>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        setConfirmRescanFor('');
                        void handleScan(lib.id, true);
                      }}
                      className="rounded-full bg-accent hover:bg-accent-hover text-sm font-medium text-on-accent px-4 transition-colors cursor-pointer h-11 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
                    >
                      Re-scan all files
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
                      pct === null ? 'w-1/3 animate-pulse' : 'transition-[width] duration-500'
                    }`}
                    style={pct === null ? undefined : { width: `${pct}%` }}
                  />
                </div>
              )}

              {lib.scan && lib.scan.errors > 0 && expandedErrors.has(lib.id) && (
                <div className="basis-full rounded-2xl bg-canvas border border-warning/25 p-3 space-y-2">
                  <div className="text-sm font-medium text-warning">
                    {lib.scan.errors} {lib.scan.errors === 1 ? 'file' : 'files'} failed to probe or index during the last scan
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
                      No error details were recorded (the scan ran on an older server build). Run Scan again to capture them.
                    </div>
                  )}
                  {lib.scan.error_samples && lib.scan.errors > lib.scan.error_samples.length && (
                    <div className="text-[13px] text-ink-secondary">
                      Showing first {lib.scan.error_samples.length} of {lib.scan.errors}. See server logs for the rest.
                    </div>
                  )}
                </div>
              )}
            </div>
            );
          })
        )}
      </div>
    </div>

    {/* Collections Feature Card (off by default) */}
    <div className="rounded-[24px] bg-surface border border-tone/[0.08] p-5 sm:p-6 space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="space-y-1">
          <h2 className="text-[17px] font-semibold tracking-[-0.01em] text-ink">Collections</h2>
          <p className="text-sm text-ink-secondary">
            Group movies into trilogies, sagas, or custom curated sets. Off by default until enabled.
          </p>
        </div>
        <Switch
          checked={Boolean(collectionsCfg?.enabled)}
          loading={!collectionsCfg}
          disabled={savingCollections}
          onChange={(enabled) => updateCollectionsConfig({ enabled })}
          label="Enable collections"
        />
      </div>

      {collectionsCfg && (
        <div className="pt-3 border-t border-tone/[0.08] space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-4">
            <div className="space-y-0.5">
              <div className="text-sm font-medium text-ink">Auto TMDB collections</div>
              <p className="text-[13px] text-ink-secondary">
                Automatically group movies that belong to a TMDB collection during library scans.
              </p>
            </div>
            <Switch
              checked={collectionsCfg.auto_tmdb_collections && collectionsCfg.enabled}
              disabled={savingCollections || !collectionsCfg.enabled}
              onChange={(auto_tmdb_collections) => updateCollectionsConfig({ auto_tmdb_collections })}
              label="Auto TMDB collections"
            />
          </div>

          {collectionsErr && (
            <div className="rounded-2xl bg-danger/10 border border-danger/30 px-3 py-2 text-sm text-danger">
              {collectionsErr}
            </div>
          )}
        </div>
      )}
    </div>

    {/* Artwork / Full-Resolution Backdrops Card (off by default) */}
    <div className="rounded-[24px] bg-surface border border-tone/[0.08] p-5 sm:p-6 space-y-4">
      <div className="space-y-1">
        <h2 className="text-[17px] font-semibold tracking-[-0.01em] text-ink">Artwork</h2>
        <p className="text-sm text-ink-secondary">
          Control how TMDB backdrops are stored for high-resolution displays.
        </p>
      </div>

      <div className="pt-3 border-t border-tone/[0.08] space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="space-y-1 max-w-2xl">
            <div className="text-sm font-medium text-ink">Download full-resolution backdrops</div>
            <p className="text-[13px] text-ink-secondary">
              Store backdrops at original TMDB resolution during library scans instead of downloading on first
              high-resolution view.
            </p>
            {artworkStatus && (
              <p className="text-[13px] text-ink-secondary tabular-nums pt-0.5">
                {formatBackdropEstimate(artworkStatus.estimate)}
              </p>
            )}
          </div>
          <Switch
            checked={Boolean(artworkStatus?.config.full_res_backdrops)}
            loading={!artworkStatus}
            disabled={savingArtwork}
            onChange={(enabled) => void updateFullResBackdrops(enabled)}
            label="Download full-resolution backdrops"
          />
        </div>

        {artworkStatus &&
          (artworkStatus.config.full_res_backdrops ||
            artworkStatus.backfill.running ||
            Boolean(artworkStatus.backfill.finished_at)) && (
            <div className="pt-3 border-t border-tone/[0.08] space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-4">
                <div className="space-y-0.5 max-w-xl">
                  <div className="text-sm font-medium text-ink">Existing titles</div>
                  <p className="text-[13px] text-ink-secondary">
                    {artworkStatus.estimate.remaining_titles > 0
                      ? 'Download full-resolution backdrops in the background for titles already in your libraries.'
                      : 'All existing library titles already have full-resolution backdrops on disk.'}
                  </p>
                </div>
                {artworkStatus.backfill.running ? (
                  <button
                    type="button"
                    disabled={cancelingBackfill || artworkStatus.backfill.canceled}
                    onClick={() => void handleCancelBackdropBackfill()}
                    className="inline-flex items-center gap-1.5 rounded-full bg-tone/[0.08] hover:bg-tone/[0.14] disabled:opacity-45 text-sm font-medium text-ink h-11 px-4 transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
                  >
                    <Square className="w-3.5 h-3.5" aria-hidden="true" />
                    {artworkStatus.backfill.canceled ? 'Canceling…' : 'Cancel'}
                  </button>
                ) : (
                  <button
                    type="button"
                    disabled={
                      startingBackfill ||
                      !artworkStatus.tmdb_configured ||
                      artworkStatus.estimate.remaining_titles <= 0
                    }
                    onClick={() => void handleStartBackdropBackfill()}
                    className="inline-flex items-center gap-1.5 rounded-full bg-tone/[0.08] hover:bg-tone/[0.14] disabled:opacity-45 disabled:cursor-not-allowed text-sm font-medium text-ink h-11 px-4 transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
                  >
                    <Download className="w-4 h-4" aria-hidden="true" />
                    {startingBackfill
                      ? 'Starting…'
                      : artworkStatus.estimate.remaining_titles > 0
                        ? `Download existing (${artworkStatus.estimate.remaining_titles.toLocaleString()})`
                        : 'All downloaded'}
                  </button>
                )}
              </div>

              {!artworkStatus.tmdb_configured && (
                <div className="rounded-2xl bg-canvas border border-tone/12 px-3 py-2 text-[13px] text-ink-secondary">
                  TMDB is not configured — set <code className="font-mono text-ink">LUNE_TMDB_API_KEY</code> to download
                  full-resolution backdrops.
                </div>
              )}

              {artworkStatus.backfill.running && (
                <div className="space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2 text-[13px] text-ink-secondary tabular-nums">
                    <span>
                      {artworkStatus.backfill.canceled
                        ? 'Canceling full-resolution backdrop download…'
                        : 'Downloading full-resolution backdrops…'}
                    </span>
                    <span>
                      {artworkStatus.backfill.total > 0
                        ? `${artworkStatus.backfill.processed.toLocaleString()} / ${artworkStatus.backfill.total.toLocaleString()}`
                        : 'Preparing…'}
                      {artworkStatus.backfill.downloaded > 0 &&
                        ` · ${artworkStatus.backfill.downloaded.toLocaleString()} downloaded`}
                      {artworkStatus.backfill.failed > 0 &&
                        ` · ${artworkStatus.backfill.failed.toLocaleString()} failed`}
                    </span>
                  </div>
                  <div
                    className="h-1 rounded-full bg-elevated overflow-hidden"
                    role="progressbar"
                    aria-label="Downloading full-resolution backdrops"
                    aria-valuemin={0}
                    aria-valuemax={100}
                    aria-valuenow={
                      artworkStatus.backfill.total > 0
                        ? Math.min(100, Math.round((artworkStatus.backfill.processed / artworkStatus.backfill.total) * 100))
                        : undefined
                    }
                  >
                    <div
                      className={`h-full rounded-full bg-telemetry ${
                        artworkStatus.backfill.total <= 0
                          ? 'w-1/3 animate-pulse'
                          : 'transition-[width] duration-500'
                      }`}
                      style={
                        artworkStatus.backfill.total <= 0
                          ? undefined
                          : {
                              width: `${Math.min(100, Math.round((artworkStatus.backfill.processed / artworkStatus.backfill.total) * 100))}%`,
                            }
                      }
                    />
                  </div>
                </div>
              )}

              {!artworkStatus.backfill.running && artworkStatus.backfill.finished_at && (
                <div
                  className={`rounded-2xl px-3 py-2 text-[13px] tabular-nums ${
                    artworkStatus.backfill.failed > 0 || artworkStatus.backfill.last_error
                      ? 'bg-warning/10 border border-warning/25 text-warning'
                      : 'bg-canvas border border-tone/12 text-ink-secondary'
                  }`}
                >
                  {artworkStatus.backfill.canceled
                    ? `Backfill canceled after ${artworkStatus.backfill.processed.toLocaleString()} of ${artworkStatus.backfill.total.toLocaleString()} titles (${artworkStatus.backfill.downloaded.toLocaleString()} downloaded).`
                    : artworkStatus.backfill.total === 0
                      ? 'All library titles already have full-resolution backdrops.'
                      : [
                          `Backfill finished: ${artworkStatus.backfill.downloaded.toLocaleString()} downloaded`,
                          artworkStatus.backfill.skipped > 0
                            ? `${artworkStatus.backfill.skipped.toLocaleString()} skipped`
                            : '',
                          artworkStatus.backfill.failed > 0
                            ? `${artworkStatus.backfill.failed.toLocaleString()} failed`
                            : '',
                        ]
                          .filter(Boolean)
                          .join(' · ') + '.'}
                  {artworkStatus.backfill.last_error && (
                    <span className="block mt-1 text-danger break-words">{artworkStatus.backfill.last_error}</span>
                  )}
                </div>
              )}
            </div>
          )}

        {artworkErr && (
          <div className="rounded-2xl bg-danger/10 border border-danger/30 px-3 py-2 text-sm text-danger">
            {artworkErr}
          </div>
        )}
      </div>
    </div>

    {/* External Ratings Card (IMDb dataset + optional MDBList API key) */}
    <div className="rounded-[24px] bg-surface border border-tone/[0.08] p-5 sm:p-6 space-y-4">
      <div className="space-y-1">
        <h2 className="text-[17px] font-semibold tracking-[-0.01em] text-ink">External ratings</h2>
        <p className="text-sm text-ink-secondary">
          IMDb ratings come from IMDb’s daily non-commercial dataset with no API key. Add a free MDBList API key to
          unlock Rotten Tomatoes (Critics &amp; Audience) and Metacritic options for users. Scheduled syncs are set up
          under Maintenance.
        </p>
        {ratingsStatus && (
          <p className="text-[13px] text-ink-secondary">
            {ratingsStatus.last_sync
              ? `Last synced ${new Date(ratingsStatus.last_sync.finished_at).toLocaleString()}`
              : 'Not synced yet'}
          </p>
        )}
        {(ratingsStatus?.last_sync?.imdb_error || ratingsStatus?.last_sync?.mdblist_error) && (
          <p className="text-[13px] text-danger">
            Last sync failed:{' '}
            {[ratingsStatus.last_sync.imdb_error, ratingsStatus.last_sync.mdblist_error].filter(Boolean).join(' · ')}
          </p>
        )}
      </div>

      {ratingsStatus && (
        <div className="pt-3 border-t border-hairline/70 space-y-4">
          <div className="flex items-center justify-between gap-4">
            <div>
              <div className="text-sm font-medium text-ink">IMDb ratings</div>
              <p className="text-[13px] text-ink-secondary mt-0.5">
                Zero-config, from IMDb’s public dataset ({ratingsStatus.stats.imdb} titles cached).
              </p>
            </div>
            <Switch
              checked={ratingsStatus.config.imdb_enabled}
              disabled={savingRatings}
              onChange={(imdb_enabled) => saveRatingsConfig({ imdb_enabled })}
              label="Enable IMDb ratings"
            />
          </div>

          <div className="pt-3 border-t border-hairline/50 space-y-2.5">
            <div>
              <div className="text-sm font-medium text-ink">MDBList API key (optional)</div>
              <p className="text-[13px] text-ink-secondary mt-0.5">
                Enables Rotten Tomatoes (Critics &amp; Audience) and Metacritic toggles in user settings. Free tier
                supports 1,000 requests/day.
                {ratingsStatus.config.has_mdblist_api_key && (
                  <span className="text-ink-secondary">
                    {' '}
                    ({ratingsStatus.stats.rt_critic} RT Critic · {ratingsStatus.stats.rt_audience} RT Audience ·{' '}
                    {ratingsStatus.stats.metacritic} Metacritic cached)
                  </span>
                )}
              </p>
            </div>

            {ratingsStatus.config.mdblist_from_env ? (
              <div className="text-xs text-ink-secondary">
                Configured via <code className="font-mono text-ink-secondary">LUNE_MDBLIST_API_KEY</code> environment
                variable.
              </div>
            ) : (
              <div className="flex flex-wrap items-center gap-2">
                <input
                  type="password"
                  value={mdblistKeyInput}
                  onChange={(e) => setMdblistKeyInput(e.target.value)}
                  placeholder={ratingsStatus.config.has_mdblist_api_key ? '•••••••• (saved — enter new key to replace)' : 'Paste MDBList API key'}
                  autoComplete="off"
                  className="flex-1 min-w-[220px] rounded-xl bg-canvas border border-tone/12 h-11 px-3.5 text-sm text-ink placeholder:text-ink-secondary focus:outline-none"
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
                  className="inline-flex items-center rounded-full bg-accent hover:bg-accent-hover disabled:opacity-45 text-on-accent text-sm font-semibold h-11 px-3.5 transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
                >
                  Save key
                </button>
                <button
                  type="button"
                  disabled={testingMDBList || (!mdblistKeyInput.trim() && !ratingsStatus.config.has_mdblist_api_key)}
                  onClick={handleTestMDBList}
                  className="inline-flex items-center rounded-full bg-tone/[0.08] hover:bg-tone/[0.14] disabled:opacity-45 text-sm font-medium text-ink h-11 px-4 transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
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
                    className="rounded-full bg-danger/10 hover:bg-danger/20 disabled:opacity-45 text-sm font-medium text-danger px-4 py-2 transition-colors cursor-pointer h-11 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
                  >
                    Remove
                  </button>
                )}
              </div>
            )}
          </div>

          {ratingsMsg && (
            <div className="rounded-2xl bg-canvas border border-tone/12 px-3 py-2 text-sm text-ink-secondary">
              {ratingsMsg}
            </div>
          )}
          {ratingsErr && (
            <div className="rounded-2xl bg-danger/10 border border-danger/30 px-3 py-2 text-sm text-danger">
              {ratingsErr}
            </div>
          )}
        </div>
      )}
    </div>
    </div>
  );
}
