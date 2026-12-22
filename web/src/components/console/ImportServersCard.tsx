import { useEffect, useState, type FormEvent } from 'react';
import { Server, Trash2 } from 'lucide-react';
import { api, type ImportServer } from '../../lib/api';
import { formatServerError } from '../../lib/errorMessage';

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
  const [source, setSource] = useState<ImportServer['source']>('plex');
  const [url, setUrl] = useState('');
  const [label, setLabel] = useState('');

  useEffect(() => {
    api
      .adminGetImportServers()
      .then((res) => setServers(res.servers))
      .catch((err) => setError(formatServerError(err, 'Couldn’t load the servers. Reload the page to try again.')))
      .finally(() => setLoading(false));
  }, []);

  async function save(next: ImportServer[]): Promise<boolean> {
    setSaving(true);
    setError('');
    try {
      const res = await api.adminSaveImportServers(next);
      setServers(res.servers);
      return true;
    } catch (err) {
      setError(formatServerError(err, 'Couldn’t save that. Try again.'));
      return false;
    } finally {
      setSaving(false);
    }
  }

  async function handleAdd(e: FormEvent) {
    e.preventDefault();
    const ok = await save([...servers, { source, url: url.trim(), label: label.trim() || undefined }]);
    if (ok) {
      setUrl('');
      setLabel('');
    }
  }

  return (
    <div className="rounded-[24px] bg-surface border border-tone/[0.08] p-5 sm:p-6 space-y-4">
      <div>
        <h3 className="text-[17px] font-semibold tracking-[-0.01em] text-ink">Servers people can import from</h3>
        <p className="text-sm text-ink-secondary mt-0.5">
          People can bring in what they’ve watched from these Plex, Jellyfin or Emby servers, with their own sign-in
          for that server. Lune makes the connection, so they can’t use any other address.
        </p>
      </div>

      {loading ? (
        <p className="text-sm text-ink-secondary">Loading…</p>
      ) : servers.length === 0 ? (
        <p className="text-sm text-ink-secondary">
          None yet. People can still import a file saved from Lune, and you can import for them from their account.
        </p>
      ) : (
        <ul className="divide-y divide-tone/[0.08]">
          {servers.map((s, i) => (
            <li key={`${s.source}-${s.url}`} className="flex items-center gap-3 py-2.5">
              <Server className="w-4 h-4 text-ink-secondary shrink-0" />
              <div className="min-w-0 flex-1">
                <p className="text-sm text-ink truncate">
                  {s.label || SOURCE_LABELS[s.source]}{' '}
                  <span className="text-ink-secondary">· {SOURCE_LABELS[s.source]}</span>
                </p>
                <p className="text-xs font-mono text-ink-secondary truncate">{s.url}</p>
              </div>
              <button
                type="button"
                disabled={saving}
                onClick={() => void save(servers.filter((_, j) => j !== i))}
                className="grid place-items-center w-11 h-11 shrink-0 rounded-full text-ink-secondary hover:text-danger hover:bg-danger/10 disabled:opacity-50 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
                aria-label={`Remove ${s.url}`}
              >
                <Trash2 className="w-4 h-4" />
              </button>
            </li>
          ))}
        </ul>
      )}

      <form onSubmit={handleAdd} className="grid grid-cols-1 md:grid-cols-12 gap-3">
        <select
          aria-label="Kind of server"
          value={source}
          onChange={(e) => setSource(e.target.value as ImportServer['source'])}
          className={`${inputClass} md:col-span-2`}
        >
          <option value="plex">Plex</option>
          <option value="jellyfin">Jellyfin</option>
          <option value="emby">Emby</option>
        </select>
        <input
          type="url"
          required
          aria-label="Server address"
          value={url}
          onChange={(e) => setUrl(e.target.value)}
          placeholder={source === 'plex' ? 'http://192.168.1.10:32400' : 'http://192.168.1.10:8096'}
          className={`${inputClass} md:col-span-5`}
        />
        <input
          type="text"
          value={label}
          maxLength={80}
          onChange={(e) => setLabel(e.target.value)}
          aria-label="Name, if you want one"
          placeholder="Name (optional)"
          className={`${inputClass} md:col-span-3`}
        />
        <button
          type="submit"
          disabled={saving || loading}
          className="md:col-span-2 rounded-full bg-accent hover:bg-accent-hover disabled:opacity-60 text-on-accent font-semibold text-sm py-2 transition-colors cursor-pointer h-11 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
        >
          Approve
        </button>
      </form>

      {error && (
        <div role="alert" className="rounded-2xl bg-danger/10 border border-danger/30 px-3 py-2 text-sm text-danger">{error}</div>
      )}
    </div>
  );
}
