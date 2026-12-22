import { useEffect, useState, type FormEvent } from 'react';
import { AlertTriangle, CheckCircle2, ChevronDown, Loader2, Save } from 'lucide-react';
import { api, ApiError, type StreamingConfig, type TranscoderStatus } from '../../lib/api';
import { QUALITY_LADDER, formatMbps } from '../../lib/autoQuality';
import { formatServerError } from '../../lib/errorMessage';
import { Switch } from '../Switch';
import { LearnMore } from './LearnMore';
import { PANEL, PanelHeader, StatusDot } from './ui';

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

// Lowest rung of the quality ladder: what a remote stream gets when the upload budget is full.
const REMOTE_FLOOR = formatMbps(QUALITY_LADDER[QUALITY_LADDER.length - 1].maxBitrate ?? 0);

const DEFAULT_CONFIG: StreamingConfig = {
  transcoding_enabled: true,
  remote_budget_mbps: 0,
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

  const budget =
    typeof raw?.remote_budget_mbps === 'number' && Number.isFinite(raw.remote_budget_mbps)
      ? Math.max(0, Math.trunc(raw.remote_budget_mbps))
      : 0;

  return {
    transcoding_enabled: raw?.transcoding_enabled ?? DEFAULT_CONFIG.transcoding_enabled,
    remote_budget_mbps: budget,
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

  const [transcodingEnabled, setTranscodingEnabled] = useState(true);
  // The saved value, for the engine panel (the switch may hold an unsaved change).
  const [savedTranscoding, setSavedTranscoding] = useState(true);
  const [budgetOn, setBudgetOn] = useState(false);
  const [budgetInput, setBudgetInput] = useState('20');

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

    setTranscodingEnabled(cfg.transcoding_enabled ?? true);
    setSavedTranscoding(cfg.transcoding_enabled ?? true);
    if ((cfg.remote_budget_mbps ?? 0) > 0) {
      setBudgetOn(true);
      setBudgetInput(String(cfg.remote_budget_mbps));
    } else {
      setBudgetOn(false);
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
          setErr(
            error instanceof ApiError
              ? formatServerError(error.message, 'Couldn’t load playback settings.')
              : 'Couldn’t load playback settings.',
          );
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

    let budgetMbps = 0;
    if (budgetOn) {
      const parsed = Number.parseInt(budgetInput.trim(), 10);
      if (!Number.isFinite(parsed) || parsed < 1 || parsed > 100000) {
        setErr('Remote upload budget must be between 1 and 100000 Mbps, or switch it off.');
        return;
      }
      budgetMbps = parsed;
    }

    setSaving(true);
    try {
      const payload: StreamingConfig = {
        transcoding_enabled: transcodingEnabled,
        remote_budget_mbps: budgetMbps,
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
      setErr(
        error instanceof ApiError
          ? formatServerError(error.message, 'Couldn’t save playback settings.')
          : 'Couldn’t save playback settings.',
      );
    } finally {
      setSaving(false);
    }
  }

  if (loading) {
    return (
      <div className="rounded-[24px] bg-surface border border-tone/[0.08] p-8 flex items-center justify-center gap-2 text-sm text-ink-secondary">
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
      {/* Transcoding engine: what this server's FFmpeg can do, as label / value rows. */}
      {transcoder && (
        <section className={`${PANEL} p-5 sm:p-6`}>
          <PanelHeader
            title="Transcoding engine"
            detail="Detected FFmpeg encoders and HDR tone-mapping on this server."
            stackOnMobile
            actions={
              <span className="inline-flex items-center gap-2 text-sm font-medium text-ink">
                <StatusDot
                  tone={
                    !transcoder.ffmpeg_available ? 'danger' : !savedTranscoding ? 'idle' : hwActive ? 'healthy' : 'warning'
                  }
                />
                {!transcoder.ffmpeg_available
                  ? 'FFmpeg unavailable'
                  : !savedTranscoding
                    ? 'Transcoding off'
                    : hwActive
                      ? 'Hardware acceleration on'
                      : 'Software only'}
              </span>
            }
          />
          {transcoder.ffmpeg_available && !savedTranscoding && (
            <p className="mb-2 text-[13px] leading-relaxed text-ink-secondary">
              {hwActive ? 'Hardware is detected, but ' : ''}Transcoding is turned off below, so this server
              never re-encodes video. FFmpeg is still used for Direct Stream, audio conversion and subtitles.
            </p>
          )}
          <dl className="divide-y divide-tone/[0.06] text-sm -mb-2">
            {([
              ['Backend', transcoder.ffmpeg_available ? formatHWAccelBackend(transcoder.hw_accel) : 'Disabled'],
              ['Render device', transcoder.vaapi_device ? <span className="font-mono text-[13px]">{transcoder.vaapi_device}</span> : '–'],
              [
                'Hardware encoders',
                !hwActive
                  ? 'H.264 (CPU)'
                  : [
                      'H.264',
                      transcoder.hevc_10bit_encode ? 'HEVC (10-bit HDR)' : transcoder.hevc_encode ? 'HEVC (8-bit)' : null,
                      transcoder.av1_10bit_encode ? 'AV1 (10-bit)' : transcoder.av1_encode ? 'AV1 (8-bit)' : null,
                    ]
                      .filter(Boolean)
                      .join(' · '),
              ],
              [
                'HDR tone-mapping',
                transcoder.tonemap_vaapi ? 'GPU (VA-API)' : transcoder.hdr_tonemap ? 'CPU (zscale)' : 'Unavailable',
              ],
              [
                'Dolby Vision',
                transcoder.libplacebo && transcoder.tonemap_vaapi
                  ? 'HDR10 base layer on GPU (VA-API) · Profile 5 via libplacebo'
                  : transcoder.libplacebo
                    ? 'libplacebo (GPU, Vulkan)'
                    : transcoder.tonemap_vaapi || transcoder.hdr_tonemap
                      ? 'HDR10 base layer only (Profile 5 unsupported)'
                      : 'Unavailable',
              ],
            ] as [string, React.ReactNode][]).map(([label, value]) => (
              <div key={label} className="flex flex-col sm:flex-row sm:items-baseline sm:justify-between gap-0.5 sm:gap-6 py-2.5">
                <dt className="text-ink-secondary shrink-0">{label}</dt>
                <dd className="text-ink font-medium sm:text-right">{value}</dd>
              </div>
            ))}
          </dl>
          {transcoder.probe_notes && transcoder.probe_notes.length > 0 && (
            <details className="group mt-2 border-t border-tone/[0.06] pt-1">
              <summary className="flex items-center justify-between min-h-11 text-sm text-ink-secondary hover:text-ink cursor-pointer list-none rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55">
                Hardware probe diagnostics
                <ChevronDown className="w-4 h-4 transition-transform group-open:rotate-180" aria-hidden="true" />
              </summary>
              <ul className="pb-1 space-y-1 font-mono text-[13px] text-ink-secondary">
                {transcoder.probe_notes.map((note, idx) => (
                  <li key={idx} className="break-all">
                    {note}
                  </li>
                ))}
              </ul>
            </details>
          )}
        </section>
      )}

      {/* Transcoding Limits Card */}
      <div className={`${PANEL} p-5 sm:p-6 space-y-5`}>
        <div>
          <h2 className="text-[17px] font-semibold tracking-[-0.01em] text-ink">Transcoding & playback</h2>
          <p className="text-sm text-ink-secondary mt-0.5">
            Direct Play streams are never affected by these limits.
          </p>
        </div>

        <div className="divide-y divide-tone/[0.08]">
          {/* Server-wide transcoding switch */}
          <div className="py-4 first:pt-1 flex items-start justify-between gap-4">
            <div className="min-w-0 flex-1 max-w-lg">
              <div className="text-sm font-medium text-ink">Transcoding</div>
              <p className="text-[13px] leading-relaxed text-ink-secondary mt-0.5">
                Convert video on the fly when a device can’t play the original or needs a smaller stream.
              </p>
              <LearnMore>
                <p>
                  When off, Lune only uses Direct Play and Direct Stream (audio can still be converted). Quality
                  choices, picture subtitle burn-in, and remote limits are unavailable, and files a device can’t
                  decode won’t play there.
                </p>
              </LearnMore>
            </div>
            <Switch
              checked={transcodingEnabled}
              loading={loading}
              onChange={(v) => {
                setTranscodingEnabled(v);
                clearFeedback();
              }}
              label="Transcoding"
            />
          </div>

          {/* Remote upload budget */}
          <div className="py-4 flex flex-col sm:flex-row sm:items-start justify-between gap-4">
            <div className="min-w-0 flex-1 max-w-lg">
              <label htmlFor="lune-playback-remote-budget" className="block text-sm font-medium text-ink">
                Remote upload budget
              </label>
              <p className="text-[13px] leading-relaxed text-ink-secondary mt-0.5">
                Share a total upload cap across everyone watching away from home.
              </p>
              <LearnMore>
                <p>
                  Each new remote stream gets what’s left, never less than {REMOTE_FLOOR}: a full budget lowers
                  quality rather than stopping playback. Around 80% of your upload speed works well, and home
                  network playback is never limited. Default: off.
                </p>
                <p>
                  Applies only when transcoding is on and a transcode slot is free; downloads are not limited.
                </p>
              </LearnMore>
            </div>

            <div className="flex items-center gap-2.5 shrink-0">
              <div
                role="group"
                aria-label="Remote upload budget mode"
                className="inline-flex items-center gap-0.5 rounded-full bg-tone/[0.06] h-11 p-1"
              >
                <button
                  type="button"
                  aria-pressed={!budgetOn}
                  onClick={() => {
                    setBudgetOn(false);
                    clearFeedback();
                  }}
                  className={`h-full px-3.5 rounded-full text-sm font-medium transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55 ${
                    !budgetOn ? 'bg-ink text-canvas' : 'text-ink-secondary hover:text-ink'
                  }`}
                >
                  Off
                </button>
                <button
                  type="button"
                  aria-pressed={budgetOn}
                  onClick={() => {
                    setBudgetOn(true);
                    if (!budgetInput || Number.parseInt(budgetInput, 10) < 1) setBudgetInput('20');
                    clearFeedback();
                  }}
                  className={`h-full px-3.5 rounded-full text-sm font-medium transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55 ${
                    budgetOn ? 'bg-ink text-canvas' : 'text-ink-secondary hover:text-ink'
                  }`}
                >
                  Limit
                </button>
              </div>

              {budgetOn && (
                <>
                  <input
                    id="lune-playback-remote-budget"
                    type="number"
                    min={1}
                    max={100000}
                    step={1}
                    inputMode="numeric"
                    value={budgetInput}
                    onChange={(e) => {
                      setBudgetInput(e.target.value);
                      clearFeedback();
                    }}
                    aria-label="Remote upload budget in megabits per second"
                    className="w-20 rounded-xl bg-canvas border border-tone/12 h-11 px-3 text-base sm:text-sm tabular-nums text-ink focus:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
                  />
                  <span className="text-sm text-ink-secondary">Mbps</span>
                </>
              )}
            </div>
          </div>

          {/* Server-Wide Concurrent Transcodes */}
          <div className="py-4 flex flex-col sm:flex-row sm:items-start justify-between gap-4">
            <div className="min-w-0 flex-1 max-w-lg">
              <label
                htmlFor="lune-playback-global-limit"
                className="block text-sm font-medium text-ink"
              >
                Server-wide transcode limit
              </label>
              <p className="text-[13px] leading-relaxed text-ink-secondary mt-0.5">
                Maximum video conversions running across the whole server at once.
              </p>
              <LearnMore>
                <p>Default: unlimited. Set a cap to protect server CPU and GPU under heavy multi-user load.</p>
              </LearnMore>
            </div>

            <div className="flex items-center gap-2.5 shrink-0">
              <div
                role="group"
                aria-label="Server-wide transcode limit mode"
                className="inline-flex items-center gap-0.5 rounded-full bg-tone/[0.06] h-11 p-1"
              >
                <button
                  type="button"
                  aria-pressed={globalUnlimited}
                  onClick={() => {
                    setGlobalUnlimited(true);
                    clearFeedback();
                  }}
                  className={`h-full px-3.5 rounded-full text-sm font-medium transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55 ${
                    globalUnlimited
                      ? 'bg-ink text-canvas'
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
                  className={`h-full px-3.5 rounded-full text-sm font-medium transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55 ${
                    !globalUnlimited
                      ? 'bg-ink text-canvas'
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
                  className="w-20 rounded-xl bg-canvas border border-tone/12 h-11 px-3 text-base sm:text-sm tabular-nums text-ink focus:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
                />
              )}
            </div>
          </div>

          {/* Per-User Concurrent Transcodes */}
          <div className="py-4 flex flex-col sm:flex-row sm:items-start justify-between gap-4">
            <div className="min-w-0 flex-1 max-w-lg">
              <label
                htmlFor="lune-playback-user-limit"
                className="block text-sm font-medium text-ink"
              >
                Per-user transcode limit
              </label>
              <p className="text-[13px] leading-relaxed text-ink-secondary mt-0.5">
                Maximum video conversions one account can run at the same time.
              </p>
            </div>

            <div className="flex items-center gap-2.5 shrink-0">
              <div
                role="group"
                aria-label="Per-user transcode limit mode"
                className="inline-flex items-center gap-0.5 rounded-full bg-tone/[0.06] h-11 p-1"
              >
                <button
                  type="button"
                  aria-pressed={userUnlimited}
                  onClick={() => {
                    setUserUnlimited(true);
                    clearFeedback();
                  }}
                  className={`h-full px-3.5 rounded-full text-sm font-medium transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55 ${
                    userUnlimited
                      ? 'bg-ink text-canvas'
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
                  className={`h-full px-3.5 rounded-full text-sm font-medium transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55 ${
                    !userUnlimited
                      ? 'bg-ink text-canvas'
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
                  className="w-20 rounded-xl bg-canvas border border-tone/12 h-11 px-3 text-base sm:text-sm tabular-nums text-ink focus:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
                />
              )}
            </div>
          </div>

          {/* Idle Transcode Timeout */}
          <div className="py-4 last:pb-1 flex flex-col sm:flex-row sm:items-start justify-between gap-4">
            <div className="min-w-0 flex-1 max-w-lg">
              <label
                htmlFor="lune-playback-idle-timeout"
                className="block text-sm font-medium text-ink"
              >
                Idle transcode timeout
              </label>
              <p className="text-[13px] leading-relaxed text-ink-secondary mt-0.5">
                Stop abandoned conversions and free temporary space after inactivity.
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
                className="w-20 rounded-xl bg-canvas border border-tone/12 h-11 px-3 text-base sm:text-sm tabular-nums text-ink focus:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
              />
              <span className="text-sm text-ink-secondary tabular-nums">min</span>
            </div>
          </div>

          {/* Hardware HEVC & 10-bit HDR Encoding */}
          <div className="py-4 flex items-start justify-between gap-4">
            <div className="min-w-0 flex-1 max-w-lg">
              <div className="text-sm font-medium text-ink">Hardware HEVC and 10-bit HDR</div>
              <p className="text-[13px] leading-relaxed text-ink-secondary mt-0.5">
                Use hardware HEVC for compatible devices and keep 10-bit HDR when possible.
              </p>
              <LearnMore>
                <p>
                  Preserves 10-bit HDR without tone-mapping when transcoding is triggered only by bitrate limits or
                  subtitle burn-in. Other devices fall back to H.264.
                </p>
              </LearnMore>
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
              label="Hardware HEVC and 10-bit HDR"
            />
          </div>

          {/* Hardware AV1 Encoding */}
          <div className="py-4 flex items-start justify-between gap-4">
            <div className="min-w-0 flex-1 max-w-lg">
              <div className="text-sm font-medium text-ink">Hardware AV1</div>
              <p className="text-[13px] leading-relaxed text-ink-secondary mt-0.5">
                Prefer hardware AV1 for devices that support it.
              </p>
              <LearnMore>
                <p>Other devices get HEVC when enabled and supported, otherwise H.264.</p>
              </LearnMore>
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
              label="Hardware AV1"
            />
          </div>

          {/* Community skip segments (TheIntroDB + IntroDB) */}
          <div className="py-4 last:pb-1 flex items-start justify-between gap-4">
            <div className="min-w-0 flex-1 max-w-lg">
              <div className="text-sm font-medium text-ink">Community skip timestamps</div>
              <p className="text-[13px] leading-relaxed text-ink-secondary mt-0.5">
                Look up intro, recap, credits, and preview times when a file has no chapter markers.
              </p>
              <LearnMore>
                <p>
                  Uses TheIntroDB (theintrodb.org) and IntroDB (introdb.app). Only the title’s TMDB or IMDb ID,
                  season and episode numbers, and runtime are sent; results are cached. Chapter markers inside your
                  files always work.
                </p>
              </LearnMore>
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

        {/* Save sits inside the group it saves, as in Maintenance. */}
        <div className="pt-4 border-t border-tone/[0.08] space-y-3">
          {err && (
            <div role="alert" className="rounded-2xl bg-danger/10 border border-danger/25 px-3.5 py-2.5 text-sm text-danger">
              {err}
            </div>
          )}
          {savedLive && (
            <div role="status" className="rounded-2xl bg-healthy/10 border border-healthy/25 px-3.5 py-2.5 text-sm text-healthy flex items-center gap-2">
              <CheckCircle2 className="w-4 h-4 shrink-0" aria-hidden="true" />
              Saved and applied. No restart needed.
            </div>
          )}
          <div className="flex flex-col-reverse sm:flex-row sm:items-center sm:justify-between gap-3">
            <p className="text-[13px] text-ink-secondary max-w-prose">
              Changes apply to new transcodes straight away. Streams already playing carry on, and can be stopped from Overview.
            </p>
            <button
              type="submit"
              disabled={saving}
              className="inline-flex items-center justify-center gap-1.5 rounded-full bg-accent hover:bg-accent-hover disabled:opacity-50 text-on-accent font-semibold text-sm h-11 px-5 whitespace-nowrap shrink-0 transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
            >
              {saving ? <Loader2 className="w-3.5 h-3.5 motion-safe:animate-spin" aria-hidden="true" /> : <Save className="w-3.5 h-3.5" aria-hidden="true" />}
              Save playback settings
            </button>
          </div>
        </div>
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
