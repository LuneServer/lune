import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Check, Loader2, Lock, Search, Star, X } from 'lucide-react';
import { api, type MetadataSearchResult } from '../lib/api';
import { useBodyScrollLock } from '../lib/useBodyScrollLock';
import { LuneMark } from './LuneMark';

interface Props {
  kind: 'movie' | 'tv';
  heading: string;
  subtitle?: string;
  initialQuery: string;
  initialYear?: number;
  currentTMDBID?: string;
  /** Fields an admin locked; a re-match keeps their values, so say so. */
  lockedFields?: readonly string[];
  onSelectCandidate: (candidate: MetadataSearchResult) => Promise<void>;
  onClose: () => void;
}

export function IdentifyModal({
  kind,
  heading,
  subtitle,
  initialQuery,
  initialYear,
  currentTMDBID,
  lockedFields,
  onSelectCandidate,
  onClose,
}: Props) {
  useBodyScrollLock(true);
  const [query, setQuery] = useState(initialQuery);
  const [year, setYear] = useState('');
  const [results, setResults] = useState<MetadataSearchResult[]>([]);
  const [configured, setConfigured] = useState(true);
  const [searching, setSearching] = useState(false);
  const [applyingID, setApplyingID] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [hasSearched, setHasSearched] = useState(false);

  useEffect(() => {
    const prev = document.activeElement as HTMLElement | null;
    return () => {
      prev?.focus?.();
    };
  }, []);

  const runSearch = useCallback(
    async (qText: string, yText: string) => {
      const trimmed = qText.trim();
      if (!trimmed) return;
      setSearching(true);
      setError('');
      try {
        const parsedYear = yText.trim() ? Number(yText.trim()) : undefined;
        const res = await api.searchMetadata({
          kind,
          q: trimmed,
          year: parsedYear && !Number.isNaN(parsedYear) ? parsedYear : undefined,
        });
        setConfigured(res.configured);
        setResults(res.results);
        setHasSearched(true);
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Metadata search failed');
      } finally {
        setSearching(false);
      }
    },
    [kind],
  );

  // Auto-search on open so candidates appear immediately with zero extra click.
  useEffect(() => {
    if (initialQuery.trim()) {
      runSearch(initialQuery, '');
    }
  }, [initialQuery, runSearch]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !applyingID) onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [applyingID, onClose]);

  function handleSearchSubmit(e: FormEvent) {
    e.preventDefault();
    runSearch(query, year);
  }

  async function handlePick(candidate: MetadataSearchResult) {
    if (applyingID) return;
    setApplyingID(candidate.tmdb_id);
    setError('');
    try {
      await onSelectCandidate(candidate);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to apply selected match');
      setApplyingID(null);
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 bg-black/55 backdrop-blur-md flex items-center justify-center p-3 sm:p-6 overscroll-contain"
      onClick={() => {
        if (!applyingID) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="identify-title"
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-2xl max-h-[90dvh] flex flex-col rounded-[24px] bg-surface border border-tone/12 shadow-[0_28px_60px_-18px_rgba(0,0,0,0.55)] overflow-hidden"
      >
        {/* Header */}
        <header className="px-5 sm:px-6 pt-5 pb-4 border-b border-tone/[0.08] flex items-start justify-between gap-4 shrink-0">
          <div className="min-w-0">
            <h2 id="identify-title" className="text-lg font-semibold tracking-[-0.02em] text-ink">
              Identify &amp; re-match
            </h2>
            <p className="text-sm text-ink-secondary truncate mt-0.5">
              {heading}
            </p>
          </div>
          <button
            type="button"
            disabled={Boolean(applyingID)}
            onClick={onClose}
            aria-label="Close Identify dialog"
            className="w-11 h-11 -mr-2 -mt-1.5 shrink-0 rounded-full grid place-items-center text-ink-secondary hover:text-ink hover:bg-tone/[0.08] transition-colors cursor-pointer disabled:opacity-40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
          >
            <X className="w-5 h-5" aria-hidden="true" />
          </button>
        </header>

        {subtitle && (
          <p className="px-5 sm:px-6 pt-4 -mb-1.5 text-xs text-ink-secondary leading-relaxed">{subtitle}</p>
        )}
        {/* Search Bar */}
        <form
          onSubmit={handleSearchSubmit}
          className="px-5 sm:px-6 py-4 border-b border-tone/[0.08] flex flex-col sm:flex-row gap-2.5 shrink-0"
        >
          <div className="relative flex-1">
            <Search
              className="w-4 h-4 text-ink-secondary absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none"
              aria-hidden="true"
            />
            <input
              type="text"
              autoFocus
              aria-label={kind === 'tv' ? 'TV or anime title' : 'Movie title'}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={kind === 'tv' ? 'Search TV or anime title…' : 'Search movie title…'}
              className="w-full h-11 rounded-xl bg-canvas border border-tone/12 pl-10 pr-3.5 text-base sm:text-sm text-ink placeholder:text-ink-secondary focus:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
            />
          </div>
          <input
            type="number"
            aria-label="Release year (optional)"
            value={year}
            onChange={(e) => setYear(e.target.value)}
            placeholder={initialYear ? String(initialYear) : "Year"}
            className="w-full sm:w-28 h-11 rounded-xl bg-canvas border border-tone/12 px-3.5 text-base sm:text-sm tabular-nums text-ink placeholder:text-ink-secondary focus:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
          />
          <button
            type="submit"
            disabled={searching || Boolean(applyingID) || !query.trim()}
            className="inline-flex items-center justify-center gap-2 h-11 px-5 rounded-full bg-accent hover:bg-accent-hover disabled:opacity-50 text-on-accent font-semibold text-sm transition-colors cursor-pointer shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55 focus-visible:ring-offset-2 focus-visible:ring-offset-surface"
          >
            {searching ? (
              <Loader2 className="w-4 h-4 motion-safe:animate-spin" aria-hidden="true" />
            ) : (
              <Search className="w-4 h-4" aria-hidden="true" />
            )}
            Search
          </button>
        </form>

        {/* Results */}
        <div className="flex-1 min-h-0 overflow-y-auto overscroll-contain p-5 sm:p-6 space-y-3">
          {lockedFields && lockedFields.length > 0 && (
            <div className="flex items-start gap-2.5 rounded-2xl bg-canvas border border-tone/[0.08] px-4 py-3 text-xs text-ink-secondary leading-relaxed">
              <Lock className="w-4 h-4 mt-0.5 shrink-0 text-ink-secondary" aria-hidden="true" />
              <span>
                Locked fields keep their values when you re-match:{' '}
                <span className="text-ink font-medium">{lockedFields.map((f) => f.replace(/_/g, ' ')).join(', ')}</span>.
              </span>
            </div>
          )}
          {error && (
            <div role="alert" className="rounded-xl bg-danger/10 border border-danger/30 px-4 py-3 text-sm text-danger">
              {error}
            </div>
          )}

          {!configured ? (
            <div className="py-10 text-center space-y-1.5">
              <div className="text-sm font-semibold text-ink">TMDB isn&apos;t set up</div>
              <p className="text-xs text-ink-secondary max-w-md mx-auto leading-relaxed">
                Set <span className="font-mono text-ink">LUNE_TMDB_API_KEY</span> or{' '}
                <span className="font-mono text-ink">LUNE_TMDB_BASE_URL</span> to search and identify titles visually.
              </p>
            </div>
          ) : searching && results.length === 0 ? (
            <div className="py-12 flex items-center justify-center gap-2 text-sm text-ink-secondary">
              <Loader2 className="w-4 h-4 motion-safe:animate-spin" aria-hidden="true" />
              Searching TMDB…
            </div>
          ) : hasSearched && results.length === 0 ? (
            <div className="py-12 text-center text-sm text-ink-secondary">
              No matching {kind === 'tv' ? 'series' : 'movies'} found on TMDB. Try a shorter or original title.
            </div>
          ) : (
            results.map((cand) => {
              const isCurrent = Boolean(currentTMDBID && cand.tmdb_id === currentTMDBID);
              const isApplying = applyingID === cand.tmdb_id;
              return (
                <button
                  key={cand.tmdb_id}
                  type="button"
                  disabled={Boolean(applyingID)}
                  onClick={() => handlePick(cand)}
                  className={`group w-full text-left rounded-2xl p-3.5 border transition-colors flex gap-3.5 items-start cursor-pointer disabled:cursor-wait focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55 ${
                    isCurrent
                      ? 'bg-tone/[0.06] border-tone/30 hover:border-tone/45'
                      : 'bg-canvas hover:bg-tone/[0.04] border-tone/[0.08] hover:border-tone/25'
                  }`}
                >
                  {/* Candidate Poster */}
                  <div className="w-14 sm:w-16 shrink-0 aspect-[2/3] rounded-xl overflow-hidden bg-surface border border-tone/[0.08] grid place-items-center">
                    {cand.poster_url ? (
                      <img
                        src={cand.poster_url}
                        alt=""
                        loading="lazy"
                        className="w-full h-full object-cover"
                      />
                    ) : (
                      <LuneMark alt="" className="w-6 h-6 opacity-30" />
                    )}
                  </div>

                  {/* Candidate Details */}
                  <div className="flex-1 min-w-0 space-y-1">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="text-sm font-semibold text-ink truncate group-hover:underline">
                          {cand.title}
                        </div>
                        {cand.original_title && (
                          <div className="text-xs text-ink-secondary truncate">{cand.original_title}</div>
                        )}
                      </div>

                      <div className="shrink-0 flex items-center gap-1.5">
                        {isCurrent && (
                          <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-tone/12 text-ink text-xs font-semibold">
                            <Check className="w-3 h-3" aria-hidden="true" />
                            Current
                          </span>
                        )}
                        {isApplying ? (
                          <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-accent text-on-accent text-xs font-semibold">
                            <Loader2 className="w-3.5 h-3.5 motion-safe:animate-spin" aria-hidden="true" />
                            Applying…
                          </span>
                        ) : (
                          <span className="px-3 py-1 rounded-full bg-tone/[0.08] group-hover:bg-accent text-ink group-hover:text-on-accent text-xs font-semibold transition-colors">
                            Select
                          </span>
                        )}
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-2 text-xs tabular-nums text-ink-secondary">
                      {cand.year && <span>{cand.year}</span>}
                      {cand.rating && cand.rating > 0 ? (
                        <span className="inline-flex items-center gap-0.5 text-ink">
                          <Star className="w-3 h-3 fill-current text-warning" aria-hidden="true" />
                          {cand.rating.toFixed(1)}
                        </span>
                      ) : null}
                      <span>TMDB #{cand.tmdb_id}</span>
                    </div>

                    {cand.overview && (
                      <p className="text-xs text-ink-secondary leading-relaxed line-clamp-2 pt-0.5">
                        {cand.overview}
                      </p>
                    )}
                  </div>
                </button>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
}
