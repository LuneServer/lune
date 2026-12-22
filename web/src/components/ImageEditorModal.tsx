import { useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import { Check, ChevronDown, ImageOff, Loader2, Lock, RotateCcw, Star, Upload, X } from 'lucide-react';
import type { ImageCandidate, ImageLockField, ImageOptions } from '../lib/api';
import { formatServerError, technicalDetails } from '../lib/errorMessage';
import { TechnicalDetails } from './TechnicalDetails';
import { useDialogFocus } from '../lib/useDialogFocus';

interface Props {
  heading: string;
  subtitle?: string;
  posterURL?: string;
  backdropURL?: string;
  locked: { poster: boolean; backdrop: boolean };
  loadOptions: () => Promise<ImageOptions>;
  /** Each action applies at once and resolves once the page shows the new image. */
  onChoose: (kind: ImageLockField, candidate: ImageCandidate) => Promise<void>;
  onUpload: (kind: ImageLockField, file: File) => Promise<void>;
  onReset: (kind: ImageLockField) => Promise<void>;
  onClose: () => void;
}

const KINDS: { kind: ImageLockField; label: string }[] = [
  { kind: 'poster', label: 'Poster' },
  { kind: 'backdrop', label: 'Backdrop' },
];

const ACCEPT = 'image/jpeg,image/png,image/webp';
const MAX_UPLOAD_BYTES = 10 * 1024 * 1024;

function languageLabel(code?: string): string {
  if (!code) return 'No text';
  try {
    return new Intl.DisplayNames(undefined, { type: 'language' }).of(code) ?? code.toUpperCase();
  } catch {
    return code.toUpperCase();
  }
}

/**
 * Admin image editor: pick a TMDB poster/backdrop, upload one, or reset to automatic. Every
 * choice is applied straight away and locked, so scans keep it.
 */
export function ImageEditorModal({
  heading,
  subtitle,
  posterURL,
  backdropURL,
  locked,
  loadOptions,
  onChoose,
  onUpload,
  onReset,
  onClose,
}: Props) {
  const panelRef = useRef<HTMLDivElement>(null);
  const [kind, setKind] = useState<ImageLockField>('poster');
  const [options, setOptions] = useState<ImageOptions | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [details, setDetails] = useState('');
  const [language, setLanguage] = useState<string>('all');
  const fileRef = useRef<HTMLInputElement>(null);
  const loadRef = useRef(loadOptions);
  const tablistRef = useRef<HTMLDivElement>(null);

  useDialogFocus(panelRef, {
    onClose,
    closeOnEscape: !busy,
  });

  useEffect(() => {
    let active = true;
    loadRef
      .current()
      .then((o) => active && setOptions(o))
      .catch((err) => {
        if (!active) return;
        setError(formatServerError(err, 'Couldn’t load images from TMDB. Try again.'));
        setDetails(technicalDetails(err));
      })
      .finally(() => active && setLoading(false));
    return () => {
      active = false;
    };
  }, []);

  const candidates = useMemo(
    () => (options?.candidates ?? []).filter((c) => c.kind === kind),
    [options, kind],
  );
  const languages = useMemo(() => {
    const set = new Set(candidates.map((c) => c.language ?? ''));
    return Array.from(set).sort((a, b) => (a === '' ? -1 : b === '' ? 1 : a.localeCompare(b)));
  }, [candidates]);
  const shown = language === 'all' ? candidates : candidates.filter((c) => (c.language ?? '') === language);

  async function run(key: string, action: () => Promise<void>) {
    if (busy) return;
    setBusy(key);
    setError('');
    setDetails('');
    try {
      await action();
    } catch (err) {
      setError(formatServerError(err, 'Couldn’t change the image. Try again.'));
      setDetails(technicalDetails(err));
    } finally {
      setBusy(null);
    }
  }

  function handleFile(file: File | undefined) {
    if (!file) return;
    if (!ACCEPT.split(',').includes(file.type)) {
      setError('Upload a JPEG, PNG or WebP image.');
      return;
    }
    if (file.size > MAX_UPLOAD_BYTES) {
      setError('Images are limited to 10 MB.');
      return;
    }
    run('upload', () => onUpload(kind, file));
  }

  function handleTabKeyDown(idx: number, e: ReactKeyboardEvent<HTMLButtonElement>) {
    let nextIdx: number | null = null;
    if (e.key === 'ArrowRight' || e.key === 'ArrowDown') nextIdx = (idx + 1) % KINDS.length;
    else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') nextIdx = (idx - 1 + KINDS.length) % KINDS.length;
    else if (e.key === 'Home') nextIdx = 0;
    else if (e.key === 'End') nextIdx = KINDS.length - 1;
    if (nextIdx !== null) {
      e.preventDefault();
      setKind(KINDS[nextIdx].kind);
      setLanguage('all');
      const tabs = tablistRef.current?.querySelectorAll<HTMLButtonElement>('[role="tab"]');
      tabs?.[nextIdx]?.focus();
    }
  }

  const currentURL = kind === 'poster' ? posterURL : backdropURL;
  const isLocked = locked[kind];
  const aspect = kind === 'poster' ? 'aspect-[2/3]' : 'aspect-video';

  return (
    <div
      className="fixed inset-0 z-50 bg-black/55 backdrop-blur-md flex items-center justify-center p-3 sm:p-6 overscroll-contain"
      onClick={() => {
        if (!busy) onClose();
      }}
    >
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="image-editor-title"
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-4xl max-h-[90dvh] flex flex-col rounded-[24px] bg-surface border border-tone/12 shadow-[0_28px_60px_-18px_rgba(0,0,0,0.55)] overflow-hidden focus:outline-none"
      >
        <header className="px-5 sm:px-6 pt-5 pb-4 border-b border-tone/[0.08] flex items-start justify-between gap-4 shrink-0">
          <div className="min-w-0">
            <h2 id="image-editor-title" className="text-lg font-semibold tracking-[-0.02em] text-ink">
              Edit images
            </h2>
            <p className="text-sm text-ink-secondary truncate mt-0.5">
              {heading}
              {subtitle ? ` · ${subtitle}` : ''}
            </p>
          </div>
          <button
            type="button"
            disabled={Boolean(busy)}
            onClick={onClose}
            aria-label="Close image editor"
            className="w-11 h-11 -mr-2 -mt-1.5 shrink-0 rounded-full grid place-items-center text-ink-secondary hover:text-ink hover:bg-tone/[0.08] transition-colors cursor-pointer disabled:opacity-40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
          >
            <X className="w-5 h-5" aria-hidden="true" />
          </button>
        </header>

        <div
          ref={tablistRef}
          className="px-5 sm:px-6 pt-4 flex items-center gap-2 shrink-0"
          role="tablist"
          aria-label="Image type"
        >
          {KINDS.map((k, idx) => {
            const active = kind === k.kind;
            return (
              <button
                key={k.kind}
                id={`image-tab-${k.kind}`}
                type="button"
                role="tab"
                aria-selected={active}
                aria-controls="image-panel"
                tabIndex={active ? 0 : -1}
                disabled={Boolean(busy)}
                onClick={() => {
                  setKind(k.kind);
                  setLanguage('all');
                }}
                onKeyDown={(e) => handleTabKeyDown(idx, e)}
                className={`inline-flex items-center gap-1.5 h-11 px-4 rounded-full text-sm font-semibold border transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55 ${
                  active
                    ? 'bg-tone/12 border-tone/35 text-ink'
                    : 'bg-canvas border-tone/10 text-ink-secondary hover:text-ink hover:border-tone/25'
                }`}
              >
                {k.label}
                {locked[k.kind] && <Lock className="w-3.5 h-3.5" aria-label="kept" />}
              </button>
            );
          })}
        </div>

        <div
          id="image-panel"
          role="tabpanel"
          aria-labelledby={`image-tab-${kind}`}
          className="flex-1 min-h-0 overflow-y-auto overscroll-contain px-5 sm:px-6 py-5 space-y-6"
        >
          {error && (
            <div role="alert" className="rounded-xl bg-danger/10 border border-danger/30 px-4 py-3 text-sm text-danger">
              {error}
              <TechnicalDetails text={details} className="mt-1" />
            </div>
          )}

          {/* Current image and actions */}
          <div className="rounded-2xl bg-canvas border border-tone/[0.08] p-4 flex flex-col sm:flex-row gap-4 sm:items-end">
            <div
              className={`${aspect} ${kind === 'poster' ? 'w-32' : 'w-64 max-w-full'} shrink-0 rounded-xl overflow-hidden bg-surface border border-tone/[0.08] grid place-items-center`}
            >
              {currentURL ? (
                <img src={currentURL} alt={`Current ${kind}`} className="w-full h-full object-cover" />
              ) : (
                <ImageOff className="w-6 h-6 text-ink-secondary" aria-label={`No ${kind}`} />
              )}
            </div>
            <div className="space-y-3">
              <p className="text-sm text-ink-secondary max-w-md leading-relaxed">
                {isLocked
                  ? `This ${kind} is kept: Lune leaves it as it is.`
                  : `This ${kind} comes from the files or TMDB and can change when Lune next looks this up. Choosing one keeps it.`}
              </p>
              <div className="flex flex-wrap items-center gap-2.5">
                <input
                  ref={fileRef}
                  type="file"
                  accept={ACCEPT}
                  className="hidden"
                  onChange={(e) => {
                    handleFile(e.target.files?.[0]);
                    e.target.value = '';
                  }}
                />
                <button
                  type="button"
                  disabled={Boolean(busy)}
                  onClick={() => fileRef.current?.click()}
                  className="inline-flex items-center gap-2 h-11 px-5 rounded-full bg-accent hover:bg-accent-hover disabled:opacity-50 text-on-accent font-semibold text-sm transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55 focus-visible:ring-offset-2 focus-visible:ring-offset-canvas"
                >
                  {busy === 'upload' ? (
                    <Loader2 className="w-4 h-4 motion-safe:animate-spin" aria-hidden="true" />
                  ) : (
                    <Upload className="w-4 h-4" aria-hidden="true" />
                  )}
                  Upload {kind}
                </button>
                {isLocked && (
                  <button
                    type="button"
                    disabled={Boolean(busy)}
                    onClick={() => run('reset', () => onReset(kind))}
                    className="inline-flex items-center gap-2 h-11 px-4 rounded-full bg-tone/[0.08] hover:bg-tone/[0.14] text-sm font-semibold text-ink transition-colors cursor-pointer disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
                  >
                    {busy === 'reset' ? (
                      <Loader2 className="w-4 h-4 motion-safe:animate-spin" aria-hidden="true" />
                    ) : (
                      <RotateCcw className="w-4 h-4" aria-hidden="true" />
                    )}
                    Reset to automatic
                  </button>
                )}
              </div>
            </div>
          </div>

          {/* TMDB candidates */}
          <div className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="px-1 text-[11px] font-semibold uppercase tracking-[0.06em] text-ink-secondary">
                From TMDB
              </h3>
              {languages.length > 1 && (
                <div className="relative">
                  <select
                    aria-label="Filter by language"
                    value={language}
                    onChange={(e) => setLanguage(e.target.value)}
                    className="appearance-none h-11 rounded-xl bg-canvas border border-tone/12 pl-3.5 pr-10 text-base sm:text-sm text-ink focus:outline-none focus-visible:ring-2 focus-visible:ring-tone/55 cursor-pointer"
                  >
                    <option value="all">All languages ({candidates.length})</option>
                    {languages.map((l) => (
                      <option key={l || 'none'} value={l}>
                        {languageLabel(l)}
                      </option>
                    ))}
                  </select>
                  <ChevronDown
                    className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 w-4 h-4 text-ink-secondary"
                    aria-hidden="true"
                  />
                </div>
              )}
            </div>
            {loading ? (
              <div className="py-10 flex items-center justify-center gap-2 text-sm text-ink-secondary">
                <Loader2 className="w-4 h-4 motion-safe:animate-spin" aria-hidden="true" />
                Loading TMDB images…
              </div>
            ) : !options?.configured ? (
              <p className="py-6 text-center text-sm text-ink-secondary">
                TMDB isn&apos;t configured, so there&apos;s nothing to choose from. You can still upload an image.
              </p>
            ) : !options.tmdb_id ? (
              <p className="py-6 text-center text-sm text-ink-secondary">
                This title has no TMDB match. Use Re-Match first, or upload an image.
              </p>
            ) : shown.length === 0 ? (
              <p className="py-6 text-center text-sm text-ink-secondary">TMDB has no {kind}s for this title.</p>
            ) : (
              <div
                className={`grid gap-3 ${
                  kind === 'poster' ? 'grid-cols-2 sm:grid-cols-4 md:grid-cols-5' : 'grid-cols-1 sm:grid-cols-3'
                }`}
              >
                {shown.map((c) => (
                  <button
                    key={c.file_path}
                    type="button"
                    disabled={Boolean(busy)}
                    onClick={() => run(c.file_path, () => onChoose(kind, c))}
                    title={`Use this ${kind}`}
                    className="group text-left rounded-2xl overflow-hidden border border-tone/[0.08] hover:border-tone/30 bg-canvas transition-colors cursor-pointer disabled:cursor-wait focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
                  >
                    <div className={`${aspect} relative bg-surface`}>
                      <img src={c.preview_url} alt="" loading="lazy" className="w-full h-full object-cover" />
                      {busy === c.file_path && (
                        <div className="absolute inset-0 bg-black/50 grid place-items-center">
                          <Loader2 className="w-5 h-5 motion-safe:animate-spin text-white" aria-hidden="true" />
                        </div>
                      )}
                      <div className="absolute inset-x-0 bottom-0 p-2 opacity-0 group-hover:opacity-100 group-focus-visible:opacity-100 transition-opacity">
                        <span className="inline-flex items-center gap-1 rounded-full bg-black/75 text-white text-xs font-semibold px-2.5 py-1">
                          <Check className="w-3 h-3" aria-hidden="true" />
                          Use
                        </span>
                      </div>
                    </div>
                    <div className="px-2.5 py-2 flex items-center justify-between gap-1 text-[11px] tabular-nums text-ink-secondary">
                      <span className="truncate">{languageLabel(c.language)}</span>
                      <span className="shrink-0 inline-flex items-center gap-1">
                        {c.width}×{c.height}
                        {c.vote_count > 0 && (
                          <span className="inline-flex items-center gap-0.5 text-ink">
                            <Star className="w-2.5 h-2.5 fill-current text-warning" aria-hidden="true" />
                            {c.vote_average.toFixed(1)}
                          </span>
                        )}
                      </span>
                    </div>
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
