import { useCallback, useEffect, useState } from 'react';
import { Loader2 } from 'lucide-react';
import { api, ApiError, type PlaybackHistoryEntry, type PlaybackStats } from '../lib/api';

const WINDOWS = [
  { days: 7, label: '7 days' },
  { days: 30, label: '30 days' },
  { days: 90, label: '90 days' },
  { days: 0, label: 'All time' },
];

const MODE_LABEL: Record<string, string> = {
  direct: 'Direct Play',
  remux: 'Remux',
  transcode: 'Transcode',
  '': 'Unknown',
};

const PAGE = 25;

/** Total watch time as "12h 5m" / "42m"; never "0m" for a non-zero duration. */
export function formatWatched(ms: number): string {
  if (ms <= 0) return '0m';
  const totalMin = Math.round(ms / 60_000);
  if (totalMin < 1) return '<1m';
  const h = Math.floor(totalMin / 60);
  const m = totalMin % 60;
  if (h >= 24) return `${Math.floor(h / 24)}d ${h % 24}h`;
  return h > 0 ? `${h}h ${m}m` : `${m}m`;
}

function Tile({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-lg bg-tone/[0.04] border border-tone/[0.08] px-4 py-3">
      <div className="text-[11px] uppercase tracking-[0.06em] text-ink-muted">{label}</div>
      <div className="text-xl font-semibold text-ink tabular-nums mt-1">{value}</div>
    </div>
  );
}

function Bars({ rows, total }: { rows: { label: string; value: number; detail: string }[]; total: number }) {
  return (
    <ul className="space-y-2">
      {rows.map((r) => (
        <li key={r.label}>
          <div className="flex items-baseline justify-between gap-3 text-sm">
            <span className="text-ink truncate">{r.label}</span>
            <span className="text-ink-secondary tabular-nums shrink-0">{r.detail}</span>
          </div>
          <div className="h-1 rounded-full bg-tone/[0.08] mt-1 overflow-hidden">
            <div
              className="h-full rounded-full bg-telemetry"
              style={{ width: `${total > 0 ? Math.max(2, (r.value / total) * 100) : 0}%` }}
            />
          </div>
        </li>
      ))}
    </ul>
  );
}

function DailyChart({ daily }: { daily: NonNullable<PlaybackStats['daily']> }) {
  const max = Math.max(1, ...daily.map((d) => d.watched_ms));
  return (
    <div className="flex items-end gap-[3px] h-24" role="img" aria-label="Watch time per day">
      {daily.map((d) => (
        <div
          key={d.day}
          title={`${d.day}: ${formatWatched(d.watched_ms)}`}
          className="flex-1 min-w-[3px] rounded-t-sm bg-telemetry/70"
          style={{ height: `${Math.max(4, (d.watched_ms / max) * 100)}%` }}
        />
      ))}
    </div>
  );
}

function entryName(e: PlaybackHistoryEntry): string {
  return e.kind === 'episode' && e.series_title ? `${e.series_title} — ${e.title}` : e.title;
}

interface Props {
  /** `admin` reads server-wide data (with per-user breakdown); `me` reads the signed-in profile only. */
  scope: 'admin' | 'me';
  onSelectItem?: (itemId: string) => void;
}

/** Watch statistics and a paged playback history. Shared by Console › Insights and the personal History page. */
export function WatchInsights({ scope, onSelectItem }: Props) {
  const [days, setDays] = useState(30);
  const [stats, setStats] = useState<PlaybackStats | null>(null);
  const [entries, setEntries] = useState<PlaybackHistoryEntry[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [err, setErr] = useState('');

  const fetchStats = scope === 'admin' ? api.adminGetPlaybackStats : api.getPlaybackStats;
  const fetchHistory = scope === 'admin' ? api.adminListPlaybackHistory : api.listPlaybackHistory;

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setErr('');
    Promise.all([fetchStats(days), fetchHistory({ days, limit: PAGE })])
      .then(([s, h]) => {
        if (cancelled) return;
        setStats(s);
        setEntries(h.entries);
        setTotal(h.total);
      })
      .catch((e) => {
        if (!cancelled) setErr(e instanceof ApiError ? e.message : 'Failed to load watch history');
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [days, fetchStats, fetchHistory]);

  const loadMore = useCallback(async () => {
    setLoadingMore(true);
    try {
      const h = await fetchHistory({ days, limit: PAGE, offset: entries.length });
      setEntries((prev) => [...prev, ...h.entries]);
      setTotal(h.total);
    } catch (e) {
      setErr(e instanceof ApiError ? e.message : 'Failed to load more history');
    } finally {
      setLoadingMore(false);
    }
  }, [days, entries.length, fetchHistory]);

  const modes = stats?.by_mode ?? [];
  const titles = stats?.top_titles ?? [];
  const users = stats?.by_user ?? [];
  const daily = stats?.daily ?? [];
  const modePlays = modes.reduce((n, m) => n + m.plays, 0);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="inline-flex rounded-lg bg-tone/[0.04] border border-tone/[0.08] p-0.5" role="group" aria-label="Time window">
          {WINDOWS.map((w) => (
            <button
              key={w.days}
              type="button"
              onClick={() => setDays(w.days)}
              aria-pressed={days === w.days}
              className={`px-3 py-1.5 text-sm rounded-md transition-colors ${
                days === w.days ? 'bg-surface text-ink font-medium' : 'text-ink-secondary hover:text-ink'
              }`}
            >
              {w.label}
            </button>
          ))}
        </div>
        {loading && <Loader2 className="w-4 h-4 animate-spin text-ink-muted" aria-label="Loading" />}
      </div>

      {err && <div className="text-sm text-danger" role="alert">{err}</div>}

      {stats && (
        <>
          <div className="grid grid-cols-2 md:grid-cols-3 gap-3">
            <Tile label="Watch time" value={formatWatched(stats.watched_ms)} />
            <Tile label="Plays" value={String(stats.plays)} />
            <Tile label="Different titles" value={String(stats.unique_items)} />
          </div>

          {stats.plays === 0 && entries.length === 0 ? (
            <div className="rounded-xl bg-surface border border-tone/[0.08] p-8 text-center text-sm text-ink-secondary">
              Nothing watched in this window yet.
            </div>
          ) : (
            <>
              {daily.length > 1 && (
                <section className="rounded-xl bg-surface border border-tone/[0.08] p-5 space-y-3">
                  <h3 className="text-sm font-semibold text-ink">Watch time per day</h3>
                  <DailyChart daily={daily} />
                </section>
              )}

              <div className="grid gap-6 md:grid-cols-2">
                {titles.length > 0 && (
                  <section className="rounded-xl bg-surface border border-tone/[0.08] p-5 space-y-3">
                    <h3 className="text-sm font-semibold text-ink">Most watched</h3>
                    <Bars
                      total={titles[0].watched_ms}
                      rows={titles.map((t) => ({
                        label: t.title,
                        value: t.watched_ms,
                        detail: `${formatWatched(t.watched_ms)} · ${t.plays} ${t.plays === 1 ? 'play' : 'plays'}`,
                      }))}
                    />
                  </section>
                )}
                {modes.length > 0 && (
                  <section className="rounded-xl bg-surface border border-tone/[0.08] p-5 space-y-3">
                    <h3 className="text-sm font-semibold text-ink">Direct Play vs. transcode</h3>
                    <Bars
                      total={modePlays}
                      rows={modes.map((m) => ({
                        label: MODE_LABEL[m.mode] ?? m.mode,
                        value: m.plays,
                        detail: `${m.plays} ${m.plays === 1 ? 'play' : 'plays'} · ${formatWatched(m.watched_ms)}`,
                      }))}
                    />
                  </section>
                )}
                {scope === 'admin' && users.length > 0 && (
                  <section className="rounded-xl bg-surface border border-tone/[0.08] p-5 space-y-3">
                    <h3 className="text-sm font-semibold text-ink">Most active users</h3>
                    <Bars
                      total={users[0].watched_ms}
                      rows={users.map((u) => ({
                        label: u.display_name || u.username || 'Deleted user',
                        value: u.watched_ms,
                        detail: `${formatWatched(u.watched_ms)} · ${u.plays} ${u.plays === 1 ? 'play' : 'plays'}`,
                      }))}
                    />
                  </section>
                )}
              </div>

              <section className="rounded-xl bg-surface border border-tone/[0.08] divide-y divide-tone/[0.08]">
                <h3 className="text-sm font-semibold text-ink px-5 py-3">History</h3>
                {entries.map((e) => (
                  <div key={e.id} className="px-5 py-3 flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
                    <div className="min-w-0">
                      {onSelectItem ? (
                        <button
                          type="button"
                          onClick={() => onSelectItem(e.item_id)}
                          className="text-sm text-ink hover:underline text-left truncate max-w-full"
                        >
                          {entryName(e)}
                        </button>
                      ) : (
                        <span className="text-sm text-ink">{entryName(e)}</span>
                      )}
                      <div className="text-xs text-ink-secondary mt-0.5">
                        {[scope === 'admin' ? e.username : '', MODE_LABEL[e.mode ?? ''] ?? e.mode, e.client_name]
                          .filter(Boolean)
                          .join(' · ')}
                      </div>
                    </div>
                    <div className="text-xs text-ink-secondary tabular-nums text-right">
                      {formatWatched(e.watched_ms)}
                      {e.completed ? ' · finished' : ''}
                      <div>{new Date(e.started_at).toLocaleString()}</div>
                    </div>
                  </div>
                ))}
                {entries.length < total && (
                  <div className="px-5 py-3">
                    <button
                      type="button"
                      onClick={() => void loadMore()}
                      disabled={loadingMore}
                      className="text-sm text-ink-secondary hover:text-ink disabled:opacity-60"
                    >
                      {loadingMore ? 'Loading…' : `Show more (${total - entries.length})`}
                    </button>
                  </div>
                )}
              </section>
            </>
          )}
        </>
      )}
    </div>
  );
}
