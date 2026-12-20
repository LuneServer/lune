import { useEffect, useRef, useState } from 'react';
import { api, type MediaItemSummary } from '../../lib/api';
import { dedupeInFlight, getCacheEpoch, viewCache } from '../../lib/cache';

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
 * Home's unwatched picks, cached in SWR viewCache per profile. They are not a row; they only fill
 * the carousel when nothing is in progress, so fetching is skipped while `skip` is true.
 */
export function useHomeDiscovery(enabled: boolean, profileId?: string, skip = false): HomeDiscovery {
  const initialCached = profileId ? viewCache.getHomeDiscovery(profileId) : undefined;
  const [state, setState] = useState<HomeDiscovery>(() => ({
    unwatched: initialCached ?? [],
    unwatchedSettled: Boolean(initialCached),
  }));
  const profileRef = useRef(profileId);
  useEffect(() => {
    if (!enabled || !profileId) return;
    // Coming back to Home keeps the last lists on screen while they refresh; a different profile
    // starts empty, so one profile never briefly sees another's picks (a Kids profile above all).
    if (profileRef.current !== profileId) {
      profileRef.current = profileId;
      const cachedForProfile = viewCache.getHomeDiscovery(profileId);
      setState({
        unwatched: cachedForProfile ?? [],
        unwatchedSettled: Boolean(cachedForProfile),
      });
    }
    if (skip) return;
    const cached = viewCache.getHomeDiscovery(profileId);
    if (cached && viewCache.isHomeDiscoveryFresh(profileId)) {
      setState((prev) =>
        prev.unwatchedSettled && prev.unwatched === cached ? prev : { unwatched: cached, unwatchedSettled: true },
      );
      return;
    }
    let active = true;
    const epoch = getCacheEpoch();
    void dedupeInFlight(`home-discovery:${profileId}`, () =>
      api
        .listItems({ kind: 'movie', watched: 'unwatched', sort: 'rating', limit: 30 })
        .then((res) => dailyShuffle(res.items)),
    )
      .then((u) => {
        viewCache.setHomeDiscovery(profileId, u, epoch);
        if (active) setState({ unwatched: u, unwatchedSettled: true });
      })
      .catch(() => {
        if (active) setState((prev) => ({ ...prev, unwatchedSettled: true }));
      });
    return () => {
      active = false;
    };
    // A profile switch on Home reloads: picks follow each profile's history and limits.
  }, [enabled, profileId, skip]);
  return state;
}
