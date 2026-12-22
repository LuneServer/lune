import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { Check, Loader2, Lock, Search, Star, X } from 'lucide-react';
import { api, type MetadataSearchResult } from '../lib/api';
import { formatServerError, technicalDetails } from '../lib/errorMessage';
import { TechnicalDetails } from './TechnicalDetails';
import { joinLabels } from '../lib/keptFields';
import { useDialogFocus } from '../lib/useDialogFocus';
import { FORM_SECONDARY, FormError } from './FormField';
import { LuneMark } from './LuneMark';

interface Props {
  kind: 'movie' | 'tv';
  heading: string;
  /** What is being asked, such as "Which film is this file?" */
  question: string;
  /** The file being matched, so it can be told from another with the same title. */
  fileName?: string;
  initialQuery: string;
  currentTMDBID?: string;
  /** Fields an admin set themselves; a new match leaves them alone, so say so. */
  lockedFields?: readonly string[];
  onSelectCandidate: (candidate: MetadataSearchResult) => Promise<void>;
  onClose: () => void;
}

const FIELD_NAMES: Record<string, string> = { content_rating: 'age rating', rating: 'score', sort_title: 'title for sorting' };

const PILL_FIELD =
  'h-12 rounded-full bg-canvas border border-tone/12 text-base text-ink placeholder:text-ink-muted focus:outline-none focus-visible:ring-2 focus-visible:ring-tone/55';

/** Fix match: says which film or series on TMDB this really is, and takes its details and artwork. */
export function IdentifyModal({
  kind,
  heading,
  question,
  fileName,
  initialQuery,
  currentTMDBID,
  lockedFields,
  onSelectCandidate,
  onClose,
}: Props) {
  const panelRef = useRef<HTMLDivElement>(null);
  const queryInputRef = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState(initialQuery);
  const [year, setYear] = useState('');
  const [results, setResults] = useState<MetadataSearchResult[] | null>(null);
  const [configured, setConfigured] = useState(true);
  const [searching, setSearching] = useState(false);
  const [applyingID, setApplyingID] = useState<string | null>(null);
  const [error, setError] = useState('');
  /** The exact error behind `error`, when the server gave one. */
  const [details, setDetails] = useState('');
  const latestSearch = useRef(0);

  useDialogFocus(panelRef, {
    onClose,
    closeOnEscape: !applyingID,
    initialFocusRef: queryInputRef,
  });

  const runSearch = useCallback(
    async (qText: string, yText: string) => {
      const q = qText.trim();
      if (!q) return;
      const mine = ++latestSearch.current;
      setSearching(true);
      setError('');
      try {
        const res = await api.searchMetadata({ kind, q, year: Number(yText) || undefined });
        if (latestSearch.current !== mine) return;
        setConfigured(res.configured);
        setResults(res.results);
      } catch (err) {
        if (latestSearch.current !== mine) return;
        // Results from an earlier search would look like the answer to this one.
        setResults(null);
        setError(formatServerError(err, 'Couldn’t search. Try again.'));
        setDetails(technicalDetails(err));
      } finally {
        if (latestSearch.current === mine) setSearching(false);
      }
    },
    [kind],
  );

  // Search straight away, so the likely answers are there without another press.
  useEffect(() => {
    void runSearch(initialQuery, '');
    return () => {
      latestSearch.current += 1;
    };
  }, [initialQuery, runSearch]);

  function handleSearchSubmit(e: FormEvent) {
    e.preventDefault();
    if (!applyingID) void runSearch(query, year);
  }

  async function handlePick(candidate: MetadataSearchResult) {
    if (applyingID) return;
    setApplyingID(candidate.tmdb_id);
    setError('');
    try {
      await onSelectCandidate(candidate);
      onClose();
    } catch (err) {
      setError(formatServerError(err, 'Couldn’t change the match. Try again.'));
      setDetails(technicalDetails(err));
      setApplyingID(null);
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 bg-black/55 backdrop-blur-md flex items-center justify-center sm:p-6 overscroll-contain"
      onClick={() => {
        if (!applyingID) onClose();
      }}
    >
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="identify-title"
        aria-describedby="identify-question"
        onClick={(e) => e.stopPropagation()}
        className="w-full h-dvh sm:h-[min(760px,90dvh)] sm:max-w-[680px] flex flex-col sm:rounded-[24px] bg-surface sm:border border-tone/12 shadow-[0_28px_60px_-18px_rgba(0,0,0,0.55)] overflow-hidden focus:outline-none"
      >
        <header className="px-4 sm:px-6 pt-[max(1.25rem,env(safe-area-inset-top))] sm:pt-6 pb-4 flex items-center justify-between gap-4 shrink-0">
          <div className="min-w-0">
            <h2 id="identify-title" className="text-xl font-semibold tracking-[-0.02em] text-ink">
              Fix match
            </h2>
            <p id="identify-question" className="text-[13px] text-ink-secondary mt-0.5">
              {question}
            </p>
          </div>
          <button
            type="button"
            aria-disabled={Boolean(applyingID) || undefined}
            onClick={() => {
              if (!applyingID) onClose();
            }}
            aria-label="Close"
            className="w-11 h-11 -mr-2.5 shrink-0 rounded-full grid place-items-center text-ink-secondary hover:text-ink hover:bg-tone/[0.08] transition-colors cursor-pointer aria-disabled:opacity-40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
          >
            <X className="w-5 h-5" aria-hidden="true" />
          </button>
        </header>

        <div className="px-4 sm:px-6 shrink-0">
          <form role="search" onSubmit={handleSearchSubmit} className="flex gap-2">
            <div className="relative flex-1 min-w-0">
              <input
                ref={queryInputRef}
                type="text"
                enterKeyHint="search"
                autoComplete="off"
                aria-label={`${kind === 'tv' ? 'Series' : 'Film'} title, or a TMDB or IMDb number or link`}
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Title, or a TMDB or IMDb link"
                className={`${PILL_FIELD} w-full pl-5 pr-12`}
              />
              <button
                type="submit"
                aria-label="Search"
                className="absolute right-0.5 top-0.5 w-11 h-11 rounded-full grid place-items-center text-ink-secondary hover:text-ink transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
              >
                {searching ? (
                  <Loader2 className="w-[18px] h-[18px] motion-safe:animate-spin" aria-hidden="true" />
                ) : (
                  <Search className="w-[18px] h-[18px]" aria-hidden="true" />
                )}
              </button>
            </div>
            <input
              type="text"
              inputMode="numeric"
              autoComplete="off"
              aria-label="Year, if you know it"
              value={year}
              onChange={(e) => setYear(e.target.value.replace(/\D/g, '').slice(0, 4))}
              placeholder="Year"
              className={`${PILL_FIELD} w-[84px] shrink-0 px-5 tabular-nums`}
            />
          </form>
          <p className="mt-3.5 text-[13px] text-ink-secondary [overflow-wrap:anywhere]">{fileName || heading}</p>
          {lockedFields && lockedFields.length > 0 && (
            <p className="mt-1.5 flex items-start gap-1.5 text-[13px] text-ink-secondary leading-snug">
              <Lock className="w-3.5 h-3.5 mt-px shrink-0" aria-hidden="true" />
              <span>
                Stays as you set it: {joinLabels(lockedFields.map((f) => FIELD_NAMES[f] ?? f.replace(/_/g, ' ')))}.
              </span>
            </p>
          )}
          <FormError className="mt-3">{error}</FormError>
          {error && <TechnicalDetails text={details} className="mt-1.5 pl-7" />}
        </div>

        <div
          className="flex-1 min-h-0 overflow-y-auto overscroll-contain px-4 sm:px-6 pt-1 pb-[max(1rem,env(safe-area-inset-bottom))]"
          aria-busy={searching}
        >
          {!configured ? (
            <div className="py-10">
              <p className="text-[15px] font-semibold text-ink">Lune can’t look titles up yet</p>
              <p className="mt-1 text-sm text-ink-secondary leading-relaxed">
                It needs a TMDB key. Set <code className="font-mono text-ink">LUNE_TMDB_API_KEY</code> or{' '}
                <code className="font-mono text-ink">LUNE_TMDB_BASE_URL</code> on the server and restart it.
              </p>
            </div>
          ) : results === null ? (
            searching && <p className="py-10 text-sm text-ink-secondary">Searching…</p>
          ) : results.length === 0 ? (
            <p className="py-10 text-sm text-ink-secondary">
              No {kind === 'tv' ? 'series' : 'films'} found. Try fewer words, the original title, or a link from TMDB or IMDb.
            </p>
          ) : (
            <ul className={`divide-y divide-tone/[0.08] transition-opacity ${searching ? 'opacity-50' : ''}`}>
              {results.map((cand) => {
                const isCurrent = Boolean(currentTMDBID && cand.tmdb_id === currentTMDBID);
                const name = cand.year ? `${cand.title} (${cand.year})` : cand.title;
                return (
                  <li key={cand.tmdb_id} className="flex items-start gap-3.5 py-3.5">
                    <div className="w-14 shrink-0 aspect-[2/3] rounded-[9px] overflow-hidden bg-tone/[0.07] grid place-items-center">
                      {cand.poster_url ? (
                        <img src={cand.poster_url} alt="" loading="lazy" className="w-full h-full object-cover" />
                      ) : (
                        <LuneMark alt="" className="w-6 h-6 opacity-30" />
                      )}
                    </div>
                    <div className="flex-1 min-w-0">
                      <h3 className="text-base font-semibold leading-snug text-ink [overflow-wrap:anywhere]">
                        {cand.title}
                        {cand.year ? (
                          <span className="ml-1.5 text-sm font-normal text-ink-secondary tabular-nums">{cand.year}</span>
                        ) : null}
                      </h3>
                      {cand.original_title && cand.original_title !== cand.title && (
                        <p className="text-[13px] text-ink-secondary [overflow-wrap:anywhere]">{cand.original_title}</p>
                      )}
                      {cand.overview && (
                        <p className="mt-1 text-[13px] text-ink-secondary leading-snug line-clamp-2">{cand.overview}</p>
                      )}
                      <p className="mt-1 flex flex-wrap items-center gap-x-3 text-[13px] text-ink-secondary tabular-nums">
                        {cand.rating && cand.rating > 0 ? (
                          <span className="inline-flex items-center gap-1">
                            <Star className="w-3 h-3 fill-current text-warning" aria-hidden="true" />
                            <span className="sr-only">Score</span>
                            {cand.rating.toFixed(1)}
                          </span>
                        ) : null}
                        <a
                          href={`https://www.themoviedb.org/${kind}/${encodeURIComponent(cand.tmdb_id)}`}
                          target="_blank"
                          rel="noopener noreferrer"
                          aria-label={`${name} on TMDB, number ${cand.tmdb_id} (opens in a new tab)`}
                          className="inline-flex items-center min-h-8 pointer-coarse:min-h-11 underline underline-offset-2 decoration-tone/30 hover:text-ink rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
                        >
                          TMDB {cand.tmdb_id}
                        </a>
                      </p>
                      {isCurrent ? (
                        <p className="mt-1.5 flex items-center gap-2 text-sm font-medium text-ink">
                          <Check className="w-4 h-4" aria-hidden="true" />
                          The match now
                        </p>
                      ) : (
                        <button
                          type="button"
                          aria-disabled={Boolean(applyingID) || undefined}
                          onClick={() => void handlePick(cand)}
                          aria-label={applyingID === cand.tmdb_id ? undefined : `Use this one: ${name}`}
                          className={`${FORM_SECONDARY} mt-1.5 aria-disabled:opacity-60`}
                        >
                          {applyingID === cand.tmdb_id && (
                            <Loader2 className="w-4 h-4 motion-safe:animate-spin" aria-hidden="true" />
                          )}
                          {applyingID === cand.tmdb_id ? 'Changing…' : 'Use this one'}
                        </button>
                      )}
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </div>
    </div>
  );
}
