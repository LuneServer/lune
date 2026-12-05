import { useEffect, useRef, useState, type FormEvent } from 'react';
import { FolderKanban, FolderPlus, MoreHorizontal, RefreshCw, RotateCcw, Star, Trash2 } from 'lucide-react';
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
import { MediaFolderInput } from './MediaFolderInput';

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
  onLibrariesChanged: () => void;
  onRefreshTelemetry: () => void;
  onCollectionsConfigChange?: (enabled: boolean) => void;
  onRatingsSourcesChange?: (sources: RatingSource[]) => void;
}

export function ConsoleLibraries({
  libraries,
  onLibrariesChanged,
  onRefreshTelemetry,
  onCollectionsConfigChange,
  onRatingsSourcesChange,
}: Props) {
  const [name, setName] = useState('');
  const [kind, setKind] = useState<Library['kind']>('movies');
  const [rootPath, setRootPath] = useState('');
  const [formErr, setFormErr] = useState('');
  const [creating, setCreating] = useState(false);
  const [busyID, setBusyID] = useState('');
  const [expandedErrors, setExpandedErrors] = useState<Set<string>>(new Set());
  // Library whose ⋯ menu is open, and library awaiting "Re-scan all files" confirmation.
  const [menuFor, setMenuFor] = useState('');
  const [confirmRescanFor, setConfirmRescanFor] = useState('');
  const menuRef = useRef<HTMLDivElement>(null);

  // Collections feature configuration (off by default)
  const [collectionsCfg, setCollectionsCfg] = useState<CollectionsConfig | null>(null);
  const [savingCollections, setSavingCollections] = useState(false);
  const [syncingCollections, setSyncingCollections] = useState(false);
  const [collectionsMsg, setCollectionsMsg] = useState('');
  const [collectionsErr, setCollectionsErr] = useState('');

  // External ratings configuration (IMDb zero-config + optional MDBList API key)
  const [ratingsStatus, setRatingsStatus] = useState<RatingsStatus | null>(null);
  const [mdblistKeyInput, setMdblistKeyInput] = useState('');
  const [savingRatings, setSavingRatings] = useState(false);
  const [testingMDBList, setTestingMDBList] = useState(false);
  const [syncingRatings, setSyncingRatings] = useState(false);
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
      setRatingsMsg('Ratings settings saved.');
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

  async function handleSyncRatings(force = false) {
    if (syncingRatings) return;
    setSyncingRatings(true);
    setRatingsErr('');
    setRatingsMsg('');
    try {
      const updated = await api.adminSyncRatings(force);
      setRatingsStatus(updated);
      const rep = updated.last_sync;
      if (rep) {
        const parts: string[] = [];
        if (updated.config.imdb_enabled) parts.push(`IMDb: ${rep.imdb_matched} matched`);
        if (updated.config.has_mdblist_api_key) parts.push(`MDBList: ${rep.mdblist_fetched} fetched`);
        setRatingsMsg(parts.length > 0 ? `Ratings synced (${parts.join(' · ')}).` : 'Ratings sync completed.');
        if (rep.imdb_error || rep.mdblist_error) {
          setRatingsErr([rep.imdb_error, rep.mdblist_error].filter(Boolean).join(' · '));
        }
      } else {
        setRatingsMsg('Ratings sync completed.');
      }
    } catch (err) {
      setRatingsErr(err instanceof ApiError ? err.message : 'Failed to sync ratings');
    } finally {
      setSyncingRatings(false);
    }
  }

  async function updateCollectionsConfig(patch: Partial<CollectionsConfig>) {
    if (savingCollections) return;
    setSavingCollections(true);
    setCollectionsErr('');
    setCollectionsMsg('');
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

  async function handleSyncTMDBCollections() {
    const movieLibs = libraries.filter((l) => l.kind === 'movies');
    if (movieLibs.length === 0 || syncingCollections) return;
    setSyncingCollections(true);
    setCollectionsErr('');
    setCollectionsMsg('');
    try {
      for (const lib of movieLibs) {
        await startScan(lib.id, false);
      }
      setCollectionsMsg(
        `Started scan on ${movieLibs.length} movie ${movieLibs.length === 1 ? 'library' : 'libraries'} to sync TMDB collections.`,
      );
    } catch (err) {
      setCollectionsErr(err instanceof ApiError ? err.message : 'Failed to start collection sync');
    } finally {
      setSyncingCollections(false);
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

  // Picking a folder fills the path, and the name and type too while no name was typed.
  function handlePickFolder(folder: MediaFolder) {
    setRootPath(folder.path);
    if (!name.trim()) {
      setName(folder.name.charAt(0).toUpperCase() + folder.name.slice(1));
      const guessed = guessKind(folder.name);
      if (guessed) setKind(guessed);
    }
  }

  async function handleAddLibrary(e: FormEvent) {
    e.preventDefault();
    if (creating) return;
    setFormErr('');
    setCreating(true);
    let lib: Library;
    try {
      lib = await api.createLibrary({ name, kind, root_path: rootPath });
      setName('');
      setRootPath('');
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

  const movieLibrariesCount = libraries.filter((l) => l.kind === 'movies').length;

  return (
    <div className="space-y-6">
    <div className="rounded-xl bg-surface border border-tone/[0.08] p-5 space-y-5">
      <div>
        <h2 className="text-base font-semibold text-ink">Media Libraries</h2>
        <p className="text-sm text-ink-secondary mt-0.5">
          Mounted directories are watched automatically for new files and rescanned periodically.
        </p>
      </div>

      <form onSubmit={handleAddLibrary} className="grid grid-cols-1 md:grid-cols-12 gap-3">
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
          className="md:col-span-3 rounded-lg bg-canvas border border-hairline px-3 py-2 text-base sm:text-sm text-ink placeholder:text-ink-muted focus:outline-none focus:border-tone/50"
        />
        <select
          value={kind}
          onChange={(e) => setKind(e.target.value as Library['kind'])}
          className="md:col-span-2 rounded-lg bg-canvas border border-hairline px-3 py-2 text-base sm:text-sm text-ink focus:outline-none focus:border-tone/50"
        >
          <option value="movies">Movies</option>
          <option value="shows">TV Shows</option>
          <option value="anime">Anime</option>
          <option value="music">Music</option>
          <option value="other">Other</option>
        </select>
        <MediaFolderInput
          value={rootPath}
          onChange={setRootPath}
          onPick={handlePickFolder}
          placeholderLeaf={kind}
          refreshKey={libraries.map((l) => l.root_path).join('|')}
          className="md:col-span-5"
        />
        <button
          type="submit"
          disabled={creating}
          className="md:col-span-2 inline-flex items-center justify-center gap-1.5 rounded-lg bg-accent hover:bg-accent-hover disabled:opacity-50 disabled:pointer-events-none text-on-accent font-semibold text-sm px-3 py-2 transition-colors cursor-pointer"
        >
          <FolderPlus className="w-4 h-4" />
          {creating ? 'Adding…' : 'Add & Scan'}
        </button>
      </form>

      {formErr && (
        <div className="rounded-lg bg-danger/10 border border-danger/30 px-3 py-2 text-sm text-danger">
          {formErr}
        </div>
      )}

      <div className="divide-y divide-tone/[0.08]">
        {libraries.length === 0 ? (
          <p className="text-sm text-ink-muted py-4">No libraries configured yet.</p>
        ) : (
          libraries.map((lib) => {
            const scanning = !!lib.scan?.running;
            const pct = scanPercent(lib.scan);
            return (
            <div key={lib.id} className="py-3.5 flex flex-wrap items-center justify-between gap-3">
              <div className="min-w-0">
                <div className="flex items-center gap-2 flex-wrap">
                  <span className="font-medium text-sm text-ink">{lib.name}</span>
                  <span className="px-2 py-0.5 rounded-full bg-elevated text-xs font-medium uppercase tracking-wide text-ink">
                    {lib.kind}
                  </span>
                  <span className="text-sm tabular-nums text-ink-secondary">{lib.item_count} items</span>
                  {lib.scan?.running && (
                    <span className="px-2 py-0.5 rounded-full bg-telemetry/15 text-xs font-medium tabular-nums text-telemetry">
                      {pct === null ? 'scanning' : `scanning ${pct}%`}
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
                <div className="text-sm font-mono text-ink-muted truncate mt-0.5">{lib.root_path}</div>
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
                  className="inline-flex items-center gap-1.5 rounded-lg bg-elevated hover:bg-hairline text-sm font-medium text-ink px-3 py-1.5 transition-colors cursor-pointer disabled:opacity-60 disabled:cursor-not-allowed"
                >
                  <RefreshCw
                    className={`w-3.5 h-3.5 ${busyID === lib.id || scanning ? 'animate-spin' : ''}`}
                  />
                  {scanning ? (pct === null ? 'Scanning…' : `Scanning… ${pct}%`) : 'Scan now'}
                </button>
                <div className="relative" ref={menuFor === lib.id ? menuRef : undefined}>
                  <button
                    type="button"
                    aria-label={`More actions for ${lib.name}`}
                    aria-haspopup="menu"
                    aria-expanded={menuFor === lib.id}
                    title="More actions"
                    onClick={() => setMenuFor((v) => (v === lib.id ? '' : lib.id))}
                    className={`p-1.5 rounded-lg transition-colors cursor-pointer ${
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
                        className="w-full flex items-center gap-2.5 px-2.5 py-2 rounded-lg text-sm font-medium text-ink hover:bg-tone/10 transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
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
                  className="p-1.5 rounded-lg text-ink-secondary hover:text-danger hover:bg-danger/10 transition-colors cursor-pointer"
                >
                  <Trash2 className="w-4 h-4" />
                </button>
              </div>

              {confirmRescanFor === lib.id && !scanning && (
                <div
                  role="alertdialog"
                  aria-label={`Re-scan all files in ${lib.name}`}
                  className="basis-full rounded-lg border border-tone/12 bg-canvas p-3 space-y-2.5"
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
                      className="rounded-lg bg-accent hover:bg-accent-hover text-sm font-medium text-on-accent px-3 py-1.5 transition-colors cursor-pointer"
                    >
                      Re-scan all files
                    </button>
                    <button
                      type="button"
                      onClick={() => setConfirmRescanFor('')}
                      className="rounded-lg text-sm font-medium text-ink-secondary hover:text-ink hover:bg-tone/10 px-3 py-1.5 transition-colors cursor-pointer"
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
                <div className="basis-full rounded-lg bg-canvas border border-warning/25 p-3 space-y-2">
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
                    <div className="text-[13px] text-ink-muted">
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
    <div className="rounded-xl bg-surface border border-tone/[0.08] p-5 space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="space-y-1">
          <div className="flex items-center gap-2">
            <FolderKanban className="w-4 h-4 text-ink-secondary" aria-hidden="true" />
            <h2 className="text-base font-semibold text-ink">Collections</h2>
          </div>
          <p className="text-sm text-ink-secondary">
            Group movies into trilogies, sagas, or custom curated sets. Off by default until enabled.
          </p>
        </div>
        <button
          type="button"
          role="switch"
          aria-checked={Boolean(collectionsCfg?.enabled)}
          disabled={savingCollections || !collectionsCfg}
          onClick={() => updateCollectionsConfig({ enabled: !collectionsCfg?.enabled })}
          className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors cursor-pointer disabled:opacity-50 ${
            collectionsCfg?.enabled ? 'bg-accent' : 'bg-elevated border border-hairline'
          }`}
        >
          <span className="sr-only">Enable Collections</span>
          <span
            className={`inline-block h-4 w-4 transform rounded-full transition-transform ${
              collectionsCfg?.enabled
                ? 'translate-x-6 bg-on-accent'
                : 'translate-x-1 bg-ink-secondary'
            }`}
          />
        </button>
      </div>

      {collectionsCfg && (
        <div className="pt-3 border-t border-tone/[0.08] space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-4">
            <div className="space-y-0.5">
              <div className="text-sm font-medium text-ink">Auto TMDB Collections</div>
              <p className="text-[13px] text-ink-secondary">
                Automatically group movies that belong to a TMDB collection during library scans.
              </p>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={collectionsCfg.auto_tmdb_collections}
              disabled={savingCollections || !collectionsCfg.enabled}
              onClick={() =>
                updateCollectionsConfig({
                  auto_tmdb_collections: !collectionsCfg.auto_tmdb_collections,
                })
              }
              className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors cursor-pointer disabled:opacity-40 ${
                collectionsCfg.auto_tmdb_collections && collectionsCfg.enabled
                  ? 'bg-accent'
                  : 'bg-elevated border border-hairline'
              }`}
            >
              <span className="sr-only">Auto TMDB Collections</span>
              <span
                className={`inline-block h-4 w-4 transform rounded-full transition-transform ${
                  collectionsCfg.auto_tmdb_collections && collectionsCfg.enabled
                    ? 'translate-x-6 bg-on-accent'
                    : 'translate-x-1 bg-ink-secondary'
                }`}
              />
            </button>
          </div>

          {collectionsCfg.enabled && collectionsCfg.auto_tmdb_collections && (
            <div className="flex flex-wrap items-center justify-between gap-3 pt-2">
              <p className="text-[13px] text-ink-muted">
                {movieLibrariesCount > 0
                  ? 'Run a scan on your movie libraries to populate TMDB collections immediately.'
                  : 'Add a Movies library to sync TMDB collections.'}
              </p>
              <button
                type="button"
                disabled={syncingCollections || movieLibrariesCount === 0}
                onClick={handleSyncTMDBCollections}
                className="inline-flex items-center gap-1.5 rounded-lg bg-elevated hover:bg-hairline disabled:opacity-50 text-sm font-medium text-ink px-3 py-1.5 transition-colors cursor-pointer"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${syncingCollections ? 'animate-spin' : ''}`} />
                {syncingCollections ? 'Syncing…' : 'Sync TMDB Collections'}
              </button>
            </div>
          )}

          {collectionsMsg && (
            <div className="rounded-lg bg-canvas border border-tone/12 px-3 py-2 text-sm text-ink-secondary">
              {collectionsMsg}
            </div>
          )}
          {collectionsErr && (
            <div className="rounded-lg bg-danger/10 border border-danger/30 px-3 py-2 text-sm text-danger">
              {collectionsErr}
            </div>
          )}
        </div>
      )}
    </div>

    {/* External Ratings Card (IMDb dataset + optional MDBList API key) */}
    <div className="rounded-2xl bg-surface border border-hairline p-5 sm:p-6 space-y-4">
      <div className="flex items-start justify-between gap-4">
        <div className="flex items-start gap-3">
          <div className="p-2 rounded-xl bg-canvas border border-tone/10 text-ink-secondary shrink-0">
            <Star className="w-4 h-4" />
          </div>
          <div>
            <h2 className="text-base font-semibold text-ink">External Ratings</h2>
            <p className="text-sm text-ink-secondary mt-0.5">
              IMDb ratings sync automatically from IMDb’s daily non-commercial dataset with no API key. Add a free
              MDBList API key to unlock Rotten Tomatoes (Critics &amp; Audience) and Metacritic options for users.
            </p>
          </div>
        </div>
        <button
          type="button"
          disabled={syncingRatings || !ratingsStatus}
          onClick={() => handleSyncRatings(false)}
          className="inline-flex items-center gap-1.5 rounded-lg bg-elevated hover:bg-hairline disabled:opacity-50 text-sm font-medium text-ink px-3 py-1.5 transition-colors cursor-pointer shrink-0"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${syncingRatings ? 'animate-spin' : ''}`} />
          {syncingRatings ? 'Syncing…' : 'Sync now'}
        </button>
      </div>

      {ratingsStatus && (
        <div className="pt-3 border-t border-hairline/70 space-y-4">
          <div className="flex items-center justify-between gap-4">
            <div>
              <div className="text-sm font-medium text-ink">IMDb Ratings</div>
              <p className="text-[13px] text-ink-secondary mt-0.5">
                Zero-config daily sync from IMDb’s public dataset ({ratingsStatus.stats.imdb} titles cached).
              </p>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={ratingsStatus.config.imdb_enabled}
              disabled={savingRatings}
              onClick={() =>
                saveRatingsConfig({
                  imdb_enabled: !ratingsStatus.config.imdb_enabled,
                })
              }
              className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors cursor-pointer disabled:opacity-50 ${
                ratingsStatus.config.imdb_enabled ? 'bg-accent' : 'bg-elevated border border-hairline'
              }`}
            >
              <span className="sr-only">Enable IMDb Ratings</span>
              <span
                className={`inline-block h-4 w-4 transform rounded-full transition-transform ${
                  ratingsStatus.config.imdb_enabled
                    ? 'translate-x-6 bg-on-accent'
                    : 'translate-x-1 bg-ink-secondary'
                }`}
              />
            </button>
          </div>

          <div className="pt-3 border-t border-hairline/50 space-y-2.5">
            <div>
              <div className="text-sm font-medium text-ink">MDBList API Key (Optional)</div>
              <p className="text-[13px] text-ink-secondary mt-0.5">
                Enables Rotten Tomatoes (Critics &amp; Audience) and Metacritic toggles in user settings. Free tier
                supports 1,000 requests/day.
                {ratingsStatus.config.has_mdblist_api_key && (
                  <span className="text-ink-muted">
                    {' '}
                    ({ratingsStatus.stats.rt_critic} RT Critic · {ratingsStatus.stats.rt_audience} RT Audience ·{' '}
                    {ratingsStatus.stats.metacritic} Metacritic cached)
                  </span>
                )}
              </p>
            </div>

            {ratingsStatus.config.mdblist_from_env ? (
              <div className="text-xs text-ink-muted">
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
                  className="flex-1 min-w-[220px] rounded-lg bg-canvas border border-hairline px-3 py-2 text-sm text-ink placeholder:text-ink-muted focus:outline-none focus:border-tone/40"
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
                  className="rounded-lg bg-accent hover:bg-accent-hover disabled:opacity-45 text-on-accent text-sm font-semibold px-3.5 py-2 transition-colors cursor-pointer"
                >
                  Save key
                </button>
                <button
                  type="button"
                  disabled={testingMDBList || (!mdblistKeyInput.trim() && !ratingsStatus.config.has_mdblist_api_key)}
                  onClick={handleTestMDBList}
                  className="rounded-lg bg-elevated hover:bg-hairline disabled:opacity-45 text-sm font-medium text-ink px-3 py-2 transition-colors cursor-pointer"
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
                    className="rounded-lg bg-danger/10 hover:bg-danger/20 disabled:opacity-45 text-sm font-medium text-danger px-3 py-2 transition-colors cursor-pointer"
                  >
                    Remove
                  </button>
                )}
              </div>
            )}

            <p className="text-[11px] text-ink-muted">
              IMDb data courtesy of IMDb (imdb.com). Used with permission for personal, non-commercial use.
            </p>
          </div>

          {ratingsMsg && (
            <div className="rounded-lg bg-canvas border border-tone/12 px-3 py-2 text-sm text-ink-secondary">
              {ratingsMsg}
            </div>
          )}
          {ratingsErr && (
            <div className="rounded-lg bg-danger/10 border border-danger/30 px-3 py-2 text-sm text-danger">
              {ratingsErr}
            </div>
          )}
        </div>
      )}
    </div>
    </div>
  );
}
