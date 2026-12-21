import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { ArrowRight, Search } from 'lucide-react';
import {
  api,
  formatDuration,
  type CollectionSummary,
  type Library,
  type MediaItemSummary,
  type SeriesSummary,
} from '../../lib/api';
import { useDialogFocus } from '../../lib/useDialogFocus';
import { mergeByScore } from '../../lib/searchMerge';
import { artworkThumbUrl } from '../../lib/prefetch';
import { formatEpisodeCode } from '../../lib/episodeFormat';
import { FadeInImg } from '../FadeInImg';

export interface PaletteCommand {
  id: string;
  label: string;
  /** Second line, e.g. where the command lives ("Console › Maintenance"). */
  detail?: string;
  /** Extra words the filter matches besides label and detail. */
  keywords?: string;
  icon: ReactNode;
  /** Right-aligned tag, e.g. "Admin". */
  tag?: string;
  run: () => void;
}

interface Props {
  open: boolean;
  onClose: () => void;
  libraries: Library[];
  /** The library being browsed, if any: offers a "Show all results in <library>" row. */
  activeLibrary: Library | null;
  collectionsEnabled?: boolean;
  commands: PaletteCommand[];
  onSelectSeries: (series: SeriesSummary) => void;
  onSelectItem: (item: MediaItemSummary) => void;
  onSelectCollection?: (collectionId: string) => void;
  /** Opens the full results grid, scoped to a library or (null) everything. */
  onShowAllResults: (query: string, libraryId: string | null) => void;
}

interface Row {
  key: string;
  group: string;
  title: string;
  detail?: string;
  tag?: string;
  thumb?: { urls: string[]; shape: 'poster' | 'still' };
  icon?: ReactNode;
  run: () => void;
}

const SEARCH_DEBOUNCE_MS = 160;
const MAX_TITLES = 6;
const MAX_EPISODES = 4;

/**
 * ⌘K / Ctrl K palette: one place to find titles and episodes and to jump anywhere in the app
 * (libraries, settings, pairing, console). Enter on "Show all results" opens the full search grid.
 */
/**
 * "Movie · Anime · 2001", but just "Movies · 2021" when the library's name already says the
 * kind ("Movie · Movies" read as a stutter).
 */
function withKind(kind: string | undefined, library: string | undefined, rest: (string | undefined)[]): string {
  const sameWord = kind && library && library.toLowerCase().startsWith(kind.toLowerCase());
  return [sameWord ? undefined : kind, library, ...rest].filter(Boolean).join(' · ');
}

function thumbUrls(...raw: (string | undefined)[]): string[] {
  const out: string[] = [];
  for (const u of raw) {
    const t = artworkThumbUrl(u, 160);
    if (t && !out.includes(t)) out.push(t);
  }
  return out;
}

export function CommandPalette(props: Props) {
  if (!props.open) return null;
  return <PaletteDialog {...props} />;
}

function PaletteDialog({
  onClose,
  libraries,
  activeLibrary,
  collectionsEnabled = false,
  commands,
  onSelectSeries,
  onSelectItem,
  onSelectCollection,
  onShowAllResults,
}: Props) {
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<{
    q: string;
    series: SeriesSummary[];
    items: MediaItemSummary[];
    collections: CollectionSummary[];
  }>({
    q: '',
    series: [],
    items: [],
    collections: [],
  });
  const [loading, setLoading] = useState(false);
  const [active, setActive] = useState(0);
  const panelRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);

  useDialogFocus(panelRef, {
    onClose,
    initialFocusRef: inputRef,
  });

  const q = query.trim();

  useEffect(() => {
    if (q === '') {
      setLoading(false);
      return;
    }
    const controller = new AbortController();
    setLoading(true);
    const timer = window.setTimeout(() => {
      Promise.all([
        api.listSeries({ q }, controller.signal).catch(() => null),
        api.listItems({ q, limit: 30 }, controller.signal).catch(() => null),
        collectionsEnabled
          ? api.listCollections({ q, limit: 6 }, controller.signal).catch(() => null)
          : Promise.resolve(null),
      ]).then(([sRes, iRes, cRes]) => {
        if (controller.signal.aborted) return;
        setResults({
          q,
          series: sRes?.series ?? [],
          items: iRes?.items ?? [],
          collections: cRes?.collections ?? [],
        });
        setLoading(false);
      });
    }, SEARCH_DEBOUNCE_MS);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [q, collectionsEnabled]);

  const libraryName = useMemo(() => {
    const names = new Map(libraries.map((l) => [l.id, l.name]));
    return (id: string) => names.get(id);
  }, [libraries]);

  const rows = useMemo<Row[]>(() => {
    const out: Row[] = [];
    const close = (fn: () => void) => () => {
      onClose();
      fn();
    };
    const fresh = results.q === q;

    if (q !== '' && fresh) {
      // Series and movies interleaved by relevance, best match first.
      const titles: Row[] = [];
      const titleEntries = mergeByScore(
        results.series,
        results.items.filter((it) => it.kind !== 'episode'),
      );
      for (const entry of titleEntries) {
        if (entry.kind === 'series') {
          const s = entry.series;
          const seasons = `${s.season_count} season${s.season_count === 1 ? '' : 's'}`;
          titles.push({
            key: `series:${s.library_id}:${s.title}`,
            group: 'Titles',
            title: s.title,
            detail: withKind('Series', libraryName(s.library_id), [seasons]),
            thumb: { urls: thumbUrls(s.poster_url), shape: 'poster' },
            run: close(() => onSelectSeries(s)),
          });
          continue;
        }
        const it = entry.item;
        titles.push({
          key: `item:${it.id}`,
          group: 'Titles',
          title: it.title,
          detail: withKind(it.kind === 'movie' ? 'Movie' : undefined, libraryName(it.library_id), [
            it.year ? String(it.year) : undefined,
            it.duration_ms > 0 ? formatDuration(it.duration_ms) : undefined,
          ]),
          thumb: { urls: thumbUrls(it.poster_url), shape: 'poster' },
          run: close(() => onSelectItem(it)),
        });
      }
      out.push(...titles.slice(0, MAX_TITLES));

      const episodes = results.items.filter((it) => it.kind === 'episode').slice(0, MAX_EPISODES);
      for (const ep of episodes) {
        const code = formatEpisodeCode(ep) || undefined;
        out.push({
          key: `item:${ep.id}`,
          group: 'Episodes',
          title: ep.title,
          detail: [ep.series_title, code].filter(Boolean).join(' · '),
          thumb: { urls: thumbUrls(ep.backdrop_url, ep.poster_url), shape: 'still' },
          run: close(() => onSelectItem(ep)),
        });
      }

      if (collectionsEnabled && onSelectCollection && results.collections.length > 0) {
        for (const col of results.collections.slice(0, 4)) {
          out.push({
            key: `collection:${col.id}`,
            group: 'Collections',
            title: col.name,
            detail: `${col.item_count} ${col.item_count === 1 ? 'title' : 'titles'}`,
            thumb: { urls: thumbUrls(col.poster_url), shape: 'poster' },
            run: close(() => onSelectCollection(col.id)),
          });
        }
      }
    }

    const needle = q.toLowerCase();
    for (const c of commands) {
      if (needle && !`${c.label} ${c.detail ?? ''} ${c.keywords ?? ''}`.toLowerCase().includes(needle)) continue;
      out.push({
        key: `cmd:${c.id}`,
        group: 'Go to',
        title: c.label,
        detail: c.detail,
        tag: c.tag,
        icon: c.icon,
        run: close(c.run),
      });
    }

    if (q !== '') {
      if (activeLibrary) {
        out.push({
          key: 'all:library',
          group: 'Search',
          title: `Show all results in ${activeLibrary.name}`,
          detail: `“${q}”`,
          icon: <Search className="w-4 h-4" aria-hidden="true" />,
          run: close(() => onShowAllResults(q, activeLibrary.id)),
        });
      }
      out.push({
        key: 'all:everywhere',
        group: 'Search',
        title: activeLibrary ? 'Show all results everywhere' : 'Show all results',
        detail: `“${q}”`,
        icon: <Search className="w-4 h-4" aria-hidden="true" />,
        run: close(() => onShowAllResults(q, null)),
      });
    }
    return out;
  }, [q, results, commands, activeLibrary, collectionsEnabled, libraryName, onClose, onSelectCollection, onSelectItem, onSelectSeries, onShowAllResults]);

  // Keep the highlight on the first row whenever the list changes under it.
  useEffect(() => setActive(0), [q, results]);

  useEffect(() => {
    listRef.current
      ?.querySelector<HTMLElement>(`[data-row="${active}"]`)
      ?.scrollIntoView({ block: 'nearest' });
  }, [active]);

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      onClose();
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      setActive((i) => (rows.length ? (i + 1) % rows.length : 0));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActive((i) => (rows.length ? (i - 1 + rows.length) % rows.length : 0));
    } else if (e.key === 'Enter') {
      e.preventDefault();
      rows[active]?.run();
    }
  };

  const isSearching = loading || (q !== '' && results.q !== q);
  const hasDirectMatches = rows.some((r) => r.group !== 'Search');
  const activeRowId = rows[active] ? `palette-row-${active}` : undefined;
  let lastGroup = '';

  return (
    <div className="fixed inset-0 z-[70]" onKeyDown={onKeyDown}>
      <div className="absolute inset-0 bg-black/60 backdrop-blur-sm" aria-hidden="true" onClick={onClose} />
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-label="Search and go to"
        className="absolute inset-0 sm:inset-auto sm:left-1/2 sm:top-[12vh] sm:-translate-x-1/2 sm:w-[min(680px,calc(100vw-2rem))] flex flex-col sm:max-h-[72vh] bg-surface sm:rounded-[24px] sm:border border-tone/12 shadow-[0_28px_60px_-18px_rgba(0,0,0,0.55)] overflow-hidden focus:outline-none"
      >
        <div className="shrink-0 flex items-center gap-3 h-15 px-4 sm:px-5 border-b border-tone/[0.08] pt-[env(safe-area-inset-top)] sm:pt-0 box-content sm:box-border">
          <Search className="w-[18px] h-[18px] text-ink-secondary shrink-0" aria-hidden="true" />
          <input
            ref={inputRef}
            type="text"
            role="combobox"
            aria-expanded="true"
            aria-controls="palette-list"
            aria-activedescendant={activeRowId}
            aria-autocomplete="list"
            aria-label="Search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search titles, episodes, settings…"
            autoComplete="off"
            spellCheck={false}
            className="flex-1 min-w-0 h-full bg-transparent text-base sm:text-[17px] text-ink placeholder:text-ink-secondary focus:outline-none"
          />
          {isSearching && (
            <span
              className="w-4 h-4 rounded-full border-2 border-tone/20 border-t-tone/70 motion-safe:animate-spin shrink-0"
              aria-label="Searching"
            />
          )}
          <button
            type="button"
            onClick={onClose}
            className="shrink-0 text-xs font-medium h-11 px-4 rounded-full bg-tone/[0.08] hover:bg-tone/[0.14] text-ink-secondary hover:text-ink transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
          >
            <span className="hidden sm:inline">Esc</span>
            <span className="sm:hidden">Cancel</span>
          </button>
        </div>

        <div ref={listRef} id="palette-list" role="listbox" aria-label="Results" className="flex-1 min-h-0 overflow-y-auto p-2 pb-[max(0.75rem,env(safe-area-inset-bottom))] sm:pb-2">
          {q !== '' && !isSearching && !hasDirectMatches && (
            <div role="status" className="px-3 py-6 text-center text-sm text-ink-secondary">
              Nothing found for “{q}”.
            </div>
          )}
          {rows.length === 0 && (
            <div className="px-3 py-10 text-center text-sm text-ink-secondary">
              {isSearching ? 'Searching…' : 'Nothing matches.'}
            </div>
          )}
          {rows.map((row, i) => {
            const header =
              row.group !== lastGroup ? (
                <div
                  role="presentation"
                  className="px-3 pt-3 pb-1.5 text-[11px] font-semibold uppercase tracking-[0.06em] text-ink-secondary"
                >
                  {row.group}
                </div>
              ) : null;
            lastGroup = row.group;
            const selected = i === active;
            return (
              <div key={row.key}>
                {header}
                <div
                  id={`palette-row-${i}`}
                  data-row={i}
                  role="option"
                  aria-selected={selected}
                  onMouseMove={() => !selected && setActive(i)}
                  onClick={row.run}
                  className={`flex items-center gap-3.5 min-h-[52px] px-3 py-1.5 rounded-xl cursor-pointer transition-colors ${
                    selected ? 'bg-tone/[0.09]' : ''
                  }`}
                >
                  <RowLead row={row} />
                  <span className="flex flex-col min-w-0">
                    <span className="text-sm font-medium text-ink truncate">{row.title}</span>
                    {row.detail && <span className="text-xs text-ink-secondary truncate tabular-nums">{row.detail}</span>}
                  </span>
                  {row.tag && <span className="ml-auto shrink-0 text-xs text-ink-secondary">{row.tag}</span>}
                  {selected && !row.tag && (
                    <ArrowRight className="ml-auto shrink-0 w-4 h-4 text-ink-secondary" aria-hidden="true" />
                  )}
                </div>
              </div>
            );
          })}
        </div>

        <div className="shrink-0 hidden sm:flex items-center gap-4 h-10 px-5 border-t border-tone/[0.08] text-xs text-ink-secondary">
          <span>↑ ↓ to move</span>
          <span>↵ to open</span>
        </div>
      </div>
    </div>
  );
}

function RowLead({ row }: { row: Row }) {
  const urls = row.thumb?.urls ?? [];
  const urlsKey = urls.join('|');
  const [idx, setIdx] = useState(0);

  useEffect(() => {
    setIdx(0);
  }, [urlsKey]);

  if (row.thumb) {
    const size = row.thumb.shape === 'poster' ? 'w-[27px] h-10' : 'w-[71px] h-10';
    const src = urls[idx];
    return (
      <span className={`${size} shrink-0 rounded-md bg-elevated overflow-hidden block`} aria-hidden="true">
        {src && (
          <FadeInImg
            key={src}
            src={src}
            alt=""
            loading="lazy"
            decoding="async"
            onError={() => setIdx((i) => i + 1)}
            className="w-full h-full object-cover"
          />
        )}
      </span>
    );
  }
  return (
    <span className="w-10 h-10 shrink-0 rounded-xl bg-elevated grid place-items-center text-ink-secondary">
      {row.icon}
    </span>
  );
}
