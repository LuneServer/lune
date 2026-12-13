import { useEffect, useState, type FormEvent } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  Check,
  FolderKanban,
  Pencil,
  Plus,
  Search,
  Trash2,
  X,
} from 'lucide-react';
import {
  api,
  ApiError,
  type CollectionDetail,
  type MediaItemSummary,
} from '../lib/api';
import { useBodyScrollLock } from '../lib/useBodyScrollLock';
import { LuneMark } from './LuneMark';
import { MediaCard } from './MediaCard';

interface Props {
  collectionId: string;
  isAdmin?: boolean;
  onBack: () => void;
  onSelectItem: (item: MediaItemSummary) => void;
  onDeleted: () => void;
}

export function CollectionDetailPage({
  collectionId,
  isAdmin = false,
  onBack,
  onSelectItem,
  onDeleted,
}: Props) {
  const [detail, setDetail] = useState<CollectionDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [showEdit, setShowEdit] = useState(false);
  const [showAddItems, setShowAddItems] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [reordering, setReordering] = useState(false);
  const [savingOrder, setSavingOrder] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    let active = true;
    setLoading(true);
    setError('');
    api
      .getCollection(collectionId, controller.signal)
      .then((res) => {
        if (!active) return;
        setDetail(res);
      })
      .catch((err) => {
        if (!active || controller.signal.aborted) return;
        setError(err instanceof Error ? err.message : 'Unable to load collection');
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
      controller.abort();
    };
  }, [collectionId]);

  async function handleRemoveItem(item: MediaItemSummary) {
    if (!detail) return;
    try {
      await api.removeCollectionItem(detail.id, item.id);
      setDetail((prev) =>
        prev
          ? {
              ...prev,
              items: prev.items.filter((it) => it.id !== item.id),
              item_count: Math.max(0, prev.item_count - 1),
            }
          : prev,
      );
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to remove item');
    }
  }

  async function handleDeleteCollection() {
    if (!detail || deleting) return;
    setDeleting(true);
    try {
      await api.deleteCollection(detail.id);
      onDeleted();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to delete collection');
      setDeleting(false);
    }
  }

  function moveItem(index: number, delta: -1 | 1) {
    setDetail((prev) => {
      if (!prev) return prev;
      const target = index + delta;
      if (target < 0 || target >= prev.items.length) return prev;
      const next = prev.items.slice();
      const [moved] = next.splice(index, 1);
      next.splice(target, 0, moved);
      return { ...prev, items: next };
    });
  }

  async function saveOrder() {
    if (!detail || savingOrder) return;
    setSavingOrder(true);
    try {
      const updated = await api.reorderCollectionItems(
        detail.id,
        detail.items.map((it) => it.id),
      );
      setDetail(updated);
      setReordering(false);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to save order');
    } finally {
      setSavingOrder(false);
    }
  }

  if (loading && !detail) {
    return (
      <div className="min-h-[60vh] flex items-center justify-center">
        <div className="w-7 h-7 rounded-full border-2 border-tone/20 border-t-tone/80 animate-spin" />
      </div>
    );
  }

  if (!detail) {
    return (
      <div className="max-w-[1600px] mx-auto px-4 sm:px-6 lg:px-12 py-12 space-y-4">
        <button
          type="button"
          onClick={onBack}
          className="inline-flex items-center gap-2 px-3 py-1.5 rounded-full bg-surface border border-tone/12 text-xs font-medium text-ink hover:border-tone/30 transition-colors cursor-pointer"
        >
          <ArrowLeft className="w-3.5 h-3.5" />
          Collections
        </button>
        <div className="rounded-2xl bg-surface/60 border border-tone/[0.08] p-12 text-center space-y-2">
          <div className="text-sm font-medium text-ink">{error || 'Collection not found'}</div>
        </div>
      </div>
    );
  }

  const backdropSrc =
    detail.backdrop_url || detail.items.find((it) => it.backdrop_url)?.backdrop_url || '';

  return (
    <div className="w-full">
      {/* Hero band: cinema-dark in both themes, like the item and series pages. */}
      <div data-theme="dark" className="bg-canvas text-ink">
      {/* Full-bleed Horizon Hero */}
      <div className="relative w-full h-[36vh] sm:h-[48vh] min-h-[260px] max-h-[540px] overflow-hidden bg-surface">
        {backdropSrc ? (
          <img
            src={backdropSrc}
            alt=""
            className="w-full h-full object-cover object-center"
          />
        ) : (
          <div className="w-full h-full bg-gradient-to-br from-elevated via-surface to-canvas" />
        )}
        <div className="absolute inset-0 lune-scrim-bottom" />
        <div className="absolute inset-0 bg-gradient-to-b from-canvas/45 via-transparent via-25% to-transparent" />
        <div className="absolute inset-0 hidden sm:block lune-scrim-left-soft" />

        <div className="absolute top-4 sm:top-6 inset-x-0 max-w-[1600px] mx-auto px-4 sm:px-6 lg:px-12 flex items-center justify-between gap-3">
          <button
            type="button"
            onClick={onBack}
            className="inline-flex items-center gap-2 h-8 px-3 rounded-full bg-canvas/60 backdrop-blur-xl backdrop-saturate-150 border border-tone/12 text-xs font-medium text-ink hover:border-tone/30 transition-colors cursor-pointer"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            Collections
          </button>
        </div>
      </div>

      {/* Main Content Overlapping Hero */}
      <div className="relative max-w-[1600px] mx-auto px-4 sm:px-6 lg:px-12 -mt-24 sm:-mt-52 pb-8 sm:pb-10">
        <div className="space-y-4">
          <div>
            <div className="inline-flex items-center gap-1.5 text-xs font-semibold uppercase tracking-[0.08em] text-ink-secondary mb-2">
              <FolderKanban className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Collection</span>
              <span aria-hidden="true">·</span>
              <span className="tabular-nums">
                {detail.items.length} {detail.items.length === 1 ? 'title' : 'titles'}
              </span>
              {detail.source === 'tmdb' && (
                <>
                  <span aria-hidden="true">·</span>
                  <span>TMDB</span>
                </>
              )}
            </div>
            <h1 className="text-3xl sm:text-5xl lg:text-6xl font-bold text-ink tracking-[-0.03em] leading-[1.04] break-words">
              {detail.name}
            </h1>
          </div>

          {detail.overview && (
            <p className="text-base text-ink-secondary leading-relaxed max-w-3xl">
              {detail.overview}
            </p>
          )}

          {isAdmin && (
            <div className="flex flex-wrap items-center gap-2.5 pt-1">
              <button
                type="button"
                onClick={() => setShowAddItems(true)}
                className="inline-flex items-center gap-2 rounded-full h-10 bg-accent hover:bg-accent-hover text-on-accent font-semibold text-sm px-4 transition-colors cursor-pointer"
              >
                <Plus className="w-4 h-4" />
                Add Titles
              </button>
              <button
                type="button"
                onClick={() => setShowEdit(true)}
                className="inline-flex items-center gap-1.5 rounded-full h-10 bg-surface hover:bg-elevated border border-hairline hover:border-tone/25 text-sm font-medium text-ink px-4 transition-colors cursor-pointer"
              >
                <Pencil className="w-3.5 h-3.5" />
                Edit
              </button>
              {detail.items.length > 1 && (
                reordering ? (
                  <button
                    type="button"
                    disabled={savingOrder}
                    onClick={saveOrder}
                    className="inline-flex items-center gap-1.5 rounded-full h-10 bg-tone/15 border border-tone/35 text-sm font-medium text-ink px-4 transition-colors cursor-pointer"
                  >
                    <Check className="w-3.5 h-3.5" />
                    {savingOrder ? 'Saving…' : 'Done Reordering'}
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() => setReordering(true)}
                    className="inline-flex items-center gap-1.5 rounded-full h-10 bg-surface hover:bg-elevated border border-hairline hover:border-tone/25 text-sm font-medium text-ink px-4 transition-colors cursor-pointer"
                  >
                    Reorder
                  </button>
                )
              )}
              <button
                type="button"
                onClick={() => setConfirmDelete(true)}
                className="inline-flex items-center gap-1.5 rounded-full h-10 bg-surface hover:bg-danger/10 border border-hairline hover:border-danger/40 text-sm font-medium text-ink-secondary hover:text-danger px-4 transition-colors cursor-pointer"
              >
                <Trash2 className="w-3.5 h-3.5" />
                Delete
              </button>
            </div>
          )}

          {confirmDelete && (
            <div className="max-w-xl rounded-xl bg-surface border border-danger/30 p-4 space-y-3">
              <p className="text-sm text-ink-secondary">
                <span className="font-medium text-ink">Delete “{detail.name}”?</span> This removes
                the collection only — your media files and items are not affected.
              </p>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={deleting}
                  onClick={handleDeleteCollection}
                  className="rounded-lg bg-danger hover:bg-danger/90 text-white text-sm font-medium px-3.5 py-1.5 transition-colors cursor-pointer disabled:opacity-50"
                >
                  {deleting ? 'Deleting…' : 'Delete Collection'}
                </button>
                <button
                  type="button"
                  disabled={deleting}
                  onClick={() => setConfirmDelete(false)}
                  className="rounded-lg px-3.5 py-1.5 text-sm font-medium text-ink-secondary hover:text-ink hover:bg-tone/10 transition-colors cursor-pointer"
                >
                  Cancel
                </button>
              </div>
            </div>
          )}

          {error && (
            <div className="max-w-xl rounded-lg bg-danger/10 border border-danger/30 px-3.5 py-2.5 text-sm text-danger">
              {error}
            </div>
          )}
        </div>
      </div>
      </div>

      <div className="relative max-w-[1600px] mx-auto px-4 sm:px-6 lg:px-12 pt-8 sm:pt-10 pb-16 space-y-8">

        {/* Collection Items Grid */}
        {detail.items.length === 0 ? (
          <div className="rounded-2xl bg-surface/60 border border-tone/[0.08] p-12 text-center space-y-2">
            <div className="text-sm font-medium text-ink">This collection is empty</div>
            <p className="text-xs text-ink-secondary">
              {isAdmin
                ? 'Use “Add Titles” above to add movies or items to this collection.'
                : 'No accessible titles are in this collection yet.'}
            </p>
          </div>
        ) : (
          <div className="lune-poster-grid">
            {detail.items.map((item, idx) => (
              <div key={item.id} className="space-y-1.5">
                <MediaCard
                  item={item}
                  onSelect={onSelectItem}
                  onRemove={isAdmin && !reordering ? handleRemoveItem : undefined}
                  removeLabel="Remove from collection"
                />
                {isAdmin && reordering && (
                  <div className="flex items-center justify-between gap-1 px-1">
                    <button
                      type="button"
                      disabled={idx === 0}
                      onClick={() => moveItem(idx, -1)}
                      aria-label={`Move ${item.title} earlier`}
                      className="flex-1 inline-flex items-center justify-center h-7 rounded-lg bg-surface hover:bg-elevated border border-tone/12 text-xs text-ink disabled:opacity-35 cursor-pointer"
                    >
                      <ArrowLeft className="w-3.5 h-3.5" />
                    </button>
                    <span className="text-[11px] tabular-nums text-ink-muted px-1.5">
                      {idx + 1}
                    </span>
                    <button
                      type="button"
                      disabled={idx === detail.items.length - 1}
                      onClick={() => moveItem(idx, 1)}
                      aria-label={`Move ${item.title} later`}
                      className="flex-1 inline-flex items-center justify-center h-7 rounded-lg bg-surface hover:bg-elevated border border-tone/12 text-xs text-ink disabled:opacity-35 cursor-pointer"
                    >
                      <ArrowRight className="w-3.5 h-3.5" />
                    </button>
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
      </div>

      {showEdit && (
        <EditCollectionModal
          collection={detail}
          onSaved={(updated) => {
            setDetail(updated);
            setShowEdit(false);
          }}
          onClose={() => setShowEdit(false)}
        />
      )}

      {showAddItems && (
        <AddCollectionItemsModal
          collectionId={detail.id}
          existingIds={new Set(detail.items.map((it) => it.id))}
          onAdded={(updated) => setDetail(updated)}
          onClose={() => setShowAddItems(false)}
        />
      )}
    </div>
  );
}

function EditCollectionModal({
  collection,
  onSaved,
  onClose,
}: {
  collection: CollectionDetail;
  onSaved: (updated: CollectionDetail) => void;
  onClose: () => void;
}) {
  useBodyScrollLock(true);
  const [name, setName] = useState(collection.name);
  const [sortName, setSortName] = useState(collection.sort_name ?? '');
  const [overview, setOverview] = useState(collection.overview ?? '');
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
      const updated = await api.updateCollection(collection.id, {
        name: name.trim(),
        sort_name: sortName.trim(),
        overview: overview.trim(),
      });
      onSaved(updated);
    } catch (error) {
      setErr(error instanceof ApiError ? error.message : 'Failed to update collection');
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
        aria-label="Edit Collection"
        className="relative w-full max-w-lg rounded-2xl bg-surface/95 backdrop-blur-xl backdrop-saturate-150 border border-tone/12 shadow-2xl overflow-hidden"
      >
        <div className="flex items-center justify-between px-5 py-4 border-b border-tone/[0.08]">
          <h2 className="text-base font-semibold text-ink">Edit Collection</h2>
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
              className="w-full rounded-lg bg-canvas border border-hairline px-3 py-2 text-sm text-ink focus:outline-none focus:border-tone/50"
            />
          </label>

          <label className="block space-y-1.5">
            <span className="text-xs font-medium text-ink-secondary">Sort name</span>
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
            <span className="text-xs font-medium text-ink-secondary">Overview</span>
            <textarea
              rows={3}
              maxLength={5000}
              value={overview}
              onChange={(e) => setOverview(e.target.value)}
              className="w-full rounded-lg bg-canvas border border-hairline px-3 py-2 text-sm text-ink focus:outline-none focus:border-tone/50 resize-y"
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
              {saving ? 'Saving…' : 'Save Changes'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

function AddCollectionItemsModal({
  collectionId,
  existingIds,
  onAdded,
  onClose,
}: {
  collectionId: string;
  existingIds: Set<string>;
  onAdded: (updated: CollectionDetail) => void;
  onClose: () => void;
}) {
  useBodyScrollLock(true);
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<MediaItemSummary[]>([]);
  const [loading, setLoading] = useState(false);
  const [addingId, setAddingId] = useState('');
  const [err, setErr] = useState('');

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  useEffect(() => {
    const controller = new AbortController();
    let active = true;
    const timer = window.setTimeout(() => {
      setLoading(true);
      api
        .listItems(
          { q: query.trim() || undefined, kind: 'movie', limit: 30, sort: 'title' },
          controller.signal,
        )
        .then((res) => {
          if (!active) return;
          setResults(res.items ?? []);
        })
        .catch(() => {})
        .finally(() => {
          if (active) setLoading(false);
        });
    }, 160);
    return () => {
      active = false;
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [query]);

  async function handleAdd(item: MediaItemSummary) {
    if (addingId) return;
    setAddingId(item.id);
    setErr('');
    try {
      const updated = await api.addCollectionItems(collectionId, [item.id]);
      onAdded(updated);
    } catch (error) {
      setErr(error instanceof ApiError ? error.message : 'Failed to add item');
    } finally {
      setAddingId('');
    }
  }

  return (
    <div className="fixed inset-0 z-[70] flex items-center justify-center p-4">
      <div
        className="absolute inset-0 bg-black/60 backdrop-blur-sm"
        aria-hidden="true"
        onClick={onClose}
      />
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Add Titles to Collection"
        className="relative w-full max-w-xl max-h-[80vh] flex flex-col rounded-2xl bg-surface/95 backdrop-blur-xl backdrop-saturate-150 border border-tone/12 shadow-2xl overflow-hidden"
      >
        <div className="flex items-center justify-between px-5 py-4 border-b border-tone/[0.08] shrink-0">
          <h2 className="text-base font-semibold text-ink">Add Titles</h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="w-8 h-8 rounded-full grid place-items-center text-ink-secondary hover:text-ink hover:bg-tone/10 transition-colors cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="px-5 py-3 border-b border-tone/[0.08] shrink-0">
          <div className="relative">
            <Search
              className="w-4 h-4 text-ink-muted pointer-events-none absolute left-3 top-1/2 -translate-y-1/2"
              aria-hidden="true"
            />
            <input
              type="text"
              autoFocus
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search movies in your libraries…"
              className="w-full h-10 rounded-lg bg-canvas border border-hairline pl-9 pr-3 text-sm text-ink placeholder:text-ink-muted focus:outline-none focus:border-tone/50"
            />
          </div>
          {err && (
            <div className="mt-2 rounded-lg bg-danger/10 border border-danger/30 px-3 py-1.5 text-xs text-danger">
              {err}
            </div>
          )}
        </div>

        <div className="flex-1 overflow-y-auto p-2 space-y-1">
          {loading && results.length === 0 ? (
            <div className="py-10 text-center text-sm text-ink-secondary">Searching…</div>
          ) : results.length === 0 ? (
            <div className="py-10 text-center text-sm text-ink-secondary">No titles found.</div>
          ) : (
            results.map((item) => {
              const alreadyIn = existingIds.has(item.id);
              const busy = addingId === item.id;
              return (
                <div
                  key={item.id}
                  className="flex items-center gap-3 px-3 py-2 rounded-xl hover:bg-tone/[0.06] transition-colors"
                >
                  <div className="w-9 h-[54px] shrink-0 rounded-md overflow-hidden bg-elevated flex items-center justify-center">
                    {item.poster_url ? (
                      <img
                        src={item.poster_url}
                        alt=""
                        loading="lazy"
                        className="w-full h-full object-cover"
                      />
                    ) : (
                      <LuneMark alt="" className="w-4 h-4 opacity-35" />
                    )}
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="text-sm font-medium text-ink truncate">{item.title}</div>
                    <div className="text-xs text-ink-secondary tabular-nums">
                      {[item.year, item.edition].filter(Boolean).join(' · ')}
                    </div>
                  </div>
                  <button
                    type="button"
                    disabled={alreadyIn || busy}
                    onClick={() => handleAdd(item)}
                    className={`shrink-0 inline-flex items-center gap-1.5 h-8 px-3 rounded-lg text-xs font-medium transition-colors ${
                      alreadyIn
                        ? 'bg-tone/10 text-ink-muted cursor-default'
                        : 'bg-accent hover:bg-accent-hover text-on-accent cursor-pointer disabled:opacity-50'
                    }`}
                  >
                    {alreadyIn ? (
                      <>
                        <Check className="w-3.5 h-3.5" />
                        Added
                      </>
                    ) : busy ? (
                      'Adding…'
                    ) : (
                      <>
                        <Plus className="w-3.5 h-3.5" />
                        Add
                      </>
                    )}
                  </button>
                </div>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
}
