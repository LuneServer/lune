import { useEffect, useMemo, useState } from 'react';
import {
  api,
  ApiError,
  subjectFilters,
  type HistoryFilters,
  type HistoryOptions,
  type InsightSubject,
  type PlaybackStats,
} from '../../lib/api';
import { NO_FILTERS, RANGES, type FilterState, type RangeId } from './HistoryControls';

function useDebounced<T>(value: T, ms: number): T {
  const [v, setV] = useState(value);
  useEffect(() => {
    const t = window.setTimeout(() => setV(value), ms);
    return () => window.clearTimeout(t);
  }, [value, ms]);
  return v;
}

/** What the range, search and filter controls are set to. */
export interface HistoryControlsState {
  range: RangeId;
  from: string;
  to: string;
  search: string;
  filter: FilterState;
}

const INITIAL: HistoryControlsState = { range: '30', from: '', to: '', search: '', filter: NO_FILTERS };

/** The controls' state and the API filters it stands for. */
export function useHistoryControls(subject: InsightSubject | undefined, initial: HistoryControlsState = INITIAL) {
  const [state, setState] = useState(initial);
  const q = useDebounced(state.search, 300);
  const { range, from, to, filter } = state;
  const rangeInfo = RANGES.find((r) => r.id === range) ?? RANGES[1];
  const titlePage = subject?.kind === 'item' || subject?.kind === 'series';
  const filters: HistoryFilters = useMemo(
    () => ({
      days: rangeInfo.days,
      ...(range === 'custom' ? { from, to } : {}),
      q,
      ...filter,
      kind: titlePage ? '' : filter.kind,
      ...subjectFilters(subject),
    }),
    [rangeInfo.days, range, from, to, q, filter, titlePage, subject],
  );
  return {
    state,
    filters,
    /** The range just before, in words: "prior 30 days"; '' when there is none to compare with. */
    prior: range === 'custom' && !(from && to) ? '' : rangeInfo.prior,
    active: Boolean(q.trim()) || Object.values(filter).some(Boolean),
    set: (patch: Partial<HistoryControlsState>) => setState((s) => ({ ...s, ...patch })),
    showEverything: () => setState({ ...INITIAL, range: 'all' }),
  };
}

/** Devices (and, for admins, users) to offer as filters. */
export function useHistoryOptions(admin: boolean): HistoryOptions | null {
  const [options, setOptions] = useState<HistoryOptions | null>(null);
  useEffect(() => {
    const load = admin ? api.adminGetPlaybackHistoryOptions : api.getPlaybackHistoryOptions;
    load()
      .then(setOptions)
      .catch(() => {});
  }, [admin]);
  return options;
}

/** Statistics for the filters; the last ones stay while new ones load. */
export function useHistoryStats(admin: boolean, filters: HistoryFilters, initial: PlaybackStats | null = null) {
  const [stats, setStats] = useState<PlaybackStats | null>(initial);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError('');
    (admin ? api.adminGetPlaybackStats : api.getPlaybackStats)(filters)
      .then((s) => !cancelled && setStats(s))
      .catch((e) => !cancelled && setError(e instanceof ApiError ? e.message : 'Failed to load statistics'))
      .finally(() => !cancelled && setLoading(false));
    return () => {
      cancelled = true;
    };
  }, [filters, admin, attempt]);
  return { stats, loading, error, retry: () => setAttempt((n) => n + 1) };
}
