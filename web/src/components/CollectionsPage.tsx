import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Plus, Search, X } from 'lucide-react';
import { api, type CollectionDetail, type CollectionSummary } from '../lib/api';
import { formatServerError } from '../lib/errorMessage';
import { dedupeInFlight, getCacheEpoch, getCollectionsVersion, viewCache } from '../lib/cache';
import { artworkThumbUrl, prefetchCollectionDetail } from '../lib/prefetch';
import { useDialogFocus } from '../lib/useDialogFocus';
import { PosterGridSkeleton } from './LoadingSkeleton';
import { AppLink, collectionPath } from './AppLink';
import { Ambient } from './detail/Ambient';
import { LoadError } from './library/GridPage';
import { FadeInImg } from './FadeInImg';
import { LuneMark } from './LuneMark';
import { CollectionsIcon } from './shell/nav';

interface Props {
  isAdmin?: boolean;
  onSelectCollection: (collectionId: string) => void;
}

const MODAL_INPUT =
  'w-full rounded-[12px] bg-tone/[0.06] border border-tone/[0.1] focus:border-tone/40 px-3.5 py-2.5 text-sm text-ink placeholder:text-ink-muted focus:outline-none transition-colors';

export function CollectionsPage({ isAdmin = false, onSelectCollection }: Props) {
  const initialCached = viewCache.getCollections('');
  const [collections, setCollections] = useState<CollectionSummary[]>(() => initialCached?.collections ?? []);
  const [total, setTotal] = useState(() => initialCached?.total ?? 0);
  const [query, setQuery] = useState('');
  const [loadedQuery, setLoadedQuery] = useState<string | null>(() => (initialCached ? '' : null));
  const [loading, setLoading] = useState(!initialCached);
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);
  const [showCreate, setShowCreate] = useState(false);
  const [tintCol, setTintCol] = useState<CollectionSummary | null>(null);

  useEffect(() => {
    const trimmed = query.trim();
    const cached = viewCache.getCollections(trimmed);
    if (cached) {
      setCollections(cached.collections);
      setTotal(cached.total);
      setLoadedQuery(trimmed);
      if (viewCache.isCollectionsFresh(trimmed)) {
        setLoading(false);
        return;
      }
    }
    const controller = new AbortController();
    let active = true;
    const epoch = getCacheEpoch();
    const version = getCollectionsVersion();
    setLoading(true);
    setError('');
    const timer = window.setTimeout(
      () => {
        const req = trimmed
          ? api.listCollections({ q: trimmed, limit: 200 }, controller.signal)
          : dedupeInFlight('collections:', () => api.listCollections({ limit: 200 }));
        req
          .then((res) => {
            // A collection created meanwhile is already in the list: don't replace it with the older response.
            if (!active || getCollectionsVersion() !== version) return;
            const next = { collections: res.collections ?? [], total: res.total ?? 0 };
            viewCache.setCollections(trimmed, next, epoch, version);
            setCollections(next.collections);
            setTotal(next.total);
            setLoadedQuery(trimmed);
            setError('');
          })
          .catch((err) => {
            if (!active || controller.signal.aborted) return;
            setError(formatServerError(err, 'Couldn’t load your collections. Try again.'));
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
  }, [query, attempt]);

  function handleCreated(created: CollectionDetail) {
    setShowCreate(false);
    setCollections((prev) => [created, ...prev]);
    setTotal((prev) => prev + 1);
    viewCache.upsertCollectionDetail(created);
    onSelectCollection(created.id);
  }

  const activeCol =
    (tintCol && collections.some((c) => c.id === tintCol.id) ? tintCol : null) ?? collections[0] ?? null;
  const ambientSrc = activeCol?.poster_url || activeCol?.backdrop_url;
  const showSearch = total > 0 || query.trim() !== '';
  const waitingForInitial = loading || loadedQuery !== query.trim();
  // Nothing in hand for what was asked: an older list would pass for the answer.
  const failed = error !== '' && loadedQuery !== query.trim();

  return (
    <div className="relative space-y-7">
      <Ambient src={ambientSrc} />

      <header className="relative flex flex-wrap items-end justify-between gap-x-6 gap-y-4">
        <div className="min-w-0">
          <h1 className="text-[34px] sm:text-[44px] font-bold tracking-[-0.04em] leading-none text-ink">
            Collections
          </h1>
          {!failed && (
            <p className="mt-2 text-[15px] text-ink-secondary tabular-nums">
              {loading && collections.length === 0
                ? 'Loading…'
                : `${total} ${total === 1 ? 'collection' : 'collections'}`}
            </p>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2.5 w-full sm:w-auto">
          {showSearch && (
            <div className="relative w-full sm:w-auto">
              <Search
                className="w-4 h-4 text-ink-secondary pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2"
                aria-hidden="true"
              />
              <input
                type="search"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Filter collections…"
                aria-label="Filter collections"
                className="h-10 w-full sm:w-64 rounded-full bg-tone/[0.07] border border-tone/[0.12] focus:border-tone/40 pl-10 pr-4 text-sm text-ink placeholder:text-ink-secondary focus:outline-none transition-colors"
              />
            </div>
          )}

          {isAdmin && (
            <button
              type="button"
              onClick={() => setShowCreate(true)}
              className="shrink-0 inline-flex items-center gap-2 h-10 px-5 rounded-full bg-ink hover:opacity-90 text-canvas font-semibold text-sm whitespace-nowrap transition-opacity cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink/50"
            >
              <Plus className="w-4 h-4" aria-hidden="true" />
              New collection
            </button>
          )}
        </div>
      </header>

      {error && !failed && (
        <div role="alert" className="relative rounded-2xl bg-danger/10 border border-danger/25 px-4 py-3 text-sm text-danger">
          {error}
        </div>
      )}

      {failed ? (
        <LoadError title="Couldn’t load your collections" onRetry={() => setAttempt((n) => n + 1)} />
      ) : waitingForInitial && collections.length === 0 ? (
        <PosterGridSkeleton count={8} className="relative" />
      ) : collections.length === 0 ? (
        <div className="relative py-20 flex flex-col items-center text-center">
          <div className="w-12 h-12 rounded-full bg-tone/[0.07] border border-tone/[0.08] grid place-items-center text-ink-secondary mb-4">
            <CollectionsIcon className="w-5 h-5" />
          </div>
          <h2 className="text-lg font-semibold tracking-[-0.02em] text-ink">
            {query.trim() ? 'No matching collections' : 'No collections yet'}
          </h2>
          <p className="mt-1.5 text-[15px] text-ink-secondary max-w-md leading-relaxed">
            {query.trim()
              ? 'Try a different filter term.'
              : isAdmin
                ? 'Make one yourself, or let Lune put film series together in Console › Libraries.'
                : 'Collections made by whoever runs this server appear here.'}
          </p>
        </div>
      ) : (
        <div className={`relative lune-poster-grid transition-opacity ${loading ? 'opacity-60' : ''}`}>
          {collections.map((col) => (
            <AppLink
              key={col.id}
              href={collectionPath(col.id)}
              onNavigate={() => onSelectCollection(col.id)}
              onPointerEnter={(e) => {
                if (e.pointerType === 'mouse') {
                  setTintCol(col);
                  prefetchCollectionDetail(col.id);
                }
              }}
              onFocus={() => {
                setTintCol(col);
                prefetchCollectionDetail(col.id);
              }}
              className="group block w-full min-w-0 text-left rounded-2xl focus-visible:outline-none cursor-pointer"
            >
              {/* Two-step card-stack silhouette behind the poster so collections read distinctly from single titles in both themes. */}
              <div className="relative pt-2.5">
                <div
                  aria-hidden="true"
                  className="absolute top-0 inset-x-6 h-4 rounded-t-[10px] bg-tone/[0.1] border border-tone/[0.14] transition-transform duration-300 group-hover:-translate-y-1 motion-reduce:transition-none motion-reduce:transform-none"
                />
                <div
                  aria-hidden="true"
                  className="absolute top-1 inset-x-3 h-5 rounded-t-[13px] bg-tone/[0.15] border border-tone/[0.18] transition-transform duration-300 group-hover:-translate-y-0.5 motion-reduce:transition-none motion-reduce:transform-none"
                />
                <div className="lune-poster">
                  {col.poster_url ? (
                    <FadeInImg
                      src={artworkThumbUrl(col.poster_url, 360)}
                      alt=""
                      loading="lazy"
                      decoding="async"
                      className="w-full h-full object-cover"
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
              </div>

              <div className="pt-2.5 px-0.5 min-w-0">
                <div className="text-[13.5px] font-semibold tracking-[-0.01em] text-ink truncate">
                  {col.name}
                </div>
                <div className="mt-0.5 text-xs text-ink-secondary tabular-nums truncate">
                  {col.item_count} {col.item_count === 1 ? 'title' : 'titles'}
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
  const panelRef = useRef<HTMLDivElement>(null);
  const nameInputRef = useRef<HTMLInputElement>(null);
  const [name, setName] = useState('');
  const [sortName, setSortName] = useState('');
  const [overview, setOverview] = useState('');
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState('');

  useDialogFocus(panelRef, {
    onClose,
    closeOnEscape: !saving,
    initialFocusRef: nameInputRef,
  });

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
      setErr(formatServerError(error, 'Couldn’t make this collection. Try again.'));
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
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-label="New collection"
        className="relative w-full max-w-lg rounded-[24px] bg-surface border border-tone/12 shadow-[0_28px_60px_-18px_rgba(0,0,0,0.55)] overflow-hidden focus:outline-none"
      >
        <div className="flex items-center justify-between px-6 py-4 border-b border-tone/[0.08]">
          <h2 className="text-lg font-semibold tracking-[-0.02em] text-ink">New collection</h2>
          <button
            type="button"
            onClick={onClose}
            disabled={saving}
            aria-label="Close"
            className="w-11 h-11 -mr-2 rounded-full grid place-items-center text-ink-secondary hover:text-ink hover:bg-tone/10 transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink/50"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="p-6 space-y-4">
          <label className="block space-y-1.5">
            <span className="text-xs font-medium text-ink-secondary">Name</span>
            <input
              ref={nameInputRef}
              type="text"
              required
              maxLength={200}
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="e.g. The Lord of the Rings"
              className={MODAL_INPUT}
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
              className={MODAL_INPUT}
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
              className={`${MODAL_INPUT} resize-y`}
            />
          </label>

          {err && (
            <div role="alert" className="rounded-xl bg-danger/10 border border-danger/25 px-3.5 py-2.5 text-sm text-danger">
              {err}
            </div>
          )}

          <div className="flex items-center justify-end gap-2 pt-2">
            <button
              type="button"
              disabled={saving}
              onClick={onClose}
              className="h-10 rounded-full px-4 text-sm font-medium text-ink-secondary hover:text-ink hover:bg-tone/10 transition-colors cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={saving || !name.trim()}
              className="h-10 rounded-full bg-ink hover:opacity-90 disabled:opacity-45 text-canvas font-semibold text-sm px-5 transition-opacity cursor-pointer"
            >
              {saving ? 'Creating…' : 'Create collection'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
