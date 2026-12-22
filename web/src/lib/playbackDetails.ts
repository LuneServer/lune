import type { PlaybackPlan } from './api';

type DetailPlan = Pick<PlaybackPlan, 'mode' | 'reason' | 'audio_copy' | 'limited_by' | 'transcode_enabled'>;

/** What the server is doing with the file. */
export function playbackMethod(plan: Pick<PlaybackPlan, 'mode' | 'audio_copy'>): string {
  if (plan.mode === 'direct') return 'Playing the original file';
  if (plan.mode === 'remux') return plan.audio_copy ? 'Original picture and sound, repackaged' : 'Original picture, converted sound';
  return 'Converted while you watch';
}

/**
 * Why it plays that way, in a sentence. The server's own reasons are written for its log, so the
 * ones it is known to send are matched here and anything else falls back to what the mode implies.
 */
export function playbackReason(plan: DetailPlan, triedOriginal: boolean): string {
  if (plan.mode === 'transcode' && triedOriginal) return 'This browser couldn’t play the original.';
  const reason = plan.reason.toLowerCase();
  if (plan.mode === 'direct') {
    return reason.includes('ffmpeg unavailable')
      ? 'This server can’t convert videos, so the original is sent as it is.'
      : 'This browser can play the file as it is.';
  }
  if (plan.mode === 'remux') {
    if (reason.includes('selected audio')) return 'Needed for the audio track you picked. Nothing is lost.';
    return plan.audio_copy
      ? 'This browser needs a different kind of file. Nothing is lost.'
      : 'This browser can’t play the original sound.';
  }
  switch (plan.limited_by) {
    case 'user_cap':
    case 'budget':
      return 'This server limits quality away from home.';
    case 'auto':
    case 'auto_step_down':
      return 'Lowered to suit your connection.';
    case 'client':
      return 'You picked a lower quality.';
  }
  if (reason.includes('subtitle')) return 'The subtitles you picked have to be drawn into the picture.';
  if (reason.includes('user selected')) return 'You picked this quality.';
  if (reason.includes('dolby vision')) return 'This browser can’t show Dolby Vision.';
  if (reason.includes('hdr')) return 'This browser can’t show HDR.';
  if (reason.includes('10-bit')) return 'This browser can’t play 10-bit video.';
  return 'This browser can’t play the original video.';
}

/** What converts the video: "Intel Quick Sync", or the processor when there is no hardware help. */
export function converterName(hw: string | undefined): string {
  switch ((hw ?? '').toLowerCase()) {
    case 'vaapi':
      return 'Graphics chip (VA-API)';
    case 'qsv':
      return 'Graphics chip (Intel Quick Sync)';
    case 'nvenc':
      return 'Graphics card (NVIDIA)';
    case 'videotoolbox':
      return 'Graphics chip (Apple)';
    case 'software':
    case '':
      return 'Processor, no graphics chip';
    default:
      return hw ?? '';
  }
}

/** How HDR is turned into a normal picture. */
export function toneMapName(method: string | undefined): string {
  switch (method) {
    case 'gpu':
    case 'libplacebo':
      return 'Changed to standard colour on the graphics chip';
    case 'cpu':
      return 'Changed to standard colour on the processor';
    case 'basic':
      return 'Colours may look washed out: this server can’t convert HDR properly';
    default:
      return '';
  }
}
