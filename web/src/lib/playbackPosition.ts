/** Resume points this close to the start are not worth seeking to. */
const RESUME_FROM_SEC = 2;

/**
 * Where one stream has got to, in seconds of the film.
 *
 * The video element can't be asked once something went wrong: taking its source away puts it back to
 * 0, which reads as the point where the stream began. So the position is held before anything is torn
 * down, and stays put whatever the element says afterwards.
 */
export class PlaybackPosition {
  private atSec: number;
  private held = false;
  private moved = false;
  private readonly offsetSec: number;

  /** `offsetSec` is where the stream begins in the film; `resumeSec` where a direct file will be taken up. */
  constructor(offsetSec: number, resumeSec: number) {
    this.offsetSec = offsetSec;
    this.atSec = resumeSec > RESUME_FROM_SEC ? Math.max(offsetSec, resumeSec) : offsetSec;
  }

  /** The current position, given the element's own time. */
  read(localSec: number): number {
    if (this.held || !Number.isFinite(localSec)) return this.atSec;
    // Until the element has moved, 0 only means it hasn't loaded.
    if (!this.moved && localSec <= 0) return this.atSec;
    this.moved = true;
    this.atSec = this.offsetSec + localSec;
    return this.atSec;
  }

  /** The picture has started, so 0 means the beginning from now on. */
  markStarted(): void {
    this.moved = true;
  }

  /** Whether playback got anywhere. Until then there is nothing to save over an earlier position. */
  get started(): boolean {
    return this.moved;
  }

  /** Reads one last time and keeps that, because the element is about to be reset. */
  hold(localSec: number): number {
    const at = this.read(localSec);
    this.held = true;
    return at;
  }

  /** The element is back at the held position. */
  release(): void {
    this.held = false;
  }
}

/** How close to the stated length counts as the end of a film. Lengths are rounded. */
export const END_SLACK_SEC = 3;

/** How far ahead of the clock the element may move, for late events and small gaps it skips. */
const JUMP_SLACK_SEC = 1;

/**
 * The last moment that was really watched, in the element's own seconds. Seeking somewhere doesn't
 * count, and neither does the jump browsers make to the stated length when a file breaks off.
 */
export class WatchedTo {
  private lastSec: number;
  private lastAtMs: number;
  /** Where the stream began or a seek went, until something plays there. */
  private targetSec: number | null;
  private watchedSec = Number.NEGATIVE_INFINITY;

  constructor(startSec: number, nowMs: number) {
    this.lastSec = startSec;
    this.lastAtMs = nowMs;
    this.targetSec = startSec;
  }

  /** The element's time while playing. A page that was frozen comes back with a long but honest step. */
  note(localSec: number, nowMs: number, rate: number): void {
    const step = localSec - this.lastSec;
    const possible = Math.max(0, (nowMs - this.lastAtMs) / 1000) * Math.max(1, rate) + JUMP_SLACK_SEC;
    if (step > 0 && step <= possible) {
      this.watchedSec = localSec;
      this.targetSec = null;
    }
    this.lastSec = localSec;
    this.lastAtMs = nowMs;
  }

  /** A seek has begun. Where it lands is reported with `landed`, and may be somewhere else. */
  seek(localSec: number, nowMs: number): void {
    this.targetSec = localSec;
    this.watchedSec = Math.min(this.watchedSec, localSec);
    this.landed(localSec, nowMs);
  }

  landed(localSec: number, nowMs: number): void {
    this.lastSec = localSec;
    this.lastAtMs = nowMs;
  }

  /** Minus infinity until something has played. */
  get sec(): number {
    return this.watchedSec;
  }

  /** Where the viewer wanted to be: where it began or a seek went, or else the last moment watched. */
  get wantedSec(): number {
    return this.targetSec ?? this.watchedSec;
  }

  /** Where the viewer is, given the element's time: that, unless the element jumped there by itself. */
  place(localSec: number): number {
    return Math.abs(localSec - this.wantedSec) <= JUMP_SLACK_SEC ? localSec : this.wantedSec;
  }

  /** Whether the film really played up to here. */
  reached(localSec: number): boolean {
    return localSec <= this.watchedSec + JUMP_SLACK_SEC;
  }
}

/** Whether a position is the end of the film as far as the stated length goes. */
export function isNearEnd(positionSec: number, durationSec: number): boolean {
  return durationSec > 0 && positionSec >= durationSec - END_SLACK_SEC;
}

/** The share of a film that counts as having watched it. The server uses the same. */
const WATCHED_SHARE = 0.92;

/** Whether someone who really watched up to `watchedSec` has as good as finished the film. */
export function isWatchedThrough(watchedSec: number, durationSec: number, creditsStartSec: number | null): boolean {
  return (
    (durationSec > 0 && watchedSec >= durationSec * WATCHED_SHARE) ||
    (creditsStartSec !== null && watchedSec >= creditsStartSec)
  );
}

/**
 * What to save about having watched the film, next to the position. `undefined` leaves it to the
 * server, which goes by the position. That is only wrong where playback is known to have failed:
 * someone can have sought there, past a point the film can't be watched beyond.
 */
export function completedFlag(provenFailure: boolean, watchedThrough: boolean): false | undefined {
  return provenFailure && !watchedThrough ? false : undefined;
}

/**
 * Whether someone who has reached the end of their stream should stay there. A film's stated length
 * can run past its picture and sound, so the room's clock may go on after it.
 */
export function staysAtEnd(finishedAtSec: number | null, roomSec: number): boolean {
  return finishedAtSec !== null && roomSec >= finishedAtSec - 2;
}
