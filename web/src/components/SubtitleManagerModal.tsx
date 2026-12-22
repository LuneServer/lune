import { useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import {
  CheckCircle2,
  ChevronDown,
  FileText,
  Loader2,
  Subtitles,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { api, type SubtitleStream } from '../lib/api';
import { formatServerError } from '../lib/errorMessage';
import { useDialogFocus } from '../lib/useDialogFocus';
import { ConfirmDialog } from './ConfirmDialog';
import { Switch } from './Switch';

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
  const panelRef = useRef<HTMLDivElement>(null);

  const [tab, setTab] = useState<'tracks' | 'upload'>('tracks');
  const [tracks, setTracks] = useState<SubtitleStream[]>(subtitles);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [deleting, setDeleting] = useState<SubtitleStream | null>(null);
  const [deleteError, setDeleteError] = useState('');

  // Upload state
  const [uploadFile, setUploadFile] = useState<File | null>(null);
  const [uploadLang, setUploadLang] = useState(defaultLanguage || 'en');
  const [uploadForced, setUploadForced] = useState(false);
  const [uploadSDH, setUploadSDH] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const tablistRef = useRef<HTMLDivElement>(null);

  useDialogFocus(panelRef, {
    onClose,
    closeOnEscape: !busy,
  });

  useEffect(() => {
    setTracks(subtitles);
  }, [subtitles]);

  const TABS = [
    { id: 'tracks' as const, label: `Tracks (${tracks.length})`, icon: Subtitles },
    { id: 'upload' as const, label: 'Upload sidecar', icon: Upload },
  ];

  function handleTabKeyDown(idx: number, e: ReactKeyboardEvent<HTMLButtonElement>) {
    let nextIdx: number | null = null;
    if (e.key === 'ArrowRight' || e.key === 'ArrowDown') nextIdx = (idx + 1) % TABS.length;
    else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') nextIdx = (idx - 1 + TABS.length) % TABS.length;
    else if (e.key === 'Home') nextIdx = 0;
    else if (e.key === 'End') nextIdx = TABS.length - 1;
    if (nextIdx !== null) {
      e.preventDefault();
      setTab(TABS[nextIdx].id);
      setError('');
      const tabs = tablistRef.current?.querySelectorAll<HTMLButtonElement>('[role="tab"]');
      tabs?.[nextIdx]?.focus();
    }
  }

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
      setError(formatServerError(err, 'Couldn’t add that file. Try again.'));
    } finally {
      setBusy(null);
    }
  }

  function askDelete(sub: SubtitleStream) {
    setError('');
    setNotice('');
    setDeleteError('');
    setDeleting(sub);
  }

  async function handleDelete() {
    if (busy || !deleting) return;
    const sub = deleting;
    setBusy('delete');
    setDeleteError('');
    try {
      const res = await api.deleteItemSubtitle(itemId, sub.index, sub.file_name);
      setTracks(res.subtitles);
      onSubtitlesChanged(res.subtitles);
      setDeleting(null);
      setNotice(`Deleted ${sub.file_name || sub.label}`);
    } catch (err) {
      setDeleteError(formatServerError(err, 'Couldn’t delete that file. Try again.'));
    } finally {
      setBusy(null);
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-6 bg-black/55 backdrop-blur-md overscroll-contain"
      onClick={() => !busy && onClose()}
    >
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="subtitle-manager-title"
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-2xl max-h-[88dvh] flex flex-col rounded-[24px] bg-surface border border-tone/12 shadow-[0_28px_60px_-18px_rgba(0,0,0,0.55)] overflow-hidden focus:outline-none"
      >
        {/* Header */}
        <header className="shrink-0 flex items-start justify-between gap-4 px-5 sm:px-6 pt-5 pb-4 border-b border-tone/[0.08]">
          <div className="min-w-0">
            <h2 id="subtitle-manager-title" className="text-lg font-semibold tracking-[-0.02em] text-ink">
              Manage subtitles
            </h2>
            <p className="text-sm text-ink-secondary truncate mt-0.5">{heading}</p>
          </div>
          <button
            type="button"
            disabled={Boolean(busy)}
            onClick={onClose}
            aria-label="Close subtitle manager"
            className="w-11 h-11 -mr-2 -mt-1.5 shrink-0 rounded-full grid place-items-center text-ink-secondary hover:text-ink hover:bg-tone/[0.08] transition-colors cursor-pointer disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
          >
            <X className="w-5 h-5" aria-hidden="true" />
          </button>
        </header>

        {/* Tabs */}
        <div
          ref={tablistRef}
          role="tablist"
          aria-label="Subtitle views"
          className="shrink-0 flex items-center gap-2 px-5 sm:px-6 pt-4"
        >
          {TABS.map(({ id, label, icon: Icon }, idx) => {
            const active = tab === id;
            return (
              <button
                key={id}
                id={`sub-tab-${id}`}
                type="button"
                role="tab"
                aria-selected={active}
                aria-controls="sub-panel"
                tabIndex={active ? 0 : -1}
                onClick={() => {
                  setTab(id);
                  setError('');
                }}
                onKeyDown={(e) => handleTabKeyDown(idx, e)}
                className={`inline-flex items-center gap-1.5 h-11 px-4 rounded-full text-sm font-semibold border transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55 ${
                  active
                    ? 'bg-tone/12 border-tone/35 text-ink'
                    : 'bg-canvas border-tone/10 text-ink-secondary hover:text-ink hover:border-tone/25'
                }`}
              >
                <Icon className="w-4 h-4" aria-hidden="true" />
                {label}
              </button>
            );
          })}
        </div>

        {/* Body */}
        <div
          id="sub-panel"
          role="tabpanel"
          aria-labelledby={`sub-tab-${tab}`}
          className="flex-1 min-h-0 overflow-y-auto overscroll-contain p-5 sm:p-6 space-y-4"
        >
          {error && (
            <div role="alert" className="rounded-xl bg-danger/10 border border-danger/30 px-4 py-3 text-sm text-danger">
              {error}
            </div>
          )}
          {notice && (
            <div
              role="status"
              className="rounded-xl bg-healthy/10 border border-healthy/30 px-4 py-3 text-sm text-healthy flex items-center gap-2"
            >
              <CheckCircle2 className="w-4 h-4 shrink-0" aria-hidden="true" />
              <span>{notice}</span>
            </div>
          )}

          {tab === 'tracks' && (
            <div>
              {tracks.length === 0 ? (
                <div className="rounded-2xl bg-canvas border border-tone/[0.08] p-8 text-center space-y-3">
                  <p className="text-sm text-ink-secondary">No subtitles available for this title yet.</p>
                  <button
                    type="button"
                    onClick={() => setTab('upload')}
                    className="inline-flex items-center gap-2 h-11 px-5 rounded-full bg-accent hover:bg-accent-hover text-on-accent text-sm font-semibold transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
                  >
                    <Upload className="w-4 h-4" aria-hidden="true" />
                    Upload sidecar
                  </button>
                </div>
              ) : (
                <div className="rounded-2xl bg-canvas border border-tone/[0.08] divide-y divide-tone/[0.06]">
                  {tracks.map((sub) => (
                    <div
                      key={`${sub.source ?? 'sub'}-${sub.index}`}
                      className="flex items-center justify-between gap-3 px-4 py-3"
                    >
                      <div className="min-w-0">
                        <div className="text-sm font-medium text-ink truncate">{sub.label}</div>
                        <div className="flex flex-wrap items-center gap-1.5 mt-0.5 text-xs text-ink-secondary">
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
                              <span className="text-ink font-medium">Forced</span>
                            </>
                          )}
                        </div>
                        {sub.file_name && (
                          <div className="mt-0.5 text-xs text-ink-secondary [overflow-wrap:anywhere]">{sub.file_name}</div>
                        )}
                      </div>
                      {sub.source === 'sidecar' && (
                        <button
                          type="button"
                          disabled={Boolean(busy)}
                          onClick={() => askDelete(sub)}
                          aria-label={`Delete ${sub.file_name || sub.label}`}
                          className="inline-flex items-center gap-1.5 h-11 px-3.5 rounded-full text-xs font-semibold text-danger hover:bg-danger/10 transition-colors cursor-pointer disabled:opacity-50 shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
                        >
                          <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                          Delete
                        </button>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {tab === 'upload' && (
            <div className="space-y-4">
              <div className="rounded-2xl border border-dashed border-tone/20 bg-canvas p-6 text-center space-y-3">
                <input
                  ref={fileInputRef}
                  type="file"
                  accept=".srt,.vtt,.ass,.ssa"
                  onChange={(e) => handlePickFile(e.target.files?.[0])}
                  className="sr-only"
                  id="lune-subtitle-upload-input"
                />
                <FileText className="w-7 h-7 text-ink-secondary mx-auto" aria-hidden="true" />
                {uploadFile ? (
                  <div className="space-y-1">
                    <p className="text-sm font-semibold text-ink break-all">{uploadFile.name}</p>
                    <p className="text-xs text-ink-secondary tabular-nums">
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
                  className="inline-flex items-center gap-2 h-11 px-5 rounded-full bg-tone/[0.08] hover:bg-tone/[0.14] text-sm font-semibold text-ink transition-colors cursor-pointer focus-within:ring-2 focus-within:ring-tone/55"
                >
                  <Upload className="w-4 h-4" aria-hidden="true" />
                  {uploadFile ? 'Choose Different File' : 'Select Subtitle File'}
                </label>
              </div>

              <div className="rounded-2xl bg-canvas border border-tone/[0.08] divide-y divide-tone/[0.06]">
                <div className="px-4 py-3.5 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 sm:gap-6">
                  <label htmlFor="sub-upload-lang" className="text-sm font-medium text-ink">
                    Language
                  </label>
                  <div className="relative w-full sm:w-60">
                    <select
                      id="sub-upload-lang"
                      value={uploadLang}
                      onChange={(e) => setUploadLang(e.target.value)}
                      className="appearance-none w-full h-11 rounded-xl bg-surface border border-tone/12 pl-3.5 pr-10 text-base sm:text-sm text-ink focus:outline-none focus-visible:ring-2 focus-visible:ring-tone/55 cursor-pointer"
                    >
                      {SUBTITLE_LANGUAGES.map((l) => (
                        <option key={l.code} value={l.code}>
                          {l.label} ({l.code})
                        </option>
                      ))}
                    </select>
                    <ChevronDown
                      className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 w-4 h-4 text-ink-secondary"
                      aria-hidden="true"
                    />
                  </div>
                </div>
                <div className="px-4 py-3.5 flex items-center justify-between gap-4">
                  <div className="text-sm font-medium text-ink">Forced / Signs &amp; Songs</div>
                  <Switch checked={uploadForced} onChange={setUploadForced} label="Forced / Signs and Songs" />
                </div>
                <div className="px-4 py-3.5 flex items-center justify-between gap-4">
                  <div className="text-sm font-medium text-ink">SDH / Hearing Impaired</div>
                  <Switch checked={uploadSDH} onChange={setUploadSDH} label="SDH / Hearing Impaired" />
                </div>
              </div>

              <div className="flex justify-end pt-1">
                <button
                  type="button"
                  disabled={!uploadFile || Boolean(busy)}
                  onClick={handleUpload}
                  className="inline-flex items-center gap-2 h-11 px-6 rounded-full bg-accent hover:bg-accent-hover disabled:opacity-50 text-on-accent text-sm font-semibold transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55 focus-visible:ring-offset-2 focus-visible:ring-offset-surface"
                >
                  {busy === 'upload' ? (
                    <Loader2 className="w-4 h-4 motion-safe:animate-spin" aria-hidden="true" />
                  ) : (
                    <Upload className="w-4 h-4" aria-hidden="true" />
                  )}
                  Upload subtitle file
                </button>
              </div>
            </div>
          )}
        </div>
      </div>

      {/* React sends the portaled dialog's clicks up to the backdrop above, which would close this one. */}
      <div onClick={(e) => e.stopPropagation()}>
        <ConfirmDialog
          open={deleting !== null}
          title="Delete this subtitle file?"
          description={
            deleting && (
              <>
                <span className="font-medium text-ink [overflow-wrap:anywhere]">{deleting.file_name || deleting.label}</span>{' '}
                will be deleted from your server’s disk. You can’t undo this.
              </>
            )
          }
          confirmLabel="Delete file"
          tone="danger"
          busy={busy === 'delete'}
          busyLabel="Deleting…"
          error={deleteError}
          onConfirm={() => void handleDelete()}
          onClose={() => setDeleting(null)}
        />
      </div>
    </div>
  );
}
