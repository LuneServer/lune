import { useEffect, useRef, useState } from 'react';
import {
  CheckCircle2,
  FileText,
  Loader2,
  Subtitles,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { api, ApiError, type SubtitleStream } from '../lib/api';
import { useBodyScrollLock } from '../lib/useBodyScrollLock';

interface Props {
  itemId: string;
  heading: string;
  subtitles: SubtitleStream[];
  defaultLanguage?: string;
  onSubtitlesChanged: (subtitles: SubtitleStream[]) => void;
  onClose: () => void;
}

const MAX_SUB_BYTES = 5 * 1024 * 1024;
const ALLOWED_EXTS = ['.srt', '.vtt', '.ass', '.ssa'];

const SUBTITLE_LANGUAGES: { code: string; label: string }[] = [
  { code: 'en', label: 'English' },
  { code: 'ja', label: 'Japanese' },
  { code: 'es', label: 'Spanish' },
  { code: 'fr', label: 'French' },
  { code: 'de', label: 'German' },
  { code: 'it', label: 'Italian' },
  { code: 'pt', label: 'Portuguese' },
  { code: 'ko', label: 'Korean' },
  { code: 'zh', label: 'Chinese' },
  { code: 'ru', label: 'Russian' },
  { code: 'ar', label: 'Arabic' },
  { code: 'nl', label: 'Dutch' },
  { code: 'pl', label: 'Polish' },
  { code: 'sv', label: 'Swedish' },
  { code: 'tr', label: 'Turkish' },
  { code: 'hi', label: 'Hindi' },
  { code: 'und', label: 'Undetermined' },
];

function inferSubtitleMetaFromFilename(name: string): {
  language?: string;
  forced?: boolean;
  sdh?: boolean;
} {
  const lower = name.toLowerCase();
  const base = lower.replace(/\.(srt|vtt|ass|ssa)$/i, '');
  const tokens = base.split(/[._-]+/).filter(Boolean);
  const out: { language?: string; forced?: boolean; sdh?: boolean } = {};
  const map3: Record<string, string> = {
    eng: 'en',
    jpn: 'ja',
    spa: 'es',
    fre: 'fr',
    fra: 'fr',
    ger: 'de',
    deu: 'de',
    ita: 'it',
    por: 'pt',
    kor: 'ko',
    zho: 'zh',
    chi: 'zh',
    rus: 'ru',
    ara: 'ar',
    dut: 'nl',
    nld: 'nl',
    pol: 'pl',
    swe: 'sv',
    tur: 'tr',
    hin: 'hi',
  };
  const valid2 = new Set(SUBTITLE_LANGUAGES.map((l) => l.code));
  for (let i = tokens.length - 1; i >= Math.max(0, tokens.length - 4); i--) {
    const t = tokens[i];
    if (t === 'forced' || t === 'signs' || t === 'songs') {
      out.forced = true;
    } else if (t === 'sdh' || t === 'cc' || t === 'hi') {
      out.sdh = true;
    } else if (!out.language) {
      if (map3[t]) out.language = map3[t];
      else if (valid2.has(t) && t !== 'und') out.language = t;
    }
  }
  return out;
}

export function SubtitleManagerModal({
  itemId,
  heading,
  subtitles,
  defaultLanguage = 'en',
  onSubtitlesChanged,
  onClose,
}: Props) {
  useBodyScrollLock(true);

  const [tab, setTab] = useState<'tracks' | 'upload'>('tracks');
  const [tracks, setTracks] = useState<SubtitleStream[]>(subtitles);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  // Upload state
  const [uploadFile, setUploadFile] = useState<File | null>(null);
  const [uploadLang, setUploadLang] = useState(defaultLanguage || 'en');
  const [uploadForced, setUploadForced] = useState(false);
  const [uploadSDH, setUploadSDH] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    setTracks(subtitles);
  }, [subtitles]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !busy) onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [busy, onClose]);

  function handlePickFile(file: File | undefined) {
    if (!file) return;
    setError('');
    setNotice('');
    const lower = file.name.toLowerCase();
    if (!ALLOWED_EXTS.some((ext) => lower.endsWith(ext))) {
      setError('Unsupported subtitle format. Choose a .srt, .vtt, .ass, or .ssa file.');
      return;
    }
    if (file.size > MAX_SUB_BYTES) {
      setError('Subtitle files are limited to 5 MiB.');
      return;
    }
    setUploadFile(file);
    const inferred = inferSubtitleMetaFromFilename(file.name);
    if (inferred.language) setUploadLang(inferred.language);
    if (inferred.forced !== undefined) setUploadForced(inferred.forced);
    if (inferred.sdh !== undefined) setUploadSDH(inferred.sdh);
  }

  async function handleUpload() {
    if (!uploadFile || busy) return;
    setBusy('upload');
    setError('');
    setNotice('');
    try {
      const res = await api.uploadItemSubtitle(itemId, uploadFile, {
        language: uploadLang,
        forced: uploadForced,
        sdh: uploadSDH,
      });
      setTracks(res.subtitles);
      onSubtitlesChanged(res.subtitles);
      setUploadFile(null);
      if (fileInputRef.current) fileInputRef.current.value = '';
      setNotice(`Added sidecar subtitle: ${res.added?.label ?? uploadFile.name}`);
      setTab('tracks');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to upload subtitle');
    } finally {
      setBusy(null);
    }
  }

  async function handleDelete(sub: SubtitleStream) {
    if (busy) return;
    setBusy(`delete-${sub.index}`);
    setError('');
    setNotice('');
    try {
      const res = await api.deleteItemSubtitle(itemId, sub.index);
      setTracks(res.subtitles);
      onSubtitlesChanged(res.subtitles);
      setNotice(`Deleted ${sub.label}`);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to delete subtitle');
    } finally {
      setBusy(null);
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/70 backdrop-blur-sm"
      onClick={() => !busy && onClose()}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Manage Subtitles"
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-2xl max-h-[85vh] flex flex-col rounded-2xl bg-surface border border-tone/12 shadow-2xl overflow-hidden"
      >
        {/* Header */}
        <div className="flex items-start justify-between gap-4 px-5 py-4 border-b border-tone/[0.08]">
          <div className="min-w-0">
            <div className="text-[11px] font-semibold uppercase tracking-[0.12em] text-ink-muted">
              Manage Subtitles
            </div>
            <h2 className="text-base font-semibold text-ink truncate mt-0.5">{heading}</h2>
          </div>
          <button
            type="button"
            disabled={Boolean(busy)}
            onClick={onClose}
            aria-label="Close subtitle manager"
            className="p-1.5 rounded-lg text-ink-secondary hover:text-ink hover:bg-tone/10 transition-colors cursor-pointer disabled:opacity-50"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Tabs */}
        <div className="flex items-center gap-1 px-5 pt-3 border-b border-tone/[0.08]">
          {(
            [
              { id: 'tracks', label: `Tracks (${tracks.length})`, icon: Subtitles },
              { id: 'upload', label: 'Upload Sidecar', icon: Upload },
            ] as const
          ).map(({ id, label, icon: Icon }) => (
            <button
              key={id}
              type="button"
              onClick={() => {
                setTab(id);
                setError('');
              }}
              className={`inline-flex items-center gap-1.5 px-3 py-2 text-sm font-medium border-b-2 -mb-px transition-colors cursor-pointer ${
                tab === id
                  ? 'border-accent text-ink'
                  : 'border-transparent text-ink-secondary hover:text-ink'
              }`}
            >
              <Icon className="w-3.5 h-3.5" />
              {label}
            </button>
          ))}
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-5 space-y-4">
          {error && (
            <div className="rounded-lg bg-danger/10 border border-danger/30 px-3.5 py-2.5 text-sm text-danger">
              {error}
            </div>
          )}
          {notice && (
            <div className="rounded-lg bg-healthy/10 border border-healthy/30 px-3.5 py-2.5 text-sm text-healthy flex items-center gap-2">
              <CheckCircle2 className="w-4 h-4 shrink-0" />
              <span>{notice}</span>
            </div>
          )}

          {tab === 'tracks' && (
            <div className="space-y-2.5">
              {tracks.length === 0 ? (
                <div className="rounded-xl bg-canvas/60 border border-tone/[0.08] p-6 text-center space-y-2">
                  <p className="text-sm text-ink-secondary">No subtitles available for this title yet.</p>
                  <div className="flex items-center justify-center gap-2 pt-1">
                    <button
                      type="button"
                      onClick={() => setTab('upload')}
                      className="inline-flex items-center gap-1.5 h-8 px-3 rounded-lg bg-elevated hover:bg-tone/15 text-xs font-medium text-ink transition-colors cursor-pointer"
                    >
                      <Upload className="w-3.5 h-3.5" />
                      Upload Sidecar
                    </button>
                  </div>
                </div>
              ) : (
                tracks.map((sub) => (
                  <div
                    key={`${sub.source ?? 'sub'}-${sub.index}`}
                    className="flex items-center justify-between gap-3 rounded-xl bg-canvas/70 border border-tone/[0.08] px-3.5 py-2.5"
                  >
                    <div className="min-w-0">
                      <div className="text-sm font-medium text-ink truncate">{sub.label}</div>
                      <div className="flex flex-wrap items-center gap-1.5 mt-0.5 text-xs text-ink-muted">
                        <span className="uppercase font-mono">{sub.format || 'sub'}</span>
                        <span>·</span>
                        <span>
                          {sub.source === 'sidecar'
                            ? 'Sidecar file'
                            : sub.requires_burn_in
                              ? 'Embedded (burn-in)'
                              : 'Embedded'}
                        </span>
                        {sub.forced && (
                          <>
                            <span>·</span>
                            <span className="text-ink-secondary">Forced</span>
                          </>
                        )}
                      </div>
                    </div>
                    {sub.source === 'sidecar' && (
                      <button
                        type="button"
                        disabled={Boolean(busy)}
                        onClick={() => handleDelete(sub)}
                        aria-label={`Delete ${sub.label}`}
                        className="inline-flex items-center gap-1 h-8 px-2.5 rounded-lg text-xs font-medium text-danger hover:bg-danger/10 transition-colors cursor-pointer disabled:opacity-50 shrink-0"
                      >
                        {busy === `delete-${sub.index}` ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        ) : (
                          <Trash2 className="w-3.5 h-3.5" />
                        )}
                        Delete
                      </button>
                    )}
                  </div>
                ))
              )}
            </div>
          )}

          {tab === 'upload' && (
            <div className="space-y-4">
              <div className="rounded-xl border border-dashed border-tone/20 bg-canvas/50 p-5 text-center space-y-2.5">
                <input
                  ref={fileInputRef}
                  type="file"
                  accept=".srt,.vtt,.ass,.ssa"
                  onChange={(e) => handlePickFile(e.target.files?.[0])}
                  className="sr-only"
                  id="lune-subtitle-upload-input"
                />
                <FileText className="w-7 h-7 text-ink-muted mx-auto" />
                {uploadFile ? (
                  <div className="space-y-1">
                    <p className="text-sm font-medium text-ink break-all">{uploadFile.name}</p>
                    <p className="text-xs text-ink-muted tabular-nums">
                      {(uploadFile.size / 1024).toFixed(1)} KB
                    </p>
                  </div>
                ) : (
                  <p className="text-sm text-ink-secondary">
                    Choose a <span className="font-mono text-ink">.srt</span>,{' '}
                    <span className="font-mono text-ink">.vtt</span>,{' '}
                    <span className="font-mono text-ink">.ass</span>, or{' '}
                    <span className="font-mono text-ink">.ssa</span> subtitle file (up to 5 MiB).
                  </p>
                )}
                <label
                  htmlFor="lune-subtitle-upload-input"
                  className="inline-flex items-center gap-1.5 h-9 px-3.5 rounded-lg bg-elevated hover:bg-tone/15 text-sm font-medium text-ink transition-colors cursor-pointer"
                >
                  <Upload className="w-3.5 h-3.5" />
                  {uploadFile ? 'Choose Different File' : 'Select Subtitle File'}
                </label>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <label className="block space-y-1.5">
                  <span className="text-xs font-medium text-ink-secondary">Language</span>
                  <select
                    value={uploadLang}
                    onChange={(e) => setUploadLang(e.target.value)}
                    className="w-full h-9 rounded-lg bg-canvas border border-hairline px-3 text-sm text-ink focus:outline-none focus:border-tone/50"
                  >
                    {SUBTITLE_LANGUAGES.map((l) => (
                      <option key={l.code} value={l.code}>
                        {l.label} ({l.code})
                      </option>
                    ))}
                  </select>
                </label>

                <div className="flex flex-col justify-end gap-2 pb-1">
                  <label className="inline-flex items-center gap-2 text-sm text-ink cursor-pointer">
                    <input
                      type="checkbox"
                      checked={uploadForced}
                      onChange={(e) => setUploadForced(e.target.checked)}
                      className="rounded border-hairline"
                    />
                    Forced / Signs &amp; Songs
                  </label>
                  <label className="inline-flex items-center gap-2 text-sm text-ink cursor-pointer">
                    <input
                      type="checkbox"
                      checked={uploadSDH}
                      onChange={(e) => setUploadSDH(e.target.checked)}
                      className="rounded border-hairline"
                    />
                    SDH / Hearing Impaired
                  </label>
                </div>
              </div>

              <div className="flex justify-end pt-1">
                <button
                  type="button"
                  disabled={!uploadFile || Boolean(busy)}
                  onClick={handleUpload}
                  className="inline-flex items-center gap-1.5 h-9 px-4 rounded-lg bg-accent hover:bg-accent-hover disabled:opacity-50 text-on-accent text-sm font-semibold transition-colors cursor-pointer"
                >
                  {busy === 'upload' ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <Upload className="w-3.5 h-3.5" />
                  )}
                  Upload Sidecar Subtitle
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
