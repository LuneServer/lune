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

/**
 * Whether someone who has reached the end of their stream should stay there. A film's stated length
 * can run past its picture and sound, so the room's clock may go on after it.
 */
export function staysAtEnd(finishedAtSec: number | null, roomSec: number): boolean {
  return finishedAtSec !== null && roomSec >= finishedAtSec - 2;
}
