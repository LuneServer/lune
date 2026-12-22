/*
 * How Home's carousel moves, kept apart from React so it can be tested. Positions are in cards: the
 * shelf sits at `pos`, a card at distance `d` from it, and a whole number means a card is centred.
 */

export const clamp = (v: number, min: number, max: number) => Math.min(max, Math.max(min, v));

export const modulo = (a: number, n: number) => ((a % n) + n) % n;

/**
 * Distance to a card the short way round, so with three or more cards the last one waits on the left
 * of the first. Two cards stay a plain pair.
 */
export function wrapDistance(d: number, count: number): number {
  return count < 3 ? d : modulo(d + count / 2, count) - count / 2;
}

/** Where the previous or next card is, going round at the ends. */
export function stepTarget(current: number, dir: number, count: number): number {
  // With three or more cards the position runs on past the end, so the shelf keeps turning the same way.
  return count < 3 ? modulo(current + dir, count) : current + dir;
}

/** The shelf's position while a finger or the mouse holds it: one card either way, less at a pair's ends. */
export function dragPosition(pos: number, current: number, count: number): number {
  const p = clamp(pos, current - 1, current + 1);
  return count < 3 ? clamp(p, -0.12, count - 0.88) : p;
}

/**
 * Whether a press has become a drag: `start` it, `drop` it, or `wait` for more movement. A finger moving
 * more down than across is scrolling the page, so the shelf lets go of it before moving at all.
 */
export function dragIntent(dx: number, dy: number, touch: boolean): 'start' | 'drop' | 'wait' {
  const x = Math.abs(dx);
  const y = Math.abs(dy);
  if (touch && y >= x) return y >= 7 ? 'drop' : 'wait';
  return x >= 7 ? 'start' : 'wait';
}

/** The pointer's speed as it lets go: held still for a moment first, it is no longer a flick. */
export const releaseVelocity = (velocity: number, stillFor: number) => (stillFor > 80 ? 0 : velocity);

/**
 * Which way a released drag goes from card `current`: -1, 0 or 1 cards. `moved` is how far the shelf is
 * from that card; `velocity` is the pointer's, in px/ms (positive to the right, which moves the shelf
 * back). With fewer than three cards nothing waits past the ends, so it stays.
 */
export function releaseStep(moved: number, velocity: number, current: number, count: number): -1 | 0 | 1 {
  const dir = moved > 0 ? 1 : moved < 0 ? -1 : 0;
  if (count < 3 && (current + dir < 0 || current + dir >= count)) return 0;
  if (Math.abs(moved) > 0.16) return dir;
  return Math.abs(velocity) > 0.35 && -velocity * moved > 0 ? dir : 0;
}

/** Everything that changes as a card moves, from centred (`d` 0) to a neighbour (`d` ±1) and beyond. */
export function cardPose(d: number, neighbourScale: number) {
  const away = Math.min(Math.abs(d), 1);
  return {
    scale: 1 - (1 - neighbourScale) * away,
    /** The picture slides a little against its frame, in % of its width; the zoom covers the gap. */
    artShift: -12 * clamp(d, -1, 1),
    artScale: 1 + 0.24 * away,
    shade: 1 - 0.6 * away,
    /** Share of the theme's neighbour dimming. */
    dim: away,
    info: clamp(1 - Math.abs(d) * 2.4, 0, 1),
    infoShift: d * 60,
  };
}

export const easeOutQuart = (x: number) => 1 - Math.pow(1 - x, 4);

/**
 * One card per trackpad swipe. A swipe's events, momentum included, keep arriving after the fingers
 * lift, so after a step the rest is ignored until the events pause (`reset`) or clearly pick up again,
 * which is a new swipe. `push` returns the step to take, if any.
 */
export function createSwipeGate() {
  let lockedAt: number | null = null;
  let slowest = 0;
  let travelled = 0;
  return {
    push(delta: number, now: number): -1 | 0 | 1 {
      const size = Math.abs(delta);
      if (lockedAt !== null) {
        slowest = Math.min(slowest, size);
        if (now - lockedAt <= 260 || size <= slowest * 2 + 10) return 0;
        lockedAt = null;
        travelled = 0;
      }
      travelled += delta;
      if (Math.abs(travelled) <= 30) return 0;
      const step = travelled > 0 ? 1 : -1;
      lockedAt = now;
      slowest = size;
      travelled = 0;
      return step;
    },
    reset() {
      lockedAt = null;
      slowest = 0;
      travelled = 0;
    },
  };
}
