import { useEffect, useId, useRef, useState } from 'react';
import { ChevronDown, ChevronLeft, ChevronRight, Folder, FolderOpen } from 'lucide-react';
import { api, type MediaFolder, type MediaFolderListing } from '../../lib/api';

interface Props {
  /** The library root typed or picked so far. */
  value: string;
  onChange: (value: string) => void;
  onPick: (folder: MediaFolder) => void;
  /** Last path segment for the placeholder (the library kind). */
  placeholderLeaf: string;
  /** Changes when libraries are added or removed, so "in use" markers refresh. */
  refreshKey: string;
  /** When editing an existing library, allow re-selecting folders already assigned to that library. */
  allowLibraryId?: string;
  required?: boolean;
  ariaLabel?: string;
  className?: string;
}

/**
 * The library root path field. Typing still works; focusing or clicking it opens a list of
 * the folders mounted into the server's media directory (LUNE_MEDIA_DIR) to pick from.
 */
export function MediaFolderInput({
  value,
  onChange,
  onPick,
  placeholderLeaf,
  refreshKey,
  allowLibraryId,
  required = true,
  ariaLabel = 'Library folder',
  className = '',
}: Props) {
  const [open, setOpen] = useState(false);
  const [browsePath, setBrowsePath] = useState('');
  const [listing, setListing] = useState<MediaFolderListing | null>(null);
  const wrapRef = useRef<HTMLDivElement>(null);
  const listId = useId();

  useEffect(() => {
    const ctrl = new AbortController();
    api
      .listMediaFolders(browsePath || undefined, ctrl.signal)
      .then(setListing)
      .catch(() => {
        if (ctrl.signal.aborted) return;
        // A folder that vanished: fall back to the top level; otherwise offer no list.
        if (browsePath) setBrowsePath('');
        else setListing(null);
      });
    return () => ctrl.abort();
  }, [browsePath, refreshKey]);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) setOpen(false);
    };
    window.addEventListener('mousedown', onPointerDown);
    return () => window.removeEventListener('mousedown', onPointerDown);
  }, [open]);

  const available = Boolean(listing?.root_exists);
  const root = listing?.root ?? '/media';
  const base = root.replace(/\/+$/, '');

  function openList() {
    if (!available || open) return;
    // Start next to what is already in the field, when that is inside the media directory.
    const typed = value.trim().replace(/\/+$/, '');
    if (typed.startsWith(`${base}/`)) {
      const parent = typed.slice(0, typed.lastIndexOf('/'));
      setBrowsePath(parent === base ? '' : parent);
    }
    setOpen(true);
  }

  function pick(folder: MediaFolder) {
    onPick(folder);
    setOpen(false);
  }

  const lastSegment = (p: string) => p.replace(/\/+$/, '').split('/').pop() || p;
  const path = listing?.path ?? root;
  const parent = listing?.parent ?? '';
  const inSubfolder = Boolean(parent);
  const selectedPath = value.trim().replace(/\/+$/, '');
  const currentName = lastSegment(path);

  return (
    <div
      ref={wrapRef}
      className={`relative ${className}`}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOpen(false);
      }}
    >
      <input
        type="text"
        required={required}
        role={available ? 'combobox' : undefined}
        aria-expanded={available ? open : undefined}
        aria-controls={available ? listId : undefined}
        aria-label={ariaLabel}
        placeholder={`Folder, e.g. ${base}/${placeholderLeaf}`}
        value={value}
        onChange={(e) => {
          onChange(e.target.value);
          // The list doesn't follow what's typed, and it covers the button that comes next.
          setOpen(false);
        }}
        onFocus={openList}
        onClick={openList}
        onKeyDown={(e) => {
          if (e.key === 'Escape') setOpen(false);
          if (e.key === 'ArrowDown') openList();
        }}
        className={`w-full h-11 rounded-xl bg-canvas border border-tone/12 px-3.5 text-base sm:text-sm font-mono text-ink placeholder:font-sans placeholder:text-ink-secondary focus:outline-none focus-visible:ring-2 focus-visible:ring-tone/55 ${
          available ? 'pr-9' : ''
        }`}
      />
      {available && (
        <button
          type="button"
          tabIndex={-1}
          aria-label="Choose a folder"
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => (open ? setOpen(false) : openList())}
          className="absolute right-1.5 top-1/2 -translate-y-1/2 p-1 rounded-md text-ink-secondary hover:text-ink cursor-pointer"
        >
          <ChevronDown className={`w-4 h-4 transition-transform ${open ? 'rotate-180' : ''}`} />
        </button>
      )}

      {open && listing && (
        <div
          id={listId}
          // Keep focus in the field while clicking in the list (Safari does not focus buttons on click).
          onMouseDown={(e) => e.preventDefault()}
          className="absolute left-0 right-0 top-full mt-1.5 z-30 rounded-xl bg-surface/95 backdrop-blur-xl backdrop-saturate-150 border border-tone/12 shadow-2xl p-1.5"
        >
          <p className="px-2.5 pt-1 pb-1.5 text-xs font-mono text-ink-secondary break-all">{path}</p>
          {inSubfolder && (
            <div className="space-y-0.5 pb-1 mb-1 border-b border-tone/[0.08]">
              <button
                type="button"
                onClick={() => setBrowsePath(parent === root ? '' : parent)}
                className="w-full flex items-center gap-2.5 px-4 py-2 rounded-full text-sm font-medium text-ink hover:bg-tone/10 transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
              >
                <ChevronLeft className="w-4 h-4 shrink-0 text-ink-secondary" />
                <span className="truncate">
                  Back to <span className="font-mono">{lastSegment(parent)}</span>
                </span>
              </button>
              <button
                type="button"
                onClick={() => pick({ name: currentName, path, has_children: listing.folders.length > 0 })}
                className={`w-full flex items-center gap-2.5 px-2.5 py-2 rounded-lg text-sm font-medium transition-colors cursor-pointer ${
                  selectedPath === path ? 'bg-accent/10 text-ink' : 'text-ink hover:bg-tone/10'
                }`}
              >
                <FolderOpen className="w-4 h-4 shrink-0 text-accent" />
                <span className="truncate">
                  Use <span className="font-mono">{currentName}</span>
                </span>
              </button>
            </div>
          )}

          {listing.folders.length === 0 ? (
            <p className="px-2.5 py-2 text-sm text-ink-secondary">No folders here.</p>
          ) : (
            <ul role="listbox" aria-label="Folders" className="max-h-64 overflow-y-auto space-y-0.5">
              {listing.folders.map((f) => {
                const inUseByOther = Boolean(f.library_id && f.library_id !== allowLibraryId);
                const selected = selectedPath === f.path;
                return (
                  <li key={f.path} role="option" aria-selected={selected} aria-disabled={inUseByOther} className="flex items-stretch">
                    <button
                      type="button"
                      disabled={inUseByOther}
                      title={inUseByOther ? `Already used by the ${f.library_name} library` : f.path}
                      onClick={() => pick(f)}
                      className={`flex-1 min-w-0 flex items-center gap-2.5 px-2.5 py-2 rounded-lg text-sm text-left transition-colors cursor-pointer disabled:cursor-not-allowed ${
                        selected ? 'bg-accent/10 text-ink' : inUseByOther ? 'text-ink-secondary' : 'text-ink hover:bg-tone/10'
                      }`}
                    >
                      {selected ? (
                        <FolderOpen className="w-4 h-4 shrink-0 text-accent" />
                      ) : (
                        <Folder className="w-4 h-4 shrink-0 text-ink-secondary" />
                      )}
                      <span className="font-mono truncate">{f.name}</span>
                      {inUseByOther && <span className="ml-auto text-xs shrink-0">Used by {f.library_name}</span>}
                    </button>
                    {f.has_children && (
                      <button
                        type="button"
                        aria-label={`Show folders in ${f.name}`}
                        title={`Show folders in ${f.name}`}
                        onClick={() => setBrowsePath(f.path)}
                        className="px-2 rounded-lg text-ink-secondary hover:text-ink hover:bg-tone/10 cursor-pointer"
                      >
                        <ChevronRight className="w-4 h-4" />
                      </button>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
          {listing.truncated && <p className="px-2.5 pt-1.5 text-xs text-ink-secondary">Showing the first 500 folders.</p>}
        </div>
      )}
    </div>
  );
}
