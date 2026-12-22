import { Fragment, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  enterFullscreen,
  exitAnyFullscreen,
  getFullscreenElement,
  isNativeVideoFullscreen,
  unlockOrientation,
} from '../lib/fullscreen';
import { artworkSrcSet, artworkThumbUrl } from '../lib/artworkUrl';
import type Hls from 'hls.js';
import {
  ArrowLeft,
  Play,
  Pause,
  RotateCcw,
  RotateCw,
  SkipForward,
  Volume2,
  VolumeX,
  Maximize,
  Minimize,
  Minus,
  PictureInPicture2,
  Plus,
  Info,
  Check,
  Languages,
  Gauge,
  Loader2,
  Captions,
  ListVideo,
  X,
  RefreshCw,
  Settings,
  Users,
} from 'lucide-react';
import {
  api,
  formatRuntime,
  normalizeLangCode,
  type ChapterInfo,
  type MediaItemDetail,
  type MediaItemSummary,
  type PlaybackLaunchOptions,
  type PlaybackOptions,
  type PlaybackPlan,
  type SeriesEpisode,
  type SubtitleStream,
  type SubtitleStyle,
  type TrickplayInfo,
  type UserPreferences,
} from '../lib/api';
import { formatHDRLabel } from '../lib/hdr';
import { useBodyScrollLock } from '../lib/useBodyScrollLock';
import { viewCache } from '../lib/cache';
import { warmChunk } from '../lib/prefetch';
import {
  NO_SKIP,
  SkipSegmentTracker,
  countdownLabel,
  SKIP_COUNTDOWN_SECONDS,
  policyFromPreferences,
  sameSkipState,
  segmentId,
  segmentsFromChapters,
  skipLabel,
  type SkipState,
} from '../lib/skipSegments';
import { saveSubtitleStyle } from '../lib/playerPreferences';
import { changedSubtitleOptions, resolveSubtitleStyle, subtitleBoxClass, subtitleTextStyle } from '../lib/subtitleStyle';
import { cleanCueText } from '../lib/vttCueText';
import {
  LONG_STALL_MS,
  QUALITY_PRESETS,
  formatMbps,
  presetMeansOriginal,
  StallTracker,
  clearCachedProbe,
  describeCurrentQuality,
  nextLowerPreset,
  pickStartPreset,
  presetsForSource,
  planIsLower,
  probeNetwork,
  stepDownRestartMs,
  type QualityPreset,
} from '../lib/autoQuality';
import { SubtitleStyleControls } from './SubtitleStyleControls';
import { formatEpisodeCode as episodeCode, isDuplicateEpisodeTitle } from '../lib/episodeFormat';
import { formatServerError } from '../lib/errorMessage';
import { converterName, playbackMethod, playbackReason, toneMapName } from '../lib/playbackDetails';
import { channelsLabel } from '../lib/playbackFormat';
import {
  EXPLAIN_AT_HEADER,
  EXPLAIN_HEADER,
  STREAM_ENDED_HEADER,
  STREAM_FAILURE_DETAIL_HEADER,
  STREAM_FAILURE_HEADER,
  UNREADABLE_TRIES,
  describeProblem,
  isProven,
  nextStreamStep,
  problemAfterRetries,
  problemFromSetup,
  problemFromVideoError,
  provenProblem,
  type PlaybackProblem,
  type StreamResponse,
} from '../lib/playbackProblem';
import { PlaybackPosition, WatchedTo, completedFlag, isNearEnd, isWatchedThrough, staysAtEnd } from '../lib/playbackPosition';
import { audioTrackLabels, formatName, subtitleTrackLabels } from '../lib/trackLabels';
import { formatNames } from '../lib/lobbyStatus';
import { WatchTogetherLobby } from './WatchTogetherLobby';
import { WatchTogetherPanel } from './WatchTogetherPanel';
import {
  useTogetherClosed,
  useTogetherRoom,
  waitingOn,
  type LocalTogetherStatus,
  type WatchTogetherSession,
} from '../lib/watchTogether';

interface Props {
  itemId: string;
  initialItem?: MediaItemSummary;
  /** Library IDs whose kind is 'anime'; gates the quick SUB/DUB anime toggle. */
  animeLibraryIds?: ReadonlySet<string>;
  launchOptions?: PlaybackLaunchOptions;
  userPreferences?: UserPreferences;
  /** Called after the player saves a preference (e.g. subtitle style) to the server. */
  onPreferencesSaved?: (prefs: UserPreferences) => void;
  /** Whose settings the player saves to. */
  userId?: string;
  onClose: () => void;
  onSelectItem: (next: MediaItemSummary) => void;
  onProgressUpdated: () => void;
  /** Active Watch Together membership; the player follows the room's shared timeline. */
  together?: WatchTogetherSession | null;
  /** Server's configured public URL, for Watch Together invite links. */
  publicUrl?: string;
  onLeaveTogether?: () => void;
  /** Admins can open the technical reason when something won't play. */
  isAdmin?: boolean;
}

interface Cue {
  start: number;
  end: number;
  text: string;
  /** WebVTT `line:` percentage (from ASS signs / \an7-9 top cues); undefined = default bottom box. */
  line?: number;
  /** WebVTT `position:` percentage; defaults to centred when only `line` is set. */
  position?: number;
  /** Which edge of the box sits on `line` (WebVTT `line:N%,start|center|end`). */
  lineAlign?: CueAnchor;
  /** Which edge of the box sits on `position` (`position:N%,line-left|center|line-right`). */
  positionAlign?: CueAnchor;
  /** WebVTT `align:` text alignment inside the box. */
  textAlign?: 'left' | 'center' | 'right';
}

/** Box edge on the cue point: 0 = start/left, 0.5 = centre, 1 = end/right. */
type CueAnchor = 0 | 0.5 | 1;

interface PlacedCue {
  text: string;
  line: number;
  position: number;
  lineAlign: CueAnchor;
  positionAlign: CueAnchor;
  textAlign: 'left' | 'center' | 'right';
  /** Cues with a `position` setting are typeset ASS signs (drawn boxless with an outline). */
  sign: boolean;
}

interface ActiveSubtitles {
  key: string;
  text: string;
  placed: PlacedCue[];
}

const NO_ACTIVE_SUBS: ActiveSubtitles = { key: '', text: '', placed: [] };

const SPEEDS = [0.5, 0.75, 1, 1.25, 1.5, 2];

const LS_VOLUME = 'lune_player_volume';
const LS_MUTED = 'lune_player_muted';

function readStoredVolume(): number {
  try {
    const raw = localStorage.getItem(LS_VOLUME);
    if (raw !== null) {
      const n = Number(raw);
      if (Number.isFinite(n) && n >= 0 && n <= 1) return n;
    }
  } catch {
    // ignore
  }
  return 1;
}

function readStoredMuted(): boolean {
  try {
    return localStorage.getItem(LS_MUTED) === '1';
  } catch {
    return false;
  }
}

export function TheaterPlayer({
  itemId,
  initialItem,
  animeLibraryIds,
  launchOptions,
  userPreferences,
  onPreferencesSaved,
  userId,
  onClose,
  onSelectItem,
  onProgressUpdated,
  together = null,
  publicUrl,
  onLeaveTogether,
  isAdmin = false,
}: Props) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const scrubberRef = useRef<HTMLDivElement | null>(null);
  useBodyScrollLock(true);

  const hideTimerRef = useRef<number | null>(null);
  const planRef = useRef<PlaybackPlan | null>(null);
  const stallTrackerRef = useRef(new StallTracker());
  const requestStepDownRef = useRef<() => void>(() => {});
  const stepDownPromiseRef = useRef<Promise<void> | null>(null);
  // Bumped on every seek, including ones that never renegotiate (Direct Play, in-window HLS) or
  // are still inside the keyboard debounce, so an in-flight step-down can tell it is out of date.
  const seekGenRef = useRef(0);
  // The session an auto step-down could not lower (the server had no free transcode slot): stop
  // retrying on it.
  const stepDownBlockedRef = useRef<string | null>(null);
  const qualityNoticeTimerRef = useRef<number | null>(null);
  useEffect(
    () => () => {
      if (qualityNoticeTimerRef.current !== null) window.clearTimeout(qualityNoticeTimerRef.current);
    },
    [],
  );
  const activeSessionIdRef = useRef<string | null>(null);
  const mountedRef = useRef(true);
  const currentTimeRef = useRef(0);
  const durationRef = useRef(0);
  const nextItemRef = useRef<MediaItemSummary | null>(null);
  const upNextDismissedRef = useRef(false);
  const onProgressUpdatedRef = useRef(onProgressUpdated);
  const userPreferencesRef = useRef(userPreferences);
  const directFallbackUsedRef = useRef(false);
  const draggingRef = useRef(false);
  const negotiateSeqRef = useRef(0);
  const shouldAutoPlayRef = useRef(true);
  const seekDebounceRef = useRef<number | null>(null);
  const renegotiatingRef = useRef(false);
  const hlsRef = useRef<Hls | null>(null);

  // Watch Together: while in a room, the room (not this player) decides when to play and where.
  const togetherRoom = useTogetherRoom(together);
  const togetherClosed = useTogetherClosed(together);
  const activeTogether = together && !togetherClosed ? together : null;
  const activeTogetherRef = useRef<WatchTogetherSession | null>(null);
  activeTogetherRef.current = activeTogether;
  /** Room epoch (timeline discontinuity count) this player has caught up with. */
  const syncedEpochRef = useRef(-1);
  /** Briefly stops the sync loop overriding a local action until the room reflects it. */
  const togetherHoldRef = useRef({ until: 0, seq: -1 });
  const togetherSeekTimerRef = useRef<number | null>(null);
  const togetherNoticeTimerRef = useRef<number | null>(null);
  const lastTogetherActionRef = useRef<string | undefined>(together?.room.last_action?.at);
  const loadingRef = useRef(true);
  const bufferingRef = useRef(false);
  const playbackRateRef = useRef(1);
  const onSelectItemRef = useRef(onSelectItem);
  onSelectItemRef.current = onSelectItem;
  const [togetherNotice, setTogetherNotice] = useState<string | null>(null);
  const [togetherCountdown, setTogetherCountdown] = useState(false);
  const [needsGesture, setNeedsGesture] = useState(false);

  const showTogetherNotice = useCallback((message: string, ms = 3500) => {
    if (togetherNoticeTimerRef.current !== null) window.clearTimeout(togetherNoticeTimerRef.current);
    setTogetherNotice(message);
    togetherNoticeTimerRef.current = window.setTimeout(() => {
      togetherNoticeTimerRef.current = null;
      setTogetherNotice(null);
    }, ms);
  }, []);
  useEffect(
    () => () => {
      if (togetherNoticeTimerRef.current !== null) window.clearTimeout(togetherNoticeTimerRef.current);
      if (togetherSeekTimerRef.current !== null) window.clearTimeout(togetherSeekTimerRef.current);
    },
    [],
  );

  const togetherError = useCallback(
    (err: unknown) => showTogetherNotice(formatServerError(err, 'That didn’t work. Try again.')),
    [showTogetherNotice],
  );

  /** Asks the room to play or pause; pausing applies locally at once. In the lobby, play and
   *  pause are this member's "I'm ready" vote, which anyone may cast. */
  const requestTogetherPlayback = useCallback(
    (t: WatchTogetherSession, play: boolean) => {
      if (t.room.state === 'lobby') {
        t.setStartReady(play).catch(togetherError);
        return;
      }
      if (!t.canControl) {
        showTogetherNotice('Only the host can control playback');
        return;
      }
      if (play) {
        t.control('play').catch(togetherError);
        return;
      }
      togetherHoldRef.current = { until: performance.now() + 2000, seq: t.room.seq };
      const v = videoRef.current;
      v?.pause();
      // Send the exact frame we stopped on so the room freezes where this viewer sees it.
      const activePlan = planRef.current;
      const offsetSec = activePlan && activePlan.mode !== 'direct' ? activePlan.resume_position_ms / 1000 : 0;
      const positionMs = v && Number.isFinite(v.currentTime) ? Math.floor((offsetSec + v.currentTime) * 1000) : undefined;
      t.control('pause', positionMs !== undefined ? { position_ms: positionMs } : undefined).catch(togetherError);
    },
    [showTogetherNotice, togetherError],
  );

  const markedCompletedItemRef = useRef<string | null>(null);
  const creditsStartRef = useRef<{ itemId: string; startSec: number } | null>(null);
  /** The item that has been watched as good as to its end, now or before: a failure never undoes that. */
  const watchedThroughRef = useRef<string | null>(null);

  /** Changes item: in a room, for everyone (the app follows the room); otherwise just here. */
  const selectItem = useCallback(
    (next: MediaItemSummary) => {
      const t = activeTogetherRef.current;
      if (!t) {
        onSelectItemRef.current(next);
        return;
      }
      if (!t.canControl) {
        showTogetherNotice('Only the host can change what’s playing');
        return;
      }
      t.control('set_item', { item_id: next.id }).catch(togetherError);
    },
    [showTogetherNotice, togetherError],
  );

  /** Marks the current item completed once (e.g. when advancing from closing credits). */
  const markCurrentCompleted = useCallback(() => {
    if (markedCompletedItemRef.current === itemId) return;
    markedCompletedItemRef.current = itemId;
    const totalSec = durationRef.current || currentTimeRef.current;
    const finalMs = Math.floor(totalSec * 1000);
    if (finalMs <= 0) return;
    api
      .updateProgress(itemId, finalMs, true)
      .then(() => onProgressUpdatedRef.current())
      .catch(() => {});
  }, [itemId]);

  /** Advances to the next episode from Up Next or a closing-credits skip, marking the current one done. */
  const advanceToNext = useCallback(
    (next: MediaItemSummary) => {
      const t = activeTogetherRef.current;
      if (!t || t.canControl) {
        markCurrentCompleted();
      }
      selectItem(next);
    },
    [markCurrentCompleted, selectItem],
  );

  const [detail, setDetail] = useState<MediaItemDetail | null>(null);
  const [nextItem, setNextItem] = useState<MediaItemSummary | null>(null);
  const activeItem = detail ?? initialItem;
  const [plan, setPlan] = useState<PlaybackPlan | null>(null);
  const [loading, setLoading] = useState(true);
  const [buffering, setBuffering] = useState(false);
  const [problem, setProblemState] = useState<PlaybackProblem | null>(null);
  /** The same, for the room's sync loop, which must not act between a failure and the next render. */
  const problemRef = useRef<PlaybackProblem | null>(null);
  const setProblem = useCallback((next: PlaybackProblem | null) => {
    problemRef.current = next;
    setProblemState(next);
  }, []);
  /** Where this item's picture and sound ended, once playback has got there. */
  const finishedAtRef = useRef<number | null>(null);
  const [playerEngine, setPlayerEngine] = useState<'native' | 'hls.js' | 'safari-hls'>('native');
  const [decodedResolution, setDecodedResolution] = useState<{ width: number; height: number } | null>(null);
  const [directFallbackReason, setDirectFallbackReason] = useState('');

  // Transport state (currentTime & bufferedEnd are always in ABSOLUTE media seconds)
  const [playing, setPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [mediaDuration, setMediaDuration] = useState(0);
  const [bufferedEnd, setBufferedEnd] = useState(0);
  const [volume, setVolume] = useState<number>(readStoredVolume);
  const [muted, setMuted] = useState<boolean>(readStoredMuted);
  const [playbackRate, setPlaybackRate] = useState(1);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [isPiP, setIsPiP] = useState(false);
  const [isNativeFs, setIsNativeFs] = useState(false);
  const [stageSize, setStageSize] = useState<{ width: number; height: number }>({ width: 0, height: 0 });
  const pipTrackRef = useRef<TextTrack | null>(null);
  const [scrubPreviewSec, setScrubPreviewSec] = useState<number | null>(null);
  const [scrubPreviewPct, setScrubPreviewPct] = useState(0);
  const [droppedFrames, setDroppedFrames] = useState(0);

  // Modifiable playback settings
  // 'auto' (default) or a preset id the viewer picked; a manual pick turns auto off for the session.
  const [qualityId, setQualityId] = useState('auto');
  // What auto quality currently asks for: null plays the original (server limits still apply).
  const [autoPreset, setAutoPreset] = useState<QualityPreset | null>(null);
  const [autoReason, setAutoReason] = useState<'auto' | 'auto_step_down'>('auto');
  const [qualityNotice, setQualityNotice] = useState<string | null>(null);
  const [selectedAudioIdx, setSelectedAudioIdx] = useState<number | undefined>(undefined);
  const [burnSubStreamIdx, setBurnSubStreamIdx] = useState<number | undefined>(undefined);

  // Modifiable subtitle settings
  const [selectedSubIdx, setSelectedSubIdx] = useState<number | null>(null);
  const [subCues, setSubCues] = useState<Cue[]>([]);
  const [activeSubs, setActiveSubs] = useState<ActiveSubtitles>(NO_ACTIVE_SUBS);
  const activeCueText = activeSubs.text;
  const [subStatus, setSubStatus] = useState<'idle' | 'loading' | 'ready' | 'error'>('idle');
  const [subRetryNonce, setSubRetryNonce] = useState(0);
  const [subStyle, setSubStyle] = useState<SubtitleStyle>(() => resolveSubtitleStyle(userPreferences?.subtitle_style));
  const subStyleSaveTimerRef = useRef<number | null>(null);
  /** Subtitle options changed here and not saved yet. */
  const pendingSubStyleRef = useRef<Partial<SubtitleStyle>>({});
  const subStyleSavesRef = useRef<Promise<void>>(Promise.resolve());
  const [subOffsetSec, setSubOffsetSec] = useState(0);
  const subTrackKeyRef = useRef<string>('');
  const subStreamStartRef = useRef<number>(0);
  const subStreamCompleteRef = useRef<boolean>(false);
  const subMaxEndRef = useRef<number>(0);
  const subAbortRef = useRef<AbortController | null>(null);
  const subStreamGenRef = useRef<number>(0);

  // OSD & popovers
  const [osdVisible, setOsdVisible] = useState(true);
  // Side panels: Audio & Subtitles ("playback") and Episodes / Chapters ("episodes").
  const [openMenu, setOpenMenu] = useState<'none' | 'playback' | 'settings' | 'episodes' | 'together'>('none');
  const [playbackTab, setPlaybackTab] = useState<'tracks' | 'look'>('tracks');
  const [episodesTab, setEpisodesTab] = useState<'chapters' | 'episodes'>('episodes');
  const [seasonEpisodes, setSeasonEpisodes] = useState<{ key: string; episodes: SeriesEpisode[] } | null>(null);
  // Seconds the current Up Next countdown started from (credits: longer; end of file: shorter).
  const [upNextTotal, setUpNextTotal] = useState(5);
  const [showStats, setShowStats] = useState(false);
  const [brokenChapterThumbs, setBrokenChapterThumbs] = useState<Record<string, true>>({});

  // Up Next auto-advance
  const [upNextCountdown, setUpNextCountdown] = useState<number | null>(null);
  const [upNextDismissed, setUpNextDismissed] = useState(false);

  // Keep refs fresh without triggering video/HLS teardown
  planRef.current = plan;
  currentTimeRef.current = currentTime;
  nextItemRef.current = nextItem;
  upNextDismissedRef.current = upNextDismissed;
  onProgressUpdatedRef.current = onProgressUpdated;
  userPreferencesRef.current = userPreferences;
  const onPreferencesSavedRef = useRef(onPreferencesSaved);
  onPreferencesSavedRef.current = onPreferencesSaved;
  loadingRef.current = loading;
  bufferingRef.current = buffering;
  playbackRateRef.current = playbackRate;

  const flushSubStyle = useCallback(() => {
    if (subStyleSaveTimerRef.current !== null) {
      window.clearTimeout(subStyleSaveTimerRef.current);
      subStyleSaveTimerRef.current = null;
    }
    if (!userId || Object.keys(pendingSubStyleRef.current).length === 0) return;
    // One save at a time: each reads the latest saved settings first, so two at once could undo
    // each other.
    subStyleSavesRef.current = subStyleSavesRef.current.then(async () => {
      const changes = pendingSubStyleRef.current;
      pendingSubStyleRef.current = {};
      if (Object.keys(changes).length === 0) return;
      try {
        onPreferencesSavedRef.current?.(await saveSubtitleStyle(userId, changes));
      } catch {
        // Keep the local choice for this session; the next change sends this one again.
        pendingSubStyleRef.current = { ...changes, ...pendingSubStyleRef.current };
      }
    });
  }, [userId]);
  // Don't lose a style change made just before closing the player.
  useEffect(() => flushSubStyle, [flushSubStyle]);

  // For HLS remux/transcode sessions started at -ss, FFmpeg outputs timestamps starting at 0.
  // Adding streamOffsetSec converts local <video>.currentTime to true absolute media position.
  const streamOffsetSec = plan && plan.mode !== 'direct' ? plan.resume_position_ms / 1000 : 0;

  const duration = useMemo(() => {
    const knownMs = plan?.duration_ms || detail?.duration_ms || initialItem?.duration_ms || 0;
    if (knownMs > 0) return knownMs / 1000;
    return mediaDuration;
  }, [plan?.duration_ms, detail?.duration_ms, initialItem?.duration_ms, mediaDuration]);
  durationRef.current = duration;

  const availablePresets = useMemo(
    () =>
      presetsForSource(
        detail?.video_width || initialItem?.video_width || 0,
        detail?.video_height || initialItem?.video_height || 0,
      ),
    [detail?.video_width, detail?.video_height, initialItem?.video_width, initialItem?.video_height],
  );

  const teardownActiveStream = useCallback(() => {
    const h = hlsRef.current;
    if (h) {
      hlsRef.current = null;
      h.destroy();
    }
    const v = videoRef.current;
    if (v) {
      v.pause();
      if (!h && planRef.current && planRef.current.mode !== 'direct') {
        v.removeAttribute('src');
        v.load();
      }
    }
  }, []);

  const stopActiveSession = useCallback(() => {
    const sid = activeSessionIdRef.current ?? planRef.current?.session_id ?? null;
    if (!sid) return;
    activeSessionIdRef.current = null;
    api.stopPlaybackSession(sid).catch(() => {});
  }, []);

  const negotiate = useCallback(
    async (
      opts?: PlaybackOptions,
      isInitial = false,
      initialSubOverride?: number | null,
      // A plan the caller already negotiated (auto step-down negotiates first so a failure
      // leaves the current stream playing).
      prenegotiated?: PlaybackPlan,
    ) => {
      if (seekDebounceRef.current !== null) {
        window.clearTimeout(seekDebounceRef.current);
        seekDebounceRef.current = null;
      }
      const seq = ++negotiateSeqRef.current;
      renegotiatingRef.current = !isInitial;
      setLoading(true);
      setProblem(null);
      try {
        if (!prenegotiated && stepDownPromiseRef.current) {
          // Let an in-flight auto step-down settle first. Its server request replaces this
          // client's session, so arriving after ours it would stop the stream we are starting.
          // Once this call bumped the sequence, the step-down drops its own result.
          await stepDownPromiseRef.current;
          if (!mountedRef.current || seq !== negotiateSeqRef.current) return;
        }
        teardownActiveStream();
        stopActiveSession();
        const p = prenegotiated ?? (await api.negotiatePlayback(itemId, opts));
        if (!mountedRef.current || seq !== negotiateSeqRef.current) {
          // Component unmounted or superseded by a newer seek/quality/audio negotiation; stop immediately.
          api.stopPlaybackSession(p.session_id).catch(() => {});
          return;
        }
        activeSessionIdRef.current = p.session_id;
        setPlan(p);
        if (p.mode !== 'direct') {
          const resumeSec = p.resume_position_ms / 1000;
          currentTimeRef.current = resumeSec;
          setCurrentTime(resumeSec);
          setBufferedEnd(resumeSec);
        }
        if (isInitial) {
          if (opts?.audio_stream_index !== undefined) {
            setSelectedAudioIdx(opts.audio_stream_index);
          } else if (p.selected_audio_index !== undefined) {
            setSelectedAudioIdx(p.selected_audio_index);
          }
          if (initialSubOverride !== undefined) {
            setSelectedSubIdx(initialSubOverride);
          } else if (p.selected_subtitle_index !== undefined) {
            setSelectedSubIdx(p.selected_subtitle_index);
          } else {
            const forced = (p.subtitles ?? []).find((s) => s.forced && !s.requires_burn_in);
            setSelectedSubIdx(forced ? forced.index : null);
          }
          setBurnSubStreamIdx(p.burn_subtitle_stream_index);
        }
      } catch (err) {
        if (mountedRef.current && seq === negotiateSeqRef.current) {
          setBuffering(false);
          setProblem(problemFromSetup(err));
        }
      } finally {
        if (mountedRef.current && seq === negotiateSeqRef.current) {
          setLoading(false);
          renegotiatingRef.current = false;
        }
      }
    },
    [itemId, setProblem, stopActiveSession, teardownActiveStream],
  );

  // A manual pick forces a transcode at that rung, unless the source already fits under it (then
  // it means Original). Server remote limits still apply on top for remote sessions.
  function manualQualityOpts(preset: QualityPreset): PlaybackOptions {
    if (presetMeansOriginal(preset, detail?.bitrate, detail?.video_height)) return {};
    return { max_bitrate: preset.maxBitrate, max_height: preset.height, force_transcode: true };
  }

  const buildCurrentOpts = useCallback(
    (overrides?: Partial<PlaybackOptions>): PlaybackOptions => {
      // Auto asks for a bitrate and height but never forces a transcode, so the server keeps
      // Direct Play or Direct Stream whenever the source already fits.
      const quality: PlaybackOptions =
        qualityId === 'auto'
          ? autoPreset
            ? { max_bitrate: autoPreset.maxBitrate, max_height: autoPreset.height, quality_reason: autoReason }
            : {}
          : manualQualityOpts(QUALITY_PRESETS.find((p) => p.id === qualityId) ?? QUALITY_PRESETS[0]);
      return {
        ...quality,
        audio_stream_index: selectedAudioIdx,
        burn_subtitle_stream_index: burnSubStreamIdx,
        ...overrides,
      };
    },
    [qualityId, autoPreset, autoReason, selectedAudioIdx, burnSubStreamIdx, detail?.bitrate, detail?.video_height],
  );

  /** Starts over from a clean slate where playback had got to, trying the original file first again. */
  const retryPlayback = () => {
    directFallbackUsedRef.current = false;
    setDirectFallbackReason('');
    shouldAutoPlayRef.current = true;
    const reachedMs = Math.floor(currentTimeRef.current * 1000);
    const room = activeTogetherRef.current;
    // In a room, straight to where the others are.
    const startMs = room ? Math.floor(room.expectedPositionMs()) : reachedMs > 0 ? reachedMs : plan?.resume_position_ms || launchOptions?.startPositionMS;
    void negotiate(
      buildCurrentOpts(startMs !== undefined ? { start_position_ms: startMs } : undefined),
      plan === null,
      plan === null ? launchOptions?.subtitleIndex : undefined,
    );
  };

  // Fetch hls.js as soon as the player opens, even for Direct Play: a later switch to a
  // transcode then never first loads it mid-session (after a deploy, an old chunk would 404).
  useEffect(() => {
    warmChunk(() => import('hls.js'));
  }, []);

  // Initial load on item change
  useEffect(() => {
    directFallbackUsedRef.current = false;
    shouldAutoPlayRef.current = true;
    setDirectFallbackReason('');
    setDecodedResolution(null);
    setDetail(null);
    setNextItem(null);
    setPlan(null);
    setQualityId('auto');
    setAutoPreset(null);
    setAutoReason('auto');
    setQualityNotice(null);
    setSelectedAudioIdx(launchOptions?.audioStreamIndex);
    setBurnSubStreamIdx(launchOptions?.burnSubtitleStreamIndex);
    setSelectedSubIdx(
      launchOptions?.subtitleIndex !== undefined ? launchOptions.subtitleIndex : null,
    );
    setSubCues([]);
    setSubOffsetSec(0);
    setOpenMenu('none');
    setBrokenChapterThumbs({});
    setUpNextCountdown(null);
    setUpNextDismissed(false);
    setCurrentTime(0);
    setMediaDuration(0);
    setBufferedEnd(0);
    setBuffering(false);
    setDroppedFrames(0);

    let active = true;
    const detailPromise = api.getItem(itemId);
    detailPromise
      .then((d) => {
        if (!active) return;
        setDetail(d);
        if (d.progress?.completed) watchedThroughRef.current = itemId;
        if (d.kind === 'episode') {
          api
            .getNextEpisode(itemId)
            .then((res) => {
              if (active) setNextItem(res.next_item ?? null);
            })
            .catch(() => {});
        }
      })
      .catch(() => {});

    const initialOpts: PlaybackOptions | undefined =
      launchOptions &&
      (launchOptions.audioStreamIndex !== undefined ||
        launchOptions.burnSubtitleStreamIndex !== undefined ||
        launchOptions.startPositionMS !== undefined)
        ? {
            ...(launchOptions.audioStreamIndex !== undefined
              ? { audio_stream_index: launchOptions.audioStreamIndex }
              : {}),
            ...(launchOptions.burnSubtitleStreamIndex !== undefined
              ? { burn_subtitle_stream_index: launchOptions.burnSubtitleStreamIndex }
              : {}),
            ...(launchOptions.startPositionMS !== undefined
              ? { start_position_ms: launchOptions.startPositionMS }
              : {}),
          }
        : undefined;
    // Auto start quality: remote clients get a quick throughput probe (cached in the tab), LAN
    // clients skip straight to negotiation. A failed probe plays without a client limit.
    probeNetwork()
      .then(async (probe) => {
        if (!probe?.remote || !probe.throughputBps) return undefined;
        const d = await detailPromise.catch(() => null);
        const preset = pickStartPreset(
          presetsForSource(d?.video_width ?? 0, d?.video_height ?? 0),
          probe.throughputBps,
          d?.bitrate,
        );
        return preset ?? undefined;
      })
      .catch(() => undefined)
      .then((preset) => {
        if (!active) return;
        if (preset) {
          setAutoPreset(preset);
          setAutoReason('auto');
        }
        const opts: PlaybackOptions | undefined = preset
          ? { ...initialOpts, max_bitrate: preset.maxBitrate, max_height: preset.height, quality_reason: 'auto' }
          : initialOpts;
        negotiate(opts, true, launchOptions?.subtitleIndex);
      });
    return () => {
      active = false;
    };
  }, [
    itemId,
    launchOptions?.audioStreamIndex,
    launchOptions?.subtitleIndex,
    launchOptions?.burnSubtitleStreamIndex,
    launchOptions?.startPositionMS,
    negotiate,
  ]);

  // Attach media stream ONLY when plan or item changes (never on nextItem/upNextDismissed updates!)
  useEffect(() => {
    if (!plan || !videoRef.current) return;
    const video = videoRef.current;
    const offsetSec = plan.mode !== 'direct' ? plan.resume_position_ms / 1000 : 0;
    let hls: Hls | null = null;
    let disposed = false;
    let mediaRecoveryAttempts = 0;
    let networkRecoveryAttempts = 0;
    let networkRetryTimer: number | null = null;
    let directStartupTimer: number | null = null;
    let silentAudioChecked = false;
    let pendingResumeSeek = false;
    let lastTimeUpdate = 0;
    const durationSec = plan.duration_ms / 1000;
    const watched = new WatchedTo(plan.mode === 'direct' ? plan.resume_position_ms / 1000 : 0, performance.now());
    /** The question to the server about the end of the stream, until it is answered. */
    let endQuestion: object | null = null;
    // What the server last said about having nothing, and how often in a row it blamed the file.
    let lastFailure = '';
    let unreadable = 0;
    /** Playback stopped on something the server is sure of. */
    let provenFailure = false;
    /** The server says the picture and sound are over: finish once what has loaded has played out. */
    let pendingEnd = false;
    /** Finished that way. The element itself doesn't know, and play starts over as it would after `ended`. */
    let finishedEarly = false;
    const position = new PlaybackPosition(offsetSec, plan.resume_position_ms / 1000);
    // A file that breaks off part-way: shown once what was already loaded has played out.
    let pendingProblem: PlaybackProblem | null = null;
    // Auto step-down: the timer that checks whether the current stall has run long.
    let longStallTimer: number | null = null;
    stallTrackerRef.current.reset(performance.now());
    const clearStall = () => {
      stallTrackerRef.current.endStall();
      if (longStallTimer !== null) {
        window.clearTimeout(longStallTimer);
        longStallTimer = null;
      }
    };

    const isStaleSession = () =>
      disposed || renegotiatingRef.current || activeSessionIdRef.current !== plan.session_id;

    const destroyHlsInstance = (instance: Hls | null) => {
      if (!instance) return;
      if (hlsRef.current === instance) {
        hlsRef.current = null;
      }
      if (hls === instance) {
        hls = null;
      }
      instance.destroy();
    };

    setBuffering(true);
    setProblem(null);
    finishedAtRef.current = null;
    setDecodedResolution(null);

    /** Where the viewer is in this stream. Browsers jump to the stated length when a file breaks off. */
    const placeSec = () => (position.started ? watched.place(video.currentTime) : video.currentTime);
    const getAbsoluteTime = () => position.read(placeSec());

    const saveProgress = (absSec: number, paused?: boolean) =>
      api.updateProgress(
        itemId,
        Math.floor(absSec * 1000),
        completedFlag(provenFailure, watchedThroughRef.current === itemId),
        plan.session_id,
        paused,
      );

    /** Keeps the position before the stream is taken away, for Try again, Back and the next save. */
    const holdPosition = () => {
      const at = position.hold(placeSec());
      currentTimeRef.current = at;
      setCurrentTime(at);
      video.pause();
    };

    const bufferedAheadSec = () => {
      const { buffered, currentTime: at } = video;
      for (let i = 0; i < buffered.length; i++) {
        if (buffered.start(i) <= at + 0.1 && buffered.end(i) > at) return buffered.end(i) - at;
      }
      return 0;
    };

    /** Whether everything up to the end of the film has loaded, and it is really playing towards it. */
    const loadedToEnd = () =>
      position.started &&
      watched.reached(video.currentTime) &&
      isNearEnd(offsetSec + video.currentTime + bufferedAheadSec(), durationSec);

    const failPlayback = (next: PlaybackProblem) => {
      pendingProblem = null;
      pendingEnd = false;
      provenFailure = isProven(next);
      holdPosition();
      // Taking the stream away drops the pause event that would have saved this.
      const at = currentTimeRef.current;
      if (at > 0 && position.started && markedCompletedItemRef.current !== itemId) {
        saveProgress(at, true)
          .then(() => onProgressUpdatedRef.current())
          .catch(() => {});
      }
      endQuestion = null;
      setBuffering(false);
      setUpNextCountdown(null);
      setProblem(next);
      destroyHlsInstance(hls);
    };

    /** Nothing more is coming: stops now, or once what has already loaded has been watched. */
    const stopWhenPlayedOut = (next: PlaybackProblem) => {
      if (bufferedAheadSec() > 0.5) {
        pendingProblem = next;
        hls?.stopLoad();
        return;
      }
      failPlayback(next);
    };

    const finish = () => {
      pendingEnd = false;
      pendingProblem = null;
      finishedEarly = true;
      onEnded();
      video.pause();
    };

    /** The film is over although its stated length runs on. */
    const finishWhenPlayedOut = () => {
      hls?.stopLoad();
      if (bufferedAheadSec() > 0.5) pendingEnd = true;
      else finish();
    };

    const triggerDirectFallback = (reason: string) => {
      if (plan.mode !== 'direct' || !plan.transcode_enabled || directFallbackUsedRef.current) {
        return false;
      }
      directFallbackUsedRef.current = true;
      setDirectFallbackReason(reason);
      shouldAutoPlayRef.current = true;
      const posMS = Math.floor(getAbsoluteTime() * 1000);
      negotiate(
        buildCurrentOpts({
          force_transcode: true,
          audio_stream_index: plan.selected_audio_index,
          start_position_ms: posMS > 2000 ? posMS : undefined,
        }),
        false,
      );
      return true;
    };

    const streamAnswer = (networkDetails: unknown, status: number): StreamResponse => {
      const xhr = networkDetails as Partial<XMLHttpRequest> | null | undefined;
      return {
        hls: true,
        status,
        ended: Boolean(xhr?.getResponseHeader?.(STREAM_ENDED_HEADER)),
        failure: xhr?.getResponseHeader?.(STREAM_FAILURE_HEADER),
        failureDetail: xhr?.getResponseHeader?.(STREAM_FAILURE_DETAIL_HEADER),
      };
    };
    /** Acts on an answer that settles things, instead of letting hls.js keep asking. */
    const takeStep = (answer: StreamResponse): boolean => {
      const step = nextStreamStep(answer, unreadable);
      // The last moments of a rounded length often have nothing in them.
      if (step.do === 'end' || (answer.failure && loadedToEnd())) finishWhenPlayedOut();
      else if (step.do === 'retry') return false;
      else if (step.now) failPlayback(step.problem);
      else stopWhenPlayedOut(step.problem);
      return true;
    };

    if (plan.mode !== 'direct') {
      void import('hls.js').then(({ default: HlsCtor }) => {
        if (isStaleSession()) return;
        if (!HlsCtor.isSupported()) {
          setPlayerEngine('safari-hls');
          video.src = plan.stream_url;
          return;
        }
        setPlayerEngine('hls.js');
        hls = new HlsCtor({
          enableWorker: true,
          lowLatencyMode: false,
          maxBufferLength: 30,
          maxMaxBufferLength: 60,
          backBufferLength: 120,
          maxBufferSize: 180 * 1000 * 1000, // 180 MB headroom for 4K long-GOP remux segments (30–65 MB each)
          maxBufferHole: 0.5,
          nudgeOffset: 0.2,
          nudgeMaxRetry: 5,
          fragLoadingTimeOut: 60000,
          manifestLoadingTimeOut: 45000,
          levelLoadingTimeOut: 45000,
          fragLoadingMaxRetry: 6,
          manifestLoadingMaxRetry: 6,
          levelLoadingMaxRetry: 4,
          fragLoadingRetryDelay: 1000,
          manifestLoadingRetryDelay: 1000,
          levelLoadingRetryDelay: 1000,
          fragLoadingMaxRetryTimeout: 10000,
          manifestLoadingMaxRetryTimeout: 10000,
          startFragPrefetch: true,
          // hls.js retries inside its loader without saying so; this listener runs before its own.
          xhrSetup: (xhr, url) => {
            xhr.open('GET', url, true);
            xhr.setRequestHeader(EXPLAIN_HEADER, '1');
            xhr.addEventListener('readystatechange', () => {
              if (xhr.readyState !== XMLHttpRequest.HEADERS_RECEIVED) return;
              if (xhr.getResponseHeader(STREAM_ENDED_HEADER)) lastFailure = 'ended';
              else {
                const failure = xhr.getResponseHeader(STREAM_FAILURE_HEADER);
                if (failure) {
                  unreadable = failure === 'unreadable' ? unreadable + 1 : 0;
                  lastFailure = failure;
                }
              }
            });
          },
        });
        const hlsInstance = hls;
        for (const policy of ['manifestLoadPolicy', 'playlistLoadPolicy', 'fragLoadPolicy'] as const) {
          const { errorRetry } = hlsInstance.config[policy].default;
          if (errorRetry) {
            errorRetry.shouldRetry = (_config, _count, _timedOut, _response, retry) =>
              retry &&
              lastFailure !== 'ended' &&
              !(lastFailure && loadedToEnd()) &&
              unreadable < UNREADABLE_TRIES;
          }
        }
        hlsRef.current = hlsInstance;

        hlsInstance.on(HlsCtor.Events.ERROR, (_event, data) => {
          if (isStaleSession() || hlsRef.current !== hlsInstance) return;
          const answer = streamAnswer(data.networkDetails, data.response?.code ?? 0);
          if (data.type === HlsCtor.ErrorTypes.NETWORK_ERROR && takeStep(answer)) return;
          if (!data.fatal) return;
          if (data.type === HlsCtor.ErrorTypes.NETWORK_ERROR) {
            // hls.js gives up at once when there is no answer at all, so a dropped connection or a
            // server restart gets its time here; it has already retried anything that did answer.
            const noAnswer = !data.response?.code;
            if (networkRecoveryAttempts < (noAnswer ? 6 : 4)) {
              networkRecoveryAttempts += 1;
              if (networkRetryTimer !== null) window.clearTimeout(networkRetryTimer);
              networkRetryTimer = window.setTimeout(() => {
                networkRetryTimer = null;
                if (isStaleSession() || hlsRef.current !== hlsInstance) return;
                // startLoad() only resumes levels it already knows about.
                if (hlsInstance.levels.length > 0) hlsInstance.startLoad();
                else hlsInstance.loadSource(plan.stream_url);
              }, noAnswer ? networkRecoveryAttempts * 1000 : 1000);
              return;
            }
            stopWhenPlayedOut(
              problemAfterRetries(
                answer,
                [data.details, data.response?.code ? `HTTP ${data.response.code}` : ''].filter(Boolean).join(' · '),
              ),
            );
          } else if (data.type === HlsCtor.ErrorTypes.MEDIA_ERROR && mediaRecoveryAttempts < 2) {
            mediaRecoveryAttempts += 1;
            if (mediaRecoveryAttempts === 2) {
              hlsInstance.swapAudioCodec();
            }
            // Recovery takes the source away for a moment, which reads as a jump to the start.
            position.hold(video.currentTime);
            hlsInstance.recoverMediaError();
          } else {
            failPlayback({ kind: 'unknown', detail: data.details || data.type });
          }
        });

        hlsInstance.on(HlsCtor.Events.FRAG_LOADED, () => {
          if (isStaleSession() || hlsRef.current !== hlsInstance) return;
          unreadable = 0;
          lastFailure = '';
          networkRecoveryAttempts = 0;
        });
        hlsInstance.loadSource(plan.stream_url);
        hlsInstance.attachMedia(video);
      }).catch(() => {
        if (isStaleSession()) return;
        failPlayback({ kind: 'player' });
      });
    } else {
      setPlayerEngine('native');
      video.src = plan.stream_url;
      if (plan.transcode_enabled && !directFallbackUsedRef.current) {
        directStartupTimer = window.setTimeout(() => {
          directStartupTimer = null;
          if (!isStaleSession() && video.readyState === 0) {
            triggerDirectFallback('Direct Play stalled during startup');
          }
        }, 10000);
      }
    }

    video.volume = volume;
    video.muted = muted;
    video.playbackRate = playbackRate;

    const onLoaded = () => {
      if (directStartupTimer !== null) {
        window.clearTimeout(directStartupTimer);
        directStartupTimer = null;
      }
      if (video.videoWidth > 0 && video.videoHeight > 0) {
        setDecodedResolution({ width: video.videoWidth, height: video.videoHeight });
      }
      if (Number.isFinite(video.duration) && video.duration > 0) {
        setMediaDuration(offsetSec + video.duration);
      }
      if (
        plan.mode === 'direct' &&
        plan.resume_position_ms > 2000 &&
        (!video.duration || plan.resume_position_ms / 1000 < video.duration - 2)
      ) {
        const resumeSec = plan.resume_position_ms / 1000;
        currentTimeRef.current = resumeSec;
        setCurrentTime(resumeSec);
        if (Math.abs(video.currentTime - resumeSec) > 0.05) {
          // Wait for `seeked` before calling `play()` so the browser audio/video clock settles on the resumed timestamp.
          pendingResumeSeek = true;
          video.currentTime = resumeSec;
          return;
        }
      }
      if (shouldAutoPlayRef.current && !activeTogetherRef.current) {
        video.play().catch(() => {});
      } else {
        setBuffering(false);
        setPlaying(false);
      }
    };

    const onSeeked = () => {
      if (isStaleSession() || problemRef.current) return;
      position.release();
      watched.landed(video.currentTime, performance.now());
      const abs = getAbsoluteTime();
      currentTimeRef.current = abs;
      setCurrentTime(abs);
      // A seek moves the position immediately; report it so live views don't wait for the timer.
      if (abs > 0 && markedCompletedItemRef.current !== itemId) {
        saveProgress(abs, video.paused).catch(() => {});
      }
      if (pendingResumeSeek) {
        pendingResumeSeek = false;
        if (video.ended) {
          // Nothing is there, and playing would start over. `ended` only comes to a film that was playing.
          void onVideoEnded();
        } else if (shouldAutoPlayRef.current && !activeTogetherRef.current) {
          video.play().catch(() => {});
        } else {
          setBuffering(false);
          setPlaying(false);
        }
      }
    };

    const onTime = () => {
      // The torn-down stream still fires a last timeupdate during a renegotiation; it would write
      // the old offset over the new resume position (the 0:00 flash on an auto step-down).
      if (isStaleSession() || problemRef.current) return;
      // Safety net: the playhead moving forward means playback is not starved, whatever
      // event last turned the spinner on (`playing` does not re-fire if it never stopped).
      const localTime = video.currentTime;
      if (
        !video.paused &&
        !video.seeking &&
        video.readyState >= HTMLMediaElement.HAVE_FUTURE_DATA &&
        localTime > lastTimeUpdate &&
        localTime - lastTimeUpdate < 2
      ) {
        setBuffering(false);
      }
      watched.note(localTime, performance.now(), video.playbackRate);
      const credits = creditsStartRef.current;
      if (isWatchedThrough(offsetSec + watched.sec, durationSec, credits?.itemId === itemId ? credits.startSec : null)) {
        watchedThroughRef.current = itemId;
      }
      lastTimeUpdate = localTime;
      if (draggingRef.current) return;
      const abs = getAbsoluteTime();
      setCurrentTime(abs);
      if (video.videoWidth > 0 && video.videoHeight > 0) {
        setDecodedResolution((prev) =>
          prev && prev.width === video.videoWidth && prev.height === video.videoHeight
            ? prev
            : { width: video.videoWidth, height: video.videoHeight },
        );
      }
      if (video.buffered.length > 0) {
        setBufferedEnd(offsetSec + video.buffered.end(video.buffered.length - 1));
      }
      if (typeof video.getVideoPlaybackQuality === 'function') {
        const q = video.getVideoPlaybackQuality();
        if (q && typeof q.droppedVideoFrames === 'number') {
          setDroppedFrames(q.droppedVideoFrames);
        }
      }
      // Detect Direct Play loading video-only with silent/unsupported audio.
      if (
        !silentAudioChecked &&
        plan.mode === 'direct' &&
        plan.transcode_enabled &&
        !directFallbackUsedRef.current &&
        (plan.audio_tracks?.length ?? 0) > 0 &&
        !video.paused &&
        video.currentTime > 2
      ) {
        silentAudioChecked = true;
        const vAny = video as HTMLVideoElement & {
          mozHasAudio?: boolean;
          webkitAudioDecodedByteCount?: number;
          audioTracks?: { length: number };
        };
        const noMozAudio = vAny.mozHasAudio === false;
        const noWebKitAudio =
          typeof vAny.webkitAudioDecodedByteCount === 'number' &&
          vAny.webkitAudioDecodedByteCount === 0 &&
          !video.muted &&
          video.volume > 0;
        const noSafariAudioTracks =
          vAny.audioTracks !== undefined && vAny.audioTracks.length === 0;
        if (noMozAudio || noWebKitAudio || noSafariAudioTracks) {
          triggerDirectFallback('Unsupported audio track in Direct Play');
        }
      }
    };

    const onPlay = () => {
      dropEndQuestion();
      if (finishedEarly) {
        finishedEarly = false;
        seekToLocalRef.current(0, true);
      }
      shouldAutoPlayRef.current = true;
      setPlaying(true);
    };
    const onPlaying = () => {
      clearStall();
      watched.note(video.currentTime, performance.now(), video.playbackRate);
      if (!problemRef.current) position.release();
      position.markStarted();
      networkRecoveryAttempts = 0;
      shouldAutoPlayRef.current = true;
      setPlaying(true);
      setBuffering(false);
      // Tell the server right away that playback resumed (admins watch this live).
      if (!isStaleSession()) {
        const abs = getAbsoluteTime();
        if (abs > 0 && markedCompletedItemRef.current !== itemId) {
          saveProgress(abs).catch(() => {});
        }
      }
    };
    const onCanPlay = () => {
      clearStall();
      if (directStartupTimer !== null) {
        window.clearTimeout(directStartupTimer);
        directStartupTimer = null;
      }
      if (
        shouldAutoPlayRef.current &&
        !activeTogetherRef.current &&
        video.paused &&
        !video.ended &&
        !pendingResumeSeek &&
        !isStaleSession()
      ) {
        video.play().catch(() => {});
      }
      setBuffering(false);
    };
    // Only `waiting` means playback is starved. `stalled` just means the network fetch went
    // idle for ~3s, which Chromium reports on MSE whenever hls.js stops loading because its
    // buffer is full, and on Direct Play when the browser pauses a range download.
    const onWaiting = () => {
      if ((pendingProblem || pendingEnd) && !isStaleSession()) {
        // What has loaded is still to be watched when this is only a hiccup.
        if (bufferedAheadSec() > 0.5) setBuffering(true);
        else if (pendingEnd) finish();
        else if (pendingProblem) failPlayback(pendingProblem);
        return;
      }
      setBuffering(true);
      if (isStaleSession()) return;
      // A paused video is not starved: the tracker ignores stalls while paused.
      if (stallTrackerRef.current.onStall(performance.now(), video.paused)) {
        clearStall();
        requestStepDownRef.current();
        return;
      }
      if (!stallTrackerRef.current.stalling) return;
      if (longStallTimer !== null) window.clearTimeout(longStallTimer);
      const checkLongStall = () => {
        longStallTimer = null;
        if (isStaleSession()) return;
        if (stallTrackerRef.current.longStallDue(performance.now(), video.paused)) {
          requestStepDownRef.current();
        } else if (stallTrackerRef.current.stalling) {
          longStallTimer = window.setTimeout(checkLongStall, 1000);
        }
      };
      longStallTimer = window.setTimeout(checkLongStall, LONG_STALL_MS);
    };
    // Seeking rebuffers by design: start the stall count over with a fresh grace period.
    const onSeeking = () => {
      dropEndQuestion();
      watched.seek(video.currentTime, performance.now());
      if (!problemRef.current) finishedAtRef.current = null;
      if (pendingProblem || pendingEnd || finishedEarly) {
        // Another part of the file may still be fine.
        pendingProblem = null;
        pendingEnd = false;
        finishedEarly = false;
        lastFailure = '';
        unreadable = 0;
        networkRecoveryAttempts = 0;
        hls?.startLoad(video.currentTime);
      }
      clearStall();
      stallTrackerRef.current.reset(performance.now());
    };
    const onPause = () => {
      clearStall();
      if (isStaleSession()) return;
      if (!video.ended) {
        shouldAutoPlayRef.current = false;
      }
      setPlaying(false);
      setOsdVisible(true);
      const abs = getAbsoluteTime();
      if (abs > 0 && position.started && !video.ended && markedCompletedItemRef.current !== itemId) {
        saveProgress(abs, true)
          .then(() => onProgressUpdatedRef.current())
          .catch(() => {});
      }
    };

    const onVideoError = () => {
      if (directStartupTimer !== null) {
        window.clearTimeout(directStartupTimer);
        directStartupTimer = null;
      }
      if (isStaleSession()) return;
      // Automatic Direct Play -> Transcode fallback if browser canPlayType() was overly optimistic.
      if (triggerDirectFallback('Browser failed to decode Direct Play stream')) {
        return;
      }
      void explainVideoError();
    };

    /** Asks the server what the file says about the film stopping here. */
    const askAbout = async (absSec: number): Promise<StreamResponse> => {
      const hlsStream = plan.mode !== 'direct';
      try {
        const answer = await fetch(plan.stream_url, {
          headers: { [EXPLAIN_AT_HEADER]: String(Math.max(0, Math.round(absSec * 1000))) },
          signal: AbortSignal.timeout(5000),
        });
        void answer.body?.cancel();
        return {
          hls: hlsStream,
          status: answer.status,
          ended: answer.headers.has(STREAM_ENDED_HEADER),
          failure: answer.headers.get(STREAM_FAILURE_HEADER),
          failureDetail: answer.headers.get(STREAM_FAILURE_DETAIL_HEADER),
        };
      } catch {
        return { hls: hlsStream, status: 0 };
      }
    };

    /** The video element only says that it failed, so ask the server about it. */
    const explainVideoError = async () => {
      const code = video.error?.code;
      const detail = video.error?.message || (code ? `MediaError ${code}` : '');
      const cause = { code, detail, playing: position.started, canConvert: plan.transcode_enabled };
      const answer = hls ? { status: 200, hls: true } : await askAbout(getAbsoluteTime());
      if (isStaleSession()) return;
      failPlayback(problemFromVideoError(cause, answer));
    };

    /** The browser has played all it was given. That is the end of the film unless the server knows better. */
    const onVideoEnded = async () => {
      if (isStaleSession() || problemRef.current) return;
      const at = getAbsoluteTime();
      // Set before asking, so that a room doesn't start the film again meanwhile.
      finishedAtRef.current = at;
      if (isNearEnd(offsetSec + watched.sec, durationSec)) {
        onEnded();
        return;
      }
      setPlaying(false);
      setBuffering(false);
      setOsdVisible(true);
      const question = {};
      endQuestion = question;
      const answer = await askAbout(at);
      if (question !== endQuestion) return;
      const proven = provenProblem(answer);
      if (isStaleSession()) dropEndQuestion();
      else if (problemRef.current) endQuestion = null;
      else if (proven) failPlayback(proven);
      else onEnded();
    };

    const markWatched = () => {
      endQuestion = null;
      markedCompletedItemRef.current = itemId;
      const totalSec = durationRef.current || getAbsoluteTime();
      const finalMs = Math.floor(totalSec * 1000);
      api
        .updateProgress(itemId, finalMs, true)
        .then(() => onProgressUpdatedRef.current())
        .catch(() => {});
    };

    /** The viewer moved on before the server answered, so nothing says that wasn't the end. */
    const dropEndQuestion = () => {
      if (endQuestion) markWatched();
    };

    const onEnded = () => {
      setPlaying(false);
      setBuffering(false);
      setOsdVisible(true);
      finishedAtRef.current = getAbsoluteTime();
      markWatched();
      if (
        nextItemRef.current &&
        !upNextDismissedRef.current &&
        userPreferencesRef.current?.autoplay_next !== false
      ) {
        setUpNextTotal(5);
        setUpNextCountdown((c) => (c === null ? 5 : Math.min(c, 5)));
      }
    };

    video.addEventListener('loadedmetadata', onLoaded);
    video.addEventListener('seeked', onSeeked);
    video.addEventListener('timeupdate', onTime);
    video.addEventListener('play', onPlay);
    video.addEventListener('playing', onPlaying);
    video.addEventListener('canplay', onCanPlay);
    video.addEventListener('waiting', onWaiting);
    video.addEventListener('seeking', onSeeking);
    video.addEventListener('pause', onPause);
    video.addEventListener('error', onVideoError);
    video.addEventListener('ended', onVideoEnded);

    const progressTimer = window.setInterval(() => {
      if (!video.paused && !isStaleSession() && markedCompletedItemRef.current !== itemId) {
        const abs = getAbsoluteTime();
        if (abs > 0) {
          saveProgress(abs)
            .then((prog) => {
              if (isStaleSession()) return;
              if (prog.session_stopped) {
                holdPosition();
                activeSessionIdRef.current = null;
                if (hls) {
                  destroyHlsInstance(hls);
                } else {
                  video.removeAttribute('src');
                  video.load();
                }
                setPlaying(false);
                setBuffering(false);
                setOsdVisible(true);
                setProblem({ kind: 'stopped_by_admin' });
              }
            })
            .catch(() => {});
        }
      }
    }, 5000);

    return () => {
      disposed = true;
      window.clearInterval(progressTimer);
      if (networkRetryTimer !== null) window.clearTimeout(networkRetryTimer);
      if (directStartupTimer !== null) window.clearTimeout(directStartupTimer);
      video.removeEventListener('loadedmetadata', onLoaded);
      video.removeEventListener('seeked', onSeeked);
      video.removeEventListener('timeupdate', onTime);
      video.removeEventListener('play', onPlay);
      video.removeEventListener('playing', onPlaying);
      video.removeEventListener('canplay', onCanPlay);
      video.removeEventListener('waiting', onWaiting);
      video.removeEventListener('seeking', onSeeking);
      clearStall();
      video.removeEventListener('pause', onPause);
      video.removeEventListener('error', onVideoError);
      video.removeEventListener('ended', onVideoEnded);
      dropEndQuestion();
      const abs = getAbsoluteTime();
      if (
        abs > 0 &&
        position.started &&
        !video.ended &&
        !renegotiatingRef.current &&
        activeSessionIdRef.current === plan.session_id &&
        markedCompletedItemRef.current !== itemId
      ) {
        const credits = creditsStartRef.current;
        const completed = completedFlag(provenFailure, watchedThroughRef.current === itemId);
        const inClosingCredits =
          completed !== false && credits !== null && credits.itemId === itemId && abs >= credits.startSec;
        const posMs = Math.floor((inClosingCredits ? durationRef.current || abs : abs) * 1000);
        if (inClosingCredits) markedCompletedItemRef.current = itemId;
        api
          .updateProgress(itemId, posMs, inClosingCredits ? true : completed)
          .then(() => onProgressUpdatedRef.current())
          .catch(() => {});
      }
      if (hls) {
        if (hlsRef.current === hls) {
          destroyHlsInstance(hls);
        }
      } else {
        video.removeAttribute('src');
        video.load();
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [plan, itemId]);

  // Stop active playback/transcode session on unmount, page refresh, or tab close
  useEffect(() => {
    mountedRef.current = true;
    const handleUnload = () => {
      stopActiveSession();
    };
    window.addEventListener('pagehide', handleUnload);
    window.addEventListener('beforeunload', handleUnload);
    return () => {
      mountedRef.current = false;
      negotiateSeqRef.current += 1;
      if (seekDebounceRef.current !== null) {
        window.clearTimeout(seekDebounceRef.current);
        seekDebounceRef.current = null;
      }
      window.removeEventListener('pagehide', handleUnload);
      window.removeEventListener('beforeunload', handleUnload);
      if (getFullscreenElement()) {
        exitAnyFullscreen(null);
      }
      if (subAbortRef.current) {
        subAbortRef.current.abort();
        subAbortRef.current = null;
      }
      stopActiveSession();
    };
  }, [stopActiveSession]);

  // Load and progressively stream WebVTT subtitle cues whenever selected text subtitle track changes.
  // For embedded tracks in large MKVs, the server streams WebVTT chunks progressively (and supports ?start=<sec>
  // fast seeking) so cues appear in <1.5s instead of blocking until the entire multi-GB file is read.
  // We avoid killing & restarting the subtitle stream on every video seek if the track is already loaded or
  // streaming over the current playback position, preventing competing SMB I/O during seeks.
  const selectedSubTrack = useMemo(() => {
    if (selectedSubIdx === null || !plan) return null;
    const tr = (plan.subtitles ?? []).find((s) => s.index === selectedSubIdx);
    if (!tr || tr.requires_burn_in || !tr.url) return null;
    return tr;
  }, [selectedSubIdx, plan]);

  const planResumeSec = plan ? plan.resume_position_ms / 1000 : 0;

  useEffect(() => {
    if (!selectedSubTrack || !selectedSubTrack.url) {
      subStreamGenRef.current += 1;
      if (subAbortRef.current) {
        subAbortRef.current.abort();
        subAbortRef.current = null;
      }
      subTrackKeyRef.current = '';
      subStreamStartRef.current = 0;
      subStreamCompleteRef.current = false;
      subMaxEndRef.current = 0;
      setSubCues([]);
      setSubStatus('idle');
      return;
    }

    const trackKey = `${itemId}:${selectedSubTrack.index}:${selectedSubTrack.stream_index ?? 'sidecar'}:${subRetryNonce}`;
    const isEmbedded = selectedSubTrack.url.includes('/embedded-');
    const targetSec = Math.max(0, currentTimeRef.current || planResumeSec);
    const sameTrack = subTrackKeyRef.current === trackKey;

    if (sameTrack) {
      // Already fetched the entire track from 0:00 (or sidecar): never re-fetch on seek.
      if (subStreamCompleteRef.current && subStreamStartRef.current <= 0) {
        return;
      }
      // Existing continuous stream already covers the seek target: keep it running uninterrupted.
      if (
        targetSec >= subStreamStartRef.current &&
        (subStreamCompleteRef.current || (subAbortRef.current !== null && targetSec <= subMaxEndRef.current + 30))
      ) {
        return;
      }
    }

    // Abort any previous subtitle stream only when switching tracks or jumping outside the loaded range.
    const gen = ++subStreamGenRef.current;
    if (subAbortRef.current) {
      subAbortRef.current.abort();
    }
    const controller = new AbortController();
    subAbortRef.current = controller;

    const startSec = isEmbedded && targetSec > 15 ? Math.max(0, Math.floor(targetSec - 10)) : 0;
    let fetchUrl = selectedSubTrack.url;
    if (startSec > 0) {
      fetchUrl += (fetchUrl.includes('?') ? '&' : '?') + `start=${startSec}`;
    }

    subTrackKeyRef.current = trackKey;
    subStreamStartRef.current = startSec;
    subStreamCompleteRef.current = false;
    subMaxEndRef.current = startSec;
    if (!sameTrack) {
      setSubCues([]);
    }
    setSubStatus('loading');

    const isCurrent = () => mountedRef.current && subStreamGenRef.current === gen;

    const mergeCues = (existing: Cue[], incoming: Cue[]): Cue[] => {
      if (incoming.length === 0) return existing;
      for (const c of incoming) {
        if (c.end > subMaxEndRef.current) subMaxEndRef.current = c.end;
      }
      if (existing.length === 0) return incoming;
      const seen = new Set(existing.map((c) => `${c.start.toFixed(2)}:${c.end.toFixed(2)}:${c.text}`));
      const merged = existing.slice();
      for (const c of incoming) {
        const k = `${c.start.toFixed(2)}:${c.end.toFixed(2)}:${c.text}`;
        if (!seen.has(k)) {
          seen.add(k);
          merged.push(c);
        }
      }
      return merged;
    };

    (async () => {
      try {
        const res = await fetch(fetchUrl, { signal: controller.signal });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        if (!res.body) {
          const vtt = await res.text();
          if (!isCurrent()) return;
          const parsed = parseWebVTT(vtt);
          setSubCues((prev) => (sameTrack ? mergeCues(prev, parsed) : parsed));
          subStreamCompleteRef.current = true;
          if (subAbortRef.current === controller) subAbortRef.current = null;
          setSubStatus('ready');
          return;
        }
        const reader = res.body.getReader();
        const decoder = new TextDecoder('utf-8');
        let pending = '';
        let markedReady = false;

        while (true) {
          const { value, done } = await reader.read();
          if (!isCurrent()) return;
          if (value) {
            pending += decoder.decode(value, { stream: true }).replace(/\r\n/g, '\n');
            const sepIdx = pending.lastIndexOf('\n\n');
            if (sepIdx !== -1) {
              const complete = pending.slice(0, sepIdx);
              pending = pending.slice(sepIdx + 2);
              const parsed = parseWebVTT(complete);
              if (parsed.length > 0) {
                setSubCues((prev) => mergeCues(prev, parsed));
              }
              if (!markedReady && (parsed.length > 0 || complete.includes('WEBVTT'))) {
                markedReady = true;
                setSubStatus('ready');
              }
            }
          }
          if (done) break;
        }

        const tail = (pending + decoder.decode()).trim();
        if (tail && isCurrent()) {
          const parsed = parseWebVTT(tail);
          if (parsed.length > 0) {
            setSubCues((prev) => mergeCues(prev, parsed));
          }
        }
        if (isCurrent()) {
          subStreamCompleteRef.current = true;
          if (subAbortRef.current === controller) subAbortRef.current = null;
          setSubStatus('ready');
        }
      } catch (err) {
        if (!isCurrent() || (err instanceof DOMException && err.name === 'AbortError')) return;
        if (subAbortRef.current === controller) subAbortRef.current = null;
        if (!sameTrack) {
          setSubCues([]);
        }
        setSubStatus('error');
      }
    })();
  }, [itemId, selectedSubTrack, planResumeSec, subRetryNonce]);

  // Up Next countdown
  useEffect(() => {
    if (upNextCountdown === null || !nextItem) return;
    if (upNextCountdown <= 0) {
      advanceToNext(nextItem);
      return;
    }
    const timer = window.setTimeout(() => {
      setUpNextCountdown((c) => (c !== null ? c - 1 : null));
    }, 1000);
    return () => window.clearTimeout(timer);
  }, [upNextCountdown, nextItem, advanceToNext]);

  // The room's lobby stands in for the player's controls: until playback starts none of them are
  // drawn, and neither the picture nor the keyboard shortcuts act on the video.
  const lobbyOpen = Boolean(activeTogether && togetherRoom?.state === 'lobby' && togetherRoom.item_id === itemId);

  // Track fullscreen & Picture-in-Picture changes
  useEffect(() => {
    const video = videoRef.current;
    const onFsChange = () => {
      const on = Boolean(getFullscreenElement());
      setIsFullscreen(on || isNativeVideoFullscreen(videoRef.current));
      if (!on) unlockOrientation();
    };
    const onNativeBegin = () => {
      setIsNativeFs(true);
      setIsFullscreen(true);
    };
    const onNativeEnd = () => {
      setIsNativeFs(false);
      setIsFullscreen(Boolean(getFullscreenElement()));
    };
    document.addEventListener('fullscreenchange', onFsChange);
    document.addEventListener('webkitfullscreenchange', onFsChange);
    video?.addEventListener('webkitbeginfullscreen', onNativeBegin);
    video?.addEventListener('webkitendfullscreen', onNativeEnd);
    return () => {
      document.removeEventListener('fullscreenchange', onFsChange);
      document.removeEventListener('webkitfullscreenchange', onFsChange);
      video?.removeEventListener('webkitbeginfullscreen', onNativeBegin);
      video?.removeEventListener('webkitendfullscreen', onNativeEnd);
    };
  }, []);

  // Track video stage dimensions so subtitles stay cleanly inside the active picture (above letterbox bars)
  useEffect(() => {
    const el = stageRef.current;
    if (!el) return;
    const update = () => {
      const rect = el.getBoundingClientRect();
      setStageSize((prev) =>
        prev.width === rect.width && prev.height === rect.height
          ? prev
          : { width: rect.width, height: rect.height },
      );
    };
    update();
    if (typeof ResizeObserver === 'undefined') {
      window.addEventListener('resize', update);
      return () => window.removeEventListener('resize', update);
    }
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    const onEnterPiP = () => setIsPiP(true);
    const onLeavePiP = () => setIsPiP(false);
    video.addEventListener('enterpictureinpicture', onEnterPiP);
    video.addEventListener('leavepictureinpicture', onLeavePiP);
    return () => {
      video.removeEventListener('enterpictureinpicture', onEnterPiP);
      video.removeEventListener('leavepictureinpicture', onLeavePiP);
    };
  }, []);

  // Mirror parsed subtitle cues into a native TextTrack ONLY while in Picture-in-Picture or iOS native
  // video fullscreen (where DOM overlays are not rendered), keeping all other playback driven by
  // Lune's custom styled overlay.
  useEffect(() => {
    const video = videoRef.current;
    if (!video || typeof VTTCue === 'undefined') return;
    if (!(isPiP || isNativeFs) || selectedSubIdx === null || subCues.length === 0) {
      if (pipTrackRef.current) {
        pipTrackRef.current.mode = 'hidden';
      }
      return;
    }
    let track = pipTrackRef.current;
    if (!track) {
      track = video.addTextTrack('subtitles', 'Subtitles', selectedSubTrack?.language || 'en');
      pipTrackRef.current = track;
    }
    while (track.cues && track.cues.length > 0) {
      track.removeCue(track.cues[0]);
    }
    for (const c of subCues) {
      const localStart = c.start + subOffsetSec - streamOffsetSec;
      const localEnd = c.end + subOffsetSec - streamOffsetSec;
      if (localEnd <= 0 || localEnd <= localStart) continue;
      try {
        track.addCue(new VTTCue(Math.max(0, localStart), localEnd, c.text));
      } catch {
        // ignore invalid cue ranges
      }
    }
    track.mode = 'showing';
  }, [isPiP, isNativeFs, selectedSubIdx, selectedSubTrack?.language, subCues, subOffsetSec, streamOffsetSec]);

  // Auto-hide OSD on idle while playing
  const wakeOSD = useCallback(() => {
    setOsdVisible(true);
    if (hideTimerRef.current) window.clearTimeout(hideTimerRef.current);
    hideTimerRef.current = window.setTimeout(() => {
      if (videoRef.current && !videoRef.current.paused && openMenu === 'none' && !draggingRef.current) {
        setOsdVisible(false);
      }
    }, 3000);
  }, [openMenu]);

  useEffect(() => {
    if (openMenu !== 'none') {
      setOsdVisible(true);
      if (hideTimerRef.current) window.clearTimeout(hideTimerRef.current);
    }
  }, [openMenu]);

  const togglePlay = useCallback(() => {
    const v = videoRef.current;
    if (!v) return;
    const t = activeTogetherRef.current;
    if (t) {
      requestTogetherPlayback(t, t.room.state === 'lobby' ? !t.me?.start_ready : t.room.state === 'paused');
      wakeOSD();
      return;
    }
    if (v.paused) {
      v.play().catch(() => {});
    } else {
      v.pause();
    }
    wakeOSD();
  }, [requestTogetherPlayback, wakeOSD]);

  // True seeking across both Direct Play and server-side HLS remux/transcode sessions.
  const seekToLocal = useCallback(
    (targetSec: number, immediate = false) => {
      const v = videoRef.current;
      const activePlan = planRef.current;
      if (!v || !activePlan) return;
      seekGenRef.current += 1;
      const maxDur = durationRef.current || v.duration || 0;
      const clamped = Math.max(0, maxDur > 0 ? Math.min(maxDur, targetSec) : targetSec);
      // Update ref synchronously so rapid ArrowRight/ArrowLeft presses accumulate cleanly.
      currentTimeRef.current = clamped;

      if (activePlan.mode === 'direct') {
        if (seekDebounceRef.current !== null) {
          window.clearTimeout(seekDebounceRef.current);
          seekDebounceRef.current = null;
        }
        v.currentTime = clamped;
        setCurrentTime(clamped);
        wakeOSD();
        return;
      }

      const offsetSec = activePlan.resume_position_ms / 1000;
      const localTarget = clamped - offsetSec;
      const playableLocalEnd = Number.isFinite(v.duration) ? v.duration : 0;

      // If target falls inside the already-transcoded HLS window, seek instantaneously on the client.
      if (localTarget >= 0 && playableLocalEnd > 0 && localTarget <= playableLocalEnd - 1.5) {
        if (seekDebounceRef.current !== null) {
          window.clearTimeout(seekDebounceRef.current);
          seekDebounceRef.current = null;
        }
        v.currentTime = localTarget;
        setCurrentTime(clamped);
        wakeOSD();
        return;
      }

      // Scrubber release seeks immediately; keyboard skips debounce briefly (150ms) so rapid taps coalesce.
      shouldAutoPlayRef.current = !v.paused || loading || buffering || shouldAutoPlayRef.current;
      setCurrentTime(clamped);
      if (seekDebounceRef.current !== null) {
        window.clearTimeout(seekDebounceRef.current);
        seekDebounceRef.current = null;
      }
      if (immediate) {
        negotiate(buildCurrentOpts({ start_position_ms: Math.floor(clamped * 1000) }));
      } else {
        seekDebounceRef.current = window.setTimeout(() => {
          seekDebounceRef.current = null;
          negotiate(buildCurrentOpts({ start_position_ms: Math.floor(clamped * 1000) }));
        }, 150);
      }
      wakeOSD();
    },
    [buffering, buildCurrentOpts, loading, negotiate, wakeOSD],
  );

  const seekToLocalRef = useRef(seekToLocal);
  seekToLocalRef.current = seekToLocal;

  // User seeks: in a room they move everyone (applied here at once, sent after a short pause so
  // rapid key presses coalesce).
  const seekTo = useCallback(
    (targetSec: number, immediate = false) => {
      const t = activeTogetherRef.current;
      if (!t) {
        seekToLocal(targetSec, immediate);
        return;
      }
      // Nothing plays until the lobby is over, so there is nowhere to seek to yet.
      if (t.room.state === 'lobby') return;
      if (!t.canControl) {
        showTogetherNotice('Only the host can control playback');
        wakeOSD();
        return;
      }
      const maxDur = durationRef.current;
      const clamped = Math.max(0, maxDur > 0 ? Math.min(maxDur, targetSec) : targetSec);
      togetherHoldRef.current = { until: performance.now() + 2500, seq: t.room.seq };
      seekToLocal(clamped, immediate);
      if (togetherSeekTimerRef.current !== null) window.clearTimeout(togetherSeekTimerRef.current);
      togetherSeekTimerRef.current = window.setTimeout(
        () => {
          togetherSeekTimerRef.current = null;
          t.control('seek', { position_ms: Math.floor(clamped * 1000) }).catch(togetherError);
        },
        immediate ? 0 : 250,
      );
    },
    [seekToLocal, showTogetherNotice, togetherError, wakeOSD],
  );

  // Watch Together sync loop: steer the local player onto the room's shared timeline and report
  // whether it's ready. Small drift is corrected by nudging the playback rate, large drift by
  // seeking; the room pauses everyone while a member buffers.
  useEffect(() => {
    const t = activeTogether;
    if (!t) return;
    let lastSeekAt = 0;
    // Rate correction uses hysteresis so it doesn't flap around the deadband: start nudging past
    // 25ms of drift (≈1.3% speed, inaudible), keep nudging until back within 8ms. Starting play()
    // alone can leave a 40–60ms residual while the audio output spins up.
    let correcting = false;
    // A shared start lands between 200ms ticks; run one extra tick on the anchor itself so
    // everyone calls play() on the same moment instead of up to a tick late.
    let startTimer: number | null = null;
    let scheduledAnchor = -1;
    const tick = () => {
      const v = videoRef.current;
      const activePlan = planRef.current;
      const room = t.room;
      const nowPerf = performance.now();
      const serverNow = t.serverNow();
      setTogetherCountdown(room.item_id === itemId && t.isCountingDown(serverNow));
      if (
        room.state === 'playing' &&
        room.anchor_server_time_ms > serverNow &&
        room.anchor_server_time_ms !== scheduledAnchor
      ) {
        scheduledAnchor = room.anchor_server_time_ms;
        if (startTimer !== null) window.clearTimeout(startTimer);
        startTimer = window.setTimeout(() => {
          startTimer = null;
          tick();
        }, room.anchor_server_time_ms - serverNow);
      }
      if (room.item_id !== itemId || t.me?.can_watch === false) {
        // The app is switching to the room's new item, or it's off-limits here: hold still.
        if (v && !v.paused) v.pause();
        t.report('loading', currentTimeRef.current * 1000, syncedEpochRef.current);
        return;
      }
      if (problemRef.current) {
        // Nothing to steer until this person tries again. The others are told.
        t.report('loading', currentTimeRef.current * 1000, syncedEpochRef.current, true);
        return;
      }
      if (!v || !activePlan || loadingRef.current) {
        t.report('loading', currentTimeRef.current * 1000, syncedEpochRef.current);
        return;
      }
      const offsetSec = activePlan.mode !== 'direct' ? activePlan.resume_position_ms / 1000 : 0;
      const abs = offsetSec + (Number.isFinite(v.currentTime) ? v.currentTime : 0);
      const expected = t.expectedPositionMs(serverNow) / 1000;
      if (staysAtEnd(finishedAtRef.current, expected)) {
        if (!v.paused) v.pause();
        syncedEpochRef.current = room.epoch;
        t.report('ready', expected * 1000, room.epoch);
        return;
      }
      const drift = abs - expected;
      const wantPlaying = room.state === 'playing' && serverNow >= room.anchor_server_time_ms;
      const hold = togetherHoldRef.current;
      const held = nowPerf < hold.until && room.seq === hold.seq;
      const settling = v.seeking || renegotiatingRef.current || nowPerf - lastSeekAt < 1000;
      // While paused a seek is invisible and frame-accurate, so snap tightly; while playing, only
      // jump for large drift and let the rate nudge close the rest.
      const tolerance = wantPlaying ? 2 : 0.04;

      if (!held && !draggingRef.current) {
        if (Math.abs(drift) > tolerance && !settling) {
          lastSeekAt = nowPerf;
          seekToLocalRef.current(expected, true);
        } else if (wantPlaying) {
          if (v.paused && !v.ended && !settling) {
            v.play().catch((err: unknown) => {
              if (err instanceof DOMException && err.name === 'NotAllowedError') setNeedsGesture(true);
            });
          }
          const absDrift = Math.abs(drift);
          correcting = correcting ? absDrift > 0.008 : absDrift > 0.025;
          const rate = correcting ? Math.min(1.08, Math.max(0.92, 1 - drift * 0.5)) : 1;
          if (Math.abs(v.playbackRate - rate) > 0.004) v.playbackRate = rate;
        } else {
          if (!v.paused) v.pause();
          if (v.playbackRate !== 1) v.playbackRate = 1;
          correcting = false;
        }
      }

      const aligned = Math.abs(drift) <= (wantPlaying ? 2 : 1);
      if (aligned && !settling) syncedEpochRef.current = room.epoch;
      const mediaReady = !v.seeking && !bufferingRef.current && v.readyState >= (v.paused ? 2 : 3);
      const status: LocalTogetherStatus =
        mediaReady && aligned && syncedEpochRef.current === room.epoch
          ? 'ready'
          : wantPlaying && !v.paused
            ? 'buffering'
            : 'loading';
      t.report(status, abs * 1000, syncedEpochRef.current);
    };
    tick();
    const timer = window.setInterval(tick, 200);
    // React to play/pause/seek the moment they arrive rather than on the next tick.
    let seenSeq = t.room.seq;
    const unsubscribe = t.subscribe(() => {
      if (t.room.seq === seenSeq) return;
      seenSeq = t.room.seq;
      tick();
    });
    return () => {
      unsubscribe();
      window.clearInterval(timer);
      if (startTimer !== null) window.clearTimeout(startTimer);
      setTogetherCountdown(false);
      const v = videoRef.current;
      if (v) v.playbackRate = playbackRateRef.current;
    };
  }, [activeTogether, itemId]);

  // "Sam paused" toasts for other members' actions.
  const lastTogetherAction = togetherRoom?.last_action;
  useEffect(() => {
    const a = lastTogetherAction;
    if (!a || !activeTogether || a.at === lastTogetherActionRef.current) return;
    lastTogetherActionRef.current = a.at;
    if (a.member_id === activeTogether.memberId) return;
    const name = a.display_name || 'Someone';
    switch (a.kind) {
      case 'play':
        showTogetherNotice(`${name} pressed play`);
        break;
      case 'pause':
        showTogetherNotice(`${name} paused`);
        break;
      case 'seek':
        showTogetherNotice(`${name} jumped to ${formatClock(a.position_ms / 1000)}`);
        break;
      case 'set_item':
        showTogetherNotice(`${name} changed what’s playing`);
        break;
      case 'start':
        // Only a host starting early names someone; a start from everyone's votes doesn't.
        if (a.member_id) showTogetherNotice(`${name} started for everyone`);
        break;
    }
  }, [lastTogetherAction, activeTogether, showTogetherNotice]);

  // Say once per title when the video stops working for someone else. The lobby shows it beside their name.
  const failedMembers = (togetherRoom?.members ?? []).filter(
    (m) => m.playback_failed && m.status !== 'away' && m.id !== activeTogether?.memberId,
  );
  const failedMembersRef = useRef(failedMembers);
  failedMembersRef.current = failedMembers;
  const failedMemberIds = failedMembers.map((m) => m.id).join(' ');
  const toldFailedRef = useRef<{ itemId: string; ids: Set<string> }>({ itemId: '', ids: new Set() });
  useEffect(() => {
    if (toldFailedRef.current.itemId !== itemId) toldFailedRef.current = { itemId, ids: new Set() };
    const told = toldFailedRef.current.ids;
    const news = failedMembersRef.current.filter((m) => !told.has(m.id));
    if (news.length === 0) return;
    news.forEach((m) => told.add(m.id));
    showTogetherNotice(`The video won’t play for ${formatNames(news.map((m) => m.display_name))}`, 6000);
  }, [failedMemberIds, itemId, showTogetherNotice]);

  useEffect(() => {
    if (!togetherClosed) return;
    setNeedsGesture(false);
    if (togetherClosed === 'removed') showTogetherNotice('You were removed from the Watch Together room', 5000);
    else if (togetherClosed === 'room_ended') showTogetherNotice('Watch Together ended', 5000);
  }, [togetherClosed, showTogetherNotice]);

  const seekBy = useCallback(
    (deltaSec: number) => {
      seekTo(currentTimeRef.current + deltaSec);
    },
    [seekTo],
  );

  const applyVolume = useCallback((nextVol: number) => {
    const clamped = Math.max(0, Math.min(1, Math.round(nextVol * 100) / 100));
    setVolume(clamped);
    setMuted(clamped === 0);
    if (videoRef.current) {
      videoRef.current.volume = clamped;
      videoRef.current.muted = clamped === 0;
    }
    try {
      localStorage.setItem(LS_VOLUME, String(clamped));
      localStorage.setItem(LS_MUTED, clamped === 0 ? '1' : '0');
    } catch {
      // ignore
    }
  }, []);

  const toggleMute = useCallback(() => {
    const v = videoRef.current;
    if (!v) return;
    const next = !muted;
    v.muted = next;
    setMuted(next);
    try {
      localStorage.setItem(LS_MUTED, next ? '1' : '0');
    } catch {
      // ignore
    }
    wakeOSD();
  }, [muted, wakeOSD]);

  const toggleFullscreen = useCallback(() => {
    const video = videoRef.current;
    if (getFullscreenElement() || isNativeVideoFullscreen(video)) {
      exitAnyFullscreen(video);
    } else {
      enterFullscreen(containerRef.current, video);
    }
  }, []);

  const togglePiP = useCallback(() => {
    const v = videoRef.current;
    if (!v || !document.pictureInPictureEnabled) return;
    if (document.pictureInPictureElement) {
      document.exitPictureInPicture().catch(() => {});
    } else {
      v.requestPictureInPicture().catch(() => {});
    }
  }, []);

  // OS Media Session API (media keys, Control Center, AirPods)
  useEffect(() => {
    if (typeof navigator === 'undefined' || !('mediaSession' in navigator) || !activeItem) return;
    const ms = navigator.mediaSession;
    ms.metadata = new MediaMetadata({
      title: activeItem.title,
      artist: activeItem.series_title || (activeItem.year ? String(activeItem.year) : 'Lune'),
      album:
        activeItem.series_title && activeItem.season_number != null
          ? `Season ${activeItem.season_number}`
          : undefined,
      artwork: activeItem.poster_url ? [{ src: activeItem.poster_url }] : undefined,
    });
    const safeHandler = (action: MediaSessionAction, fn: MediaSessionActionHandler | null) => {
      try {
        ms.setActionHandler(action, fn);
      } catch {
        // unsupported action in this browser
      }
    };
    safeHandler('play', () => {
      const t = activeTogetherRef.current;
      if (t) requestTogetherPlayback(t, true);
      else videoRef.current?.play().catch(() => {});
    });
    safeHandler('pause', () => {
      const t = activeTogetherRef.current;
      if (t) requestTogetherPlayback(t, false);
      else videoRef.current?.pause();
    });
    safeHandler('seekbackward', () => seekBy(-10));
    safeHandler('seekforward', () => seekBy(30));
    safeHandler('seekto', (details) => {
      if (typeof details.seekTime === 'number') seekTo(details.seekTime);
    });
    return () => {
      safeHandler('play', null);
      safeHandler('pause', null);
      safeHandler('seekbackward', null);
      safeHandler('seekforward', null);
      safeHandler('seekto', null);
    };
  }, [
    requestTogetherPlayback,
    activeItem?.title,
    activeItem?.series_title,
    activeItem?.season_number,
    activeItem?.year,
    activeItem?.poster_url,
    seekBy,
    seekTo,
  ]);

  // Chapters list & active/hovered chapter lookups
  const chapters = useMemo(
    () => plan?.chapters ?? detail?.chapters ?? [],
    [plan?.chapters, detail?.chapters],
  );
  const hasAnyChapterThumbs = useMemo(
    () => chapters.some((ch) => Boolean(ch.thumbnail_url)),
    [chapters],
  );
  const activeChapterIndex = useMemo(() => {
    if (chapters.length === 0) return null;
    const ms = currentTime * 1000;
    const match =
      chapters.find((ch) => ms >= ch.start_ms && (ch.end_ms > ch.start_ms ? ms < ch.end_ms : true)) ??
      [...chapters].reverse().find((ch) => ms >= ch.start_ms);
    return match ? match.index : null;
  }, [chapters, currentTime]);

  const hoveredChapter = useMemo<ChapterInfo | null>(() => {
    if (scrubPreviewSec === null || chapters.length === 0) return null;
    const ms = scrubPreviewSec * 1000;
    return (
      chapters.find((ch) => ms >= ch.start_ms && (ch.end_ms > ch.start_ms ? ms < ch.end_ms : true)) ??
      [...chapters].reverse().find((ch) => ms >= ch.start_ms) ??
      null
    );
  }, [scrubPreviewSec, chapters]);

  // Trickplay scrubbing previews: pick the sprite-sheet tile for the hovered time.
  const trickplay = plan?.trickplay;
  const [brokenTrickplaySheets, setBrokenTrickplaySheets] = useState<Record<string, true>>({});
  const trickplayPreloadedRef = useRef<string>('');
  const hoveredTrickplay = useMemo(() => {
    if (scrubPreviewSec === null || !trickplay || trickplay.thumb_count <= 0) return null;
    const perSheet = trickplay.columns * trickplay.rows;
    const idx = trickplayTileIndex(trickplay, scrubPreviewSec * 1000);
    const url = trickplay.sheet_urls[Math.floor(idx / perSheet)];
    if (!url || brokenTrickplaySheets[url]) return null;
    const cell = idx % perSheet;
    return { url, col: cell % trickplay.columns, row: Math.floor(cell / trickplay.columns) };
  }, [scrubPreviewSec, trickplay, brokenTrickplaySheets]);

  // Fetch every sheet once on first scrub so later hovers are instant. A film is a handful of
  // cached JPEGs; a broken sheet falls back to chapter stills / the timestamp bubble.
  useEffect(() => {
    if (scrubPreviewSec === null || !trickplay) return;
    const key = trickplay.sheet_urls.join('|');
    if (trickplayPreloadedRef.current === key) return;
    trickplayPreloadedRef.current = key;
    for (const url of trickplay.sheet_urls) {
      const img = new Image();
      img.onerror = () => setBrokenTrickplaySheets((prev) => (prev[url] ? prev : { ...prev, [url]: true }));
      img.src = url;
    }
  }, [scrubPreviewSec, trickplay]);

  const markChapterThumbBroken = useCallback((url: string) => {
    setBrokenChapterThumbs((prev) => (prev[url] ? prev : { ...prev, [url]: true }));
  }, []);

  // Skip segments (chapter markers + TheIntroDB / IntroDB) for the Skip button, auto-skip and the 'S' shortcut.
  const skipSegments = useMemo(
    () => (plan?.segments && plan.segments.length > 0 ? plan.segments : segmentsFromChapters(chapters)),
    [plan?.segments, chapters],
  );
  const skipTrackerKey = `${itemId}|${skipSegments.map(segmentId).join(',')}`;
  const skipTrackerRef = useRef<{ key: string; tracker: SkipSegmentTracker } | null>(null);
  if (skipTrackerRef.current?.key !== skipTrackerKey) {
    skipTrackerRef.current = { key: skipTrackerKey, tracker: new SkipSegmentTracker(skipSegments) };
  }
  const [skipState, setSkipState] = useState<SkipState>(NO_SKIP);
  const skipPolicy = useMemo(
    () =>
      policyFromPreferences(
        userPreferences,
        activeItem?.kind === 'episode' || nextItem !== null,
        nextItem !== null && userPreferences?.autoplay_next !== false && !upNextDismissed,
      ),
    [userPreferences, activeItem?.kind, nextItem, upNextDismissed],
  );

  const evaluateSkip = useCallback((): SkipState => {
    const next = skipTrackerRef.current!.tracker.update(currentTime * 1000, duration * 1000, skipPolicy);
    setSkipState((prev) => (sameSkipState(prev, next) ? prev : next));
    return next;
  }, [currentTime, duration, skipPolicy]);

  // Skips the segment: seeks past it, or for credits that run to the end, plays the next episode.
  const performSkip = useCallback(
    (state: SkipState) => {
      const seg = state.segment;
      if (!seg) return;
      skipTrackerRef.current?.tracker.markHandled(seg);
      evaluateSkip();
      if (state.endsPlayback && nextItem && !upNextDismissed) {
        advanceToNext(nextItem);
        return;
      }
      const maxSec = durationRef.current;
      seekTo(maxSec > 1 ? Math.min(seg.end_ms / 1000, maxSec - 0.5) : seg.end_ms / 1000);
    },
    [evaluateSkip, nextItem, upNextDismissed, advanceToNext, seekTo],
  );

  const cancelAutoSkip = useCallback(() => {
    if (!skipState.segment) return;
    skipTrackerRef.current?.tracker.markHandled(skipState.segment);
    evaluateSkip();
  }, [skipState.segment, evaluateSkip]);

  useEffect(() => {
    if (lobbyOpen) return;
    const state = evaluateSkip();
    if (state.skipNow) performSkip(state);
  }, [lobbyOpen, evaluateSkip, performSkip]);

  const skipActiveChapter = useCallback(() => performSkip(skipState), [performSkip, skipState]);
  const activeSkipChapter = skipState.segment;

  // Keyboard shortcuts
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
      if ((lobbyOpen || problem) && e.key !== 'Escape') return;
      // Inside an open panel, Space and the arrows belong to the control that has focus.
      if (
        (e.key === ' ' || e.key.startsWith('Arrow')) &&
        e.target instanceof Element &&
        e.target.closest('[data-player-panel] button')
      ) {
        return;
      }
      switch (e.key) {
        case ' ':
        case 'k':
        case 'K':
          e.preventDefault();
          togglePlay();
          break;
        case 'ArrowLeft':
        case 'j':
        case 'J':
          e.preventDefault();
          seekBy(-10);
          break;
        case 'ArrowRight':
        case 'l':
        case 'L':
          e.preventDefault();
          seekBy(10);
          break;
        case 'ArrowUp':
          e.preventDefault();
          applyVolume(volume + 0.05);
          wakeOSD();
          break;
        case 'ArrowDown':
          e.preventDefault();
          applyVolume(volume - 0.05);
          wakeOSD();
          break;
        case 'm':
        case 'M':
          toggleMute();
          break;
        case 'f':
        case 'F':
          toggleFullscreen();
          break;
        case 'i':
        case 'I':
          setShowStats((v) => !v);
          break;
        case 'c':
        case 'C':
          if (plan?.subtitles?.length) {
            const firstText = plan.subtitles.find((s) => !s.requires_burn_in);
            if (firstText) {
              setSelectedSubIdx((cur) => (cur === null ? firstText.index : null));
            }
          }
          break;
        case 's':
        case 'S':
          if (activeSkipChapter) {
            e.preventDefault();
            skipActiveChapter();
          }
          break;
        case 'Escape':
          if (skipState.countdown !== null) {
            cancelAutoSkip();
          } else if (openMenu !== 'none') {
            setOpenMenu('none');
          } else if (!getFullscreenElement()) {
            onClose();
          }
          break;
        default:
          if (e.key >= '0' && e.key <= '9' && !e.metaKey && !e.ctrlKey && !e.altKey && durationRef.current > 0) {
            e.preventDefault();
            seekTo((Number(e.key) / 10) * durationRef.current);
          }
          break;
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [
    togglePlay,
    seekBy,
    seekTo,
    applyVolume,
    volume,
    wakeOSD,
    toggleMute,
    toggleFullscreen,
    onClose,
    lobbyOpen,
    problem,
    openMenu,
    plan,
    activeSkipChapter,
    skipActiveChapter,
    skipState.countdown,
    cancelAutoSkip,
  ]);

  function showQualityNotice(message: string) {
    if (qualityNoticeTimerRef.current !== null) window.clearTimeout(qualityNoticeTimerRef.current);
    setQualityNotice(message);
    qualityNoticeTimerRef.current = window.setTimeout(() => {
      qualityNoticeTimerRef.current = null;
      setQualityNotice(null);
    }, 4000);
  }

  // Auto step-down after repeated rebuffering (see StallTracker): only for remote sessions on
  // Auto, when the server can transcode, outside Watch Together, while the video is playing. It
  // negotiates the lower preset first and switches only when that succeeds, so a failure keeps
  // the current stream playing.
  requestStepDownRef.current = () => {
    const current = planRef.current;
    const video = videoRef.current;
    if (
      qualityId !== 'auto' ||
      stepDownPromiseRef.current ||
      !current?.remote ||
      !current.can_transcode ||
      stepDownBlockedRef.current === current.session_id ||
      activeTogetherRef.current ||
      !video ||
      video.paused
    ) {
      return;
    }
    const next = nextLowerPreset(availablePresets, current, detail?.bitrate);
    if (!next) return;
    const seq = negotiateSeqRef.current;
    const seekGen = seekGenRef.current;
    const opts = buildCurrentOpts({
      max_bitrate: next.maxBitrate,
      max_height: next.height,
      force_transcode: undefined,
      quality_reason: 'auto_step_down',
      start_position_ms: Math.floor(currentTimeRef.current * 1000),
    });
    stepDownPromiseRef.current = api
      .negotiatePlayback(itemId, opts)
      .then((p) => {
        if (!mountedRef.current || seq !== negotiateSeqRef.current || planRef.current?.session_id !== current.session_id) {
          // A seek, quality or item change got there first; drop this one.
          api.stopPlaybackSession(p.session_id).catch(() => {});
          return;
        }
        if (planIsLower(p, current, detail?.bitrate)) {
          setAutoPreset(next);
          setAutoReason('auto_step_down');
          // This video stays at the lowered rung; the next play probes the connection again.
          clearCachedProbe();
          showQualityNotice('Lowered quality for a smoother picture');
        } else {
          stepDownBlockedRef.current = current.session_id;
          if (current.mode === 'direct') {
            // The server could not lower it: keep the current Direct Play stream, which outlives
            // its replaced session, and say nothing.
            api.stopPlaybackSession(p.session_id).catch(() => {});
            return;
          }
          // The server already replaced the current HLS session, so it cannot continue: switch to
          // the returned plan without announcing anything.
        }
        const v = videoRef.current;
        if (v) shouldAutoPlayRef.current = !v.paused;
        const restartMs = stepDownRestartMs(seekGen, seekGenRef.current, currentTimeRef.current);
        if (restartMs !== null) {
          // The viewer seeked meanwhile: p starts at the old position. Renegotiate the same
          // quality where they are now (this replaces p on the server; it waits for this step-down
          // to settle and cancels any pending debounced seek, which it covers).
          negotiate({ ...opts, start_position_ms: restartMs });
          return;
        }
        negotiate(opts, false, undefined, p);
      })
      .catch(() => {
        // Keep playing the current stream.
      })
      .finally(() => {
        stepDownPromiseRef.current = null;
      });
  };

  function handleAutoQuality() {
    setOpenMenu('none');
    if (qualityId === 'auto') return;
    shouldAutoPlayRef.current = videoRef.current ? !videoRef.current.paused || buffering : true;
    setQualityId('auto');
    setAutoPreset(null);
    setAutoReason('auto');
    // Same start as a fresh play: the probe (cached in the tab, or at most 1.5s) picks the rung,
    // and server limits and step-down take it from there.
    const seq = negotiateSeqRef.current;
    probeNetwork()
      .catch(() => null)
      .then((probe) => {
        if (!mountedRef.current || seq !== negotiateSeqRef.current) return;
        const preset =
          probe?.remote && probe.throughputBps
            ? pickStartPreset(availablePresets, probe.throughputBps, detail?.bitrate)
            : null;
        if (preset) setAutoPreset(preset);
        negotiate({
          ...(preset ? { max_bitrate: preset.maxBitrate, max_height: preset.height, quality_reason: 'auto' as const } : {}),
          audio_stream_index: selectedAudioIdx,
          burn_subtitle_stream_index: burnSubStreamIdx,
          start_position_ms: Math.floor(currentTimeRef.current * 1000),
        });
      });
  }

  function handleQualityChange(preset: QualityPreset) {
    shouldAutoPlayRef.current = videoRef.current ? !videoRef.current.paused || buffering : true;
    setQualityId(preset.id);
    const posMS = Math.floor(currentTimeRef.current * 1000);
    negotiate({
      ...manualQualityOpts(preset),
      audio_stream_index: selectedAudioIdx,
      burn_subtitle_stream_index: burnSubStreamIdx,
      start_position_ms: posMS,
    });
    setOpenMenu('none');
  }

  function persistSeriesTrackPref(update: {
    audio_language?: string;
    audio_title?: string;
    subtitle_mode?: '' | 'off' | 'track';
    subtitle_language?: string;
    subtitle_title?: string;
    subtitle_forced?: boolean;
  }) {
    const kind = detail?.kind ?? initialItem?.kind;
    const libId = detail?.library_id ?? initialItem?.library_id;
    const seriesTitle = detail?.series_title ?? initialItem?.series_title;
    if (kind !== 'episode' || !libId || !seriesTitle) return;
    api
      .setSeriesTrackPreference({
        library_id: libId,
        series_title: seriesTitle,
        ...update,
      })
      .then((pref) => {
        viewCache.setSeriesTrackPref(libId, seriesTitle, pref);
      })
      .catch(() => {
        viewCache.deleteSeriesTrackPref(libId, seriesTitle);
      });
  }

  function handleAudioChange(idx: number | undefined, burnOverride?: number | undefined, clearBurn = false, skipRemember = false) {
    shouldAutoPlayRef.current = videoRef.current ? !videoRef.current.paused || buffering : true;
    setSelectedAudioIdx(idx);
    if (!skipRemember && idx !== undefined) {
      const tr = (plan?.audio_tracks ?? []).find((t) => t.index === idx);
      if (tr) {
        persistSeriesTrackPref({
          audio_language: tr.language ?? '',
          audio_title: tr.title ?? '',
        });
      }
    }
    const posMS = Math.floor(currentTimeRef.current * 1000);
    negotiate(
      buildCurrentOpts({
        audio_stream_index: idx,
        ...(clearBurn ? { burn_subtitle_stream_index: burnOverride } : {}),
        start_position_ms: posMS,
      }),
    );
    setOpenMenu('none');
  }

  function handleSubtitleSelect(sub: SubtitleStream | null) {
    if (!sub) {
      setSelectedSubIdx(null);
      persistSeriesTrackPref({ subtitle_mode: 'off' });
      if (burnSubStreamIdx !== undefined) {
        shouldAutoPlayRef.current = videoRef.current ? !videoRef.current.paused || buffering : true;
        setBurnSubStreamIdx(undefined);
        negotiate(
          buildCurrentOpts({
            burn_subtitle_stream_index: undefined,
            start_position_ms: Math.floor(currentTimeRef.current * 1000),
          }),
        );
      }
      return;
    }

    persistSeriesTrackPref({
      subtitle_mode: 'track',
      subtitle_language: sub.language ?? '',
      subtitle_title: sub.label ?? '',
      subtitle_forced: Boolean(sub.forced),
    });

    if (sub.requires_burn_in && sub.stream_index !== undefined) {
      shouldAutoPlayRef.current = videoRef.current ? !videoRef.current.paused || buffering : true;
      setSelectedSubIdx(sub.index);
      setBurnSubStreamIdx(sub.stream_index);
      setSubCues([]);
      negotiate(
        buildCurrentOpts({
          burn_subtitle_stream_index: sub.stream_index,
          start_position_ms: Math.floor(currentTimeRef.current * 1000),
        }),
      );
      setOpenMenu('none');
      return;
    }

    setSelectedSubIdx(sub.index);
    if (burnSubStreamIdx !== undefined) {
      shouldAutoPlayRef.current = videoRef.current ? !videoRef.current.paused || buffering : true;
      setBurnSubStreamIdx(undefined);
      negotiate(
        buildCurrentOpts({
          burn_subtitle_stream_index: undefined,
          start_position_ms: Math.floor(currentTimeRef.current * 1000),
        }),
      );
    }
  }

  function handleSpeedChange(rate: number) {
    // The room keeps everyone at 1× (and nudges the rate itself to correct drift).
    if (activeTogetherRef.current) return;
    setPlaybackRate(rate);
    if (videoRef.current) videoRef.current.playbackRate = rate;
  }

  // Subtitle appearance is synced to the user's server preferences so it follows them across
  // devices. Apply locally at once, then save after a short pause so rapid taps make one request.
  function handleSubStyleChange(next: SubtitleStyle) {
    setSubStyle(next);
    pendingSubStyleRef.current = { ...pendingSubStyleRef.current, ...changedSubtitleOptions(subStyle, next) };
    if (subStyleSaveTimerRef.current !== null) window.clearTimeout(subStyleSaveTimerRef.current);
    subStyleSaveTimerRef.current = window.setTimeout(flushSubStyle, 600);
  }

  // Dual-audio quick Sub / Dub toggle detection (Japanese + English audio tracks on anime titles)
  const jpAudioTrack = useMemo(
    () => (plan?.audio_tracks ?? []).find((tr) => normalizeLangCode(tr.language) === 'ja') ?? null,
    [plan],
  );
  const enAudioTrack = useMemo(
    () => (plan?.audio_tracks ?? []).find((tr) => normalizeLangCode(tr.language) === 'en') ?? null,
    [plan],
  );
  const isAnimeTitle = useMemo(() => {
    if (activeItem?.library_id && animeLibraryIds && animeLibraryIds.size > 0) {
      return animeLibraryIds.has(activeItem.library_id);
    }
    return (activeItem?.genres ?? []).some((g) => g.toLowerCase() === 'anime');
  }, [activeItem?.library_id, activeItem?.genres, animeLibraryIds]);
  const isDualAudioAnime = Boolean(jpAudioTrack && enAudioTrack && isAnimeTitle);
  const activeAudioTrack = useMemo(() => {
    const tracks = plan?.audio_tracks ?? [];
    if (selectedAudioIdx !== undefined) {
      return tracks.find((t) => t.index === selectedAudioIdx) ?? null;
    }
    return tracks.find((t) => t.default) ?? tracks[0] ?? null;
  }, [plan, selectedAudioIdx]);
  const isCurrentlyJapanese = normalizeLangCode(activeAudioTrack?.language) === 'ja';

  function handleToggleSubDub() {
    if (!jpAudioTrack || !enAudioTrack || !plan) return;
    const switchToDub = isCurrentlyJapanese;
    const targetAudio = switchToDub ? enAudioTrack : jpAudioTrack;
    const subs = (plan.subtitles ?? []).filter((s) => !s.requires_burn_in);
    let chosenSub: SubtitleStream | undefined;
    if (switchToDub) {
      chosenSub = subs.find((s) => s.forced && normalizeLangCode(s.language) === 'en') ?? subs.find((s) => s.forced);
      setSelectedSubIdx(chosenSub ? chosenSub.index : null);
    } else {
      chosenSub =
        subs.find((s) => !s.forced && normalizeLangCode(s.language) === 'en') ??
        subs.find((s) => !s.forced);
      setSelectedSubIdx(chosenSub ? chosenSub.index : null);
    }
    persistSeriesTrackPref({
      audio_language: targetAudio.language ?? '',
      audio_title: targetAudio.title ?? '',
      subtitle_mode: chosenSub ? 'track' : 'off',
      subtitle_language: chosenSub?.language ?? '',
      subtitle_title: chosenSub?.label ?? '',
      subtitle_forced: Boolean(chosenSub?.forced),
    });
    const hadBurnIn = burnSubStreamIdx !== undefined;
    if (hadBurnIn) {
      setBurnSubStreamIdx(undefined);
    }
    handleAudioChange(targetAudio.index, undefined, hadBurnIn, true);
  }

  // Scrubber pointer drag + hover preview handlers
  const ratioFromClientX = useCallback((clientX: number) => {
    const el = scrubberRef.current;
    if (!el) return 0;
    const rect = el.getBoundingClientRect();
    return Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
  }, []);

  const handleScrubPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (duration <= 0) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    draggingRef.current = true;
    const ratio = ratioFromClientX(e.clientX);
    setCurrentTime(ratio * duration);
    setScrubPreviewSec(ratio * duration);
    setScrubPreviewPct(ratio * 100);
  };

  const handleScrubPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (duration <= 0) return;
    const ratio = ratioFromClientX(e.clientX);
    setScrubPreviewSec(ratio * duration);
    setScrubPreviewPct(ratio * 100);
    if (draggingRef.current) {
      setCurrentTime(ratio * duration);
    }
  };

  const handleScrubPointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!draggingRef.current) return;
    draggingRef.current = false;
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
    const ratio = ratioFromClientX(e.clientX);
    seekTo(ratio * duration, true);
  };

  // Frame-accurate subtitle cue tracking while playing via requestVideoFrameCallback
  // (using presented frame mediaTime) with requestAnimationFrame fallback, avoiding ~250ms
  // HTML5 `timeupdate` jitter and only triggering React renders when the cue text changes.
  useEffect(() => {
    if (selectedSubIdx === null || subCues.length === 0) {
      setActiveSubs(NO_ACTIVE_SUBS);
      return;
    }

    const syncCueAt = (absSec: number) => {
      const next = resolveActiveSubtitles(subCues, absSec, subOffsetSec);
      setActiveSubs((prev) => (prev.key === next.key ? prev : next));
    };

    const video = videoRef.current;
    if (!playing || !video) {
      return;
    }

    const getLiveAbsTime = (frameMediaTime?: number) => {
      if (draggingRef.current) return currentTimeRef.current;
      const localSec =
        typeof frameMediaTime === 'number' && Number.isFinite(frameMediaTime)
          ? frameMediaTime
          : Number.isFinite(video.currentTime)
            ? video.currentTime
            : 0;
      return streamOffsetSec + localSec;
    };

    syncCueAt(getLiveAbsTime());

    type VideoFrameCallback = (now: DOMHighResTimeStamp, metadata: { mediaTime: number }) => void;
    const vWithRVFC = video as HTMLVideoElement & {
      requestVideoFrameCallback?: (cb: VideoFrameCallback) => number;
      cancelVideoFrameCallback?: (id: number) => void;
    };

    let cancelled = false;
    if (typeof vWithRVFC.requestVideoFrameCallback === 'function') {
      let handle = 0;
      const onFrame: VideoFrameCallback = (_now, metadata) => {
        if (cancelled) return;
        syncCueAt(getLiveAbsTime(metadata?.mediaTime));
        handle = vWithRVFC.requestVideoFrameCallback!(onFrame);
      };
      handle = vWithRVFC.requestVideoFrameCallback(onFrame);
      return () => {
        cancelled = true;
        vWithRVFC.cancelVideoFrameCallback?.(handle);
      };
    }

    let rafId = 0;
    const tick = () => {
      if (cancelled) return;
      syncCueAt(getLiveAbsTime());
      rafId = window.requestAnimationFrame(tick);
    };
    rafId = window.requestAnimationFrame(tick);
    return () => {
      cancelled = true;
      window.cancelAnimationFrame(rafId);
    };
  }, [playing, selectedSubIdx, subCues, subOffsetSec, streamOffsetSec]);

  // Keep subtitles immediately in sync when paused, scrubbing, or adjusting timing offset.
  useEffect(() => {
    if (selectedSubIdx === null || subCues.length === 0) {
      setActiveSubs(NO_ACTIVE_SUBS);
      return;
    }
    if (playing && !draggingRef.current) return;
    const next = resolveActiveSubtitles(subCues, currentTime, subOffsetSec);
    setActiveSubs((prev) => (prev.key === next.key ? prev : next));
  }, [playing, selectedSubIdx, subCues, currentTime, subOffsetSec]);

  const remainingSec = Math.max(0, duration - currentTime);
  const endsAtLabel = useMemo(() => {
    if (!duration || remainingSec <= 0) return '';
    const endDate = new Date(Date.now() + (remainingSec / playbackRate) * 1000);
    return `Ends at ${endDate.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`;
  }, [duration, remainingSec, playbackRate]);

  const progressPct = duration > 0 ? Math.min(100, (currentTime / duration) * 100) : 0;
  const bufferedPct = duration > 0 ? Math.min(100, (bufferedEnd / duration) * 100) : 0;
  const bufferAheadSec = Math.max(0, bufferedEnd - currentTime);

  const activeEpisodeCode = activeItem?.series_title ? episodeCode(activeItem) : '';
  const epPrefix =
    activeItem?.series_title && activeEpisodeCode
      ? `${activeItem.series_title} · ${activeEpisodeCode} · `
      : '';
  /** An episode's own name, or nothing when the file only gave it its number. */
  const episodeName =
    activeItem && !isDuplicateEpisodeTitle(activeItem.title, activeEpisodeCode) ? activeItem.title : '';
  const problemTitle = activeEpisodeCode && !episodeName ? [activeItem?.series_title, activeEpisodeCode].filter(Boolean).join(' ') : activeItem?.title ?? '';
  const titleText = activeItem
    ? `${epPrefix}${activeItem.title}${activeItem.year && !activeItem.series_title ? ` (${activeItem.year})` : ''}`
    : 'Loading…';

  const isEpisode = activeItem?.kind === 'episode' && Boolean(activeItem?.series_title);
  const upNextActive = upNextCountdown !== null && nextItem !== null;
  const dismissUpNext = useCallback(() => {
    setUpNextDismissed(true);
    setUpNextCountdown(null);
    cancelAutoSkip();
  }, [cancelAutoSkip]);

  // Up Next starts when the closing credits do: the last outro segment that runs to (nearly) the
  // end of the file. Without one it starts when the file ends, as before.
  const creditsStartSec = useMemo(() => {
    if (duration <= 0) return null;
    const outros = skipSegments
      .filter((sg) => sg.kind === 'outro' && sg.end_ms / 1000 >= duration - 20)
      .sort((a, b) => b.start_ms - a.start_ms);
    return outros.length > 0 ? outros[0].start_ms / 1000 : null;
  }, [skipSegments, duration]);
  useEffect(() => {
    creditsStartRef.current = creditsStartSec !== null ? { itemId, startSec: creditsStartSec } : null;
  }, [itemId, creditsStartSec]);
  useEffect(() => {
    if (creditsStartSec === null || !nextItem || upNextDismissed || problem) return;
    if (userPreferences?.autoplay_next === false) return;
    const inCredits = currentTime >= creditsStartSec && currentTime < duration - 1;
    if (inCredits && upNextCountdown === null) {
      setUpNextTotal(UP_NEXT_CREDITS_SECONDS);
      setUpNextCountdown(UP_NEXT_CREDITS_SECONDS);
    } else if (!inCredits && currentTime < creditsStartSec - 1 && upNextCountdown !== null) {
      // Seeking back out of the credits puts the episode back full screen.
      setUpNextCountdown(null);
    }
  }, [creditsStartSec, currentTime, duration, nextItem, problem, upNextDismissed, upNextCountdown, userPreferences?.autoplay_next]);

  // Season episodes for the Episodes panel, fetched the first time it opens on an episode.
  const seasonKey = isEpisode
    ? `${activeItem?.library_id}|${activeItem?.series_title}|${activeItem?.season_number ?? ''}`
    : '';
  useEffect(() => {
    if (openMenu !== 'episodes' || !isEpisode || !activeItem?.series_title) return;
    if (seasonEpisodes?.key === seasonKey) return;
    const controller = new AbortController();
    api
      .getSeriesDetail(activeItem.library_id, activeItem.series_title, controller.signal)
      .then((d) => {
        const season =
          d.seasons.find((sn) => sn.season_number === activeItem.season_number) ?? d.seasons[0];
        setSeasonEpisodes({ key: seasonKey, episodes: season?.episodes ?? [] });
      })
      .catch(() => {});
    return () => controller.abort();
  }, [openMenu, isEpisode, activeItem, seasonKey, seasonEpisodes?.key]);

  // Scrub bar split into one segment per chapter (when chapter markers are on and there are chapters).
  const chapterSegments = useMemo(() => {
    if (!(userPreferences?.show_chapter_markers ?? true) || duration <= 0 || chapters.length < 2) return null;
    const sorted = [...chapters].sort((a, b) => a.start_ms - b.start_ms);
    const segs: { key: string; title: string; start: number; end: number; skippable: boolean }[] = [];
    if (sorted[0].start_ms / 1000 > 1) {
      segs.push({ key: 'lead', title: '', start: 0, end: sorted[0].start_ms / 1000, skippable: false });
    }
    sorted.forEach((ch, i) => {
      const start = Math.max(0, ch.start_ms / 1000);
      const next = sorted[i + 1];
      const end = Math.min(duration, next ? next.start_ms / 1000 : Math.max(ch.end_ms / 1000, duration));
      if (end - start < 0.5) return;
      segs.push({
        key: String(ch.index),
        title: ch.title || `Chapter ${ch.index + 1}`,
        start,
        end,
        skippable: ch.kind !== 'chapter',
      });
    });
    return segs.length >= 2 ? segs : null;
  }, [chapters, duration, userPreferences?.show_chapter_markers]);

  // Rendered picture rectangle inside the stage, used to place positioned (sign) cues on the frame.
  const videoRect = useMemo(() => {
    const vidW = decodedResolution?.width || detail?.video_width || initialItem?.video_width || 0;
    const vidH = decodedResolution?.height || detail?.video_height || initialItem?.video_height || 0;
    const sw = stageSize.width;
    const sh = stageSize.height;
    if (sw <= 0 || sh <= 0 || vidW <= 0 || vidH <= 0) return { left: 0, top: 0, width: sw, height: sh };
    const width = Math.min(sw, sh * (vidW / vidH));
    const height = Math.min(sh, sw / (vidW / vidH));
    return { left: (sw - width) / 2, top: (sh - height) / 2, width, height };
  }, [
    decodedResolution?.width,
    decodedResolution?.height,
    detail?.video_width,
    detail?.video_height,
    initialItem?.video_width,
    initialItem?.video_height,
    stageSize.width,
    stageSize.height,
  ]);

  const upNextVideoStyle = useMemo(() => {
    const sw = stageSize.width;
    const sh = stageSize.height;
    if (!upNextActive || sw <= 0 || sh <= 0 || videoRect.width <= 0) {
      return { transform: 'translate(0px, 0px) scale(1)', clipPath: 'inset(0px 0px 0px 0px round 0px)' };
    }
    const phone = sw < 640;
    const margin = phone ? 16 : 32;
    const targetW = phone ? sw * 0.55 : Math.min(440, sw * 0.36);
    const scale = targetW / videoRect.width;
    const tx = margin - scale * videoRect.left;
    const ty = margin - scale * videoRect.top;
    const right = sw - videoRect.left - videoRect.width;
    const bottom = sh - videoRect.top - videoRect.height;
    return {
      transform: `translate(${tx}px, ${ty}px) scale(${scale})`,
      clipPath: `inset(${videoRect.top}px ${right}px ${bottom}px ${videoRect.left}px round ${(phone ? 18 : 24) / scale}px)`,
    };
  }, [upNextActive, stageSize.width, stageSize.height, videoRect]);

  // Keep subtitles cleanly inside the rendered video frame instead of dipping into bottom letterbox bars.
  const subtitleBottomPx = useMemo(() => {
    const vidW = decodedResolution?.width || detail?.video_width || initialItem?.video_width || 0;
    const vidH = decodedResolution?.height || detail?.video_height || initialItem?.video_height || 0;
    let letterboxBottom = 0;
    if (stageSize.width > 0 && stageSize.height > 0 && vidW > 0 && vidH > 0) {
      const renderedH = Math.min(stageSize.height, stageSize.width / (vidW / vidH));
      letterboxBottom = Math.max(0, Math.round((stageSize.height - renderedH) / 2));
    }
    const insideFrame = letterboxBottom + 32;
    return osdVisible ? Math.max(120, insideFrame) : Math.max(48, insideFrame);
  }, [
    decodedResolution?.width,
    decodedResolution?.height,
    detail?.video_width,
    detail?.video_height,
    initialItem?.video_width,
    initialItem?.video_height,
    stageSize.width,
    stageSize.height,
    osdVisible,
  ]);

  const activeChapter = useMemo(
    () => (activeChapterIndex !== null ? chapters.find((ch) => ch.index === activeChapterIndex) ?? null : null),
    [chapters, activeChapterIndex],
  );

  const showPauseStage =
    !playing &&
    !loading &&
    !buffering &&
    !problem &&
    !upNextActive &&
    openMenu === 'none' &&
    !lobbyOpen &&
    !needsGesture &&
    Boolean(activeItem);

  // The admin's remote cap or upload budget lowered what the viewer picked: say so, never silently.
  const serverLimitNote =
    plan && (plan.limited_by === 'user_cap' || plan.limited_by === 'budget') && plan.limit_bitrate
      ? `Limited to ${formatMbps(plan.limit_bitrate)} by your server`
      : '';

  const sourceAudioCodec = activeAudioTrack?.codec || detail?.audio_codec || initialItem?.audio_codec;
  const selectedSubLabel = selectedSubIdx !== null ? plan?.subtitles?.find((t) => t.index === selectedSubIdx) : undefined;
  const playbackDetailRows: [label: string, value: string][] =
    showStats && plan
      ? (
          [
            [
              'Video',
              [
                formatVideoCodec(detail?.video_codec || initialItem?.video_codec),
                detail?.video_width ? `${detail.video_width} × ${detail.video_height}` : '',
                detail?.video_hdr && detail.video_hdr !== 'sdr' ? formatHDRLabel(detail.video_hdr) : '',
              ]
                .filter(Boolean)
                .join(' · '),
            ],
            [
              'Audio',
              [formatName(sourceAudioCodec), channelsLabel(activeAudioTrack?.channels)].filter(Boolean).join(' · '),
            ],
            ['Subtitles', selectedSubLabel ? formatName(selectedSubLabel.format) : ''],
            ['File', (detail?.container || initialItem?.container || '').toUpperCase()],
            ['Data rate', detail?.bitrate ? formatMbps(detail.bitrate) : ''],
            [
              'Converted video',
              plan.mode === 'transcode'
                ? `${formatVideoCodec(plan.target_video_codec || 'h264')}${plan.hdr_preserved ? ' · HDR kept' : ''}`
                : '',
            ],
            ['Converted audio', plan.mode !== 'direct' && !plan.audio_copy ? 'AAC' : ''],
            ['Converted by', plan.mode === 'transcode' ? converterName(plan.hw_accel) : ''],
            ['HDR', plan.mode === 'transcode' && !plan.hdr_preserved ? toneMapName(plan.hdr_tonemap) : ''],
            [
              'Shown at',
              decodedResolution && decodedResolution.width !== detail?.video_width
                ? `${decodedResolution.width} × ${decodedResolution.height}`
                : '',
            ],
            ['Loaded ahead', `${bufferAheadSec.toFixed(1)} s`],
            ['Dropped frames', String(droppedFrames)],
            ['Speed', playbackRate !== 1 ? `${playbackRate}×` : ''],
            ['Subtitle timing', subOffsetSec !== 0 ? `${subOffsetSec > 0 ? '+' : ''}${subOffsetSec.toFixed(2)} s` : ''],
            [
              'Player',
              playerEngine === 'hls.js' ? 'hls.js' : playerEngine === 'safari-hls' ? 'Safari HLS' : 'Browser',
            ],
          ] as [string, string][]
        ).filter(([, value]) => value)
      : [];
  const audioLabels = useMemo(() => audioTrackLabels(plan?.audio_tracks ?? []), [plan]);
  const subtitleLabels = useMemo(() => subtitleTrackLabels(plan?.subtitles ?? [], plan?.transcode_enabled !== false), [plan]);

  return (
    <div
      ref={containerRef}
      data-theme="dark"
      onMouseMove={wakeOSD}
      className={`fixed inset-0 z-40 bg-black flex flex-col select-none ${
        !osdVisible && playing ? 'cursor-none' : ''
      }`}
    >
      {/* Video Stage */}
      <div
        ref={stageRef}
        className="relative flex-1 w-full h-full flex items-center justify-center overflow-hidden"
        onClick={() => {
          if (openMenu !== 'none') {
            setOpenMenu('none');
          } else if (lobbyOpen) {
            return;
          } else if (!osdVisible) {
            wakeOSD();
          } else {
            togglePlay();
          }
        }}
        onDoubleClick={lobbyOpen ? undefined : toggleFullscreen}
      >
        {/* Up Next: the next episode's backdrop fills the stage while this one plays on in a corner card */}
        {upNextActive && nextItem && (
          <div aria-hidden="true" className="absolute inset-0 z-0 bg-[#06070e]">
            {nextItem.backdrop_url && (
              <img
                src={artworkThumbUrl(nextItem.backdrop_url, 1280)}
                srcSet={artworkSrcSet(nextItem.backdrop_url, [720, 1280, 1920, 2560])}
                sizes="100vw"
                alt=""
                className="w-full h-full object-cover object-top"
              />
            )}
            <div className="absolute inset-0 bg-gradient-to-r from-[#06070e] via-[#06070e]/78 via-38% to-transparent to-76%" />
            <div className="absolute inset-0 bg-gradient-to-t from-[#06070e] via-[#06070e]/35 via-36% to-transparent" />
          </div>
        )}
        <video
          ref={videoRef}
          className={`w-full h-full object-contain origin-top-left transition-[transform,clip-path] duration-500 ease-out motion-reduce:transition-none ${
            upNextActive ? 'relative z-10 cursor-pointer' : ''
          }`}
          style={upNextVideoStyle}
          onClick={
            upNextActive
              ? (e) => {
                  e.stopPropagation();
                  dismissUpNext();
                }
              : undefined
          }
          title={upNextActive ? 'Keep watching' : undefined}
          playsInline
        />

        {/* Loading / Buffering / Error State */}
        {(loading || buffering) && !problem && (
          <div className="absolute inset-0 flex items-center justify-center pointer-events-none">
            <div className="lune-glass lune-rail rounded-full p-3.5">
              <Loader2 className="w-6 h-6 text-ink motion-safe:animate-spin" aria-hidden="true" />
            </div>
          </div>
        )}
        {problem && (
          <PlaybackProblemScreen
            key={problem.kind}
            problem={problem}
            title={problemTitle}
            backdropUrl={activeItem?.backdrop_url}
            isAdmin={isAdmin}
            onRetry={retryPlayback}
            onBack={onClose}
          />
        )}

        {/* Soft Screen-Lit Room pause stage: settles in gently on the lower-left when paused */}
        {showPauseStage && activeItem && (
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-0 z-[12] transition-opacity duration-300 motion-reduce:transition-none"
          >
            <div className="absolute inset-0 bg-gradient-to-r from-[#06070e]/78 via-[#06070e]/36 via-38% to-transparent to-70%" />
            <div
              className={`absolute left-4 right-4 sm:left-8 sm:right-auto sm:max-w-[460px] flex flex-col gap-2 text-white transition-[bottom] duration-200 motion-reduce:transition-none ${
                activeCueText
                  ? activeSkipChapter
                    ? 'bottom-[216px] sm:bottom-48'
                    : 'bottom-44 sm:bottom-48'
                  : activeSkipChapter
                    ? 'bottom-[184px] sm:bottom-36'
                    : 'bottom-36 sm:bottom-36'
              }`}
            >
              <p className="text-[13px] sm:text-sm text-white/75 tabular-nums flex flex-wrap items-center gap-x-2 gap-y-0.5">
                <span className="font-semibold text-white">Paused</span>
                {isEpisode && episodeCode(activeItem) && (
                  <>
                    <span className="text-white/45">·</span>
                    <span>{episodeCode(activeItem)}</span>
                  </>
                )}
                {!isEpisode && activeItem.year ? (
                  <>
                    <span className="text-white/45">·</span>
                    <span>{activeItem.year}</span>
                  </>
                ) : null}
                {activeChapter?.title && (
                  <>
                    <span className="text-white/45">·</span>
                    <span className="truncate max-w-[220px]">{activeChapter.title}</span>
                  </>
                )}
                {remainingSec > 60 && (
                  <>
                    <span className="text-white/45">·</span>
                    <span>{formatRuntime(remainingSec * 1000)} left</span>
                  </>
                )}
              </p>
              <h2 className="text-2xl sm:text-[40px] font-bold tracking-[-0.035em] leading-[1.06] pb-[0.16em] line-clamp-2 text-white">
                {(isEpisode && !episodeName && activeItem.series_title) || activeItem.title}
              </h2>
              {activeItem.overview && (
                <p className="max-sm:hidden text-[15px] leading-relaxed text-white/80 line-clamp-2">
                  {activeItem.overview}
                </p>
              )}
            </div>
          </div>
        )}

        {/* Positioned cues (ASS signs, top-aligned lines). Each box is translated by its own
            position percentage, so it always stays inside the picture even when anchored at an edge. */}
        {!upNextActive && activeSubs.placed.length > 0 && videoRect.width > 0 && (
          <div
            className="absolute z-[14] pointer-events-none"
            style={{ left: videoRect.left, top: videoRect.top, width: videoRect.width, height: videoRect.height }}
          >
            {activeSubs.placed.map((c, i) => (
              <PlacedCueBox
                key={`${i}:${c.line}:${c.position}`}
                cue={c}
                frameWidth={videoRect.width}
                frameHeight={videoRect.height}
                subStyle={subStyle}
              />
            ))}
          </div>
        )}

        {/* Custom Styled Subtitle Overlay (supports live size & sync offset) */}
        {!upNextActive && activeCueText && (
          <div
            style={{ bottom: `${subtitleBottomPx}px` }}
            className="absolute z-[14] inset-x-6 pointer-events-none flex justify-center transition-[bottom] duration-200 motion-reduce:transition-none"
          >
            <div className={subtitleBoxClass(subStyle)} style={subtitleTextStyle(subStyle)}>
              {renderFormattedSubtitle(activeCueText)}
            </div>
          </div>
        )}

        {/* Playback details: how this file is being played, and why */}
        {showStats && plan && !lobbyOpen && (
          <section
            aria-label="Playback details"
            onClick={(e) => e.stopPropagation()}
            onDoubleClick={(e) => e.stopPropagation()}
            className={`lune-glass lune-rail bg-surface/80! absolute z-30 top-[76px] w-[min(22rem,calc(100vw-2rem))] max-h-[calc(100%-10rem)] short:top-3 short:max-h-[calc(100%-1.5rem)] overflow-y-auto rounded-[24px] px-5 pb-5 pt-3.5 short:pt-2 text-white ${
              openMenu !== 'none' ? 'left-4 sm:left-6' : 'right-4 sm:right-6'
            }`}
          >
            <div className="flex items-center justify-between">
              <h2 className="text-[17px] font-semibold tracking-[-0.02em]">Playback details</h2>
              <button
                type="button"
                onClick={() => setShowStats(false)}
                aria-label="Close playback details"
                className="w-11 h-11 -mr-2.5 rounded-full grid place-items-center text-white/80 hover:text-white hover:bg-white/12 transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/70"
              >
                <X className="w-4 h-4" aria-hidden="true" />
              </button>
            </div>
            <p className="mt-1 text-sm font-medium">{playbackMethod(plan)}</p>
            <p className="mt-0.5 text-[13px] leading-snug text-white/70">
              {[playbackReason(plan, Boolean(directFallbackReason)), serverLimitNote && `${serverLimitNote}.`]
                .filter(Boolean)
                .join(' ')}
            </p>
            <dl className="mt-3.5 pt-3.5 border-t border-white/[0.1] grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1.5 text-[13px] leading-snug tabular-nums [&>dt]:text-white/65 [&>dd]:text-right">
              {playbackDetailRows.map(([label, value]) => (
                <Fragment key={label}>
                  <dt>{label}</dt>
                  <dd>{value}</dd>
                </Fragment>
              ))}
            </dl>
          </section>
        )}

        {/* Skip Intro / Recap / Credits pill. During an auto-skip countdown a ring runs down on it and
            "Watch" cancels (so does Esc). Hidden while a popover is open so it never collides with subtitles or menus. */}
        {activeSkipChapter && !lobbyOpen && !problem && !upNextActive && openMenu === 'none' && (
          <div
            onClick={(e) => e.stopPropagation()}
            className={`absolute z-20 right-4 sm:right-6 flex items-center gap-2 transition-all duration-200 motion-reduce:transition-none ${
              osdVisible ? 'bottom-[124px]' : 'bottom-10'
            }`}
          >
            {skipState.countdown !== null && (
              <button
                type="button"
                onClick={cancelAutoSkip}
                className="lune-glass inline-flex items-center h-11 px-4 rounded-full text-white hover:bg-white/20 text-sm font-semibold transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/70"
              >
                Watch
              </button>
            )}
            <button
              type="button"
              onClick={skipActiveChapter}
              aria-keyshortcuts="S"
              aria-label={
                skipState.countdown !== null ? countdownLabel(activeSkipChapter, skipState.countdown) : undefined
              }
              className="inline-flex items-center gap-2.5 h-11 sm:h-12 pl-4 pr-5 rounded-full bg-white hover:bg-[#e5e5ea] text-[#0c0d12] text-[15px] font-semibold shadow-2xl transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/70 focus-visible:ring-offset-2 focus-visible:ring-offset-black"
            >
              {skipState.countdown !== null ? (
                <svg width="24" height="24" viewBox="0 0 24 24" aria-hidden="true" className="shrink-0 -ml-0.5">
                  <circle cx="12" cy="12" r="10" fill="none" stroke="rgba(12,13,18,0.16)" strokeWidth="3" />
                  <circle
                    cx="12"
                    cy="12"
                    r="10"
                    fill="none"
                    stroke="#0c0d12"
                    strokeWidth="3"
                    strokeLinecap="round"
                    strokeDasharray={`${(2 * Math.PI * 10 * skipState.countdown) / SKIP_COUNTDOWN_SECONDS} ${2 * Math.PI * 10}`}
                    transform="rotate(-90 12 12)"
                    style={{ transition: 'stroke-dasharray 0.9s linear' }}
                  />
                  <text x="12" y="16" textAnchor="middle" fontSize="11" fontWeight="700" fill="#0c0d12">
                    {skipState.countdown}
                  </text>
                </svg>
              ) : null}
              <span>{skipLabel(activeSkipChapter)}</span>
            </button>
          </div>
        )}

        {/* Up Next: next episode details over its backdrop, while this one keeps playing in the corner */}
        {upNextActive && nextItem && (
          <section
            aria-label="Up next"
            onClick={(e) => e.stopPropagation()}
            className="absolute z-20 left-4 right-4 sm:left-8 sm:right-auto bottom-8 sm:bottom-14 sm:max-w-[600px] flex flex-col gap-3 sm:gap-4 text-white"
          >
            <p className="text-sm text-white/80 tabular-nums flex flex-wrap items-center gap-x-2 gap-y-0.5">
              <span className="font-semibold text-white">Up next</span>
              {episodeCode(nextItem) && (
                <>
                  <span className="text-white/45">·</span>
                  <span>{episodeCode(nextItem)}</span>
                </>
              )}
              {nextItem.duration_ms > 0 && (
                <>
                  <span className="text-white/45">·</span>
                  <span>{formatRuntime(nextItem.duration_ms)}</span>
                </>
              )}
            </p>
            <h2 className="text-3xl sm:text-5xl font-bold tracking-[-0.035em] leading-[1.06] pb-[0.16em] line-clamp-2">
              {nextItem.title}
            </h2>
            {nextItem.overview && (
              <p className="max-sm:hidden text-base leading-relaxed text-white/80 line-clamp-3">{nextItem.overview}</p>
            )}
            <div className="flex flex-wrap items-center gap-3 mt-1">
              <button
                type="button"
                onClick={() => advanceToNext(nextItem)}
                className="relative overflow-hidden inline-flex items-center gap-2.5 h-12 pl-5 pr-6 rounded-full bg-white hover:bg-[#e5e5ea] text-[#0c0d12] text-[15px] font-semibold transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/70 focus-visible:ring-offset-2 focus-visible:ring-offset-black"
              >
                <span
                  aria-hidden="true"
                  className="absolute inset-y-0 left-0 bg-[#0c0d12]/12"
                  style={{
                    width: `${Math.min(100, ((upNextTotal - (upNextCountdown ?? upNextTotal)) / upNextTotal) * 100)}%`,
                    transition: 'width 0.9s linear',
                  }}
                />
                <Play className="relative w-[18px] h-[18px] fill-current" aria-hidden="true" />
                <span className="relative tabular-nums">Play next in {upNextCountdown}</span>
              </button>
              <button
                type="button"
                onClick={dismissUpNext}
                className="lune-glass inline-flex items-center h-12 px-5 rounded-full text-white hover:bg-white/20 text-[15px] font-semibold transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/70"
              >
                {creditsStartSec !== null && currentTime < duration - 1 ? 'Watch credits' : 'Cancel'}
              </button>
            </div>
          </section>
        )}

        {/* Watch Together status: who we're waiting for, synchronized starts, others' actions */}
        {(() => {
          let text: string | null = null;
          let spinner = false;
          if (activeTogether && togetherRoom) {
            if (lobbyOpen || problem) {
              text = null;
            } else if (activeTogether.me?.can_watch === false) {
              text = 'The room is playing something your profile can’t watch';
            } else if (togetherRoom.item_id !== itemId) {
              text = 'Switching to what the room is watching…';
              spinner = true;
            } else if (togetherRoom.state === 'waiting') {
              const names = waitingOn(togetherRoom)
                .filter((m) => m.id !== activeTogether.memberId)
                .map((m) => m.display_name);
              text = names.length > 0 ? `Waiting for ${formatNames(names)}…` : 'Getting everyone ready…';
              spinner = true;
            } else if (togetherCountdown) {
              text = 'Starting together…';
              spinner = true;
            }
          }
          if (!text) text = togetherNotice;
          const qualityOnly = !text && Boolean(qualityNotice);
          if (!text) text = qualityNotice;
          if (!text) return null;
          return (
            <div className="pointer-events-none absolute z-30 top-[76px] sm:top-[84px] inset-x-0 flex justify-center px-4">
              <div
                role="status"
                className="lune-glass lune-rail inline-flex items-center gap-2 max-w-full h-10 px-4 rounded-full text-sm font-medium text-white"
              >
                {spinner ? (
                  <Loader2 className="w-4 h-4 shrink-0 text-telemetry motion-safe:animate-spin" aria-hidden="true" />
                ) : qualityOnly ? (
                  <Gauge className="w-4 h-4 shrink-0 text-telemetry" aria-hidden="true" />
                ) : (
                  <Users className="w-4 h-4 shrink-0 text-telemetry" aria-hidden="true" />
                )}
                <span className="truncate">{text}</span>
              </div>
            </div>
          );
        })()}

        {lobbyOpen && !problem && activeTogether && togetherRoom && (
          <WatchTogetherLobby
            session={activeTogether}
            room={togetherRoom}
            item={activeItem}
            publicUrl={publicUrl}
            inviteOpen={openMenu === 'together'}
            onInvite={() => setOpenMenu(openMenu === 'together' ? 'none' : 'together')}
            onLeave={() => onLeaveTogether?.()}
          />
        )}

        {needsGesture && activeTogether && (
          <div className="absolute z-30 inset-0 grid place-items-center bg-black/45">
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                setNeedsGesture(false);
                videoRef.current?.play().catch(() => {});
              }}
              className="inline-flex items-center gap-2.5 h-12 px-6 rounded-full bg-white hover:bg-[#e5e5ea] text-[#0c0d12] text-[15px] font-semibold shadow-2xl transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/70 focus-visible:ring-offset-2 focus-visible:ring-offset-black"
            >
              <Play className="w-5 h-5 fill-current" aria-hidden="true" />
              Join playback
            </button>
          </div>
        )}

        {/* Top OSD Bar */}
        <div
          hidden={lobbyOpen && !problem}
          onClick={(e) => e.stopPropagation()}
          className={`absolute z-20 top-0 inset-x-0 px-3 sm:px-6 pt-3 sm:pt-5 pb-10 bg-gradient-to-b from-[#06070e]/70 via-[#06070e]/24 to-transparent flex items-center justify-between gap-2 sm:gap-4 transition-opacity duration-300 motion-reduce:transition-none ${
            (osdVisible || problem) && !upNextActive ? 'opacity-100' : 'opacity-0 pointer-events-none'
          }`}
        >
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={onClose}
              aria-label={isEpisode && activeItem?.series_title ? `Back to ${activeItem.series_title}` : 'Back'}
              className="lune-glass h-11 px-3.5 sm:pl-3 sm:pr-4 shrink-0 rounded-full inline-flex items-center gap-2 text-sm font-semibold text-white hover:bg-white/20 transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/70"
              title="Back (Esc)"
            >
              <ArrowLeft className="w-4 h-4 shrink-0" aria-hidden="true" />
              <span className="max-sm:hidden truncate max-w-[180px]">
                {isEpisode && activeItem?.series_title ? activeItem.series_title : 'Back'}
              </span>
            </button>
            {isEpisode && activeItem ? (
              <span
                className={`flex flex-col min-w-0 leading-tight transition-opacity duration-200 motion-reduce:transition-none ${
                  showPauseStage ? 'opacity-0' : 'opacity-100'
                }`}
              >
                <span className="text-base sm:text-[18px] font-bold tracking-[-0.02em] text-white truncate tabular-nums">
                  {[episodeCode(activeItem), episodeName].filter(Boolean).join(' · ')}
                </span>
                {(activeChapter?.title || activeItem.series_title) && (
                  <span className="text-xs sm:text-[13px] text-white/70 truncate">
                    {activeChapter?.title || activeItem.series_title}
                  </span>
                )}
              </span>
            ) : (
              <span
                className={`flex flex-col min-w-0 leading-tight transition-opacity duration-200 motion-reduce:transition-none ${
                  showPauseStage ? 'opacity-0' : 'opacity-100'
                }`}
              >
                <span className="text-base sm:text-[18px] font-bold tracking-[-0.02em] text-white truncate">
                  {activeItem?.title ?? titleText}
                </span>
                {(activeChapter?.title || activeItem?.year) && (
                  <span className="text-xs sm:text-[13px] text-white/70 truncate tabular-nums">
                    {[activeItem?.year, activeChapter?.title].filter(Boolean).join(' · ')}
                  </span>
                )}
              </span>
            )}
          </div>

          <button
            type="button"
            onClick={() => setShowStats((v) => !v)}
            aria-label="Playback details"
            aria-pressed={showStats}
            title="Playback details (I)"
            className={`lune-glass w-11 h-11 shrink-0 rounded-full grid place-items-center transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/70 ${
              showStats ? 'bg-white/22 text-white' : 'text-white/90 hover:text-white hover:bg-white/20'
            }`}
          >
            <Info className="w-[18px] h-[18px]" aria-hidden="true" />
          </button>
        </div>

        {/* Bottom OSD: Twin Corner Capsules over Whisper Edge Chapter Scrubber */}
        <div
          hidden={lobbyOpen || Boolean(problem)}
          onClick={(e) => e.stopPropagation()}
          className={`absolute z-20 bottom-0 inset-x-0 px-2 sm:px-6 pb-[max(0.75rem,env(safe-area-inset-bottom))] sm:pb-5 pt-12 sm:pt-16 bg-gradient-to-t from-[#06070e]/82 via-[#06070e]/34 to-transparent transition-opacity duration-300 motion-reduce:transition-none ${
            osdVisible && !upNextActive
              ? openMenu !== 'none'
                ? 'max-sm:opacity-0 max-sm:pointer-events-none opacity-100'
                : 'opacity-100'
              : 'opacity-0 pointer-events-none'
          }`}
        >
          {/* Twin Corner Capsules Row — leaves centre channel open for dialogue subtitles */}
          <div className="flex items-center justify-between gap-1.5 sm:gap-2 mb-2.5 sm:mb-3">
            {/* Left Transport Capsule */}
            <div className="lune-glass lune-rail h-[56px] sm:h-[58px] pl-1.5 pr-1.5 sm:pr-4 rounded-full inline-flex items-center gap-0 sm:gap-1 min-w-0">
              <button
                type="button"
                onClick={togglePlay}
                aria-label={playing ? 'Pause' : 'Play'}
                title="Play / Pause (Space / K)"
                className="w-11 h-11 shrink-0 grid place-items-center rounded-full bg-white hover:bg-[#e5e5ea] text-[#0c0d12] transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/70 focus-visible:ring-offset-2 focus-visible:ring-offset-black"
              >
                {playing ? (
                  <Pause className="w-[18px] h-[18px] fill-current" aria-hidden="true" />
                ) : (
                  <Play className="w-[18px] h-[18px] fill-current ml-0.5" aria-hidden="true" />
                )}
              </button>

              <button
                type="button"
                onClick={() => seekBy(-10)}
                aria-label="Back 10 seconds"
                title="Back 10s (← / J)"
                className="w-11 h-11 shrink-0 grid place-items-center rounded-full text-white/90 hover:text-white hover:bg-white/12 transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/70"
              >
                <RotateCcw className="w-4 h-4" aria-hidden="true" />
              </button>

              <button
                type="button"
                onClick={() => seekBy(30)}
                aria-label="Forward 30 seconds"
                title="Forward 30s (→ / L)"
                className="w-11 h-11 shrink-0 grid place-items-center rounded-full text-white/90 hover:text-white hover:bg-white/12 transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/70"
              >
                <RotateCw className="w-4 h-4" aria-hidden="true" />
              </button>

              {nextItem && (
                <button
                  type="button"
                  onClick={() => selectItem(nextItem)}
                  aria-label={`Next: ${nextItem.title}`}
                  title={`Next: ${nextItem.title}`}
                  className="hidden sm:grid w-11 h-11 shrink-0 place-items-center rounded-full text-white/90 hover:text-white hover:bg-white/12 transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/70"
                >
                  <SkipForward className="w-4 h-4" aria-hidden="true" />
                </button>
              )}

              {/* Volume (desktop/tablet; phones use hardware volume keys so the left capsule stays uncrowded) */}
              <div className="hidden sm:flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={toggleMute}
                  title="Mute (M)"
                  aria-label={muted || volume === 0 ? 'Unmute' : 'Mute'}
                  className="w-11 h-11 shrink-0 grid place-items-center rounded-full text-white/90 hover:text-white hover:bg-white/12 transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/70"
                >
                  {muted || volume === 0 ? (
                    <VolumeX className="w-[18px] h-[18px]" aria-hidden="true" />
                  ) : (
                    <Volume2 className="w-[18px] h-[18px]" aria-hidden="true" />
                  )}
                </button>
                <input
                  type="range"
                  aria-label="Volume"
                  min={0}
                  max={1}
                  step={0.05}
                  value={muted ? 0 : volume}
                  onChange={(e) => applyVolume(Number(e.target.value))}
                  className="hidden md:block w-20 accent-white cursor-pointer"
                />
              </div>

              {/* Elapsed / Total Clock */}
              <span className="hidden sm:inline-flex items-baseline gap-1 pl-1.5 text-[13px] tabular-nums whitespace-nowrap">
                <span className="font-semibold text-white">{formatClock(currentTime)}</span>
                <span className="text-white/50">/</span>
                <span className="text-white/75">{formatClock(duration)}</span>
              </span>

              {endsAtLabel && (
                <span className="hidden xl:inline text-xs text-white/70 ml-2 tabular-nums whitespace-nowrap">
                  {endsAtLabel}
                </span>
              )}
            </div>

            {/* Right Quick Tools Capsule */}
            <div className="lune-glass lune-rail h-[56px] sm:h-[58px] px-1 sm:px-2 rounded-full inline-flex items-center gap-0 sm:gap-1 shrink-0">
              {isDualAudioAnime && (
                <button
                  type="button"
                  onClick={handleToggleSubDub}
                  aria-label={isCurrentlyJapanese ? 'Japanese audio with subtitles; switch to English dub' : 'English dub; switch to Japanese audio'}
                  title={
                    isCurrentlyJapanese
                      ? 'Switch to English Dub (with Signs & Songs)'
                      : 'Switch to Japanese Subbed (with Full Subtitles)'
                  }
                  className={`${activeTogether ? 'hidden sm:inline-flex' : 'inline-flex'} items-center justify-center gap-1.5 min-w-11 h-11 px-2 sm:px-3 rounded-full text-[13px] font-semibold tabular-nums text-white/90 hover:text-white hover:bg-white/12 transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/70`}
                >
                  <Languages className="w-4 h-4 shrink-0" aria-hidden="true" />
                  <span className="hidden xl:inline">{isCurrentlyJapanese ? 'SUB · JP' : 'DUB · EN'}</span>
                </button>
              )}

              {activeTogether && (
                <button
                  type="button"
                  onClick={() => setOpenMenu(openMenu === 'together' ? 'none' : 'together')}
                  aria-pressed={openMenu === 'together'}
                  aria-label="Watch Together"
                  title="Watch Together"
                  className={panelButtonClass(openMenu === 'together')}
                >
                  <span className="relative">
                    <Users className="w-[18px] h-[18px]" aria-hidden="true" />
                    <span className="absolute -top-0.5 -right-1 w-1.5 h-1.5 rounded-full bg-telemetry" aria-hidden="true" />
                  </span>
                  <span className="hidden xl:inline tabular-nums">
                    {togetherRoom ? `Together · ${togetherRoom.members.length}` : 'Together'}
                  </span>
                </button>
              )}

              <button
                type="button"
                onClick={() => setOpenMenu(openMenu === 'playback' ? 'none' : 'playback')}
                aria-pressed={openMenu === 'playback'}
                aria-label="Audio and subtitles"
                title="Audio and subtitles (C turns subtitles on or off)"
                className={panelButtonClass(openMenu === 'playback')}
              >
                <span className="relative">
                  <Captions className="w-[18px] h-[18px]" aria-hidden="true" />
                  {selectedSubIdx !== null && (
                    <span className="absolute -top-0.5 -right-1 w-1.5 h-1.5 rounded-full bg-white" aria-hidden="true" />
                  )}
                </span>
                <span className="hidden xl:inline">Audio &amp; Subs</span>
              </button>

              {(chapters.length > 0 || isEpisode) && (
                <button
                  type="button"
                  onClick={() => {
                    if (openMenu !== 'episodes') setEpisodesTab(isEpisode ? 'episodes' : 'chapters');
                    setOpenMenu(openMenu === 'episodes' ? 'none' : 'episodes');
                  }}
                  aria-pressed={openMenu === 'episodes'}
                  aria-label={isEpisode ? 'Episodes and chapters' : 'Chapters'}
                  className={panelButtonClass(openMenu === 'episodes')}
                >
                  <ListVideo className="w-[18px] h-[18px]" aria-hidden="true" />
                  <span className="hidden xl:inline">{isEpisode ? 'Episodes' : 'Chapters'}</span>
                </button>
              )}

              {/* Settings: quality and playback speed */}
              <button
                type="button"
                onClick={() => setOpenMenu(openMenu === 'settings' ? 'none' : 'settings')}
                aria-pressed={openMenu === 'settings'}
                aria-label="Settings: quality and speed"
                title="Settings (quality and speed)"
                className={`w-11 h-11 grid place-items-center rounded-full transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/70 ${
                  openMenu === 'settings' ? 'bg-white/20 text-white' : 'text-white/90 hover:text-white hover:bg-white/12'
                }`}
              >
                <Settings className="w-[18px] h-[18px]" aria-hidden="true" />
              </button>

              {/* Picture-in-Picture */}
              <button
                type="button"
                onClick={togglePiP}
                aria-label="Picture in Picture"
                title="Picture in Picture"
                className="hidden sm:grid w-11 h-11 place-items-center rounded-full text-white/90 hover:text-white hover:bg-white/12 transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/70"
              >
                <PictureInPicture2 className="w-4 h-4" aria-hidden="true" />
              </button>

              {/* Fullscreen */}
              <button
                type="button"
                onClick={toggleFullscreen}
                aria-label={isFullscreen ? 'Exit fullscreen' : 'Fullscreen'}
                title="Fullscreen (F)"
                className="w-11 h-11 grid place-items-center rounded-full text-white/90 hover:text-white hover:bg-white/12 transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/70"
              >
                {isFullscreen ? (
                  <Minimize className="w-4 h-4" aria-hidden="true" />
                ) : (
                  <Maximize className="w-4 h-4" aria-hidden="true" />
                )}
              </button>
            </div>
          </div>

          {/* Whisper Edge Scrubber Row */}
          <div className="flex items-center gap-2 sm:gap-0 px-0.5">
            <span className="sm:hidden tabular-nums text-[11px] font-medium text-white w-10 text-right shrink-0">
              {formatClock(currentTime)}
            </span>

            <div
              ref={scrubberRef}
              className="relative flex-1 h-5 flex items-center cursor-pointer group touch-none"
              onPointerDown={handleScrubPointerDown}
              onPointerMove={handleScrubPointerMove}
              onPointerUp={handleScrubPointerUp}
              onPointerLeave={() => {
                if (!draggingRef.current) setScrubPreviewSec(null);
              }}
            >
              {/* Hover / Drag Timestamp & Chapter Still Preview */}
              {scrubPreviewSec !== null && duration > 0 && (() => {
                const thumbUrl = hoveredChapter?.thumbnail_url;
                const showThumb = Boolean(thumbUrl && !brokenChapterThumbs[thumbUrl]);
                const chTitle = hoveredChapter?.title || (hoveredChapter ? `Chapter ${hoveredChapter.index + 1}` : '');
                if (hoveredTrickplay && trickplay) {
                  // Scale the sheet so one tile fills the preview box exactly.
                  const boxW = 184;
                  const scale = boxW / trickplay.thumb_width;
                  const boxH = Math.round(trickplay.thumb_height * scale);
                  return (
                    <div
                      className="lune-glass lune-rail absolute bottom-8 -translate-x-1/2 rounded-2xl overflow-hidden pointer-events-none"
                      style={{ left: `${Math.min(88, Math.max(12, scrubPreviewPct))}%`, width: boxW }}
                    >
                      <div
                        className="w-full bg-surface bg-no-repeat"
                        style={{
                          height: boxH,
                          backgroundImage: `url("${hoveredTrickplay.url}")`,
                          backgroundSize: `${trickplay.columns * trickplay.thumb_width * scale}px ${trickplay.rows * trickplay.thumb_height * scale}px`,
                          backgroundPosition: `-${hoveredTrickplay.col * trickplay.thumb_width * scale}px -${hoveredTrickplay.row * trickplay.thumb_height * scale}px`,
                        }}
                      />
                      <div className="px-2.5 py-1.5 flex items-center justify-between gap-2 text-xs leading-tight">
                        <span className="text-white font-medium truncate">{chTitle}</span>
                        <span className="tabular-nums text-white/75 shrink-0">
                          {formatClock(scrubPreviewSec)}
                        </span>
                      </div>
                    </div>
                  );
                }
                if (showThumb && thumbUrl) {
                  return (
                    <div
                      className="lune-glass lune-rail absolute bottom-8 -translate-x-1/2 w-44 sm:w-48 rounded-2xl overflow-hidden pointer-events-none"
                      style={{ left: `${Math.min(88, Math.max(12, scrubPreviewPct))}%` }}
                    >
                      <div className="aspect-video w-full bg-surface overflow-hidden">
                        <img
                          src={thumbUrl}
                          alt={chTitle}
                          onError={() => markChapterThumbBroken(thumbUrl)}
                          className="w-full h-full object-cover"
                        />
                      </div>
                      <div className="px-2.5 py-1.5 flex items-center justify-between gap-2 text-xs leading-tight">
                        <span className="text-white font-medium truncate">{chTitle}</span>
                        <span className="tabular-nums text-white/75 shrink-0">
                          {formatClock(scrubPreviewSec)}
                        </span>
                      </div>
                    </div>
                  );
                }
                return (
                  <div
                    className="lune-glass lune-rail absolute -top-9 -translate-x-1/2 px-2.5 py-1 rounded-full tabular-nums text-xs font-medium text-white pointer-events-none whitespace-nowrap"
                    style={{ left: `${Math.min(96, Math.max(4, scrubPreviewPct))}%` }}
                  >
                    {chTitle ? `${chTitle} · ${formatClock(scrubPreviewSec)}` : formatClock(scrubPreviewSec)}
                  </div>
                );
              })()}

              {chapterSegments ? (
                // One segment per chapter, with a small gap between them; intro/credits/recap/preview
                // segments are dimmer, and the one under the pointer grows.
                <div className="absolute inset-x-0 flex items-center gap-[3px] pointer-events-none">
                  {chapterSegments.map((seg) => {
                    const span = seg.end - seg.start;
                    const playedSec = (progressPct / 100) * duration;
                    const bufferedSec = (bufferedPct / 100) * duration;
                    const played = Math.min(100, Math.max(0, ((playedSec - seg.start) / span) * 100));
                    const buffered = Math.min(100, Math.max(0, ((bufferedSec - seg.start) / span) * 100));
                    const hovered = scrubPreviewSec !== null && scrubPreviewSec >= seg.start && scrubPreviewSec < seg.end;
                    return (
                      <div
                        key={seg.key}
                        className={`relative rounded-full overflow-hidden transition-[height] duration-150 ${
                          hovered ? 'h-2' : 'h-1 group-hover:h-1.5'
                        } ${seg.skippable ? 'bg-white/14' : 'bg-white/24'}`}
                        style={{ flexGrow: span, flexBasis: 0 }}
                      >
                        <div className="absolute inset-y-0 left-0 bg-white/25" style={{ width: `${buffered}%` }} />
                        <div className="absolute inset-y-0 left-0 bg-white" style={{ width: `${played}%` }} />
                      </div>
                    );
                  })}
                </div>
              ) : (
                <>
                  <div className="w-full h-1 group-hover:h-1.5 transition-all rounded-full bg-white/22 overflow-hidden">
                    <div className="h-full bg-white/30 transition-all" style={{ width: `${bufferedPct}%` }} />
                  </div>
                  <div
                    className="absolute left-0 h-1 group-hover:h-1.5 transition-all rounded-full bg-white"
                    style={{ width: `${progressPct}%` }}
                  />
                </>
              )}
              <div
                className="absolute w-3.5 h-3.5 rounded-full bg-white shadow-[0_0_10px_rgba(255,255,255,0.65)] -translate-x-1/2 scale-90 group-hover:scale-110 transition-transform pointer-events-none"
                style={{ left: `${progressPct}%` }}
              />
            </div>

            <span className="sm:hidden tabular-nums text-[11px] text-white/70 w-11 shrink-0">
              -{formatClock(remainingSec)}
            </span>
          </div>
        </div>
        {/* Watch Together panel */}
        {openMenu === 'together' && activeTogether && (
          <PlayerPanel title={lobbyOpen ? 'Invite' : 'Watch Together'} alone={lobbyOpen} onClose={() => setOpenMenu('none')}>
            <WatchTogetherPanel session={activeTogether} publicUrl={publicUrl} onLeave={() => onLeaveTogether?.()} />
          </PlayerPanel>
        )}

        {/* Audio & Subtitles panel */}
        {openMenu === 'playback' && (
          <PlayerPanel title="Audio and subtitles" onClose={() => setOpenMenu('none')}>
            <PanelTabs
              idPrefix="player-playback"
              label="Audio and subtitles"
              tabs={[
                { id: 'tracks', label: 'Tracks' },
                { id: 'look', label: 'Subtitle look' },
              ]}
              active={playbackTab}
              onChange={(id) => setPlaybackTab(id as typeof playbackTab)}
            />
            <div
              role="tabpanel"
              id={`player-playback-panel-${playbackTab}`}
              aria-labelledby={`player-playback-tab-${playbackTab}`}
              className="flex-1 overflow-y-auto px-2.5 pb-[max(1.25rem,env(safe-area-inset-bottom))] pt-1"
            >
              {playbackTab === 'tracks' && (
                <>
                  {(plan?.audio_tracks ?? []).length > 0 && (
                    <>
                      <PanelHeading>Audio</PanelHeading>
                      {(plan?.audio_tracks ?? []).map((tr, i) => {
                        const active =
                          selectedAudioIdx === tr.index || (selectedAudioIdx === undefined && Boolean(tr.default));
                        return (
                          <PanelOption
                            key={tr.index}
                            active={active}
                            onClick={() => handleAudioChange(tr.index)}
                            label={audioLabels[i].label}
                            detail={audioLabels[i].detail}
                          />
                        );
                      })}
                    </>
                  )}
                  <PanelHeading>Subtitles</PanelHeading>
                  <PanelOption active={selectedSubIdx === null} onClick={() => handleSubtitleSelect(null)} label="Off" />
                  {(plan?.subtitles ?? []).map((sub, i) => (
                    <PanelOption
                      key={sub.index}
                      active={selectedSubIdx === sub.index}
                      disabled={Boolean(sub.requires_burn_in && plan && !plan.transcode_enabled)}
                      onClick={() => handleSubtitleSelect(sub)}
                      label={subtitleLabels[i].label}
                      detail={subtitleLabels[i].detail}
                    />
                  ))}
                  {(plan?.subtitles ?? []).length === 0 && (
                    <p className="px-3 py-2 text-[13px] text-white/70">No subtitles in this file.</p>
                  )}
                  {subStatus === 'loading' && (
                    <div className="mx-3 mt-2 flex items-center gap-2 text-[13px] text-white/75">
                      <Loader2 className="w-3.5 h-3.5 motion-safe:animate-spin text-telemetry shrink-0" aria-hidden="true" />
                      Loading subtitles…
                    </div>
                  )}
                  {subStatus === 'error' && (
                    <div className="mx-3 mt-2 flex items-center justify-between gap-2 px-3 py-2 rounded-xl bg-warning/10 border border-warning/25 text-[13px] text-warning">
                      <span>Couldn’t load these subtitles.</span>
                      <button
                        type="button"
                        onClick={() => setSubRetryNonce((n) => n + 1)}
                        className="underline hover:text-white shrink-0 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/70 rounded"
                      >
                        Try again
                      </button>
                    </div>
                  )}
                  {selectedSubIdx !== null && (
                    <div className="mx-2 mt-4 flex items-center justify-between gap-2 rounded-2xl bg-white/[0.06] px-3.5 py-2">
                      <span className="flex flex-col gap-0.5 min-w-0">
                        <span className="text-[13px] font-semibold text-white">Timing</span>
                        <span className="text-xs text-white/70">Move by a quarter of a second</span>
                      </span>
                      <span className="inline-flex items-center gap-1 shrink-0">
                        <button
                          type="button"
                          aria-label="Show subtitles earlier"
                          onClick={() => setSubOffsetSec((o) => Math.round((o - 0.25) * 100) / 100)}
                          className="w-11 h-11 rounded-full grid place-items-center bg-white/10 hover:bg-white/20 text-white transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/70"
                        >
                          <Minus className="w-4 h-4" aria-hidden="true" />
                        </button>
                        <button
                          type="button"
                          title="Reset timing"
                          aria-label={`Subtitle offset ${subOffsetSec >= 0 ? `+${subOffsetSec.toFixed(2)}` : subOffsetSec.toFixed(2)} seconds, click to reset`}
                          onClick={() => setSubOffsetSec(0)}
                          className="min-w-[60px] h-11 px-1.5 rounded-full text-[13px] font-semibold tabular-nums text-white hover:bg-white/10 transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/70"
                        >
                          {subOffsetSec >= 0 ? `+${subOffsetSec.toFixed(2)}` : subOffsetSec.toFixed(2)} s
                        </button>
                        <button
                          type="button"
                          aria-label="Show subtitles later"
                          onClick={() => setSubOffsetSec((o) => Math.round((o + 0.25) * 100) / 100)}
                          className="w-11 h-11 rounded-full grid place-items-center bg-white/10 hover:bg-white/20 text-white transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/70"
                        >
                          <Plus className="w-4 h-4" aria-hidden="true" />
                        </button>
                      </span>
                    </div>
                  )}
                </>
              )}

              {playbackTab === 'look' && (
                <div className="px-3 pt-3 space-y-5">
                  <SubtitleStyleControls value={subStyle} onChange={handleSubStyleChange} compact />
                  <p className="text-xs leading-relaxed text-white/70">Size and colour sync to your other devices.</p>
                </div>
              )}
            </div>
          </PlayerPanel>
        )}

        {/* Settings panel: quality and playback speed */}
        {openMenu === 'settings' && (
          <PlayerPanel title="Settings" onClose={() => setOpenMenu('none')}>
            <div className="flex-1 overflow-y-auto px-2.5 pb-[max(1.25rem,env(safe-area-inset-bottom))] pt-1">
              <PanelHeading>
                Quality
                {plan && !plan.transcode_enabled ? ' · this server doesn’t convert video' : ''}
              </PanelHeading>
              <PanelOption
                active={qualityId === 'auto'}
                onClick={handleAutoQuality}
                label="Automatic"
                detail={
                  qualityId === 'auto' && plan
                    ? plan.limited_by && plan.limit_bitrate
                      ? `Playing ${describeCurrentQuality(plan, detail?.video_height || initialItem?.video_height || 0)}`
                      : plan.mode === 'transcode'
                        ? 'Converted while you watch'
                        : 'Playing the original'
                    : undefined
                }
              />
              {availablePresets.map((preset) => {
                // A rung at or above the file's own quality plays the original, so it would only
                // repeat the Original row.
                if (
                  preset.maxBitrate &&
                  qualityId !== preset.id &&
                  presetMeansOriginal(preset, detail?.bitrate, detail?.video_height)
                ) {
                  return null;
                }
                const [name, rate] = preset.label.split(' · ');
                return (
                  <PanelOption
                    key={preset.id}
                    active={qualityId === preset.id}
                    disabled={Boolean(preset.maxBitrate && plan && !plan.transcode_enabled)}
                    onClick={() => handleQualityChange(preset)}
                    label={name}
                    detail={preset.maxBitrate ? rate : detail?.bitrate ? formatMbps(detail.bitrate) : undefined}
                  />
                );
              })}
              {serverLimitNote && <p className="px-3 pt-2 text-[13px] text-white/70">{serverLimitNote}</p>}
              <PanelHeading>Speed</PanelHeading>
              <div role="group" aria-label="Playback speed" className="mx-3 flex gap-1 p-1 rounded-full bg-white/[0.06]">
                {SPEEDS.map((spd) => (
                  <button
                    key={spd}
                    type="button"
                    aria-pressed={playbackRate === spd}
                    disabled={Boolean(activeTogether)}
                    onClick={() => handleSpeedChange(spd)}
                    className={`flex-1 min-h-11 rounded-full text-[13px] font-semibold tabular-nums transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/70 ${
                      playbackRate === spd ? 'bg-white text-[#0c0d12]' : 'text-white/80 hover:text-white'
                    }`}
                  >
                    {spd}×
                  </button>
                ))}
              </div>
              {activeTogether && (
                <p className="mx-3 mt-2 text-xs text-white/70">Speed stays at 1× during Watch Together.</p>
              )}
            </div>
          </PlayerPanel>
        )}

        {/* Episodes / Chapters panel */}
        {openMenu === 'episodes' && (
          <PlayerPanel
            title={
              isEpisode && activeItem?.season_number != null
                ? activeItem.season_number === 0
                  ? 'Specials'
                  : `Season ${activeItem.season_number}`
                : 'Chapters'
            }
            onClose={() => setOpenMenu('none')}
          >
            {isEpisode && chapters.length > 0 && (
              <PanelTabs
                idPrefix="player-episodes"
                label="Episodes and chapters"
                tabs={[
                  { id: 'chapters', label: 'Chapters' },
                  { id: 'episodes', label: 'Episodes' },
                ]}
                active={episodesTab}
                onChange={(id) => setEpisodesTab(id as typeof episodesTab)}
              />
            )}
            <div
              role={isEpisode && chapters.length > 0 ? 'tabpanel' : undefined}
              id={isEpisode && chapters.length > 0 ? `player-episodes-panel-${episodesTab}` : undefined}
              aria-labelledby={isEpisode && chapters.length > 0 ? `player-episodes-tab-${episodesTab}` : undefined}
              className="flex-1 overflow-y-auto px-2.5 pb-[max(1.25rem,env(safe-area-inset-bottom))] pt-1 flex flex-col gap-0.5"
            >
              {(episodesTab === 'chapters' || !isEpisode) &&
                chapters.map((ch) => {
                  const isCurrent = activeChapterIndex === ch.index;
                  const chTitle = ch.title || `Chapter ${ch.index + 1}`;
                  const thumbUrl = ch.thumbnail_url;
                  const showThumb = Boolean(thumbUrl && !brokenChapterThumbs[thumbUrl]);
                  return (
                    <PanelMediaRow
                      key={ch.index}
                      current={isCurrent}
                      onClick={() => {
                        seekTo(ch.start_ms / 1000, true);
                        setOpenMenu('none');
                      }}
                      thumb={
                        hasAnyChapterThumbs ? (
                          showThumb && thumbUrl ? (
                            <img
                              src={thumbUrl}
                              alt=""
                              loading="lazy"
                              decoding="async"
                              onError={() => markChapterThumbBroken(thumbUrl)}
                              className="w-full h-full object-cover"
                            />
                          ) : null
                        ) : undefined
                      }
                      title={chTitle}
                      detail={`${formatClock(ch.start_ms / 1000)}${isCurrent ? ' · Now' : ''}${
                        ch.kind !== 'chapter' ? ` · ${ch.kind === 'intro' ? 'Intro' : ch.kind === 'outro' ? 'Credits' : ch.kind === 'recap' ? 'Recap' : 'Preview'}` : ''
                      }`}
                    />
                  );
                })}
              {isEpisode && episodesTab === 'episodes' && (
                <>
                  {seasonEpisodes?.key !== seasonKey && (
                    <div className="px-3 py-6 text-center text-[13px] text-white/70">Loading episodes…</div>
                  )}
                  {seasonEpisodes?.key === seasonKey &&
                    seasonEpisodes.episodes.map(({ item: ep, progress }) => {
                      const isCurrent = ep.id === itemId;
                      const watched = Boolean(progress?.completed);
                      const pct =
                        progress && progress.duration_ms > 0 && !watched
                          ? Math.min(100, (progress.position_ms / progress.duration_ms) * 100)
                          : 0;
                      return (
                        <PanelMediaRow
                          key={ep.id}
                          current={isCurrent}
                          onClick={() => {
                            setOpenMenu('none');
                            if (!isCurrent) selectItem(ep);
                          }}
                          thumb={
                            ep.backdrop_url ? (
                              <img
                                src={artworkThumbUrl(ep.backdrop_url, 360)}
                                srcSet={artworkSrcSet(ep.backdrop_url, [160, 360])}
                                sizes="112px"
                                alt=""
                                loading="lazy"
                                className="w-full h-full object-cover"
                              />
                            ) : null
                          }
                          progressPct={isCurrent ? progressPct : watched ? 100 : pct}
                          title={ep.episode_number != null ? `${ep.episode_number}. ${ep.title}` : ep.title}
                          detail={
                            isCurrent
                              ? 'Now playing'
                              : [formatRuntime(ep.duration_ms), watched ? 'Watched' : '']
                                  .filter(Boolean)
                                  .join(' · ')
                          }
                        />
                      );
                    })}
                </>
              )}
            </div>
          </PlayerPanel>
        )}
      </div>
    </div>
  );
}

/** Seconds the Up Next countdown runs when it starts at the closing credits. */
const UP_NEXT_CREDITS_SECONDS = 10;

function panelButtonClass(active: boolean): string {
  return `inline-flex items-center justify-center gap-2 min-w-11 h-11 px-2.5 xl:px-3.5 rounded-full text-[13px] font-semibold transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/70 ${
    active ? 'bg-white/20 text-white' : 'text-white/90 hover:text-white hover:bg-white/12'
  }`;
}

/** Stands in for the picture when something can't be played: what happened, and the ways out. */
function PlaybackProblemScreen({
  problem,
  title,
  backdropUrl,
  isAdmin,
  onRetry,
  onBack,
}: {
  problem: PlaybackProblem;
  title: string;
  backdropUrl?: string;
  isAdmin: boolean;
  onRetry: () => void;
  onBack: () => void;
}) {
  const [showDetail, setShowDetail] = useState(false);
  const { heading, body } = describeProblem(problem, title, isAdmin);
  return (
    <div
      onClick={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
      className="absolute inset-0 z-[18] bg-black text-white"
    >
      {backdropUrl && (
        <img
          src={artworkThumbUrl(backdropUrl, 1280)}
          srcSet={artworkSrcSet(backdropUrl, [720, 1280, 1920, 2560])}
          sizes="100vw"
          alt=""
          className="absolute inset-0 w-full h-full object-cover brightness-[0.2]"
        />
      )}
      <div className="absolute inset-0 overflow-y-auto">
        <div className="min-h-full flex flex-col items-center justify-center px-6 py-20 text-center">
          <div role="alert">
            <h2 className="text-[26px] sm:text-[32px] font-semibold tracking-[-0.03em] leading-[1.15] text-balance">{heading}</h2>
            <p className="mx-auto mt-2.5 max-w-[440px] text-base leading-relaxed text-[#a1a1a6] text-pretty">{body}</p>
          </div>
          <div className="mt-6 flex items-center justify-center gap-3">
            <button
              type="button"
              autoFocus
              onClick={onRetry}
              className="inline-flex items-center gap-2 h-11 px-5 rounded-full bg-white hover:bg-[#e5e5ea] text-[#0c0d12] font-semibold text-sm transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/70 focus-visible:ring-offset-2 focus-visible:ring-offset-black"
            >
              <RefreshCw className="w-4 h-4" aria-hidden="true" />
              Try again
            </button>
            <button
              type="button"
              onClick={onBack}
              className="inline-flex items-center h-11 px-5 rounded-full bg-white/[0.12] hover:bg-white/[0.2] text-white font-semibold text-sm transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/70"
            >
              Go back
            </button>
          </div>
          {isAdmin && problem.detail && (
            <>
              <button
                type="button"
                aria-expanded={showDetail}
                onClick={() => setShowDetail((v) => !v)}
                className="mt-3 h-11 px-4 rounded-full text-[13px] text-[#a1a1a6] hover:text-white transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/70"
              >
                {showDetail ? 'Hide details' : 'Show details'}
              </button>
              {showDetail && (
                <p className="max-w-[560px] text-[13px] leading-relaxed text-[#a1a1a6] select-text break-words">{problem.detail}</p>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}

/**
 * Anchored navigation-glass popover docked above the right capsule on desktop; opaque bottom sheet
 * on phones, and the full height of the right side on a phone held sideways. Takes focus when it
 * opens and hands it back to the button that opened it.
 */
function PlayerPanel({
  title,
  onClose,
  alone = false,
  children,
}: {
  title: string;
  onClose: () => void;
  /** No control bar under it (the Watch Together lobby), so it reaches the bottom edge. */
  alone?: boolean;
  children: ReactNode;
}) {
  const ref = useRef<HTMLElement>(null);
  useEffect(() => {
    const panel = ref.current;
    const opener = document.activeElement;
    panel?.focus({ preventScroll: true });
    return () => {
      // Only if focus is still in here (or was dropped with it): a press elsewhere keeps its own.
      const active = document.activeElement;
      if (opener instanceof HTMLElement && opener.isConnected && (active === document.body || panel?.contains(active))) {
        opener.focus({ preventScroll: true });
      }
    };
  }, []);
  return (
    <aside
      ref={ref}
      tabIndex={-1}
      data-player-panel=""
      aria-label={title}
      onClick={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
      className={`lune-glass lune-rail bg-surface/80! max-sm:bg-surface! max-sm:backdrop-blur-none! max-sm:border-x-0 max-sm:border-b-0 max-sm:border-t max-sm:border-white/[0.12] max-sm:shadow-2xl absolute z-30 inset-x-0 bottom-0 max-h-[78%] sm:inset-x-auto sm:right-6 sm:w-[376px] flex flex-col overflow-hidden rounded-t-[24px] sm:rounded-[24px] text-white focus:outline-none short:left-auto! short:right-[max(0.75rem,env(safe-area-inset-right))]! short:top-3! short:bottom-3! short:max-h-none! short:w-[340px]! short:rounded-[24px]! ${
        alone ? 'sm:bottom-6 sm:max-h-[min(640px,calc(100%-112px))]' : 'sm:bottom-[124px] sm:max-h-[min(560px,calc(100%-196px))]'
      }`}
    >
      <div className="flex items-center justify-between pl-5 pr-2.5 pt-3.5 pb-2.5 short:pt-2 short:pb-1">
        <h2 className="text-[17px] font-semibold tracking-[-0.02em]">{title}</h2>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close"
          className="w-11 h-11 rounded-full grid place-items-center text-white/80 hover:text-white hover:bg-white/12 transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/70"
        >
          <X className="w-4 h-4" aria-hidden="true" />
        </button>
      </div>
      {children}
    </aside>
  );
}

function PanelTabs({
  idPrefix,
  label,
  tabs,
  active,
  onChange,
}: {
  idPrefix: string;
  label: string;
  tabs: { id: string; label: string }[];
  active: string;
  onChange: (id: string) => void;
}) {
  return (
    <div role="tablist" aria-label={label} className="mx-4 mb-2 flex gap-1 p-1 rounded-full bg-white/[0.08]">
      {tabs.map((t, idx) => {
        const selected = active === t.id;
        return (
          <button
            key={t.id}
            id={`${idPrefix}-tab-${t.id}`}
            type="button"
            role="tab"
            aria-selected={selected}
            aria-controls={`${idPrefix}-panel-${t.id}`}
            tabIndex={selected ? 0 : -1}
            onClick={() => onChange(t.id)}
            onKeyDown={(e) => {
              let nextIdx: number | null = null;
              if (e.key === 'ArrowRight') nextIdx = (idx + 1) % tabs.length;
              else if (e.key === 'ArrowLeft') nextIdx = (idx - 1 + tabs.length) % tabs.length;
              else if (e.key === 'Home') nextIdx = 0;
              else if (e.key === 'End') nextIdx = tabs.length - 1;
              if (nextIdx !== null) {
                e.preventDefault();
                onChange(tabs[nextIdx].id);
                const buttons = e.currentTarget.parentElement?.querySelectorAll<HTMLButtonElement>('[role="tab"]');
                buttons?.[nextIdx]?.focus();
              }
            }}
            className={`flex-1 min-h-11 rounded-full text-[13px] font-semibold whitespace-nowrap transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/70 ${
              selected ? 'bg-white text-[#0c0d12]' : 'text-white/75 hover:text-white'
            }`}
          >
            {t.label}
          </button>
        );
      })}
    </div>
  );
}

function PanelHeading({ children }: { children: ReactNode }) {
  return (
    <div className="px-3 pt-3.5 pb-1.5 text-[13px] font-semibold text-white/70">{children}</div>
  );
}

function PanelOption({
  active,
  onClick,
  label,
  detail,
  disabled = false,
}: {
  active: boolean;
  onClick: () => void;
  label: string;
  detail?: string;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      aria-pressed={active}
      disabled={disabled}
      onClick={onClick}
      className={`w-full flex items-center gap-3 min-h-11 px-3 py-1.5 rounded-xl text-left transition-colors disabled:opacity-40 disabled:hover:bg-transparent cursor-pointer disabled:cursor-not-allowed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/70 ${
        active ? 'bg-white/[0.10]' : 'bg-transparent hover:bg-white/[0.06]'
      }`}
    >
      <span className={`w-5 shrink-0 grid place-items-center ${active ? 'opacity-100' : 'opacity-0'}`} aria-hidden="true">
        <Check className="w-4 h-4" strokeWidth={2.75} />
      </span>
      <span className="flex-1 min-w-0 flex flex-wrap items-baseline justify-between gap-x-3">
        <span className="text-[15px] font-medium text-white">{label}</span>
        {detail && <span className="text-[13px] text-white/70 tabular-nums">{detail}</span>}
      </span>
    </button>
  );
}

function PanelMediaRow({
  current,
  onClick,
  thumb,
  title,
  detail,
  progressPct = 0,
}: {
  current: boolean;
  onClick: () => void;
  /** Image element, null for an empty frame, undefined for no thumbnail column at all. */
  thumb?: ReactNode;
  title: string;
  detail?: string;
  progressPct?: number;
}) {
  return (
    <button
      type="button"
      aria-current={current ? 'true' : undefined}
      onClick={onClick}
      className={`w-full flex items-center gap-3.5 p-2 rounded-xl text-left border cursor-pointer transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/70 ${
        current ? 'bg-white/[0.09] border-white/20' : 'border-transparent hover:bg-white/[0.06]'
      }`}
    >
      {thumb !== undefined && (
        <span className="relative w-32 shrink-0 aspect-video rounded-lg overflow-hidden bg-white/[0.06]">
          {thumb}
          {progressPct > 0 && (
            <span className="absolute inset-x-0 bottom-0 h-[3px] bg-white/20">
              <span className="block h-full bg-white" style={{ width: `${progressPct}%` }} />
            </span>
          )}
        </span>
      )}
      <span className="flex flex-col gap-0.5 min-w-0">
        <span className="text-sm font-semibold text-white truncate">{title}</span>
        {detail && <span className="text-xs text-white/70 tabular-nums truncate">{detail}</span>}
      </span>
    </button>
  );
}

function formatVideoCodec(codec: string | undefined): string {
  const c = (codec ?? '').toLowerCase();
  if (c === 'h264' || c === 'avc') return 'H.264';
  return c.toUpperCase();
}

function formatClock(totalSec: number): string {
  if (!Number.isFinite(totalSec) || totalSec < 0) return '0:00';
  const s = Math.floor(totalSec);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const rem = s % 60;
  if (h > 0) {
    return `${h}:${String(m).padStart(2, '0')}:${String(rem).padStart(2, '0')}`;
  }
  return `${m}:${String(rem).padStart(2, '0')}`;
}

/** Index of the trickplay tile covering media time `ms` (last tile starting at or before it). */
function trickplayTileIndex(tp: TrickplayInfo, ms: number): number {
  const stamps = tp.timestamps_ms;
  if (stamps && stamps.length === tp.thumb_count) {
    let lo = 0;
    let hi = stamps.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (stamps[mid] <= ms) lo = mid;
      else hi = mid - 1;
    }
    return lo;
  }
  return Math.min(tp.thumb_count - 1, Math.max(0, Math.floor(ms / tp.interval_ms)));
}

/**
 * One positioned cue inside the picture. The box's anchored edge (start / centre / end) sits on
 * the cue's `line` / `position` point, as the server's ASS converter and the Apple TV player place
 * typeset signs, then the box is clamped so it never leaves the frame. Signs (cues with a
 * `position`) draw boxless with an outline in the user's size and colour; top-aligned dialogue
 * (`line` only) keeps the full subtitle style.
 */
function PlacedCueBox({
  cue,
  frameWidth,
  frameHeight,
  subStyle,
}: {
  cue: PlacedCue;
  frameWidth: number;
  frameHeight: number;
  subStyle: SubtitleStyle;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState<{ w: number; h: number } | null>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const measure = () => {
      const w = el.offsetWidth;
      const h = el.offsetHeight;
      setSize((prev) => (prev && prev.w === w && prev.h === h ? prev : { w, h }));
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const style = cue.sign ? { ...subStyle, background: false, outline: true } : subStyle;
  let placement: React.CSSProperties;
  if (size) {
    const clamp = (v: number, max: number) => Math.max(0, Math.min(v, Math.max(0, max)));
    placement = {
      left: clamp((cue.position / 100) * frameWidth - cue.positionAlign * size.w, frameWidth - size.w),
      top: clamp((cue.line / 100) * frameHeight - cue.lineAlign * size.h, frameHeight - size.h),
    };
  } else {
    // Before the first measurement: translating by the box's own percentage keeps it in frame.
    placement = {
      left: `${cue.position}%`,
      top: `${cue.line}%`,
      transform: `translate(-${cue.position}%, -${cue.line}%)`,
    };
  }
  return (
    <div
      ref={ref}
      className={`absolute ${subtitleBoxClass(style, 'w-max max-w-[min(48rem,90%)]')}`}
      style={{ ...subtitleTextStyle(style), ...placement, textAlign: cue.textAlign }}
    >
      {renderFormattedSubtitle(cue.text)}
    </div>
  );
}

function resolveActiveSubtitles(cues: Cue[], absSec: number, offsetSec: number): ActiveSubtitles {
  const t = absSec - offsetSec;
  let text = '';
  const placed: PlacedCue[] = [];
  for (let i = 0; i < cues.length; i++) {
    const c = cues[i];
    if (t >= c.start && t <= c.end) {
      if (c.line === undefined && c.position === undefined) {
        text = text ? `${text}\n${c.text}` : c.text;
      } else {
        placed.push({
          text: c.text,
          line: c.line ?? 90,
          position: c.position ?? 50,
          lineAlign: c.lineAlign ?? 0.5,
          positionAlign: c.positionAlign ?? 0.5,
          textAlign: c.textAlign ?? 'center',
          sign: c.position !== undefined,
        });
      }
    }
  }
  if (!text && placed.length === 0) return NO_ACTIVE_SUBS;
  const key = `${text}\u0000${placed.map((p) => `${p.line},${p.lineAlign},${p.position},${p.positionAlign},${p.text}`).join('\u0000')}`;
  return { key, text, placed };
}

/** Reads a WebVTT `line:`/`position:` percentage cue setting, clamped to the frame. */
function parseCueSettingPct(settings: string, name: 'line' | 'position'): number | undefined {
  const m = settings.match(new RegExp(`(?:^|\\s)${name}:(-?[\\d.]+)%`));
  if (!m) return undefined;
  const v = Number(m[1]);
  return Number.isFinite(v) ? Math.min(100, Math.max(0, v)) : undefined;
}

/** Reads the alignment keyword after a WebVTT `line:N%,…` / `position:N%,…` cue setting. */
function parseCueSettingAnchor(settings: string, name: 'line' | 'position'): CueAnchor | undefined {
  const m = settings.match(new RegExp(`(?:^|\\s)${name}:-?[\\d.]+%,([a-z-]+)`));
  switch (m?.[1]) {
    case 'start':
    case 'line-left':
      return 0;
    case 'end':
    case 'line-right':
      return 1;
    case 'center':
      return 0.5;
    default:
      return undefined;
  }
}

function parseCueTextAlign(settings: string): Cue['textAlign'] {
  const m = settings.match(/(?:^|\s)align:([a-z]+)/);
  if (m?.[1] === 'left' || m?.[1] === 'start') return 'left';
  if (m?.[1] === 'right' || m?.[1] === 'end') return 'right';
  return m ? 'center' : undefined;
}

function parseWebVTT(vtt: string): Cue[] {
  const cues: Cue[] = [];
  const blocks = vtt.replace(/\r\n/g, '\n').split(/\n{2,}/);
  for (const block of blocks) {
    const lines = block
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean);
    const timeIdx = lines.findIndex((l) => l.includes('-->'));
    if (timeIdx === -1) continue;
    const [startPart, endPart = ''] = lines[timeIdx].split('-->').map((s) => s.trim());
    const startRaw = startPart.split(/\s+/)[0];
    const [endRaw, ...settingParts] = endPart.split(/\s+/);
    const settings = settingParts.join(' ');
    const start = parseVTTTime(startRaw);
    const end = parseVTTTime(endRaw);
    const line = parseCueSettingPct(settings, 'line');
    const position = parseCueSettingPct(settings, 'position');
    const text = cleanCueText(lines.slice(timeIdx + 1).join('\n'));
    if (text && Number.isFinite(start) && Number.isFinite(end)) {
      cues.push(
        line === undefined && position === undefined
          ? { start, end, text }
          : {
              start,
              end,
              text,
              line,
              position,
              lineAlign: parseCueSettingAnchor(settings, 'line'),
              positionAlign: parseCueSettingAnchor(settings, 'position'),
              textAlign: parseCueTextAlign(settings),
            },
      );
    }
  }
  return cues;
}

function renderFormattedSubtitle(text: string): ReactNode {
  if (!/<\/?(?:i|b|u)>/i.test(text)) return text;
  const tokens = text.split(/(<\/?(?:i|b|u)>)/gi);
  const stack: string[] = [];
  const out: ReactNode[] = [];
  for (let i = 0; i < tokens.length; i++) {
    const tok = tokens[i];
    if (!tok) continue;
    const open = tok.match(/^<(i|b|u)>$/i);
    if (open) {
      stack.push(open[1].toLowerCase());
      continue;
    }
    const close = tok.match(/^<\/(i|b|u)>$/i);
    if (close) {
      const idx = stack.lastIndexOf(close[1].toLowerCase());
      if (idx !== -1) stack.splice(idx, 1);
      continue;
    }
    let node: ReactNode = tok;
    if (stack.includes('u')) node = <span className="underline">{node}</span>;
    if (stack.includes('b')) node = <strong className="font-semibold">{node}</strong>;
    if (stack.includes('i')) node = <em className="italic">{node}</em>;
    out.push(<span key={i}>{node}</span>);
  }
  return out;
}

function parseVTTTime(raw: string): number {
  const parts = raw.split(':');
  if (parts.length === 3) {
    return Number(parts[0]) * 3600 + Number(parts[1]) * 60 + Number(parts[2]);
  }
  if (parts.length === 2) {
    return Number(parts[0]) * 60 + Number(parts[1]);
  }
  return NaN;
}
