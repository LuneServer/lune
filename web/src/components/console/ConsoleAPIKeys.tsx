import { useEffect, useRef, useState, type FormEvent } from 'react';
import {
  AlertTriangle,
  Check,
  Copy,
  KeyRound,
  Loader2,
  Trash2,
} from 'lucide-react';
import {
  api,
  ApiError,
  type APIKeyScopeDefinition,
  type Library,
  type ScopedAPIKey,
} from '../../lib/api';
import { copyText } from '../../lib/clipboard';

/** Server scope labels are Title Case ("Trigger Library Scans"); show them in Lune's sentence case. */
function sentenceCase(label: string): string {
  return label.replace(/([ -])([A-Z])([a-z]+)/g, (_, sep: string, c: string, rest: string) => `${sep}${c.toLowerCase()}${rest}`);
}

interface Props {
  libraries: Library[];
  publicUrl?: string;
}

function formatDate(iso?: string): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
}

export function ConsoleAPIKeys({ libraries, publicUrl }: Props) {
  const [keys, setKeys] = useState<ScopedAPIKey[]>([]);
  const [availableScopes, setAvailableScopes] = useState<APIKeyScopeDefinition[]>([]);
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState('');

  const [name, setName] = useState('');
  const [selectedScopes, setSelectedScopes] = useState<string[]>(['library:scan']);
  const [expiresDays, setExpiresDays] = useState<number>(0);
  const [creating, setCreating] = useState(false);

  const [createdKey, setCreatedKey] = useState('');
  const [createdName, setCreatedName] = useState('');
  const [copiedKey, setCopiedKey] = useState(false);
  const keyInputRef = useRef<HTMLInputElement>(null);

  const [selectedLibId, setSelectedLibId] = useState('');
  const [copiedSnippet, setCopiedSnippet] = useState(false);
  const [clearing, setClearing] = useState(false);

  async function loadKeys() {
    setErr('');
    try {
      const res = await api.adminListAPIKeys();
      setKeys(res.keys ?? []);
      setAvailableScopes(res.available_scopes ?? []);
    } catch (error) {
      setErr(error instanceof ApiError ? error.message : 'Failed to load API keys');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void loadKeys();
  }, []);

  useEffect(() => {
    if (!selectedLibId && libraries.length > 0) {
      setSelectedLibId(libraries[0].id);
    }
  }, [libraries, selectedLibId]);

  function toggleScope(scope: string) {
    setSelectedScopes((prev) =>
      prev.includes(scope) ? prev.filter((s) => s !== scope) : [...prev, scope],
    );
  }

  async function handleCreate(e: FormEvent) {
    e.preventDefault();
    if (creating) return;
    setErr('');
    if (selectedScopes.length === 0) {
      setErr('Select at least one scope for the API key.');
      return;
    }
    setCreating(true);
    try {
      const res = await api.adminCreateAPIKey({
        name: name.trim(),
        scopes: selectedScopes,
        expires_in_days: expiresDays,
      });
      setCreatedKey(res.key);
      setCreatedName(res.api_key.name);
      setCopiedKey(false);
      setName('');
      setExpiresDays(0);
      await loadKeys();
    } catch (error) {
      setErr(error instanceof ApiError ? error.message : 'Failed to create API key');
    } finally {
      setCreating(false);
    }
  }

  async function handleCopyKey() {
    if (!createdKey) return;
    if (await copyText(createdKey)) {
      setCopiedKey(true);
      setTimeout(() => setCopiedKey(false), 2000);
      return;
    }
    keyInputRef.current?.focus();
    keyInputRef.current?.select();
  }

  async function handleRevoke(id: string) {
    setErr('');
    try {
      await api.adminRevokeAPIKey(id);
      await loadKeys();
    } catch (error) {
      setErr(error instanceof ApiError ? error.message : 'Failed to revoke API key');
    }
  }

  async function handleClearInactive() {
    if (clearing) return;
    setClearing(true);
    setErr('');
    try {
      await api.adminClearInactiveAPIKeys();
      await loadKeys();
    } catch (error) {
      setErr(error instanceof ApiError ? error.message : 'Failed to clear inactive API keys');
    } finally {
      setClearing(false);
    }
  }

  const inactiveCount = keys.filter((k) => k.status !== 'active').length;
  const baseOrigin = (publicUrl?.trim() || window.location.origin).replace(/\/+$/, '');
  const exampleLibId = selectedLibId || '<library-id>';
  const exampleKey = createdKey || 'lune_k_your_api_key';
  const scanSnippet = `curl -X POST "${baseOrigin}/api/v1/libraries/${exampleLibId}/scan?path=/media/movies/Title%20(2024)" \\\n  -H "X-Api-Key: ${exampleKey}"`;

  async function handleCopySnippet() {
    if (await copyText(scanSnippet)) {
      setCopiedSnippet(true);
      setTimeout(() => setCopiedSnippet(false), 2000);
    }
  }

  return (
    <div className="space-y-6">
      <div className="rounded-[24px] bg-surface border border-tone/[0.08] p-5 sm:p-6 space-y-5">
        <div>
          <h2 className="text-[17px] font-semibold tracking-[-0.01em] text-ink">Scoped API keys</h2>
          <p className="text-sm text-ink-secondary mt-0.5">
            Issue least-privilege keys for Radarr, Sonarr, Bazarr, Homepage, or custom automation.
            Pass keys via <code className="text-xs font-mono text-ink">X-api-key</code> or{' '}
            <code className="text-xs font-mono text-ink">Authorization: Bearer</code>.
          </p>
        </div>

        <form onSubmit={handleCreate} className="space-y-3">
          <div className="grid grid-cols-1 sm:grid-cols-12 gap-3">
            <input
              type="text"
              required
              maxLength={80}
              placeholder="Key name (e.g. Sonarr, Radarr, Homepage)"
              value={name}
              onChange={(e) => setName(e.target.value)}
              className="sm:col-span-6 rounded-xl bg-canvas border border-tone/12 h-11 px-3.5 text-base sm:text-sm text-ink placeholder:text-ink-secondary focus:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
            />
            <select
              value={expiresDays}
              onChange={(e) => setExpiresDays(Number(e.target.value))}
              className="sm:col-span-3 rounded-xl bg-canvas border border-tone/12 h-11 px-3.5 text-base sm:text-sm text-ink focus:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
            >
              <option value={0}>Never expires</option>
              <option value={30}>30 days</option>
              <option value={90}>90 days</option>
              <option value={365}>1 year</option>
            </select>
            <button
              type="submit"
              disabled={creating}
              className="sm:col-span-3 inline-flex items-center justify-center gap-1.5 rounded-full bg-accent hover:bg-accent-hover disabled:opacity-60 text-on-accent font-semibold text-sm h-11 px-4 transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
            >
              {creating ? <Loader2 className="w-4 h-4 animate-spin" /> : <KeyRound className="w-4 h-4" />}
              Create API key
            </button>
          </div>

          <fieldset>
            <legend className="text-sm font-medium text-ink mb-1">Permissions</legend>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-x-8">
              {availableScopes.map((sc) => (
                <label
                  key={sc.scope}
                  className="flex items-start gap-3 py-3 border-t border-tone/[0.06] text-sm cursor-pointer"
                >
                  <input
                    type="checkbox"
                    checked={selectedScopes.includes(sc.scope)}
                    onChange={() => toggleScope(sc.scope)}
                    className="mt-0.5 w-4 h-4 accent-accent shrink-0"
                  />
                  <span className="min-w-0">
                    <span className="block font-medium text-ink">
                      {sentenceCase(sc.label)}{' '}
                      <code className="font-mono text-[12px] font-normal text-ink-secondary">{sc.scope}</code>
                    </span>
                    <span className="block text-[13px] text-ink-secondary mt-0.5">{sc.description}</span>
                  </span>
                </label>
              ))}
            </div>
          </fieldset>
        </form>

        {err && (
          <div className="rounded-2xl bg-danger/10 border border-danger/30 px-3.5 py-2.5 text-sm text-danger flex items-center gap-2">
            <AlertTriangle className="w-4 h-4 shrink-0" />
            <span>{err}</span>
          </div>
        )}

        {/* One-time reveal banner */}
        {createdKey && (
          <div className="rounded-xl bg-accent/10 border border-accent/30 p-4 space-y-2.5">
            <div className="text-sm font-semibold text-ink">
              API Key Created: {createdName}
            </div>
            <p className="text-xs text-ink-secondary">
              Copy this key now — for security, Lune only stores a cryptographic hash and cannot
              display it again.
            </p>
            <div className="flex gap-2">
              <input
                ref={keyInputRef}
                type="text"
                readOnly
                value={createdKey}
                className="flex-1 rounded-xl bg-canvas border border-tone/12 h-11 px-3.5 font-mono text-xs text-ink"
              />
              <button
                type="button"
                onClick={() => void handleCopyKey()}
                className="inline-flex items-center gap-1.5 rounded-full bg-accent hover:bg-accent-hover text-on-accent font-semibold text-sm h-11 px-4 transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
              >
                {copiedKey ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                {copiedKey ? 'Copied' : 'Copy'}
              </button>
            </div>
          </div>
        )}

        {/* Existing keys list */}
        <div className="space-y-2.5">
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-sm font-semibold text-ink">Issued keys</h3>
            {inactiveCount > 0 && (
              <button
                type="button"
                disabled={clearing}
                onClick={() => void handleClearInactive()}
                className="text-xs font-medium text-ink-secondary hover:text-ink transition-colors cursor-pointer"
              >
                {clearing ? 'Clearing…' : `Clear ${inactiveCount} inactive`}
              </button>
            )}
          </div>

          {loading ? (
            <div className="flex items-center gap-2 text-sm text-ink-secondary py-4">
              <Loader2 className="w-4 h-4 animate-spin" />
              Loading API keys…
            </div>
          ) : keys.length === 0 ? (
            <p className="text-sm text-ink-secondary">No API keys issued yet.</p>
          ) : (
            <div className="divide-y divide-tone/[0.08] border-y border-tone/[0.08]">
              {keys.map((k) => (
                <div
                  key={k.id}
                  className="py-3.5 flex flex-wrap items-center justify-between gap-3"
                >
                  <div className="min-w-0 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-sm font-medium text-ink">{k.name}</span>
                      <code className="text-xs font-mono text-ink-secondary bg-surface px-1.5 py-0.5 rounded border border-tone/[0.08]">
                        {k.key_prefix}…
                      </code>
                      <span
                        className={`px-2 py-0.5 rounded-full text-xs font-medium ${
                          k.status === 'active'
                            ? 'bg-success/15 text-success'
                            : k.status === 'expired'
                              ? 'bg-warning/15 text-warning'
                              : 'bg-tone/10 text-ink-secondary'
                        }`}
                      >
                        {k.status.charAt(0).toUpperCase() + k.status.slice(1)}
                      </span>
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                      {k.scopes.map((sc) => (
                        <span
                          key={sc}
                          className="px-1.5 py-0.5 rounded bg-surface border border-tone/[0.08] font-mono text-[11px] text-ink-secondary"
                        >
                          {sc}
                        </span>
                      ))}
                    </div>
                    <div className="text-xs text-ink-secondary flex flex-wrap gap-x-3 gap-y-0.5">
                      <span>Created {formatDate(k.created_at)}</span>
                      {k.expires_at && <span>Expires {formatDate(k.expires_at)}</span>}
                      <span>
                        Last used:{' '}
                        {k.last_used_at
                          ? `${formatDate(k.last_used_at)}${k.last_used_ip ? ` (${k.last_used_ip})` : ''}`
                          : 'Never'}
                      </span>
                    </div>
                  </div>

                  {k.status === 'active' && (
                    <button
                      type="button"
                      onClick={() => void handleRevoke(k.id)}
                      className="inline-flex items-center gap-1.5 rounded-full bg-tone/[0.08] hover:bg-danger/15 h-11 px-4 text-sm font-medium text-ink-secondary hover:text-danger transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                      Revoke
                    </button>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* Targeted Path Scan Guide for *arr tools */}
      <div className="rounded-[24px] bg-surface border border-tone/[0.08] p-5 sm:p-6 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h3 className="text-[17px] font-semibold tracking-[-0.01em] text-ink">Targeted library scan (Radarr, Sonarr, Bazarr)</h3>
          {libraries.length > 0 && (
            <select
              value={selectedLibId}
              onChange={(e) => setSelectedLibId(e.target.value)}
              aria-label="Select library for scan example"
              className="rounded-xl bg-canvas border border-tone/12 h-11 px-3 text-xs text-ink focus:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
            >
              {libraries.map((lib) => (
                <option key={lib.id} value={lib.id}>
                  {lib.name} ({lib.kind})
                </option>
              ))}
            </select>
          )}
        </div>
        <p className="text-xs text-ink-secondary">
          Trigger an instant single-file or folder scan with a <code className="font-mono text-ink">library:scan</code>{' '}
          key — ideal on Unraid, FUSE, NFS, or SMB mounts where filesystem watchers do not fire. Passing
          a subtitle file path automatically refreshes its sibling media item.
        </p>
        <div className="relative rounded-2xl bg-canvas border border-tone/[0.08] p-3">
          <pre className="text-xs font-mono text-ink overflow-x-auto pr-28">{scanSnippet}</pre>
          <button
            type="button"
            onClick={() => void handleCopySnippet()}
            className="absolute top-2.5 right-2.5 inline-flex items-center gap-1 rounded-full bg-tone/[0.08] hover:bg-tone/[0.14] px-3.5 text-sm font-medium text-ink transition-colors cursor-pointer h-11 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
          >
            {copiedSnippet ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
            {copiedSnippet ? 'Copied' : 'Copy'}
          </button>
        </div>
      </div>
    </div>
  );
}
