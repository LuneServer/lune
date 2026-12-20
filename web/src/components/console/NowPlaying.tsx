import { useEffect, useMemo, useState } from 'react';
import { Globe, Home, Pause, Radio, Square } from 'lucide-react';
import type { ActiveStream } from '../../lib/api';
import { artworkThumbUrl } from '../../lib/artworkUrl';
import {
  MODE_LABEL,
  audioSummary,
  clock,
  mbps,
  modeBadgeClass,
  resolutionLabel,
  videoSummary,
} from '../../lib/playbackFormat';
import { Poster } from '../Poster';
import { ProfileAvatar } from '../ProfileAvatar';

function isLocal(ip: string): boolean {
  return (
    !ip ||
    /^(127\.|10\.|192\.168\.|169\.254\.|::1$|fe80:|f[cd][0-9a-f]{2}:)/i.test(ip) ||
    /^172\.(1[6-9]|2\d|3[01])\./.test(ip)
  );
}

const LIMIT_LABEL: Record<string, string> = {
  user_cap: 'Limited by user cap',
  budget: 'Limited by upload budget',
  auto_step_down: 'Lowered after buffering',
  auto: 'Auto quality for connection',
  client: 'Quality picked by viewer',
};

interface Props {
  streams: ActiveStream[];
  stoppingId: string | null;
  onStop: (sessionId: string) => void;
}

/** Live "Now Playing" cards. Position is extrapolated locally between server refreshes, so the bar moves smoothly. */
export function NowPlaying({ streams, stoppingId, onStop }: Props) {
  // Time the current snapshot arrived; live position = reported position + time since then (unless paused).
  const receivedAt = useMemo(() => Date.now(), [streams]); // eslint-disable-line react-hooks/exhaustive-deps
  const [now, setNow] = useState(() => Date.now());
  const anyPlaying = streams.some((s) => !s.paused);
  useEffect(() => {
    setNow(Date.now());
    if (!anyPlaying) return;
    const t = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(t);
  }, [anyPlaying, receivedAt]);

  return (
    <div className="grid gap-4 grid-cols-1 xl:grid-cols-2">
      {streams.map((st) => {
        const duration = st.duration_ms ?? 0;
        const base = st.position_ms || 0;
        const pos = Math.min(duration || Infinity, base + (st.paused ? 0 : Math.max(0, now - receivedAt)));
        const pct = duration > 0 ? Math.min(100, (pos / duration) * 100) : 0;
        // Older servers don't send `remote`; fall back to guessing from the address.
        const local = st.remote === undefined ? isLocal(st.client_ip) : !st.remote;
        const limit = st.limited_by ? LIMIT_LABEL[st.limited_by] : undefined;
        const video = videoSummary(st);
        const audio = audioSummary(st);
        const res = resolutionLabel(st.video_width, st.video_height);
        return (
          <article
            key={st.session_id}
            className="relative overflow-hidden rounded-[24px] bg-surface border border-tone/[0.08]"
          >
            <img
              src={artworkThumbUrl(`/api/v1/items/${encodeURIComponent(st.item_id)}/artwork/poster`, 160)}
              alt=""
              aria-hidden="true"
              className="absolute inset-0 w-full h-full object-cover opacity-[0.14] blur-2xl scale-125 pointer-events-none"
              onError={(e) => (e.currentTarget.style.display = 'none')}
            />
            <div className="relative p-4 flex gap-4">
              <div className="relative">
                <Poster itemId={st.item_id} className="w-[84px] aspect-[2/3]" />
                {st.paused && (
                  <div className="absolute inset-0 rounded-md bg-black/55 flex items-center justify-center">
                    <Pause className="w-7 h-7 text-white fill-white" aria-label="Paused" />
                  </div>
                )}
              </div>

              <div className="min-w-0 flex-1 flex flex-col">
                <div className="flex items-start justify-between gap-3">
                  <div className="flex items-center gap-2 min-w-0">
                    <ProfileAvatar
                      displayName={st.display_name}
                      username={st.username}
                      avatarUrl={st.avatar_url}
                      avatarIcon={st.avatar_icon}
                      size="sm"
                    />
                    <span className="text-sm font-medium text-ink truncate">{st.display_name || st.username}</span>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <span className={`px-2 py-0.5 rounded-full text-[11px] font-medium ${modeBadgeClass(st.mode)}`}>
                      {MODE_LABEL[st.mode] ?? st.mode}
                    </span>
                    <button
                      type="button"
                      disabled={stoppingId === st.session_id}
                      onClick={() => onStop(st.session_id)}
                      title="Stop this stream"
                      aria-label={`Stop ${st.username}'s stream`}
                      className="grid place-items-center w-11 h-11 shrink-0 rounded-full text-ink-secondary hover:text-danger hover:bg-danger/10 transition-colors cursor-pointer disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
                    >
                      <Square className="w-3.5 h-3.5 fill-current" />
                    </button>
                  </div>
                </div>

                <h3 className="text-base font-semibold text-ink mt-2 truncate">{st.item_title}</h3>
                <div className="text-sm text-ink-secondary tabular-nums truncate mt-0.5">
                  {[video, audio].filter(Boolean).join(' · ') || ' '}
                </div>

                <div className="mt-auto pt-3">
                  <div
                    className="h-1.5 rounded-full bg-tone/[0.1] overflow-hidden"
                    role="progressbar"
                    aria-label="Playback position"
                    aria-valuemin={0}
                    aria-valuemax={duration}
                    aria-valuenow={Math.floor(pos)}
                  >
                    <div
                      className={`h-full rounded-full ${st.paused ? 'bg-warning' : 'bg-telemetry'}`}
                      style={{ width: `${pct}%` }}
                    />
                  </div>
                  <div className="flex items-baseline justify-between mt-1.5 text-xs tabular-nums">
                    <span className="text-ink-secondary">
                      {clock(pos)}
                      {duration > 0 && <span className="text-ink-secondary"> / {clock(duration)}</span>}
                    </span>
                    {st.paused ? (
                      <span className="font-medium text-warning">Paused</span>
                    ) : (
                      <span className="inline-flex items-center gap-1 text-healthy">
                        <Radio className="w-3 h-3 animate-pulse" aria-hidden="true" /> Playing
                      </span>
                    )}
                  </div>
                </div>
              </div>
            </div>

            <div className="relative px-4 py-2.5 border-t border-tone/[0.08] bg-black/10 flex flex-wrap items-center justify-between gap-x-4 gap-y-1 text-xs text-ink-secondary">
              <span className="inline-flex items-center gap-1.5 min-w-0">
                {local ? <Home className="w-3.5 h-3.5 shrink-0" aria-hidden="true" /> : <Globe className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />}
                <span className="truncate">
                  {local ? 'Local network' : 'Remote'}
                  <span className="text-ink-secondary"> · {st.client_ip || 'local'}</span>
                  {limit && (
                    <span className={st.limited_by === 'client' ? 'text-ink-secondary' : 'text-warning'}>
                      {' · '}
                      {limit}
                      {st.max_bitrate ? ` (${mbps(st.max_bitrate)})` : ''}
                    </span>
                  )}
                </span>
              </span>
              <span className="inline-flex items-center gap-3 tabular-nums">
                <span className="truncate max-w-[14rem]">{st.client_name}</span>
                {mbps(st.bitrate) && <span className="text-ink-secondary">{mbps(st.bitrate)}</span>}
                {res && <span className="font-medium text-ink">{res}</span>}
              </span>
            </div>
          </article>
        );
      })}
    </div>
  );
}
