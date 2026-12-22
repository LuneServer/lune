import { useEffect, useRef, useState, type ChangeEvent, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  ChevronDown,
  Download,
  FileText,
  Loader2,
  PlugZap,
  Server,
  Upload,
  X,
} from 'lucide-react';
import {
  api,
  type ImportSource,
  type MyImportServers,
  type RemoteImportUser,
  type TestImportConnectionResult,
  type WatchStateExport,
  type WatchStateImportRequest,
  type WatchStateImportResult,
} from '../lib/api';
import { formatServerError } from '../lib/errorMessage';
import { matchText, readLuneFile, reasonText, sourceName } from '../lib/watchedImport';
import { useDialogFocus } from '../lib/useDialogFocus';
import { formatEpisodeCode } from '../lib/episodeFormat';
import { Switch } from './Switch';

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
  { id: 'json', label: 'Lune file' },
];

const inputClass =
  'w-full h-11 rounded-xl bg-surface border border-tone/12 px-3.5 text-base sm:text-sm text-ink placeholder:text-ink-secondary focus:outline-none focus-visible:ring-2 focus-visible:ring-tone/55';
const selectClass =
  'appearance-none w-full h-11 rounded-xl bg-surface border border-tone/12 pl-3.5 pr-10 text-base sm:text-sm text-ink focus:outline-none focus-visible:ring-2 focus-visible:ring-tone/55 cursor-pointer';

function statusLabel(status: string, dryRun: boolean): string {
  switch (status) {
    case 'all':
      return 'All';
    case 'skipped':
      return 'Left as is';
    case 'unmatched':
      return 'Not found';
    case 'would_apply':
      return 'Would import';
    default:
      return dryRun ? 'Would import' : 'Imported';
  }
}

export function WatchStateImportModal({ targetUser, onClose, onImported }: Props) {
  const panelRef = useRef<HTMLDivElement>(null);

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
  const tablistRef = useRef<HTMLDivElement>(null);

  // Import options
  const [dryRun, setDryRun] = useState(true);
  const [overwrite, setOverwrite] = useState(false);

  // Connection test state
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<TestImportConnectionResult | null>(null);
  const [testError, setTestError] = useState('');

  // Import execution state
  const [importing, setImporting] = useState(false);
  const [runningCheck, setRunningCheck] = useState(false);
  const [importError, setImportError] = useState('');
  const [result, setResult] = useState<WatchStateImportResult | null>(null);
  const outcomeRef = useRef<HTMLDivElement>(null);
  const [detailFilter, setDetailFilter] = useState<'all' | 'applied' | 'skipped' | 'unmatched'>('all');

  // Export state
  const [exporting, setExporting] = useState(false);
  const [exportError, setExportError] = useState('');

  useDialogFocus(panelRef, {
    onClose,
    closeOnEscape: !importing,
  });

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

  function handleSourceKeyDown(idx: number, e: ReactKeyboardEvent<HTMLButtonElement>) {
    let nextIdx: number | null = null;
    if (e.key === 'ArrowRight' || e.key === 'ArrowDown') nextIdx = (idx + 1) % sourceTabs.length;
    else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') nextIdx = (idx - 1 + sourceTabs.length) % sourceTabs.length;
    else if (e.key === 'Home') nextIdx = 0;
    else if (e.key === 'End') nextIdx = sourceTabs.length - 1;
    if (nextIdx !== null) {
      e.preventDefault();
      handleSourceChange(sourceTabs[nextIdx].id);
      const tabs = tablistRef.current?.querySelectorAll<HTMLButtonElement>('[role="tab"]');
      tabs?.[nextIdx]?.focus();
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
      setTestError(formatServerError(err, 'Lune couldn’t connect to that server. Check the address and try again.'));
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
      const data = readLuneFile(await file.text());
      setJsonFileName(file.name);
      setJsonData(data);
      if (!data) setJsonError(`${file.name} isn’t a file saved from Lune. Choose another one.`);
    } catch {
      setJsonFileName(file.name);
      setJsonData(null);
      setJsonError(`Your browser couldn’t open ${file.name}. Try again.`);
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
      a.download = `lune-watched-${dateStr}.json`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    } catch (err) {
      setExportError(formatServerError(err, 'Couldn’t save the file. Try again.'));
    } finally {
      setExporting(false);
    }
  }

  function buildImportPayload(dryRunNow: boolean): WatchStateImportRequest {
    if (source === 'json') {
      return {
        source: 'json',
        data: jsonData ?? undefined,
        dry_run: dryRunNow,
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
      dry_run: dryRunNow,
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
    const dryRunNow = overrideDryRun ?? dryRun;
    setImporting(true);
    setRunningCheck(dryRunNow);
    setImportError('');
    setDetailFilter('all');
    try {
      const payload = buildImportPayload(dryRunNow);
      const res = targetUser
        ? await api.adminImportUserWatchState(targetUser.id, payload)
        : await api.importOwnWatchState(payload);
      setResult(res);
      if (!res.dry_run && res.applied > 0) {
        onImported?.();
      }
    } catch (err) {
      setImportError(formatServerError(err, dryRunNow ? 'Couldn’t check that. Try again.' : 'Couldn’t import that. Try again.'));
    } finally {
      setImporting(false);
    }
  }

  // The outcome appears under the form, below the fold on a phone, so bring it into view.
  useEffect(() => {
    if (result || importError) outcomeRef.current?.scrollIntoView({ block: 'start' });
  }, [result, importError]);

  const filteredDetails = (result?.details ?? []).filter((d) => {
    if (detailFilter === 'all') return true;
    if (detailFilter === 'applied') return d.status === 'applied' || d.status === 'would_apply';
    return d.status === detailFilter;
  });

  function formatItemLabel(d: WatchStateImportResult['details'][number]): string {
    const code = d.series_title ? formatEpisodeCode(d) : '';
    if (d.series_title && code) {
      return `${d.series_title} · ${code}${d.title ? ` · ${d.title}` : ''}`;
    }
    return d.year ? `${d.title} (${d.year})` : d.title;
  }

  return (
    <div
      className="fixed inset-0 z-[60] bg-black/55 backdrop-blur-md flex items-center justify-center sm:p-6 overscroll-contain"
      onClick={() => {
        if (!importing) onClose();
      }}
    >
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="watch-import-title"
        onClick={(e) => e.stopPropagation()}
        className="w-full h-dvh sm:h-auto sm:max-h-[88dvh] sm:max-w-2xl flex flex-col overflow-hidden sm:rounded-[24px] bg-surface sm:border border-tone/12 shadow-[0_28px_60px_-18px_rgba(0,0,0,0.55)] focus:outline-none"
      >
        <header className="shrink-0 flex items-start justify-between gap-4 px-5 sm:px-6 pt-[max(1.25rem,env(safe-area-inset-top))] sm:pt-5 pb-4 border-b border-tone/[0.08]">
          <div className="min-w-0">
            <h2 id="watch-import-title" className="text-lg font-semibold tracking-[-0.02em] text-ink">
              {targetUser
                ? `What ${targetUser.display_name} has watched`
                : 'What you’ve watched'}
            </h2>
            <p className="text-sm text-ink-secondary mt-0.5">
              {targetUser
                ? `Bring it in from another server, with favourites and watchlist, for @${targetUser.username}.`
                : 'Bring it in from another server, with your favourites and watchlist, or save a copy.'}
            </p>
          </div>
          <button
            type="button"
            disabled={importing}
            onClick={onClose}
            aria-label="Close"
            className="w-11 h-11 -mr-2 -mt-1.5 shrink-0 rounded-full grid place-items-center text-ink-secondary hover:text-ink hover:bg-tone/[0.08] transition-colors cursor-pointer disabled:opacity-40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
          >
            <X className="w-5 h-5" aria-hidden="true" />
          </button>
        </header>

        <div className="flex-1 min-h-0 overflow-y-auto overscroll-contain px-5 sm:px-6 py-5 space-y-5">
          {/* Source Selector */}
          <div
            ref={tablistRef}
            role="tablist"
            aria-label="Where to import from"
            className="flex items-center gap-1 p-1 rounded-full bg-canvas border border-tone/[0.08]"
          >
            {sourceTabs.map((tab, idx) => {
              const active = source === tab.id;
              return (
                <button
                  key={tab.id}
                  id={`import-tab-${tab.id}`}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  aria-controls="import-panel"
                  tabIndex={active ? 0 : -1}
                  onClick={() => handleSourceChange(tab.id)}
                  onKeyDown={(e) => handleSourceKeyDown(idx, e)}
                  className={`flex-1 min-h-11 px-3 rounded-full text-sm font-semibold transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55 ${
                    active ? 'bg-tone/12 text-ink' : 'text-ink-secondary hover:text-ink'
                  }`}
                >
                  {tab.label}
                </button>
              );
            })}
          </div>

          <div id="import-panel" role="tabpanel" aria-labelledby={`import-tab-${source}`} className="space-y-5">
            {importServers && !anyServer && (
              <p className="text-xs text-ink-secondary leading-relaxed">
                {approvedServers.length > 0
                  ? 'You can import from the servers your admin has approved, with your own sign-in for that server. For anything else, use a file saved from Lune.'
                  : 'To import straight from Plex, Jellyfin or Emby, ask your admin to approve that server first, or to import for you. You can always use a file saved from Lune.'}
              </p>
            )}

            {/* Plex / Jellyfin / Emby Form */}
            {source !== 'json' && (
              <div className="rounded-2xl bg-canvas border border-tone/[0.08] p-4 space-y-4">
                <div className="space-y-1.5">
                  <label htmlFor="import-server-url" className="block text-xs font-medium text-ink-secondary">
                    {sourceName(source)} server address
                  </label>
                  {anyServer ? (
                    <input
                      id="import-server-url"
                      type="url"
                      value={serverUrl}
                      onChange={(e) => setServerUrl(e.target.value)}
                      placeholder={source === 'plex' ? 'http://192.168.1.10:32400' : 'http://192.168.1.10:8096'}
                      className={inputClass}
                    />
                  ) : (
                    <div className="relative">
                      <select
                        id="import-server-url"
                        value={serverUrl}
                        onChange={(e) => setServerUrl(e.target.value)}
                        className={selectClass}
                      >
                        {approvedServers
                          .filter((s) => s.source === source)
                          .map((s) => (
                            <option key={s.url} value={s.url}>
                              {s.label ? `${s.label} (${s.url})` : s.url}
                            </option>
                          ))}
                      </select>
                      <ChevronDown
                        className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 w-4 h-4 text-ink-secondary"
                        aria-hidden="true"
                      />
                    </div>
                  )}
                </div>

                {(source === 'jellyfin' || source === 'emby') && (
                  <div className="flex flex-wrap items-center gap-2 text-xs">
                    <span className="text-ink-secondary font-medium">Sign in with</span>
                    <button
                      type="button"
                      aria-pressed={authMode === 'token'}
                      onClick={() => setAuthMode('token')}
                      className={`h-11 px-4 rounded-full border text-xs font-semibold transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55 ${
                        authMode === 'token'
                          ? 'bg-tone/12 border-tone/35 text-ink'
                          : 'bg-surface border-tone/10 text-ink-secondary hover:text-ink'
                      }`}
                    >
                      API key
                    </button>
                    <button
                      type="button"
                      aria-pressed={authMode === 'password'}
                      onClick={() => setAuthMode('password')}
                      className={`h-11 px-4 rounded-full border text-xs font-semibold transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55 ${
                        authMode === 'password'
                          ? 'bg-tone/12 border-tone/35 text-ink'
                          : 'bg-surface border-tone/10 text-ink-secondary hover:text-ink'
                      }`}
                    >
                      Username and password
                    </button>
                  </div>
                )}

                {source === 'plex' || authMode === 'token' ? (
                  <div className="space-y-1.5">
                    <label htmlFor="import-token" className="block text-xs font-medium text-ink-secondary">
                      {source === 'plex' ? 'Plex token' : 'API key'}
                    </label>
                    <input
                      id="import-token"
                      type="password"
                      value={token}
                      onChange={(e) => setToken(e.target.value)}
                      aria-describedby="import-token-hint"
                      autoComplete="off"
                      className={inputClass}
                    />
                    <p id="import-token-hint" className="text-xs text-ink-secondary leading-relaxed">
                      {source === 'plex' ? (
                          <a
                            href="https://support.plex.tv/articles/204059436-finding-an-authentication-token-x-plex-token/"
                            target="_blank"
                            rel="noreferrer"
                            className="font-medium text-ink underline underline-offset-2 decoration-tone/40 hover:decoration-current rounded focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
                          >
                            How to find it
                          </a>
                      ) : (
                        `An admin can make one in ${sourceName(source)}’s dashboard, under API keys.`
                      )}
                    </p>
                  </div>
                ) : (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div className="space-y-1.5">
                      <label htmlFor="import-username" className="block text-xs font-medium text-ink-secondary">
                        Username
                      </label>
                      <input
                        id="import-username"
                        type="text"
                        value={username}
                        onChange={(e) => setUsername(e.target.value)}
                        autoComplete="off"
                        className={inputClass}
                      />
                    </div>
                    <div className="space-y-1.5">
                      <label htmlFor="import-password" className="block text-xs font-medium text-ink-secondary">
                        Password
                      </label>
                      <input
                        id="import-password"
                        type="password"
                        value={password}
                        onChange={(e) => setPassword(e.target.value)}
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
                    className="inline-flex items-center gap-2 h-11 px-4 rounded-full bg-tone/[0.08] hover:bg-tone/[0.14] disabled:opacity-50 text-sm font-semibold text-ink transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
                  >
                    {testing ? (
                      <Loader2 className="w-4 h-4 motion-safe:animate-spin" aria-hidden="true" />
                    ) : (
                      <PlugZap className="w-4 h-4" aria-hidden="true" />
                    )}
                    Check connection
                  </button>

                  {testResult?.ok && (
                    <div role="status" className="inline-flex items-center gap-1.5 text-xs font-medium text-healthy">
                      <CheckCircle2 className="w-4 h-4 shrink-0" aria-hidden="true" />
                      <span>
                        Connected{testResult.server_name ? ` to ${testResult.server_name}` : ''}
                        {testResult.version ? ` (version ${testResult.version})` : ''}
                        {testResult.section_count !== undefined
                          ? ` · ${testResult.section_count} ${testResult.section_count === 1 ? 'library' : 'libraries'}`
                          : ''}
                      </span>
                    </div>
                  )}
                </div>

                {testError && (
                  <div role="alert" className="rounded-xl bg-danger/10 border border-danger/30 px-3.5 py-2.5 text-xs text-danger flex items-start gap-2">
                    <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
                    <span>{testError}</span>
                  </div>
                )}

                {testResult && !testResult.ok && testResult.message && (
                  <div role="alert" className="rounded-xl bg-danger/10 border border-danger/30 px-3.5 py-2.5 text-xs text-danger flex items-start gap-2">
                    <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
                    <span>{formatServerError(testResult.message, 'Lune couldn’t connect to that server.')}</span>
                  </div>
                )}

                {(source === 'jellyfin' || source === 'emby') && remoteUsers.length > 0 && (
                  <div className="space-y-1.5 pt-3 border-t border-tone/[0.08]">
                    <label htmlFor="import-remote-user" className="block text-xs font-medium text-ink-secondary">
                      Whose {sourceName(source)} account?
                    </label>
                    <div className="relative">
                      <select
                        id="import-remote-user"
                        value={remoteUserId}
                        onChange={(e) => setRemoteUserId(e.target.value)}
                        className={selectClass}
                      >
                        {remoteUsers.map((u) => (
                          <option key={u.id} value={u.id}>
                            {u.name}
                            {u.is_admin ? ' (admin)' : ''}
                          </option>
                        ))}
                      </select>
                      <ChevronDown
                        className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 w-4 h-4 text-ink-secondary"
                        aria-hidden="true"
                      />
                    </div>
                  </div>
                )}
              </div>
            )}

            {/* A file saved from Lune, and saving one */}
            {source === 'json' && (
              <div className="space-y-3">
                <div className="rounded-2xl bg-canvas border border-tone/[0.08] p-4 space-y-3">
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                    <div>
                      <div className="text-sm font-medium text-ink flex items-center gap-2">
                        <FileText className="w-4 h-4 text-ink-secondary" aria-hidden="true" />
                        Import a Lune file
                      </div>
                      <p className="text-xs text-ink-secondary mt-0.5">
                        A file saved here or on another Lune server.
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
                      className="shrink-0 inline-flex items-center justify-center gap-2 h-11 px-4 rounded-full bg-tone/[0.08] hover:bg-tone/[0.14] text-sm font-semibold text-ink transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
                    >
                      <Upload className="w-4 h-4" aria-hidden="true" />
                      Choose file
                    </button>
                  </div>

                  {jsonData && (
                    <div className="rounded-xl bg-surface border border-tone/[0.08] px-3.5 py-2.5 text-xs text-ink-secondary flex flex-wrap items-center justify-between gap-2 tabular-nums">
                      <span className="text-ink font-medium truncate">{jsonFileName}</span>
                      <span>
                        {jsonData.items.length} {jsonData.items.length === 1 ? 'title' : 'titles'}
                        {jsonData.username ? ` · @${jsonData.username}` : ''}
                        {jsonData.exported_at
                          ? ` · saved ${new Date(jsonData.exported_at).toLocaleDateString()}`
                          : ''}
                      </span>
                    </div>
                  )}

                  {jsonError && (
                    <div role="alert" className="rounded-xl bg-danger/10 border border-danger/30 px-3.5 py-2.5 text-xs text-danger">
                      {jsonError}
                    </div>
                  )}
                </div>

                {!targetUser && (
                  <div className="rounded-2xl bg-canvas border border-tone/[0.08] p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                    <div>
                      <div className="text-sm font-medium text-ink">Save a copy</div>
                      <p className="text-xs text-ink-secondary mt-0.5">
                        A file of what you’ve watched, your favourites and your watchlist.
                      </p>
                    </div>
                    <button
                      type="button"
                      disabled={exporting}
                      onClick={handleExportWatchState}
                      className="shrink-0 inline-flex items-center justify-center gap-2 h-11 px-4 rounded-full bg-tone/[0.08] hover:bg-tone/[0.14] disabled:opacity-50 text-sm font-semibold text-ink transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
                    >
                      {exporting ? (
                        <Loader2 className="w-4 h-4 motion-safe:animate-spin" aria-hidden="true" />
                      ) : (
                        <Download className="w-4 h-4" aria-hidden="true" />
                      )}
                      Save file
                    </button>
                  </div>
                )}

                {exportError && (
                  <div role="alert" className="rounded-xl bg-danger/10 border border-danger/30 px-3.5 py-2.5 text-xs text-danger">
                    {exportError}
                  </div>
                )}
              </div>
            )}

            {/* Options */}
            <div className="rounded-2xl bg-canvas border border-tone/[0.08] divide-y divide-tone/[0.06]">
              <div className="px-4 py-3.5 flex items-center justify-between gap-4">
                <div className="min-w-0">
                  <div className="text-sm font-medium text-ink">Check first, change nothing</div>
                  <div className="text-xs text-ink-secondary mt-0.5 leading-relaxed">
                    See what would be imported before anything changes.
                  </div>
                </div>
                <Switch checked={dryRun} onChange={setDryRun} label="Check first, change nothing" />
              </div>
              <div className="px-4 py-3.5 flex items-center justify-between gap-4">
                <div className="min-w-0">
                  <div className="text-sm font-medium text-ink">Replace what Lune has</div>
                  <div className="text-xs text-ink-secondary mt-0.5 leading-relaxed">
                    Even where Lune has a title as watched, or further along.
                  </div>
                </div>
                <Switch checked={overwrite} onChange={setOverwrite} label="Replace what Lune has" />
              </div>
            </div>

            {importError && (
              <div ref={outcomeRef} role="alert" className="scroll-my-5 rounded-xl bg-danger/10 border border-danger/30 px-4 py-3 text-sm text-danger flex items-start gap-2">
                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
                <span>{importError}</span>
              </div>
            )}

            {/* Summary Report */}
            {result && (
              <div ref={outcomeRef} className="scroll-mt-5 rounded-2xl bg-canvas border border-tone/12 p-4 space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <Server className="w-4 h-4 text-ink-secondary" aria-hidden="true" />
                    <h3 className="text-sm font-semibold text-ink">
                      {result.dry_run ? 'What would be imported' : 'Imported'}
                    </h3>
                    <span className="px-2.5 py-0.5 rounded-full bg-tone/[0.08] text-xs font-semibold text-ink-secondary">
                      {sourceName(result.source)}
                    </span>
                  </div>
                  {result.dry_run && result.applied > 0 && (
                    <button
                      type="button"
                      disabled={importing}
                      onClick={() => runImport(false)}
                      className="inline-flex items-center gap-1.5 h-11 px-4 rounded-full bg-tone/[0.12] hover:bg-tone/[0.18] disabled:opacity-50 text-ink font-semibold text-xs transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
                    >
                      {importing && <Loader2 className="w-3.5 h-3.5 motion-safe:animate-spin" aria-hidden="true" />}
                      Import {result.applied} {result.applied === 1 ? 'title' : 'titles'}
                    </button>
                  )}
                </div>

                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 tabular-nums">
                  <div className="rounded-xl bg-surface border border-tone/[0.08] px-3.5 py-2.5">
                    <div className="text-xs font-medium text-ink-secondary">In your libraries</div>
                    <div className="text-lg font-semibold text-ink mt-0.5">
                      {result.matched}
                      <span className="text-xs font-normal text-ink-secondary"> of {result.total_source_items}</span>
                    </div>
                  </div>
                  <div className="rounded-xl bg-surface border border-tone/[0.08] px-3.5 py-2.5">
                    <div className="text-xs font-medium text-ink-secondary">
                      {result.dry_run ? 'Would import' : 'Imported'}
                    </div>
                    <div className="text-lg font-semibold text-healthy mt-0.5">{result.applied}</div>
                  </div>
                  <div className="rounded-xl bg-surface border border-tone/[0.08] px-3.5 py-2.5">
                    <div className="text-xs font-medium text-ink-secondary">Left as they are</div>
                    <div className="text-lg font-semibold text-ink-secondary mt-0.5">{result.skipped}</div>
                  </div>
                  <div className="rounded-xl bg-surface border border-tone/[0.08] px-3.5 py-2.5">
                    <div className="text-xs font-medium text-ink-secondary">Not found</div>
                    <div className="text-lg font-semibold text-warning mt-0.5">{result.unmatched}</div>
                  </div>
                </div>

                {(result.progress_updated > 0 || result.favorites_added > 0 || result.watchlist_added > 0) && (
                  <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-ink-secondary tabular-nums">
                    <span>Watched or part-watched: {result.progress_updated}</span>
                    <span>Favourites: {result.favorites_added}</span>
                    <span>Watchlist: {result.watchlist_added}</span>
                  </div>
                )}

                {result.details.length > 0 && (
                  <div className="space-y-2.5">
                    <div className="flex flex-wrap items-center gap-1.5 text-xs">
                      {(['all', 'applied', 'skipped', 'unmatched'] as const).map((f) => (
                        <button
                          key={f}
                          type="button"
                          aria-pressed={detailFilter === f}
                          onClick={() => setDetailFilter(f)}
                          className={`h-11 px-3.5 rounded-full border font-semibold cursor-pointer transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55 ${
                            detailFilter === f
                              ? 'bg-tone/12 border-tone/35 text-ink'
                              : 'bg-surface border-tone/10 text-ink-secondary hover:text-ink'
                          }`}
                        >
                          {statusLabel(f, result.dry_run)}
                        </button>
                      ))}
                    </div>

                    <div className="max-h-56 overflow-y-auto rounded-xl bg-surface border border-tone/[0.08] divide-y divide-tone/[0.06]">
                      {filteredDetails.length === 0 ? (
                        <div className="px-4 py-5 text-xs text-ink-secondary text-center">
                          Nothing here.
                        </div>
                      ) : (
                        filteredDetails.map((d, idx) => {
                          const isGood = d.status === 'applied' || d.status === 'would_apply';
                          const isUnmatched = d.status === 'unmatched';
                          return (
                            <div
                              key={`${d.kind}-${d.title}-${idx}`}
                              className="px-3.5 py-2.5 flex items-start justify-between gap-3 text-xs"
                            >
                              <div className="min-w-0">
                                <div className="text-ink font-medium truncate">{formatItemLabel(d)}</div>
                                {(d.matched_by || d.reason) && (
                                  <div className="text-ink-secondary mt-0.5">
                                    {[matchText(d.matched_by), reasonText(d.reason)].filter(Boolean).join(' · ')}
                                  </div>
                                )}
                              </div>
                              <span
                                className={`shrink-0 px-2.5 py-0.5 rounded-full text-[11px] font-semibold ${
                                  isGood
                                    ? 'bg-healthy/15 text-healthy'
                                    : isUnmatched
                                      ? 'bg-warning/15 text-warning'
                                      : 'bg-tone/[0.08] text-ink-secondary'
                                }`}
                              >
                                {statusLabel(d.status, result.dry_run)}
                              </span>
                            </div>
                          );
                        })
                      )}
                    </div>
                    {result.details_truncated && (
                      <p className="text-xs text-ink-secondary">
                        Showing the first {result.details.length} titles.
                      </p>
                    )}
                  </div>
                )}
              </div>
            )}
          </div>
        </div>

        <footer className="shrink-0 flex items-center justify-between gap-3 px-5 sm:px-6 pt-3.5 pb-[max(1rem,env(safe-area-inset-bottom))] sm:py-4 border-t border-tone/[0.08] bg-canvas/40">
          {!targetUser && source !== 'json' ? (
            <button
              type="button"
              disabled={exporting}
              onClick={handleExportWatchState}
              aria-label="Save a copy"
              className="inline-flex items-center justify-center gap-1.5 h-11 min-w-11 px-3 -ml-3 whitespace-nowrap rounded-full text-xs font-semibold text-ink-secondary hover:text-ink hover:bg-tone/[0.08] disabled:opacity-50 transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
            >
              {exporting ? (
                <Loader2 className="w-3.5 h-3.5 motion-safe:animate-spin" aria-hidden="true" />
              ) : (
                <Download className="w-3.5 h-3.5" aria-hidden="true" />
              )}
              <span className="hidden sm:inline">Save a copy</span>
            </button>
          ) : (
            <span />
          )}

          <div className="flex items-center gap-2.5">
            <button
              type="button"
              disabled={importing}
              onClick={onClose}
              className="h-11 px-5 whitespace-nowrap rounded-full text-sm font-semibold text-ink-secondary hover:text-ink hover:bg-tone/[0.08] transition-colors cursor-pointer disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
            >
              Close
            </button>
            <button
              type="button"
              disabled={!canRunImport}
              onClick={() => runImport()}
              className="inline-flex items-center gap-2 h-11 px-6 whitespace-nowrap rounded-full bg-accent hover:bg-accent-hover disabled:opacity-50 text-on-accent font-semibold text-sm transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55 focus-visible:ring-offset-2 focus-visible:ring-offset-surface"
            >
              {importing && <Loader2 className="w-4 h-4 motion-safe:animate-spin" aria-hidden="true" />}
              {importing ? (runningCheck ? 'Checking…' : 'Importing…') : dryRun ? 'Check' : 'Import'}
            </button>
          </div>
        </footer>
      </div>
    </div>
  );
}
