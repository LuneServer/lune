import { useEffect, useMemo, useRef, useState } from 'react';
import { Check, ImageOff, Loader2, Lock, RotateCcw, Star, Upload, X } from 'lucide-react';
import type { ImageCandidate, ImageLockField, ImageOptions } from '../lib/api';
import { useBodyScrollLock } from '../lib/useBodyScrollLock';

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
  useBodyScrollLock(true);
  const [kind, setKind] = useState<ImageLockField>('poster');
  const [options, setOptions] = useState<ImageOptions | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [language, setLanguage] = useState<string>('all');
  const fileRef = useRef<HTMLInputElement>(null);
  const loadRef = useRef(loadOptions);

  useEffect(() => {
    let active = true;
    loadRef
      .current()
      .then((o) => active && setOptions(o))
      .catch((err) => active && setError(err instanceof Error ? err.message : 'Failed to load TMDB images'))
      .finally(() => active && setLoading(false));
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !busy) onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [busy, onClose]);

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
    try {
      await action();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update image');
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

  const currentURL = kind === 'poster' ? posterURL : backdropURL;
  const isLocked = locked[kind];
  const aspect = kind === 'poster' ? 'aspect-[2/3]' : 'aspect-video';

  return (
    <div
      className="fixed inset-0 z-50 bg-black/55 backdrop-blur-md flex items-center justify-center p-4"
      onClick={() => {
        if (!busy) onClose();
      }}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-4xl max-h-[90dvh] flex flex-col rounded-2xl bg-surface/92 backdrop-blur-xl backdrop-saturate-150 border border-tone/12 shadow-2xl overflow-hidden"
      >
        <div className="px-4 sm:px-6 pt-4 sm:pt-5 pb-3.5 border-b border-tone/[0.08] flex items-start justify-between gap-4 shrink-0">
          <div className="min-w-0">
            <div className="text-[10px] font-semibold uppercase tracking-[0.12em] text-ink-muted">Edit Images</div>
            <h2 className="text-base font-semibold text-ink truncate mt-0.5">{heading}</h2>
            {subtitle && <p className="text-xs text-ink-secondary mt-0.5">{subtitle}</p>}
          </div>
          <button
            type="button"
            disabled={Boolean(busy)}
            onClick={onClose}
            aria-label="Close image editor"
            className="p-1.5 rounded-lg text-ink-secondary hover:text-ink hover:bg-elevated transition-colors cursor-pointer disabled:opacity-40"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="px-4 sm:px-6 pt-3 flex items-center gap-1.5 shrink-0" role="tablist" aria-label="Image type">
          {KINDS.map((k) => (
            <button
              key={k.kind}
              type="button"
              role="tab"
              aria-selected={kind === k.kind}
              disabled={Boolean(busy)}
              onClick={() => {
                setKind(k.kind);
                setLanguage('all');
              }}
              className={`inline-flex items-center gap-1.5 rounded-full px-3.5 py-1.5 text-xs font-semibold border transition-colors cursor-pointer ${
                kind === k.kind
                  ? 'bg-accent border-accent text-on-accent'
                  : 'border-tone/12 text-ink-secondary hover:text-ink hover:border-tone/30'
              }`}
            >
              {k.label}
              {locked[k.kind] && <Lock className="w-3 h-3" aria-label="locked" />}
            </button>
          ))}
        </div>

        <div className="flex-1 overflow-y-auto px-4 sm:px-6 py-4 space-y-5">
          {error && (
            <div role="alert" className="rounded-lg bg-danger/10 border border-danger/30 px-3.5 py-2.5 text-xs text-danger">
              {error}
            </div>
          )}

          {/* Current image and actions */}
          <div className="flex flex-col sm:flex-row gap-4 sm:items-end">
            <div
              className={`${aspect} ${kind === 'poster' ? 'w-32' : 'w-64'} shrink-0 rounded-xl overflow-hidden bg-canvas border border-tone/[0.08] flex items-center justify-center`}
            >
              {currentURL ? (
                <img src={currentURL} alt={`Current ${kind}`} className="w-full h-full object-cover" />
              ) : (
                <ImageOff className="w-6 h-6 text-ink-muted" aria-label={`No ${kind}`} />
              )}
            </div>
            <div className="space-y-2">
              <p className="text-xs text-ink-secondary max-w-sm">
                {isLocked
                  ? `This ${kind} is locked: library scans and refreshes keep it.`
                  : `This ${kind} comes from the files or TMDB and can change on the next refresh. Choosing one locks it.`}
              </p>
              <div className="flex flex-wrap items-center gap-2">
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
                  className="inline-flex items-center gap-1.5 rounded-lg bg-accent hover:bg-accent-hover disabled:opacity-50 text-on-accent font-semibold text-xs px-3.5 py-2 transition-colors cursor-pointer"
                >
                  {busy === 'upload' ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Upload className="w-3.5 h-3.5" />}
                  Upload {kind}
                </button>
                {isLocked && (
                  <button
                    type="button"
                    disabled={Boolean(busy)}
                    onClick={() => run('reset', () => onReset(kind))}
                    className="inline-flex items-center gap-1.5 rounded-lg px-3.5 py-2 text-xs font-semibold text-ink-secondary hover:text-ink hover:bg-elevated border border-tone/10 transition-colors cursor-pointer disabled:opacity-50"
                  >
                    {busy === 'reset' ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <RotateCcw className="w-3.5 h-3.5" />}
                    Reset to automatic
                  </button>
                )}
              </div>
            </div>
          </div>

          {/* TMDB candidates */}
          <div className="space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-xs font-semibold uppercase tracking-[0.12em] text-ink-muted">From TMDB</h3>
              {languages.length > 1 && (
                <select
                  aria-label="Filter by language"
                  value={language}
                  onChange={(e) => setLanguage(e.target.value)}
                  className="rounded-lg bg-canvas border border-hairline px-2.5 py-1.5 text-xs text-ink focus:outline-none focus:border-tone/50 cursor-pointer"
                >
                  <option value="all">All languages ({candidates.length})</option>
                  {languages.map((l) => (
                    <option key={l || 'none'} value={l}>
                      {languageLabel(l)}
                    </option>
                  ))}
                </select>
              )}
            </div>
            {loading ? (
              <div className="py-10 flex items-center justify-center gap-2 text-xs text-ink-secondary">
                <Loader2 className="w-4 h-4 animate-spin" />
                Loading TMDB images…
              </div>
            ) : !options?.configured ? (
              <p className="py-6 text-center text-xs text-ink-secondary">
                TMDB isn't configured, so there's nothing to choose from. You can still upload an image.
              </p>
            ) : !options.tmdb_id ? (
              <p className="py-6 text-center text-xs text-ink-secondary">
                This title has no TMDB match. Use Re-Match first, or upload an image.
              </p>
            ) : shown.length === 0 ? (
              <p className="py-6 text-center text-xs text-ink-secondary">TMDB has no {kind}s for this title.</p>
            ) : (
              <div
                className={`grid gap-3 ${
                  kind === 'poster' ? 'grid-cols-3 sm:grid-cols-5' : 'grid-cols-2 sm:grid-cols-3'
                }`}
              >
                {shown.map((c) => (
                  <button
                    key={c.file_path}
                    type="button"
                    disabled={Boolean(busy)}
                    onClick={() => run(c.file_path, () => onChoose(kind, c))}
                    title={`Use this ${kind}`}
                    className="group text-left rounded-xl overflow-hidden border border-tone/[0.08] hover:border-tone/30 bg-canvas transition-colors cursor-pointer disabled:cursor-wait"
                  >
                    <div className={`${aspect} relative bg-surface`}>
                      <img src={c.preview_url} alt="" loading="lazy" className="w-full h-full object-cover" />
                      {busy === c.file_path && (
                        <div className="absolute inset-0 bg-black/45 flex items-center justify-center">
                          <Loader2 className="w-5 h-5 animate-spin text-white" />
                        </div>
                      )}
                      <div className="absolute inset-x-0 bottom-0 p-1.5 opacity-0 group-hover:opacity-100 transition-opacity">
                        <span className="inline-flex items-center gap-1 rounded-md bg-black/70 text-white text-[10px] font-semibold px-1.5 py-0.5">
                          <Check className="w-3 h-3" />
                          Use
                        </span>
                      </div>
                    </div>
                    <div className="px-2 py-1.5 flex items-center justify-between gap-1 text-[10px] tabular-nums text-ink-secondary">
                      <span className="truncate">{languageLabel(c.language)}</span>
                      <span className="shrink-0 inline-flex items-center gap-1">
                        {c.width}×{c.height}
                        {c.vote_count > 0 && (
                          <span className="inline-flex items-center gap-0.5 text-warning">
                            <Star className="w-2.5 h-2.5 fill-current" />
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
