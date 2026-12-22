import { useCallback, useEffect, useRef, useState } from 'react';
import { pagesToLoad, type TitleSlots } from './libraryWall';

/** Scrubbing the letters passes over many pages; only where it rests is worth fetching. */
const SETTLE_MS = 120;

/**
 * Loads the pages of a library's wall that are on screen. `key` names the list being shown and `slots`
 * is what has loaded of it (undefined until its first page has).
 */
export function useLibraryPages(
  key: string,
  slots: TitleSlots | undefined,
  loadPage: (page: number) => Promise<void>,
) {
  const [failed, setFailed] = useState(false);
  const latest = useRef({ key, slots, loadPage, failed });
  latest.current = { key, slots, loadPage, failed };
  const wanted = useRef({ from: 0, to: 0 });
  const loading = useRef(new Set<string>());
  const timer = useRef<number | undefined>(undefined);
  const settle = useRef(() => {});

  const loadWanted = useCallback(() => {
    const now = latest.current;
    if (!now.slots || now.failed) return;
    for (const page of pagesToLoad(now.slots, wanted.current.from, wanted.current.to)) {
      const id = `${now.key}#${page}`;
      if (loading.current.has(id)) continue;
      loading.current.add(id);
      now
        .loadPage(page)
        // Stops until the reader asks again, so a failing server isn't hammered.
        .catch(() => latest.current.key === now.key && setFailed(true))
        .finally(() => {
          loading.current.delete(id);
          // Looks again: a page overtaken by a refresh of the list is thrown away.
          if (latest.current.key === now.key) settle.current();
        });
    }
  }, []);
  settle.current = () => {
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(loadWanted, SETTLE_MS);
  };

  /** Reports the films on screen, as positions in the list. */
  const want = useCallback((from: number, to: number) => {
    wanted.current = { from, to };
    settle.current();
  }, []);
  useEffect(() => () => window.clearTimeout(timer.current), []);

  useEffect(() => {
    setFailed(false);
    wanted.current = { from: 0, to: 0 };
  }, [key]);
  // A page arrived, or the list was refreshed and what is on screen has to be fetched again.
  useEffect(() => {
    if (!failed) loadWanted();
  }, [slots, failed, loadWanted]);

  return { want, failed, retry: useCallback(() => setFailed(false), []) };
}
