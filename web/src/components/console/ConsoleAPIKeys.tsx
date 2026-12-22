import { useEffect, useRef, useState, type FormEvent } from 'react';
import {
  AlertTriangle,
  Check,
  Copy,
  KeyRound,
  Loader2,
  Plus,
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
import { formatServerError } from '../../lib/errorMessage';
import { FormDialog } from './FormDialog';
import { LearnMore } from './LearnMore';
import { formatExactDateTime, formatRelativeExpiry } from './maintenanceFormat';
import { PANEL, TONAL_PILL } from './ui';

/** Server scope labels are Title Case ("Trigger Library Scans"); show them in Lune's sentence case. */
function sentenceCase(label: string): string {
  return label.replace(
    /([ -])([A-Z])([a-z]+)/g,
    (_, sep: string, c: string, rest: string) => `${sep}${c.toLowerCase()}${rest}`,
  );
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
  const [listErr, setListErr] = useState('');

  // Create key dialog state
  const [dialogOpen, setDialogOpen] = useState(false);
  const [name, setName] = useState('');
  const [selectedScopes, setSelectedScopes] = useState<string[]>(['library:scan']);
  const [expiresDays, setExpiresDays] = useState<number>(0);
  const [creating, setCreating] = useState(false);
  const [nameErr, setNameErr] = useState('');
  const [scopeErr, setScopeErr] = useState('');
  const [formErr, setFormErr] = useState('');

  // One-time key reveal state (lives inside the dialog so closing can never silently lose it)
  const [createdKey, setCreatedKey] = useState('');
  const [createdName, setCreatedName] = useState('');
  const [hasCopiedKey, setHasCopiedKey] = useState(false);
  const [copiedFeedback, setCopiedFeedback] = useState(false);

  const createTriggerRef = useRef<HTMLButtonElement>(null);
  const nameInputRef = useRef<HTMLInputElement>(null);
  const copyKeyBtnRef = useRef<HTMLButtonElement>(null);
  const keyInputRef = useRef<HTMLInputElement>(null);

  const [selectedLibId, setSelectedLibId] = useState('');
  const [copiedSnippet, setCopiedSnippet] = useState(false);
  const [clearing, setClearing] = useState(false);

  async function loadKeys() {
    setListErr('');
    try {
      const res = await api.adminListAPIKeys();
      setKeys(res.keys ?? []);
      setAvailableScopes(res.available_scopes ?? []);
    } catch (error) {
      setListErr(
        error instanceof ApiError
          ? formatServerError(error.message, 'Couldn’t load API keys.')
          : 'Couldn’t load API keys.',
      );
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

  // Move focus onto the Copy button when the dialog transitions from the form to the one-time key reveal.
  useEffect(() => {
    if (dialogOpen && createdKey) {
      copyKeyBtnRef.current?.focus();
    }
  }, [dialogOpen, createdKey]);

  function resetDialogState() {
    setName('');
    setSelectedScopes(['library:scan']);
    setExpiresDays(0);
    setNameErr('');
    setScopeErr('');
    setFormErr('');
    setCreatedKey('');
    setCreatedName('');
    setHasCopiedKey(false);
    setCopiedFeedback(false);
  }

  function openCreateDialog() {
    resetDialogState();
    setDialogOpen(true);
  }

  function closeCreateDialog() {
    resetDialogState();
    setDialogOpen(false);
  }

  function toggleScope(scope: string) {
    setScopeErr('');
    setSelectedScopes((prev) =>
      prev.includes(scope) ? prev.filter((s) => s !== scope) : [...prev, scope],
    );
  }

  async function handleCreate(e: FormEvent) {
    e.preventDefault();
    if (creating) return;
    setNameErr('');
    setScopeErr('');
    setFormErr('');

    const trimmedName = name.trim();
    let invalid = false;
    if (!trimmedName) {
      setNameErr('Enter a name for this key.');
      invalid = true;
    }
    if (selectedScopes.length === 0) {
      setScopeErr('Choose at least one permission.');
      invalid = true;
    }
    if (invalid) return;

    setCreating(true);
    try {
      const res = await api.adminCreateAPIKey({
        name: trimmedName,
        scopes: selectedScopes,
        expires_in_days: expiresDays,
      });
      setCreatedKey(res.key);
      setCreatedName(res.api_key.name);
      setHasCopiedKey(false);
      setCopiedFeedback(false);
      await loadKeys();
    } catch (error) {
      setFormErr(
        error instanceof ApiError
          ? formatServerError(error.message, 'Couldn’t create that API key.')
          : 'Couldn’t create that API key.',
      );
    } finally {
      setCreating(false);
    }
  }

  async function handleCopyKey() {
    if (!createdKey) return;
    if (await copyText(createdKey)) {
      setHasCopiedKey(true);
      setCopiedFeedback(true);
      setTimeout(() => setCopiedFeedback(false), 2000);
      return;
    }
    keyInputRef.current?.focus();
    keyInputRef.current?.select();
  }

  async function handleRevoke(id: string) {
    setListErr('');
    try {
      await api.adminRevokeAPIKey(id);
      await loadKeys();
    } catch (error) {
      setListErr(
        error instanceof ApiError
          ? formatServerError(error.message, 'Couldn’t revoke that API key.')
          : 'Couldn’t revoke that API key.',
      );
    }
  }

  async function handleClearInactive() {
    if (clearing) return;
    setClearing(true);
    setListErr('');
    try {
      await api.adminClearInactiveAPIKeys();
      await loadKeys();
    } catch (error) {
      setListErr(
        error instanceof ApiError
          ? formatServerError(error.message, 'Couldn’t clear inactive API keys.')
          : 'Couldn’t clear inactive API keys.',
      );
    } finally {
      setClearing(false);
    }
  }

  const inactiveCount = keys.filter((k) => k.status !== 'active').length;
  const baseOrigin = (publicUrl?.trim() || window.location.origin).replace(/\/+$/, '');
  const exampleLibId = selectedLibId || '<library-id>';
  const scanSnippet = `curl -X POST "${baseOrigin}/api/v1/libraries/${exampleLibId}/scan?path=/media/movies/Title%20(2024)" \\\n  -H "X-Api-Key: lune_k_your_api_key"`;

  async function handleCopySnippet() {
    if (await copyText(scanSnippet)) {
      setCopiedSnippet(true);
      setTimeout(() => setCopiedSnippet(false), 2000);
    }
  }

  const isRevealStep = Boolean(createdKey);
  const formDirty =
    name.trim() !== '' ||
    expiresDays !== 0 ||
    selectedScopes.length !== 1 ||
    selectedScopes[0] !== 'library:scan';

  return (
    <div className="space-y-6">
      {/* Existing API keys first, with Create key opening a modal */}
      <div className={`${PANEL} p-5 sm:p-6 space-y-5`}>
        <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-3">
          <div className="min-w-0 flex-1">
            <h2 className="text-[17px] font-semibold tracking-[-0.01em] text-ink">API keys</h2>
            <p className="text-sm text-ink-secondary mt-0.5">
              Keys for apps like Radarr, Sonarr, Bazarr, or your own scripts.
            </p>
            <LearnMore>
              <p>
                Each key only has the permissions you pick. Send it in the{' '}
                <code className="text-xs font-mono text-ink">X-Api-Key</code> header or as{' '}
                <code className="text-xs font-mono text-ink">Authorization: Bearer</code>.
              </p>
            </LearnMore>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0 self-start sm:self-auto">
            {inactiveCount > 0 && (
              <button
                type="button"
                disabled={clearing}
                onClick={() => void handleClearInactive()}
                className={TONAL_PILL}
              >
                <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                {clearing ? 'Clearing…' : `Clear inactive (${inactiveCount})`}
              </button>
            )}
            <button
              ref={createTriggerRef}
              type="button"
              onClick={openCreateDialog}
              className="inline-flex items-center justify-center gap-1.5 rounded-full bg-accent hover:bg-accent-hover text-on-accent font-semibold text-sm h-11 px-4 transition-colors cursor-pointer whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
            >
              <Plus className="w-4 h-4" aria-hidden="true" />
              Create key
            </button>
          </div>
        </div>

        {listErr && (
          <div role="alert" className="rounded-2xl bg-danger/10 border border-danger/30 px-3.5 py-2.5 text-sm text-danger flex items-center gap-2">
            <AlertTriangle className="w-4 h-4 shrink-0" aria-hidden="true" />
            <span>{listErr}</span>
          </div>
        )}

        {loading ? (
          <div className="flex items-center gap-2 text-sm text-ink-secondary py-4">
            <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
            Loading API keys…
          </div>
        ) : keys.length === 0 ? (
          <p className="text-sm text-ink-secondary border-t border-tone/[0.08] pt-4">
            No API keys yet. Create one when you want another app to trigger scans or read server status.
          </p>
        ) : (
          <div className="divide-y divide-tone/[0.08] border-t border-tone/[0.08]">
            {keys.map((k) => {
              const expiryRel = k.expires_at ? formatRelativeExpiry(k.expires_at) : '';
              const expiryExact = k.expires_at ? formatExactDateTime(k.expires_at) : '';
              return (
                <div
                  key={k.id}
                  className="py-4 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3"
                >
                  <div className="min-w-0 space-y-1.5">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-[15px] font-semibold text-ink">{k.name}</span>
                      <code className="text-xs font-mono text-ink-secondary bg-canvas px-1.5 py-0.5 rounded border border-tone/[0.08]">
                        {k.key_prefix}…
                      </code>
                      <span
                        className={`px-2 py-0.5 rounded-full text-xs font-medium ${
                          k.status === 'active'
                            ? 'bg-healthy/15 text-healthy'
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
                          className="px-2 py-0.5 rounded-md bg-canvas border border-tone/[0.08] font-mono text-[11px] text-ink-secondary"
                        >
                          {sc}
                        </span>
                      ))}
                    </div>
                    <div className="text-[13px] text-ink-secondary flex flex-wrap gap-x-2.5 gap-y-0.5">
                      <span>Created {formatDate(k.created_at)}</span>
                      {k.expires_at && (
                        <>
                          <span>·</span>
                          <time dateTime={k.expires_at} title={expiryExact}>
                            <span aria-hidden="true">{expiryRel}</span>
                            <span className="sr-only">
                              {expiryRel} ({expiryExact})
                            </span>
                          </time>
                        </>
                      )}
                      <span>·</span>
                      <span>
                        Last used{' '}
                        {k.last_used_at
                          ? `${formatDate(k.last_used_at)}${k.last_used_ip ? ` (${k.last_used_ip})` : ''}`
                          : 'never'}
                      </span>
                    </div>
                  </div>

                  {k.status === 'active' && (
                    <button
                      type="button"
                      onClick={() => void handleRevoke(k.id)}
                      className="inline-flex items-center gap-1.5 rounded-full bg-tone/[0.08] hover:bg-danger/15 h-11 px-4 text-sm font-medium text-ink-secondary hover:text-danger transition-colors cursor-pointer self-start sm:self-auto shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
                    >
                      <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                      Revoke
                    </button>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Targeted Path Scan Guide for *arr tools (compact one-line + Learn more) */}
      <div className={`${PANEL} p-5 sm:p-6`}>
        <h3 className="text-[17px] font-semibold tracking-[-0.01em] text-ink">
          Targeted library scan
        </h3>
        <p className="text-sm text-ink-secondary mt-0.5">
          Tell Lune to scan a single file or folder right after Radarr, Sonarr, or Bazarr finishes a download.
        </p>
        <LearnMore label="Show scan command" hideLabel="Hide scan command" className="mt-1">
          <div className="pt-2 space-y-3">
            <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2.5">
              <p className="text-[13px] text-ink-secondary">
                Needs a <code className="font-mono text-ink">library:scan</code> key — helpful on network shares
                (NFS, SMB, FUSE, Unraid) where automatic file watching doesn’t fire. Sending a subtitle path
                refreshes its matching film or episode too.
              </p>
              {libraries.length > 0 && (
                <select
                  value={selectedLibId}
                  onChange={(e) => setSelectedLibId(e.target.value)}
                  aria-label="Library for scan example"
                  className="rounded-xl bg-canvas border border-tone/12 h-11 px-3 text-sm text-ink shrink-0 focus:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
                >
                  {libraries.map((lib) => (
                    <option key={lib.id} value={lib.id}>
                      {lib.name} ({lib.kind})
                    </option>
                  ))}
                </select>
              )}
            </div>
            <div className="relative rounded-2xl bg-canvas border border-tone/[0.08] p-3">
              <pre className="text-xs font-mono text-ink overflow-x-auto pr-24">{scanSnippet}</pre>
              <button
                type="button"
                onClick={() => void handleCopySnippet()}
                className="absolute top-2 right-2 inline-flex items-center gap-1 rounded-full bg-tone/[0.08] hover:bg-tone/[0.14] px-3.5 text-sm font-medium text-ink transition-colors cursor-pointer h-10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
              >
                {copiedSnippet ? <Check className="w-3.5 h-3.5" aria-hidden="true" /> : <Copy className="w-3.5 h-3.5" aria-hidden="true" />}
                {copiedSnippet ? 'Copied' : 'Copy'}
              </button>
            </div>
          </div>
        </LearnMore>
      </div>

      {/* Create Key + Safe One-Time Reveal Modal */}
      <FormDialog
        open={dialogOpen}
        title={isRevealStep ? 'Save your new API key' : 'Create API key'}
        description={
          isRevealStep
            ? `Copy “${createdName}” now. For security, Lune only shows a key once.`
            : 'Choose a name, expiry, and the exact permissions this key should have.'
        }
        dirty={isRevealStep ? !hasCopiedKey : formDirty}
        busy={creating}
        initialFocusRef={isRevealStep ? copyKeyBtnRef : nameInputRef}
        returnFocusRef={createTriggerRef}
        discardTitle={isRevealStep ? 'Close without copying this key?' : 'Discard your changes?'}
        discardDescription={
          isRevealStep
            ? `You won’t be able to see “${createdName}” again once this window closes. If you lose it, you’ll need to create a new key.`
            : 'You have unsaved entries in this form. Closing it now will clear what you typed.'
        }
        discardConfirmLabel={isRevealStep ? 'Close anyway' : 'Discard'}
        discardCancelLabel={isRevealStep ? 'Keep open' : 'Keep editing'}
        onClose={closeCreateDialog}
        onDiscard={closeCreateDialog}
      >
        {({ requestClose }) =>
          isRevealStep ? (
            <div className="space-y-4">
              <div className="rounded-2xl bg-canvas border border-tone/12 p-3.5 space-y-2.5">
                <div className="flex flex-col sm:flex-row gap-2">
                  <input
                    ref={keyInputRef}
                    type="text"
                    readOnly
                    value={createdKey}
                    aria-label="New API key"
                    onCopy={() => setHasCopiedKey(true)}
                    className="flex-1 min-w-0 rounded-xl bg-surface border border-tone/12 h-11 px-3.5 font-mono text-xs text-ink focus:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
                  />
                  <button
                    ref={copyKeyBtnRef}
                    type="button"
                    onClick={() => void handleCopyKey()}
                    className="inline-flex items-center justify-center gap-1.5 rounded-full bg-accent hover:bg-accent-hover text-on-accent font-semibold text-sm h-11 px-5 transition-colors cursor-pointer shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
                  >
                    {copiedFeedback ? <Check className="w-4 h-4" aria-hidden="true" /> : <Copy className="w-4 h-4" aria-hidden="true" />}
                    {copiedFeedback ? 'Copied' : 'Copy key'}
                  </button>
                </div>
                <p className="text-xs text-ink-secondary">
                  {hasCopiedKey
                    ? 'Copied to your clipboard. Paste it into your app before closing.'
                    : 'Copy this key before closing — Lune stores only a hash and cannot display it again.'}
                </p>
              </div>

              <div className="flex items-center justify-end gap-2 pt-2 border-t border-tone/[0.08]">
                <button
                  type="button"
                  onClick={requestClose}
                  className={`rounded-full font-semibold text-sm h-11 px-5 transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55 ${
                    hasCopiedKey
                      ? 'bg-accent hover:bg-accent-hover text-on-accent'
                      : 'bg-tone/[0.08] hover:bg-tone/[0.14] text-ink'
                  }`}
                >
                  {hasCopiedKey ? 'Done, I’ve saved it' : 'Close'}
                </button>
              </div>
            </div>
          ) : (
            <form onSubmit={handleCreate} noValidate className="space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-12 gap-3">
                <div className="sm:col-span-7 space-y-1.5">
                  <label htmlFor="api-key-name" className="block text-[13px] font-medium text-ink">
                    Key name
                  </label>
                  <input
                    ref={nameInputRef}
                    id="api-key-name"
                    type="text"
                    maxLength={80}
                    aria-invalid={Boolean(nameErr)}
                    aria-describedby={nameErr ? 'api-key-name-err' : undefined}
                    placeholder="e.g. Sonarr, Radarr, Homepage"
                    value={name}
                    onChange={(e) => {
                      setName(e.target.value);
                      if (nameErr) setNameErr('');
                    }}
                    className="w-full rounded-xl bg-canvas border border-tone/12 h-11 px-3.5 text-base sm:text-sm text-ink placeholder:text-ink-secondary focus:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
                  />
                  {nameErr && (
                    <p id="api-key-name-err" className="text-xs text-danger">
                      {nameErr}
                    </p>
                  )}
                </div>

                <div className="sm:col-span-5 space-y-1.5">
                  <label htmlFor="api-key-expiry" className="block text-[13px] font-medium text-ink">
                    Expires
                  </label>
                  <select
                    id="api-key-expiry"
                    value={expiresDays}
                    onChange={(e) => setExpiresDays(Number(e.target.value))}
                    className="w-full rounded-xl bg-canvas border border-tone/12 h-11 px-3.5 text-base sm:text-sm text-ink focus:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
                  >
                    <option value={0}>Never expires</option>
                    <option value={30}>In 30 days</option>
                    <option value={90}>In 90 days</option>
                    <option value={365}>In 1 year</option>
                  </select>
                </div>
              </div>

              <fieldset className="space-y-1.5">
                <legend className="text-[13px] font-medium text-ink">Permissions</legend>
                <div className="divide-y divide-tone/[0.08] rounded-2xl bg-canvas border border-tone/[0.08] px-3.5">
                  {availableScopes.map((sc) => (
                    <label
                      key={sc.scope}
                      className="flex items-start gap-3 py-3 text-sm cursor-pointer"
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
                          <code className="font-mono text-[12px] font-normal text-ink-secondary">
                            {sc.scope}
                          </code>
                        </span>
                        <span className="block text-[13px] text-ink-secondary mt-0.5">
                          {sc.description}
                        </span>
                      </span>
                    </label>
                  ))}
                </div>
                {scopeErr && <p className="text-xs text-danger">{scopeErr}</p>}
              </fieldset>

              {formErr && (
                <div role="alert" className="rounded-2xl bg-danger/10 border border-danger/30 px-3.5 py-2.5 text-sm text-danger">
                  {formErr}
                </div>
              )}

              <div className="flex items-center justify-end gap-2 pt-2 border-t border-tone/[0.08]">
                <button
                  type="button"
                  disabled={creating}
                  onClick={requestClose}
                  className="rounded-full text-sm font-medium text-ink-secondary hover:text-ink hover:bg-tone/10 h-11 px-4 transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={creating}
                  className="inline-flex items-center justify-center gap-1.5 rounded-full bg-accent hover:bg-accent-hover disabled:opacity-60 text-on-accent font-semibold text-sm h-11 px-5 transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
                >
                  {creating ? (
                    <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
                  ) : (
                    <KeyRound className="w-4 h-4" aria-hidden="true" />
                  )}
                  {creating ? 'Creating…' : 'Create key'}
                </button>
              </div>
            </form>
          )
        }
      </FormDialog>
    </div>
  );
}
