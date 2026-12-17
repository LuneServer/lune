import { useEffect, useRef, useState } from 'react';
import { api, type MediaItemSummary } from '../../lib/api';

export interface HomeDiscovery {
  /** Highly rated films this profile hasn't watched, in a daily rotation. */
  unwatched: MediaItemSummary[];
  /** Unwatched lookup finished (or failed), so an empty list means "nothing", not "loading". */
  unwatchedSettled: boolean;
}

/** Same order all day, a different order tomorrow: a small seeded shuffle keyed on the date. */
function dailyShuffle<T>(list: T[]): T[] {
  const d = new Date();
  let seed = d.getFullYear() * 400 + d.getMonth() * 32 + d.getDate();
  const out = [...list];
  for (let i = out.length - 1; i > 0; i--) {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    const j = seed % (i + 1);
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

/**
 * Home's unwatched picks, loaded once per mount. They are not a row; they only fill the carousel
 * when nothing is in progress.
 */
export function useHomeDiscovery(enabled: boolean, profileId?: string): HomeDiscovery {
  const [state, setState] = useState<HomeDiscovery>({ unwatched: [], unwatchedSettled: false });
  const profileRef = useRef(profileId);
  useEffect(() => {
    if (!enabled) return;
    // Coming back to Home keeps the last lists on screen while they refresh; a different profile
    // starts empty, so one profile never briefly sees another's picks (a Kids profile above all).
    if (profileRef.current !== profileId) {
      profileRef.current = profileId;
      setState({ unwatched: [], unwatchedSettled: false });
    }
    const ctrl = new AbortController();
    void api
      .listItems({ kind: 'movie', watched: 'unwatched', sort: 'rating', limit: 30 }, ctrl.signal)
      .then((res) => dailyShuffle(res.items))
      .catch(() => [] as MediaItemSummary[])
      .then((u) => {
        if (!ctrl.signal.aborted) {
          setState((prev) => ({ ...prev, unwatched: u, unwatchedSettled: true }));
        }
      });
    return () => ctrl.abort();
    // A profile switch on Home reloads: picks follow each profile's history and limits.
  }, [enabled, profileId]);
  return state;
}
