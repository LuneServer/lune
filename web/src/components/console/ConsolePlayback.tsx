import { useEffect, useState, type FormEvent } from 'react';
import { AlertTriangle, CheckCircle2, Cpu, Info, Loader2, Save } from 'lucide-react';
import { api, ApiError, type StreamingConfig, type TranscoderStatus } from '../../lib/api';
import { Switch } from '../Switch';

function formatHWAccelBackend(hw?: string): string {
  switch ((hw ?? '').toLowerCase()) {
    case 'vaapi':
      return 'VA-API (Intel / AMD GPU)';
    case 'qsv':
      return 'Intel Quick Sync (QSV)';
    case 'nvenc':
      return 'NVIDIA NVENC';
    case 'videotoolbox':
      return 'Apple VideoToolbox';
    case 'software':
    case '':
      return 'Software (CPU · libx264)';
    default:
      return hw ?? 'Software';
  }
}

/**
 * Why a hardware encoder can't be used, or null when it can (or the probe status hasn't loaded,
 * in which case the switch stays usable). Probe notes read like
 * "vaapi: av1_vaapi unavailable (No usable encoding entrypoint found ...)".
 */
function encoderUnavailableReason(
  transcoder: TranscoderStatus | null,
  hwActive: boolean,
  codec: 'hevc' | 'av1',
): string | null {
  if (!transcoder) return null;
  if (codec === 'av1' ? transcoder.av1_encode : transcoder.hevc_encode) return null;
  const name = codec === 'av1' ? 'AV1' : 'HEVC';
  if (!hwActive) {
    return `Needs hardware acceleration. This server transcodes on the CPU, so every transcode uses H.264.`;
  }
  const marker = ' unavailable (';
  const note = transcoder.probe_notes?.find(
    (n) => n.includes(`${codec}_`) && n.includes(marker) && !n.includes('10-bit'),
  );
  const restart = 'Lune checks again on restart, e.g. after a driver update.';
  if (note && note.endsWith(')')) {
    const detail = note.slice(note.indexOf(marker) + marker.length, -1);
    return `This server's GPU or driver can't encode ${name} (${detail}). ${restart}`;
  }
  return `No hardware ${name} encoder was found on this server. ${restart}`;
}

const DEFAULT_CONFIG: StreamingConfig = {
  max_global_transcodes: 0,
  max_user_transcodes: 3,
  idle_timeout_minutes: 10,
  introdb_enabled: true,
  allow_hevc_encode: true,
  allow_av1_encode: false,
};

function normalizeStreamingConfig(raw?: Partial<StreamingConfig> | null): StreamingConfig {
  const maxGlobal =
    typeof raw?.max_global_transcodes === 'number' && Number.isFinite(raw.max_global_transcodes)
      ? Math.max(0, Math.trunc(raw.max_global_transcodes))
      : DEFAULT_CONFIG.max_global_transcodes;
  const maxUser =
    typeof raw?.max_user_transcodes === 'number' && Number.isFinite(raw.max_user_transcodes)
      ? Math.max(0, Math.trunc(raw.max_user_transcodes))
      : DEFAULT_CONFIG.max_user_transcodes;
  const idleMinutes =
    typeof raw?.idle_timeout_minutes === 'number' && Number.isFinite(raw.idle_timeout_minutes)
      ? Math.min(120, Math.max(1, Math.trunc(raw.idle_timeout_minutes)))
      : DEFAULT_CONFIG.idle_timeout_minutes;

  return {
    max_global_transcodes: maxGlobal,
    max_user_transcodes: maxUser,
    idle_timeout_minutes: idleMinutes,
    introdb_enabled: raw?.introdb_enabled ?? DEFAULT_CONFIG.introdb_enabled,
    allow_hevc_encode: raw?.allow_hevc_encode ?? DEFAULT_CONFIG.allow_hevc_encode,
    allow_av1_encode: raw?.allow_av1_encode ?? DEFAULT_CONFIG.allow_av1_encode,
  };
}

export function ConsolePlayback() {
  const [globalUnlimited, setGlobalUnlimited] = useState(true);
  const [globalLimitInput, setGlobalLimitInput] = useState('4');

  const [userUnlimited, setUserUnlimited] = useState(false);
  const [userLimitInput, setUserLimitInput] = useState('3');

  const [idleTimeoutInput, setIdleTimeoutInput] = useState('10');
  const [introDBEnabled, setIntroDBEnabled] = useState(true);
  const [allowHEVCEncode, setAllowHEVCEncode] = useState(true);
  const [allowAV1Encode, setAllowAV1Encode] = useState(false);
  const [transcoder, setTranscoder] = useState<TranscoderStatus | null>(null);

  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState('');
  const [savedLive, setSavedLive] = useState(false);

  function applyConfigToForm(cfg: StreamingConfig) {
    if (cfg.max_global_transcodes <= 0) {
      setGlobalUnlimited(true);
    } else {
      setGlobalUnlimited(false);
      setGlobalLimitInput(String(cfg.max_global_transcodes));
    }

    if (cfg.max_user_transcodes <= 0) {
      setUserUnlimited(true);
    } else {
      setUserUnlimited(false);
      setUserLimitInput(String(cfg.max_user_transcodes));
    }

    setIdleTimeoutInput(String(cfg.idle_timeout_minutes));
    setIntroDBEnabled(cfg.introdb_enabled ?? true);
    setAllowHEVCEncode(cfg.allow_hevc_encode ?? true);
    setAllowAV1Encode(cfg.allow_av1_encode ?? false);
  }

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setErr('');
    api
      .adminGetStreamingConfig()
      .then((res) => {
        if (!cancelled) {
          applyConfigToForm(normalizeStreamingConfig(res));
          setTranscoder(res.transcoder ?? null);
        }
      })
      .catch((error) => {
        if (!cancelled) {
          setErr(error instanceof ApiError ? error.message : 'Failed to load playback settings');
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  function clearFeedback() {
    if (savedLive) setSavedLive(false);
    if (err) setErr('');
  }

  async function handleSave(e: FormEvent) {
    e.preventDefault();
    setErr('');
    setSavedLive(false);

    let maxGlobal = 0;
    if (!globalUnlimited) {
      const parsed = Number.parseInt(globalLimitInput.trim(), 10);
      if (!Number.isFinite(parsed) || parsed < 1) {
        setErr('Server-wide concurrent transcodes must be at least 1, or switch to Unlimited.');
        return;
      }
      maxGlobal = parsed;
    }

    let maxUser = 0;
    if (!userUnlimited) {
      const parsed = Number.parseInt(userLimitInput.trim(), 10);
      if (!Number.isFinite(parsed) || parsed < 1) {
        setErr('Per-user concurrent transcodes must be at least 1, or switch to Unlimited.');
        return;
      }
      maxUser = parsed;
    }

    const idleMinutes = Number.parseInt(idleTimeoutInput.trim(), 10);
    if (!Number.isFinite(idleMinutes) || idleMinutes < 1 || idleMinutes > 120) {
      setErr('Idle transcode timeout must be between 1 and 120 minutes.');
      return;
    }

    setSaving(true);
    try {
      const payload: StreamingConfig = {
        max_global_transcodes: maxGlobal,
        max_user_transcodes: maxUser,
        idle_timeout_minutes: idleMinutes,
        introdb_enabled: introDBEnabled,
        allow_hevc_encode: allowHEVCEncode,
        allow_av1_encode: allowAV1Encode,
      };
      const savedRes = await api.adminSaveStreamingConfig(payload);
      const saved = normalizeStreamingConfig(savedRes);
      applyConfigToForm(saved);
      if (savedRes.transcoder) {
        setTranscoder(savedRes.transcoder);
      }
      setSavedLive(true);
    } catch (error) {
      setErr(error instanceof ApiError ? error.message : 'Failed to save playback settings');
    } finally {
      setSaving(false);
    }
  }

  if (loading) {
    return (
      <div className="rounded-xl bg-surface border border-tone/[0.08] p-8 flex items-center justify-center gap-2 text-sm text-ink-secondary">
        <Loader2 className="w-4 h-4 animate-spin" />
        Loading playback settings…
      </div>
    );
  }

  const hwActive = Boolean(
    transcoder?.ffmpeg_available && transcoder.hw_accel && transcoder.hw_accel !== 'software',
  );
  const hevcUnavailable = encoderUnavailableReason(transcoder, hwActive, 'hevc');
  const av1Unavailable = encoderUnavailableReason(transcoder, hwActive, 'av1');

  return (
    <form onSubmit={handleSave} className="space-y-6">
      {/* Hardware Transcoding & Diagnostics Card */}
      {transcoder && (
        <div className="rounded-xl bg-surface border border-tone/[0.08] p-5 space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="flex items-start gap-2.5">
              <Cpu className="w-4 h-4 text-telemetry shrink-0 mt-0.5" />
              <div>
                <h2 className="text-base font-semibold text-ink">Transcoding Engine & Hardware Acceleration</h2>
                <p className="text-sm text-ink-secondary mt-0.5">
                  Detected FFmpeg encoder capabilities and HDR tone-mapping support on this server.
                </p>
              </div>
            </div>

            <span
              className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[13px] font-semibold shrink-0 self-start sm:self-auto ${
                !transcoder.ffmpeg_available
                  ? 'bg-danger/15 border border-danger/30 text-danger'
                  : hwActive
                    ? 'bg-healthy/15 border border-healthy/30 text-healthy'
                    : 'bg-warning/15 border border-warning/30 text-warning'
              }`}
            >
              {transcoder.ffmpeg_available ? (
                hwActive ? (
                  <CheckCircle2 className="w-3.5 h-3.5" />
                ) : (
                  <AlertTriangle className="w-3.5 h-3.5" />
                )
              ) : (
                <AlertTriangle className="w-3.5 h-3.5" />
              )}
              {!transcoder.ffmpeg_available
                ? 'FFmpeg Unavailable'
                : formatHWAccelBackend(transcoder.hw_accel)}
            </span>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-2.5 text-sm">
            <div className="rounded-lg bg-canvas/70 border border-tone/[0.08] px-3 py-2.5">
              <div className="text-xs uppercase tracking-wider text-ink-muted">Backend</div>
              <div className="text-ink font-medium mt-0.5">
                {transcoder.ffmpeg_available ? formatHWAccelBackend(transcoder.hw_accel) : 'Disabled'}
              </div>
            </div>

            <div className="rounded-lg bg-canvas/70 border border-tone/[0.08] px-3 py-2.5">
              <div className="text-xs uppercase tracking-wider text-ink-muted">Render Device</div>
              <div className="text-ink font-mono text-[13px] mt-0.5 truncate">
                {transcoder.vaapi_device || '—'}
              </div>
            </div>

            <div className="rounded-lg bg-canvas/70 border border-tone/[0.08] px-3 py-2.5">
              <div className="text-xs uppercase tracking-wider text-ink-muted">Hardware Encoders</div>
              <div className="text-ink font-medium mt-0.5">
                {!hwActive
                  ? 'H.264 (CPU)'
                  : [
                      'H.264',
                      transcoder.hevc_10bit_encode
                        ? 'HEVC (10-bit HDR)'
                        : transcoder.hevc_encode
                          ? 'HEVC (8-bit)'
                          : null,
                      transcoder.av1_10bit_encode
                        ? 'AV1 (10-bit)'
                        : transcoder.av1_encode
                          ? 'AV1 (8-bit)'
                          : null,
                    ]
                      .filter(Boolean)
                      .join(' · ')}
              </div>
            </div>

            <div className="rounded-lg bg-canvas/70 border border-tone/[0.08] px-3 py-2.5">
              <div className="text-xs uppercase tracking-wider text-ink-muted">HDR Tone-Mapping</div>
              <div className="text-ink font-medium mt-0.5">
                {transcoder.tonemap_vaapi
                  ? 'GPU (VA-API)'
                  : transcoder.hdr_tonemap
                    ? 'CPU (zscale)'
                    : 'Unavailable'}
              </div>
            </div>

            <div className="rounded-lg bg-canvas/70 border border-tone/[0.08] px-3 py-2.5">
              <div className="text-xs uppercase tracking-wider text-ink-muted">Dolby Vision</div>
              <div className="text-ink font-medium mt-0.5">
                {transcoder.libplacebo && transcoder.tonemap_vaapi ? (
                  <>
                    <div>HDR10 base layer: GPU (VA-API)</div>
                    <div>Profile 5: libplacebo</div>
                  </>
                ) : transcoder.libplacebo ? (
                  'libplacebo (GPU, Vulkan)'
                ) : transcoder.tonemap_vaapi || transcoder.hdr_tonemap ? (
                  'HDR10 base layer only (Profile 5 unsupported)'
                ) : (
                  'Unavailable'
                )}
              </div>
              <div className="text-xs text-ink-muted mt-1">Per-file path is chosen at playback time.</div>
            </div>
          </div>

          {transcoder.probe_notes && transcoder.probe_notes.length > 0 && (
            <div className="rounded-lg bg-canvas/70 border border-tone/[0.08] px-3.5 py-2.5 space-y-1.5">
              <div className="text-xs font-semibold uppercase tracking-wider text-ink-muted">
                Hardware Probe Diagnostics
              </div>
              <ul className="space-y-1 font-mono text-[13px] text-ink-secondary">
                {transcoder.probe_notes.map((note, idx) => (
                  <li key={idx} className="break-all">
                    {note}
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      )}

      {/* Transcoding Limits Card */}
      <div className="rounded-xl bg-surface border border-tone/[0.08] p-5 space-y-5">
        <div>
          <h2 className="text-base font-semibold text-ink">Transcoding Limits</h2>
          <p className="text-sm text-ink-secondary mt-0.5">
            Control concurrent FFmpeg transcode sessions and idle cleanup. Direct Play streams are
            unaffected.
          </p>
        </div>

        <div className="divide-y divide-tone/[0.08]">
          {/* Server-Wide Concurrent Transcodes */}
          <div className="py-4 first:pt-1 flex flex-col sm:flex-row sm:items-start justify-between gap-4">
            <div className="space-y-1 max-w-lg">
              <label
                htmlFor="lune-playback-global-limit"
                className="block text-sm font-medium text-ink"
              >
                Server-Wide Concurrent Transcodes
              </label>
              <p className="text-[13px] leading-relaxed text-ink-muted">
                Default: Unlimited (0). Set a cap to protect server CPU/GPU under heavy multi-user
                load.
              </p>
            </div>

            <div className="flex items-center gap-2.5 shrink-0">
              <div
                role="group"
                aria-label="Server-wide transcode limit mode"
                className="inline-flex items-center rounded-lg bg-canvas border border-hairline h-8 p-0.5"
              >
                <button
                  type="button"
                  aria-pressed={globalUnlimited}
                  onClick={() => {
                    setGlobalUnlimited(true);
                    clearFeedback();
                  }}
                  className={`h-full px-2.5 rounded-md text-sm font-medium transition-colors cursor-pointer ${
                    globalUnlimited
                      ? 'bg-elevated text-ink'
                      : 'text-ink-secondary hover:text-ink'
                  }`}
                >
                  Unlimited
                </button>
                <button
                  type="button"
                  aria-pressed={!globalUnlimited}
                  onClick={() => {
                    setGlobalUnlimited(false);
                    if (!globalLimitInput || Number.parseInt(globalLimitInput, 10) < 1) {
                      setGlobalLimitInput('4');
                    }
                    clearFeedback();
                  }}
                  className={`h-full px-2.5 rounded-md text-sm font-medium transition-colors cursor-pointer ${
                    !globalUnlimited
                      ? 'bg-elevated text-ink'
                      : 'text-ink-secondary hover:text-ink'
                  }`}
                >
                  Limit
                </button>
              </div>

              {!globalUnlimited && (
                <input
                  id="lune-playback-global-limit"
                  type="number"
                  min={1}
                  step={1}
                  inputMode="numeric"
                  value={globalLimitInput}
                  onChange={(e) => {
                    setGlobalLimitInput(e.target.value);
                    clearFeedback();
                  }}
                  aria-label="Maximum server-wide concurrent transcodes"
                  className="w-20 rounded-lg bg-canvas border border-hairline h-8 px-2.5 text-base sm:text-sm tabular-nums text-ink focus:outline-none focus:border-tone/50"
                />
              )}
            </div>
          </div>

          {/* Per-User Concurrent Transcodes */}
          <div className="py-4 flex flex-col sm:flex-row sm:items-start justify-between gap-4">
            <div className="space-y-1 max-w-lg">
              <label
                htmlFor="lune-playback-user-limit"
                className="block text-sm font-medium text-ink"
              >
                Per-User Concurrent Transcodes
              </label>
              <p className="text-[13px] leading-relaxed text-ink-muted">
                Limits how many simultaneous transcodes a single account can run at once.
              </p>
            </div>

            <div className="flex items-center gap-2.5 shrink-0">
              <div
                role="group"
                aria-label="Per-user transcode limit mode"
                className="inline-flex items-center rounded-lg bg-canvas border border-hairline h-8 p-0.5"
              >
                <button
                  type="button"
                  aria-pressed={userUnlimited}
                  onClick={() => {
                    setUserUnlimited(true);
                    clearFeedback();
                  }}
                  className={`h-full px-2.5 rounded-md text-sm font-medium transition-colors cursor-pointer ${
                    userUnlimited
                      ? 'bg-elevated text-ink'
                      : 'text-ink-secondary hover:text-ink'
                  }`}
                >
                  Unlimited
                </button>
                <button
                  type="button"
                  aria-pressed={!userUnlimited}
                  onClick={() => {
                    setUserUnlimited(false);
                    if (!userLimitInput || Number.parseInt(userLimitInput, 10) < 1) {
                      setUserLimitInput('3');
                    }
                    clearFeedback();
                  }}
                  className={`h-full px-2.5 rounded-md text-sm font-medium transition-colors cursor-pointer ${
                    !userUnlimited
                      ? 'bg-elevated text-ink'
                      : 'text-ink-secondary hover:text-ink'
                  }`}
                >
                  Limit
                </button>
              </div>

              {!userUnlimited && (
                <input
                  id="lune-playback-user-limit"
                  type="number"
                  min={1}
                  step={1}
                  inputMode="numeric"
                  value={userLimitInput}
                  onChange={(e) => {
                    setUserLimitInput(e.target.value);
                    clearFeedback();
                  }}
                  aria-label="Maximum per-user concurrent transcodes"
                  className="w-20 rounded-lg bg-canvas border border-hairline h-8 px-2.5 text-base sm:text-sm tabular-nums text-ink focus:outline-none focus:border-tone/50"
                />
              )}
            </div>
          </div>

          {/* Idle Transcode Timeout */}
          <div className="py-4 last:pb-1 flex flex-col sm:flex-row sm:items-start justify-between gap-4">
            <div className="space-y-1 max-w-lg">
              <label
                htmlFor="lune-playback-idle-timeout"
                className="block text-sm font-medium text-ink"
              >
                Idle Transcode Timeout (minutes)
              </label>
              <p className="text-[13px] leading-relaxed text-ink-muted">
                Automatically stops abandoned transcode sessions and frees scratch disk space after
                this many minutes of inactivity.
              </p>
            </div>

            <div className="flex items-center gap-2 shrink-0">
              <input
                id="lune-playback-idle-timeout"
                type="number"
                min={1}
                max={120}
                step={1}
                required
                inputMode="numeric"
                value={idleTimeoutInput}
                onChange={(e) => {
                  setIdleTimeoutInput(e.target.value);
                  clearFeedback();
                }}
                className="w-20 rounded-lg bg-canvas border border-hairline h-8 px-2.5 text-base sm:text-sm tabular-nums text-ink focus:outline-none focus:border-tone/50"
              />
              <span className="text-sm text-ink-muted tabular-nums">min</span>
            </div>
          </div>

          {/* Hardware HEVC & 10-bit HDR Encoding */}
          <div className="py-4 flex flex-col sm:flex-row sm:items-start justify-between gap-4">
            <div className="space-y-1 max-w-lg">
              <div className="text-sm font-medium text-ink">Hardware HEVC &amp; 10-bit HDR Transcoding</div>
              <p className="text-[13px] leading-relaxed text-ink-muted">
                Encode transcoded streams with hardware HEVC for clients that can play it, and
                preserve 10-bit HDR without tone-mapping when transcoding is triggered only by
                bitrate limits or subtitle burn-in. Other clients get H.264.
              </p>
              {hevcUnavailable && <EncoderUnavailable reason={hevcUnavailable} />}
            </div>
            <Switch
              checked={hevcUnavailable ? false : allowHEVCEncode}
              disabled={Boolean(hevcUnavailable)}
              loading={loading}
              onChange={(v) => {
                setAllowHEVCEncode(v);
                clearFeedback();
              }}
              label="Hardware HEVC and 10-bit HDR transcoding"
            />
          </div>

          {/* Hardware AV1 Encoding */}
          <div className="py-4 flex flex-col sm:flex-row sm:items-start justify-between gap-4">
            <div className="space-y-1 max-w-lg">
              <div className="text-sm font-medium text-ink">Hardware AV1 Transcoding</div>
              <p className="text-[13px] leading-relaxed text-ink-muted">
                Prefer hardware AV1 for clients that can play it. Other clients get HEVC when it is
                on and they support it, otherwise H.264.
              </p>
              {av1Unavailable && <EncoderUnavailable reason={av1Unavailable} />}
            </div>
            <Switch
              checked={av1Unavailable ? false : allowAV1Encode}
              disabled={Boolean(av1Unavailable)}
              loading={loading}
              onChange={(v) => {
                setAllowAV1Encode(v);
                clearFeedback();
              }}
              label="Hardware AV1 transcoding"
            />
          </div>

          {/* Community skip segments (TheIntroDB + IntroDB) */}
          <div className="py-4 last:pb-1 flex flex-col sm:flex-row sm:items-start justify-between gap-4">
            <div className="space-y-1 max-w-lg">
              <div className="text-sm font-medium text-ink">Community Skip Timestamps</div>
              <p className="text-[13px] leading-relaxed text-ink-muted">
                Looks up intro, recap, credits and preview timestamps on TheIntroDB (theintrodb.org) and
                IntroDB (introdb.app) for anything the file&apos;s own chapter markers don&apos;t cover. Only the
                title&apos;s TMDB or IMDb ID, season/episode numbers and runtime are sent; results are cached.
                Chapter markers in the file always work.
              </p>
            </div>
            <Switch
              checked={introDBEnabled}
              loading={loading}
              onChange={(v) => {
                setIntroDBEnabled(v);
                clearFeedback();
              }}
              label="Community skip timestamps from TheIntroDB and IntroDB"
            />
          </div>
        </div>

        <div className="rounded-lg bg-canvas/70 border border-tone/[0.08] px-3.5 py-2.5 text-sm text-ink-secondary flex items-start gap-2.5">
          <Info className="w-4 h-4 text-telemetry shrink-0 mt-0.5" />
          <span>
            Changes apply immediately to new transcode sessions. Active streams continue uninterrupted
            and can be managed from <strong className="text-ink">Overview</strong>.
          </span>
        </div>
      </div>

      {/* Feedback Banners */}
      {err && (
        <div className="rounded-lg bg-danger/10 border border-danger/30 px-3.5 py-2.5 text-sm text-danger">
          {err}
        </div>
      )}

      {savedLive && (
        <div className="rounded-lg bg-healthy/10 border border-healthy/30 px-3.5 py-2.5 text-sm text-healthy flex items-center gap-2">
          <CheckCircle2 className="w-4 h-4 shrink-0" />
          Settings saved and applied live — no restart required.
        </div>
      )}

      {/* Save Action */}
      <div className="flex justify-end">
        <button
          type="submit"
          disabled={saving}
          className="inline-flex items-center gap-1.5 rounded-lg bg-accent hover:bg-accent-hover disabled:opacity-50 text-on-accent font-semibold text-sm h-10 px-4 transition-colors cursor-pointer"
        >
          {saving ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Save className="w-3.5 h-3.5" />}
          Save Playback Settings
        </button>
      </div>
    </form>
  );
}

function EncoderUnavailable({ reason }: { reason: string }) {
  return (
    <p className="flex items-start gap-1.5 pt-1 text-[13px] leading-relaxed text-ink-secondary">
      <AlertTriangle className="w-3.5 h-3.5 text-warning shrink-0 mt-[3px]" />
      <span className="break-words">{reason}</span>
    </p>
  );
}
