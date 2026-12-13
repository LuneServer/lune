import { useEffect, useState, type FormEvent } from 'react';
import { FolderKanban, Plus, Search, X } from 'lucide-react';
import { api, ApiError, type CollectionDetail, type CollectionSummary } from '../lib/api';
import { useBodyScrollLock } from '../lib/useBodyScrollLock';
import { AppLink, collectionPath } from './AppLink';
import { LuneMark } from './LuneMark';
import { FadeInImg } from './FadeInImg';

interface Props {
  isAdmin?: boolean;
  onSelectCollection: (collectionId: string) => void;
}

export function CollectionsPage({ isAdmin = false, onSelectCollection }: Props) {
  const [collections, setCollections] = useState<CollectionSummary[]>([]);
  const [total, setTotal] = useState(0);
  const [query, setQuery] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [showCreate, setShowCreate] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    let active = true;
    const trimmed = query.trim();
    const timer = window.setTimeout(
      () => {
        setLoading(true);
        api
          .listCollections({ q: trimmed || undefined, limit: 200 }, controller.signal)
          .then((res) => {
            if (!active) return;
            setCollections(res.collections ?? []);
            setTotal(res.total ?? 0);
            setError('');
          })
          .catch((err) => {
            if (!active || controller.signal.aborted) return;
            setError(err instanceof Error ? err.message : 'Unable to load collections');
          })
          .finally(() => {
            if (active) setLoading(false);
          });
      },
      trimmed ? 160 : 0,
    );
    return () => {
      active = false;
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [query]);

  function handleCreated(created: CollectionDetail) {
    setShowCreate(false);
    setCollections((prev) => [created, ...prev]);
    setTotal((prev) => prev + 1);
    onSelectCollection(created.id);
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4 pb-4 border-b border-tone/[0.08]">
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 rounded-xl bg-surface border border-tone/10 flex items-center justify-center text-ink">
            <FolderKanban className="w-5 h-5" aria-hidden="true" />
          </div>
          <div>
            <h1 className="text-xl font-semibold text-ink tracking-tight">Collections</h1>
            <div className="text-xs tabular-nums text-ink-secondary">
              {loading && collections.length === 0
                ? 'Loading…'
                : `${total} ${total === 1 ? 'collection' : 'collections'}`}
            </div>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <div className="relative">
            <Search
              className="w-4 h-4 text-ink-muted pointer-events-none absolute left-3 top-1/2 -translate-y-1/2"
              aria-hidden="true"
            />
            <input
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Filter collections…"
              aria-label="Filter collections"
              className="h-10 w-52 sm:w-64 rounded-full bg-surface border border-hairline focus:border-tone/40 pl-9 pr-3 text-sm text-ink placeholder:text-ink-muted focus:outline-none transition-colors"
            />
          </div>

          {isAdmin && (
            <button
              type="button"
              onClick={() => setShowCreate(true)}
              className="inline-flex items-center gap-1.5 h-10 px-4 rounded-full bg-accent hover:bg-accent-hover text-on-accent font-semibold text-sm transition-colors cursor-pointer"
            >
              <Plus className="w-4 h-4" />
              New Collection
            </button>
          )}
        </div>
      </div>

      {error && (
        <div className="rounded-xl bg-danger/10 border border-danger/30 px-4 py-3 text-sm text-danger">
          {error}
        </div>
      )}

      {loading && collections.length === 0 ? (
        <div className="lune-poster-grid">
          {Array.from({ length: 8 }).map((_, i) => (
            <div
              key={i}
              className="rounded-xl bg-surface border border-tone/[0.08] overflow-hidden animate-pulse"
            >
              <div className="aspect-[2/3] w-full bg-elevated" />
              <div className="p-3 space-y-1.5">
                <div className="h-4 w-3/4 rounded bg-elevated" />
                <div className="h-3 w-1/3 rounded bg-elevated" />
              </div>
            </div>
          ))}
        </div>
      ) : collections.length === 0 ? (
        <div className="rounded-2xl bg-surface/60 border border-tone/[0.08] p-12 text-center space-y-3">
          <div className="w-11 h-11 rounded-full bg-elevated mx-auto grid place-items-center text-ink-secondary">
            <FolderKanban className="w-5 h-5" aria-hidden="true" />
          </div>
          <div className="text-sm font-medium text-ink">
            {query.trim() ? 'No matching collections' : 'No collections yet'}
          </div>
          <p className="text-xs text-ink-secondary max-w-md mx-auto">
            {query.trim()
              ? 'Try a different filter term.'
              : isAdmin
                ? 'Create a manual collection or scan a movie library with Auto TMDB Collections enabled.'
                : 'Collections created by your server administrator will appear here.'}
          </p>
        </div>
      ) : (
        <div className="lune-poster-grid">
          {collections.map((col) => (
            <AppLink
              key={col.id}
              href={collectionPath(col.id)}
              onNavigate={() => onSelectCollection(col.id)}
              className="group w-full text-left flex flex-col rounded-xl bg-surface border border-tone/[0.08] hover:border-tone/25 overflow-hidden transition-all duration-200 hover:-translate-y-0.5 hover:shadow-[0_12px_24px_-8px_rgba(0,0,0,0.28)] cursor-pointer"
            >
              <div className="relative aspect-[2/3] w-full bg-elevated overflow-hidden">
                {col.poster_url ? (
                  <FadeInImg
                    src={col.poster_url}
                    alt={col.name}
                    loading="lazy"
                    decoding="async"
                    className="w-full h-full object-cover group-hover:scale-[1.03] transition-transform duration-300"
                  />
                ) : (
                  <div className="w-full h-full flex flex-col items-center justify-center p-5 text-center">
                    <LuneMark alt="" className="w-10 h-10 opacity-30 mb-3" />
                    <span className="text-xs font-medium text-ink-secondary line-clamp-3">
                      {col.name}
                    </span>
                  </div>
                )}
              </div>

              <div className="p-3 flex flex-col gap-0.5">
                <div className="text-sm font-medium tracking-[-0.01em] text-ink truncate">
                  {col.name}
                </div>
                <div className="flex items-center justify-between text-[11px] text-ink-secondary gap-2 tabular-nums">
                  <span>
                    {col.item_count} {col.item_count === 1 ? 'title' : 'titles'}
                  </span>
                  {col.source === 'tmdb' && (
                    <span className="text-[10.5px] text-ink-muted">TMDB</span>
                  )}
                </div>
              </div>
            </AppLink>
          ))}
        </div>
      )}

      {showCreate && (
        <CreateCollectionModal
          onCreated={handleCreated}
          onClose={() => setShowCreate(false)}
        />
      )}
    </div>
  );
}

function CreateCollectionModal({
  onCreated,
  onClose,
}: {
  onCreated: (col: CollectionDetail) => void;
  onClose: () => void;
}) {
  useBodyScrollLock(true);
  const [name, setName] = useState('');
  const [sortName, setSortName] = useState('');
  const [overview, setOverview] = useState('');
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState('');

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !saving) onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose, saving]);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (saving || !name.trim()) return;
    setSaving(true);
    setErr('');
    try {
      const created = await api.createCollection({
        name: name.trim(),
        sort_name: sortName.trim() || undefined,
        overview: overview.trim() || undefined,
      });
      onCreated(created);
    } catch (error) {
      setErr(error instanceof ApiError ? error.message : 'Failed to create collection');
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="fixed inset-0 z-[70] flex items-center justify-center p-4">
      <div
        className="absolute inset-0 bg-black/60 backdrop-blur-sm"
        aria-hidden="true"
        onClick={() => !saving && onClose()}
      />
      <div
        role="dialog"
        aria-modal="true"
        aria-label="New Collection"
        className="relative w-full max-w-lg rounded-2xl bg-surface/95 backdrop-blur-xl backdrop-saturate-150 border border-tone/12 shadow-2xl overflow-hidden"
      >
        <div className="flex items-center justify-between px-5 py-4 border-b border-tone/[0.08]">
          <h2 className="text-base font-semibold text-ink">New Collection</h2>
          <button
            type="button"
            onClick={onClose}
            disabled={saving}
            aria-label="Close"
            className="w-8 h-8 rounded-full grid place-items-center text-ink-secondary hover:text-ink hover:bg-tone/10 transition-colors cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="p-5 space-y-4">
          <label className="block space-y-1.5">
            <span className="text-xs font-medium text-ink-secondary">Name</span>
            <input
              type="text"
              required
              autoFocus
              maxLength={200}
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="e.g. The Lord of the Rings"
              className="w-full rounded-lg bg-canvas border border-hairline px-3 py-2 text-sm text-ink placeholder:text-ink-muted focus:outline-none focus:border-tone/50"
            />
          </label>

          <label className="block space-y-1.5">
            <span className="text-xs font-medium text-ink-secondary">
              Sort name <span className="text-ink-muted font-normal">(optional)</span>
            </span>
            <input
              type="text"
              maxLength={200}
              value={sortName}
              onChange={(e) => setSortName(e.target.value)}
              placeholder="Derived automatically from name"
              className="w-full rounded-lg bg-canvas border border-hairline px-3 py-2 text-sm text-ink placeholder:text-ink-muted focus:outline-none focus:border-tone/50"
            />
          </label>

          <label className="block space-y-1.5">
            <span className="text-xs font-medium text-ink-secondary">
              Overview <span className="text-ink-muted font-normal">(optional)</span>
            </span>
            <textarea
              rows={3}
              maxLength={5000}
              value={overview}
              onChange={(e) => setOverview(e.target.value)}
              placeholder="A brief description of this collection…"
              className="w-full rounded-lg bg-canvas border border-hairline px-3 py-2 text-sm text-ink placeholder:text-ink-muted focus:outline-none focus:border-tone/50 resize-y"
            />
          </label>

          {err && (
            <div className="rounded-lg bg-danger/10 border border-danger/30 px-3 py-2 text-sm text-danger">
              {err}
            </div>
          )}

          <div className="flex items-center justify-end gap-2 pt-2">
            <button
              type="button"
              disabled={saving}
              onClick={onClose}
              className="rounded-lg px-3.5 py-2 text-sm font-medium text-ink-secondary hover:text-ink hover:bg-tone/10 transition-colors cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={saving || !name.trim()}
              className="rounded-lg bg-accent hover:bg-accent-hover disabled:opacity-50 text-on-accent font-semibold text-sm px-4 py-2 transition-colors cursor-pointer"
            >
              {saving ? 'Creating…' : 'Create Collection'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
