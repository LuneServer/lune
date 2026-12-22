import { useEffect, useRef, useState, type FormEvent } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  ArrowUpDown,
  Check,
  Pencil,
  Play,
  Plus,
  Search,
  Trash2,
  X,
} from 'lucide-react';
import {
  api,
  ApiError,
  formatDuration,
  type CollectionDetail,
  type MediaItemSummary,
} from '../lib/api';
import { dedupeInFlight, getCacheEpoch, getCollectionsVersion, viewCache } from '../lib/cache';
import { artworkThumbUrl } from '../lib/prefetch';
import { useDialogFocus } from '../lib/useDialogFocus';
import { actionErrorMessage, formatServerError } from '../lib/errorMessage';
import { ConfirmDialog } from './ConfirmDialog';
import { LoadError } from './library/GridPage';
import { Ambient } from './detail/Ambient';
import { DetailHero, DetailHeroSkeleton, GLASS_PILL_LABELLED, HeroSynopsis, heroTitleClass, PRIMARY_PILL } from './detail/DetailHero';
import { DetailMenu, MenuGroup, MenuItem } from './detail/DetailMenu';
import { BAR_PILL } from './detail/DetailTabs';
import { LuneMark } from './LuneMark';
import { MediaCard } from './MediaCard';
import { MetaLine } from './MetaLine';
import { CollectionsIcon } from './shell/nav';

interface Props {
  collectionId: string;
  isAdmin?: boolean;
  backLabel?: string;
  onBack: () => void;
  onGoHome?: () => void;
  onSelectItem: (item: MediaItemSummary) => void;
  onPlay?: (item: MediaItemSummary) => void;
  onDeleted: () => void;
}

const MODAL_INPUT =
  'w-full rounded-[12px] bg-tone/[0.06] border border-tone/[0.1] focus:border-tone/40 px-3.5 py-2.5 text-sm text-ink placeholder:text-ink-muted focus:outline-none transition-colors';

function yearSpan(items: MediaItemSummary[]): string | null {
  const years = items.map((it) => it.year).filter((y): y is number => typeof y === 'number' && y > 0);
  if (years.length === 0) return null;
  const min = Math.min(...years);
  const max = Math.max(...years);
  return min === max ? String(min) : `${min}–${max}`;
}

function totalRuntime(items: MediaItemSummary[]): string | null {
  const ms = items.reduce((sum, it) => sum + (it.duration_ms > 0 ? it.duration_ms : 0), 0);
  return ms >= 60_000 ? formatDuration(ms) : null;
}

export function CollectionDetailPage({
  collectionId,
  isAdmin = false,
  backLabel = 'Collections',
  onBack,
  onGoHome,
  onSelectItem,
  onPlay,
  onDeleted,
}: Props) {
  const cachedDetail = viewCache.getCollectionDetail(collectionId) ?? null;
  const [detail, setDetail] = useState<CollectionDetail | null>(cachedDetail);
  const [loading, setLoading] = useState(!cachedDetail);
  const [error, setError] = useState('');
  const errorRef = useRef<HTMLDivElement>(null);
  // It sits above the grid, which may be scrolled well past when a title fails to leave.
  useEffect(() => {
    if (error) errorRef.current?.scrollIntoView({ block: 'nearest' });
  }, [error]);
  const [loadFailed, setLoadFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [menuOpen, setMenuOpen] = useState(false);
  const [showEdit, setShowEdit] = useState(false);
  const [showAddItems, setShowAddItems] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState('');
  const [reordering, setReordering] = useState(false);
  const [savingOrder, setSavingOrder] = useState(false);
  // The wide art the hero settled on; the ambient wash follows it so both read as one colour.
  const [heroArt, setHeroArt] = useState<string | undefined>();

  useEffect(() => {
    const cached = viewCache.getCollectionDetail(collectionId) ?? null;
    setDetail(cached);
    setError('');
    setLoadFailed(false);
    if (cached && viewCache.isCollectionDetailFresh(collectionId)) {
      setLoading(false);
      return;
    }
    let active = true;
    const epoch = getCacheEpoch();
    const version = getCollectionsVersion();
    setLoading(!cached);
    dedupeInFlight(`collection:${collectionId}`, () => api.getCollection(collectionId))
      .then((res) => {
        // An edit made while this was in flight wins over the older response.
        if (!active || getCollectionsVersion() !== version) return;
        viewCache.setCollectionDetail(collectionId, res, epoch, version);
        setDetail(res);
      })
      .catch((err) => {
        if (!active) return;
        // Only the server saying so means it is gone; anything else is worth another try.
        setLoadFailed(!(err instanceof ApiError && (err.status === 404 || err.status === 403)));
        setError(formatServerError(err, 'This collection couldn’t be found.'));
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [collectionId, attempt]);

  async function handleRemoveItem(item: MediaItemSummary) {
    if (!detail) return;
    setError('');
    try {
      await api.removeCollectionItem(detail.id, item.id);
      const next: CollectionDetail = {
        ...detail,
        items: detail.items.filter((it) => it.id !== item.id),
        item_count: Math.max(0, detail.item_count - 1),
      };
      setDetail(next);
      viewCache.upsertCollectionDetail(next);
    } catch (err) {
      setError(actionErrorMessage(`Couldn’t remove ${item.title} from this collection.`, err));
    }
  }

  async function handleDeleteCollection() {
    if (!detail || deleting) return;
    setDeleting(true);
    setDeleteError('');
    try {
      await api.deleteCollection(detail.id);
      viewCache.deleteCollection(detail.id);
      onDeleted();
    } catch (err) {
      setDeleteError(actionErrorMessage('Couldn’t delete this collection.', err));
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
    setError('');
    try {
      const updated = await api.reorderCollectionItems(
        detail.id,
        detail.items.map((it) => it.id),
      );
      setDetail(updated);
      viewCache.upsertCollectionDetail(updated);
      setReordering(false);
    } catch (err) {
      setError(actionErrorMessage('Couldn’t save the new order.', err));
    } finally {
      setSavingOrder(false);
    }
  }

  if (loading && !detail) {
    return <DetailHeroSkeleton backLabel={backLabel} onBack={onBack} />;
  }

  if (!detail) {
    return (
      <div className="max-w-[1600px] mx-auto px-4 sm:px-6 lg:px-12 py-12 space-y-6">
        <button type="button" onClick={onBack} className={`${BAR_PILL} max-md:hidden`}>
          <ArrowLeft className="w-4 h-4" aria-hidden="true" />
          {backLabel}
        </button>
        {loadFailed ? (
          <LoadError title="Couldn’t load this collection" onRetry={() => setAttempt((n) => n + 1)} />
        ) : (
        <div className="py-16 flex flex-col items-center text-center">
          <div className="w-12 h-12 rounded-full bg-tone/[0.07] border border-tone/[0.08] grid place-items-center text-ink-secondary mb-4">
            <CollectionsIcon className="w-5 h-5" />
          </div>
          <h1 className="text-lg font-semibold text-ink">Collection not found</h1>
          <p role="alert" className="mt-1.5 text-[15px] text-ink-secondary max-w-md leading-relaxed">
            {error || 'This collection may have been deleted or you may no longer have access to it.'}
          </p>
          {onGoHome && (
            <button
              type="button"
              onClick={onGoHome}
              className="mt-6 inline-flex items-center justify-center h-11 px-6 rounded-full bg-accent hover:bg-accent-hover text-on-accent font-semibold text-sm transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
            >
              Go home
            </button>
          )}
        </div>
        )}
      </div>
    );
  }

  // Wide pictures fill the hero; with none that load, a poster stands in it, as on title pages.
  const wideCandidates = [detail.backdrop_url, ...detail.items.map((it) => it.backdrop_url)];
  const posterCandidates = [detail.poster_url, ...detail.items.map((it) => it.poster_url)];
  const firstItem = detail.items[0] ?? null;
  const span = yearSpan(detail.items);
  const runtime = totalRuntime(detail.items);
  const countLabel = `${detail.items.length} ${detail.items.length === 1 ? 'title' : 'titles'}`;

  return (
    <div className="relative w-full">
      <Ambient src={[heroArt, ...wideCandidates, ...posterCandidates]} />

      <DetailHero
        art={wideCandidates}
        posters={posterCandidates}
        backLabel={backLabel}
        onBack={onBack}
        onArtChange={setHeroArt}
      >
        <h1 className={heroTitleClass(detail.name)}>{detail.name}</h1>

        <MetaLine
          className="text-sm sm:text-[15px] text-white/80 tabular-nums"
          items={[countLabel, span, runtime]}
        />

        <HeroSynopsis text={detail.overview} />

        <div className="lune-collection-actions flex flex-wrap items-center gap-2.5 pt-1">
          {firstItem && onPlay ? (
            <button
              type="button"
              onClick={() => onPlay(firstItem)}
              aria-label={`Play ${firstItem.title}`}
              className={PRIMARY_PILL}
            >
              <Play className="w-[18px] h-[18px] fill-current" aria-hidden="true" />
              <span>Play</span>
            </button>
          ) : (
            isAdmin && (
              <button
                type="button"
                onClick={() => setShowAddItems(true)}
                className={PRIMARY_PILL}
              >
                <Plus className="w-[18px] h-[18px]" aria-hidden="true" />
                <span>Add titles</span>
              </button>
            )
          )}

          {isAdmin && firstItem && (
            <button
              type="button"
              onClick={() => setShowAddItems(true)}
              className={GLASS_PILL_LABELLED}
            >
              <Plus className="w-4 h-4" aria-hidden="true" />
              Add titles
            </button>
          )}

          {isAdmin && detail.items.length > 1 && (
            reordering ? (
              <button
                type="button"
                disabled={savingOrder}
                onClick={saveOrder}
                className={`${GLASS_PILL_LABELLED} !bg-white/25`}
              >
                <Check className="w-4 h-4" aria-hidden="true" />
                {savingOrder ? 'Saving…' : 'Done reordering'}
              </button>
            ) : (
              <button
                type="button"
                onClick={() => setReordering(true)}
                className={GLASS_PILL_LABELLED}
              >
                <ArrowUpDown className="w-4 h-4" aria-hidden="true" />
                Reorder
              </button>
            )
          )}

          {isAdmin && (
            <DetailMenu open={menuOpen} onOpenChange={setMenuOpen} label="Collection actions">
              <MenuGroup label="Collection">
                <MenuItem
                  icon={<Pencil />}
                  onSelect={() => {
                    setMenuOpen(false);
                    setShowEdit(true);
                  }}
                >
                  Edit details
                </MenuItem>
                <MenuItem
                  icon={<Trash2 className="text-danger" />}
                  onSelect={() => {
                    setMenuOpen(false);
                    setConfirmDelete(true);
                  }}
                >
                  <span className="text-danger">Delete collection</span>
                </MenuItem>
              </MenuGroup>
            </DetailMenu>
          )}
        </div>
      </DetailHero>

      <div className="relative max-w-[1600px] mx-auto px-4 sm:px-6 lg:px-12 pt-4 sm:pt-6 pb-16 space-y-6">
        <ConfirmDialog
          open={confirmDelete}
          title={`Delete “${detail.name}”?`}
          description="This removes the collection only—your media files and titles are not affected."
          tone="danger"
          confirmLabel="Delete collection"
          busyLabel="Deleting…"
          busy={deleting}
          error={deleteError}
          onConfirm={() => void handleDeleteCollection()}
          onClose={() => {
            setConfirmDelete(false);
            setDeleteError('');
          }}
        />

        {error && (
          <div
            ref={errorRef}
            role="alert"
            className="scroll-mt-20 scroll-mb-28 max-w-xl rounded-2xl bg-danger/10 border border-danger/25 px-4 py-3 text-sm text-danger"
          >
            {error}
          </div>
        )}

        {detail.items.length === 0 ? (
          <div className="py-16 flex flex-col items-center text-center">
            <div className="w-12 h-12 rounded-full bg-tone/[0.07] border border-tone/[0.08] grid place-items-center text-ink-secondary mb-4">
              <CollectionsIcon className="w-5 h-5" />
            </div>
            <h2 className="text-lg font-semibold tracking-[-0.02em] text-ink">This collection is empty</h2>
            <p className="mt-1.5 text-[15px] text-ink-secondary max-w-md leading-relaxed">
              {isAdmin
                ? 'Use “Add titles” above to group films together in this collection.'
                : 'No accessible titles are in this collection yet.'}
            </p>
          </div>
        ) : (
          <div className="lune-poster-grid">
            {detail.items.map((item, idx) => (
              <div key={item.id} className="space-y-2">
                <MediaCard
                  item={item}
                  onSelect={onSelectItem}
                  onRemove={isAdmin && !reordering ? handleRemoveItem : undefined}
                  removeLabel="Remove from collection"
                />
                {isAdmin && reordering && (
                  <div className="flex items-center justify-between gap-1 pt-0.5">
                    <button
                      type="button"
                      disabled={idx === 0}
                      onClick={() => moveItem(idx, -1)}
                      aria-label={`Move ${item.title} earlier`}
                      className="flex-1 inline-flex items-center justify-center h-8 rounded-full bg-tone/[0.08] hover:bg-tone/[0.15] border border-tone/[0.1] text-ink disabled:opacity-30 transition-colors cursor-pointer"
                    >
                      <ArrowLeft className="w-3.5 h-3.5" />
                    </button>
                    <span className="text-xs font-medium tabular-nums text-ink-secondary px-2">
                      {idx + 1}
                    </span>
                    <button
                      type="button"
                      disabled={idx === detail.items.length - 1}
                      onClick={() => moveItem(idx, 1)}
                      aria-label={`Move ${item.title} later`}
                      className="flex-1 inline-flex items-center justify-center h-8 rounded-full bg-tone/[0.08] hover:bg-tone/[0.15] border border-tone/[0.1] text-ink disabled:opacity-30 transition-colors cursor-pointer"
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
            viewCache.upsertCollectionDetail(updated);
            setShowEdit(false);
          }}
          onClose={() => setShowEdit(false)}
        />
      )}

      {showAddItems && (
        <AddCollectionItemsModal
          collectionId={detail.id}
          existingIds={new Set(detail.items.map((it) => it.id))}
          onAdded={(updated) => {
            setDetail(updated);
            viewCache.upsertCollectionDetail(updated);
          }}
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
  const panelRef = useRef<HTMLDivElement>(null);
  const nameInputRef = useRef<HTMLInputElement>(null);
  const [name, setName] = useState(collection.name);
  const [sortName, setSortName] = useState(collection.sort_name ?? '');
  const [overview, setOverview] = useState(collection.overview ?? '');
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
      const updated = await api.updateCollection(collection.id, {
        name: name.trim(),
        sort_name: sortName.trim(),
        overview: overview.trim(),
      });
      onSaved(updated);
    } catch (error) {
      setErr(actionErrorMessage('Couldn’t save this collection.', error));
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
        aria-label="Edit collection"
        className="relative w-full max-w-lg rounded-[24px] bg-surface border border-tone/12 shadow-[0_28px_60px_-18px_rgba(0,0,0,0.55)] overflow-hidden focus:outline-none"
      >
        <div className="flex items-center justify-between px-6 py-4 border-b border-tone/[0.08]">
          <h2 className="text-lg font-semibold tracking-[-0.02em] text-ink">Edit collection</h2>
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
              className={MODAL_INPUT}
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
              className={MODAL_INPUT}
            />
          </label>

          <label className="block space-y-1.5">
            <span className="text-xs font-medium text-ink-secondary">Overview</span>
            <textarea
              rows={3}
              maxLength={5000}
              value={overview}
              onChange={(e) => setOverview(e.target.value)}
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
              {saving ? 'Saving…' : 'Save changes'}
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
  const panelRef = useRef<HTMLDivElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<MediaItemSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [searchErr, setSearchErr] = useState('');
  const [attempt, setAttempt] = useState(0);
  const [addingId, setAddingId] = useState('');
  const [err, setErr] = useState('');

  useDialogFocus(panelRef, {
    onClose,
    initialFocusRef: searchInputRef,
  });

  useEffect(() => {
    const controller = new AbortController();
    let active = true;
    setLoading(true);
    const timer = window.setTimeout(() => {
      api
        .listItems(
          { q: query.trim() || undefined, kind: 'movie', limit: 30, sort: 'title' },
          controller.signal,
        )
        .then((res) => {
          if (!active) return;
          setResults(res.items ?? []);
          setSearchErr('');
        })
        .catch((error: unknown) => {
          if (!active) return;
          // Results for something typed earlier would look like the answer.
          setResults([]);
          setSearchErr(actionErrorMessage('Couldn’t search your libraries.', error));
        })
        .finally(() => {
          if (active) setLoading(false);
        });
    }, query.trim() ? 160 : 0);
    return () => {
      active = false;
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [query, attempt]);

  async function handleAdd(item: MediaItemSummary) {
    if (addingId) return;
    setAddingId(item.id);
    setErr('');
    try {
      const updated = await api.addCollectionItems(collectionId, [item.id]);
      onAdded(updated);
    } catch (error) {
      setErr(actionErrorMessage(`Couldn’t add ${item.title}.`, error));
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
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-label="Add titles to collection"
        className="relative w-full max-w-xl max-h-[80vh] flex flex-col rounded-[24px] bg-surface border border-tone/12 shadow-[0_28px_60px_-18px_rgba(0,0,0,0.55)] overflow-hidden focus:outline-none"
      >
        <div className="flex items-center justify-between px-6 py-4 border-b border-tone/[0.08] shrink-0">
          <h2 className="text-lg font-semibold tracking-[-0.02em] text-ink">Add titles</h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="w-11 h-11 -mr-2 rounded-full grid place-items-center text-ink-secondary hover:text-ink hover:bg-tone/10 transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink/50"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="px-6 py-3.5 border-b border-tone/[0.08] shrink-0">
          <div className="relative">
            <Search
              className="w-4 h-4 text-ink-muted pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2"
              aria-hidden="true"
            />
            <input
              ref={searchInputRef}
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search movies in your libraries…"
              className={`${MODAL_INPUT} !pl-10 !rounded-full`}
            />
          </div>
          {err && (
            <div role="alert" className="mt-2 rounded-xl bg-danger/10 border border-danger/25 px-3 py-1.5 text-xs text-danger">
              {err}
            </div>
          )}
        </div>

        <div className="flex-1 overflow-y-auto p-3 space-y-1">
          {loading && results.length === 0 ? (
            <div className="py-10 text-center text-sm text-ink-secondary">Searching…</div>
          ) : searchErr ? (
            <div className="py-10 px-4 flex flex-col items-center gap-3 text-center">
              <p role="alert" className="text-sm text-ink-secondary">
                {searchErr}
              </p>
              <button
                type="button"
                onClick={() => {
                  searchInputRef.current?.focus();
                  setAttempt((n) => n + 1);
                }}
                className="h-11 rounded-full px-5 text-sm font-semibold bg-tone/[0.08] hover:bg-tone/[0.14] text-ink transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink/50"
              >
                Try again
              </button>
            </div>
          ) : results.length === 0 ? (
            <div className="py-10 text-center text-sm text-ink-secondary">No titles found.</div>
          ) : (
            results.map((item) => {
              const alreadyIn = existingIds.has(item.id);
              const busy = addingId === item.id;
              return (
                <div
                  key={item.id}
                  className="flex items-center gap-3 px-3 py-2 rounded-[12px] hover:bg-tone/[0.06] transition-colors"
                >
                  <div className="w-9 h-[54px] shrink-0 rounded-lg overflow-hidden bg-elevated flex items-center justify-center">
                    {item.poster_url ? (
                      <img
                        src={artworkThumbUrl(item.poster_url, 160)}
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
                    className={`shrink-0 inline-flex items-center gap-1.5 h-8 px-3.5 rounded-full text-xs font-semibold transition-all ${
                      alreadyIn
                        ? 'bg-tone/[0.08] text-ink-muted cursor-default'
                        : 'bg-ink hover:opacity-90 text-canvas cursor-pointer disabled:opacity-50'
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
