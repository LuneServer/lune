import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Plus, Server, Trash2 } from 'lucide-react';
import { api, ApiError, type ImportServer } from '../../lib/api';
import { formatServerError } from '../../lib/errorMessage';
import { FormDialog } from './FormDialog';
import { PANEL, TONAL_PILL } from './ui';

const SOURCE_LABELS: Record<ImportServer['source'], string> = {
  plex: 'Plex',
  jellyfin: 'Jellyfin',
  emby: 'Emby',
};

const inputClass =
  'w-full rounded-xl bg-canvas border border-tone/12 px-3.5 py-2 text-sm text-ink placeholder:text-ink-secondary focus:outline-none focus-visible:ring-2 focus-visible:ring-tone/55';

/**
 * The Plex, Jellyfin and Emby servers members may import watch history from. Lune makes the
 * connection itself, so members can only reach the exact addresses listed here; they still sign
 * in to the media server with their own account.
 */
export function ImportServersCard() {
  const [servers, setServers] = useState<ImportServer[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  const [addOpen, setAddOpen] = useState(false);
  const [source, setSource] = useState<ImportServer['source']>('plex');
  const [url, setUrl] = useState('');
  const [label, setLabel] = useState('');
  const [urlErr, setUrlErr] = useState('');
  const [formErr, setFormErr] = useState('');
  const addTriggerRef = useRef<HTMLButtonElement>(null);
  const urlInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    api
      .adminGetImportServers()
      .then((res) => setServers(res.servers))
      .catch((err) =>
        setError(
          err instanceof ApiError
            ? formatServerError(err.message, 'Couldn’t load approved servers.')
            : 'Couldn’t load approved servers.',
        ),
      )
      .finally(() => setLoading(false));
  }, []);

  function resetForm() {
    setSource('plex');
    setUrl('');
    setLabel('');
    setUrlErr('');
    setFormErr('');
  }

  async function save(next: ImportServer[], target: 'list' | 'form'): Promise<boolean> {
    setSaving(true);
    if (target === 'form') setFormErr('');
    else setError('');
    try {
      const res = await api.adminSaveImportServers(next);
      setServers(res.servers);
      return true;
    } catch (err) {
      const msg =
        err instanceof ApiError
          ? formatServerError(err.message, 'Couldn’t save approved servers.')
          : 'Couldn’t save approved servers.';
      if (target === 'form') setFormErr(msg);
      else setError(msg);
      return false;
    } finally {
      setSaving(false);
    }
  }

  async function handleAdd(e: FormEvent) {
    e.preventDefault();
    setUrlErr('');
    setFormErr('');
    const trimmedUrl = url.trim();
    if (!trimmedUrl) {
      setUrlErr('Enter the server address.');
      return;
    }
    try {
      const parsed = new URL(trimmedUrl);
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        setUrlErr('Address must start with http:// or https://.');
        return;
      }
    } catch {
      setUrlErr('Enter a valid address, e.g. http://192.168.1.10:32400.');
      return;
    }
    const ok = await save(
      [...servers, { source, url: trimmedUrl, label: label.trim() || undefined }],
      'form',
    );
    if (ok) {
      resetForm();
      setAddOpen(false);
    }
  }

  const formDirty = url.trim() !== '' || label.trim() !== '' || source !== 'plex';

  return (
    <div className={`${PANEL} p-5 sm:p-6 space-y-4`}>
      <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-3">
        <div className="min-w-0 flex-1">
          <h3 className="text-[17px] font-semibold tracking-[-0.01em] text-ink">Approved import servers</h3>
          <p className="text-sm text-ink-secondary mt-0.5">
            Let members import what they’ve watched from a Plex, Jellyfin, or Emby server you trust.
          </p>
        </div>
        <button
          ref={addTriggerRef}
          type="button"
          onClick={() => {
            resetForm();
            setAddOpen(true);
          }}
          className={`${TONAL_PILL} self-start sm:self-auto shrink-0`}
        >
          <Plus className="w-4 h-4" aria-hidden="true" />
          Add server
        </button>
      </div>

      {loading ? (
        <p className="text-sm text-ink-secondary">Loading…</p>
      ) : servers.length === 0 ? (
        <p className="text-sm text-ink-secondary">
          No servers approved yet. Members can still import a Lune JSON file, and you can import for them from their
          account above.
        </p>
      ) : (
        <ul className="divide-y divide-tone/[0.08]">
          {servers.map((s, i) => (
            <li key={`${s.source}-${s.url}`} className="flex items-center gap-3 py-3">
              <Server className="w-4 h-4 text-ink-secondary shrink-0" aria-hidden="true" />
              <div className="min-w-0 flex-1">
                <p className="text-sm font-medium text-ink truncate">
                  {s.label || SOURCE_LABELS[s.source]}{' '}
                  <span className="font-normal text-ink-secondary">· {SOURCE_LABELS[s.source]}</span>
                </p>
                <p className="text-xs font-mono text-ink-secondary truncate">{s.url}</p>
              </div>
              <button
                type="button"
                disabled={saving}
                onClick={() => void save(servers.filter((_, j) => j !== i), 'list')}
                className="grid place-items-center w-11 h-11 shrink-0 rounded-full text-ink-secondary hover:text-danger hover:bg-danger/10 disabled:opacity-50 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
                aria-label={`Remove ${s.label || s.url}`}
              >
                <Trash2 className="w-4 h-4" aria-hidden="true" />
              </button>
            </li>
          ))}
        </ul>
      )}

      {error && (
        <div role="alert" className="rounded-2xl bg-danger/10 border border-danger/30 px-3.5 py-2.5 text-sm text-danger">
          {error}
        </div>
      )}

      <FormDialog
        open={addOpen}
        title="Add import server"
        description="Lune connects to this server on the member’s behalf using their own sign-in, so they can’t reach any other address."
        dirty={formDirty}
        busy={saving}
        initialFocusRef={urlInputRef}
        returnFocusRef={addTriggerRef}
        onClose={() => {
          resetForm();
          setAddOpen(false);
        }}
        onDiscard={() => {
          resetForm();
          setAddOpen(false);
        }}
      >
        {({ requestClose }) => (
          <form onSubmit={handleAdd} noValidate className="space-y-4">
            <div className="grid grid-cols-1 sm:grid-cols-12 gap-3">
              <div className="sm:col-span-4 space-y-1.5">
                <label htmlFor="import-server-source" className="block text-[13px] font-medium text-ink">
                  Server type
                </label>
                <select
                  id="import-server-source"
                  value={source}
                  onChange={(e) => setSource(e.target.value as ImportServer['source'])}
                  className={`${inputClass} h-11`}
                >
                  <option value="plex">Plex</option>
                  <option value="jellyfin">Jellyfin</option>
                  <option value="emby">Emby</option>
                </select>
              </div>

              <div className="sm:col-span-8 space-y-1.5">
                <label htmlFor="import-server-url" className="block text-[13px] font-medium text-ink">
                  Server address
                </label>
                <input
                  ref={urlInputRef}
                  id="import-server-url"
                  type="url"
                  aria-invalid={Boolean(urlErr)}
                  aria-describedby={urlErr ? 'import-server-url-err' : undefined}
                  value={url}
                  onChange={(e) => {
                    setUrl(e.target.value);
                    if (urlErr) setUrlErr('');
                  }}
                  placeholder={source === 'plex' ? 'http://192.168.1.10:32400' : 'http://192.168.1.10:8096'}
                  className={`${inputClass} h-11 font-mono placeholder:font-sans`}
                />
                {urlErr && (
                  <p id="import-server-url-err" className="text-xs text-danger">
                    {urlErr}
                  </p>
                )}
              </div>
            </div>

            <div className="space-y-1.5">
              <label htmlFor="import-server-label" className="block text-[13px] font-medium text-ink">
                Name (optional)
              </label>
              <input
                id="import-server-label"
                type="text"
                value={label}
                maxLength={80}
                onChange={(e) => setLabel(e.target.value)}
                placeholder="e.g. Home Plex"
                className={`${inputClass} h-11`}
              />
            </div>

            {formErr && (
              <div role="alert" className="rounded-2xl bg-danger/10 border border-danger/30 px-3.5 py-2.5 text-sm text-danger">
                {formErr}
              </div>
            )}

            <div className="flex items-center justify-end gap-2 pt-2 border-t border-tone/[0.08]">
              <button
                type="button"
                disabled={saving}
                onClick={requestClose}
                className="rounded-full text-sm font-medium text-ink-secondary hover:text-ink hover:bg-tone/10 h-11 px-4 transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={saving || loading}
                className="rounded-full bg-accent hover:bg-accent-hover disabled:opacity-60 text-on-accent font-semibold text-sm h-11 px-5 transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
              >
                {saving ? 'Saving…' : 'Approve server'}
              </button>
            </div>
          </form>
        )}
      </FormDialog>
    </div>
  );
}
