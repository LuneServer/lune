import { useEffect, useState } from 'react';
import { Check, Copy, Film, HardDrive, Subtitles, Volume2, X } from 'lucide-react';
import { formatBytes, formatDuration, type MediaItemDetail } from '../lib/api';
import { useBodyScrollLock } from '../lib/useBodyScrollLock';
import { copyText } from '../lib/clipboard';

interface Props {
  detail: MediaItemDetail;
  onClose: () => void;
}

export function MediaInfoModal({ detail, onClose }: Props) {
  useBodyScrollLock(true);
  const [copiedPath, setCopiedPath] = useState(false);

  useEffect(() => {
    const prev = document.activeElement as HTMLElement | null;
    return () => {
      prev?.focus?.();
    };
  }, []);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  const videoStreams = detail.streams.filter((s) => s.type === 'video');
  const audioStreams = detail.streams.filter((s) => s.type === 'audio');
  const embeddedSubStreams = detail.streams.filter((s) => s.type === 'subtitle');
  const sidecarSubs = (detail.subtitles ?? []).filter((s) => s.source === 'sidecar');

  async function copyPath() {
    if (!detail.file_path) return;
    if (await copyText(detail.file_path)) {
      setCopiedPath(true);
      window.setTimeout(() => setCopiedPath(false), 1800);
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 bg-black/55 backdrop-blur-md flex items-center justify-center p-3 sm:p-6 overscroll-contain"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="media-info-title"
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-2xl max-h-[90dvh] flex flex-col rounded-[24px] bg-surface border border-tone/12 shadow-[0_28px_60px_-18px_rgba(0,0,0,0.55)] overflow-hidden"
      >
        <header className="shrink-0 flex items-start justify-between gap-4 px-5 sm:px-6 pt-5 pb-4 border-b border-tone/[0.08]">
          <div className="min-w-0">
            <h2 id="media-info-title" className="text-lg font-semibold tracking-[-0.02em] text-ink">
              Media info
            </h2>
            <p className="text-sm text-ink-secondary truncate mt-0.5">{detail.title}</p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close Media Info"
            className="w-11 h-11 -mr-2 -mt-1.5 shrink-0 rounded-full grid place-items-center text-ink-secondary hover:text-ink hover:bg-tone/[0.08] transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
          >
            <X className="w-5 h-5" aria-hidden="true" />
          </button>
        </header>

        <div className="flex-1 min-h-0 overflow-y-auto overscroll-contain px-5 sm:px-6 py-5 space-y-5">
          {/* File & Container Summary */}
          <div
            className={`grid grid-cols-2 ${detail.release_group ? 'sm:grid-cols-5' : 'sm:grid-cols-4'} gap-3`}
          >
            <div className="rounded-2xl bg-canvas border border-tone/[0.08] p-3.5">
              <div className="text-xs font-medium text-ink-secondary">Container</div>
              <div className="text-sm font-semibold text-ink tabular-nums mt-1">
                {detail.container ? detail.container.toUpperCase() : '—'}
              </div>
            </div>
            <div className="rounded-2xl bg-canvas border border-tone/[0.08] p-3.5">
              <div className="text-xs font-medium text-ink-secondary">File size</div>
              <div className="text-sm font-semibold text-ink tabular-nums mt-1">
                {detail.file_size > 0 ? formatBytes(detail.file_size) : '—'}
              </div>
            </div>
            <div className="rounded-2xl bg-canvas border border-tone/[0.08] p-3.5">
              <div className="text-xs font-medium text-ink-secondary">Bitrate</div>
              <div className="text-sm font-semibold text-ink tabular-nums mt-1">
                {detail.bitrate > 0 ? `${(detail.bitrate / 1_000_000).toFixed(1)} Mbps` : '—'}
              </div>
            </div>
            <div className="rounded-2xl bg-canvas border border-tone/[0.08] p-3.5">
              <div className="text-xs font-medium text-ink-secondary">Runtime</div>
              <div className="text-sm font-semibold text-ink tabular-nums mt-1">
                {detail.duration_ms > 0 ? formatDuration(detail.duration_ms) : '—'}
              </div>
            </div>
            {detail.release_group && (
              <div className="rounded-2xl bg-canvas border border-tone/[0.08] p-3.5 col-span-2 sm:col-span-1">
                <div className="text-xs font-medium text-ink-secondary">Group</div>
                <div
                  title={detail.release_group}
                  className="text-sm font-semibold text-ink tabular-nums mt-1 truncate"
                >
                  {detail.release_group}
                </div>
              </div>
            )}
          </div>

          {detail.file_path && (
            <div className="rounded-2xl bg-canvas border border-tone/[0.08] p-4 space-y-2">
              <div className="flex items-center justify-between gap-2">
                <div className="inline-flex items-center gap-1.5 text-xs font-medium text-ink-secondary">
                  <HardDrive className="w-3.5 h-3.5" aria-hidden="true" />
                  File path
                </div>
                <button
                  type="button"
                  onClick={copyPath}
                  className="inline-flex items-center gap-1.5 h-11 px-3.5 -my-2 -mr-2 rounded-full text-xs font-semibold text-ink-secondary hover:text-ink hover:bg-tone/[0.08] transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
                >
                  {copiedPath ? (
                    <Check className="w-3.5 h-3.5 text-healthy" aria-hidden="true" />
                  ) : (
                    <Copy className="w-3.5 h-3.5" aria-hidden="true" />
                  )}
                  {copiedPath ? 'Copied' : 'Copy'}
                </button>
              </div>
              <div className="font-mono text-xs text-ink-secondary break-all leading-relaxed select-all">
                {detail.file_path}
              </div>
            </div>
          )}

          {/* Video Streams */}
          {videoStreams.length > 0 && (
            <section className="space-y-2">
              <h3 className="px-1 inline-flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-[0.06em] text-ink-secondary">
                <Film className="w-3.5 h-3.5" aria-hidden="true" />
                Video ({videoStreams.length})
              </h3>
              <div className="rounded-2xl bg-canvas border border-tone/[0.08] divide-y divide-tone/[0.06]">
                {videoStreams.map((st) => (
                  <div
                    key={st.index}
                    className="px-4 py-3 flex flex-wrap items-center justify-between gap-2 text-xs tabular-nums"
                  >
                    <div className="text-sm font-medium text-ink">
                      {st.codec.toUpperCase()}
                      {st.profile ? ` · ${st.profile}` : ''}
                      {st.width && st.height ? ` · ${st.width}×${st.height}` : ''}
                      {st.hdr && st.hdr !== 'sdr' ? ` · ${st.hdr.toUpperCase()}` : ''}
                    </div>
                    <div className="text-xs text-ink-secondary">
                      Stream #{st.index}
                      {st.title ? ` · ${st.title}` : ''}
                    </div>
                  </div>
                ))}
              </div>
            </section>
          )}

          {/* Audio Streams */}
          {audioStreams.length > 0 && (
            <section className="space-y-2">
              <h3 className="px-1 inline-flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-[0.06em] text-ink-secondary">
                <Volume2 className="w-3.5 h-3.5" aria-hidden="true" />
                Audio ({audioStreams.length})
              </h3>
              <div className="rounded-2xl bg-canvas border border-tone/[0.08] divide-y divide-tone/[0.06]">
                {audioStreams.map((st) => (
                  <div
                    key={st.index}
                    className="px-4 py-3 flex flex-wrap items-center justify-between gap-2 text-xs tabular-nums"
                  >
                    <div className="text-sm font-medium text-ink flex items-center gap-2 flex-wrap">
                      <span>
                        {(st.language || 'Unknown').toUpperCase()} · {st.codec.toUpperCase()}
                        {st.channel_layout
                          ? ` · ${st.channel_layout}`
                          : st.channels
                            ? ` · ${st.channels}ch`
                            : ''}
                      </span>
                      {st.default && (
                        <span className="px-2 py-0.5 rounded-full bg-tone/12 text-[11px] font-medium text-ink">
                          Default
                        </span>
                      )}
                    </div>
                    <div className="text-xs text-ink-secondary">
                      Stream #{st.index}
                      {st.title ? ` · ${st.title}` : ''}
                    </div>
                  </div>
                ))}
              </div>
            </section>
          )}

          {/* Subtitles (Sidecar + Embedded) */}
          {(sidecarSubs.length > 0 || embeddedSubStreams.length > 0) && (
            <section className="space-y-2">
              <h3 className="px-1 inline-flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-[0.06em] text-ink-secondary">
                <Subtitles className="w-3.5 h-3.5" aria-hidden="true" />
                Subtitles ({sidecarSubs.length + embeddedSubStreams.length})
              </h3>
              <div className="rounded-2xl bg-canvas border border-tone/[0.08] divide-y divide-tone/[0.06]">
                {sidecarSubs.map((sub) => (
                  <div
                    key={`sidecar-${sub.index}`}
                    className="px-4 py-3 flex flex-wrap items-center justify-between gap-2 text-xs tabular-nums"
                  >
                    <div className="text-sm font-medium text-ink flex items-center gap-2 flex-wrap">
                      <span>{sub.label}</span>
                      <span className="px-2 py-0.5 rounded-full bg-tone/[0.08] text-[11px] font-medium text-ink-secondary">
                        Sidecar{sub.format ? ` · ${sub.format.toUpperCase()}` : ''}
                      </span>
                      {sub.forced && (
                        <span className="px-2 py-0.5 rounded-full bg-tone/12 text-[11px] font-medium text-ink">
                          Forced
                        </span>
                      )}
                    </div>
                    <div className="text-xs text-ink-secondary uppercase">{sub.language}</div>
                  </div>
                ))}
                {embeddedSubStreams.map((st) => (
                  <div
                    key={`emb-${st.index}`}
                    className="px-4 py-3 flex flex-wrap items-center justify-between gap-2 text-xs tabular-nums"
                  >
                    <div className="text-sm font-medium text-ink flex items-center gap-2 flex-wrap">
                      <span>
                        {(st.language || 'Unknown').toUpperCase()} · {st.codec.toUpperCase()}
                        {st.title ? ` · ${st.title}` : ''}
                      </span>
                      <span className="px-2 py-0.5 rounded-full bg-tone/[0.08] text-[11px] font-medium text-ink-secondary">
                        Embedded
                      </span>
                      {st.forced && (
                        <span className="px-2 py-0.5 rounded-full bg-tone/12 text-[11px] font-medium text-ink">
                          Forced
                        </span>
                      )}
                    </div>
                    <div className="text-xs text-ink-secondary">Stream #{st.index}</div>
                  </div>
                ))}
              </div>
            </section>
          )}
        </div>
      </div>
    </div>
  );
}
