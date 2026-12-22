/** Why the player stopped, in the terms the viewer needs. */
export type PlaybackProblemKind =
  | 'unreadable'
  | 'missing'
  | 'server'
  | 'interrupted'
  | 'conversion'
  | 'unsupported'
  | 'no_conversion'
  | 'stopped'
  | 'stopped_by_admin'
  | 'no_access'
  | 'busy'
  | 'connection'
  | 'player'
  | 'unknown';

export interface PlaybackProblem {
  kind: PlaybackProblemKind;
  /** Technical reason, shown to admins under "Show details". */
  detail?: string;
}

/** What a failed stream request came back with. `status` 0 means there was no answer at all. */
export interface StreamResponse {
  status: number;
  /** An HLS request: a 404 there is a session that has been cleaned up, not a missing file. */
  hls?: boolean;
  /** `X-Lune-Stream-Ended`: nothing here because the picture and sound are over. */
  ended?: boolean;
  /** `X-Lune-Stream-Failure`: why nothing came out. Also comes with a 200 whose segment is empty,
   *  past the point where a file breaks off. */
  failure?: string | null;
  /** `X-Lune-Stream-Failure-Detail`, percent-encoded; admins only. */
  failureDetail?: string | null;
}

export const STREAM_FAILURE_HEADER = 'X-Lune-Stream-Failure';
export const STREAM_FAILURE_DETAIL_HEADER = 'X-Lune-Stream-Failure-Detail';
export const STREAM_ENDED_HEADER = 'X-Lune-Stream-Ended';

/**
 * How many times in a row the server may say why it has nothing before the player stops asking. A
 * damaged file gets one retry. Anything else may pass (a drive waking up, a full disk being cleared):
 * at the start the viewer is told after a few tries, and once a film is playing there is video in
 * hand, so hls.js and the player's own limited recovery run their course.
 */
export function refusalLimit(failure: string, playing: boolean): number {
  if (failure === 'unreadable') return 2;
  return playing ? Number.POSITIVE_INFINITY : 4;
}

const FAILURE_KINDS: Record<string, PlaybackProblemKind> = {
  unreadable: 'unreadable',
  missing: 'missing',
  server: 'server',
  conversion: 'conversion',
};

function decodeDetail(raw: string | null | undefined): string {
  if (!raw) return '';
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

/**
 * The problem behind a failed stream request, or null when it may pass by itself: a transcode still
 * starting (502 without the header), a dropped connection, or a proxy answering for a server that is
 * restarting. A `failure` it doesn't know is never blamed on the file.
 */
export function problemFromResponse(res: StreamResponse): PlaybackProblem | null {
  const detail = [decodeDetail(res.failureDetail), res.status >= 400 ? `HTTP ${res.status}` : ''].filter(Boolean).join(' · ');
  if (res.failure) {
    return { kind: FAILURE_KINDS[res.failure] ?? 'interrupted', detail };
  }
  switch (res.status) {
    case 401:
    case 403:
      // The session was stopped or replaced, or the server restarted and no longer knows it.
      return { kind: 'stopped', detail };
    case 404:
      return { kind: res.hls ? 'stopped' : 'missing', detail };
    case 410:
      return { kind: 'no_access', detail };
    case 429:
      return { kind: 'busy', detail };
    case 501:
      return { kind: 'no_conversion', detail };
    default:
      return null;
  }
}

export type StreamStep =
  | { do: 'end' }
  /** `now` leaves what has loaded unplayed: the session is gone. */
  | { do: 'stop'; problem: PlaybackProblem; now: boolean }
  | { do: 'retry' };

/** What to do about a stream answer. `refusals` counts answers with a reason, in a row. */
export function nextStreamStep(res: StreamResponse, refusals: number, playing: boolean): StreamStep {
  if (res.ended) return { do: 'end' };
  const problem = problemFromResponse(res);
  if (!problem) return { do: 'retry' };
  if (!res.failure) return { do: 'stop', problem, now: true };
  // An empty segment that was sent as it is has already been checked against the file itself.
  if (res.status < 400 || refusals >= refusalLimit(res.failure, playing)) return { do: 'stop', problem, now: false };
  return { do: 'retry' };
}

/**
 * Whether the browser reaching the end of the data is the file breaking off, not the film ending.
 * Browsers play what there is and then report an ordinary end.
 */
export function brokeOff(fileIncomplete: boolean | undefined, reachedSec: number, durationSec: number): boolean {
  return Boolean(fileIncomplete) && durationSec - reachedSec > 3;
}

const NO_CAUSE_KNOWN: ReadonlySet<PlaybackProblemKind> = new Set(['interrupted', 'unknown', 'unsupported', 'no_conversion']);

/** Names the file as the cause when the server knows it is incomplete and nothing else explains the failure. */
export function withFileState(problem: PlaybackProblem, fileIncomplete: boolean | undefined): PlaybackProblem {
  return fileIncomplete && NO_CAUSE_KNOWN.has(problem.kind) ? { ...problem, kind: 'unreadable' } : problem;
}

/** What to say once every retry is used up. */
export function problemAfterRetries(res: StreamResponse, detail: string): PlaybackProblem {
  return problemFromResponse(res) ?? { kind: res.status > 0 ? 'interrupted' : 'connection', detail };
}

/** `MediaError` codes. */
const MEDIA_ERR_NETWORK = 2;
const MEDIA_ERR_DECODE = 3;

/**
 * The problem behind an error from the video element, which only says that it failed. `res` is what
 * the stream answers when asked again. Browsers raise the same errors for formats they can't decode,
 * so none of this is ever proof against the file.
 */
export function problemFromVideoError(
  { code, detail, playing, canConvert }: { code?: number; detail: string; playing: boolean; canConvert: boolean },
  res: StreamResponse,
): PlaybackProblem {
  const found = problemFromResponse(res);
  if (found) return found;
  if (res.status === 0) return { kind: 'connection', detail };
  if (res.status >= 500 || code === MEDIA_ERR_NETWORK || (code === MEDIA_ERR_DECODE && playing)) {
    return { kind: 'interrupted', detail };
  }
  return { kind: canConvert ? 'unsupported' : 'no_conversion', detail };
}

/** The problem when playback couldn't be set up at all (`POST …/playback` failed). */
export function problemFromSetup(err: unknown): PlaybackProblem {
  const status = err instanceof Error && 'status' in err && typeof err.status === 'number' ? err.status : 0;
  const message = err instanceof Error ? err.message : '';
  const detail = [message, status ? `HTTP ${status}` : ''].filter(Boolean).join(' · ');
  if (status === 0 || status === 502 || status === 503 || status === 504) return { kind: 'connection', detail };
  if (status === 401) return { kind: 'stopped', detail };
  if (status === 403) return { kind: 'no_access', detail };
  if (status === 404) return { kind: 'missing', detail };
  if (status === 422) return { kind: 'no_conversion', detail };
  if (status === 429) return { kind: 'busy', detail };
  return { kind: 'unknown', detail };
}

/** Heading and one or two plain sentences for a problem. */
export function describeProblem(
  problem: PlaybackProblem,
  title: string,
  isAdmin: boolean,
): { heading: string; body: string } {
  const cantPlay = `${title || 'This'} can’t be played`;
  const ifNot = isAdmin
    ? 'If it doesn’t, the file probably needs replacing.'
    : 'If it doesn’t, tell the person who runs this server.';
  switch (problem.kind) {
    case 'unreadable':
      return { heading: cantPlay, body: `The file looks damaged or incomplete. Trying again may help. ${ifNot}` };
    case 'missing':
      return {
        heading: cantPlay,
        body: isAdmin
          ? 'Lune can’t find the file. It may have been moved, or the drive it’s on may be offline.'
          : 'The server can’t find the file. Try again later, or tell the person who runs this server.',
      };
    case 'server':
      return {
        heading: 'Playback stopped',
        body: isAdmin
          ? 'The server had trouble reading or preparing the video. Check its drives, free space and permissions. The details below may say more.'
          : 'Something went wrong on the server. Try again in a few minutes. If it keeps happening, tell the person who runs it.',
      };
    case 'interrupted':
      return { heading: 'Playback stopped', body: 'No more of the video came through. Try again to carry on from here.' };
    case 'conversion':
      return {
        heading: cantPlay,
        body: isAdmin
          ? 'The server couldn’t convert it for this browser. Trying again may help. If it doesn’t, the details below say why.'
          : 'The server couldn’t convert it for this browser. Trying again may help. If it doesn’t, tell the person who runs this server.',
      };
    case 'unsupported':
      return { heading: cantPlay, body: 'This browser can’t play this kind of video. Another browser or the TV app may.' };
    case 'no_conversion':
      return {
        heading: cantPlay,
        body: 'This browser can’t play the file as it is, and this server doesn’t convert videos. Another browser or the TV app may play it.',
      };
    case 'stopped':
      return {
        heading: 'Playback stopped',
        body: 'It may have started somewhere else, or the server restarted. Try again to carry on from here.',
      };
    case 'stopped_by_admin':
      return { heading: 'Playback stopped', body: 'The person who runs this server stopped it.' };
    case 'no_access':
      return { heading: cantPlay, body: 'Your profile no longer has access to it. Signing in again may help.' };
    case 'busy':
      return {
        heading: 'The server is busy',
        body: 'It’s already converting as many videos as it can. Try again in a few minutes.',
      };
    case 'connection':
      return {
        heading: 'Can’t reach the server',
        body: 'Check your connection, then try again. It carries on from here.',
      };
    case 'player':
      return { heading: 'The player didn’t load', body: 'Check your connection, then reload the page.' };
    default:
      return { heading: 'Playback stopped', body: 'Something went wrong. Trying again may help.' };
  }
}
