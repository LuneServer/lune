import { useEffect, useRef, useState, type ChangeEvent } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Download,
  FileJson,
  Loader2,
  PlugZap,
  Server,
  Upload,
  X,
} from 'lucide-react';
import {
  api,
  ApiError,
  type ImportSource,
  type MyImportServers,
  type RemoteImportUser,
  type TestImportConnectionResult,
  type WatchStateExport,
  type WatchStateImportRequest,
  type WatchStateImportResult,
} from '../lib/api';
import { useBodyScrollLock } from '../lib/useBodyScrollLock';

interface TargetUser {
  id: string;
  display_name: string;
  username: string;
}

interface Props {
  /** When set (Admin Console), imports into this user's account instead of the current user. */
  targetUser?: TargetUser;
  onClose: () => void;
  onImported?: () => void;
}

const SOURCE_TABS: { id: ImportSource; label: string }[] = [
  { id: 'plex', label: 'Plex' },
  { id: 'jellyfin', label: 'Jellyfin' },
  { id: 'emby', label: 'Emby' },
  { id: 'json', label: 'JSON File' },
];

const inputClass =
  'w-full rounded-lg bg-canvas border border-hairline px-3 py-2 text-base sm:text-sm text-ink placeholder:text-ink-muted focus:outline-none focus:border-tone/50';

export function WatchStateImportModal({ targetUser, onClose, onImported }: Props) {
  useBodyScrollLock(true);

  // Administrators (and the Admin Console, which imports for a target user) may use any server
  // address. Members may only import from servers an administrator approved, because the request
  // comes from the Lune server and could otherwise reach anything on its network.
  const [importServers, setImportServers] = useState<MyImportServers | null>(
    targetUser ? { any_server: true, servers: [] } : null,
  );
  const anyServer = importServers?.any_server ?? false;
  const approvedServers = importServers?.servers ?? [];
  const sourceTabs = anyServer
    ? SOURCE_TABS
    : SOURCE_TABS.filter((tab) => tab.id === 'json' || approvedServers.some((s) => s.source === tab.id));
  const [source, setSource] = useState<ImportSource>(targetUser ? 'plex' : 'json');
  const [serverUrl, setServerUrl] = useState('');
  const [token, setToken] = useState('');
  const [authMode, setAuthMode] = useState<'token' | 'password'>('token');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [remoteUserId, setRemoteUserId] = useState('');
  const [remoteUsers, setRemoteUsers] = useState<RemoteImportUser[]>([]);

  // JSON upload state
  const [jsonFileName, setJsonFileName] = useState('');
  const [jsonData, setJsonData] = useState<WatchStateExport | null>(null);
  const [jsonError, setJsonError] = useState('');
  const fileInputRef = useRef<HTMLInputElement>(null);

  // Import options
  const [dryRun, setDryRun] = useState(true);
  const [overwrite, setOverwrite] = useState(false);

  // Connection test state
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<TestImportConnectionResult | null>(null);
  const [testError, setTestError] = useState('');

  // Import execution state
  const [importing, setImporting] = useState(false);
  const [importError, setImportError] = useState('');
  const [result, setResult] = useState<WatchStateImportResult | null>(null);
  const [detailFilter, setDetailFilter] = useState<'all' | 'applied' | 'skipped' | 'unmatched'>('all');

  // Export state
  const [exporting, setExporting] = useState(false);
  const [exportError, setExportError] = useState('');

  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === 'Escape' && !importing) {
        onClose();
      }
    }
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose, importing]);

  useEffect(() => {
    if (targetUser) return;
    let cancelled = false;
    api
      .myImportServers()
      .catch(() => ({ any_server: false, servers: [] }) as MyImportServers)
      .then((res) => {
        if (cancelled) return;
        setImportServers(res);
        if (res.any_server) {
          setSource('plex');
        } else if (res.servers.length > 0) {
          setSource(res.servers[0].source);
          setServerUrl(res.servers[0].url);
          if (res.servers[0].source !== 'plex') setAuthMode('password');
        }
      });
    return () => {
      cancelled = true;
    };
  }, [targetUser]);

  function handleSourceChange(next: ImportSource) {
    setSource(next);
    if (!anyServer && next !== 'json') {
      setServerUrl(approvedServers.find((s) => s.source === next)?.url ?? '');
    }
    setTestResult(null);
    setTestError('');
    setImportError('');
    setResult(null);
    setRemoteUsers([]);
    setRemoteUserId('');
    if (next === 'plex') {
      setAuthMode('token');
    }
  }

  async function handleTestConnection() {
    if (source === 'json') return;
    setTesting(true);
    setTestError('');
    setTestResult(null);
    try {
      const res = await api.testImportConnection({
        source,
        server_url: serverUrl.trim(),
        ...(source === 'plex' || authMode === 'token'
          ? { token: token.trim() || undefined }
          : { username: username.trim() || undefined, password: password || undefined }),
      });
      setTestResult(res);
      if (res.users && res.users.length > 0) {
        setRemoteUsers(res.users);
        if (!remoteUserId || !res.users.some((u) => u.id === remoteUserId)) {
          setRemoteUserId(res.users[0].id);
        }
      } else {
        setRemoteUsers([]);
      }
    } catch (err) {
      setTestError(err instanceof ApiError ? err.message : 'Connection test failed');
    } finally {
      setTesting(false);
    }
  }

  async function handleJsonFileChange(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    setJsonError('');
    setImportError('');
    setResult(null);
    if (!file) {
      setJsonFileName('');
      setJsonData(null);
      return;
    }
    try {
      const text = await file.text();
      const parsed = JSON.parse(text) as WatchStateExport;
      if (!parsed || !Array.isArray(parsed.items)) {
        throw new Error('JSON file must contain an "items" array.');
      }
      setJsonFileName(file.name);
      setJsonData(parsed);
    } catch (err) {
      setJsonFileName(file.name);
      setJsonData(null);
      setJsonError(err instanceof Error ? err.message : 'Invalid JSON file');
    }
  }

  async function handleExportWatchState() {
    setExporting(true);
    setExportError('');
    try {
      const data = await api.exportOwnWatchState();
      const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      const dateStr = new Date().toISOString().slice(0, 10);
      a.href = url;
      a.download = `lune-watch-state-${dateStr}.json`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    } catch (err) {
      setExportError(err instanceof ApiError ? err.message : 'Failed to export watch state');
    } finally {
      setExporting(false);
    }
  }

  function buildImportPayload(overrideDryRun?: boolean): WatchStateImportRequest {
    const effectiveDryRun = overrideDryRun ?? dryRun;
    if (source === 'json') {
      return {
        source: 'json',
        data: jsonData ?? undefined,
        dry_run: effectiveDryRun,
        overwrite,
      };
    }
    return {
      source,
      server_url: serverUrl.trim(),
      ...(source === 'plex' || authMode === 'token'
        ? { token: token.trim() || undefined }
        : { username: username.trim() || undefined, password: password || undefined }),
      ...(source !== 'plex' && remoteUserId ? { remote_user_id: remoteUserId } : {}),
      dry_run: effectiveDryRun,
      overwrite,
    };
  }

  const canRunImport = (() => {
    if (importing) return false;
    if (source === 'json') return Boolean(jsonData && jsonData.items.length > 0);
    if (!serverUrl.trim()) return false;
    if (source === 'plex') return Boolean(token.trim());
    if (authMode === 'token') return Boolean(token.trim());
    return Boolean(username.trim());
  })();

  const canTestConnection = (() => {
    if (testing || source === 'json') return false;
    if (!serverUrl.trim()) return false;
    if (source === 'plex') return Boolean(token.trim());
    if (authMode === 'token') return Boolean(token.trim());
    return Boolean(username.trim());
  })();

  async function runImport(overrideDryRun?: boolean) {
    setImporting(true);
    setImportError('');
    setDetailFilter('all');
    try {
      const payload = buildImportPayload(overrideDryRun);
      const res = targetUser
        ? await api.adminImportUserWatchState(targetUser.id, payload)
        : await api.importOwnWatchState(payload);
      setResult(res);
      if (!res.dry_run && res.applied > 0) {
        onImported?.();
      }
    } catch (err) {
      setImportError(err instanceof ApiError ? err.message : 'Watch-state import failed');
    } finally {
      setImporting(false);
    }
  }

  const filteredDetails = (result?.details ?? []).filter((d) => {
    if (detailFilter === 'all') return true;
    if (detailFilter === 'applied') return d.status === 'applied' || d.status === 'would_apply';
    return d.status === detailFilter;
  });

  function formatItemLabel(d: WatchStateImportResult['details'][number]): string {
    if (d.series_title && d.season_number !== undefined && d.episode_number !== undefined) {
      const code = `S${String(d.season_number).padStart(2, '0')}E${String(d.episode_number).padStart(2, '0')}`;
      return `${d.series_title} · ${code}${d.title ? ` · ${d.title}` : ''}`;
    }
    return d.year ? `${d.title} (${d.year})` : d.title;
  }

  return (
    <div
      className="fixed inset-0 z-[60] bg-black/60 backdrop-blur-md flex items-center justify-center sm:p-6"
      onClick={() => {
        if (!importing) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="watch-import-title"
        onClick={(e) => e.stopPropagation()}
        className="w-full h-dvh sm:h-auto sm:max-h-[88dvh] sm:max-w-2xl flex flex-col overflow-hidden sm:rounded-2xl bg-surface/95 backdrop-blur-xl backdrop-saturate-150 sm:border border-tone/12 shadow-2xl"
      >
        <header className="shrink-0 flex items-start justify-between gap-4 px-6 pt-5 pb-4 border-b border-tone/[0.08]">
          <div className="min-w-0">
            <h2 id="watch-import-title" className="text-base font-semibold text-ink">
              {targetUser
                ? `Import Watch State for ${targetUser.display_name}`
                : 'Watch State Import & Export'}
            </h2>
            <p className="text-xs text-ink-muted mt-0.5">
              {targetUser
                ? `Migrate watched progress, favorites, and watchlist into @${targetUser.username}.`
                : 'Import watch progress from Plex, Jellyfin, Emby, or a Lune JSON backup.'}
            </p>
          </div>
          <button
            type="button"
            disabled={importing}
            onClick={onClose}
            aria-label="Close"
            className="p-1.5 -mr-1.5 rounded-lg text-ink-secondary hover:text-ink hover:bg-elevated cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </header>

        <div className="flex-1 min-h-0 overflow-y-auto px-6 py-5 space-y-5">
          {/* Source Selector */}
          <div className="flex items-center gap-1.5 p-1 rounded-xl bg-canvas border border-tone/[0.08]">
            {sourceTabs.map((tab) => {
              const active = source === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => handleSourceChange(tab.id)}
                  className={`flex-1 px-3 py-2 rounded-lg text-sm font-medium transition-colors cursor-pointer ${
                    active ? 'bg-elevated text-ink' : 'text-ink-secondary hover:text-ink'
                  }`}
                >
                  {tab.label}
                </button>
              );
            })}
          </div>

          {importServers && !anyServer && (
            <p className="text-xs text-ink-secondary">
              {approvedServers.length > 0
                ? 'You can import from the media servers your administrator has approved, signing in with your own account. For anything else, use a Lune JSON export.'
                : 'Importing straight from a Plex, Jellyfin or Emby server needs your administrator to approve that server first (Admin Console → Users). Until then, use a Lune JSON export, or ask an admin to import for you.'}
            </p>
          )}

          {/* Plex / Jellyfin / Emby Form */}
          {source !== 'json' && (
            <div className="rounded-xl bg-canvas/50 border border-tone/[0.08] p-4 space-y-3.5">
              <div className="space-y-1.5">
                <label className="block text-xs font-medium text-ink-secondary">
                  {source === 'plex' ? 'Plex Server URL' : source === 'jellyfin' ? 'Jellyfin Server URL' : 'Emby Server URL'}
                </label>
                {anyServer ? (
                  <input
                    type="url"
                    value={serverUrl}
                    onChange={(e) => setServerUrl(e.target.value)}
                    placeholder={source === 'plex' ? 'http://192.168.1.10:32400' : 'http://192.168.1.10:8096'}
                    className={inputClass}
                  />
                ) : (
                  <select value={serverUrl} onChange={(e) => setServerUrl(e.target.value)} className={inputClass}>
                    {approvedServers
                      .filter((s) => s.source === source)
                      .map((s) => (
                        <option key={s.url} value={s.url}>
                          {s.label ? `${s.label} (${s.url})` : s.url}
                        </option>
                      ))}
                  </select>
                )}
              </div>

              {(source === 'jellyfin' || source === 'emby') && (
                <div className="flex items-center gap-2 text-xs">
                  <span className="text-ink-secondary">Authentication:</span>
                  <button
                    type="button"
                    onClick={() => setAuthMode('token')}
                    className={`px-2.5 py-1 rounded-md border transition-colors cursor-pointer ${
                      authMode === 'token'
                        ? 'bg-tone/12 border-tone/35 text-ink font-medium'
                        : 'bg-canvas border-hairline text-ink-secondary hover:text-ink'
                    }`}
                  >
                    API Key
                  </button>
                  <button
                    type="button"
                    onClick={() => setAuthMode('password')}
                    className={`px-2.5 py-1 rounded-md border transition-colors cursor-pointer ${
                      authMode === 'password'
                        ? 'bg-tone/12 border-tone/35 text-ink font-medium'
                        : 'bg-canvas border-hairline text-ink-secondary hover:text-ink'
                    }`}
                  >
                    Username &amp; Password
                  </button>
                </div>
              )}

              {source === 'plex' || authMode === 'token' ? (
                <div className="space-y-1.5">
                  <label className="block text-xs font-medium text-ink-secondary">
                    {source === 'plex' ? 'X-Plex-Token' : 'API Key'}
                  </label>
                  <input
                    type="password"
                    value={token}
                    onChange={(e) => setToken(e.target.value)}
                    placeholder={source === 'plex' ? 'Paste your X-Plex-Token' : 'Paste your server API key'}
                    autoComplete="off"
                    className={inputClass}
                  />
                </div>
              ) : (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div className="space-y-1.5">
                    <label className="block text-xs font-medium text-ink-secondary">Username</label>
                    <input
                      type="text"
                      value={username}
                      onChange={(e) => setUsername(e.target.value)}
                      placeholder="Username"
                      autoComplete="off"
                      className={inputClass}
                    />
                  </div>
                  <div className="space-y-1.5">
                    <label className="block text-xs font-medium text-ink-secondary">Password</label>
                    <input
                      type="password"
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      placeholder="Password"
                      autoComplete="off"
                      className={inputClass}
                    />
                  </div>
                </div>
              )}

              <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
                <button
                  type="button"
                  disabled={!canTestConnection}
                  onClick={handleTestConnection}
                  className="inline-flex items-center gap-2 px-3.5 py-2 rounded-lg bg-elevated hover:bg-hairline disabled:opacity-50 border border-tone/12 text-sm font-medium text-ink transition-colors cursor-pointer"
                >
                  {testing ? <Loader2 className="w-4 h-4 animate-spin" /> : <PlugZap className="w-4 h-4" />}
                  Test Connection
                </button>

                {testResult?.ok && (
                  <div className="inline-flex items-center gap-1.5 text-xs text-healthy">
                    <CheckCircle2 className="w-4 h-4 shrink-0" />
                    <span>
                      Connected{testResult.server_name ? ` to ${testResult.server_name}` : ''}
                      {testResult.version ? ` (v${testResult.version})` : ''}
                      {testResult.section_count !== undefined
                        ? ` · ${testResult.section_count} ${testResult.section_count === 1 ? 'library' : 'libraries'}`
                        : ''}
                    </span>
                  </div>
                )}
              </div>

              {testError && (
                <div className="rounded-lg bg-danger/10 border border-danger/30 px-3 py-2 text-xs text-danger flex items-start gap-2">
                  <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                  <span>{testError}</span>
                </div>
              )}

              {testResult && !testResult.ok && testResult.message && (
                <div className="rounded-lg bg-danger/10 border border-danger/30 px-3 py-2 text-xs text-danger flex items-start gap-2">
                  <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                  <span>{testResult.message}</span>
                </div>
              )}

              {(source === 'jellyfin' || source === 'emby') && remoteUsers.length > 0 && (
                <div className="space-y-1.5 pt-2 border-t border-tone/[0.08]">
                  <label className="block text-xs font-medium text-ink-secondary">
                    Source User ({remoteUsers.length} found)
                  </label>
                  <select
                    value={remoteUserId}
                    onChange={(e) => setRemoteUserId(e.target.value)}
                    className={`${inputClass} cursor-pointer`}
                  >
                    {remoteUsers.map((u) => (
                      <option key={u.id} value={u.id}>
                        {u.name}
                        {u.is_admin ? ' (Admin)' : ''}
                      </option>
                    ))}
                  </select>
                </div>
              )}
            </div>
          )}

          {/* JSON Import + Export */}
          {source === 'json' && (
            <div className="space-y-3">
              <div className="rounded-xl bg-canvas/50 border border-tone/[0.08] p-4 space-y-3">
                <div className="flex items-start justify-between gap-4">
                  <div>
                    <div className="text-sm font-medium text-ink flex items-center gap-2">
                      <FileJson className="w-4 h-4 text-ink-secondary" />
                      Import from JSON File
                    </div>
                    <p className="text-xs text-ink-muted mt-0.5">
                      Select a watch-state JSON file exported from Lune.
                    </p>
                  </div>
                  <input
                    ref={fileInputRef}
                    type="file"
                    accept=".json,application/json"
                    onChange={handleJsonFileChange}
                    className="hidden"
                  />
                  <button
                    type="button"
                    onClick={() => fileInputRef.current?.click()}
                    className="shrink-0 inline-flex items-center gap-2 px-3.5 py-2 rounded-lg bg-elevated hover:bg-hairline border border-tone/12 text-sm font-medium text-ink transition-colors cursor-pointer"
                  >
                    <Upload className="w-4 h-4" />
                    Choose JSON
                  </button>
                </div>

                {jsonData && (
                  <div className="rounded-lg bg-surface border border-tone/[0.08] px-3.5 py-2.5 text-xs text-ink-secondary flex flex-wrap items-center justify-between gap-2 tabular-nums">
                    <span className="text-ink font-medium truncate">{jsonFileName}</span>
                    <span>
                      {jsonData.items.length} {jsonData.items.length === 1 ? 'item' : 'items'}
                      {jsonData.username ? ` · @${jsonData.username}` : ''}
                      {jsonData.exported_at
                        ? ` · exported ${new Date(jsonData.exported_at).toLocaleDateString()}`
                        : ''}
                    </span>
                  </div>
                )}

                {jsonError && (
                  <div className="rounded-lg bg-danger/10 border border-danger/30 px-3 py-2 text-xs text-danger">
                    {jsonError}
                  </div>
                )}
              </div>

              {!targetUser && (
                <div className="rounded-xl bg-canvas/50 border border-tone/[0.08] p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div>
                    <div className="text-sm font-medium text-ink">Export Watch State</div>
                    <p className="text-xs text-ink-muted mt-0.5">
                      Download your current watch progress, favorites, and watchlist as portable JSON.
                    </p>
                  </div>
                  <button
                    type="button"
                    disabled={exporting}
                    onClick={handleExportWatchState}
                    className="shrink-0 inline-flex items-center justify-center gap-2 px-3.5 py-2 rounded-lg bg-elevated hover:bg-hairline disabled:opacity-50 border border-tone/12 text-sm font-medium text-ink transition-colors cursor-pointer"
                  >
                    {exporting ? <Loader2 className="w-4 h-4 animate-spin" /> : <Download className="w-4 h-4" />}
                    Export JSON
                  </button>
                </div>
              )}

              {exportError && (
                <div className="rounded-lg bg-danger/10 border border-danger/30 px-3 py-2 text-xs text-danger">
                  {exportError}
                </div>
              )}
            </div>
          )}

          {/* Options */}
          <div className="rounded-xl bg-canvas/50 border border-tone/[0.08] divide-y divide-tone/[0.06]">
            <label className="px-4 py-3 flex items-center justify-between gap-4 cursor-pointer">
              <div>
                <div className="text-sm font-medium text-ink">Dry Run (Preview)</div>
                <div className="text-xs text-ink-muted">
                  Match items and preview what would change without modifying any watch state.
                </div>
              </div>
              <input
                type="checkbox"
                checked={dryRun}
                onChange={(e) => setDryRun(e.target.checked)}
                className="accent-accent w-4 h-4 shrink-0"
              />
            </label>
            <label className="px-4 py-3 flex items-center justify-between gap-4 cursor-pointer">
              <div>
                <div className="text-sm font-medium text-ink">Overwrite existing progress</div>
                <div className="text-xs text-ink-muted">
                  Replace existing Lune progress even if the item is already watched or further along.
                </div>
              </div>
              <input
                type="checkbox"
                checked={overwrite}
                onChange={(e) => setOverwrite(e.target.checked)}
                className="accent-accent w-4 h-4 shrink-0"
              />
            </label>
          </div>

          {importError && (
            <div className="rounded-lg bg-danger/10 border border-danger/30 px-3.5 py-2.5 text-sm text-danger flex items-start gap-2">
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{importError}</span>
            </div>
          )}

          {/* Summary Report */}
          {result && (
            <div className="rounded-xl bg-canvas/70 border border-tone/12 p-4 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Server className="w-4 h-4 text-ink-secondary" />
                  <h3 className="text-sm font-semibold text-ink">
                    {result.dry_run ? 'Dry Run Preview' : 'Import Summary'}
                  </h3>
                  <span className="px-2 py-0.5 rounded-full bg-elevated text-[11px] font-medium uppercase tracking-wide text-ink-secondary">
                    {result.source}
                  </span>
                </div>
                {result.dry_run && result.applied > 0 && (
                  <button
                    type="button"
                    disabled={importing}
                    onClick={() => runImport(false)}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-accent hover:bg-accent-hover disabled:opacity-50 text-on-accent font-semibold text-xs transition-colors cursor-pointer"
                  >
                    {importing && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                    Apply {result.applied} {result.applied === 1 ? 'Change' : 'Changes'} Now
                  </button>
                )}
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 tabular-nums">
                <div className="rounded-lg bg-surface border border-tone/[0.08] px-3 py-2">
                  <div className="text-[11px] uppercase tracking-wider text-ink-muted">Matched</div>
                  <div className="text-lg font-semibold text-ink mt-0.5">
                    {result.matched}
                    <span className="text-xs font-normal text-ink-muted"> / {result.total_source_items}</span>
                  </div>
                </div>
                <div className="rounded-lg bg-surface border border-tone/[0.08] px-3 py-2">
                  <div className="text-[11px] uppercase tracking-wider text-ink-muted">
                    {result.dry_run ? 'Would Update' : 'Updated'}
                  </div>
                  <div className="text-lg font-semibold text-healthy mt-0.5">{result.applied}</div>
                </div>
                <div className="rounded-lg bg-surface border border-tone/[0.08] px-3 py-2">
                  <div className="text-[11px] uppercase tracking-wider text-ink-muted">Skipped</div>
                  <div className="text-lg font-semibold text-ink-secondary mt-0.5">{result.skipped}</div>
                </div>
                <div className="rounded-lg bg-surface border border-tone/[0.08] px-3 py-2">
                  <div className="text-[11px] uppercase tracking-wider text-ink-muted">Unmatched</div>
                  <div className="text-lg font-semibold text-warning mt-0.5">{result.unmatched}</div>
                </div>
              </div>

              {(result.progress_updated > 0 || result.favorites_added > 0 || result.watchlist_added > 0) && (
                <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-ink-secondary tabular-nums">
                  <span>Progress: {result.progress_updated}</span>
                  <span>Favorites: {result.favorites_added}</span>
                  <span>Watchlist: {result.watchlist_added}</span>
                </div>
              )}

              {result.details.length > 0 && (
                <div className="space-y-2">
                  <div className="flex flex-wrap items-center gap-1.5 text-xs">
                    {(['all', 'applied', 'skipped', 'unmatched'] as const).map((f) => (
                      <button
                        key={f}
                        type="button"
                        onClick={() => setDetailFilter(f)}
                        className={`px-2.5 py-1 rounded-md border capitalize cursor-pointer transition-colors ${
                          detailFilter === f
                            ? 'bg-tone/12 border-tone/35 text-ink font-medium'
                            : 'bg-surface border-hairline text-ink-secondary hover:text-ink'
                        }`}
                      >
                        {f === 'applied' && result.dry_run ? 'Would update' : f}
                      </button>
                    ))}
                  </div>

                  <div className="max-h-56 overflow-y-auto rounded-lg bg-surface border border-tone/[0.08] divide-y divide-tone/[0.06]">
                    {filteredDetails.length === 0 ? (
                      <div className="px-3 py-4 text-xs text-ink-muted text-center">
                        No items in this category.
                      </div>
                    ) : (
                      filteredDetails.map((d, idx) => {
                        const isGood = d.status === 'applied' || d.status === 'would_apply';
                        const isUnmatched = d.status === 'unmatched';
                        return (
                          <div
                            key={`${d.kind}-${d.title}-${idx}`}
                            className="px-3 py-2 flex items-start justify-between gap-3 text-xs"
                          >
                            <div className="min-w-0">
                              <div className="text-ink font-medium truncate">{formatItemLabel(d)}</div>
                              {(d.matched_by || d.reason) && (
                                <div className="text-ink-muted mt-0.5 truncate">
                                  {d.matched_by ? `Matched by ${d.matched_by}` : ''}
                                  {d.matched_by && d.reason ? ' · ' : ''}
                                  {d.reason ?? ''}
                                </div>
                              )}
                            </div>
                            <span
                              className={`shrink-0 px-2 py-0.5 rounded-full text-[11px] font-medium ${
                                isGood
                                  ? 'bg-healthy/15 text-healthy'
                                  : isUnmatched
                                    ? 'bg-warning/15 text-warning'
                                    : 'bg-elevated text-ink-secondary'
                              }`}
                            >
                              {d.status === 'would_apply' ? 'would update' : d.status}
                            </span>
                          </div>
                        );
                      })
                    )}
                  </div>
                  {result.details_truncated && (
                    <p className="text-[11px] text-ink-muted">
                      Showing first {result.details.length} items (report truncated for brevity).
                    </p>
                  )}
                </div>
              )}
            </div>
          )}
        </div>

        <footer className="shrink-0 flex items-center justify-between gap-3 px-6 py-4 border-t border-tone/[0.08] bg-canvas/30">
          {!targetUser && source !== 'json' ? (
            <button
              type="button"
              disabled={exporting}
              onClick={handleExportWatchState}
              className="inline-flex items-center gap-1.5 text-xs font-medium text-ink-secondary hover:text-ink disabled:opacity-50 cursor-pointer"
            >
              {exporting ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Download className="w-3.5 h-3.5" />}
              Export Watch State
            </button>
          ) : (
            <span />
          )}

          <div className="flex items-center gap-2.5">
            <button
              type="button"
              disabled={importing}
              onClick={onClose}
              className="px-4 py-2 rounded-lg text-sm text-ink-secondary hover:text-ink cursor-pointer"
            >
              Close
            </button>
            <button
              type="button"
              disabled={!canRunImport}
              onClick={() => runImport()}
              className="inline-flex items-center gap-2 px-5 py-2 rounded-lg bg-accent hover:bg-accent-hover disabled:opacity-50 text-on-accent font-semibold text-sm transition-colors cursor-pointer"
            >
              {importing && <Loader2 className="w-4 h-4 animate-spin" />}
              {importing ? 'Importing…' : dryRun ? 'Preview Import' : 'Run Import'}
            </button>
          </div>
        </footer>
      </div>
    </div>
  );
}
