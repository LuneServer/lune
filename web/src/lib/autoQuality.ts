// Automatic playback quality for sessions from outside the local network.
//
// Start quality: a short throughput probe (GET /api/v1/playback/probe) picks the highest preset
// under ~0.8x the measured throughput; the server then applies its own remote limits on top.
// Step-down: repeated rebuffering restarts the stream one preset lower. No automatic step-up.
// Native players use the same thresholds, so keep them in sync.

import type { PlaybackPlan } from './api';

export type QualityPreset = {
  id: string;
  label: string;
  /** 16:9 width and height of the rung; absent for Original. */
  width?: number;
  height?: number;
  /** Video bitrate cap in bits/s; absent for Original. */
  maxBitrate?: number;
};

export const ORIGINAL_PRESET: QualityPreset = { id: 'original', label: 'Original' };

/**
 * The quality ladder, highest first. It must match QualityLadder in
 * internal/stream/quality_ladder.go exactly (TestQualityLadderMatchesWebClient checks it):
 * the server maps its own limits to the same rungs.
 */
export const QUALITY_LADDER: QualityPreset[] = [
  { id: '4k-40', label: '4K · 40 Mbps', width: 3840, height: 2160, maxBitrate: 40_000_000 },
  { id: '1080p-20', label: '1080p · 20 Mbps', width: 1920, height: 1080, maxBitrate: 20_000_000 },
  { id: '1080p-10', label: '1080p · 10 Mbps', width: 1920, height: 1080, maxBitrate: 10_000_000 },
  { id: '720p', label: '720p · 4 Mbps', width: 1280, height: 720, maxBitrate: 4_000_000 },
  { id: '480p', label: '480p · 1.5 Mbps', width: 854, height: 480, maxBitrate: 1_500_000 },
  { id: '360p', label: '360p · 0.7 Mbps', width: 640, height: 360, maxBitrate: 700_000 },
];

/** Original followed by the ladder: every choice the quality menu can offer. */
export const QUALITY_PRESETS: QualityPreset[] = [ORIGINAL_PRESET, ...QUALITY_LADDER];

/** Share of measured throughput a stream may use, leaving headroom for jitter and other traffic. */
export const THROUGHPUT_HEADROOM = 0.8;
/** Hard cap on how long the start-up probe may take. */
export const PROBE_TIMEOUT_MS = 1500;
/** A probe result is reused by later plays in the same tab for this long. */
export const PROBE_CACHE_MS = 10 * 60 * 1000;
/** Stall rules: STALL_COUNT stalls within STALL_WINDOW_MS, or one stall longer than LONG_STALL_MS. */
export const STALL_COUNT = 2;
export const STALL_WINDOW_MS = 60_000;
export const LONG_STALL_MS = 5_000;
/** Stalls right after a (re)negotiation or seek are expected buffering, not a slow network. */
export const STALL_GRACE_MS = 8_000;

const PROBE_CACHE_KEY = 'lune_net_probe';

export interface NetworkProbe {
  remote: boolean;
  /** Measured throughput in bits/s; absent on LAN or when the measurement was too small to trust. */
  throughputBps?: number;
}

function readCachedProbe(now: number): NetworkProbe | null {
  try {
    const raw = sessionStorage.getItem(PROBE_CACHE_KEY);
    if (!raw) return null;
    const v = JSON.parse(raw) as { at?: number; remote?: boolean; bps?: number };
    if (typeof v.at !== 'number' || now - v.at > PROBE_CACHE_MS || now < v.at) return null;
    return { remote: Boolean(v.remote), throughputBps: typeof v.bps === 'number' && v.bps > 0 ? v.bps : undefined };
  } catch {
    return null;
  }
}

/**
 * Forgets the cached probe result. Called after an auto step-down, so the next play (next
 * episode, autoplay or another title) measures the connection again instead of reusing a
 * reading that proved too optimistic.
 */
export function clearCachedProbe() {
  try {
    sessionStorage.removeItem(PROBE_CACHE_KEY);
  } catch {
    // storage unavailable: nothing cached
  }
}

function writeCachedProbe(p: NetworkProbe, now: number) {
  try {
    sessionStorage.setItem(PROBE_CACHE_KEY, JSON.stringify({ at: now, remote: p.remote, bps: p.throughputBps }));
  } catch {
    // storage unavailable: just probe again next time
  }
}

/**
 * Asks the server whether this client is remote and, if so, measures throughput by timing the
 * probe body for at most PROBE_TIMEOUT_MS. Returns null when the probe fails; callers then play
 * without a client limit and rely on the server's limits. Never throws.
 */
export async function probeNetwork(): Promise<NetworkProbe | null> {
  const started = performance.now();
  const cached = readCachedProbe(Date.now());
  if (cached) return cached;

  const ctrl = new AbortController();
  const timer = window.setTimeout(() => ctrl.abort(), PROBE_TIMEOUT_MS);
  try {
    const res = await fetch('/api/v1/playback/probe', { credentials: 'include', cache: 'no-store', signal: ctrl.signal });
    if (!res.ok) return null;
    const network = res.headers.get('X-Lune-Network');
    if (network !== 'remote') {
      if (network !== 'lan') return null; // an older server without the probe
      ctrl.abort();
      const lan: NetworkProbe = { remote: false };
      writeCachedProbe(lan, Date.now());
      return lan;
    }
    // Time from the first body byte so connection set-up and server latency don't count.
    let firstAt = 0;
    let bytesAfterFirst = 0;
    let total = 0;
    const reader = res.body?.getReader();
    if (reader) {
      try {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          const now = performance.now();
          total += value.byteLength;
          if (firstAt === 0) firstAt = now;
          else bytesAfterFirst += value.byteLength;
        }
      } catch {
        // aborted at the deadline: use what arrived
      }
    }
    const end = performance.now();
    let bps: number | undefined;
    const bodyMs = firstAt > 0 ? end - firstAt : 0;
    if (bodyMs >= 100 && bytesAfterFirst >= 64 * 1024) {
      bps = (bytesAfterFirst * 8) / (bodyMs / 1000);
    } else if (total >= 64 * 1024 && end - started > 0) {
      // Too quick to time the body alone: count the whole request (an underestimate, so safe).
      bps = (total * 8) / ((end - started) / 1000);
    }
    const out: NetworkProbe = { remote: true, throughputBps: bps };
    writeCachedProbe(out, Date.now());
    return out;
  } catch {
    return null;
  } finally {
    window.clearTimeout(timer);
  }
}

/**
 * Original plus the rungs at or below the source resolution (all of them when the size is
 * unknown). Width counts too, so a 1920x800 scope film still offers 1080p.
 */
export function presetsForSource(srcW: number, srcH: number): QualityPreset[] {
  if (!srcW && !srcH) return QUALITY_PRESETS;
  return QUALITY_PRESETS.filter(
    (p) => !p.height || (p.width && srcW >= p.width * 0.9) || srcH >= p.height * 0.9,
  );
}

/** A rung at or above the source's bitrate and resolution would only waste a transcode: it means Original. */
export function presetMeansOriginal(preset: QualityPreset, sourceBitrate?: number, sourceHeight?: number): boolean {
  if (!preset.maxBitrate) return true;
  if (!sourceBitrate || sourceBitrate > preset.maxBitrate) return false;
  return !sourceHeight || !preset.height || sourceHeight <= preset.height;
}

/** Presets (excluding Original) the source is large enough for, highest first. */
function transcodePresets(available: QualityPreset[]): QualityPreset[] {
  return available.filter((p) => p.maxBitrate).sort((a, b) => (b.maxBitrate ?? 0) - (a.maxBitrate ?? 0));
}

/**
 * Start preset for a remote session: null (Original) when the source bitrate already fits
 * under THROUGHPUT_HEADROOM x throughput, otherwise the highest preset that fits, or the lowest
 * preset when none does. Returns null without a measurement: the server limits still apply.
 */
export function pickStartPreset(
  available: QualityPreset[],
  throughputBps: number | undefined,
  sourceBitrate: number | undefined,
): QualityPreset | null {
  if (!throughputBps || throughputBps <= 0) return null;
  const budget = throughputBps * THROUGHPUT_HEADROOM;
  if (sourceBitrate && sourceBitrate <= budget) return null;
  const presets = transcodePresets(available);
  if (presets.length === 0) return null;
  return presets.find((p) => (p.maxBitrate ?? 0) <= budget) ?? presets[presets.length - 1];
}

/**
 * The preset one step below what the session plays now (its bitrate limit when a limit lowered
 * it, else the source bitrate), or null when it is already at the lowest preset.
 */
export function nextLowerPreset(
  available: QualityPreset[],
  plan: Pick<PlaybackPlan, 'limit_bitrate' | 'limited_by'>,
  sourceBitrate: number | undefined,
): QualityPreset | null {
  const current = plan.limited_by && plan.limit_bitrate ? plan.limit_bitrate : sourceBitrate;
  if (!current) return null;
  return transcodePresets(available).find((p) => (p.maxBitrate ?? 0) < current) ?? null;
}

/** Height of the highest rung under bps: the resolution the server uses for its own limits. */
function heightForBitrate(bps: number): number {
  const rung = QUALITY_LADDER.find((r) => (r.maxBitrate ?? 0) <= bps) ?? QUALITY_LADDER[QUALITY_LADDER.length - 1];
  return rung.height ?? 0;
}

export function formatMbps(bps: number): string {
  const mbps = bps / 1_000_000;
  return `${mbps >= 10 || Number.isInteger(mbps) ? Math.round(mbps) : mbps.toFixed(1)} Mbps`;
}

function heightLabel(h: number): string {
  return h >= 2000 ? '4K' : `${h}p`;
}

/** "1080p · 8 Mbps", or "Original" when nothing lowered the quality. */
export function describeCurrentQuality(
  plan: Pick<PlaybackPlan, 'limit_bitrate' | 'limited_by'> | null,
  sourceHeight: number,
): string {
  if (!plan?.limited_by || !plan.limit_bitrate) return 'Original';
  let h = heightForBitrate(plan.limit_bitrate);
  if (sourceHeight > 0) h = Math.min(h, sourceHeight);
  return `${heightLabel(h)} · ${formatMbps(plan.limit_bitrate)}`;
}

/**
 * Whether a step-down negotiation really lowered quality: the server limited the new plan below
 * the current limit (or below the source when the current stream had no limit). The server can
 * return the original instead, e.g. when no transcode slot is free.
 */
export function planIsLower(
  next: Pick<PlaybackPlan, 'limit_bitrate' | 'limited_by'>,
  current: Pick<PlaybackPlan, 'limit_bitrate'>,
  sourceBitrate?: number,
): boolean {
  const currentLimit = current.limit_bitrate || sourceBitrate || Infinity;
  return Boolean(next.limited_by) && !!next.limit_bitrate && next.limit_bitrate < currentLimit;
}

/**
 * Where to restart after an auto step-down. Its plan starts where the viewer was when it began
 * negotiating; if any seek happened since (Direct Play, in-window HLS, or one still inside its
 * debounce), adopting it would undo the seek. Returns null when the plan can be adopted as is,
 * otherwise the position (ms) to renegotiate at.
 */
export function stepDownRestartMs(seekGenAtStart: number, seekGenNow: number, currentSec: number): number | null {
  return seekGenNow === seekGenAtStart ? null : Math.max(0, Math.floor(currentSec * 1000));
}

/**
 * Counts rebuffering events and says when to step down: STALL_COUNT stalls within
 * STALL_WINDOW_MS, or one stall lasting LONG_STALL_MS. Stalls inside the grace period after a
 * (re)negotiation or seek are ignored.
 */
export class StallTracker {
  private stalls: number[] = [];
  private graceUntil = 0;
  private since: number | null = null;

  /** Call on every (re)negotiation and seek. */
  reset(now: number) {
    this.stalls = [];
    this.graceUntil = now + STALL_GRACE_MS;
    this.since = null;
  }

  /** The current stall is over: playback resumed, the video can play, or the viewer paused. */
  endStall() {
    this.since = null;
  }

  /** Whether a stall is in progress (a `waiting` event with no resume or pause since). */
  get stalling(): boolean {
    return this.since !== null;
  }

  /**
   * Records a `waiting` event; returns true when the stall count alone calls for a step-down.
   * A paused video is not starved, so it is never counted.
   */
  onStall(now: number, paused: boolean): boolean {
    if (paused) {
      this.since = null;
      return false;
    }
    if (this.since === null) this.since = now;
    if (now < this.graceUntil) return false;
    this.stalls = this.stalls.filter((t) => now - t < STALL_WINDOW_MS);
    this.stalls.push(now);
    if (this.stalls.length < STALL_COUNT) return false;
    this.since = null;
    return true;
  }

  /**
   * Whether the stall in progress has lasted LONG_STALL_MS outside the grace period (start-up
   * buffering that runs long past the grace period counts). Never while paused: pausing during
   * a stall ends it.
   */
  longStallDue(now: number, paused: boolean): boolean {
    if (paused) this.since = null;
    if (this.since === null) return false;
    if (now - Math.max(this.since, this.graceUntil) < LONG_STALL_MS) return false;
    this.since = null;
    return true;
  }
}
