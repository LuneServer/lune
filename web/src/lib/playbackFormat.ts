/** Shared formatting for live streams (Console › Overview) and playback history (Console › Insights). */

export type PlaybackMode = 'direct' | 'remux' | 'transcode' | string;

export const MODE_LABEL: Record<string, string> = {
  direct: 'Direct Play',
  remux: 'Direct Stream',
  transcode: 'Transcode',
  '': 'Unknown',
};

/** True only when the server is re-encoding video (Direct Play and Direct Stream are not transcodes). */
export function isTranscodingMode(mode?: PlaybackMode): boolean {
  return mode === 'transcode';
}

/** Badge classes per playback type: green = no work for the server, amber = transcoding. */
export function modeBadgeClass(mode?: PlaybackMode): string {
  if (mode === 'direct') return 'bg-healthy/15 text-healthy';
  if (mode === 'remux') return 'bg-telemetry/15 text-telemetry';
  if (isTranscodingMode(mode)) return 'bg-warning/15 text-warning';
  return 'bg-tone/[0.08] text-ink-secondary';
}

export interface ActiveStreamCounts {
  total: number;
  directPlay: number;
  directStream: number;
  transcoding: number;
}

/** Classify active streams using the same mode mapping as the per-stream badges. */
export function countActiveStreams(streams: readonly { mode?: PlaybackMode }[]): ActiveStreamCounts {
  let directPlay = 0;
  let directStream = 0;
  let transcoding = 0;
  for (const s of streams) {
    if (isTranscodingMode(s.mode)) transcoding += 1;
    else if (s.mode === 'remux') directStream += 1;
    else if (s.mode === 'direct') directPlay += 1;
  }
  return { total: streams.length, directPlay, directStream, transcoding };
}

/** Header summary for Console › Overview › Now playing (e.g. "2 streams · 1 transcoding"). */
export function nowPlayingSummary(
  streams: readonly { mode?: PlaybackMode }[],
  transcodingEnabled = true,
): string {
  const { total, directPlay, directStream, transcoding } = countActiveStreams(streams);
  if (total === 0) return '';
  const parts = [`${total.toLocaleString()} ${total === 1 ? 'stream' : 'streams'}`];
  if (transcoding > 0) {
    parts.push(`${transcoding.toLocaleString()} transcoding`);
  } else if (directPlay === total) {
    parts.push(total === 1 ? MODE_LABEL.direct : `all ${MODE_LABEL.direct}`);
  } else if (directStream === total) {
    parts.push(total === 1 ? MODE_LABEL.remux : `all ${MODE_LABEL.remux}`);
  } else {
    if (directPlay > 0) parts.push(`${directPlay.toLocaleString()} ${MODE_LABEL.direct}`);
    if (directStream > 0) parts.push(`${directStream.toLocaleString()} ${MODE_LABEL.remux}`);
  }
  if (!transcodingEnabled) parts.push('transcoding off');
  return parts.join(' · ');
}

/** Playback types in cost order, coloured like the Now playing badges. */
const MIX_PARTS = [
  { mode: 'direct', label: MODE_LABEL.direct, color: 'bg-healthy' },
  { mode: 'remux', label: MODE_LABEL.remux, color: 'bg-telemetry' },
  { mode: 'transcode', label: MODE_LABEL.transcode, color: 'bg-warning' },
] as const;

export type PlaybackMixPart = (typeof MIX_PARTS)[number] & { plays: number; pct: number };

/**
 * Direct Play / Direct Stream / Transcode shares of the plays whose type is known, rounded so they
 * add up to exactly 100 (largest remainder). A type with any plays never reads 0%, so the headline
 * (100 − Transcode) only says 100% when nothing re-encoded video. Null when no play has a type.
 */
export function playbackMix(byMode: { mode: string; plays: number }[]): PlaybackMixPart[] | null {
  const plays = MIX_PARTS.map((p) => byMode.filter((m) => m.mode === p.mode).reduce((n, m) => n + m.plays, 0));
  const total = plays.reduce((a, b) => a + b, 0);
  if (total === 0) return null;
  const exact = plays.map((n) => (n / total) * 100);
  const pct = exact.map(Math.floor);
  const short = 100 - pct.reduce((a, b) => a + b, 0);
  const byRemainder = plays.map((_, i) => i).sort((a, b) => exact[b] - pct[b] - (exact[a] - pct[a]));
  for (let k = 0; k < short; k++) pct[byRemainder[k]]++;
  plays.forEach((n, i) => {
    if (n > 0 && pct[i] === 0) {
      pct[i] = 1;
      pct[pct.indexOf(Math.max(...pct))]--;
    }
  });
  return MIX_PARTS.map((p, i) => ({ ...p, plays: plays[i], pct: pct[i] }));
}

/** Share of typed plays that did not re-encode video (Direct Play + Direct Stream), matching the mix legend. */
export function noVideoTranscodePct(mix: PlaybackMixPart[]): number {
  return 100 - (mix.find((p) => p.mode === 'transcode')?.pct ?? 0);
}

/**
 * Width or height, like the catalog badges: a 2.40:1 1080p film is 1920x800 and a 4K one
 * 3840x1600, so going by height alone labels them a tier too low.
 */
export function resolutionLabel(width?: number, height?: number): string {
  const w = width ?? 0;
  const h = height ?? 0;
  if (!w && !h) return '';
  if (w >= 3200 || h >= 2000) return '4K';
  if (w >= 2400 || h >= 1400) return '1440p';
  if (w >= 1800 || h >= 1000) return '1080p';
  if (w >= 1200 || h >= 700) return '720p';
  return 'SD';
}

export function channelsLabel(n?: number): string {
  if (!n) return '';
  if (n === 1) return 'Mono';
  if (n === 2) return 'Stereo';
  if (n === 6) return '5.1';
  if (n === 8) return '7.1';
  return `${n}ch`;
}

export function mbps(bps?: number): string {
  return bps && bps > 0 ? `${(bps / 1_000_000).toFixed(1)} Mbps` : '';
}

/** "Dolby Vision", "HDR10", or '' for SDR / unknown. */
export function hdrLabel(hdr?: string, dvProfile?: number): string {
  if (dvProfile) return 'Dolby Vision';
  if (!hdr || hdr.toLowerCase() === 'sdr') return '';
  return /dolby/i.test(hdr) ? 'Dolby Vision' : hdr.toUpperCase();
}

interface VideoFields {
  mode?: string;
  video_width?: number;
  video_height?: number;
  video_codec?: string;
  video_hdr?: string;
  dv_profile?: number;
  hw_accel?: string;
  max_height?: number;
  /** Codec a transcode encodes to (h264, hevc, av1). */
  target_video_codec?: string;
  /** True when a transcode keeps HDR instead of tone-mapping to SDR. */
  hdr_preserved?: boolean;
}

/** "4K HEVC HDR10", or for a transcode "4K HEVC HDR10 → 1080p H.264 (VAAPI)". */
export function videoSummary(v: VideoFields): string {
  const source = [resolutionLabel(v.video_width, v.video_height), v.video_codec?.toUpperCase(), hdrLabel(v.video_hdr, v.dv_profile)]
    .filter(Boolean)
    .join(' ');
  if (v.mode !== 'transcode') return source;
  const target = v.max_height && v.video_height && v.max_height < v.video_height ? resolutionLabel(undefined, v.max_height) : '';
  const hw = v.hw_accel ? ` (${v.hw_accel.toUpperCase()})` : ' (software)';
  const codec = (v.target_video_codec || 'h264').replace(/^h264$/i, 'H.264').toUpperCase();
  const range = v.hdr_preserved ? ` ${hdrLabel(v.video_hdr, v.dv_profile) || 'HDR'}` : '';
  return `${source} → ${target ? `${target} ` : ''}${codec}${range}${hw}`;
}

export function audioSummary(a: {
  mode?: string;
  audio_codec?: string;
  audio_channels?: number;
  audio_language?: string;
  audio_copy?: boolean;
}): string {
  const base = [a.audio_codec?.toUpperCase(), channelsLabel(a.audio_channels), a.audio_language?.toUpperCase()]
    .filter(Boolean)
    .join(' ');
  if (!base) return '';
  return a.mode === 'transcode' && a.audio_copy !== undefined ? `${base} ${a.audio_copy ? '(copied)' : '(re-encoded)'}` : base;
}

/** Playback clock: "4:07" or "1:59:04". */
export function clock(ms: number): string {
  const t = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(t / 3600);
  const m = Math.floor((t % 3600) / 60);
  const sec = String(t % 60).padStart(2, '0');
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${sec}` : `${m}:${sec}`;
}

/** Watch time: "4d 16h", "12h 5m", "42m", "<1m". */
export function formatWatched(ms: number): string {
  if (ms <= 0) return '0m';
  const totalMin = Math.round(ms / 60_000);
  if (totalMin < 1) return '<1m';
  const h = Math.floor(totalMin / 60);
  const m = totalMin % 60;
  if (h >= 24) return `${Math.floor(h / 24)}d ${h % 24}h`;
  return h > 0 ? `${h}h ${m}m` : `${m}m`;
}

/** Exact session length: "57m 27s", "1h 40m", "8s". */
export function formatSession(ms: number): string {
  if (ms < 1000) return '–';
  const t = Math.floor(ms / 1000);
  const h = Math.floor(t / 3600);
  const m = Math.floor((t % 3600) / 60);
  const s = t % 60;
  if (h > 0) return `${h}h ${m}m`;
  if (m > 0) return `${m}m ${s}s`;
  return `${s}s`;
}

/** "S02 E06" for episodes; '' otherwise. */
export function episodeLabel(season?: number, episode?: number): string {
  if (!season && !episode) return '';
  return `S${String(season ?? 0).padStart(2, '0')} E${String(episode ?? 0).padStart(2, '0')}`;
}
